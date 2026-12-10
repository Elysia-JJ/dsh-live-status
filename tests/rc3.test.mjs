import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import vm from 'node:vm';
import {spawn,spawnSync} from 'node:child_process';
import {derive,attachFileProgress,judgeHealth,redact} from '../watcher.mjs';
import {healthOf,jobHealth} from '../health.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rc3-'));
const base=Date.now();
const data=(jobs=[],now=base)=>({collectorAt:now,runState:'tool',lastEventAt:now,turnStartedAt:now-1000,jobs});
const run=(id,extra={})=>({jobId:id,status:'running',startedAt:base,...extra});
const evt=(type,data,time=base)=>({type,data,time});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const src=fs.readFileSync(new URL('../client.js',import.meta.url),'utf8');
const healthSrc=fs.readFileSync(new URL('../health.mjs',import.meta.url),'utf8').replaceAll('export function','function');
const exposed=src.replace('    function Row(props)', '    globalThis.testApi={observeJobs,mergeJobs,judgeHealth,jobHealth,healthOf};\n    function Row(props)');
const context={window:{__ModuleLoader__:{load:d=>d.factory(()=>({createElement(){}}))}},Date};
vm.runInNewContext(exposed,context);
const api=context.testApi;
test('RC3 first zero-byte sample is baseline, no activity',()=>{
 const f=path.join(dir,'empty');fs.writeFileSync(f,'');const j=run('empty',{rawLabel:`curl -o "${f}" https://example.test`});attachFileProgress([j],base);
 assert.equal(j.file.lastGrowthAt,null);assert.equal(j.file.speedBps,0);assert.equal(judgeHealth(data([j]),base).key,'unknown');
});
test('RC3 post-start sparse preallocation never claims transferred bytes or healthy',()=>{
 const f=path.join(dir,'sparse');fs.writeFileSync(f,'');const j=run('sparse',{rawLabel:`curl -o ${f} https://example.test`});attachFileProgress([j],base);fs.truncateSync(f,1024**3);attachFileProgress([j],base+3000);
 assert.equal(j.file.sizeBytes,1024**3);assert.equal(j.file.precise,false);assert.equal(judgeHealth(data([j],base+3000),base+3000).key,'unknown');
 fs.unlinkSync(f);attachFileProgress([j],base+6000);assert.equal(j.file,undefined);
});
test('RC3 host output first observation, refresh, increment, reset and removal',()=>{
 const mk=n=>[{id:'a',startedAt:base,status:'running',output:{total:n}}];
 let x=api.observeJobs(mk(0),new Map(),base);assert.equal(x.rows[0].lastGrowthAt,null);
 x=api.observeJobs(mk(10),x.next,base+1000);assert.equal(x.rows[0].lastGrowthAt,base+1000);
 assert.equal(api.observeJobs(mk(10),new Map(),base+2000).rows[0].lastGrowthAt,null);
 x=api.observeJobs(mk(0),x.next,base+3000);assert.equal(x.rows[0].lastGrowthAt,null);
 assert.equal(api.observeJobs([],x.next,base+4000).next.size,0);
});
test('RC3 nonzero exit survives real client merge; shared implementation identical',()=>{
 assert.ok(src.includes(healthSrc));const host=[{id:'a',status:'completed',startedAt:base,exitCode:null,ok:null}];
 const rows=api.mergeJobs(host,[{jobId:'a',status:'completed',startedAt:base,exitCode:7,ok:false,finishedAt:base}]);
 assert.equal(api.judgeHealth(data(rows),null,rows).key,'failed'); assert.equal(api.jobHealth(rows[0],base).key,'failed');
});
test('RC3 mixed healthy/stalled/unknown and stale heartbeat',()=>{
 const a=run('a',{lastGrowthAt:base-1000});const b=run('b',{lastGrowthAt:base-121000});
 assert.equal(healthOf(data([a,b]),null,[a,b],base).key,'suspect');assert.equal(healthOf(data([a,run('c')]),null,[a,run('c')],base).key,'unknown');
 assert.equal(healthOf(data([a]),null,[a],base+46000).key,'unknown');assert.equal(jobHealth(a,base).key,'ok');
});
test('RC3 old unmatched tool does not pollute new turn; all 20 running jobs survive',()=>{
 const events=[evt('turn/start',{turn:1},base-5000),evt('tool/call',{turn:1,callId:'old',name:'pwsh'},base-4000),evt('turn/end',{turn:1},base-3000),evt('turn/start',{turn:2},base-2000)];
 for(let i=0;i<20;i++)events.push(evt('job/registered',{jobId:'j'+i,label:'job',startedAt:base-1000}));
 const d=derive('s',events,base);assert.equal(d.runState,'thinking');assert.equal(d.jobs.length,20);assert.equal(api.mergeJobs([],d.jobs).length,20);
});
test('RC3 redaction hides full cookies, signed URLs and host raw details',()=>{
 const text=redact('curl -H "Cookie: a=secretone; b=secrettwo" https://x.test/path?X-Amz-Signature=secretthree&x=secretfour --token secretfive');
 for(const v of ['secretone','secrettwo','secretthree','secretfour','secretfive']) assert.ok(!text.includes(v),text);
 const rows=api.observeJobs([{id:'a',status:'running',label:'secretlabel',detail:'secretdetail',progress:'secretprogress',output:{total:0,text:'secretoutput'}}],new Map(),base).rows;
 assert.ok(!JSON.stringify(rows).includes('secret'));
});
test('RC3 relative path rejected; session-specific file baselines; replacement/truncation reset',()=>{
 const f=path.join(dir,'a b.bin');fs.writeFileSync(f,'abc');const a=run('same',{rawLabel:`curl -o "${f}" https://x`});const b={...a};
 attachFileProgress([a],base,'s1');fs.appendFileSync(f,'abc');attachFileProgress([a],base+1000,'s1');attachFileProgress([b],base+1000,'s2');
 assert.equal(a.file.deltaBytes,3);assert.equal(b.file.lastGrowthAt,null);
 fs.truncateSync(f,0);attachFileProgress([a],base+2000,'s1');assert.equal(a.file.lastGrowthAt,null);
 const rel=run('rel',{rawLabel:'curl -o relative.bin https://x'});attachFileProgress([rel],base);assert.equal(rel.file,undefined);
});
test('RC3 real collector loop: unchanged zstd log expires error, >320 frames retain active job, concurrent lock', {timeout:18000},async()=>{
 const home=path.join(dir,'home'),xdg=path.join(dir,'data'),sid='session-rc3',root=path.join(home,'.dsh','sessions','ws',sid);fs.mkdirSync(root,{recursive:true});
 const now=Date.now();const es=[evt('turn/start',{turn:1},now-130000),evt('job/registered',{jobId:'long',label:'silent job'},now-129000),evt('tool/call',{turn:1,callId:'e',name:'pwsh'},now-119000),evt('tool/result',{turn:1,message:{toolCallId:'e',isError:true,content:[{text:'boom'}]}},now-118000)];
 for(let i=0;i<340;i++)es.push(evt('step/start',{turn:1,step:i},now-1000));
 fs.writeFileSync(path.join(root,'session.v4.jsonl.zstd'),Buffer.concat(es.map(e=>zlib.zstdCompressSync(Buffer.from(JSON.stringify(e)+'\n')))));
 const env={...process.env,HOME:home,USERPROFILE:home,LOCALAPPDATA:xdg,XDG_DATA_HOME:xdg};const watcher=path.resolve('watcher.mjs');const child=spawn(process.execPath,[watcher],{env,stdio:'ignore'});const out=path.join(xdg,'dsh-live-status','sessions',sid+'.json');
 try{for(let i=0;i<30&&!fs.existsSync(out);i++)await sleep(100);const first=JSON.parse(fs.readFileSync(out));assert.equal(first.errors.length,1);assert.equal(first.jobs[0].jobId,'long');assert.equal(first.turnStartedAt,now-130000);
 const other=spawnSync(process.execPath,[watcher],{env,timeout:2000,encoding:'utf8'});assert.equal(other.status,0);assert.match(other.stdout,/already running/);
 await sleep(3500);const second=JSON.parse(fs.readFileSync(out));assert.equal(second.errors.length,0);assert.ok(second.collectorAt>first.collectorAt);assert.equal(second.jobs[0].jobId,'long');
 }finally{const closed=new Promise(r=>child.once('close',r));child.kill();await closed;}
});
test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
