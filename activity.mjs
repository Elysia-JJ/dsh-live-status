// Pure, shared activity classification. Never infer health from activity labels.
export function commandKind(command) {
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
export function jobCommandKind(command) {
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
export function toolActivity(name, command='') {
  const map={read:'read',write:'modify',edit:'modify',grep:'search',glob:'search',web_search:'search',web_fetch:'read',skill:'read',read_image:'read',modlens_read_image:'read',subagent:'collaborate',subagent_fork:'collaborate',comfy_run:'draw',comfy_result:'read',comfy_status:'read',comfy_upscale:'draw',ask_user_question:'waiting',todo_write:'plan',job_output:'observe',job_list:'observe',present:'deliver'};
  return map[name] || (['pwsh','bash'].includes(name)?commandKind(command):'execute');
}
export function activityOf(data,live,outputting,rows=[]) {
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
export function parseProgress(value, kind) {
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
export function recentCue(data,now=Date.now()) {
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
export function parseDownloadOutput(output,kind) {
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
export function planSync(data,now=Date.now()) {
  const at=Number(data?.planUpdatedAt)||0;
  if(!at || at>now || !data?.plan?.length) return null;
  const age=Math.floor((now-at)/1000);
  const stale=age>=60 && data.plan.some(p=>p.state!=='done') && data.lastEventAt>at;
  return {at,age,stale};
}
