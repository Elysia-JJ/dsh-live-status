// Read-only DSH jobs service adapter. Never forwards raw output or reads spill files.
const MAX_TAIL = 8192;
const MAX_AGE = 15000;
export function jobsSnapshot(service) {
  try {
    const model=service?.state;
    if(!model) return null;
    const state=typeof model.getSnapshot==='function'?model.getSnapshot():model;
    return state && typeof state==='object'?state:null;
  }catch{return null;}
}
export function hostJobRows(service,sid) {
  if(!service)return {rows:[],status:'service-missing'};
  const state=jobsSnapshot(service);
  if(!state || !state.rows)return {rows:[],status:'rows-unavailable'};
  const rows=state.rows instanceof Map?state.rows.get(sid):Object.prototype.hasOwnProperty.call(state.rows,sid)?state.rows[sid]:undefined;
  return Array.isArray(rows)?{rows,status:'ready'}:{rows:[],status:'rows-pending'};
}
export function watchHostRows(service,sid,diagnose=()=>{}) {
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
export function targetDiagnostic(service,rowState,watchState,host,job) {
  return resolveOutputTarget({service,rowState,watchState,host,rows:[job],sid:'diagnostic',open:true,dataReady:true}).reason;
}
export function outputView(service, sid, id, startedAt) {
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
export function meterBytes(s, aria=false) {
  const m=/^(\d+(?:\.\d+)?)([a-z]*)$/i.exec(s||'');
  if(!m)return null;
  const units=aria?{'b':0,'kib':1,'mib':2,'gib':3,'tib':4}:{'':0,k:1,m:2,g:3,t:4,p:5};
  const pow=units[m[2].toLowerCase()];
  if(pow===undefined)return null;
  const n=Number(m[1])*1024**pow;
  return Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER?Math.round(n):null;
}
export function meterEta(s) {
  if(!s || s==='--:--:--')return null;
  const t=/^(\d+):(\d{2}):(\d{2})$/.exec(s);
  if(t && Number(t[2])<60 && Number(t[3])<60){const n=Number(t[1])*3600+Number(t[2])*60+Number(t[3]);return Number.isSafeInteger(n)?n:null;}
  const a=/^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
  if(!a||!a.slice(1).some(x=>x!=null))return null;
  const n=Number(a[1]||0)*86400+Number(a[2]||0)*3600+Number(a[3]||0)*60+Number(a[4]||0);return Number.isSafeInteger(n)?n:null;
}
export function streamMeter(view) {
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
export function viewSignature(view) {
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
export function downloadCandidates(rows) {
  return rows.filter(j=>j.status==='running'&&j.activityKind==='download'&&j.ok!==false&&(j.exitCode==null||j.exitCode===0));
}
// One decision for selection and diagnostics. A ready session roster is evidence
// even if the React watch-status update has not yet arrived; explicit watch errors
// still block. Never relax job identity or trust the collector in place of the host.
export function resolveOutputTarget({service,rowState,watchState,host=[],rows=[],sid,open,dataReady,showJobs=false,openJob=''}={}) {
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
export function chooseOutputTarget(rows,host,sid,open,showJobs,openJob) {
  return resolveOutputTarget({service:true,rowState:'ready',watchState:'watching',host,rows,sid,open,dataReady:true,showJobs,openJob}).target;
}
export function observeDownload(service,target,publish,{schedule=setInterval,cancel=clearInterval,now=Date.now,diagnose=()=>{}}={}) {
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
export function observedProgress(sample,target,now=Date.now()) {
  return sample&&target&&sample.key===target.key&&now>=sample.at&&now-sample.at<=MAX_AGE?sample.progress:null;
}
