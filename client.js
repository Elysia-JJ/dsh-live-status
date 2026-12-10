window.__ModuleLoader__.load({
  id: 'dsh-live-status',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const API = '/api/live-status';

    // 运行状态（Agent 在做什么）
    const RUN_WORD = {idle:'空闲',thinking:'思考中','post-tool':'处理结果',execute:'执行中',waiting:'等你',read:'读取中',modify:'修改中',search:'搜索中',download:'下载中',test:'测试中',draw:'绘图中',collaborate:'协作中',output:'输出中',plan:'整理计划',observe:'查看后台',deliver:'交付中',unknown:'状态未知'};
    // 健康状态（有没有实际进展）——与运行状态正交
    const HEALTH = {
      ok: { word: '活动正常', color: 'var(--dsh-success, #22c55e)' },
      waiting: { word: '正常等待', color: 'var(--dsh-warning, #f59e0b)' },
      suspect: { word: '疑似停滞', color: 'var(--dsh-warning, #f59e0b)' },
      failed: { word: '执行失败', color: 'var(--dsh-danger, #ef4444)' },
      unknown: { word: '状态未知', color: 'var(--dsh-muted, #8b95a5)' },
    };

    // 配色：默认深色；宿主如果提供了 CSS 变量则优先用宿主的
    const LIGHT = false;

    const C = {
      green: 'var(--dsh-success, ' + (LIGHT ? '#16a34a' : '#22c55e') + ')',
      amber: 'var(--dsh-warning, ' + (LIGHT ? '#d97706' : '#f59e0b') + ')',
      red: 'var(--dsh-danger, ' + (LIGHT ? '#dc2626' : '#ef4444') + ')',
      blue: 'var(--dsh-accent, ' + (LIGHT ? '#2563eb' : '#3b82f6') + ')',
      muted: 'var(--dsh-muted, ' + (LIGHT ? '#5b6673' : '#8b95a5') + ')',
      border: 'var(--dsh-border, ' + (LIGHT ? 'rgba(0,0,0,0.14)' : 'rgba(127,127,127,0.28)') + ')',
      panel: 'var(--dsh-surface, ' + (LIGHT ? 'rgba(255,255,255,0.98)' : 'rgba(24,26,32,0.97)') + ')',
      text: 'var(--dsh-text, ' + (LIGHT ? '#1f2933' : '#e8ecf3') + ')',
      quote: LIGHT ? '#7c5a12' : '#9aa7bb',
      shadow: LIGHT ? '0 12px 32px rgba(15,23,42,0.18)' : '0 12px 32px rgba(0,0,0,0.35)',
    };

    function sessionIdOf(props) {
      const p = props || {};
      const s = p.sessionId || (p.session && p.session.id) || p.id || p.sessionID;
      return typeof s === 'string' && s.length ? s : '';
    }

    const nowSec = (ms) => (ms ? Math.max(0, Math.round((Date.now() - ms) / 1000)) : null);

    function fmtAge(sec) {
      if (sec === null) return '—';
      if (sec < 60) return sec + ' 秒';
      if (sec < 3600) return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
      return Math.floor(sec / 3600) + ' 时 ' + Math.floor((sec % 3600) / 60) + ' 分';
    }

    function fmtBytes(n) {
      if (!n || n < 0) return '0 B';
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
      if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
      return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    }

    function useSessionData(sid) {
      const [data, setData] = React.useState(null);
      const [missing, setMissing] = React.useState(false);
      const [err, setErr] = React.useState(false);
      const [, tick] = React.useState(0);

      React.useEffect(() => {
        setData(null);
        setMissing(false);
        setErr(false);
        if (!sid) return undefined;
        let alive = true;
        let loading = false;
        const load = () => {
          if(loading) return;
          loading = true;
          fetch(API + '?sid=' + encodeURIComponent(sid) + '&t=' + Date.now(), { credentials: 'same-origin' })
            .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
            .then((t) => {
              if (!alive) return;
              try {
                const parsed = JSON.parse(t);
                if (parsed && parsed.missing) { setMissing(true); return; }
                setData(parsed);
                setMissing(false);
                setErr(false);
              } catch { setErr(true); }
            })
            .catch(() => { if (alive) setErr(true); }).finally(()=>{loading=false;});
        };
        load();
        const a = setInterval(load, 2000);
        const b = setInterval(() => tick((x) => x + 1), 1000);
        return () => { alive = false; clearInterval(a); clearInterval(b); };
      }, [sid]);

      return { data, missing, err };
    }

    // BEGIN SHARED HEALTH (generated from health.mjs)
// Shared source for collector and generated inline DSH browser module.
function jobHealth(j, now = Date.now()) {
  const exit = j.exitCode ?? (/exit code:\s*(-?\d+)/i.exec(j.detail || '')?.[1] ?? null);
  if (j.ok === false || (exit !== null && Number(exit) !== 0) || ['failed','killed','cancelled','canceled'].includes(j.status)) return {key:'failed', evidence:['任务明确失败或停止']};
  if (j.status !== 'running') return {key:'unknown', evidence:[exit !== null && Number(exit) === 0 ? '退出码 0' : '任务已结束，结果需确认']};
  const at = Number(j.lastGrowthAt || 0); // host output growth, never logical file length
  if (at > 0 && at <= now) {
    const age = Math.floor((now-at)/1000);
    return {key:age <= 120 ? 'ok':'suspect', evidence:['最近宿主输出增加 '+age+' 秒前（不代表下载字节）']};
  }
  const f = j.file;
  if (f?.lastGrowthAt && now-f.lastGrowthAt > 120000) return {key:'suspect', evidence:['曾观测到文件长度变化，目前超过 2 分钟未增长；不能确认传输状态']};
  return {key:'unknown', evidence:[f ? '仅有文件长度观测，无法确认实际传输' : '无可靠任务活动证据']};
}
function recentFailures(d,rows=[],now=Date.now()) {
  return rows.filter(j=>jobHealth(j,now).key==='failed' && j.status!=='running' && (Number.isFinite(j.finishedAt) && j.finishedAt>0 && j.finishedAt<=now && now-j.finishedAt<=120000 && (!d?.turnStartedAt || j.finishedAt>=d.turnStartedAt)));
}
function healthOf(d, live = null, rows = d?.jobs || [], now = Date.now()) {
  if (!d || !Number.isFinite(d.collectorAt) || d.collectorAt <= 0 || d.collectorAt > now+5000 || now-d.collectorAt > 45000) return {key:'unknown',evidence:['采集器状态缺失或停更']};
  const running = rows.filter(j=>j.status==='running');
  const relevant = rows.filter(j=>j.status==='running' || j.status==='unknown');
  const states = relevant.map(j=>jobHealth(j,now));
  const failures=recentFailures(d,rows,now);
  const latestSuccess=Math.max(0,...rows.filter(j=>j.status==='completed' && (j.ok===true || j.exitCode===0) && jobHealth(j,now).key!=='failed' && j.finishedAt<=now && j.finishedAt>=(d.turnStartedAt||0)).map(j=>j.finishedAt||0));
  const unresolvedLatest=failures.filter(j=>!j.finishedAt || j.finishedAt>=latestSuccess);
  const evidence = ['采集器心跳 '+Math.max(0,Math.floor((now-d.collectorAt)/1000))+' 秒前'];
  if(failures.length) evidence.push('近期后台失败 '+failures.length+' 项；历史失败不代表当前动作失败，也未确认修复');
  if(unresolvedLatest.length && !running.length && !live?.waiting && d.actionName!=='ask_user_question') return {key:'failed',evidence:[...evidence,'最近已结束任务存在明确失败']};
  for (const k of ['failed','suspect']) if(states.some(s=>s.key===k)) return {key:k,evidence:[...evidence,...states.filter(s=>s.key===k).flatMap(s=>s.evidence)]};
  if (relevant.some(j=>j.status==='unknown')) return {key:'unknown',evidence:[...evidence,'存在状态未确认的后台任务']};
  if (running.length) {
    const active=running.map(j=>jobHealth(j,now));
    const key=active.every(s=>s.key==='ok')?'ok':'unknown';
    return {key,evidence:[...evidence,...active.flatMap(s=>s.evidence)]};
  }
  if (live?.waiting || (d.runState==='tool' && d.actionName==='ask_user_question')) return {key:'waiting',evidence:[...evidence,'宿主等待用户交互']};
  if (live && typeof live.running==='boolean' && live.running !== (d.runState!=='idle')) return {key:'unknown',evidence:[...evidence,'宿主与日志运行状态不一致']};
  if (d.runState==='idle') return {key:'unknown',evidence:[...evidence,'本轮已结束；不代表任务成功']};
  if (!d.lastEventAt || d.lastEventAt>now) return {key:'unknown',evidence:[...evidence,'缺少可靠事件时间']};
  const age=Math.floor((now-d.lastEventAt)/1000);
  evidence.push('最近日志事件 '+age+' 秒前（非进度保证）');
  if(age>(d.runState==='tool'?600:120)) return {key:'suspect',evidence};
  return {key:'unknown',evidence};
}
    // END SHARED HEALTH

    // BEGIN SHARED ACTIVITY
// Pure, shared activity classification. Never infer health from activity labels.
function commandKind(command) {
  const text=String(command || '').trim();
  // Only recognize an explicit command at the start; avoid claiming later pipeline steps are active.
  const m=/^(?:&\s+)?(?:["']([^"']+)["']|([^\s;&|]+))(?:\s+|$)/.exec(text);
  const name=(m?.[1] || m?.[2] || '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/,'');
  const args=text.slice(m?.[0].length || 0).trim();
  if (['curl','aria2c','wget','invoke-webrequest','iwr','start-bitstransfer'].includes(name)) {
    // curl is also used for API requests; require explicit output or remote-name option.
    if (name==='curl' && !/(?:^|\s)(?:-o\s|--output(?:\s|=)|-O(?:\s|$)|--remote-name(?:\s|$))/.test(args)) return 'execute';
    if (['invoke-webrequest','iwr'].includes(name) && !/(?:^|\s)-outfile\s/i.test(args)) return 'execute';
    return 'download';
  }
  if (['pytest','vitest','jest','mocha','ctest'].includes(name) || /^(?:npm|pnpm|yarn|bun)$/.test(name) && /^(?:run\s+)?test(?:\s|$)/.test(args) || name==='node' && /^--test(?:\s|$)/.test(args) || /^python(?:3)?$/.test(name) && /^-m\s+(?:pytest|unittest)(?:\s|$)/.test(args) || name==='cargo' && /^test(?:\s|$)/.test(args)) return 'test';
  return 'execute';
}
// A background job may contain several commands. Classify its purpose, not the currently executing subcommand.
function jobCommandKind(command) {
  const text=String(command||'').trim();
  const direct=commandKind(text);
  if(direct==='download')return direct;
  // Recognize explicit shell wrappers with a literal -Command body; never inspect script files or evaluate expressions.
  const wrapper=/^(?:&\s+)?(?:["']([^"']+)["']|([^\s]+))\s+(?:(?:-NoProfile|-NonInteractive|-NoLogo)\s+)*(?:-Command|-c)\s+([\s\S]+)$/i.exec(text);
  let body=text;
  if(wrapper && /^(?:pwsh|powershell)(?:\.exe)?$/i.test((wrapper[1]||wrapper[2]).split(/[\\/]/).pop())) {
    body=wrapper[3].trim();
    if((body[0]==='"'||body[0]==="'")&&body.at(-1)===body[0])body=body.slice(1,-1);
  }
  // Split only literal top-level sequential commands. Quotes, escaped characters, comments and script blocks are not commands.
  let quote='', depth=0, part='', parts=[];
  for(let i=0;i<body.length;i++){
    const c=body[i];
    if(c==='`' || (c==='\\'&&quote==='"'&&body[i+1]==='"')){part+=c+(body[++i]||'');continue;}
    if(quote){part+=c;if(c===quote){if(body[i+1]===quote){part+=body[++i];}else quote='';}continue;}
    if(c==='"'||c==="'"){quote=c;part+=c;continue;}
    if(c==='#' && (!part.trim()||/\s$/.test(part))){while(i<body.length&&body[i]!=='\n')i++;parts.push(part);part='';continue;}
    if('({['.includes(c))depth++;
    if(')}]'.includes(c))depth=Math.max(0,depth-1);
    if(depth===0&&(c===';'||c==='\n'||c==='\r'||(c==='&'&&body[i+1]==='&'))){parts.push(part);part='';if(c==='&')i++;continue;}
    part+=c;
  }
  if(quote||depth)return direct;
  parts.push(part);
  return parts.some(v=>commandKind(v)==='download')?'download':direct;
}
function toolActivity(name, command='') {
  const map={read:'read',write:'modify',edit:'modify',grep:'search',glob:'search',web_search:'search',web_fetch:'read',skill:'read',read_image:'read',modlens_read_image:'read',subagent:'collaborate',subagent_fork:'collaborate',comfy_run:'draw',comfy_result:'read',comfy_status:'read',comfy_upscale:'draw',ask_user_question:'waiting',todo_write:'plan',job_output:'observe',job_list:'observe',present:'deliver'};
  return map[name] || (['pwsh','bash'].includes(name)?commandKind(command):'execute');
}
function activityOf(data,live,outputting,rows=[]) {
  if (!data) return 'unknown';
  if (live?.waiting) return 'waiting';
  if (live && typeof live.running==='boolean' && live.running !== (data.runState!=='idle')) return 'unknown';
  if (data.runState==='tool') {
    const kind=data.activityKind || toolActivity(data.actionName);
    // Watching an identified job is not itself downloading; only foreground command is labelled download.
    return kind;
  }
  if (data.runState==='idle') return 'idle';
  if (outputting && data.runState==='thinking') return 'output';
  return data.runState==='thinking'?'thinking':data.runState==='post-tool'?'post-tool':'unknown';
}
// Accept only numeric information in explicitly identified progress fields. Never forward raw text.
function parseProgress(value, kind) {
  if (!['download','test','draw','execute','unknown'].includes(kind)) return null;
  const valid=(n)=>typeof n==='number' && Number.isFinite(n) && n>=0;
  const pct=(n)=>valid(n)&&n<=100? n:null;
  const ratio=(a,b)=>valid(a)&&valid(b)&&b>0&&a<=b?100*a/b:null;
  if (value && typeof value==='object' && !Array.isArray(value)) {
    if (kind==='download' && valid(value.downloadedBytes) && valid(value.totalBytes)) {
      const percent=ratio(value.downloadedBytes,value.totalBytes);
      if(percent===null) return null;
      const speedBps=valid(value.speedBps)?value.speedBps:null;
      return {percent,doneBytes:value.downloadedBytes,totalBytes:value.totalBytes,speedBps,source:'宿主进度字段'};
    }
    const percent=pct(value.percent);
    if(percent!==null) return {percent,source:'宿主进度字段'};
    return null;
  }
  if(typeof value!=='string' || value.length>2000) return null;
  const s=value.trim();
  const m=/^(?:(?:progress|download(?:ing)?|下载进度|进度)\s*[:：]?\s*)?(\d{1,3}(?:\.\d{1,3})?)\s*%$/i.exec(s);
  if(m && pct(Number(m[1]))!==null) return {percent:Number(m[1]),source:'宿主进度字段'};
  // aria2 standard progress line, numeric percent only; no raw label, GID or command output leaves parser.
  const a=/^\[#[0-9a-f]+\s+\d+(?:\.\d+)?(?:B|KiB|MiB|GiB|TiB)\/\d+(?:\.\d+)?(?:B|KiB|MiB|GiB|TiB)\((\d{1,3})%\)\s+CN:\d+(?:\s+[^\r\n\]]*)?\]$/i.exec(s);
  if(kind==='download' && a && pct(Number(a[1]))!==null) return {percent:Number(a[1]),source:'宿主 aria2 进度'};
  // curl standard meter: total%, total, received%, received, xfer%, xfer, speeds and 3 time columns.
  const c=/^(\d{1,3})\s+\d+(?:\.\d+)?[kMGT]?\s+\d{1,3}\s+\d+(?:\.\d+)?[kMGT]?\s+\d{1,3}\s+\d+(?:\.\d+)?[kMGT]?\s+\d+(?:\.\d+)?[kMGT]?\s+\d+(?:\.\d+)?[kMGT]?\s+(?:\d+:\d+:\d+|--:--:--)\s+(?:\d+:\d+:\d+|--:--:--)\s+(?:\d+:\d+:\d+|--:--:--)\s+\d+(?:\.\d+)?[kMGT]?$/i.exec(s);
  if(kind==='download' && c && pct(Number(c[1]))!==null) return {percent:Number(c[1]),source:'宿主 curl 进度'};
  // A bare number, arbitrary log, file length or test percentage in an unrelated string is not evidence.
  return null;
}

// Brief, timestamped history is not a pending action. Keep a dispatch cue independent
// of later tool calls so sub-second events can be seen across both polling intervals.
function recentCue(data,now=Date.now()) {
  if(!data || !Number.isFinite(data.collectorAt) || data.collectorAt<=0 || now-data.collectorAt>45000 || data.collectorAt>now+5000) return null;
  const fresh=e=>e && Number.isFinite(e.at) && e.at>0 && e.at<=now && now-e.at<=12000 && (!data.turnStartedAt || e.at>=data.turnStartedAt);
  if(fresh(data.recentDispatch)) return {kind:'collaborate',at:data.recentDispatch.at,label:'刚刚派遣子代理',speech:'亿万鲸子，冲锋！'};
  const a=data.recentActivity;
  if(!fresh(a)) return null;
  const names={read:'读取',modify:'修改',search:'搜索',collaborate:'协作',download:'下载',test:'测试',draw:'绘图',plan:'整理计划',deliver:'交付'};
  if(!names[a.kind]) return null;
  return {kind:a.kind,at:a.at,label:'刚刚'+names[a.kind]+(a.ok===false?' · 返回错误':a.ok===true?' · 工具已返回':' · 结果未确认'),target:a.target||''};
}
// Parse only complete, recognizable downloader meter lines from an explicitly
// supplied output text field. Never accept arbitrary percentages in command output.
function parseDownloadOutput(output,kind) {
  if(kind!=='download' || typeof output?.text!=='string') return null;
  const text=output.text.slice(-16384);
  const lines=text.split(/[\r\n]+/).slice(-80);
  for(let i=lines.length-1;i>=0;i--) {
    const line=lines[i].trim();
    if(!/^\d{1,3}\s+\d/.test(line) && !/^\[#[0-9a-f]+\s/i.test(line)) continue;
    const parsed=parseProgress(line,'download');
    if(parsed && /宿主 (?:curl|aria2) 进度/.test(parsed.source)) return {...parsed,source:parsed.source.replace('宿主 ','')+'输出（最近报告）'};
  }
  return null;
}
function planSync(data,now=Date.now()) {
  const at=Number(data?.planUpdatedAt)||0;
  if(!at || at>now || !data?.plan?.length) return null;
  const age=Math.floor((now-at)/1000);
  const stale=age>=60 && data.plan.some(p=>p.state!=='done') && data.lastEventAt>at;
  return {at,age,stale};
}
    // END SHARED ACTIVITY

    // BEGIN SHARED NARRATIVE
// RC6: deterministic, local, evidence-based playful narration. No model calls.
// Never use raw commands, prompts, outputs, errors, job labels or URLs as prose.
// This module does not feed into activity/health classification.
const LINES = {
  thinking: [['小鲸脑袋正在高速运转……','先想一下，咕噜咕噜。'],['脑瓜正在整理思路。'],['脑瓜加载中，请勿拍打。']],
  read: [['翻翻看，秘密是不是藏在这里。','让我看看。'],['小鲸开始翻资料啦。'],['知识正在被鲸鲸吸入。']],
  modify: [['嘿咻，给代码缝缝补补。','改这里，再补上。'],['代码裁缝开始营业。'],['正在给代码做微创手术。']],
  search: [['捞一捞知识碎片。','找找看。'],['线索搜寻小分队出发。'],['打开鲸鱼雷达，滴滴滴。']],
  download: [['小鲸正在接收补给。','下载命令已经启动。'],['物资运输中，咕噜咕噜。'],['鲸鱼牌运输船已出发。']],
  test: [['代码啊代码，给鲸鲸一个面子。','来看看测试结果吧。'],['小鲸考官正在营业。'],['代码参加了一场随堂考试。']],
  draw: [['小鲸画笔正在工作。','正在提交绘图任务。'],['以算力为笔，以显存为墨。'],['显存献祭仪式正在进行。']],
  output: [['小鲸开始说话啦。'],['正在把文字排好队。'],['文字小分队出动。']],
  plan: [['把乱糟糟的事情排成一排。'],['待办事项，请有序排队。'],['小鲸正在整顿待办队形。']],
  observe: [['让我看看后台任务。','先看看它怎么说。'],['小鲸正在清点后台小队。'],['后台小队，报数。']],
  execute: [['嘿咻，开始执行。','跑一下。'],['命令小队已经出发。'],['小鲸的工具箱开张了。']],
  deliver: [['把劳动成果装进小盒子里。'],['小鲸打包员开始营业。'],['成果正在办理出海手续。']],
  waiting: [['等你回话呀。'],['小鲸暂停营业，等你发话。'],['鲸鲸进入待答模式。']],
  idle: [['咕噜咕噜，暂时没有新动作。','小鲸暂时休息一下。'],['小鲸暂时收工啦。'],['鲸鲸进入省电模式。']],
  'post-tool': [['结果拿到了，看看吧。'],['工具小队交卷啦。'],['结果已送达小鲸办公室。']],
  unknown: [['暂时没有足够的实况信息。'],['小鲸暂时看不清前面的情况。'],['鲸鱼雷达暂时没有新消息。']],
};
function hash32(s) { let h=2166136261; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h,16777619); } return h>>>0; }
function pickLine(kind, seed) {
  const groups=LINES[kind] || LINES.unknown;
  const roll=hash32(seed+'|tone')%100;
  const list=groups[roll<50?0:roll<85?1:2];
  return list[hash32(seed+'|line')%list.length];
}
// Only use explicitly identified source/document filenames. Suppress hidden files,
// credentials, arbitrary arguments and URLs. Even a filename is display data, not an instruction.
function narrativeFile(value) {
  if(typeof value!=='string'||value.length>4096||/[\r\n\x00-\x1f<>?*|"'`$%]/.test(value)||/\b(?:https?|file):\/\//i.test(value)) return '';
  const name=value.split(/[\\/]/).pop();
  if(!name||name.length>48||/^(?:\.|-)|(?:token|secret|passw(?:ord|d)|credential|api[-_]?key|private[-_]?key|cookie|auth|session)/i.test(name)) return '';
  return /^[\p{L}\p{N}_][\p{L}\p{N}_. -]*\.(?:[cm]?[jt]sx?|py|rs|go|java|cpp|c|h|css|html|md|txt|json|ya?ml|toml|sql|sh|ps1|vue|svelte|svg|safetensors|zip)$/iu.test(name)?name:'';
}
function validTime(t,now){return Number.isFinite(t)&&t>0&&t<=now;}
function pctFor(j){const p=j?.progress?.percent;return Number.isFinite(p)&&p>=0&&p<=100?Math.round(p*10)/10:null;}
function narrativeFor({data,activity='unknown',rows=[],healthKey='unknown',now=Date.now()}={}) {
  if(!data || !Number.isFinite(data.collectorAt) || data.collectorAt<=0 || data.collectorAt>now+5000 || now-data.collectorAt>45000 || activity==='unknown') return '小鲸暂时看不清实况，先不乱猜。';
  // Original immutable catchphrase: only an observed active subagent call triggers it.
  if (activity==='collaborate' && data.runState==='tool' && (data.actionName==='subagent' || data.actionName==='subagent_fork')) return '亿万鲸子，冲锋！';
  const seed=JSON.stringify([data.sessionId,data.turn,data.turnStartedAt,data.actionStartedAt,activity]);
  const running=rows.filter(j=>j?.status==='running');
  const downloads=running.filter(j=>j.activityKind==='download');
  const safeProgress=downloads.length===1 && !['failed','suspect'].includes(healthKey) ? pctFor(downloads[0]):null;
  const plan=Array.isArray(data.plan)?data.plan:[];
  const remaining=plan.filter(p=>p?.state==='todo'||p?.state==='doing').length;
  const t=data.lastResult;
  const resultFresh=t&&validTime(t.at,now)&&now-t.at<=120000&&(!data.turnStartedAt||t.at>=data.turnStartedAt);
  const errors=Array.isArray(data.errors)?data.errors.filter(e=>validTime(e?.at,now)&&now-e.at<=120000&&(!data.turnStartedAt||e.at>=data.turnStartedAt)):[];
  const lastEvent=validTime(data.lastEventAt,now)?data.lastEventAt:null;
  const age=lastEvent===null?null:Math.floor((now-lastEvent)/1000);
  const target=narrativeFile(data.narrativeTarget);
  if(activity==='post-tool' && resultFresh && t.ok===false) {
    if(Number.isSafeInteger(t.failureStreak)&&t.failureStreak>=2) return `连续 ${t.failureStreak} 次工具返回错误，疑惑的小鲸还在现场。`;
    return hash32(seed)%2?'坏了，这次工具返回了错误。':'唔，这次工具报错了。';
  }
  if(activity==='post-tool' && resultFresh && t.ok===true) return t.recovered===true?'呼，同类工具这次没有返回错误啦！':'工具小队交卷啦，这次未标记错误。';
  if(activity==='waiting') return pickLine('waiting',seed);
  if(['thinking','post-tool'].includes(activity) && data.recentDispatch && data.recentDispatch.at<=now && now-data.recentDispatch.at<=12000 && (!data.turnStartedAt || data.recentDispatch.at>=data.turnStartedAt)) return '亿万鲸子，冲锋！';
  if(healthKey==='failed') return '有后台任务失败，小鲸先把异常亮出来。';
  if(healthKey==='suspect') return '唔，暂时没有足够的新活动证据。';
  if(activity==='idle' && !running.length) return pickLine('idle',seed);
  if(activity==='thinking' && age!==null && age>=180) return '已经很久没观测到新动作，小鲸也无法确认进展。';
  if(activity==='thinking' && age!==null && age>=45) return '还没观测到新动作，脑瓜状态暂时未知。';
  if(activity==='thinking' && age!==null && age>=15) return '暂时没有新的执行动作，咕噜咕噜。';
  if(activity==='modify' && target) return downloads.length===1?`后台有下载任务，这边正在修改 ${target}。`:`嘿咻，正在给 ${target} 缝缝补补。`;
  if(activity==='read' && target) return `翻翻看，正在读取 ${target}。`;
  if((activity==='observe'||activity==='download'||activity==='idle') && downloads.length===1 && safeProgress!==null) return `小鲸接收补给中，宿主报告 ${safeProgress}%。`;
  if(activity==='observe' && running.length) return `后台小队报数：${running.length} 个运行中的任务。`;
  if(activity==='idle' && running.length) return `本轮结束，后台还有 ${running.length} 个任务在运行。`;
  if(activity==='plan' && remaining>0) return `还有 ${remaining} 项待办，小鲸正在整理队形。`;
  if(activity==='plan' && plan.length && plan.every(p=>p.state==='done')) return '待办均已标记完成，实际成果还要看验收。';
  if(activity==='thinking' && remaining>0 && hash32(seed)%2===0) return `还有 ${remaining} 项待办，小鲸脑瓜正在运转。`;
  if(errors.length && activity==='post-tool') return '结果到了，本轮还有近期异常记录。';
  return pickLine(activity,seed);
}
    // END SHARED NARRATIVE

    // BEGIN SHARED OUTPUT OBSERVER
// Read-only DSH jobs service adapter. Never forwards raw output or reads spill files.
const MAX_TAIL = 8192;
const MAX_AGE = 15000;
function jobsSnapshot(service) {
  try {
    const model=service?.state;
    if(!model) return null;
    const state=typeof model.getSnapshot==='function'?model.getSnapshot():model;
    return state && typeof state==='object'?state:null;
  }catch{return null;}
}
function hostJobRows(service,sid) {
  if(!service)return {rows:[],status:'service-missing'};
  const state=jobsSnapshot(service);
  if(!state || !state.rows)return {rows:[],status:'rows-unavailable'};
  const rows=state.rows instanceof Map?state.rows.get(sid):Object.prototype.hasOwnProperty.call(state.rows,sid)?state.rows[sid]:undefined;
  return Array.isArray(rows)?{rows,status:'ready'}:{rows:[],status:'rows-pending'};
}
function watchHostRows(service,sid,diagnose=()=>{}) {
  if(!sid)return ()=>{};
  if(typeof service?.watchRows!=='function'){diagnose(service?'rows-watch-unavailable':'service-missing');return ()=>{};}
  try {
    const release=service.watchRows(sid);
    if(typeof release!=='function'){diagnose('rows-release-unavailable');return ()=>{};}
    diagnose('watching');let closed=false;
    return ()=>{if(closed)return;closed=true;try{release();}catch{}};
  }catch{diagnose('rows-watch-error');return ()=>{};}
}
// Compatibility diagnostic delegates to the same decision used by production.
function targetDiagnostic(service,rowState,watchState,host,job) {
  return resolveOutputTarget({service,rowState,watchState,host,rows:[job],sid:'diagnostic',open:true,dataReady:true}).reason;
}
function outputView(service, sid, id, startedAt) {
  try {
    const state=jobsSnapshot(service);
    const get=(obj,key)=>obj instanceof Map?obj.get(key):obj&&Object.prototype.hasOwnProperty.call(obj,key)?obj[key]:undefined;
    const observed=state?.observed;
    const view=get(observed,id) ?? get(state,id);
    if(!view || typeof view.text!=='string') return null;
    if(view.sessionId!=null && view.sessionId!==sid || view.jobId!=null && view.jobId!==id || view.startedAt!=null && startedAt && Number(view.startedAt)!==startedAt) return null;
    return {text:view.text, gap:!!(view.gapBefore||view.lossy), channel:view.channel, error:!!view.error};
  }catch{return null;}
}
function meterBytes(s, aria=false) {
  const m=/^(\d+(?:\.\d+)?)([a-z]*)$/i.exec(s||'');
  if(!m)return null;
  const units=aria?{'b':0,'kib':1,'mib':2,'gib':3,'tib':4}:{'':0,k:1,m:2,g:3,t:4,p:5};
  const pow=units[m[2].toLowerCase()];
  if(pow===undefined)return null;
  const n=Number(m[1])*1024**pow;
  return Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER?Math.round(n):null;
}
function meterEta(s) {
  if(!s || s==='--:--:--')return null;
  const t=/^(\d+):(\d{2}):(\d{2})$/.exec(s);
  if(t && Number(t[2])<60 && Number(t[3])<60){const n=Number(t[1])*3600+Number(t[2])*60+Number(t[3]);return Number.isSafeInteger(n)?n:null;}
  const a=/^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
  if(!a||!a.slice(1).some(x=>x!=null))return null;
  const n=Number(a[1]||0)*86400+Number(a[2]||0)*3600+Number(a[3]||0)*60+Number(a[4]||0);return Number.isSafeInteger(n)?n:null;
}
function streamMeter(view) {
  if(!view || view.gap || typeof view.text!=='string' || (view.channel && !['stderr','stdout','log'].includes(view.channel)))return null;
  const sliced=view.text.length>MAX_TAIL;
  const tail=view.text.slice(-MAX_TAIL);
  const lines=tail.split(/[\r\n]+/);
  if(sliced)lines.shift(); // never trust a cut first line
  // curl refreshes with CR; require a terminated line. aria2 bracket is its own boundary.
  const last=lines.at(-1)?.trim()||'';
  if(last && !/^\[#[0-9a-f]+\s+.*\]$/i.test(last))lines.pop();
  const line=lines.reverse().find(l=>l.trim())?.trim();
  if(!line)return null;
  const tok=line.split(/\s+/);
  if(tok.length===12 && /^\d{1,3}$/.test(tok[0]) && /^\d{1,3}$/.test(tok[2]) && /^\d{1,3}$/.test(tok[4])){
    const total=meterBytes(tok[1]), done=meterBytes(tok[3]), sent=meterBytes(tok[5]), speed=meterBytes(tok[11]);
    const time=t=>/^(?:\d+:\d{2}:\d{2}|--:--:--)$/.test(t);
    const percent=Number(tok[2]);
    if(total>0 && done!==null && done<=total && speed!==null && sent===0 && Number(tok[4])===0 && Number(tok[0])<=100 && percent<=100 && Math.abs(percent-100*done/total)<=3 && meterBytes(tok[6])!==null && meterBytes(tok[7])===0 && tok.slice(8,11).every(time)){
      return {percent,doneBytes:done,totalBytes:total,speedBps:speed,etaSec:meterEta(tok[10]),source:'curl 输出（最近观测）',rounded:true};
    }
  }
  const a=/^\[#[0-9a-f]+\s+(\d+(?:\.\d+)?(?:B|KiB|MiB|GiB|TiB))\/(\d+(?:\.\d+)?(?:B|KiB|MiB|GiB|TiB))\((\d{1,3})%\)\s+CN:\d+(?:\s+[^\r\n\]]*)?\]$/i.exec(line);
  if(a){const done=meterBytes(a[1],true),total=meterBytes(a[2],true),percent=Number(a[3]);const speed=/\bDL:(\d+(?:\.\d+)?(?:B|KiB|MiB|GiB|TiB))\b/i.exec(line);const eta=/\bETA:([^\s\]]+)/i.exec(line);if(total>0&&done!==null&&done<=total&&percent<=100&&Math.abs(percent-100*done/total)<=3)return {percent,doneBytes:done,totalBytes:total,speedBps:speed?meterBytes(speed[1],true):null,etaSec:meterEta(eta?.[1]),source:'aria2 输出（最近观测）',rounded:true};}
  return null;
}
function viewSignature(view) {
  if(!view)return null;
  // Bounded hash, not stored raw output. Length catches identical tail appended again.
  // An incomplete trailing chunk must not refresh the previous complete meter.
  const tail=view.text.slice(-MAX_TAIL);
  const lastBreak=Math.max(tail.lastIndexOf('\r'),tail.lastIndexOf('\n'));
  const suffix=tail.slice(lastBreak+1).trim();
  const complete=/^\[#[0-9a-f]+\s+.*\]$/i.test(suffix)?tail:tail.slice(0,lastBreak+1);
  const length=complete.length?view.text.length-tail.length+complete.length:0;
  let hash=2166136261;for(const c of view.text.slice(Math.max(0,length-2048),length)){hash=Math.imul(hash^c.codePointAt(0),16777619);}
  return `${length}:${hash}:${view.gap}:${view.channel||''}`;
}
function downloadCandidates(rows) {
  return rows.filter(j=>j.status==='running'&&j.activityKind==='download'&&j.ok!==false&&(j.exitCode==null||j.exitCode===0));
}
// One decision for selection and diagnostics. A ready session roster is evidence
// even if the React watch-status update has not yet arrived; explicit watch errors
// still block. Never relax job identity or trust the collector in place of the host.
function resolveOutputTarget({service,rowState,watchState,host=[],rows=[],sid,open,dataReady,showJobs=false,openJob=''}={}) {
  const downloads=downloadCandidates(rows);
  const candidate=downloads.length===1?downloads[0]:showJobs?downloads.find(j=>j.id===openJob):null;
  const result=(reason,target=null,comparison=null)=>({reason,target,candidateId:candidate?.id??null,comparison,hostCount:host.length,downloadCount:downloads.length,watchState:watchState??'pending'});
  if(!sid)return result('session-missing');
  if(!open)return result('panel-closed');
  if(!candidate)return result(downloads.length>1?'selection-required':'no-download');
  if(!service)return result('service-missing');
  if(!dataReady)return result('collector-unavailable');
  if(watchState && watchState!=='watching')return result(watchState);
  if(rowState!=='ready')return result(rowState||'rows-unavailable');
  const matches=host.filter(j=>j.id===candidate.id);
  const row=matches.length===1?matches[0]:null;
  const finite=v=>Number.isFinite(Number(v))&&Number(v)>0?Number(v):null;
  const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,100}$/.test(v)?v:'—';
  const status=v=>['running','unknown','completed','failed','killed','cancelled','canceled'].includes(v)?v:'unknown';
  const comparison={candidateId:id(candidate.id),hostId:row?id(row.id):'—',candidateStatus:status(candidate.status),hostStatus:row?status(row.status):'—',candidateStart:finite(candidate.startedAt),hostStart:finite(row?.startedAt),collectorStart:finite(candidate.collectorIdentity?.startedAt),hostMatches:matches.length};
  if(matches.length>1)return result('host-id-ambiguous',null,comparison);
  if(!row)return result('host-id-missing',null,comparison);
  if(row.status!=='running'||row.ok===false||(row.exitCode!=null&&row.exitCode!==0))return result('host-not-running',null,comparison);
  const started=finite(candidate.startedAt),hostStarted=finite(row.startedAt);
  if(started===null||hostStarted===null)return result('host-start-missing',null,comparison);
  if(started!==hostStarted || (candidate.collectorIdentity && finite(candidate.collectorIdentity.startedAt)!==hostStarted))return result('host-start-mismatch',null,comparison);
  return result('selected',{sid,id:candidate.id,startedAt:hostStarted,key:JSON.stringify([sid,candidate.id,hostStarted])},comparison);
}
function chooseOutputTarget(rows,host,sid,open,showJobs,openJob) {
  return resolveOutputTarget({service:true,rowState:'ready',watchState:'watching',host,rows,sid,open,dataReady:true,showJobs,openJob}).target;
}
function observeDownload(service,target,publish,{schedule=setInterval,cancel=clearInterval,now=Date.now,diagnose=()=>{}}={}) {
  if(!target)return ()=>{};
  const {sid,id,startedAt,key}=target;
  let lastDiag='';
  const report=(status,view=null)=>{
    const d={key,status,service:!!service,observe:typeof service?.observe==='function',view:!!view,textLength:view?.text.length??0};
    const sig=JSON.stringify(d);if(sig!==lastDiag){lastDiag=sig;diagnose(d);}
  };
  if(typeof service?.observe!=='function'){report(service?'observe-unavailable':'service-missing');return ()=>{};}
  const read=()=>outputView(service,sid,id,startedAt);
  let previous=viewSignature(read()), last=null, expired=false, disposed=false, timer=null, release;
  try{release=service.observe(sid,id);}catch{report('subscribe-error');return ()=>{};}
  if(typeof release!=='function'){report('release-unavailable');return ()=>{};}
  const sample=()=>{
    if(disposed)return;
    const view=read(), signature=viewSignature(view), t=now();
    if(view?.error){if(last){last=null;publish(null);}previous=signature;expired=false;report('stream-error',view);return;}
    if(signature!==previous){previous=signature;expired=false;const progress=streamMeter(view);last=progress?{key,progress,at:t}:null;publish(last);report(progress?'progress':!view?'no-view':view.gap?'gap':!view.text.length?'empty':'unparsed',view);}
    else if(last && t-last.at>MAX_AGE){last=null;expired=true;publish(null);report('expired',view);}
    else if(!last){report(expired?'expired':!view?'no-view':view.gap?'gap':!view.text.length?'empty':streamMeter(view)?'awaiting-fresh':'unparsed',view);}
  };
  sample();timer=schedule(sample,1000);
  return ()=>{if(disposed)return;disposed=true;cancel(timer);try{release();}catch{}};
}
function observedProgress(sample,target,now=Date.now()) {
  return sample&&target&&sample.key===target.key&&now>=sample.at&&now-sample.at<=MAX_AGE?sample.progress:null;
}
    // END SHARED OUTPUT OBSERVER

    function useDownloadOutput(service,target) {
      const [sample,setSample]=React.useState(null);
      const [diag,setDiag]=React.useState(null);
      React.useEffect(()=>{setSample(null);setDiag(null);return observeDownload(service,target,setSample,{diagnose:setDiag});},[service,target?.key]);
      return {progress:observedProgress(sample,target),diag:target&&diag?.key===target.key?diag:null};
    }

    function observeJobs(jobs, previous, now) {
      const next = new Map();
      const rows = [];
      for (const j of jobs) {
        if (!j || typeof j.id !== 'string' || !j.id) continue;
        const key = JSON.stringify([j.id,j.startedAt || 0]);
        const total = typeof j.output?.total === 'number' && Number.isFinite(j.output.total) && j.output.total >= 0 ? j.output.total : null;
        const before = previous.get(key);
        const at = before && total !== null && before.total !== null && total > before.total ? now : before && total !== null && before.total !== null && total >= before.total ? before.at : null;
        next.set(key,{total,at});
        // Do not copy raw JobView labels, progress strings, output or credential-bearing details.
        const code = j.exitCode ?? (/exit code:\s*(-?\d+)/i.exec(typeof j.detail==='string'?j.detail:'')?.[1] ?? null);
        const activityKind = jobCommandKind(typeof j.label==='string'?j.label:'');
        const progress = j.status==='running' ? parseProgress(j.progress,activityKind) : null;
        rows.push({id:j.id,activityKind,progress,status:['running','completed','failed','killed','cancelled','canceled'].includes(j.status)?j.status:'unknown',startedAt:Number(j.startedAt)||0,finishedAt:Number(j.finishedAt)||0,exitCode:code===null?null:Number(code),ok:typeof j.ok==='boolean'?j.ok:null,outputTotal:total,lastGrowthAt:at,outputAge:at?Math.floor((now-at)/1000):null});
      }
      return {next,rows};
    }
    function useJobActivity(jobs,sid) {
      const prev=React.useRef({sid,map:new Map()});
      if(prev.current.sid!==sid) prev.current={sid,map:new Map()};
      const result=observeJobs(jobs,prev.current.map,Date.now());
      prev.current.map=result.next;
      return result.rows;
    }
    function mergeJobs(host, collector) {
      const byId=new Map(collector.map(c=>[c.jobId,c]));
      const rows=host.map(row=>{
        const c=byId.get(row.id); if(!c) return row;
        byId.delete(row.id);
        if(!c.startedAt || !row.startedAt || Number(c.startedAt)!==Number(row.startedAt)) {
          // Keep the host authoritative. Preserve conflicting collector identity for
          // diagnosis, not as evidence or file/progress data.
          return {...row,collectorIdentity:{startedAt:c.startedAt},activityKind:row.activityKind==='download'||c.activityKind==='download'?'download':row.activityKind};
        }
        const merged={...c,...row,collectorIdentity:{startedAt:c.startedAt},label:c.label,detail:c.detail,kind:'job',file:c.file,activityKind:c.activityKind && c.activityKind!=='execute'?c.activityKind:row.activityKind};
        if(c.ok===false || (c.exitCode!=null && c.exitCode!==0) || ['failed','killed','cancelled','canceled'].includes(c.status)) {merged.ok=false;merged.exitCode=c.exitCode;merged.status=c.status;}
        else if(c.status!=='running' && row.status==='running') { merged.status='unknown'; merged.lastGrowthAt=null; }
        else { merged.ok=row.ok??c.ok; merged.exitCode=row.exitCode??c.exitCode; }
        merged.finishedAt=row.finishedAt||c.finishedAt||0;
        return merged;
      });
      for(const c of byId.values()) rows.push({...c,id:c.jobId,kind:'job',outputTotal:null,outputAge:null});
      return rows;
    }
    function judgeHealth(data,live,jobRows) { return healthOf(data,live,jobRows,Date.now()); }

    function Row(props) {
      return h(
        'div',
        { style: { display: 'flex', gap: 8, alignItems: 'baseline', margin: '2px 0' } },
        h('span', { style: { color: C.muted, fontSize: 11, flex: '0 0 auto', minWidth: 34 } }, props.label),
        h('span', { style: { fontSize: 12, color: props.tone || C.text, wordBreak: 'break-word' } }, props.value),
      );
    }

    function Block(props) {
      return h(
        'div',
        { style: { marginTop: 10 } },
        h(
          'div',
          {
            style: {
              fontSize: 10,
              letterSpacing: '0.12em',
              color: C.muted,
              marginBottom: 4,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            },
          },
          props.index ? h('span', { style: { opacity: 0.55 } }, props.index) : null,
          h('span', null, props.title),
          props.suffix || null,
        ),
        props.children,
      );
    }

    function StatusChip(props) {
      const sid = sessionIdOf(props);
      const { data: snapshot, missing, err } = useSessionData(sid);
      const data = snapshot && snapshot.sessionId===sid && !err && !missing && Number.isFinite(snapshot.collectorAt) && snapshot.collectorAt>0 && snapshot.collectorAt<=Date.now()+5000 && Date.now()-snapshot.collectorAt<=45000 ? snapshot : null;

      let liveStatus = null;
      try {
        if (typeof props.useSessionStatus === 'function') {
          const map = props.useSessionStatus((m) => m);
          if (map && typeof map.get === 'function' && sid) liveStatus = map.get(sid) || null;
        }
      } catch { liveStatus = null; }
      const liveOn = !!(liveStatus && typeof liveStatus.running === 'boolean');
      const live = liveOn ? { running: liveStatus.running, waiting: !!liveStatus.pendingInteraction } : null;

      // 后台任务：宿主已提供 JobView（status/progress/detail/startedAt/output）
      // The utilities slot does not inject useJobs. Own a read-only roster watch
      // for the current session, reading the documented external-store snapshot.
      // useSessionData already ticks once a second, so no second polling timer is needed.
      const [rowWatch,setRowWatch]=React.useState(null);
      React.useEffect(()=>{
        setRowWatch(null);
        return watchHostRows(props.jobsService,sid,status=>setRowWatch({sid,service:props.jobsService,status}));
      },[props.jobsService,sid]);
      const roster=hostJobRows(props.jobsService,sid);
      const watchStatus=rowWatch?.sid===sid&&rowWatch?.service===props.jobsService?rowWatch.status:null;
      const hostRows = useJobActivity(roster.rows,sid);
      const validData = data && data.sessionId === sid && !err && !missing && Date.now()-data.collectorAt <= 45000 ? data : null;
      const baseRows = mergeJobs(hostRows, validData?.jobs || []);
      const errors = (validData?.errors || []).filter(e=>e.at && Date.now()-e.at<=120000);

      // 正在流式输出正文
      let outputting = false;
      try {
        if (typeof props.useChat === 'function') {
          const partial = props.useChat((s) => (s && s.partial ? s.partial : null));
          const blocks = Array.isArray(partial?.blocks) ? partial.blocks : [];
          outputting = blocks.some((b) => b && b.type === 'text' && String(b.text || '').trim().length > 0);
        }
      } catch { outputting = false; }

      const [open, setOpen] = React.useState(false);
      const wrapRef = React.useRef(null);
      const dragRef = React.useRef(null);
      const [pos, setPos] = React.useState({ left: 40, top: 60 });
      const [showEvidence, setShowEvidence] = React.useState(false);
      const [openJob, setOpenJob] = React.useState('');
      const [showJobs, setShowJobs] = React.useState(false);
      const [showEnded, setShowEnded] = React.useState(false);
      React.useEffect(()=>{setOpenJob('');setShowJobs(false);setShowEnded(false);setShowEvidence(false);},[sid]);
      const outputDecision=resolveOutputTarget({service:props.jobsService,rowState:roster.status,watchState:watchStatus,host:hostRows,rows:baseRows,sid,open,dataReady:!!validData,showJobs,openJob});
      const target=outputDecision.target;
      const {progress:streamProgress,diag:outputDiag}=useDownloadOutput(props.jobsService,target);
      const jobRows=baseRows.map(j=>target?.id===j.id && streamProgress?{...j,progress:streamProgress}:j);
      const recentJobFailures=validData?recentFailures(validData,jobRows):[];
      const health = judgeHealth(validData, live, jobRows);
      const healthDef = HEALTH[health.key];
      const runState = validData ? validData.runState : 'unknown';
      const liveRunning = live ? live.running : !!validData && runState !== 'idle';



      const clampPos = (left, top) => ({
        left: Math.max(4, Math.min(left, window.innerWidth - Math.min(352,window.innerWidth-12)-4)),
        top: Math.max(4, Math.min(top, window.innerHeight - Math.min(160, window.innerHeight * 0.4))),
      });

      const toggleOpen = () => {
        if (open) { setOpen(false); return; }
        if (chipRef.current) {
          const r = chipRef.current.getBoundingClientRect();
          setPos(clampPos(r.right - 352, r.bottom + 6));
        }
        setOpen(true);
      };

      React.useEffect(() => {
        if (!open) return undefined;
        const move = (e) => {
          const d = dragRef.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          d.x = e.clientX;
          d.y = e.clientY;
          setPos((p) => clampPos(p.left + dx, p.top + dy));
        };
        const up = () => { dragRef.current = null; };
        // 双击面板外面的空白处关闭
        const dbl = (e) => {
          if (wrapRef.current && wrapRef.current.contains(e.target)) return;
          setOpen(false);
        };
        const esc = (e) => {
          if (e.key === 'Escape') setOpen(false);
        };
        const resize = () => setPos(p=>clampPos(p.left,p.top));
        window.addEventListener('resize', resize);
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
        document.addEventListener('dblclick', dbl, true);
        document.addEventListener('keydown', esc, true);
        return () => {
          window.removeEventListener('resize', resize);
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
          document.removeEventListener('dblclick', dbl, true);
          document.removeEventListener('keydown', esc, true);
        };
      }, [open]);

      const chipRef = React.useRef(null);

      // 时长一律由绝对时间戳算，刷新/切会话不重置
      const turnSec = validData?.turnStartedAt ? nowSec(validData.turnStartedAt) : null;
      const actionSec = validData?.actionStartedAt ? nowSec(validData.actionStartedAt) : null;

      const activity = activityOf(validData,live,outputting,jobRows);
      const cue=recentCue(validData);
      const speech = narrativeFor({data:validData,activity,rows:jobRows,healthKey:health.key,now:Date.now()});
      const runWord = (cue && ['thinking','post-tool'].includes(activity)) ? cue.label.split(' · ')[0] : (RUN_WORD[activity] || '状态未知');

      const chip = h(
        'button',
        {
          ref: chipRef,
          onClick: toggleOpen,
          title: 'v1.2.0-rc.12 · ' + ((data && data.doing && data.doing.title) || '本会话暂无记录'),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 24,
            padding: '0 8px',
            borderRadius: 999,
            border: '1px solid ' + C.border,
            background: 'transparent',
            color: 'inherit',
            cursor: 'pointer',
            fontSize: 12,
            fontFamily: 'inherit',
            lineHeight: 1,
          },
        },
        h('span', {
          style: {
            width: 6, height: 6, borderRadius: '50%',
            background: healthDef.color, boxShadow: '0 0 6px ' + healthDef.color, flex: '0 0 auto',
          },
        }),
        h('span', { style: { fontWeight: 600 } }, '实况'),
        h('span', { style: { color: C.muted } }, runWord),
        liveRunning && turnSec !== null ? h('span', { style: { color: C.muted } }, turnSec + 's') : null,
        errors.length ? h('span', { style: { color: C.amber } }, '!' + errors.length) : null,
        jobRows.filter((j) => j.status === 'running').length
          ? h('span', { style: { color: C.blue } }, '⚙' + jobRows.filter((j) => j.status === 'running').length)
          : null,
      );

      if (!open) return chip;

      const evidenceList = h(
        'div',
        {style:{maxHeight:120,overflow:'auto'}},
        validData?.lastEventAt?h('div',{style:{fontSize:11,color:C.muted}},'最近日志 '+fmtAge(nowSec(validData.lastEventAt))+'前'):null,
        health.evidence.map((e, i) => h('div', { key: i, style: { fontSize: 11, color: C.muted } }, '· ' + e)),
      );

      const activeJobs = jobRows.filter(j=>j.status==='running'||j.status==='unknown');
      const recentEnded = jobRows.filter(j=>!activeJobs.includes(j));
      const healthFor = j => validData ? jobHealth(j) : {key:'unknown',evidence:['采集器停更']};
      const abnormalJobs = activeJobs.filter(j=>['suspect','failed'].includes(healthFor(j).key));
      const failedJobs = recentJobFailures.filter(j=>recentEnded.includes(j));
      const counts = ['运行 '+activeJobs.filter(j=>j.status==='running').length, ...(abnormalJobs.length?['异常 '+abnormalJobs.length]:[]), ...(activeJobs.some(j=>healthFor(j).key==='unknown')?['未知 '+activeJobs.filter(j=>healthFor(j).key==='unknown').length]:[]), ...(failedJobs.length?['失败 '+failedJobs.length]:[])].join(' · ');
      const miniButton = {border:0,background:'transparent',color:C.muted,font:'inherit',cursor:'pointer',textAlign:'left',padding:'2px 0'};
      const meter = (progress) => {
        if(!progress || !Number.isFinite(progress.percent)) return null;
        const pct=Math.round(progress.percent*10)/10;
        return h('div',{style:{margin:'5px 0'}},
          h('div',{style:{display:'flex',justifyContent:'space-between',fontSize:11}},h('span',{style:{color:C.muted}},progress.source),h('span',{style:{color:C.blue,fontWeight:600}},pct+'%')),
          h('div',{role:'progressbar','aria-valuenow':progress.percent,'aria-valuemin':0,'aria-valuemax':100,style:{height:5,background:C.border,borderRadius:4,overflow:'hidden'}},h('div',{style:{height:'100%',width:progress.percent+'%',background:C.blue,borderRadius:4}})),
          progress.totalBytes!=null?h('div',{style:{fontSize:10,color:C.muted}},(progress.rounded?'约 ':'')+fmtBytes(progress.doneBytes)+' / '+fmtBytes(progress.totalBytes)+(progress.speedBps!=null?' · '+fmtBytes(progress.speedBps)+'/s':'')+(progress.etaSec!=null?' · 剩余约 '+fmtAge(progress.etaSec):'')):null);
      };
      const downloads=downloadCandidates(baseRows);
      const pinned=downloads.length===1?jobRows.find(j=>j.id===downloads[0].id)||null:null;
      const outputDiagnostic = j => {
        if(j.status!=='running'||j.activityKind!=='download')return null;
        const labels={'service-missing':'宿主 jobs 服务缺失','observe-unavailable':'宿主不支持输出订阅','subscribe-error':'订阅调用失败','release-unavailable':'订阅契约不兼容','no-view':'尚未收到输出视图','empty':'输出为空','gap':'输出存在缺口','unparsed':'尚无可解析进度行','awaiting-fresh':'等待新输出','stream-error':'输出流报错','expired':'进度已过期','progress':'已解析进度','rows-unavailable':'宿主任务快照不可用','rows-pending':'等待宿主任务列表','rows-watch-unavailable':'宿主不支持任务列表订阅','rows-release-unavailable':'任务列表订阅契约不兼容','rows-watch-error':'任务列表订阅失败','host-id-missing':'宿主无对应任务 ID','host-not-running':'宿主任务未运行','host-start-mismatch':'宿主任务启动时间不匹配','host-id-ambiguous':'宿主任务 ID 重复','host-start-missing':'任务启动时间缺失','collector-unavailable':'采集器数据未就绪','selection-required':'请展开此任务订阅','no-download':'无可订阅下载','session-missing':'会话未识别','panel-closed':'面板已关闭','selected':'已选中任务'};
        if(target?.id!==j.id){
          if(outputDecision.candidateId!==j.id)return '进度诊断 · 请展开此任务订阅';
          const d=outputDecision,c=d.comparison;
          return '进度诊断 · '+(labels[d.reason]||d.reason)+' · 宿主行 '+d.hostCount+' / 下载 '+d.downloadCount+' / 名册 '+d.watchState+(c?' · ID '+c.candidateId+' / '+c.hostId+' · 状态 '+c.candidateStatus+' / '+c.hostStatus+' · 启动 '+(c.candidateStart??'—')+' / '+(c.hostStart??'—')+' · 采集 '+(c.collectorStart??'—'):'');
        }
        if(!outputDiag)return '进度诊断 · 已选中 '+(outputDecision.comparison?.hostId||'任务')+' · 正在连接输出流 · 名册 '+outputDecision.watchState;
        return '进度诊断 · '+(labels[outputDiag.status]||'未知')+' · jobs '+(outputDiag.service?'有':'无')+' / observe '+(outputDiag.observe?'有':'无')+' / 输出 '+(outputDiag.view?'有':'无')+' / '+outputDiag.textLength+' 字符';
      };
      const renderJob = (j,i,compact=false) => {
        const jh=healthFor(j), expanded=openJob===j.id, jd=HEALTH[jh.key];
        const usableProgress=validData && j.status==='running' && jh.key!=='failed' && (jh.key!=='suspect'||(target?.id===j.id&&streamProgress)) ? j.progress : null;
        const progress=usableProgress && (usableProgress.doneBytes==null || j.activityKind==='download') ? usableProgress : null;
        return h('div',{key:j.id||i,style:{padding:'4px 0',borderTop:i?'1px solid '+C.border:'none'}},
          h('button',{type:'button','aria-expanded':expanded,onClick:()=>setOpenJob(expanded?'':j.id),style:{...miniButton,width:'100%',display:'flex',gap:6,alignItems:'center',color:C.text}},
            h('span',{style:{background:jd.color,width:6,height:6,borderRadius:'50%',flex:'0 0 auto'}}),
            h('span',{style:{minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},j.label || (j.activityKind==='download'?'下载任务':'后台任务')),
            h('span',{style:{marginLeft:'auto',color:jd.color,fontSize:10,flex:'0 0 auto'}},j.status==='completed'&&j.exitCode===0?'退出 0':jd.word),h('span',null,expanded?'▴':'▾')),
          (compact||expanded)?meter(progress):null,
          (compact||expanded) && !progress && j.status==='running' && j.activityKind==='download'?h('div',{style:{fontSize:10,color:C.muted}},'下载任务运行中 · 进度未知',h('progress',{'aria-label':'下载进度未知',style:{display:'block',width:'100%',height:5,accentColor:C.blue}})):null,
          (compact||expanded)&&!progress&&j.status==='running'&&j.activityKind==='download'?h('div',{style:{fontSize:10,color:C.muted,overflowWrap:'anywhere'}},outputDiagnostic(j)):null,
          (compact||expanded)&&validData&&j.file?h('div',{style:{fontSize:10,color:C.muted}},'文件长度 '+fmtBytes(j.file.sizeBytes)+'（非下载进度）'+(j.file.lastGrowthAt?' · 增长 '+fmtAge(nowSec(j.file.lastGrowthAt))+'前':'')+(j.file.speedBps>0&&nowSec(j.file.lastGrowthAt)<=10?' · 文件增长 '+fmtBytes(j.file.speedBps)+'/s':'')):null,
          expanded?h('div',{style:{paddingLeft:12}},h(Row,{label:'ID',value:j.id||'—'}),h(Row,{label:'类型',value:j.activityKind||'未知'}),h(Row,{label:'启动',value:j.startedAt?new Date(j.startedAt).toLocaleTimeString():'—'}),h(Row,{label:'时长',value:fmtAge(nowSec(j.startedAt))}),h(Row,{label:'输出',value:j.outputTotal==null?'未知':fmtBytes(j.outputTotal)}),h(Row,{label:'最近输出',value:j.outputAge==null?'未知':fmtAge(j.outputAge)+'前'}),h(Row,{label:'退出码',value:j.exitCode==null?'未知':String(j.exitCode)}),h(Row,{label:'健康',value:jd.word+' · '+jh.evidence.join('；')}),h(Row,{label:'详情',value:j.detail||'—'})):null);
      };
      const remaining=activeJobs.filter(j=>j!==pinned);
      const remainingAbnormal=abnormalJobs.filter(j=>j!==pinned);
      const summaryCounts=pinned?['运行 '+remaining.filter(j=>j.status==='running').length,...(remainingAbnormal.length?['异常 '+remainingAbnormal.length]:[]),...(remaining.some(j=>healthFor(j).key==='unknown')?['未知 '+remaining.filter(j=>healthFor(j).key==='unknown').length]:[]),...(failedJobs.length?['失败 '+failedJobs.length]:[])].join(' · '):counts;
      const folded=(remaining.length||recentEnded.length)?h('div',{style:{marginTop:7,padding:'4px 8px',border:'1px solid '+C.border,borderRadius:6}},
        h('button',{style:{...miniButton,width:'100%',display:'flex',justifyContent:'space-between'},'aria-expanded':showJobs,onClick:()=>setShowJobs(v=>!v)},h('span',null,(pinned?'其他后台任务':'后台任务')+' · '+summaryCounts+(downloads.length>1?' · 下载 '+downloads.length:'')),h('span',null,showJobs?'▴':'▾')),
        showJobs?h('div',{style:{maxHeight:180,overflow:'auto'}},[...remainingAbnormal,...remaining.filter(j=>!remainingAbnormal.includes(j)),...failedJobs].map((j,i)=>renderJob(j,i)),recentEnded.some(j=>!failedJobs.includes(j))?h('button',{style:miniButton,onClick:()=>setShowEnded(v=>!v)},'其他已结束任务 '+(showEnded?'▴':'▾')):null,showEnded?recentEnded.filter(j=>!failedJobs.includes(j)).map((j,i)=>renderJob(j,i)):null):null):null;
      const jobSection=pinned?h('div',null,h('div',{style:{marginTop:7,padding:'5px 8px',border:'1px solid '+C.border,borderRadius:6}},renderJob(pinned,0,true)),folded):activeJobs.length===1&&!failedJobs.length&&downloads.length===0
        ?h('div',{style:{marginTop:7,padding:'5px 8px',border:'1px solid '+C.border,borderRadius:6}},renderJob(activeJobs[0],0,true),recentEnded.length?h('button',{style:miniButton,onClick:()=>setShowEnded(v=>!v)},'近期已结束 '+recentEnded.length+(showEnded?' ▴':' ▾')):null,showEnded?h('div',{style:{maxHeight:150,overflow:'auto'}},recentEnded.map((j,i)=>renderJob(j,i))):null):folded;
      const plan = validData?.plan || [];
      const done = plan.filter(p=>p.state==='done').length;
      const sync=planSync(validData);

      const panel = h(
        'div',
        {
          style: {
            position: 'fixed',
            left: pos.left,
            top: pos.top,
            width: 'min(352px, calc(100vw - 12px))', boxSizing:'border-box',
            maxHeight: `min(72vh, calc(100vh - ${pos.top + 6}px))`,
            overflow: 'auto',
            zIndex: 2147483000,
            background: C.panel,
            color: C.text,
            border: '1px solid ' + C.border,
            borderRadius: 10,
            boxShadow: C.shadow,
            padding: '12px 14px 12px',
            fontSize: 12,
            lineHeight: 1.6,
          },
        },
        // 顶部：运行态 + 健康态
        h(
          'div',
          {
            onMouseDown: (e) => {
              if (e.target && e.target.closest && e.target.closest('button')) return;
              dragRef.current = { x: e.clientX, y: e.clientY };
              e.preventDefault();
            },
            title: '按住这里可以拖动',
            style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap:'wrap', cursor: 'move', userSelect: 'none' },
          },
          h('span', { style: { fontWeight: 600, fontSize: 13 } }, '实况'),
          h('span', { style: { color: C.text, fontSize: 11 } }, runWord),
          turnSec !== null && liveRunning
            ? h('span', { style: { color: C.muted, fontSize: 11 } }, fmtAge(turnSec))
            : null,
          h(
            'button',
            {
              onClick: () => setShowEvidence((v) => !v),
              style: {
                fontSize: 10, marginLeft: 4, padding: '0 4px', borderRadius: 4, background:'transparent',
                border: '1px solid ' + healthDef.color, color: healthDef.color, cursor: 'pointer',
              },
              title: '点击查看判定依据',
            },
            healthDef.word,
          ),
          h('span', { style: { marginLeft: 'auto' } }),
          h(
            'button',
            {
              onClick: () => setOpen(false),
              title: '关闭', 'aria-label': '关闭',
              style: { border: 'none', background: 'transparent', color: C.muted, cursor: 'pointer', fontSize: 15, lineHeight: 1, padding: '0 2px' },
            },
            '✕',
          ),
        ),

        showEvidence
          ? h(Block, { title: '判定依据（观测时间）' }, evidenceList)
          : null,

        h(
          Block,
          {
            index: '1',
            title: '进程',
            suffix: h(
              'span',
              { style: { color: C.blue, marginLeft: 6, fontWeight: 400, fontSize: 12.5 } },
              !validData || activity==='unknown' ? '状态未知' : activity==='idle' ? null : actionSec !== null ? '当前动作 '+fmtAge(actionSec) : null,
            ),
          },
          validData?.doing?.detail || validData?.actionArg
            ? h('div', { style: { fontWeight: 600,overflowWrap:'anywhere' } }, [validData.doing?.detail, validData.actionArg || (activity==='observe'?'查看后台任务':runState==='tool'?validData.doing?.title:'')].filter(Boolean).join(' · ')) : null,
          speech ? h('div',{title:'根据可观测事件生成的趣味独白，非模型内部思考',style:{color:C.quote,fontSize:11,fontStyle:'italic',marginTop:2,overflowWrap:'anywhere'}},'「'+speech+'」'):null,
          cue && (cue.kind!==activity || runState!=='tool') ? h('div',{style:{fontSize:11,color:C.muted,marginTop:3,overflowWrap:'anywhere'}},cue.label+(cue.target?' · '+cue.target:'')+(cue.speech && speech!==cue.speech?' · 「'+cue.speech+'」':'')):null,
          activity==='download' && !activeJobs.length ? h('div',{style:{color:C.muted,fontSize:10}},'下载命令执行中 · 进度未知',h('progress',{'aria-label':'下载进度未知',style:{display:'block',width:'100%',height:5,accentColor:C.blue}})):null,
          jobSection,
        ),

        h(
          Block,
          { index: '2', title: '计划', suffix:plan.length?h('span',{style:{marginLeft:'auto'}},done+'/'+plan.length+' 已完成'):null },
          plan.length?h('div',{style:{height:3,background:C.border,borderRadius:3,marginBottom:5}},h('div',{style:{width:(100*done/plan.length)+'%',height:3,background:C.blue,borderRadius:3}})):null,
          plan.length
            ? h(
                'div',
                {style:{maxHeight:150,overflow:'auto'}},
                plan.map((p, i) =>
                  h(
                    'div',
                    { key: i, style: { display: 'flex', gap: 6, alignItems: 'baseline' } },
                    h('span', { style: { flex: '0 0 auto', color: p.state === 'done' ? C.green : p.state === 'doing' ? C.blue : C.muted } },
                      p.state === 'done' ? '✓' : p.state === 'doing' ? '▶' : '·'),
                    h('span', { style: { fontWeight: p.state === 'doing' ? 600 : 400 } }, p.title),
                  ),
                ),
              )
            : h('div', { style: { color: C.muted } }, '本轮未列步骤'),
          sync?h('div',{style:{fontSize:10,color:sync.stale?C.amber:C.muted,marginTop:4}},(sync.stale?'计划可能未同步 · ':'')+'计划更新 '+fmtAge(sync.age)+'前'):null,
        ),

        h(
          Block,
          { index: '3', title: '异常', suffix:errors.length||recentJobFailures.length?null:h('span',{style:{marginLeft:'auto',color:validData?C.green:C.muted}},validData?'无':'未知') },
          recentJobFailures.length?h('div',{style:{fontSize:11,color:C.amber}},'近期后台失败 '+recentJobFailures.length+' 项 · 历史记录，恢复情况需确认'):null,
          errors.length
            ? h(
                'div',
                null,
                errors.map((e, i) =>
                  h('div', { key: i, style: { fontSize: 11, color: e.level === 'error' ? C.red : C.amber } },
                    (e.time ? '[' + e.time + '] ' : '') + (e.tool ? e.tool + ' · ' : '') + e.text),
                ),
              )
            : null,
        ),

        validData && validData.actions && validData.actions.length
          ? h(
              'div',
              { style: { marginTop: 10 } },
              h('div', { style: { fontSize: 10, letterSpacing: '0.12em', color: C.muted, marginBottom: 4 } }, '最近动作'),
              validData.actions.map((a, i) =>
                h('div', { key: i, style: { fontSize: 11, color: C.text, opacity: 0.85, marginBottom: 2 } },
                  (a.time ? a.time + '  ' : '') + (a.verb || a.tool) + (a.arg ? ' · ' + a.arg : '')),
              ),
            )
          : null,

      );

      return h('span', { ref: wrapRef, style: { display: 'inline-flex' } }, chip, panel);
    }

    return {
      inject: ['slots', 'jobs'],
      apply(ctx) {
        const jobsService=ctx.jobs;
        ctx.slots.inject('conversation.session.header.utilities', () =>
          ctx.slots.register(
            { name: 'conversation.session.header.utilities', id: 'live-status', order: 0 },
            props => StatusChip({...props,jobsService}),
          ),
        );
      },
    };
  },
});
