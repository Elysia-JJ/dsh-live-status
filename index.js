import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WATCHER = path.join(HERE, 'watcher.mjs');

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

function readJson(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * 宿主端职责：
 * 1) GET /api/live-status?sid=<会话id|_summary> —— 客户端不需要知道任何磁盘路径
 * 2) 采集器生命周期托管：随 DSH 启动、退出时回收；异常退出按退避重启（最多 5 次）
 */
export function apply(ctx) {
  diag('apply() 进入；node=' + process.version);

  // —— HTTP 路由 ——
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
              const body = readJson(path.join(OUT, name));
              if (body === null) {
                return new Response('{"missing":true}', {
                  status: 404,
                  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
                });
              }
              return new Response(body, {
                status: 200,
                headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
              });
            },
          }),
        'live-status: /api/live-status',
      );
    }
  } catch (e) {
    diag('注册路由失败: ' + (e && e.message));
  }

  // —— 采集器托管（带退避重启）——
  ctx.effect(() => {
    let child = null;
    let disposed = false;
    let attempts = 0;
    let timer = null;
    const BACKOFF = [2000, 5000, 10000, 20000, 40000];

    const start = () => {
      if (disposed) return;
      try {
        if (!fs.existsSync(WATCHER)) {
          diag('watcher.mjs 不存在，跳过');
          return;
        }
        child = spawn(findNode(), [WATCHER], { stdio: 'ignore', windowsHide: true });
        diag('已发起 spawn，pid=' + (child && child.pid) + ' attempt=' + attempts);
      } catch (e) {
        diag('spawn 抛错: ' + (e && e.message));
        child = null;
      }
      if (!child) return;

      child.on('error', (err) => diag('spawn error: ' + (err && err.message)));
      child.on('exit', (code, signal) => {
        diag('采集器退出 code=' + code + ' signal=' + signal + ' disposed=' + disposed);
        child = null;
        if (disposed) return;
        // code=0 是采集器主动退出（已有实例持有锁），不是崩溃，不重试
        if (code === 0 && !signal) {
          diag('正常退出（可能已有其它实例在跑），不再重启');
          return;
        }
        if (attempts >= BACKOFF.length) {
          diag('重启次数用尽，停止重启');
          return;
        }
        const wait = BACKOFF[attempts++];
        diag('将在 ' + wait + 'ms 后重启（第 ' + attempts + ' 次）');
        timer = setTimeout(start, wait);
      });
    };

    start();

    return () => {
      disposed = true;
      if (timer) {
        try { clearTimeout(timer); } catch { /* 忽略 */ }
      }
      try {
        if (child) child.kill();
      } catch {
        /* 忽略 */
      }
    };
  }, 'live-status: watcher');
}
