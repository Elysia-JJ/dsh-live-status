import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseOutputTarget,downloadCandidates,observeDownload} from '../output-observer.mjs';
import {jobCommandKind,commandKind} from '../activity.mjs';
import {derive} from '../watcher.mjs';
const download={id:'dl',status:'running',startedAt:1,activityKind:'download'};
const server={id:'http',status:'running',startedAt:2,activityKind:'execute'};
const pick=(rows,host=rows,show=false,id='')=>chooseOutputTarget(rows,host,'s',true,show,id);
const line=(pct,bytes)=>`  ${pct} 8192k ${pct} ${bytes} 0 0 199k 0 0:00:40 --:--:-- 0:00:40 199k\r`;
test('RC10 actual RC9 scenario: HTTP server plus exactly one download auto-subscribes, even with unrelated historical failures and 49 other jobs',()=>{
 for(const rows of [[server,download],[server,download,{...server,id:'old',status:'failed',exitCode:1}],[download,...Array.from({length:49},(_,i)=>({...server,id:'srv'+i}))]])assert.equal(pick(rows).id,'dl');
 assert.equal(pick([server,download],[server]),null);
 assert.equal(pick([server,download],[server,{...download,startedAt:3}]),null);
});
test('RC10 multiple downloads remain collapsed unless individually selected; terminal and failed rows excluded',()=>{
 const two={...download,id:'dl2'};const rows=[server,download,two];
 assert.equal(pick(rows),null);assert.equal(pick(rows,rows,true,'dl2').id,'dl2');assert.equal(pick(rows,rows,false,'dl2'),null);assert.equal(pick(rows,rows,true,'http'),null);
 assert.equal(pick([server,{...download,ok:false}]),null);assert.deepEqual(downloadCandidates([server,{...download,status:'unknown'}]),[]);
});
test('RC10 explicit compound shell jobs classified without misrepresenting foreground subcommand',()=>{
 for(const cmd of ['Start-Sleep -Seconds 1; curl.exe -o "C:\\foo bar.bin" http://localhost/x','pwsh -NoProfile -Command "Start-Sleep 1; curl.exe -o file http://localhost/x"','cd /tmp && aria2c https://example.test/a','Write-Host x\nInvoke-WebRequest -Uri x -OutFile y'])assert.equal(jobCommandKind(cmd),'download',cmd);
 for(const cmd of ['echo "start; curl -o fake https://x"','Write-Host x # ; curl -o f x','Write-Host { curl -o f x }','pwsh -File script.ps1','curl https://x','echo "curl -o f x"'])assert.equal(jobCommandKind(cmd),'execute',cmd);
 assert.equal(commandKind('Start-Sleep 1; curl.exe -o f x'),'execute');
 const now=Date.now();const d=derive('s',[{type:'job/registered',time:now,data:{jobId:'j',label:'Start-Sleep 1; curl.exe -o f x',startedAt:now}}],now);assert.equal(d.jobs[0].activityKind,'download');
});
test('RC10 diagnostics distinguish service missing, absent observer, thrown subscription, missing view, empty, parse failure, fresh progress, expiry and stream failure; no raw contents',()=>{
 const t=pick([server,download]);let d,cb,sample=null,time=1000,released=0;
 const diag=v=>d=v;const config={diagnose:diag,now:()=>time,schedule:fn=>(cb=fn,1),cancel:()=>{}};
 observeDownload(null,t,()=>{},config)();assert.equal(d.status,'service-missing');
 observeDownload({},t,()=>{},config)();assert.equal(d.status,'observe-unavailable');
 observeDownload({observe(){throw Error('SECRET')}},t,()=>{},config)();assert.equal(d.status,'subscribe-error');assert.ok(!JSON.stringify(d).includes('SECRET'));
 const service={state:{observed:{}},observe(){return ()=>released++}};
 const stop=observeDownload(service,t,v=>sample=v,config);assert.equal(d.status,'no-view');
 const set=(text,extra={})=>{service.state.observed.dl={text,...extra};cb();};
 set('');assert.equal(d.status,'empty');set('SECRET not a meter\r');assert.equal(d.status,'unparsed');assert.equal(d.textLength,19);assert.ok(!JSON.stringify(d).includes('SECRET'));
 set(line(4,'363k'));assert.equal(d.status,'progress');assert.equal(sample.progress.percent,4);time+=16000;cb();assert.equal(d.status,'expired');assert.equal(sample,null);cb();assert.equal(d.status,'expired');
 set(line(8,'655k'));assert.equal(sample.progress.percent,8);set(line(8,'655k'),{error:'SECRET'});assert.equal(d.status,'stream-error');assert.equal(sample,null);assert.ok(!JSON.stringify(d).includes('SECRET'));stop();stop();assert.equal(released,1);
});
