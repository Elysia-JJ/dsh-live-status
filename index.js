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

const PLUGIN_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8')).version; } catch { return 'unknown'; }
})();
const LOG = path.join(dataDir(), 'host.log');

function diag(msg) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    if(fs.existsSync(LOG) && fs.statSync(LOG).size>1024*1024) fs.renameSync(LOG,LOG+'.old');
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
  diag('apply() 进入；plugin=' + PLUGIN_VERSION + '；node=' + process.version);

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
              if(sid !== '_summary' && (!sid || safeSid(sid)!==sid)) return new Response('{"missing":true}',{status:404});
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

  // Unexpected clean exits also need recovery (old watcher can still own the lock during upgrade).
  ctx.effect(() => superviseWatcher({
    launch: () => {
      if (!fs.existsSync(WATCHER)) throw new Error('watcher.mjs missing');
      return spawn(findNode(), [WATCHER], { stdio: 'ignore', windowsHide: true });
    }, log: diag,
  }), 'live-status: watcher');
}

// No forced takeover of a live PID. Retry for a bounded window; reset budget only after sustained uptime.
export function superviseWatcher({launch, log=()=>{}, schedule=setTimeout, cancel=clearTimeout, now=Date.now, backoff=[2000,5000,10000,20000,40000], stableMs=60000}) {
  let child=null, disposed=false, attempts=0, timer=null;
  const retry=()=>{
    if(disposed || timer!==null) return;
    if(attempts>=backoff.length){log('watcher retry budget exhausted; verify old watcher/lock before reloading');return;}
    const delay=backoff[attempts++];
    timer=schedule(()=>{timer=null;start();},delay);
  };
  const start=()=>{
    if(disposed || child) return;
    const started=now();
    try { child=launch(); log('watcher spawn pid='+child.pid+' attempt='+attempts); }
    catch(e){child=null;log('watcher spawn failed');retry();return;}
    const current=child;
    current.on('error',()=>log('watcher spawn error'));
    current.once('close',(code,signal)=>{
      if(child!==current)return;
      child=null;
      log('watcher closed code='+code+' signal='+signal);
      if(disposed)return;
      if(now()-started>=stableMs)attempts=0;
      retry(); // code=0 can mean lock contention, not a healthy service shutdown.
    });
  };
  start();
  return ()=>{
    disposed=true;
    if(timer!==null){cancel(timer);timer=null;}
    try{if(child)child.kill();}catch{}
  };
}
