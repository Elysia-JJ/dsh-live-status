import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {spawn} from 'node:child_process';
import {derive} from '../watcher.mjs';
import {activityOf,recentCue,parseDownloadOutput,planSync} from '../activity.mjs';
import {healthOf,recentFailures,jobHealth} from '../health.mjs';
import {narrativeFor} from '../narrative.mjs';
const t=Date.now(), ev=(type,data,time=t)=>({type,data,time});
const start=()=>[ev('turn/start',{turn:1},t-30000)];
function pair(es,name,id,at,args={},error=false){es.push(ev('tool/call',{turn:1,name,callId:id,arguments:args},at),ev('tool/result',{turn:1,message:{toolCallId:id,isError:error}},at+50));}
const base={collectorAt:t,turnStartedAt:t-30000,runState:'thinking',lastEventAt:t-100};
test('F1: 50ms dispatch wholly between polls, subsequent tools do not erase whale cue',()=>{
 const es=start();pair(es,'subagent','whale',t-5000);pair(es,'read','r',t-2000,{file_path:'foo.js'});const d=derive('s',es,t);
 assert.equal(d.runState,'post-tool');assert.notEqual(activityOf(d,null,false),'collaborate');assert.equal(recentCue(d,t).speech,'亿万鲸子，冲锋！');assert.equal(recentCue(d,t+13000),null);
 assert.equal(narrativeFor({data:d,activity:'post-tool',now:t,rows:[]}), '工具小队交卷啦，这次未标记错误。'); // result narration is distinct; cue carries dispatch
 es.push(ev('turn/end',{turn:1},t-1000),ev('turn/start',{turn:2},t-500));assert.equal(recentCue(derive('s',es,t),t),null);
});
test('F1: failed dispatch is not shown as successful dispatch; stale data suppresses cue',()=>{
 const es=start();pair(es,'subagent','a',t-1000,{},true);assert.equal(recentCue(derive('s',es,t),t)?.speech,undefined);
 assert.equal(recentCue({...base,collectorAt:t-46000,recentDispatch:{at:t-1000}},t),null);
});
test('F2: fast read/write/edit/grep have truthful recent labels without pretending active',()=>{
 for(const [name,kind,label] of [['read','read','读取'],['write','modify','修改'],['edit','modify','修改'],['grep','search','搜索']]){const es=start();pair(es,name,'a',t-3000,{file_path:'/tmp/health.mjs'});es.push(ev('step/start',{turn:1,step:2},t-1000));const d=derive('s',es,t);assert.equal(activityOf(d,null,false),'thinking');assert.equal(recentCue(d,t).kind,kind);assert.match(recentCue(d,t).label,new RegExp('刚刚'+label));assert.equal(recentCue(d,t+13000),null);}
});
test('F3: strict downloader meter in output text, arbitrary output or file size not used',()=>{
 const line=' 62  100M  62  62M  0  0  2M  0  0:00:50  0:00:31  0:00:19  2M';
 assert.equal(parseDownloadOutput({text:'header\r'+line+'\r'},'download').percent,62);
 assert.equal(parseDownloadOutput({text:'[#abcdef 1GiB/2GiB(50%) CN:4 DL:2MiB]'},'download').percent,50);
 for(const output of [{text:'secret 80%'},{total:8000000},{text:'60%'},{text:'file length 30%'}])assert.equal(parseDownloadOutput(output,'download'),null);
 assert.equal(parseDownloadOutput({text:line},'execute'),null);
});
test('F4: later success stops current failed lock but retains prior individual failures; expiry',()=>{
 const fail={id:'a',status:'completed',ok:false,exitCode:3,finishedAt:t-10000}, fail2={...fail,id:'b',exitCode:4,finishedAt:t-8000}, success={id:'c',status:'completed',ok:true,exitCode:0,finishedAt:t-1000};
 assert.equal(healthOf(base,null,[fail,fail2],t).key,'failed');const h=healthOf(base,null,[fail,fail2,success],t);assert.equal(h.key,'unknown');assert.match(h.evidence.join(' '),/未确认修复/);assert.equal(recentFailures(base,[fail,fail2,success],t).length,2);assert.equal(jobHealth(fail,t).key,'failed');
 assert.equal(recentFailures(base,[fail,fail2],t+121000).length,0);assert.equal(healthOf({...base,collectorAt:t+121000},null,[fail],t+121000).key,'suspect');
});
test('F4: failure does not conceal active stalled job; terminal failure survives history cap',()=>{
 const es=start();for(let i=0;i<8;i++){es.push(ev('job/registered',{jobId:'j'+i,label:'job'},t-20000+i*1000),ev('job/settled',{jobId:'j'+i,status:'completed',detail:'exit code: '+(i===0?3:0)},t-19000+i*1000));}const d=derive('s',es,t);assert.ok(d.jobs.some(j=>j.jobId==='j0'));assert.equal(healthOf(d,null,d.jobs,t).key,'unknown');
 const run={status:'running',lastGrowthAt:t-121000};assert.equal(healthOf(base,null,[...d.jobs,run],t).key,'suspect');
});
test('F5: waiting dialogue has priority over history; active failure remains visible separately',()=>{
 const fail={status:'completed',exitCode:4,finishedAt:t-1000};const data={...base,runState:'tool',actionName:'ask_user_question'};
 assert.equal(healthOf(data,{waiting:true},[fail],t).key,'waiting');assert.equal(recentFailures(data,[fail],t).length,1);assert.match(narrativeFor({data,activity:'waiting',healthKey:'failed',now:t}),/等你|待答/);
});
test('plan: official todo event update only, stale warning never invents completion',()=>{
 const es=start();es[0].time=t-200000;es.push(ev('todo/write',{turn:1,todos:[{content:'A',status:'in_progress'},{content:'B',status:'pending'}]},t-100000),ev('step/start',{turn:1,step:8},t-100));let d=derive('s',es,t);assert.equal(planSync(d,t).stale,true);assert.equal(d.plan.filter(p=>p.state==='done').length,0);es.push(ev('todo/write',{turn:1,todos:[{content:'A',status:'completed'},{content:'B',status:'in_progress'}]},t-10));d=derive('s',es,t);assert.equal(planSync(d,t).stale,false);assert.equal(d.plan.filter(p=>p.state==='done').length,1);
});
test('collector integration: short completed subagent event present on real zstd collection loop', {timeout:10000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rc7-')),home=path.join(dir,'home'),xdg=path.join(dir,'data'),sid='session-rc7',root=path.join(home,'.dsh','sessions','ws',sid);fs.mkdirSync(root,{recursive:true});const now=Date.now();const es=[ev('turn/start',{turn:1},now-1000)];pair(es,'subagent','w',now-500);pair(es,'grep','r',now-250);
 fs.writeFileSync(path.join(root,'session.v4.jsonl.zstd'),Buffer.concat(es.map(e=>zlib.zstdCompressSync(Buffer.from(JSON.stringify(e)+'\n')))));const proc=spawn(process.execPath,[path.resolve('watcher.mjs')],{env:{...process.env,HOME:home,USERPROFILE:home,LOCALAPPDATA:xdg,XDG_DATA_HOME:xdg},stdio:'ignore'});const out=path.join(xdg,'dsh-live-status','sessions',sid+'.json');try{for(let i=0;i<40&&!fs.existsSync(out);i++)await new Promise(r=>setTimeout(r,100));const d=JSON.parse(fs.readFileSync(out));assert.equal(d.recentCue.speech,'亿万鲸子，冲锋！');assert.equal(d.recentActivity.kind,'search');assert.notEqual(d.runState,'tool');}finally{const ended=new Promise(r=>proc.once('exit',r));proc.kill();await ended;fs.rmSync(dir,{recursive:true,force:true});}
});
