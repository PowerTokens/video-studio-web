import vm from 'node:vm';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const diagnostics = [];
const context = vm.createContext({URL, console:{info:(tag, details)=>diagnostics.push({tag, details})}});
for (const file of ['payment-packages','payment']) vm.runInContext(fs.readFileSync(new URL('../js/'+file+'.js',import.meta.url),'utf8'),context);
const store = {};
Object.assign(context, {localStorage:{getItem:k=>store[k] || null,setItem:(k,v)=>{store[k]=v;},removeItem:k=>{delete store[k];}}});
vm.runInContext(fs.readFileSync(new URL('../js/analytics.js',import.meta.url),'utf8'),context);
const events = [];
context.VSAnalytics.boot({transport:item=>events.push(item),setTimeout:()=>0});
const P = context.VSPayment;
assert.equal(JSON.stringify(P.payload(22,1,'limeng')),JSON.stringify({amount:20,package_id:22,payment_channel:'limeng'}));
for (const [id, amount] of [[35,5],[22,20],[23,50]]) assert.equal(P.payload(id,1,'paypal').amount,amount);
assert.throws(()=>P.payload(24,200,'limeng'));
assert.equal(P.payload(33,5,'limeng').amount,5);
assert.equal(P.payload(33,2000,'paypal').amount,2000);
for (const amount of [4,2001,5.5,'bad']) assert.throws(()=>P.payload(33,amount,'paypal'));
assert.throws(()=>P.payload(40,20,'limeng'));
for (const url of ['http://powertokens.ai','https://powertokens.ai.evil.test','https://x@powertokens.ai','https://powertokens.ai:444']) assert.equal(P.validRedirect(url),false);
assert.equal(P.validRedirect('https://gateway.powerwinpay.com/payment/mock'),true);
console.log('Payment validation passed (no network).');
const nodes = [];
function element(tag) {
  const n = {tag, children:[], value:'', open:false, appendChild(c){this.children.push(c); if(tag==='select' && !this.value)this.value=c.value;}, setAttribute(k,v){this[k]=String(v);}, listeners:{}, addEventListener(k,f){this.listeners[k]=f;}, showModal(){this.open=true;}, close(){this.open=false; this.listeners.close?.();}, remove(){}};
  nodes.push(n); return n;
}
let orderCounter=0;
const requests=[]; let accessToken='mock-token'; let loggedIn=false, logged=0, profile={sub:'test',credits:100};
Object.assign(context, {
  VSPaymentCopy:{en:Array.from({length:23},(_,i)=>'copy'+i)},
  document:{createElement:element,createElementNS:(_ns,tag)=>element(tag),body:{appendChild(){}}},
  VSOauth:{isLoggedIn:()=>loggedIn,getAccessToken:()=> accessToken,getProfile:()=>profile,refreshProfile:async()=>{profile.credits=20100;return profile;}},
  window:{open:()=>({location:{replace(){}},close(){}})},
  AbortSignal:{timeout:()=>null},setTimeout:()=>1,clearTimeout(){},
  sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},
  fetch:async(url,opts)=>{requests.push({url,opts});return {ok:true,json:async()=>url.endsWith('/v1/payment/create')?{code:200,data:{orderNo:'ORDER_TEST_'+(++orderCounter),redirectUrl:'https://powertokens.ai/test'}}:{code:200,data:{status:1}}};}
});

const find = cls => nodes.filter(n=>n.className===cls).at(-1);
// Signed out: the sign-in notice is shown as soon as the modal opens; Buy is hidden.
loggedIn=false; profile=null;
P.show({lang:'en',login:()=>logged++,refresh(){}});
assert.equal(find('payment-auth-notice').hidden,false,'signed-out notice up front');
assert.equal(find('payment-buy').hidden,true);
assert.equal(find('payment-auth-notice').children[0].textContent,'copy19','first-time copy, not "confirm again"');
nodes.find(n=>n.tag==='dialog').close(); nodes.length=0;
// Returning (expired) visitor gets the reconfirm copy.
profile={sub:'test',credits:100};
P.show({lang:'en',login:()=>logged++,refresh(){}});
assert.equal(find('payment-auth-notice').children[0].textContent,'copy17');
nodes.find(n=>n.tag==='dialog').close(); nodes.length=0;

// Signed in: Buy → waiting state with a primary check, a cancel, and no duplicate Buy link.
loggedIn=true;
P.show({lang:'en',login(){},refresh(){}});
await find('payment-buy').onclick();
assert.deepEqual(JSON.parse(requests.at(-1).opts.body),{amount:5,package_id:35,payment_channel:'limeng'},'create body unchanged');
assert.deepEqual(Object.keys(requests.at(-1).opts.headers).sort(),['Authorization','Content-Type'],'no extra headers on payment');
assert.equal(find('payment-waiting').hidden,false,'waiting panel visible');
assert.equal(find('payment-buy').hidden,true,'Buy hidden while waiting');
assert.equal(nodes.filter(n=>n.tag==='a' && n.textContent==='copy5').length,0,'no duplicate Buy link');
assert.equal(find('payment-reopen').hidden,true,'checkout opened in a tab, so no reopen link');
assert.equal(find('payment-check').textContent,'copy7');
find('payment-cancel').onclick();
assert.equal(find('payment-waiting').hidden,true,'cancel resets the modal');
assert.equal(find('payment-buy').hidden,false);
assert.equal(find('payment-buy').disabled,false);
const before=requests.length;
await find('payment-buy').onclick();
assert.equal(requests.length,before+1,'a new checkout can start after cancel');
assert.deepEqual(JSON.parse(requests.at(-1).opts.body),{amount:5,package_id:35,payment_channel:'limeng'});
nodes.find(n=>n.tag==='dialog').close(); nodes.length=0;

// Popup blocked: offer an "open checkout page" link instead.
context.window.open=()=>null;
P.show({lang:'en',login(){},refresh(){}});
find('payment-cancel')?.onclick?.();
await new Promise(r=>setImmediate(r)); await new Promise(r=>setImmediate(r));
await find('payment-buy').onclick();
assert.equal(find('payment-reopen').hidden,false,'reopen link when the new tab was blocked');
console.log('smoke-topup-waiting: signed-out notice, waiting actions, cancel/choose again, popup-blocked link passed (mock network)');
