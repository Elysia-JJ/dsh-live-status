import test from 'node:test';
import assert from 'node:assert/strict';
import { derive, redact, argsSummary, judgeHealth } from '../watcher.mjs';

const HEAD = { type: 'session', version: 4, id: 's1', createdAt: 0, cwd: 'C:\\x' };
const t0 = Date.now() - 60000;

function ev(type, data, offsetMs = 0, seq = 1) {
  return { type, seq, time: t0 + offsetMs, data };
}

function run(events) {
  return derive('s1', [HEAD, ...events], t0 + 1000);
}

test('T01 纯文字问答：turn/start 后没有工具 = thinking，turn/end 后 = idle', () => {
  const thinking = run([ev('turn/start', { turn: 1 }), ev('assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } }, 100)]);
  assert.equal(thinking.runState, 'thinking');

  const idle = run([ev('turn/start', { turn: 1 }), ev('turn/end', { turn: 1, reason: { kind: 'completed' } }, 500)]);
  assert.equal(idle.runState, 'idle');
});

test('T02 工具执行：有 tool/call 无 result = tool，并给出绝对起始时间', () => {
  const d = run([
    ev('turn/start', { turn: 1 }),
    ev('tool/call', { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: '{"command":"echo hi"}' }, 200),
  ]);
  assert.equal(d.runState, 'tool');
  assert.equal(d.actionName, 'pwsh');
  assert.ok(d.actionStartedAt > 0);
});

test('T02b 工具完成后回到 thinking，时长不再走动作计时', () => {
  const d = run([
    ev('turn/start', { turn: 1 }),
    ev('tool/call', { turn: 1, step: 1, callId: 'c1', name: 'pwsh', arguments: '{}' }, 200),
    ev('tool/result', { turn: 1, step: 1, message: { toolCallId: 'c1', isError: false, content: [] } }, 400),
  ]);
  assert.notEqual(d.runState, 'tool');
  assert.equal(d.actionName, '');
});

test('T11 异常过期：3 分钟前的报错被丢弃，30 秒内的保留', () => {
  const mk = (offset) => {
    const now = Date.now();
    return derive(
      's1',
      [
        HEAD,
        { type: 'turn/start', seq: 1, time: now - offset - 3000, data: { turn: 1 } },
        { type: 'tool/call', seq: 2, time: now - offset - 2000, data: { turn: 1, callId: 'c1', name: 'pwsh', arguments: '{}' } },
        { type: 'tool/result', seq: 3, time: now - offset, data: { turn: 1, message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'boom' }] } } },
      ],
      now,
    );
  };
  assert.equal(mk(180000).errors.length, 0, '3 分钟前的报错应过期');
  assert.equal(mk(30000).errors.length, 1, '30 秒内的报错应保留');
});

test('T11b 新轮次清空上一轮报错', () => {
  const now = Date.now();
  const recent = [
    HEAD,
    { type: 'turn/start', seq: 1, time: now - 5000, data: { turn: 1 } },
    { type: 'tool/call', seq: 2, time: now - 4000, data: { turn: 1, callId: 'c1', name: 'pwsh', arguments: '{}' } },
    { type: 'tool/result', seq: 3, time: now - 3000, data: { turn: 1, message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'boom' }] } } },
    { type: 'turn/end', seq: 4, time: now - 2000, data: { turn: 1 } },
    { type: 'turn/start', seq: 5, time: now - 1000, data: { turn: 2 } },
  ];
  const d = derive('s1', recent, now);
  assert.equal(d.errors.length, 0, '上一轮的报错不应带进新轮次');
});

test('T10 计划只在当前轮次生效', () => {
  const now = Date.now();
  const events = [
    HEAD,
    { type: 'turn/start', seq: 1, time: now - 9000, data: { turn: 1 } },
    { type: 'todo/write', seq: 2, time: now - 8000, data: { todos: [{ content: 'A', status: 'completed' }] } },
    { type: 'turn/end', seq: 3, time: now - 7000, data: { turn: 1 } },
    { type: 'turn/start', seq: 4, time: now - 1000, data: { turn: 2 } },
  ];
  const d = derive('s1', events, now);
  assert.deepEqual(d.plan, [], '新一轮不应沿用上一轮计划');
});

test('敏感信息脱敏：token / Authorization / api key 被替换', () => {
  const raw = 'curl -H "Authorization: Bearer abcdef1234567890" https://x?token=supersecretvalue';
  const out = redact(raw);
  assert.ok(!out.includes('abcdef1234567890'));
  assert.ok(!out.includes('supersecretvalue'));
  assert.ok(out.includes('<redacted'));
});

test('参数摘要：命令只留动作词，路径只留末两段', () => {
  assert.equal(argsSummary('{"command":"$node=\'C:\\\\a\\\\b.exe\' && Start-Sleep 5"}', 'pwsh'), 'Start-Sleep');
  const s = argsSummary('{"file_path":"C:\\\\Users\\\\someone\\\\projects\\\\app\\\\src\\\\components\\\\widget.js"}', 'edit');
  assert.ok(s.includes('…/'), s);
});

test('T07 退出码：DSH 对非零退出也记 completed，必须解析 detail 才能区分', () => {
  const now = Date.now();
  const mk = (detail) => {
    const d = derive(
      's1',
      [
        HEAD,
        { type: 'turn/start', seq: 1, time: now - 5000, data: { turn: 1 } },
        {
          type: 'job/registered',
          seq: 2,
          time: now - 4000,
          data: { jobId: 'j1', owner: 's1', kind: 'pwsh', label: 'cmd /c exit 7', startedAt: now - 4000, toolCall: { callId: 'c1' } },
        },
        {
          type: 'job/settled',
          seq: 3,
          time: now - 1000,
          data: { jobId: 'j1', status: 'completed', detail, finishedAt: now - 1000 },
        },
      ],
      now,
    );
    return d.jobs[0];
  };

  const ok = mk('exit code: 0');
  assert.equal(ok.ok, true);
  assert.equal(ok.exitCode, 0);

  const bad = mk('exit code: 7');
  assert.equal(bad.ok, false, '非零退出必须判为失败');
  assert.equal(bad.exitCode, 7);
  assert.equal(bad.status, 'completed', 'status 仍是 completed，这正是不能只看 status 的原因');
});

test('T07b 失败的后台任务会让健康态判为 failed', () => {
  const now = Date.now();
  const d = derive(
    's1',
    [
      HEAD,
      { type: 'turn/start', seq: 1, time: now - 5000, data: { turn: 1 } },
      { type: 'job/registered', seq: 2, time: now - 4000, data: { jobId: 'j1', owner: 's1', kind: 'pwsh', label: 'x', startedAt: now - 4000 } },
      { type: 'job/settled', seq: 3, time: now - 1000, data: { jobId: 'j1', status: 'completed', detail: 'exit code: 2', finishedAt: now - 1000 } },
      { type: 'turn/end', seq: 4, time: now - 500, data: { turn: 1 } },
    ],
    now,
  );
  assert.equal(judgeHealth(d, now).key, 'failed');
});

test('缺字段容错：空事件序列返回 null，不抛错', () => {
  assert.equal(derive('s1', [], 0), null);
  const d = derive('s1', [{ type: 'turn/start', seq: 1, time: Date.now(), data: {} }], Date.now());
  assert.ok(d);
  assert.equal(d.runState, 'thinking');
});

