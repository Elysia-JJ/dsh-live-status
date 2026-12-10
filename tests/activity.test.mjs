import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {toolActivity,commandKind,activityOf,parseProgress} from '../activity.mjs';
import {derive} from '../watcher.mjs';
const now=Date.now();
const src=fs.readFileSync(new URL('../client.js',import.meta.url),'utf8');
const shared=fs.readFileSync(new URL('../activity.mjs',import.meta.url),'utf8').replaceAll('export function','function');
const watcher=fs.readFileSync(new URL('../watcher.mjs',import.meta.url),'utf8');
test('RC5 shared activity source and exact whale quote are retained',()=>{
 assert.ok(src.includes(shared));
 assert.match(watcher,/outData\.speech = narrativeFor/);
 assert.match(src,/return '亿万鲸子，冲锋！';/);
});
test('RC5 explicit tool types, safe command classification',()=>{
 for(const [tool,want] of Object.entries({read:'read',write:'modify',edit:'modify',grep:'search',glob:'search',web_search:'search',subagent:'collaborate',subagent_fork:'collaborate',comfy_run:'draw',job_output:'observe',todo_write:'plan',unknown:'execute'})) assert.equal(toolActivity(tool),want);
 for(const [cmd,want] of [['curl -L -o file https://x','download'],['curl https://x','execute'],['aria2c -o file https://x','download'],['Invoke-WebRequest -Uri x -OutFile y','download'],['npm test','test'],['node --test x','test'],['echo curl -o x','execute'],['echo hello; npm test','execute'],['python random.py','execute']]) assert.equal(commandKind(cmd),want,cmd);
});
test('RC5 real log calls drive current state and result transition, no background override',()=>{
 const e=(type,data,time)=>({type,data,time});
 const es=[e('turn/start',{turn:1},now-5000),e('step/start',{turn:1,step:1},now-4000),e('job/registered',{jobId:'j',label:'curl -o file https://x',startedAt:now-3000},now-3000),e('tool/call',{turn:1,callId:'a',name:'edit',arguments:'{"file_path":"src/test.js"}'},now-2000)];
 let d=derive('s',es,now); assert.equal(d.activityKind,'modify');assert.match(d.actionArg,/test.js/);assert.equal(d.jobs[0].activityKind,'download');assert.equal(activityOf(d,{running:true},false,d.jobs),'modify');
 es.push(e('tool/result',{turn:1,message:{toolCallId:'a'}},now-1000));d=derive('s',es,now);assert.equal(activityOf(d,{running:true},false,d.jobs),'post-tool');
 es.push(e('tool/call',{turn:1,callId:'b',name:'subagent'},now));d=derive('s',es,now);assert.equal(activityOf(d,{running:true},false,d.jobs),'collaborate');assert.equal(activityOf(d,{running:false},false,d.jobs),'unknown');
 assert.equal(activityOf(null,null,false),'unknown');assert.equal(activityOf(d,{running:true,waiting:true},false),'waiting');
});
test('RC5 progress only from recognizable numeric host progress, never arbitrary text or logical length',()=>{
 assert.equal(parseProgress('62.8%','download').percent,62.8);assert.equal(parseProgress('下载进度： 25%','download').percent,25);
 assert.equal(parseProgress(' 62  100M  62  62M  0  0  2M  0  0:00:50  0:00:31  0:00:19  2M','download').percent,62);
 assert.equal(parseProgress('[#abcdef 1GiB/2GiB(50%) CN:4 DL:2MiB]','download').percent,50);
 assert.deepEqual(parseProgress({downloadedBytes:100,totalBytes:200,speedBps:10},'download'),{percent:50,doneBytes:100,totalBytes:200,speedBps:10,source:'宿主进度字段'});
 for(const v of [null,20,'token=secret 25%','1000%','download 120%','file length 20%',{sizeBytes:100,totalBytes:200},{percent:-2},{percent:Infinity},{downloadedBytes:101,totalBytes:100}]) assert.equal(parseProgress(v,'download'),null,JSON.stringify(v));
 assert.equal(parseProgress('50%','modify'),null);
});
