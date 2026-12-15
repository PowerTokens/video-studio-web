// Real Chrome recovery acceptance. External APIs are mocked; no payments or analytics leave the browser.
import {createServer} from 'node:http';
import {readFile,mkdir,access} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {homedir} from 'node:os';
import assert from 'node:assert/strict';
let chromium;
for(const candidate of [process.env.PLAYWRIGHT_MODULE,resolve(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/index.mjs'),'/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.mjs',new URL('../node_modules/playwright-core/index.mjs',import.meta.url).href].filter(Boolean)){
  try { ({chromium}=await import(candidate.startsWith('file:')?candidate:pathToFileURL(candidate).href));break; } catch {}
}
assert.ok(chromium,'playwright-core is required for payment recovery browser acceptance');
const out=process.env.PAYMENT_STATUS_SHOTS || '/tmp/payment-status-shots';
await mkdir(out,{recursive:true});
const server=createServer(async(req,res)=>{
  try {const file=resolve('.','.'+new URL(req.url,'http://localhost').pathname.replace(/\/$/,'/index.html'));
    res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(file)]||'application/octet-stream');res.end(await readFile(file));
  }catch{res.writeHead(404);res.end();}
}).listen(0,'127.0.0.1');
await new Promise(r=>server.once('listening',r));
const origin=`http://127.0.0.1:${server.address().port}`;
let executablePath=process.env.CHROME_PATH;
if(!executablePath)for(const candidate of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium']){
  try{await access(candidate);executablePath=candidate;break;}catch{}
}
let browser;
try {
 browser=await chromium.launch({headless:true,executablePath,args:['--no-sandbox']});
 for(const lang of ['zh','en'])for(const width of [390,1440]){
  const context=await browser.newContext({viewport:{width,height:width===390?844:900}});
  let paid=false,networkFailure=false,credit=10;
  await context.route('**/*',async route=>{
   const url=route.request().url();
   if(url.startsWith(origin)) {
    if(new URL(url).pathname==='/js/analytics.js')return route.fulfill({contentType:'text/javascript',body:await readFile('js/analytics.js','utf8')+`
(function(){var boot=VSAnalytics.boot;VSAnalytics.boot=function(opts){return boot(Object.assign({},opts,{transport:function(){throw Error('hold test queue');},setTimeout:function(){return 0;}}));};})();`});
    return route.continue();
   }
   if(url.includes('/finance/get-order-info')){
    if(networkFailure)return route.abort('failed');
    return route.fulfill({json:{code:200,data:{status:paid?1:0}}});
   }
   if(url.includes('/oauth/userinfo'))return route.fulfill({json:{sub:'browser-owner',credits:credit}});
   return route.fulfill({status:200,contentType:'application/json',body:'{}'});
  });
  await context.addInitScript(lang=>{
   localStorage.setItem('vsw.lang',JSON.stringify(lang));
   localStorage.setItem('vsw.oauth_profile',JSON.stringify({sub:'browser-owner',credits:10}));
   localStorage.setItem('vsw.oauth_token',JSON.stringify({access_token:'synthetic-expired',expires_at:Date.now()-60000}));
   localStorage.setItem('vs-payment.pending.BROWSER_ORDER',JSON.stringify({order:'BROWSER_ORDER',owner:'browser-owner',created_at:Date.now()-600000,baseline:10,package_id:35,channel:'limeng'}));
   // Keep the real sanitized analytics queue available for assertions.
   window.VS_ANALYTICS_CONFIG={posthogProjectKey:'',environment:'test'};
  },lang);
  const page=await context.newPage();await page.goto(origin);
  const prompt=page.locator('.payment-recovery');await prompt.waitFor({state:'visible'});
  assert.equal(await prompt.locator('span').innerText(),lang==='zh'?'登录以确认你的付款':'Sign in to confirm your payment');
  const events=()=>page.evaluate(()=>VSAnalytics.pending().filter(e=>e.event.startsWith('payment_')));
  for(let i=0;i<5;i++) {await page.evaluate(()=>VSPayment.resume());await page.waitForTimeout(20);}
  let queue=await events();
  assert.equal(queue.filter(e=>e.event==='payment_status_check'&&e.properties.skip_reason==='token_expired').length,1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no horizontal overflow');
  await page.screenshot({path:`${out}/prompt-${lang}-${width}.png`,fullPage:false});
  await page.evaluate(()=>{
   window.__loginCalls=0;
   VSOauth.startLogin=async opts=>{window.__loginCalls++;window.__loginSource=opts.source;return {navigating:false};};
   // The final event calls flush: retain queue for assertions without changing track/sanitize.
   VSAnalytics.flush=()=>{};
  });
  await prompt.locator('button').click();
  assert.equal(await page.evaluate(()=>window.__loginCalls),1);
  assert.equal(await page.evaluate(()=>window.__loginSource),'billing');
  await page.evaluate(()=>localStorage.setItem('vsw.oauth_token',JSON.stringify({access_token:'synthetic-fresh',expires_at:Date.now()+1800000})));
  // Exercise the existing success dialog while returning from sign-in.
  await page.evaluate(lang=>VSPayment.show({lang,login(){},refresh(){}}),lang);
  networkFailure=true;
  for(let i=0;i<5;i++){await page.evaluate(()=>VSPayment.resume());await page.waitForTimeout(60);}
  queue=await events();
  assert.equal(queue.filter(e=>e.event==='payment_status_check'&&e.properties.result==='error'&&e.properties.error_code==='NETWORK').length,1);
  networkFailure=false;paid=true;credit=5010;
  await page.evaluate(()=>VSPayment.resume());
  await page.locator('.payment-success').waitFor({state:'visible'});
  await prompt.waitFor({state:'hidden'});
  for(let i=0;i<4;i++){await page.evaluate(()=>{VSPayment.resume();dispatchEvent(new Event('focus'));});await page.waitForTimeout(30);}
  queue=await events();
  assert.equal(queue.filter(e=>e.event==='payment_success').length,1);
  assert.equal(queue.filter(e=>e.event==='payment_status_check'&&e.properties.result==='paid').length,1);
  assert.equal(await page.evaluate(()=>VSOauth.getProfile().credits),5010);
  assert.match(await page.locator('.payment-success-balance').innerText(),/5[,.]?010/);
  for(const e of queue.filter(e=>e.event==='payment_status_check')){
   for(const key of ['order_no','orderNo','amount','credits','token','access_token','email'])assert.ok(!(key in e.properties));
   assert.doesNotMatch(JSON.stringify(e.properties),/BROWSER_ORDER|synthetic-|browser-owner/);
   const enums={result:['paid','pending','failed','other','error','skipped'],skip_reason:['signed_out','token_expired','owner_mismatch'],attempt_bucket:['1','2-5','6-20','21+'],order_age_bucket:['lt5m','5-30m','30m-2h','2-24h','24-48h']};
   for(const [key,values]of Object.entries(enums))if(key in e.properties)assert.ok(values.includes(e.properties[key]));
  }
  await page.evaluate(()=>{localStorage.removeItem('vsw.oauth_token');VSPayment.resume();});
  await prompt.waitFor({state:'hidden'});
  await context.close();
  console.log(`Payment recovery Chrome PASS: ${lang} ${width}px, expired prompt, billing login, bounded network error, success once, credits refreshed`);
 }
} finally {if(browser)await browser.close();await new Promise(r=>server.close(r));}
