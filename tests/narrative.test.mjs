import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {narrativeFor,narrativeFile} from '../narrative.mjs';
import {derive} from '../watcher.mjs';
import {activityOf} from '../activity.mjs';
const now=Date.now();
const base={sessionId:'session-demo',turn:1,turnStartedAt:now-60000,actionStartedAt:now-5000,lastEventAt:now-1000,collectorAt:now,runState:'tool',plan:[]};
const say=(activity,data={},extra={})=>narrativeFor({data:{...base,...data},activity,now,...extra});
const ev=(type,data,time=now)=>({type,data,time});
test('RC6 shared source exact; active whale trigger for both tools, no stale or contradictory quote',()=>{
 const text=fs.readFileSync(new URL('../client.js',import.meta.url),'utf8');const shared=fs.readFileSync(new URL('../narrative.mjs',import.meta.url),'utf8').replaceAll('export function','function');assert.ok(text.includes(shared));
 for(const actionName of ['subagent','subagent_fork']){assert.equal(say('collaborate',{actionName}),'亿万鲸子，冲锋！');assert.equal(say('collaborate',{actionName},{healthKey:'failed'}),'亿万鲸子，冲锋！');assert.notEqual(say('unknown',{actionName}),'亿万鲸子，冲锋！');assert.notEqual(say('collaborate',{actionName,collectorAt:now-46000}),'亿万鲸子，冲锋！');assert.notEqual(say('idle',{actionName,runState:'idle'}),'亿万鲸子，冲锋！');}
});
test('RC6 deterministic action tone, no per-second shuffle, explicit waiting tiers',()=>{
 const first=say('modify');for(let i=1;i<10;i++)assert.equal(say('modify',{}, {now:now+i*1000}),first);
 const d={...base,runState:'thinking',lastEventAt:now-1000};const at=t=>narrativeFor({data:{...d,collectorAt:now+t},activity:'thinking',now:now+t});
 assert.notEqual(at(0),at(15000));assert.match(at(45000),/状态暂时未知/);assert.match(at(180000),/无法确认进展/);assert.equal(at(45000),at(60000));
});
test('RC6 safe basename from explicit tool arguments only, raw text never inserted',()=>{
 for(const p of ['.env','/home/me/secret.json','https://x/a.js','/tmp/api-key.txt','a.js?secret=foo','foo\nbar.js','C:\\Users\\abc\\token.json'])assert.equal(narrativeFile(p),'',p);
 assert.equal(narrativeFile('C:\\Users\\someone\\src\\health.mjs'),'health.mjs');assert.equal(narrativeFile('/tmp/测试 文件.js'),'测试 文件.js');
 const events=[ev('turn/start',{turn:1},now-5000),ev('tool/call',{turn:1,callId:'a',name:'edit',arguments:{file_path:'/private/user/src/health.mjs',instruction:'secretXYZ'}},now-1000)];
 const d=derive('s',events,now);assert.equal(d.narrativeTarget,'health.mjs');const line=narrativeFor({data:d,activity:activityOf(d,null,false),now:Date.now()});assert.match(line,/health\.mjs/);assert.doesNotMatch(line,/private|secretXYZ/);
 assert.doesNotMatch(say('search',{actionArg:'secret query string'}),/secret/);
});
test('RC6 background download and foreground edit coexist; progress requires one real task',()=>{
 const j={status:'running',activityKind:'download',progress:{percent:62.8},file:{sizeBytes:1024**3}};
 assert.match(say('modify',{narrativeTarget:'watcher.mjs'},{rows:[j]}),/后台有下载任务.*watcher\.mjs/);
 assert.match(say('observe',{}, {rows:[j]}),/宿主报告 62\.8%/);
 for(const rows of [[{...j,progress:null}],[j,j],[{...j,status:'completed'}],[{...j,progress:{percent:101}}]]) assert.doesNotMatch(say('observe',{}, {rows}),/%/);
 assert.doesNotMatch(say('observe',{}, {rows:[j],healthKey:'suspect'}),/%/);
 assert.match(say('observe',{}, {rows:Array.from({length:50},()=>j)}),/50 个/);
});
test('RC6 plan counts reflect only explicit todo state; idle not falsely successful',()=>{
 assert.match(say('plan',{plan:[{state:'done'},{state:'todo'},{state:'doing'}]}),/2 项/);
 assert.match(say('plan',{plan:[{state:'done'}]}),/已标记完成.*验收/);
 assert.doesNotMatch(say('idle',{runState:'idle'}),/成功|全部完成|通过/);
 assert.match(say('idle',{runState:'idle'},{rows:[{status:'running'}]}),/1 个任务/);
});
test('RC6 results use paired explicit flags, streak and same-tool recovery, reset on new turn',()=>{
 const es=[ev('turn/start',{turn:1},now-10000)];
 const add=(id,name,isError,t)=>{es.push(ev('tool/call',{turn:1,callId:id,name},t-1),ev('tool/result',{turn:1,message:{toolCallId:id,...(isError===undefined?{}:{isError}),content:[{text:'secret error text'}]}},t));};
 const get=()=>{const d=derive('s',es,now);return [d,narrativeFor({data:d,activity:activityOf(d,null,false),now:Date.now()})];};
 add('1','bash',true,now-5000);assert.match(get()[1],/错误|报错/);assert.doesNotMatch(get()[1],/secret/);
 add('2','bash',true,now-4000);assert.match(get()[1],/连续 2 次/);
 add('3','bash',false,now-3000);assert.match(get()[1],/同类工具.*没有返回错误/);assert.doesNotMatch(get()[1],/全部通过|任务成功/);
 add('4','bash',undefined,now-2000);assert.equal(get()[0].lastResult,null);
 es.push(ev('tool/result',{turn:1,message:{toolCallId:'not-matched',isError:true}},now-1500));assert.equal(get()[0].lastResult,null);
 es.push(ev('turn/end',{turn:1},now-1200),ev('turn/start',{turn:2},now-1000));assert.equal(get()[0].lastResult,null);
});
test('RC6 stale and unknown evidence suppresses active/progress narration, failure never claims success',()=>{
 assert.match(say('modify',{collectorAt:now-46000,narrativeTarget:'client.js'}),/不乱猜/);
 assert.doesNotMatch(say('unknown',{narrativeTarget:'client.js'}),/client\.js/);
 assert.match(say('modify',{narrativeTarget:'client.js'},{healthKey:'failed'}),/任务失败/);
 assert.doesNotMatch(say('post-tool',{lastResult:{at:now-121000,ok:true,recovered:true}}),/没有返回错误/);
});
