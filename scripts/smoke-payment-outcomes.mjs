// Offline lifecycle tests: no live requests or charges.
import vm from 'node:vm';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const source = name => fs.readFileSync(new URL('../js/'+name+'.js',import.meta.url),'utf8');
function app(saved = {}) {
  const nodes=[], timers=new Map(), handlers={}, events=[]; let id=0, now=1000, order=0;
  const storage={...saved};
  function el(tag) { const n={tag,children:[],listeners:{},appendChild(c){this.children.push(c);},setAttribute(){},addEventListener(k,f){this.listeners[k]=f;},showModal(){this.open=true;},close(){this.open=false;this.listeners.close();},remove(){}};nodes.push(n);return n; }
  const c=vm.createContext({URL, Date:class extends Date {static now(){return now;}}, AbortSignal:{timeout(){}},
    setTimeout:f=>{timers.set(++id,f);return id;},clearTimeout:i=>timers.delete(i),
    addEventListener:(k,f)=>handlers[k]=f,
    document:{hidden:false,addEventListener:(k,f)=>handlers[k]=f,createElement:el,createElementNS:(_,tag)=>el(tag),body:{appendChild(){}}},
    localStorage:new Proxy(storage,{get:(o,k)=>k==='getItem'?k=>o[k]||null:k==='setItem'?(k,v)=>o[k]=v:k==='removeItem'?k=>delete o[k]:o[k]}),
    sessionStorage:{removeItem(){}},
    window:{open:()=>({location:{replace(){}},close(){}})},
    VSOauth:{isLoggedIn:()=>true,getAccessToken:()=> 'synthetic-token',getProfile:()=>({sub:'synthetic-owner',credits:10}),refreshProfile:async()=>{throw Error('offline');}},
    VSPaymentCopy:{en:Array.from({length:17},(_,i)=>String(i))},
    VSAnalytics:Object.fromEntries(['success','cancelled','start','checkout_opened','dialog_closed','status_check'].map(e=>['notify_payment_'+e,p=>events.push({event:e,props:p})]))
  });
  let status=0;
  c.VSAnalytics.flush=()=>{assert.ok(Object.keys(storage).some(k=>k.startsWith('vs-payment.pending.')));events.push({event:'flush'});};
  c.fetch=async (url,options)=>{assert.ok(!Object.keys(options.headers).some(k=>k.toLowerCase()==='x-client')); const body=JSON.parse(options.body); if(url.endsWith('/create')) assert.deepEqual(Object.keys(body).sort(),['amount','package_id','payment_channel']); else assert.deepEqual(Object.keys(body),['order_no']); return({ok:true,status:200,json:async()=>url.endsWith('/create')?{code:200,data:{orderNo:'ORDER_TEST_'+(++order),redirectUrl:'https://powertokens.ai/test'}}:{code:200,data:{status}}});};
  for(const name of ['payment-packages','payment']) vm.runInContext(source(name),c);
  const settle=()=>new Promise(r=>setImmediate(r));
  return {c,events,storage,handlers,timers,nodes,settle,set status(v){status=v;},expire(ms=300001){now+=ms;},
    async start(){c.VSPayment.show({lang:'en',refresh(){},login(){}});await nodes.find(n=>n.className==='payment-buy').onclick();},
    async tick(){const entry=timers.entries().next().value;if(entry){timers.delete(entry[0]);await entry[1]();}await settle();}};
}
for(const status of [1,2,'1','2']) {
  const a=app();await a.start();assert.ok(a.events.some(e=>e.event==='checkout_opened'));
  a.nodes.find(n=>n.tag==='dialog').close();a.status=status;await a.tick();
  a.handlers.pageshow();a.handlers.visibilitychange();await a.settle();
  assert.equal(a.events.filter(e=>e.event===(Number(status)===1?'success':'cancelled')).length,1);
  assert.equal(a.storage['vs-payment'],undefined);
  for(const e of a.events.filter(e=>['success','cancelled'].includes(e.event))) assert.deepEqual(Object.keys(e.props).sort(),['channel','package_id']);
}
const a=app();await a.start();const b=app(a.storage);b.expire();b.status=1;b.handlers.pageshow();await b.settle();
assert.equal(b.events.filter(e=>e.event==='success').length,1);
const expired=app(a.storage);expired.expire(48*60*60*1000);expired.handlers.pageshow();await expired.settle();assert.equal(expired.events.length,0);assert.equal(expired.timers.size,0);
const pending=app();await pending.start();pending.c.VSOauth.refreshProfile=async()=>({credits:100});await pending.tick();assert.equal(pending.events.filter(e=>e.event==='success').length,1);
for(const status of [1,2]) {const x=app();await x.start();x.status=status;x.c.VSOauth.refreshProfile=async()=>({credits:100});await x.tick();assert.equal(x.events.filter(e=>e.event===(status===1?'success':'cancelled')).length,1);}
const relog=app();await relog.start();relog.c.VSOauth.isLoggedIn=()=>false;await relog.tick();assert.ok(Object.keys(relog.storage).some(k=>k.startsWith('vs-payment.pending.')));
relog.c.VSOauth.isLoggedIn=()=>true;relog.c.VSOauth.getAccessToken=()=> 'synthetic-replacement';relog.status=1;relog.c.VSPayment.resume();await relog.settle();assert.equal(relog.events.filter(e=>e.event==='success').length,1);
const multi=app();await multi.start();const first=Object.values(multi.storage).map(v=>JSON.parse(v)).find(v=>v.order);
const second={...first,order:'ORDER_TEST_2'};multi.storage['vs-payment.pending.ORDER_TEST_2']=JSON.stringify(second);
multi.c.fetch=async(_url,opts)=>({ok:true,status:200,json:async()=>({code:200,data:{status:JSON.parse(opts.body).order_no==='ORDER_TEST_1'?1:0}})});
await multi.tick();assert.equal(multi.events.filter(e=>e.event==='success').length,1);assert.ok(multi.storage['vs-payment.pending.ORDER_TEST_2']);
const replay=app({...multi.storage,'vs-payment.pending.ORDER_TEST_1':JSON.stringify(first)});replay.handlers.pageshow();await replay.settle();assert.equal(replay.events.filter(e=>e.event==='success'||e.event==='cancelled').length,0);
console.log('Payment recovery: terminal statuses, credit fallback, 48h TTL, reload, multiple orders, re-login, flush ordering and dedupe passed.');
for (const status of [1,2]) {
  const a=app(), delivered=[];
  vm.runInContext(source('analytics'),a.c);
  a.c.VSAnalytics.boot({transport:item=>delivered.push(item),setTimeout:()=>0});
  await a.start();a.nodes.find(n=>n.tag==='dialog').close();a.status=status;await a.tick();
  a.c.VSAnalytics.flush();
  const terminal=delivered.filter(e=>e.event===(status===1?'payment_success':'payment_cancelled'));
  assert.equal(terminal.length,1);
  for(const key of ['token','Authorization','order_no','orderNo','redirectUrl','amount','credits','balance','email']) assert.ok(!(key in terminal[0].properties));
}
console.log('Both terminal events passed analytics consent, sanitize, dedupe, queue and transport flush.');

// A paid order must refresh the balance and tell the app (header chip, credit gates).
{
  const x=app(), seen=[]; let calls=0, credits=10;
  x.c.CustomEvent=class{constructor(type){this.type=type;}};
  x.c.dispatchEvent=e=>seen.push(e.type);
  x.c.VSOauth.getProfile=()=>({sub:'synthetic-owner',credits});
  x.c.VSOauth.refreshProfile=async()=>{calls++;credits=5010;return true;};
  await x.start();x.status=1;await x.tick();
  assert.equal(calls,1,'status=1 refreshes the profile once');
  assert.deepEqual(seen,['vs:credits-changed']);
  assert.equal(x.events.filter(e=>e.event==='success').length,1);
  assert.equal(x.timers.size,0,'no follow-up refresh once credits went up');
  // credits not yet visible: refresh again shortly after
  const y=app(), seen2=[]; let calls2=0;
  y.c.CustomEvent=class{constructor(type){this.type=type;}};
  y.c.dispatchEvent=e=>seen2.push(e.type);
  y.c.VSOauth.getProfile=()=>({sub:'synthetic-owner',credits:10});
  y.c.VSOauth.refreshProfile=async()=>{calls2++;return true;};
  await y.start();y.status=1;await y.tick();
  assert.equal(calls2,1);assert.ok(y.timers.size>=1,'late credit: schedules re-checks');
  // inferred success (credits above baseline) refreshes once, not twice
  const z=app(); let calls3=0;
  z.c.CustomEvent=class{constructor(type){this.type=type;}};z.c.dispatchEvent=()=>{};
  await z.start();z.c.VSOauth.refreshProfile=async()=>{calls3++;return {credits:100};};await z.tick();
  assert.equal(calls3,1);
  // cancelled orders do not announce a balance change
  const w=app(), seen4=[];w.c.CustomEvent=class{constructor(type){this.type=type;}};w.c.dispatchEvent=e=>seen4.push(e.type);
  await w.start();w.status=2;await w.tick();assert.deepEqual(seen4,[]);
  console.log('Payment success refresh: profile refreshed, vs:credits-changed announced, late-credit re-checks, no event on cancel passed.');
}


// Success view: the balance line only shows the number once the refreshed profile is above the order baseline.
{
  const x=app(), listeners={}; let credits=10;
  x.c.CustomEvent=class{constructor(type){this.type=type;}}; x.c.dispatchEvent=()=>{};
  x.c.addEventListener=(k,f)=>{(listeners[k]=listeners[k]||[]).push(f);};
  x.c.removeEventListener=(k,f)=>{listeners[k]=(listeners[k]||[]).filter(g=>g!==f);};
  x.c.VSOauth.getProfile=()=>({sub:'synthetic-owner',credits});
  x.c.VSOauth.refreshProfile=async()=>true;
  await x.start(); x.status=1; await x.tick(); await x.settle();
  const bal=x.nodes.find(n=>n.className&&n.className.startsWith('payment-success-balance'));
  const succ=x.nodes.find(n=>n.className==='payment-success');
  assert.equal(succ.hidden,false,'success view shown');
  assert.equal(bal.textContent,'Credits are on the way — this will refresh automatically.','not above baseline yet: pending text');
  credits=5010;
  (listeners['vs:credits-changed']||[]).forEach(f=>f({type:'vs:credits-changed'}));
  assert.ok(bal.textContent.indexOf('Current credits:')===0 && bal.textContent.indexOf((5010).toLocaleString())>0,'after refresh: shows current balance');
  // "Top up again" returns to the package view
  x.nodes.find(n=>n.className==='payment-again').onclick();
  assert.equal(succ.hidden,true,'continue top-up returns to packages');
  console.log('Success view: pending text, balance after refresh, and continue-top-up return passed.');
}

// Diagnostics are bounded per order/page, including while credentials are unavailable.
{
  const x=app(); await x.start();
  x.c.VSOauth.isLoggedIn=()=>false; x.c.VSOauth.getAccessToken=()=>'';
  x.c.VSOauth.tokenState=()=> 'expired';
  for(let i=0;i<8;i++){x.c.VSPayment.resume();await x.settle();}
  const skipped=x.events.filter(e=>e.event==='status_check'&&e.props.result==='skipped');
  assert.equal(skipped.length,1);assert.equal(skipped[0].props.skip_reason,'token_expired');
  assert.ok(x.timers.size,'signed-out pending orders keep polling');
  await x.tick();
  assert.equal(x.events.filter(e=>e.event==='status_check'&&e.props.skip_reason==='token_expired').length,1);
  assert.equal(x.nodes.filter(n=>n.className==='payment-recovery').length,0);
  const before=x.nodes.length;
  await x.tick();assert.equal(x.nodes.length,before,'signed-out checks create no UI');
  // Fresh app instance models a normal OAuth return with the same owner and storage.
  const returned=app(x.storage);returned.status=1;returned.handlers.load();await returned.settle();
  for(let i=0;i<4;i++){returned.handlers.pageshow();returned.handlers.focus();await returned.settle();}
  assert.equal(returned.events.filter(e=>e.event==='success').length,1);
  assert.equal(returned.events.filter(e=>e.event==='status_check'&&e.props.result==='paid').length,1);
  assert.equal(returned.events.at(-3).props.result,'paid','final diagnostic immediately precedes success and flush');
  const reloaded=app(returned.storage);reloaded.status=1;reloaded.handlers.load();await reloaded.settle();
  assert.equal(reloaded.events.length,0,'completed order is not re-emitted on another reload');
  assert.equal(returned.nodes.length,0,'automatic recovery creates no elements');
  const y=app();await y.start();y.c.fetch=async()=>{throw Error('offline secret');};
  for(let i=0;i<8;i++){y.c.VSPayment.resume();await y.settle();}
  const errors=y.events.filter(e=>e.event==='status_check'&&e.props.result==='error');
  assert.equal(errors.length,1);assert.equal(errors[0].props.error_code,'NETWORK');
  for(const e of [...x.events,...returned.events,...y.events].filter(e=>e.event==='status_check')){
    assert.ok(Object.keys(e.props).every(k=>['package_id','channel','result','skip_reason','error_code','attempt_bucket','order_age_bucket'].includes(k)));
    assert.doesNotMatch(JSON.stringify(e.props),/ORDER_TEST|synthetic|offline secret|order_no|amount|credits|access_token|email/);
  }
  for(const [state,reason] of [['none','signed_out'],['valid','owner_mismatch']]){
    const z=app();await z.start();z.c.VSOauth.tokenState=()=>state;
    if(state==='none') {z.c.VSOauth.isLoggedIn=()=>false;z.c.VSOauth.getAccessToken=()=>'';}
    else z.c.VSOauth.getProfile=()=>({sub:'different-owner',credits:10});
    for(let i=0;i<4;i++){z.c.VSPayment.resume();await z.settle();}
    assert.equal(z.events.filter(e=>e.event==='status_check'&&e.props.skip_reason===reason).length,1);
  }
  console.log('Status diagnostics: expired/signed-out/mismatched owner, recovery final ordering, network errors, bounds and private-field exclusion passed.');
}
