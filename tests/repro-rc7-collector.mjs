// 独立复现 rc7「collector integration: short completed subagent」用例的业务断言
// Windows 隔离改用 USERPROFILE + LOCALAPPDATA（原测试只用 HOME/XDG，Windows 下不生效）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const watcher = path.resolve(here, '..', 'watcher.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc7-repro-'));
const home = path.join(dir, 'home');
const appdata = path.join(dir, 'appdata');
const sid = 'session-rc7repro';
const root = path.join(home, '.dsh', 'sessions', 'ws', sid);
fs.mkdirSync(root, { recursive: true });
fs.mkdirSync(appdata, { recursive: true });

const now = Date.now();
const ev = (type, data, time) => ({ type, seq: 1, time, data });
const pair = (list, name, callId, at) => {
  list.push(ev('tool/call', { turn: 1, step: 1, callId, name, arguments: '{}' }, at));
  list.push(ev('tool/result', { turn: 1, step: 1, message: { toolCallId: callId, isError: false, content: [] } }, at + 50));
};
const es = [ev('turn/start', { turn: 1 }, now - 1000)];
pair(es, 'subagent', 'w', now - 500);
pair(es, 'grep', 'r', now - 250);
fs.writeFileSync(
  path.join(root, 'session.v4.jsonl.zstd'),
  Buffer.concat(es.map((e) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(e) + '\n')))),
);

const env = { ...process.env, USERPROFILE: home, LOCALAPPDATA: appdata, XDG_DATA_HOME: appdata };
const out = path.join(appdata, 'dsh-live-status', 'sessions', sid + '.json');
const proc = spawn(process.execPath, [watcher], { env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ok = true;
const check = (n, c, extra = '') => { console.log((c ? '  ✔ ' : '  ✖ ') + n + (extra ? '  ' + extra : '')); if (!c) ok = false; };

try {
  for (let i = 0; i < 50 && !fs.existsSync(out); i++) await sleep(150);
  check('采集器产出状态文件', fs.existsSync(out));
  if (fs.existsSync(out)) {
    const d = JSON.parse(fs.readFileSync(out, 'utf8'));
    check('recentCue 保留固定趣味台词', d.recentCue?.speech === '亿万鲸子，冲锋！', JSON.stringify(d.recentCue?.speech));
    check('recentActivity 记录最近的搜索动作', d.recentActivity?.kind === 'search', String(d.recentActivity?.kind));
    check('短动作不冒充当前挂起动作（runState!=tool）', d.runState !== 'tool', 'runState=' + d.runState);
  }
} finally {
  proc.kill();
  await sleep(500);
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(ok ? '\n复现结果：全部通过' : '\n复现结果：存在失败项');
process.exit(ok ? 0 : 1);
