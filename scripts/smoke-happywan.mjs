import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const ctx=vm.createContext({URL});vm.runInContext(readFileSync('js/models.js','utf8'),ctx);const M=ctx.VSModels;
assert.equal(M.listModels().length,12);
assert.equal(new Set(M.MODEL_ORDER).size,12);
for(const [id,rates] of [['happywan',[50,100,200]],['happywan-prime',[68,140,280]]]){
 const m=M.getModel(id);assert.equal(m.family,'wan');assert.equal(m.durations.length,44);
 for(const [i,res] of ['480p','720p','1080p'].entries())for(let duration=2;duration<=45;duration++){
  assert.equal(M.estimateCreditsFromUsd(M.estimateCost(duration,res,id).total),rates[i]*duration);
  const {body,submitPath,pollKind}=M.buildRequest(id,'local test',duration,res,'16:9',[]);
  assert.equal(body.model,id);assert.equal(body.seconds,String(duration));assert.equal(body.size,res.toUpperCase());assert.equal(body.generate_audio,true);
  assert.equal(submitPath,'/v1/videos');assert.equal(M.pollPath('local-task',pollKind),'/v1/videos/local-task');
 }
 const request=M.buildRequest(id,'local test',45,'720p','adaptive',[{type:'first_frame',url:'https://example.com/first.png'},{type:'last_frame',url:'https://example.com/last.png'}]);
 assert.equal(request.body.media.length,2);
 const snap=M.snapParams(m,99,'4k','21:9');assert.equal(snap.duration,45);assert.equal(snap.resolution,'1080p');assert.ok(m.ratios.includes(snap.ratio));
}
for(const lang of ['zh','en','es','pt','ja','ko']){let pack;vm.runInNewContext(readFileSync('js/lang/'+lang+'.js','utf8'),{VSI18n:{register:(l,m,p)=>pack=p}});for(const key of ['model_desc_happywan','model_desc_happywan_prime','models_common','models_more','models_less'])assert.ok(pack[key],lang+' '+key);}
console.log('HappyWan: all 264 duration/resolution credit estimates, explicit request sizes, frames, snapping and six languages passed');
