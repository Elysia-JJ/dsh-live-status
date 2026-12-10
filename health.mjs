// Shared source for collector and generated inline DSH browser module.
export function jobHealth(j, now = Date.now()) {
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
export function recentFailures(d,rows=[],now=Date.now()) {
  return rows.filter(j=>jobHealth(j,now).key==='failed' && j.status!=='running' && (Number.isFinite(j.finishedAt) && j.finishedAt>0 && j.finishedAt<=now && now-j.finishedAt<=120000 && (!d?.turnStartedAt || j.finishedAt>=d.turnStartedAt)));
}
export function healthOf(d, live = null, rows = d?.jobs || [], now = Date.now()) {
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
