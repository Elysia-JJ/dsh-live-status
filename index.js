import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WATCHER = path.join(HERE, 'watcher.mjs');

// 跨平台的数据目录：Windows 用 LOCALAPPDATA，macOS 用 Application Support，其余用 ~/.local/share
export function dataDir() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'dsh-live-status');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'dsh-live-status');
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'dsh-live-status');
}

const OUT = path.join(dataDir(), 'sessions');
const LOG = path.join(dataDir(), 'host.log');

function diag(msg) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.appendFileSync(LOG, new Date().toISOString() + '  ' + msg + '\n', 'utf8');
  } catch {
    /* 忽略 */
  }
}

// Loader 只认数组形式（见 dsh-doc host-plugin.md：export const inject = ['tools']）
export const inject = ['connection'];

function findNode() {
  const candidates = [];
  if (process.env.DSH_NODE) candidates.push(process.env.DSH_NODE);

  const runtimes = path.join(os.homedir(), '.dsh', 'dsh-runtimes');
  try {
    for (const d of fs.readdirSync(runtimes)) {
      candidates.push(path.join(runtimes, d, 'dependencies', 'node', 'bin', 'node.exe'));
      candidates.push(path.join(runtimes, d, 'dependencies', 'node', 'bin', 'node'));
    }
  } catch {
    /* 没有运行目录 */
  }

  candidates.push(process.execPath, 'node');

  for (const c of candidates) {
    if (!c) continue;
    if (c === 'node') return c;
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      /* 忽略 */
    }
  }
  return 'node';
}

function safeSid(raw) {
  return String(raw || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
}

/**
 * 宿主端做两件事：
 * 1) 暴露 GET /api/live-status?sid=<会话id|_summary> —— 客户端不需要知道任何磁盘路径
 * 2) 把采集器挂在 DSH 生命周期上，DSH 起它就起，DSH 退它就退
 */
export function apply(ctx) {
  diag('apply() 进入；node=' + process.version + ' execPath=' + process.execPath);
  try {
    const conn = ctx && ctx.connection;
    diag('connection 可用=' + !!(conn && conn.fetch && typeof conn.fetch.register === 'function'));
    if (conn && conn.fetch && typeof conn.fetch.register === 'function') {
      ctx.effect(
        () =>
          conn.fetch.register({
            path: '/api/live-status',
            methods: ['GET'],
            requestBody: 'buffered',
            fetch: (request) => {
              let sid = '';
              try {
                sid = new URL(request.url, 'http://localhost').searchParams.get('sid') || '';
              } catch {
                sid = '';
              }
              const name = sid === '_summary' ? '_summary.json' : safeSid(sid) + '.json';
              const file = path.join(OUT, name);
              try {
                const body = fs.readFileSync(file, 'utf8');
                return new Response(body, {
                  status: 200,
                  headers: {
                    'content-type': 'application/json; charset=utf-8',
                    'cache-control': 'no-store',
                  },
                });
              } catch {
                return new Response('{"missing":true}', {
                  status: 404,
                  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
                });
              }
            },
          }),
        'live-status: /api/live-status',
      );
    }
  } catch (e) {
    diag('注册路由失败: ' + (e && e.message));
  }

  ctx.effect(() => {
    let child = null;
    try {
      diag('准备启动采集器；watcher 存在=' + fs.existsSync(WATCHER) + '  node=' + findNode());
      if (fs.existsSync(WATCHER)) {
        child = spawn(findNode(), [WATCHER], { stdio: 'ignore', windowsHide: true });
        child.on('error', (err) => diag('spawn error: ' + (err && err.message)));
        child.on('exit', (code) => diag('采集器退出 code=' + code));
        diag('已发起 spawn，pid=' + (child && child.pid));
      }
    } catch (e) {
      diag('spawn 抛错: ' + (e && e.message));
      child = null;
    }
    return () => {
      try {
        if (child) child.kill();
      } catch {
        /* 忽略 */
      }
    };
  }, 'live-status: watcher');
}
