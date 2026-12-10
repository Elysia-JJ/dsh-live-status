// 独立复现 rc3「real collector loop」用例要验证的三件事（不改测试、不降断言）
// 在 Windows 上用 USERPROFILE + LOCALAPPDATA 做隔离（测试原用 HOME，Windows 下不生效）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const watcher = path.resolve(here, '..', 'watcher.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc3-repro-'));
const home = path.join(dir, 'home');
const appdata = path.join(dir, 'appdata');
const sid = 'session-rc3repro';
const root = path.join(home, '.dsh', 'sessions', 'ws', sid);
fs.mkdirSync(root, { recursive: true });
fs.mkdirSync(appdata, { recursive: true });

const now = Date.now();
const evt = (type, data, time) => ({ type, seq: 1, time, data });
const es = [
  evt('turn/start', { turn: 1 }, now - 130000),
  evt('job/registered', { jobId: 'long', label: 'silent job' }, now - 129000),
  evt('tool/call', { turn: 1, callId: 'e', name: 'pwsh' }, now - 119000),
  evt('tool/result', { turn: 1, message: { toolCallId: 'e', isError: true, content: [{ type: 'text', text: 'boom' }] } }, now - 118000),
];
for (let i = 0; i < 340; i++) es.push(evt('step/start', { turn: 1, step: i }, now - 1000));
fs.writeFileSync(
  path.join(root, 'session.v4.jsonl.zstd'),
  Buffer.concat(es.map((e) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(e) + '\n')))),
);

const env = { ...process.env, USERPROFILE: home, HOMEDRIVE: '', HOMEPATH: '', LOCALAPPDATA: appdata, XDG_DATA_HOME: appdata };
const out = path.join(appdata, 'dsh-live-status', 'sessions', sid + '.json');
const child = spawn(process.execPath, [watcher], { env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ok = true;
const check = (name, cond, extra = '') => {
  console.log((cond ? '  ✔ ' : '  ✖ ') + name + (extra ? '  ' + extra : ''));
  if (!cond) ok = false;
};

try {
  for (let i = 0; i < 40 && !fs.existsSync(out); i++) await sleep(150);
  check('采集器产出了会话状态文件', fs.existsSync(out));
  if (!fs.existsSync(out)) { console.log('  (文件未生成，后续跳过)'); }
  else {
    const first = JSON.parse(fs.readFileSync(out, 'utf8'));
    check('首次快照：118 秒前的报错仍在有效窗口内（errors=1）', first.errors.length === 1, 'errors=' + first.errors.length);
    check('首次快照：活跃任务仍在列表（>320 帧不丢）', first.jobs.some((j) => j.jobId === 'long'), 'jobs=' + first.jobs.length);
    check('首次快照：turnStartedAt 取真实起始时间', first.turnStartedAt === now - 130000, 'turnStartedAt=' + first.turnStartedAt);
    check('首次快照：采集器心跳存在', Number.isFinite(first.collectorAt) && first.collectorAt > 0);

    const other = spawnSync(process.execPath, [watcher], { env, timeout: 4000, encoding: 'utf8' });
    check('并发实例被拒绝（exit 0 + already running）', other.status === 0 && /already running/.test(other.stdout || ''), 'status=' + other.status);

    await sleep(3500);
    const second = JSON.parse(fs.readFileSync(out, 'utf8'));
    check('第二次快照：心跳前进', second.collectorAt > first.collectorAt);
    check('第二次快照：超过 2 分钟的报错已过期（errors=0）', second.errors.length === 0, 'errors=' + second.errors.length);
    check('第二次快照：任务仍在', second.jobs.some((j) => j.jobId === 'long'));
  }
} finally {
  child.kill();
  await sleep(500);
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(ok ? '\n复现结果：全部通过' : '\n复现结果：存在失败项');
process.exit(ok ? 0 : 1);
