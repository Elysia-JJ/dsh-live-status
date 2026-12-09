// 实况采集器 v2：把会话日志推导成每个会话的状态文件 + 一份全局摘要
// 可独立跑：node watcher.mjs [once]
// 也被插件宿主端（index.js）spawn 起来，跟随 DSH 生命周期。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.join(os.homedir(), '.dsh', 'sessions');

// 跨平台数据目录，和宿主端 index.js 保持一致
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

const ACTIVE_MS = 10 * 60 * 1000;
const TAIL_FRAMES = 260;
const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

const TOOL_CN = {
  pwsh: '命令行', bash: '命令行', read: '读文件', write: '写文件', edit: '改文件',
  grep: '搜内容', glob: '找文件', web_search: '网页搜索', web_fetch: '抓网页',
  skill: '载技能', todo_write: '更新待办', job_output: '看后台任务', job_list: '列后台任务',
  job_kill: '停后台任务', present: '交付文件', plugin_manager: '管插件',
  subagent: '派子代理', subagent_fork: '派子代理', comfy_run: '提交出图',
  comfy_result: '取出图', comfy_status: '查ComfyUI', modlens_read_image: '看图',
  ask_user_question: '问你问题', read_image: '看图', load_workspace_dependencies: '查运行环境',
  create_goal: '建目标', update_goal: '改目标', get_goal: '看目标',
};
const toolLabel = (n) => (n ? TOOL_CN[n] || n : '');

// 工具 -> 正在做什么（心跳用）
const VERB = {
  web_search: '搜索',
  web_fetch: '读网页',
  read: '读取',
  write: '修改',
  edit: '修改',
  grep: '查找',
  glob: '查找',
  pwsh: '执行',
  bash: '执行',
  plugin_manager: '装插件',
  comfy_run: '出图',
  comfy_result: '取图',
  comfy_upscale: '放大',
  modlens_read_image: '识图',
  read_image: '识图',
  subagent: '派子代理',
  subagent_fork: '派子代理',
  ask_user_question: '等确认',
  todo_write: '整理计划',
  present: '交付',
  skill: '翻技能',
  job_output: '看后台任务',
  job_list: '看后台任务',
  job_kill: '停任务',
  load_workspace_dependencies: '查环境',
};
const verbOf = (n) => VERB[n] || '干活';

// 从一段话里提取条目，当作「计划草稿」：支持 - / 1. / 表格行
function planFromText(text) {
  if (!text) return [];
  const lines = String(text).split('\n');
  const sep = /^\|[\s:|-]+\|?\s*$/;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let title = '';
    const li = line.match(/^\s*(?:[-*•]|\d+[.、)])\s+(.{2,70})$/);
    if (li) {
      title = li[1];
    } else if (/^\s*\|/.test(line)) {
      if (sep.test((lines[i + 1] || '').trim())) continue; // 表头行跳过
      const cells = line.split('|').slice(1).map((s) => s.trim()).filter(Boolean);
      const cell = cells.find((c) => !/^\d+$/.test(c) && !/^:?-{2,}/.test(c)) || '';
      if (cell) title = cell;
    }
    if (!title) continue;
    const clean = title.replace(/[*`]/g, '').replace(/^【|】$/g, '').trim();
    if (clean.length < 2) continue;
    out.push({ title: clip(clean, 46), state: 'todo' });
    if (out.length >= 6) break;
  }
  return out;
}

// —— 拟人独白（自动配音，状态为真、话是模板）——
const VOICE = {
  open: ['来了，先看看你要什么', '行，我先摸一下底', '这活儿得想清楚从哪下手', '先别急着动手，我看看地形'],
  thinkShort: [
    '嗯…这里得掂量一下',
    '我有个思路，先验一验',
    '这步我其实没太大把握',
    '等等，我好像想岔了',
    '让我把刚才那条线捋直',
    '差一点，差一点就对上了',
  ],
  thinkLong: [
    '想得有点久，但这题确实绕',
    '我在里面转了两圈，快出来了',
    '要不你先干别的，我这边还要一会儿',
    '不是卡住，是在权衡两条路',
    '脑子里过了三遍，还是觉得有坑',
    '给我点时间，我不想糊弄过去',
  ],
  result: ['出来了，我看看对不对', '嗯，这个结果挺干净', '好像不太对，我再瞅一眼', '跑通了，比我预想的顺利'],
  repeat: ['又是命令行，今天跑了小一打', '来回折腾一个文件，有点烦', '这几步在打转，换个思路', '重复劳动，但也没别的办法'],
  work: ['试试 {arg}', '跑一下 {arg}，看它怎么说', '动手：{arg}', '第 {step} 步，{arg}', '我先拿 {arg} 试个水深'],
  edit: ['改 {file}，就几行', '{file} 这里得动一下', '给 {file} 补个判断', '又是 {file}，有点熟了'],
  idle: ['水面很静，我歇会儿', '没事，我在', '想好了叫我', '闲着，但没走神', '你要是有别的活，我也能接'],
  idleLate: ['夜深了，我守着', '这个点还没睡？', '夜里安静，正好干活'],
  stalled: ['怎么没动静了', '有点久，我看看是不是卡了'],
  spawn: ['亿万鲸子，冲锋！'],
  err: ['糟了，出岔子', '这里报错，我看看', '没跑通，我回头调', '嗯？这次失败有点意外'],
};

function pick(arr, seed) {
  let x = 0;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) >>> 0;
  return arr[x % arr.length];
}

function fill(tpl, ctx) {
  return tpl
    .replace(/\{arg\}/g, ctx.arg || '手头的东西')
    .replace(/\{file\}/g, ctx.file || '这个文件')
    .replace(/\{step\}/g, ctx.step ? String(ctx.step) : '?');
}

function autoVoice(data) {
  const act = data.activity || {};
  const sec = act.thinkStart ? Math.max(0, Math.round((Date.now() - act.thinkStart) / 1000)) : 0;
  const acts = data.actions || [];
  const doing = data.doing || {};

  const lastAct = acts[acts.length - 1] || {};
  const rawArg = String(lastAct.arg || '').trim();
  const fileGuess = /[\\/]/.test(rawArg) ? rawArg.split(/[\\/]/).pop() : '';
  const stepMatch = String(doing.detail || '').match(/第\s*(\d+)\s*步/);
  const ctx = {
    arg: rawArg.replace(/^\.\.\./, ''),
    file: fileGuess,
    step: stepMatch ? Number(stepMatch[1]) : 0,
  };

  // —— 先判断「此刻是什么时刻」，再挑台词 ——
  const errNow = (data.errors || []).some((e) => e.level === 'error');
  const tool = act.runningTool || '';
  // 连续三步同一个动作 → 枯燥感
  const tailVerbs = acts.slice(-3).map((a) => a.verb);
  const repeat =
    tailVerbs.length === 3 && tailVerbs[0] && tailVerbs[0] === tailVerbs[1] && tailVerbs[1] === tailVerbs[2];

  let moment;
  if (errNow) moment = 'err';
  else if (act.state === 'idle') moment = 'idle';
  else if (tool === 'subagent' || tool === 'subagent_fork') moment = 'spawn';
  else if (tool === 'write' || tool === 'edit') moment = 'edit';
  else if (tool) moment = repeat ? 'repeat' : 'work';
  else if (act.state === 'stalled') moment = 'stalled';
  else if (act.state === 'thinking') {
    if (acts.length === 0) moment = 'open'; // 本轮还没动过手
    else if (sec > 90) moment = 'thinkLong';
    else if (doing.title === '处理工具结果') moment = 'result';
    else moment = 'thinkShort';
  } else moment = 'thinkShort';

  // 种子带「时刻 + 已做步数」，所以做一步换一句；长时间思考则保持稳定
  const p = 'v' + (data.turn || 0) + ':' + acts.length + ':' + moment + ':' + tool;

  const pools = {
    open: VOICE.open,
    thinkShort: VOICE.thinkShort,
    thinkLong: VOICE.thinkLong,
    result: VOICE.result,
    work: VOICE.work,
    repeat: VOICE.repeat,
    edit: VOICE.edit,
    spawn: VOICE.spawn,
    stalled: VOICE.stalled,
    err: VOICE.err,
    idle: VOICE.idle,
  };

  if (moment === 'idle') {
    const h = new Date().getHours();
    const pool = h >= 22 || h < 5 ? VOICE.idleLate.concat(VOICE.idle) : VOICE.idle;
    return { text: fill(pick(pool, p), ctx), source: 'auto' };
  }

  // 派子代理固定一句，不做轮换
  if (moment === 'spawn') {
    return { text: VOICE.spawn[0], source: 'auto' };
  }

  const pool = pools[moment] || VOICE.thinkShort;
  return { text: fill(pick(pool, p), ctx), source: 'auto' };
}

function clip(s, n) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// 命令只留“动作词”：跳过赋值行与 $变量，路径取文件名
function commandWord(raw) {
  try {
    const o = JSON.parse(raw);
    const c = o.command || o.cmd || '';
    if (typeof c !== 'string') return '';
    for (const line of c.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      if (/^[A-Za-z_$][\w$]*\s*=/.test(t)) continue; // 赋值行
      const tokens = t.replace(/^&\s*/, '').split(/\s+/).filter(Boolean);
      for (const raw2 of tokens) {
        const tok = raw2.replace(/^["']|["']$/g, '');
        if (!tok || tok.startsWith('$') || tok.includes('=')) continue;
        if (/[\\/]/.test(tok)) {
          const base = tok.split(/[\\/]/).pop();
          if (base) return clip(base, 40);
          continue;
        }
        return clip(tok, 40);
      }
    }
    return '';
  } catch {
    return '';
  }
}

function argsSummary(raw, toolName) {
  const word = commandWord(raw);
  if (word) return word;
  try {
    const o = JSON.parse(raw);
    const prefer = ['file_path', 'path', 'pattern', 'url', 'prompt', 'instruction'];
    const order = [...prefer.filter((k) => k in o), ...Object.keys(o).filter((k) => !prefer.includes(k))];
    const parts = [];
    for (const k of order) {
      const v = o[k];
      if (typeof v === 'string') {
        let s = v;
        if (/[\\/]/.test(s) && s.length > 40) {
          const seg = s.split(/[\\/]/).filter(Boolean);
          s = '…/' + seg.slice(-2).join('/');
        }
        parts.push(clip(s, 44));
        if (prefer.includes(k)) break; // 文件类工具只留路径，不掺内容
      } else if (Array.isArray(v)) parts.push(k + '[' + v.length + ']');
      else if (v && typeof v === 'object') parts.push(k + '{…}');
      else if (v !== undefined) parts.push(String(v));
      if (parts.length >= 2) break;
    }
    return clip(parts.join(' · '), 48);
  } catch {
    return '';
  }
}

const hhmmss = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
};

function tailEvents(file) {  const buf = fs.readFileSync(file);
  const pos = [];
  for (let i = buf.length - 4; i >= 0 && pos.length < TAIL_FRAMES; i--) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) pos.push(i);
  }
  pos.reverse();
  let out = '';
  for (let k = 0; k < pos.length; k++) {
    const seg = buf.subarray(pos[k], k + 1 < pos.length ? pos[k + 1] : buf.length);
    try { out += zlib.zstdDecompressSync(seg).toString('utf8'); } catch { /* 半截帧 */ }
  }
  const events = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { /* 截断行 */ }
  }
  return events;
}

// 会话标题写在日志开头，尾部取不到时从头部补
function headTitle(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, 65536, 0);
    fs.closeSync(fd);
    const b = buf.subarray(0, n);
    const pos = [];
    for (let i = 0; i < b.length - 4 && pos.length < 40; i++) {
      if (b[i] === MAGIC[0] && b[i + 1] === MAGIC[1] && b[i + 2] === MAGIC[2] && b[i + 3] === MAGIC[3]) pos.push(i);
    }
    let out = '';
    for (let k = 0; k < pos.length; k++) {
      const seg = b.subarray(pos[k], k + 1 < pos.length ? pos[k + 1] : b.length);
      try { out += zlib.zstdDecompressSync(seg).toString('utf8'); } catch { /* 半截帧 */ }
    }
    let title = '';
    for (const line of out.split('\n')) {
      try {
        const e = JSON.parse(line);
        if (e.type === 'session/title' && e.data?.title) title = e.data.title;
      } catch { /* 忽略 */ }
    }
    return title;
  } catch { /* 忽略 */ }
  return '';
}

function derive(sid, events) {
  if (!events.length) return null;

  let turnStartSeq = -1, lastTurnStart = -1, lastTurnEnd = -1, maxTurn = -1;
  let lastTitle = '', todos = null, goal = '', lastSay = '';
  let lastTool = null, lastEventAt = 0, lastType = '', thinkStart = 0, lastStep = 0;
  const errs = [], actions = [];
  const callNames = new Map();
  const pendingCalls = new Map();
  let curTurn = -1;
  const nowMs = Date.now();

  for (const e of events) {
    if (e.type === 'turn/start') turnStartSeq = e.seq ?? -1;
    const t = e.data?.turn;
    if (typeof t === 'number' && t > maxTurn) maxTurn = t;
  }
  // 同一个轮次才算「本轮」：turn/start 落在窗口外时，seq 过滤会失效
  // 再加 2 分钟时限：新一轮事件还没落盘时，旧错误也不会赖着不走
  const FRESH_MS = 120000;
  const sameTurn = (e) => {
    if (e.time && nowMs - e.time > FRESH_MS) return false;
    const t = e.data?.turn;
    if (typeof t === 'number' && maxTurn >= 0) return t === maxTurn;
    if (turnStartSeq >= 0) return (e.seq ?? 0) > turnStartSeq;
    return e.time ? nowMs - e.time < FRESH_MS : false;
  };

  events.forEach((e, i) => {
    if (e.time) lastEventAt = Math.max(lastEventAt, e.time);
    lastType = e.type;
    if (e.type === 'step/start' && typeof e.data?.step === 'number') lastStep = e.data.step;
    const evTurn = e.data?.turn;
    if (typeof evTurn === 'number') curTurn = evTurn;
    if (e.type === 'turn/start') lastTurnStart = i;
    if (e.type === 'turn/end') lastTurnEnd = i;
    if (e.type === 'session/title' && e.data?.title) lastTitle = e.data.title;
    // 只认本轮的待办：todo/write 本身不带 turn，用它前面最近一条带 turn 的事件判断
    if (e.type === 'todo/write' && Array.isArray(e.data?.todos) && (curTurn === maxTurn || maxTurn < 0)) {
      todos = e.data.todos;
    }
    if (e.type === 'goal/change' && e.data?.objective) goal = e.data.objective;
    if (e.type === 'tool/call') {
      lastTool = e.data;
      if (e.data?.callId) {
        callNames.set(e.data.callId, e.data.name);
        pendingCalls.set(e.data.callId, { name: e.data.name, time: e.time || 0 });
      }
      if (sameTurn(e)) {
        actions.push({
          tool: toolLabel(e.data?.name),
          verb: verbOf(e.data?.name),
          arg: argsSummary(e.data?.arguments, e.data?.name),
          time: e.time ? hhmmss(e.time) : '',
        });
      }
    }
    if (e.type === 'tool/result') {
      const id = e.data?.message?.toolCallId;
      if (id) pendingCalls.delete(id);
    }
    if (e.type === 'assistant/message') {
      const c = e.data?.message?.content || [];
      const txt = c.filter((x) => x.type === 'text').map((x) => x.text || '').join(' ').trim();
      if (txt) lastSay = txt;
      if (!thinkStart && c.some((x) => x.type === 'reasoning')) thinkStart = e.time || 0;
      if (txt) thinkStart = 0;
    }
    if (e.type === 'tool/result' && e.data?.message?.isError && sameTurn(e)) {
      const body = (e.data.message.content || []).map((x) => x.text || '').join(' ');
      const tool = callNames.get(e.data.message.toolCallId) || '';
      const firstLine = String(body || '工具失败').split('\n')[0];
      errs.push({
        level: 'error',
        tool: toolLabel(tool),
        text: clip(firstLine, 110),
        time: hhmmss(e.time),
      });
    }
    if (e.type === 'llm/retry' && sameTurn(e)) {
      const f = e.data?.failure || {};
      errs.push({ level: 'warn', text: '模型重试：' + clip(f.message || f.code || 'unknown', 90), time: hhmmss(e.time) });
    }
    if (e.type === 'job/settled' && e.data?.error && sameTurn(e)) {
      errs.push({ level: 'error', text: '后台任务失败：' + clip(e.data.error, 100), time: hhmmss(e.time) });
    }
  });

  const running = lastTurnStart > lastTurnEnd;
  const now = Date.now();
  const ageMs = now - lastEventAt;

  // 有 tool/call 还没有配对的 tool/result → 这个工具此刻真的在跑
  let pendingTool = null;
  for (const v of pendingCalls.values()) pendingTool = v;

  let doing;
  const stepTag = lastStep ? '第 ' + lastStep + ' 步' : '';
  if (pendingTool) {
    doing = {
      title: '执行 ' + toolLabel(pendingTool.name),
      detail: stepTag,
    };
  } else if (!running) {
    doing = { title: '空闲 · 上一轮已结束', detail: lastTool ? '最后动作：' + toolLabel(lastTool.name) : '' };
  } else if (lastType === 'tool/result') {
    doing = { title: '处理工具结果', detail: stepTag || (lastTool ? '来自 ' + toolLabel(lastTool.name) : '') };
  } else {
    doing = { title: '思考中', detail: stepTag ? stepTag + ' · 正在想下一步' : '正在想下一步' };
  }
  // 独白只用我自己写的那句（带轮次、2 分钟内），否则走自动配音
  // 注：不再把「最近说」写进状态文件，面板也不需要它

  // 计划只来自本轮待办，不做任何推算替代
  const plan = (todos || []).slice(0, 8).map((t) => ({
    title: clip(t.content, 46),
    state: t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'doing' : 'todo',
  }));

  const thinkingNow =
    running && !pendingTool && (doing.title === '思考中' || doing.title === '处理工具结果');
  const editingNow = !!pendingTool && (pendingTool.name === 'edit' || pendingTool.name === 'write');
  const verb = pendingTool ? verbOf(pendingTool.name) : '';
  const thinkStartedAt = thinkingNow ? thinkStart || lastEventAt : 0;

  return {
    sessionId: sid,
    title: lastTitle,
    auto: true,
    turn: maxTurn,
    planTurn: plan.length ? maxTurn : -1,
    doing,
    verb,
    plan,
    actions: actions.slice(-5),
    activity: {
      tool: pendingTool ? toolLabel(pendingTool.name) : lastTool ? toolLabel(lastTool.name) : '',
      lastVerb: lastTool ? verbOf(lastTool.name) : '',
      runningTool: pendingTool ? pendingTool.name : '',
      ts: pendingTool ? pendingTool.time || lastEventAt : lastEventAt || now,
      thinkStart: thinkStartedAt,
      state: !running && !pendingTool
        ? 'idle'
        : pendingTool
          ? editingNow
            ? 'editing'
            : 'working'
          : thinkingNow
            ? 'thinking'
            : ageMs > 20000
              ? 'stalled'
              : 'working',
    },
    errors: errs.slice(-3),
    updated: now,
  };
}

// 缓存：文件没变就不重新解压
const cache = new Map();
const lastWritten = new Map();
const lastWrittenAt = new Map();

function runOnce() {
  fs.mkdirSync(OUT, { recursive: true });
  const now = Date.now();
  const summary = [];
  let written = 0;

  for (const dir of fs.readdirSync(ROOT)) {
    const base = path.join(ROOT, dir);
    let subs;
    try { subs = fs.readdirSync(base); } catch { continue; }
    for (const sid of subs) {
      if (!sid.startsWith('session-')) continue;
      const file = path.join(base, sid, 'session.v4.jsonl.zstd');
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      if (now - st.mtimeMs > ACTIVE_MS) continue;

      const key = file;
      const prev = cache.get(key);
      let data;
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
        data = prev.data; // 没变，复用
      } else {
        try { data = derive(sid, tailEvents(file)); } catch { data = null; }
        if (data && !data.title) data.title = headTitle(file);
        // 同一轮内待办滚出采样窗口时沿用；进入新一轮就清空
        if (data && !data.plan.length && prev?.data?.plan?.length && prev.data.turn === data.turn) {
          data.plan = prev.data.plan;
          data.planTurn = prev.data.planTurn;
        }
        cache.set(key, { mtimeMs: st.mtimeMs, size: st.size, data });
      }
      if (!data) continue;

      // 我手写的真话只在「正在干活」时用；空闲时退回自动配音，避免话和状态对不上
      let voice = null;
      if (data.activity.state !== 'idle') {
        try {
          const vf = path.join(OUT, sid + '.voice.json');
          const vst = fs.statSync(vf);
          if (Date.now() - vst.mtimeMs < 2 * 60 * 1000) {
            const v = JSON.parse(fs.readFileSync(vf, 'utf8').replace(/^\uFEFF/, ''));
            // 必须带 turn 且与本轮一致，否则作废（防止上一轮的话赖着不走）
            const turnOk = typeof v.turn === 'number' && v.turn === data.turn;
            if (v && typeof v.text === 'string' && v.text.trim() && turnOk) {
              voice = { text: clip(v.text, 90), source: 'me' };
            }
          }
        } catch { /* 没有手写独白 */ }
      }
      data.voice = voice || autoVoice(data);
      data.updated = Date.now(); // 写盘时间：客户端用它判断采集器是否还在线

      // 比对时忽略 updated；内容没变也要每 25 秒回写一次，让客户端知道采集器还活着
      const sig = JSON.stringify({ ...data, updated: 0 });
      const changed = lastWritten.get(sid) !== sig;
      const beatDue = Date.now() - (lastWrittenAt.get(sid) || 0) > 25000;
      if (changed || beatDue) {
        try { fs.writeFileSync(path.join(OUT, sid + '.json'), JSON.stringify(data, null, 2), 'utf8'); } catch { /* 写失败跳过 */ }
        lastWritten.set(sid, sig);
        lastWrittenAt.set(sid, Date.now());
        written++;
      }

      const age = Math.max(0, Math.round((Date.now() - data.activity.ts) / 1000));
      summary.push({
        sid,
        title: clip(data.title || '未命名会话', 28),
        state: data.activity.state,
        detail: clip(data.doing.title + (data.doing.detail ? ' · ' + data.doing.detail : ''), 46),
        age,
      });
    }
  }

  summary.sort((a, b) => String(a.state).localeCompare(String(b.state)));
  const sumJson = JSON.stringify({ updated: Date.now(), sessions: summary }, null, 2);
  const sumPath = path.join(OUT, '_summary.json');
  if (lastWritten.get('_summary') !== sumJson) {
    try { fs.writeFileSync(sumPath, sumJson, 'utf8'); lastWritten.set('_summary', sumJson); } catch { /* ignore */ }
  }
  return written;
}

if (process.argv.includes('once')) {
  console.log('written:', runOnce(), '->', OUT);
} else {
  // 单实例锁：宿主端可能重复拉起，这里挡掉第二个
  const DIR = path.dirname(OUT);
  fs.mkdirSync(DIR, { recursive: true });
  const LOCK = path.join(DIR, 'watcher.pid');
  let running = false;
  try {
    const st = fs.statSync(LOCK);
    const pid = Number(fs.readFileSync(LOCK, 'utf8'));
    // 锁超过 60 秒没刷新，视为陈旧锁（比如上一次 DSH 崩溃留下的），直接接管
    const fresh = Date.now() - st.mtimeMs < 60000;
    if (fresh && pid && pid !== process.pid) {
      process.kill(pid, 0);
      running = true;
    }
  } catch {
    running = false;
  }
  if (running) {
    console.log('watcher already running, exiting');
    process.exit(0);
  }
  try { fs.writeFileSync(LOCK, String(process.pid), 'utf8'); } catch { /* 忽略 */ }
  process.on('exit', () => { try { fs.unlinkSync(LOCK); } catch { /* 忽略 */ } });

  runOnce();
  setInterval(() => {
    try { runOnce(); } catch { /* keep alive */ }
    // 每轮刷新锁文件的 mtime，表示"我还活着"
    try { fs.writeFileSync(LOCK, String(process.pid), 'utf8'); } catch { /* 忽略 */ }
  }, 3000);
  console.log('watcher v2 started ->', OUT);
}
