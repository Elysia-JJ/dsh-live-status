import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {streamMeter,outputView,chooseOutputTarget,observeDownload,observedProgress} from '../output-observer.mjs';
const line=(p=4,bytes='363k')=>`  ${p} 8192k ${p} ${bytes} 0 0 199k 0 0:00:40 --:--:-- 0:00:40 199k\r`;
const target={sid:'s',id:'j',startedAt:1,key:JSON.stringify(['s','j',1])};
const run={id:'j',startedAt:1,status:'running',activityKind:'download'};
const view=text=>({text,sessionId:'s',jobId:'j',startedAt:1});
test('RC9 exact Windows curl sample uses Received percentage, binary approximate sizes, speed and ETA',()=>{
 const p=streamMeter({text:'header\r\n'+line()});assert.equal(p.percent,4);assert.equal(p.doneBytes,363*1024);assert.equal(p.totalBytes,8192*1024);assert.equal(p.speedBps,199*1024);assert.equal(p.etaSec,40);assert.equal(p.rounded,true);
 assert.equal(streamMeter({text:'0 0 0 0 0 0 0 0 --:--:-- --:--:-- --:--:-- 0\r'}),null);
 assert.equal(streamMeter({text:'20 8192k 4 363k 16 100k 199k 100k 0:00:40 --:--:-- 0:00:40 199k\r'}),null);
});
test('RC9 aria2 separate grammar with sizes, speed and ETA; no raw GID or log text',()=>{
 const p=streamMeter({text:'[#1a2b3c 1.2MiB/8.0MiB(15%) CN:1 DL:1.2MiB ETA:5s]'});assert.equal(p.percent,15);assert.equal(p.speedBps,Math.round(1.2*1024**2));assert.equal(p.etaSec,5);assert.ok(!JSON.stringify(p).includes('1a2b3c'));
});
test('RC9 rejects truncated/gapped/unknown lines, raw percentages, stale unrelated output and no total',()=>{
 for(const v of [{text:line(),gap:true},{text:line().trim()},{text:'62%'},{text:line()+'finished unrelated\r'},{text:'x'.repeat(9000)+line().trim()+'\r'},{text:'101 8192k 101 363k 0 0 199k 0 0:00:40 --:--:-- 0:00:40 199k\r'}])assert.equal(streamMeter(v),null,JSON.stringify(v).slice(0,100));
});
test('RC9 state.observed/direct keyed state adapters check session and job identity',()=>{
 for(const state of [{observed:{j:view(line())}},{j:view(line())},{observed:new Map([['j',view(line())]])}])assert.equal(outputView({state},'s','j',1).text,line());
 assert.equal(outputView({state:{observed:{j:{...view(line()),sessionId:'other'}}}},'s','j',1),null);assert.equal(outputView({state:{j:{...view(line()),startedAt:2}}},'s','j',1),null);assert.equal(outputView({state:{j:{total:100}}},'s','j',1),null);
});
test('RC9 single active download or explicitly opened multi-job detail only, no collector-only/terminal subscription',()=>{
 assert.deepEqual(chooseOutputTarget([run],[run],'s',true,false,''),target);
 const rows=[run,...Array.from({length:49},(_,i)=>({...run,id:'other'+i}))];assert.equal(chooseOutputTarget(rows,rows,'s',true,false,''),null);assert.equal(chooseOutputTarget(rows,rows,'s',true,true,'other12').id,'other12');
 for(const args of [[[run],[run],'s',false,false,''],[[run],[],'s',true,false,''],[[{...run,status:'completed'}],[run],'s',true,false,''],[[run],[{...run,startedAt:2}],'s',true,false,'']])assert.equal(chooseOutputTarget(...args),null);
});
test('RC9 observe contract: only read-only subscribe, ignore preexisting tail, new CR data, timeout, gap, release',()=>{
 let time=1000, callback, releases=0, sample=null, calls=[];const service={state:{observed:{j:view(line())}},observe(...args){calls.push(args);return ()=>{releases++}},kill(){assert.fail('must never kill')}};
 const close=observeDownload(service,target,v=>{sample=v},{now:()=>time,schedule:(fn,ms)=>{assert.equal(ms,1000);callback=fn;return 7},cancel:id=>assert.equal(id,7)});
 assert.deepEqual(calls,[['s','j']]);assert.equal(sample,null);service.state.observed.j=view(line(8,'655k'));time+=1000;callback();assert.equal(sample.progress.percent,8);assert.equal(observedProgress(sample,target,time).percent,8);assert.equal(observedProgress(sample,{...target,key:'different'},time),null);
 time+=8000;service.state.observed.j=view(line(8,'655k')+'partial chunk');callback();assert.equal(sample.at,2000);time+=8000;callback();assert.equal(sample,null);service.state.observed.j={...view(line(9,'737k')),gapBefore:3};callback();assert.equal(sample,null);service.state.observed.j=view(line(10,'819k'));callback();assert.equal(sample.progress.percent,10);
 close();close();assert.equal(releases,1);service.state.observed.j=view(line(11,'901k'));callback();assert.equal(sample.progress.percent,10);
});
test('RC9 missing service or observe error degrades without raw output or exceptions',()=>{
 const pub=()=>assert.fail('no usable progress');observeDownload(null,target,pub)();observeDownload({observe(){throw new Error('permission denied')}},target,pub)();
});
test('RC9 production client includes exact shared adapter and jobs injection, no JobView.output.text fallback',()=>{
 const src=fs.readFileSync(new URL('../client.js',import.meta.url),'utf8'),module=fs.readFileSync(new URL('../output-observer.mjs',import.meta.url),'utf8').replaceAll('export function','function');assert.ok(src.includes(module));assert.match(src,/inject: \['slots', 'jobs'\]/);assert.match(src,/const jobsService=ctx.jobs/);assert.match(src,/StatusChip\(\{\.\.\.props,jobsService\}\)/);assert.match(src,/useDownloadOutput\(props.jobsService,target\)/);assert.doesNotMatch(src,/parseDownloadOutput\(j.output/);
});
