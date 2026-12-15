import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const ctx = vm.createContext({window:{}});
vm.runInContext(readFileSync('js/models.js','utf8'),ctx);
const M=ctx.VSModels;
const mini='dreamina-seedance-2-0-mini-260615';
assert.equal(M.DEFAULT_MODEL_ID,mini);
assert.equal(M.MODEL_ORDER[0],mini);
assert.equal(M.listModels()[0].id,mini);
const src=readFileSync('js/app.js','utf8');
const init=src.slice(src.indexOf('  var savedGenForm ='),src.indexOf("  var genNotice ="));
for(const saved of [null,{}, {model:''},{model:'wan3.0-video'},{model:'kling-v3'},{model:'happywan'},{model:'happywan-prime'}]) {
 const c=vm.createContext({M,isBuiltInPresetPrompt:()=>false,A:{store:{get:(key,d)=>key==='gen_form'?saved:d,remove(){}}}});
 vm.runInContext(init,c);
 assert.equal(c.gen.model,saved?.model||mini);
}
for(const file of ['js/models.js','js/lang/en.js','js/lang/zh.js']) assert.doesNotMatch(readFileSync(file,'utf8'),/solid default|作为默认选项/);
console.log('Model default, Mini-first picker and saved forms passed');
// Forms saved before v2 that still hold an auto-filled preset (older ones mixed languages) start empty once.
const hashSrc=src.slice(src.indexOf('  var PRESET_PROMPT_HASHES'),src.indexOf('\n  }\n',src.indexOf('  function isBuiltInPresetPrompt'))+4);
const legacyMixed='Subject: fluffy 6 month golden retriever puppy';
for(const [saved,expect] of [
  [{prompt:'my own cat video'},'my own cat video'],
  [{prompt:'my own cat video',v:2},'my own cat video'],
]) {
 const c=vm.createContext({M,A:{store:{get:(key,d)=>key==='gen_form'?saved:d,remove(){}}}});
 vm.runInContext(hashSrc+init,c);
 assert.equal(c.gen.prompt,expect);
 assert.equal(c.gen.v,2);
}
{
 const c=vm.createContext({});vm.runInContext(hashSrc,c);
 const en={};vm.runInNewContext(readFileSync('js/lang/en.js','utf8'),{VSI18n:{register:(l,m,v)=>Object.assign(en,v)}});
 assert.ok(c.isBuiltInPresetPrompt(en.example_shopping_prompt),'current preset recognised');
 assert.ok(!c.isBuiltInPresetPrompt(legacyMixed+' edited by me'),'edited prompt kept');
 const saved={prompt:en.example_canyon_prompt};
 const c2=vm.createContext({M,A:{store:{get:(key,d)=>key==='gen_form'?saved:d,remove(){}}}});
 vm.runInContext(hashSrc+init,c2);assert.equal(c2.gen.prompt,'','pre-v2 auto preset cleared once');
 const saved2={prompt:en.example_canyon_prompt,v:2};
 const c3=vm.createContext({M,A:{store:{get:(key,d)=>key==='gen_form'?saved2:d,remove(){}}}});
 vm.runInContext(hashSrc+init,c3);assert.equal(c3.gen.prompt,en.example_canyon_prompt,'preset picked after v2 is kept');
}
console.log('Empty-start migration for auto-filled presets passed');
