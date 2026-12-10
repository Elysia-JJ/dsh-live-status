import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {resolveOutputTarget,chooseOutputTarget,observeDownload,targetDiagnostic} from '../output-observer.mjs';
const start=1796913044584;
const dl={id:'pwsh-8c0f043d49a54d73',status:'running',startedAt:start,activityKind:'download'};
const http={id:'pwsh-d421fecff24e41fa',status:'running',startedAt:start-3584,activityKind:'execute'};
const service={};
const defaults={service,rowState:'ready',watchState:'watching',host:[http,dl],rows:[http,dl],sid:'s',open:true,dataReady:true};
const resolve=patch=>resolveOutputTarget({...defaults,...patch});
test('RC12 exact RC11 shape: ready two-row roster and pending watch acknowledgement selects the sole download',()=>{
 for(const watchState of [null,undefined,'watching']){const d=resolve({watchState});assert.equal(d.reason,'selected');assert.equal(d.target.id,dl.id);assert.equal(d.target.startedAt,start);assert.equal(d.hostCount,2);assert.equal(d.downloadCount,1);}
 assert.equal(targetDiagnostic(service,'ready',null,[http,dl],dl),'selected');
});
test('RC12 every gate has a specific reason and prevents subscription; diagnostics are never a separate gate',()=>{
 for(const [patch,reason] of [[{sid:''},'session-missing'],[{open:false},'panel-closed'],[{rows:[http]},'no-download'],[{service:null},'service-missing'],[{dataReady:false},'collector-unavailable'],[{watchState:'rows-watch-error'},'rows-watch-error'],[{rowState:'rows-pending'},'rows-pending'],[{host:[http]},'host-id-missing'],[{host:[http,dl,dl]},'host-id-ambiguous'],[{host:[http,{...dl,status:'completed'}]},'host-not-running'],[{host:[http,{...dl,startedAt:0}]},'host-start-missing'],[{host:[http,{...dl,startedAt:start+1}]},'host-start-mismatch']]) {const d=resolve(patch);assert.equal(d.reason,reason);assert.equal(d.target,null);}
 const other={...dl,id:'other'};assert.equal(resolve({rows:[dl,other],host:[dl,other]}).reason,'selection-required');assert.equal(resolve({rows:[dl,other],host:[dl,other],showJobs:true,openJob:'other'}).target.id,'other');
});
test('RC12 strict identity: host/merged/collector timestamp mismatches and invalid starts are explicit, never guessed',()=>{
 const d=resolve({rows:[http,{...dl,collectorIdentity:{startedAt:start-12}}]});assert.equal(d.reason,'host-start-mismatch');assert.equal(d.comparison.collectorStart,start-12);assert.equal(d.comparison.hostStart,start);assert.equal(d.comparison.candidateId,dl.id);assert.equal(d.comparison.hostId,dl.id);
 assert.equal(resolve({rows:[http,{...dl,collectorIdentity:{startedAt:null}}]}).target,null);
 assert.equal(resolve({host:[http,{...dl,ok:false}]}).reason,'host-not-running');assert.equal(chooseOutputTarget([dl],[{...dl,startedAt:start+1}],'s',true,false,''),null);
});
test('RC12 real client merge retains conflicting timestamps for diagnosis, never imports conflicting collector file or label',()=>{
 const src=fs.readFileSync(new URL('../client.js',import.meta.url),'utf8');const exposed=src.replace('    function Row(props)','    globalThis.testApi={mergeJobs,resolveOutputTarget};\n    function Row(props)');const ctx={window:{__ModuleLoader__:{load:d=>d.factory(()=>({createElement(){}}))}}};vm.runInNewContext(exposed,ctx);
 const host=[http,{...dl,activityKind:'execute'}], collector=[{jobId:dl.id,status:'running',startedAt:start+12,activityKind:'download',file:{sizeBytes:123},label:'SECRET'}];
 const merged=ctx.testApi.mergeJobs(host,collector);assert.equal(merged[1].collectorIdentity.startedAt,start+12);assert.equal(merged[1].file,undefined);assert.ok(!JSON.stringify(merged).includes('SECRET'));assert.equal(ctx.testApi.resolveOutputTarget({...defaults,host,rows:merged}).reason,'host-start-mismatch');
 const corrected=ctx.testApi.mergeJobs(host,[{...collector[0],startedAt:start}]);assert.equal(ctx.testApi.resolveOutputTarget({...defaults,host,rows:corrected}).target.id,dl.id);
});
test('RC12 production UI consumes the single decision and captures service once per apply; no misleading fallback label',()=>{
 const src=fs.readFileSync(new URL('../client.js',import.meta.url),'utf8');const module=fs.readFileSync(new URL('../output-observer.mjs',import.meta.url),'utf8').replaceAll('export function','function');assert.ok(src.includes(module));assert.match(src,/const outputDecision=resolveOutputTarget/);assert.match(src,/const target=outputDecision.target/);assert.match(src,/const d=outputDecision,c=d.comparison/);assert.doesNotMatch(src,/host-unmatched/);assert.doesNotMatch(src,/watchStatus==='watching'/);assert.match(src,/const jobsService=ctx.jobs;/);assert.match(src,/StatusChip\(\{\.\.\.props,jobsService\}\)/);
});
