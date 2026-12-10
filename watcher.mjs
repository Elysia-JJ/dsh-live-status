// 实况采集器 v3 —— V1.2.0 活性监测版
//
// 设计要点（对应验收要求）：
// - 三路独立时间戳：collectorAt（采集器心跳）/ logUpdatedAt（日志最后写入）/ lastEventAt（最后事件）
// - 所有时长都用「绝对起始时间」表达，客户端自己算差值，刷新/切会话不重置
// - 原子写：先写 .tmp 再 rename，客户端永远读不到半截 JSON
// - 缓存有界：会话缓存按最近访问时间淘汰
// - 不生成任何拟人独白（可能造成状态误判）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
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

const TAIL_FRAMES = 320;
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
  // 认证头：连 scheme 一起吃掉，避免只替换 scheme 留下 token
  out = out.replace(/\b(Authorization|Cookie|Set-Cookie)\s*[:=]\s*(?:Bearer|Basic|Token)?\s*[^\s"',;]+/gi, '$1: <redacted>');
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer <redacted>');
  out = out.replace(/(sk|pk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}/g, '<redacted-key>');
  out = out.replace(/((?:api[_-]?key|token|secret|password|passwd|pwd|access[_-]?key)\s*[:=]\s*)["']?[^\s"',;&]{4,}/gi, '$1<redacted>');
  // URL 里的 query token / key
  out = out.replace(/([?&](?:token|key|api_key|apikey|access_token|sig|signature)=)[^&\s"']+/gi, '$1<redacted>');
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
  const pos = frameOffsets(buf, TAIL_FRAMES, true);
  let out = '';
  for (let k = 0; k < pos.length; k++) {
    const seg = buf.subarray(pos[k], k + 1 < pos.length ? pos[k + 1] : buf.length);
    try { out += zlib.zstdDecompressSync(seg).toString('utf8'); } catch { /* 半截帧 */ }
  }
  return parseLines(out);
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
  let lastSay = '';
  let lastTool = null;
  let lastActionResultAt = 0;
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
    return true;
  };

  for (const e of events) {
    if (e.time) lastEventAt = Math.max(lastEventAt, e.time);
    const evTurn = e.data?.turn;
    if (typeof evTurn === 'number') curTurn = evTurn;

    switch (e.type) {
      case 'turn/start':
        turnStartedAt = e.time || 0;
        break;
      case 'turn/end':
        lastTurnEndAt = e.time || 0;
        break;
      case 'step/start':
        if (typeof e.data?.step === 'number') lastStep = e.data.step;
        break;
      case 'session/title':
        if (e.data?.title) title = e.data.title;
        break;
      case 'todo/write':
        if (Array.isArray(e.data?.todos) && (curTurn === maxTurn || maxTurn < 0)) todos = e.data.todos;
        break;
      case 'assistant/message': {
        const c = e.data?.message?.content || [];
        const txt = c.filter((x) => x.type === 'text').map((x) => x.text || '').join(' ').trim();
        if (txt) lastSay = txt;
        break;
      }
      case 'tool/call': {
        lastTool = e.data;
        const id = e.data?.callId;
        if (id) pending.set(id, { name: e.data?.name || '', time: e.time || 0 });
        if (sameTurn(e)) {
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
        if (id) pending.delete(id);
        lastActionResultAt = e.time || lastActionResultAt;
        if (e.data?.message?.isError && sameTurn(e)) {
          const body = (e.data.message.content || []).map((x) => x.text || '').join(' ');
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
                ? true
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

  const doing =
    actionRunning
      ? { title: '执行 ' + toolLabel(actionName), detail: lastStep ? '第 ' + lastStep + ' 步' : '' }
      : runState === 'idle'
        ? { title: '空闲 · 上一轮已结束', detail: lastTool ? '最后动作：' + toolLabel(lastTool.name) : '' }
        : runState === 'post-tool'
          ? { title: '处理工具结果', detail: lastStep ? '第 ' + lastStep + ' 步' : '' }
          : { title: '思考中', detail: lastStep ? '第 ' + lastStep + ' 步' : '' };

  const plan = (todos || []).slice(0, 8).map((t) => ({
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
    .slice(0, 5);
  const pickedJobs = [...runningJobs, ...endedJobs].slice(0, 12);

  return {
    sessionId: sid,
    title,
    turn: maxTurn,
    runState,
    turnStartedAt,
    actionStartedAt,
    actionName,
    doing,
    verb: actionRunning ? verbOf(actionName) : '',
    plan,
    actions: actions.slice(-5),
    lastSayPreview: clip(lastSay, 60),
    lastEventAt,
    logUpdatedAt,
    collectorAt: nowMs,
    lastStep,
    jobs: pickedJobs.map((j) => ({
      jobId: j.jobId,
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
    errors: recentErrors.map(({ at, ...rest }) => rest),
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
        let s = v;
        if (k === 'command') s = commandWord(s) || s;
        if (/[\\/]/.test(s) && s.length > 40) {
          const seg = s.split(/[\\/]/).filter(Boolean);
          s = '…/' + seg.slice(-2).join('/');
        }
        parts.push(clip(s, 44));
        if (prefer.includes(k)) break;
      } else if (Array.isArray(v)) parts.push(k + '[' + v.length + ']');
      else if (v && typeof v === 'object') parts.push(k + '{…}');
      else if (v !== undefined) parts.push(String(v));
      if (parts.length >= 2) break;
    }
    return parts.join(' · ');
  } catch {
    return clip(raw, 40);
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
  if (!label) return '';
  const patterns = [
    /(?:^|\s)(?:-o|--output|--out)\s+["']?([^\s"']+)/i,
    /-OutFile\s+["']?([^\s"']+)/i,
    /(?:>|--dir-out)\s*["']?([^\s"'|>]+)/,
  ];
  for (const re of patterns) {
    const m = label.match(re);
    if (m) return m[1];
  }
  return '';
}

/** 给运行中的后台任务补上「输出文件增长」证据：只报已下载量与速度，不编百分比 */
function attachFileProgress(jobList, now) {
  for (const j of jobList) {
    if (j.status !== 'running') continue;
    const p = guessOutputPath(j.rawLabel || j.label);
    if (!p) continue;
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (!st.isFile()) continue;

    const prev = fileTrack.get(j.jobId);
    let speed = 0;
    let lastGrowthAt = prev && prev.lastGrowthAt ? prev.lastGrowthAt : now;
    if (prev) {
      const dt = Math.max(0.5, (now - prev.at) / 1000);
      const delta = st.size - prev.size;
      const inst = delta > 0 ? delta / dt : 0;
      speed = prev.speed ? prev.speed * 0.6 + inst * 0.4 : inst;
      // 只有文件真的变大才更新「最近增长时间」，否则它应该持续变老
      if (delta > 0 || st.size > 0 && !prev.lastGrowthAt) lastGrowthAt = now;
    }
    fileTrack.set(j.jobId, { size: st.size, at: now, speed, lastGrowthAt });

    // 首次观测时文件就非空：可能是预分配 / 断点续传 / 别人的旧文件。
    // 这种情况不能把 stat.size 当成"已下载量"，只能报"已观测到"。
    const firstSize = prev ? prev.firstSize : st.size;
    const fromEmpty = prev ? prev.fromEmpty : st.size === 0;
    if (prev) prev.firstSize = firstSize;
    else fileTrack.get(j.jobId).firstSize = firstSize;
    fileTrack.get(j.jobId).fromEmpty = fromEmpty;

    j.file = {
      name: p.split(/[\\/]/).pop(),
      sizeBytes: st.size,
      // 只有从 0 开始增长的文件，size 才等价于"已下载"
      precise: fromEmpty,
      observedOnly: fromEmpty ? 0 : firstSize,
      deltaBytes: prev ? Math.max(0, st.size - prev.size) : 0,
      speedBps: Math.round(speed),
      lastGrowthAt,
    };
  }
}

function atomicWrite(file, text) {
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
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
      if (!sid.startsWith('session-')) continue;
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
        if (!data.title) data.title = readHeadTitle(file);
        cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
      }

      // 活跃判定：日志 30 分钟内写过，或这一轮还没结束
      const running = data.runState !== 'idle';
      if (!running && now - st.mtimeMs > ACTIVE_MS) continue;

      attachFileProgress(data.jobs || [], now);

      // 独白：只做语气，不参与任何判定
      const planDone = (data.plan || []).filter((p) => p.state === 'done').length;
      data.speech = speechFor(
        data.runState,
        data.actionName,
        data.turnStartedAt ? Math.round((now - data.turnStartedAt) / 1000) : null,
        planDone,
        (data.plan || []).length,
        (data.errors || []).length > 0,
      );

      // 采集器自己的心跳：每次都刷新（客户端据此判断"采集器是否在线"）
      data.collectorAt = now;
      data.logUpdatedAt = st.mtimeMs;

      // 落盘副本去掉 rawLabel（只用于内部解析输出路径），缓存里要保留供下轮使用
      const outData = {
        ...data,
        jobs: (data.jobs || []).map(({ rawLabel, ...rest }) => rest),
      };
      outData.health = judgeHealth(outData, now);

      const sig = JSON.stringify({ ...outData, collectorAt: 0 });
      const beatDue = now - (lastBeatAt.get(file) || 0) > 25000;
      if (lastSig.get(file) !== sig || beatDue) {
        atomicWrite(path.join(OUT, sid + '.json'), JSON.stringify(outData, null, 2));
        lastSig.set(file, sig);
        lastBeatAt.set(file, now);
        written++;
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

  const sumFile = path.join(OUT, '_summary.json');
  const sumSig = JSON.stringify(summary);
  if (lastSig.get('_summary') !== sumSig) {
    atomicWrite(sumFile, JSON.stringify({ collectorAt: now, sessions: summary }, null, 2));
    lastSig.set('_summary', sumSig);
  }
  return written;
}

// —— 启动 ——

function acquireLock() {
  fs.mkdirSync(dataDir(), { recursive: true });
  let pid = 0;
  try { pid = Number(fs.readFileSync(LOCK, 'utf8')); } catch { pid = 0; }
  let fresh = false;
  try { fresh = Date.now() - fs.statSync(LOCK).mtimeMs < 60000; } catch { fresh = false; }

  if (fresh && pid && pid !== process.pid) {
    try {
      process.kill(pid, 0);
      return false; // 已有实例活着
    } catch { /* 陈旧 pid，接管 */ }
  }
  try { fs.writeFileSync(LOCK, String(process.pid), 'utf8'); } catch { /* 忽略 */ }
  return true;
}

/**
 * 健康判定（纯函数，可单测）：只依据证据，无法判断就是 unknown。
 * 运行态和健康态是两件正交的事。
 */
function judgeHealth(d, now = Date.now()) {
  const evidence = [];
  if (!d) return { key: 'unknown', evidence: ['没有状态数据'] };

  const jobs = d.jobs || [];
  const running = jobs.filter((j) => j.status === 'running');
  const failed = jobs.filter(
    (j) => j.status === 'failed' || j.status === 'killed' || j.ok === false,
  );

  if (running.length) {
    // 只认「可观测的进展证据」：输出文件增长时间。
    // 拿不到证据的任务不能算停滞，只能算未知（避免误伤长时间静默但正常的工作）。
    const ages = [];
    let noEvidence = 0;
    for (const j of running) {
      if (j.file && j.file.lastGrowthAt) ages.push(Math.round((now - j.file.lastGrowthAt) / 1000));
      else noEvidence++;
    }
    if (!ages.length) {
      return { key: 'unknown', evidence: ['后台任务 ' + running.length + ' 个运行中，但没有可观测的进展数据'] };
    }
    const best = Math.min(...ages);
    evidence.push('后台任务 ' + running.length + ' 个运行中，最近文件增长 ' + best + ' 秒前');
    if (noEvidence) evidence.push('另有 ' + noEvidence + ' 个任务无进展数据（不计入判定）');
    if (best <= 120) return { key: 'ok', evidence };
    return { key: 'suspect', evidence: [...evidence, '超过 2 分钟没有文件增长'] };
  }
  if (failed.length) {
    evidence.push('后台任务异常 ' + failed.length + ' 个');
    return { key: 'failed', evidence };
  }
  if (d.runState === 'idle') return { key: 'ok', evidence: ['本轮已结束'] };

  const logAge = d.lastEventAt ? Math.round((now - d.lastEventAt) / 1000) : null;
  if (logAge !== null) evidence.push('最近事件 ' + logAge + ' 秒前');
  if (d.actionStartedAt) evidence.push('当前动作已持续 ' + Math.round((now - d.actionStartedAt) / 1000) + ' 秒');

  if (d.runState === 'thinking' || d.runState === 'post-tool') {
    if (logAge !== null && logAge > 300) return { key: 'suspect', evidence: [...evidence, '超过 5 分钟没有任何事件'] };
    if (logAge !== null && logAge > 120) return { key: 'suspect', evidence: [...evidence, '超过 2 分钟没有事件'] };
    return { key: 'ok', evidence };
  }
  if (d.runState === 'tool' && logAge !== null && logAge > 600) {
    return { key: 'suspect', evidence: [...evidence, '工具执行超过 10 分钟且无新事件'] };
  }
  return { key: 'ok', evidence };
}

/** 进程栏里的那一句内心独白：只是语气，不参与状态判定，也不写进证据 */
function speechFor(runState, actionName, ageSec, planDone, planTotal, hasError) {
  const pick = (arr, seed) => arr[Math.abs(seed) % arr.length];
  const seed = (ageSec || 0) + (actionName ? actionName.length * 7 : 0) + planDone * 13;

  if (actionName === 'subagent' || actionName === 'subagent_fork') return '亿万鲸子，冲锋！';
  if (hasError) return pick(['「这里报错，我看看」', '「先别慌，查一下」', '「这条不对，重来」'], seed);
  if (runState === 'idle') return pick(['「收工」', '「这轮就这样」', '「先放着」'], seed);
  if (runState === 'post-tool') return pick(['「结果拿到了」', '「嗯，跟我想的一样」', '「数据不错」'], seed);
  if (runState === 'tool') {
    if (actionName === 'pwsh' || actionName === 'bash') return pick(['「跑一下」', '「先看看它怎么说」', '「试一次」'], seed);
    if (actionName === 'read' || actionName === 'grep' || actionName === 'glob') return pick(['「翻一下」', '「找找看」'], seed);
    if (actionName === 'write' || actionName === 'edit') return pick(['「改这里」', '「补上」'], seed);
    if (actionName === 'web_search' || actionName === 'web_fetch') return pick(['「查一下」', '「看看别人怎么做的」'], seed);
    return pick(['「动手」', '「来吧」'], seed);
  }
  if (planTotal && planDone >= planTotal) return pick(['「都做完了，收个尾」'], seed);
  if (ageSec !== null && ageSec > 180) return pick(['「这块有点难」', '「慢慢来」'], seed);
  if (ageSec !== null && ageSec > 45) return pick(['「想清楚再动」', '「别急」'], seed);
  return pick(['「先想一下」', '「让我看看」', '「嗯……」'], seed);
}

export { derive, judgeHealth, redact, argsSummary, commandWord, attachFileProgress, guessOutputPath };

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
  process.on('exit', () => { try { fs.unlinkSync(LOCK); } catch { /* 忽略 */ } });

  runOnce();
  setInterval(() => {
    try { runOnce(); } catch { /* 单轮失败不影响进程 */ }
    try { fs.writeFileSync(LOCK, String(process.pid), 'utf8'); } catch { /* 忽略 */ }
  }, CYCLE_MS);
  console.log('watcher v3 (activity monitor) started ->', OUT);
}
