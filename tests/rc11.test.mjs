import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {jobsSnapshot,hostJobRows,watchHostRows,targetDiagnostic,chooseOutputTarget,observeDownload,outputView} from '../output-observer.mjs';
const download={id:'dl',status:'running',startedAt:1796912486389,activityKind:'download'};
const server={id:'http',status:'running',startedAt:2,activityKind:'execute'};
const meter=(p,b)=>`  ${p} 8192k ${p} ${b} 0 0 199k 0 0:00:40 --:--:-- 0:00:40 199k\r`;
function model(){let snapshot={rows:{},observed:{}};const calls=[],released=[];return {calls,released,set(v){snapshot=v},service:{state:{getSnapshot(){return snapshot}},watchRows(sid){calls.push(['watch',sid]);return ()=>released.push(['watch',sid])},observe(sid,id){calls.push(['observe',sid,id]);return ()=>released.push(['observe',sid,id])}}};}
test('RC11 actual store contract: no direct rows/observed on state, roster arrives asynchronously, download auto-selects alongside HTTP',()=>{
 const m=model();assert.equal(m.service.state.rows,undefined);assert.equal(m.service.state.observed,undefined);let status;const stop=watchHostRows(m.service,'s',v=>status=v);assert.equal(status,'watching');assert.equal(hostJobRows(m.service,'s').status,'rows-pending');
 m.set({rows:{s:[server,download],other:[{...download,id:'private'}]},observed:{}});const roster=hostJobRows(m.service,'s');assert.deepEqual(roster.rows,[server,download]);assert.equal(roster.status,'ready');assert.equal(chooseOutputTarget([server,download],roster.rows,'s',true,false,'').id,'dl');assert.equal(hostJobRows(m.service,'missing').status,'rows-pending');stop();stop();assert.deepEqual(m.released,[['watch','s']]);
});
test('RC11 snapshot output view plus fresh CR meter drives actual subscription, never uses output.total as transfer count',()=>{
 const m=model();m.set({rows:{s:[server,download]},observed:{}});const t=chooseOutputTarget([server,download],hostJobRows(m.service,'s').rows,'s',true,false,'');let sample,cb,diag;const stop=observeDownload(m.service,t,v=>sample=v,{schedule:fn=>(cb=fn,1),cancel:()=>{},diagnose:v=>diag=v});assert.equal(diag.status,'no-view');
 m.set({rows:{s:[server,download]},observed:{dl:{jobId:'dl',text:meter(4,'363k'),streaming:true,gapBefore:false}}});cb();assert.equal(sample.progress.percent,4);assert.equal(diag.status,'progress');assert.equal(outputView(m.service,'s','dl',download.startedAt).text,meter(4,'363k'));
 m.set({rows:{s:[server,download]},observed:{dl:{jobId:'dl',text:meter(8,'655k'),streaming:true,gapBefore:false}}});cb();assert.equal(sample.progress.percent,8);stop();assert.deepEqual(m.calls,[['observe','s','dl']]);assert.deepEqual(m.released,[['observe','s','dl']]);
});
test('RC11 missing service, roster capability, pending rows, id/status/start mismatches are distinct and do not leak raw errors',()=>{
 assert.equal(hostJobRows(null,'s').status,'service-missing');assert.equal(hostJobRows({state:{getSnapshot(){throw Error('secret')}}},'s').status,'rows-unavailable');assert.equal(jobsSnapshot({state:{getSnapshot(){throw Error('secret')}}}),null);let s;watchHostRows({},'s',v=>s=v)();assert.equal(s,'rows-watch-unavailable');watchHostRows({watchRows(){throw Error('secret')}},'s',v=>s=v)();assert.equal(s,'rows-watch-error');
 const d=(host,rs='ready',ws='watching')=>targetDiagnostic({},rs,ws,host,download);assert.equal(d([]),'host-id-missing');assert.equal(d([],'rows-pending'),'rows-pending');assert.equal(d([{...download,status:'completed'}]),'host-not-running');assert.equal(d([{...download,startedAt:1}]),'host-start-mismatch');assert.equal(chooseOutputTarget([{...download,startedAt:0}],[{...download,startedAt:0}],'s',true,false,''),null);
});
test('RC11 production utilities slot uses shared snapshot and owns row subscription, not injected useJobs',()=>{
 const c=fs.readFileSync(new URL('../client.js',import.meta.url),'utf8');assert.doesNotMatch(c,/props\.useJobs/);assert.match(c,/watchHostRows\(props.jobsService,sid/);assert.match(c,/hostJobRows\(props.jobsService,sid\)/);assert.match(c,/resolveOutputTarget\(\{service:props.jobsService,rowState:roster.status,watchState:watchStatus,host:hostRows,rows:baseRows/);assert.match(c,/亿万鲸子，冲锋！/);
});
