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
export function narrativeFile(value) {
  if(typeof value!=='string'||value.length>4096||/[\r\n\x00-\x1f<>?*|"'`$%]/.test(value)||/\b(?:https?|file):\/\//i.test(value)) return '';
  const name=value.split(/[\\/]/).pop();
  if(!name||name.length>48||/^(?:\.|-)|(?:token|secret|passw(?:ord|d)|credential|api[-_]?key|private[-_]?key|cookie|auth|session)/i.test(name)) return '';
  return /^[\p{L}\p{N}_][\p{L}\p{N}_. -]*\.(?:[cm]?[jt]sx?|py|rs|go|java|cpp|c|h|css|html|md|txt|json|ya?ml|toml|sql|sh|ps1|vue|svelte|svg|safetensors|zip)$/iu.test(name)?name:'';
}
function validTime(t,now){return Number.isFinite(t)&&t>0&&t<=now;}
function pctFor(j){const p=j?.progress?.percent;return Number.isFinite(p)&&p>=0&&p<=100?Math.round(p*10)/10:null;}
export function narrativeFor({data,activity='unknown',rows=[],healthKey='unknown',now=Date.now()}={}) {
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
