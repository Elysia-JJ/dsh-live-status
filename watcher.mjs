// 实况采集器 v3 —— V1.2.0 活性监测版
//
// 设计要点（对应验收要求）：
// - 三路独立时间戳：collectorAt（采集器心跳）/ logUpdatedAt（日志最后写入）/ lastEventAt（最后事件）
// - 所有时长都用「绝对起始时间」表达，客户端自己算差值，刷新/切会话不重置
// - 原子写：先写 .tmp 再 rename，客户端永远读不到半截 JSON
// - 缓存有界：会话缓存按最近访问时间淘汰
// - 独白仅描述已观测事件，不参与状态判定
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { healthOf, jobHealth } from './health.mjs';
import { commandKind, jobCommandKind, toolActivity, activityOf, recentCue }  from './activity.mjs';
import { narrativeFor, narrativeFile } from './narrative.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(os.homedir(), '.dsh', 'sessions');

function dataDir() {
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
const LOCK = path.join(dataDir(), 'watcher.pid');

// Read all complete frames on changed logs to preserve long-running job registrations.
const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
const CYCLE_MS = 3000;

// 活跃判定：日志最近 30 分钟被写过，或者本轮还没结束（running）就一直跟
const ACTIVE_MS = 30 * 60 * 1000;
const CACHE_MAX = 200;

const TOOL_CN = {
  pwsh: '命令行', bash: '命令行', read: '读文件', write: '写文件', edit: '改文件',
  grep: '搜内容', glob: '找文件', web_search: '网页搜索', web_fetch: '抓网页',
  skill: '载技能', todo_write: '更新待办', job_output: '看后台任务', job_list: '列后台任务',
  job_kill: '停后台任务', present: '交付文件', plugin_manager: '管插件',
  subagent: '派子代理', subagent_fork: '派子代理', comfy_run: '提交出图',
  comfy_result: '取出图', comfy_status: '查ComfyUI', modlens_read_image: '看图',
  ask_user_question: '问你问题', read_image: '看图', create_goal: '建目标',
  update_goal: '改目标', get_goal: '看目标',
};
const toolLabel = (n) => (n ? TOOL_CN[n] || n : '');

const VERB = {
  web_search: '搜索', web_fetch: '读网页', read: '读取', write: '修改', edit: '修改',
  grep: '查找', glob: '查找', pwsh: '执行', bash: '执行', plugin_manager: '装插件',
  comfy_run: '出图', comfy_result: '取图', comfy_upscale: '放大',
  modlens_read_image: '识图', read_image: '识图', subagent: '派子代理', subagent_fork: '派子代理',
  ask_user_question: '等确认', todo_write: '整理计划', present: '交付', skill: '翻技能',
  job_output: '看后台任务', job_list: '列后台任务', job_kill: '停任务',
  load_workspace_dependencies: '查环境',
};
const verbOf = (n) => (n ? VERB[n] || '干活' : '');

function clip(s, n) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/** 脱敏：命令/错误里可能出现 token、key、认证头 */
function redact(s) {
  let out = String(s ?? '');
  // Fail closed for credential-bearing headers and URL query strings.
  out = out.replace(/\b(Authorization|Cookie|Set-Cookie|Proxy-Authorization)\s*[:=]\s*[^"'\r\n]*/gi, '$1: <redacted>');
  out = out.replace(/(https?:\/\/)[^\s/"'@]+:[^\s/"'@]+@/gi, '$1<redacted>@');
  out = out.replace(/(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]*/gi, '$1?<redacted>');
  out = out.replace(/Bearer\s+[^\s"',;]+/gi, 'Bearer <redacted>');
  out = out.replace(/(sk|pk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}/g, '<redacted-key>');
  out = out.replace(/((?:[\w-]*(?:api[_-]?key|token|secret|password|passwd|pwd|access[_-]?key|credential)[\w-]*)\s*(?:[:=]\s*|\s+))(?:"[^"]*"|'[^']*'|[^\s"',;&]+)/gi, '$1<redacted>');
  return out;
}

const hhmmss = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
};

// —— 日志读取 ——

function frameOffsets(buf, limit, fromEnd) {
  const pos = [];
  if (fromEnd) {
    for (let i = buf.length - 4; i >= 0 && pos.length < limit; i--) {
      if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) pos.push(i);
    }
    pos.reverse();
  } else {
    const max = Math.min(buf.length - 4, 65536);
    for (let i = 0; i < max && pos.length < limit; i++) {
      if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) pos.push(i);
    }
  }
  return pos;
}

function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* 截断行 */ }
  }
  return out;
}

function readTail(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return []; }
  const pos = frameOffsets(buf, Infinity, true);
  const chunks = [];
  for (let k = 0; k < pos.length; k++) {
    const seg = buf.subarray(pos[k], k + 1 < pos.length ? pos[k + 1] : buf.length);
    try { chunks.push(zlib.zstdDecompressSync(seg).toString('utf8')); } catch { /* 半截帧 */ }
  }
  return parseLines(chunks.join(''));
}

function readHeadTitle(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, 65536, 0);
    const b = buf.subarray(0, n);
    const pos = frameOffsets(b, 40, false);
    let out = '';
    for (let k = 0; k < pos.length; k++) {
      const seg = b.subarray(pos[k], k + 1 < pos.length ? pos[k + 1] : b.length);
      try { out += zlib.zstdDecompressSync(seg).toString('utf8'); } catch { /* 忽略 */ }
    }
    let title = '';
    for (const e of parseLines(out)) {
      if (e.type === 'session/title' && e.data?.title) title = e.data.title;
    }
    return title;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* 忽略 */ } }
  }
}

// —— 状态推导 ——

function derive(sid, events, logUpdatedAt) {
  if (!events.length) return null;

  let maxTurn = -1;
  for (const e of events) {
    const t = e.data?.turn;
    if (typeof t === 'number' && t > maxTurn) maxTurn = t;
  }
  const nowMs = Date.now();
  const FRESH_MS = 120000; // 报错只在 2 分钟内有效

  let curTurn = -1;
  let turnStartedAt = 0;
  let lastEventAt = 0;
  let lastTurnEndAt = 0;
  let lastStep = 0;
  let title = '';
  let todos = null;
  let planUpdatedAt = 0;
  let recentActivity = null;
  let recentDispatch = null;
  let lastSay = '';
  let lastTool = null;
  let lastActionResultAt = 0;
  let lastResult = null;
  let failureStreak = 0;
  let failedTool = null;
  let actionStartedAt = 0;
  let actionName = '';
  const errs = [];
  const actions = [];
  const jobs = new Map();
  const pending = new Map(); // callId -> { name, time }

  const sameTurn = (e) => {
    if (!e.time || nowMs - e.time > FRESH_MS) return false;
    const t = e.data?.turn;
    if (typeof t === 'number' && maxTurn >= 0) return t === maxTurn;
    return maxTurn < 0 || curTurn === maxTurn;
  };

  for (const e of events) {
    if (e.time) lastEventAt = Math.max(lastEventAt, e.time);
    const evTurn = e.data?.turn;
    if (typeof evTurn === 'number') curTurn = evTurn;

    switch (e.type) {
      case 'turn/start':
        pending.clear(); lastTool = null; lastActionResultAt = 0; lastStep = 0; todos = null; planUpdatedAt = 0; recentActivity = null; recentDispatch = null; lastSay = ''; lastResult = null; failureStreak = 0; failedTool = null;
        turnStartedAt = e.time || 0;
        break;
      case 'turn/end':
        pending.clear();
        lastTurnEndAt = e.time || 0;
        break;
      case 'step/start':
        if (typeof e.data?.step === 'number') lastStep = e.data.step;
        break;
      case 'session/title':
        if (e.data?.title) title = e.data.title;
        break;
      case 'todo/write':
        if (Array.isArray(e.data?.todos) && (curTurn === maxTurn || maxTurn < 0)) { todos = e.data.todos; planUpdatedAt = e.time || 0; }
        break;
      case 'assistant/message': {
        const c = Array.isArray(e.data?.message?.content) ? e.data.message.content : [];
        const txt = c.filter((x) => x?.type === 'text').map((x) => x.text || '').join(' ').trim();
        if (txt) lastSay = txt;
        break;
      }
      case 'tool/call': {
        lastTool = e.data;
        const id = e.data?.callId;
        if (id && (evTurn === undefined || evTurn === maxTurn)) pending.set(id, { name: e.data?.name || '', time: e.time || 0, args: e.data?.arguments });
        if (sameTurn(e)) {
          if (['subagent','subagent_fork'].includes(e.data?.name)) recentDispatch = { at:e.time, callId:id || '', name:e.data.name };
          actions.push({
            name: e.data?.name || '',
            verb: verbOf(e.data?.name),
            tool: toolLabel(e.data?.name),
            arg: redact(argsSummary(e.data?.arguments, e.data?.name)),
            time: e.time ? hhmmss(e.time) : '',
            at: e.time || 0,
          });
        }
        break;
      }
      case 'tool/result': {
        const id = e.data?.message?.toolCallId;
        if (evTurn === undefined || evTurn === maxTurn) {
          const call = id ? pending.get(id) : null;
          if (call && e.time && call.time && e.time >= call.time) {
            let a; try { a=typeof call.args==='string'?JSON.parse(call.args):call.args; } catch {}
            const kind=toolActivity(call.name,typeof a?.command==='string'?a.command:'');
            if (['read','modify','search','collaborate','download','test','draw','plan','deliver'].includes(kind)) {
              const rawTarget=a?.file_path??a?.path;
              const target=['read','modify'].includes(kind)&&typeof rawTarget==='string'&&redact(rawTarget)===rawTarget?narrativeFile(rawTarget):'';
              recentActivity={kind,at:e.time,startedAt:call.time,callId:id,name:call.name,target,ok:typeof e.data?.message?.isError==='boolean'?!e.data.message.isError:null};
            }
            if (recentDispatch?.callId===id && e.data?.message?.isError===true) recentDispatch=null;
          }
          if (call && typeof e.data?.message?.isError === 'boolean' && e.time) {
            const ok = !e.data.message.isError;
            const recovered = ok && failedTool === call.name && failureStreak > 0;
            failureStreak = ok ? 0 : failureStreak + 1;
            failedTool = ok ? null : call.name;
            lastResult = { at:e.time, ok, failureStreak, recovered };
          } else { lastResult = null; failureStreak = 0; failedTool = null; }
          if (id) pending.delete(id); lastActionResultAt = e.time || lastActionResultAt;
        }
        if (e.data?.message?.isError && sameTurn(e)) {
          const body = (Array.isArray(e.data.message.content) ? e.data.message.content : []).map((x) => x?.text || '').join(' ');
          errs.push({
            level: 'error',
            tool: toolLabel(lastTool?.name),
            text: clip(redact(String(body || '工具失败').split('\n')[0]), 110),
            time: hhmmss(e.time),
            at: e.time || 0,
          });
        }
        break;
      }
      case 'llm/retry':
        if (sameTurn(e)) {
          const f = e.data?.failure || {};
          errs.push({
            level: 'warn',
            tool: '',
            text: '模型重试：' + clip(redact(f.message || f.code || 'unknown'), 90),
            time: hhmmss(e.time),
            at: e.time || 0,
          });
        }
        break;
      case 'job/settled': {
        const d = e.data || {};
        const rec = d.jobId ? jobs.get(d.jobId) : null;
        if (rec) {
          rec.finishedAt = d.finishedAt || e.time || 0;
          rec.status = d.status || 'completed';
          rec.detail = clip(redact(d.detail || ''), 40);
          // DSH 对非零退出也记 completed，真正的结果只在 detail 里
          const m = /exit code:\s*(-?\d+)/i.exec(d.detail || '');
          rec.exitCode = m ? Number(m[1]) : null;
          rec.ok =
            rec.exitCode !== null
              ? rec.exitCode === 0
              : rec.status === 'completed'
                ? null
                : false;
        }
        if (d.error && sameTurn(e)) {
          errs.push({
            level: 'error',
            tool: '后台任务',
            text: '任务失败：' + clip(redact(d.error), 100),
            time: hhmmss(e.time),
            at: e.time || 0,
          });
        }
        break;
      }
      case 'job/registered': {
        const d = e.data || {};
        if (d.jobId) {
          jobs.set(d.jobId, {
            jobId: d.jobId,
            label: clip(redact(d.label || ''), 60),
            activityKind: jobCommandKind(d.label),
            rawLabel: redact(d.label || ''), // 仅供内部解析输出路径，不下发给客户端
            startedAt: d.startedAt || e.time || 0,
            finishedAt: 0,
            status: 'running',
            callId: d.toolCall?.callId || '',
            owner: d.owner || sid,
            detail: '',
          });
        }
        break;
      }
      default:
        break;
    }
  }

  // 谁还在跑：有 tool/call 无配对 tool/result
  let runningCall = null;
  for (const [id, v] of pending) runningCall = { id, ...v };

  const running = !!turnStartedAt && (!lastTurnEndAt || turnStartedAt > lastTurnEndAt);
  const actionRunning = !!runningCall;
  if (actionRunning) {
    actionName = runningCall.name;
    actionStartedAt = runningCall.time || actionStartedAt;
  }

  let runState;
  if (!running && !actionRunning) runState = 'idle';
  else if (actionRunning) runState = 'tool';
  else if (lastActionResultAt && lastEventAt === lastActionResultAt) runState = 'post-tool';
  else runState = 'thinking';

  let command = '';
  try { const a = typeof runningCall?.args === 'string' ? JSON.parse(runningCall.args) : runningCall?.args; command = typeof a?.command === 'string' ? a.command : ''; } catch {}
  const activityKind = actionRunning ? toolActivity(actionName, command) : '';
  let narrativeTarget = '';
  if (['read','modify'].includes(activityKind) && ['read','write','edit'].includes(actionName)) {
    try { const a=typeof runningCall.args==='string'?JSON.parse(runningCall.args):runningCall.args; const p=a?.file_path ?? a?.path; if(typeof p==='string' && redact(p)===p) narrativeTarget=narrativeFile(p); } catch {}
  }
  const actionArg = actionRunning ? clip(redact(argsSummary(typeof runningCall.args === 'object' ? JSON.stringify(runningCall.args) : runningCall.args, actionName)), 44) : '';
  const doing =
    actionRunning
      ? { title: '执行 ' + toolLabel(actionName), detail: lastStep ? '第 ' + lastStep + ' 步' : '' }
      : runState === 'idle'
        ? { title: '空闲 · 上一轮已结束', detail: lastTool ? '最后动作：' + toolLabel(lastTool.name) : '' }
        : runState === 'post-tool'
          ? { title: '处理工具结果', detail: lastStep ? '第 ' + lastStep + ' 步' : '' }
          : { title: '思考中', detail: lastStep ? '第 ' + lastStep + ' 步' : '' };

  const plan = (todos || []).filter(t=>t && typeof t==='object').map((t) => ({
    title: clip(redact(t.content), 46),
    state: t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'doing' : 'todo',
  }));

  const recentErrors = errs.filter((e) => e.at && nowMs - e.at <= FRESH_MS).slice(-3);

  // 运行中的任务永不驱逐，已结束的只保留最近 5 个（避免长任务被新任务挤掉）
  const allJobs = [...jobs.values()];
  const runningJobs = allJobs.filter((j) => !j.finishedAt);
  const endedJobs = allJobs
    .filter((j) => j.finishedAt)
    .sort((a, b) => b.finishedAt - a.finishedAt)
    ;
  // Recent failures must not disappear just because five other jobs finish.
  const retainedEnded = endedJobs.filter((j,i)=>i<5 || (j.finishedAt>=nowMs-120000 && j.ok===false));
  const pickedJobs = [...runningJobs, ...retainedEnded];

  return {
    sessionId: sid,
    title: clip(redact(title), 100),
    turn: maxTurn,
    runState,
    turnStartedAt,
    actionStartedAt,
    actionName,
    activityKind, actionArg, narrativeTarget, lastResult,
    doing,
    verb: actionRunning ? verbOf(actionName) : '',
    plan, planUpdatedAt, recentActivity, recentDispatch,
    actions: actions.slice(-5),
    lastSayPreview: clip(redact(lastSay), 60),
    lastEventAt,
    logUpdatedAt,
    collectorAt: nowMs,
    lastStep,
    jobs: pickedJobs.map((j) => ({
      jobId: j.jobId,
      activityKind: j.activityKind,
      label: j.label,
      rawLabel: j.rawLabel || j.label, // 内部解析用，落盘前删除
      startedAt: j.startedAt,
      finishedAt: j.finishedAt || 0,
      status: j.finishedAt ? j.status : 'running',
      detail: j.detail || '',
      exitCode: j.exitCode === undefined ? null : j.exitCode,
      ok: j.ok === undefined ? null : j.ok,
      owner: j.owner,
      callId: j.callId,
    })),
    errors: recentErrors,
  };
}

function argsSummary(raw, toolName) {
  if (!raw) return '';
  try {
    const o = JSON.parse(raw);
    const prefer = ['file_path', 'path', 'pattern', 'url', 'prompt', 'instruction', 'command'];
    const order = [...prefer.filter((k) => k in o), ...Object.keys(o).filter((k) => !prefer.includes(k))];
    const parts = [];
    for (const k of order) {
      const v = o[k];
      if (typeof v === 'string') {
        let s = redact(v);
        if (k === 'command') s = commandWord(s) || s;
        if (/[\\/]/.test(s) && s.length > 40) {
          const seg = s.split(/[\\/]/).filter(Boolean);
          s = '…/' + seg.slice(-2).join('/');
        }
        parts.push(clip(redact(s), 44));
        if (prefer.includes(k)) break;
      } else if (Array.isArray(v)) parts.push(k + '[' + v.length + ']');
      else if (v && typeof v === 'object') parts.push(k + '{…}');
      else if (v !== undefined) parts.push(String(v));
      if (parts.length >= 2) break;
    }
    return parts.join(' · ');
  } catch {
    return clip(redact(raw), 40);
  }
}

function commandWord(cmd) {
  try {
    for (const line of String(cmd).split('\n')) {
      let t = line.trim();
      if (!t) continue;
      // 反复剥掉行首的变量赋值（含引号值与 && / ; 连接符），再取第一个真正的命令词
      for (;;) {
        const next = t.replace(/^[A-Za-z_$][\w$]*\s*=\s*("[^"]*"|'[^']*'|[^\s&;|]+)\s*(?:&&|;|\|)?\s*/, '');
        if (next === t) break;
        t = next.trim();
      }
      if (!t) continue;
      const tokens = t.replace(/^&\s*/, '').split(/\s+/).filter(Boolean);
      for (const raw of tokens) {
        const tok = raw.replace(/^["']|["']$/g, '');
        if (!tok || tok.startsWith('$') || tok.includes('=')) continue;
        if (/[\\/]/.test(tok)) {
          const base = tok.split(/[\\/]/).pop();
          if (base) return clip(base, 40);
          continue;
        }
        return clip(tok, 40);
      }
    }
  } catch { /* 忽略 */ }
  return '';
}

// —— 落盘：原子写 + 有界缓存 ——

const cache = new Map(); // file -> { mtimeMs, size, data }
const lastSig = new Map();
const lastBeatAt = new Map();
const fileTrack = new Map(); // jobId -> { size, at, speed }

/** 从后台任务命令里推断输出文件（只认明确写了路径的） */
function guessOutputPath(label) {
  const m = String(label || '').match(/(?:^|\s)(?:-o|--output|--out|-OutFile)\s+(?:"([^"]+)"|'([^']+)'|([^\s"'|>]+))|(?:^|\s)>\s*(?:"([^"]+)"|'([^']+)'|([^\s"'|>]+))/i);
  const p = m?.slice(1).find(Boolean) || '';
  return /[$%`]/.test(p) ? '' : p;
}

function attachFileProgress(jobList, now, sid = '') {
  for (const j of jobList) {
    const key = JSON.stringify([sid, j.jobId, j.startedAt]);
    delete j.file;
    if (j.status !== 'running') { fileTrack.delete(key); continue; }
    const p = guessOutputPath(j.rawLabel || j.label);
    // Never resolve relative paths against the collector's own working directory.
    if (!p || !path.isAbsolute(p) || /[<>]/.test(p) || p.startsWith('\\\\') || p.startsWith('//')) { fileTrack.delete(key); continue; }
    let st;
    try { st = fs.statSync(p); } catch { fileTrack.delete(key); continue; }
    if (!st.isFile()) { fileTrack.delete(key); continue; }
    const identity = [p, st.dev, st.ino, st.birthtimeMs].join('|');
    let prev = fileTrack.get(key);
    if (prev && (prev.identity !== identity || st.size < prev.size)) prev = null;
    const delta = prev ? Math.max(0, st.size-prev.size) : 0;
    const speed = delta && now>prev.at ? Math.round(delta*1000/(now-prev.at)) : 0;
    const lastGrowthAt = delta>0 ? now : prev?.lastGrowthAt || null;
    fileTrack.set(key,{identity,size:st.size,at:now,lastGrowthAt});
    // Logical length cannot establish transferred bytes, even if initially zero.
    j.file = {name:clip(redact(path.basename(p)),100),sizeBytes:st.size,precise:false,observedOnly:st.size,deltaBytes:delta,speedBps:speed,lastGrowthAt};
  }
}

function atomicWrite(file, text) {
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
    return false;
  }
}

function evictCache() {
  if (cache.size <= CACHE_MAX) return;
  const entries = [...cache.entries()].sort((a, b) => (a[1].mtimeMs || 0) - (b[1].mtimeMs || 0));
  for (let i = 0; i < entries.length - CACHE_MAX; i++) {
    cache.delete(entries[i][0]);
    lastSig.delete(entries[i][0]);
    lastBeatAt.delete(entries[i][0]);
  }
}

function runOnce() {
  fs.mkdirSync(OUT, { recursive: true });
  const now = Date.now();
  const summary = [];
  let written = 0;

  let dirs = [];
  try { dirs = fs.readdirSync(ROOT); } catch { dirs = []; }

  for (const dir of dirs) {
    const base = path.join(ROOT, dir);
    let subs;
    try { subs = fs.readdirSync(base); } catch { continue; }

    for (const sid of subs) {
      if (!/^session-[A-Za-z0-9_-]{1,72}$/.test(sid)) continue;
      const file = path.join(base, sid, 'session.v4.jsonl.zstd');
      let st;
      try { st = fs.statSync(file); } catch { continue; }

      const cached = cache.get(file);
      const fresh = cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size;
      let data = fresh ? cached.data : null;

      if (!data) {
        const events = readTail(file);
        if (!events.length) continue;
        try { data = derive(sid, events, st.mtimeMs); } catch { data = null; }
        if (!data) continue;
        if (!data.title) data.title = clip(redact(readHeadTitle(file)),100);
        cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
      }

      // 活跃判定：日志 30 分钟内写过，或这一轮还没结束
      const running = data.runState !== 'idle' || (data.jobs || []).some(j=>j.status==='running');
      if (!running && !(data.jobs || []).some(j=>j.status==='running') && now - st.mtimeMs > ACTIVE_MS) continue;

      attachFileProgress(data.jobs || [], now, sid);
      data.errors = (data.errors || []).filter(e=>e.at && now-e.at<=120000);

      // 采集器自己的心跳：每次都刷新（客户端据此判断"采集器是否在线"）
      data.collectorAt = now;
      data.logUpdatedAt = st.mtimeMs;

      // 落盘副本去掉 rawLabel（只用于内部解析输出路径），缓存里要保留供下轮使用
      const outData = {
        ...data,
        jobs: (data.jobs || []).map(({ rawLabel, ...rest }) => ({...rest, health:jobHealth(rest,now)})),
      };
      outData.health = judgeHealth(outData, now);
      outData.recentCue = recentCue(outData,now);
      outData.speech = narrativeFor({data:outData,activity:activityOf(outData,null,false),rows:outData.jobs,healthKey:outData.health.key,now});

      const sig = JSON.stringify({ ...outData, collectorAt: 0 });
      const beatDue = now - (lastBeatAt.get(file) || 0) > 25000;
      if (lastSig.get(file) !== sig || beatDue) {
        if (atomicWrite(path.join(OUT, sid + '.json'), JSON.stringify(outData, null, 2))) { lastSig.set(file, sig); lastBeatAt.set(file, now); written++; }
      }

      summary.push({
        sid,
        title: clip(data.title || '未命名会话', 28),
        state: data.runState,
        action: data.verb || '',
        startedAt: data.actionStartedAt || data.turnStartedAt || 0,
        running,
        logAge: Math.max(0, Math.round((now - st.mtimeMs) / 1000)),
      });
    }
  }

  evictCache();
  for (const [key,v] of fileTrack) if(now-v.at>120000) fileTrack.delete(key);
  const activeIds = new Set(summary.map(x=>x.sid+'.json'));
  // Cache entries for deleted logs must not survive indefinitely.
  for (const file of cache.keys()) if (!fs.existsSync(file)) { cache.delete(file); lastSig.delete(file); lastBeatAt.delete(file); }
  for (const name of fs.readdirSync(OUT)) if(name.startsWith('session-') && name.endsWith('.json') && !activeIds.has(name)) { try { fs.unlinkSync(path.join(OUT,name)); } catch {} }

  const sumFile = path.join(OUT, '_summary.json');
  const sumSig = JSON.stringify(summary);
  if (lastSig.get('_summary') !== sumSig || now-(lastBeatAt.get('_summary')||0)>25000) {
    if(atomicWrite(sumFile, JSON.stringify({ collectorAt: now, sessions: summary }, null, 2))) { lastSig.set('_summary', sumSig); lastBeatAt.set('_summary',now); }
  }
  return written;
}

// —— 启动 ——

function acquireLock() {
  fs.mkdirSync(dataDir(), {recursive:true});
  const claim = () => { try { fs.writeFileSync(LOCK,String(process.pid),{flag:'wx'}); return true; } catch(e) { if(e.code!=='EEXIST') throw e; return false; } };
  if(claim()) return true;
  const guard=LOCK+'.recover';
  try { fs.mkdirSync(guard); } catch { return false; }
  try {
    let pid;
    try { pid=Number(fs.readFileSync(LOCK,'utf8')); } catch { return claim(); }
    if(!Number.isSafeInteger(pid)||pid<=0) return false; // malformed lock requires manual verification
    try { process.kill(pid,0); return false; } catch(e) { if(e.code!=='ESRCH') return false; }
    try { fs.unlinkSync(LOCK); } catch(e) { if(e.code!=='ENOENT') throw e; }
    return claim();
  } finally { try { fs.rmdirSync(guard); } catch {} }
}
function judgeHealth(d, now=Date.now()) { return healthOf(d,null,d?.jobs||[],now); }

export { derive, judgeHealth, redact, argsSummary, commandWord, attachFileProgress, guessOutputPath, runOnce };

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (!invokedDirectly) {
  // 被 import（测试用）：不启动循环
} else if (process.argv.includes('once')) {
  const n = runOnce();
  console.log('written', n, '->', OUT);
} else {
  if (!acquireLock()) {
    console.log('watcher already running, exiting');
    process.exit(0);
  }
  process.on('exit', () => { try { if(Number(fs.readFileSync(LOCK,'utf8'))===process.pid) fs.unlinkSync(LOCK); } catch {} });
  process.on('SIGTERM',()=>process.exit(0));
  process.on('SIGINT',()=>process.exit(0));

  runOnce();
  setInterval(() => {
    try { runOnce(); } catch { /* 单轮失败不影响进程 */ }

  }, CYCLE_MS);
  console.log('watcher v3 (activity monitor) started ->', OUT);
}
