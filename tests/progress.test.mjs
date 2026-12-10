import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attachFileProgress, guessOutputPath } from '../watcher.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-'));
const file = path.join(tmp, 'pre.bin');

function job(id, label) {
  return { jobId: id, label, rawLabel: label, status: 'running', startedAt: Date.now() };
}

test('T13 输出路径解析：只认写明路径的写法', () => {
  assert.equal(guessOutputPath('curl -o C:\\a\\b.bin http://x'), 'C:\\a\\b.bin');
  assert.equal(guessOutputPath('curl --output "C:\\a b\\c.bin" http://x'), 'C:\\a b\\c.bin'.split(' ')[0]);
  assert.equal(guessOutputPath('aria2c -o out.iso http://x'), 'out.iso');
  assert.equal(guessOutputPath('Invoke-WebRequest -Uri http://x -OutFile C:\\x\\y.zip'), 'C:\\x\\y.zip');
  assert.equal(guessOutputPath('curl -o "$out" http://x'), '$out', '变量路径解析出来也不存在，不会被跟踪');
  assert.equal(guessOutputPath('echo hi > C:\\x\\log.txt'), 'C:\\x\\log.txt');
});

test('T13 预分配文件：起始非空时不得把 size 当"已下载"', () => {
  // 预分配：任务开始前文件已存在且非空
  fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024));
  const jobs = [job('j-pre', 'aria2c -o ' + file + ' http://x/y.bin')];

  attachFileProgress(jobs, Date.now());
  assert.equal(jobs[0].file.precise, false, '起始非空 → precise=false');
  assert.equal(jobs[0].file.sizeBytes, 2 * 1024 * 1024);
  assert.ok(jobs[0].file.observedOnly > 0);
});

test('T13b 从 0 开始增长的文件才算"已下载"，且速度为正', async () => {
  const f2 = path.join(tmp, 'fresh.bin');
  fs.writeFileSync(f2, '');
  const jobs = [job('j-fresh', 'curl -o ' + f2 + ' http://x/y.bin')];

  attachFileProgress(jobs, Date.now());
  assert.equal(jobs[0].file.precise, true, '起始为空 → precise=true');
  assert.equal(jobs[0].file.sizeBytes, 0);

  fs.appendFileSync(f2, Buffer.alloc(512 * 1024));
  await new Promise((r) => setTimeout(r, 1100));
  attachFileProgress(jobs, Date.now());

  assert.equal(jobs[0].file.precise, true);
  assert.ok(jobs[0].file.sizeBytes >= 512 * 1024);
  assert.ok(jobs[0].file.speedBps > 0, '有增长时应算出速度');
});

test('T13c 停止增长后 lastGrowthAt 不再前进（这是判停滞的依据）', async () => {
  const f3 = path.join(tmp, 'stall.bin');
  fs.writeFileSync(f3, '');
  const jobs = [job('j-stall', 'curl -o ' + f3 + ' http://x/y.bin')];

  fs.appendFileSync(f3, Buffer.alloc(64 * 1024));
  attachFileProgress(jobs, Date.now());
  const firstGrowth = jobs[0].file.lastGrowthAt;

  await new Promise((r) => setTimeout(r, 1100));
  attachFileProgress(jobs, Date.now()); // 没有写入
  assert.equal(jobs[0].file.lastGrowthAt, firstGrowth, '没增长就不该刷新增长时间');
  assert.equal(jobs[0].file.speedBps, 0);
});

test('非运行中的任务不采集文件进度', () => {
  const j = job('j-done', 'curl -o ' + file + ' http://x');
  j.status = 'completed';
  const jobs = [j];
  attachFileProgress(jobs, Date.now());
  assert.equal(jobs[0].file, undefined);
});
