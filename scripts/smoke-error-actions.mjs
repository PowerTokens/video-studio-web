// Real headless browser acceptance; all external requests are intercepted.
// Set PLAYWRIGHT_MODULE when playwright-core is not installed locally.
// Set CHROME_PATH to override the browser binary.
import {createServer} from 'node:http';
import {readFile,mkdir,access} from 'node:fs/promises';
import {constants as fsConstants} from 'node:fs';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

async function loadChromium() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    '/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.mjs',
    new URL('../node_modules/playwright-core/index.mjs', import.meta.url).href,
  ].filter(Boolean);
  let last;
  for (const c of candidates) {
    try {
      const href = c.startsWith('file:') || c.startsWith('http') ? c : pathToFileURL(c).href;
      const mod = await import(href);
      if (mod.chromium) return mod.chromium;
    } catch (err) { last = err; }
  }
  return null;
}

async function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) {
    try { await access(c, fsConstants.X_OK); return c; } catch {}
  }
  return undefined;
}

const chromium = await loadChromium();
if (!chromium) {
  console.log('smoke-error-actions: skipped (playwright-core not installed)');
  process.exit(0);
}
const out=process.env.ACCEPT_DIR || '/tmp/error-topup-accept';
await mkdir(out,{recursive:true});
const server=createServer(async(req,res)=>{try {const path=resolve('.','.'+new URL(req.url,'http://localhost').pathname.replace(/\/$/,'/index.html'));const body=await readFile(path);res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(path)]||'application/octet-stream');res.end(body);}catch{res.writeHead(404);res.end();}}).listen(0,'127.0.0.1');
await new Promise(r=>server.once('listening',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const launchOpts={headless:true,args:['--no-sandbox']};
const exe=await chromePath();
if (exe) launchOpts.executablePath=exe;
const browser=await chromium.launch(launchOpts);
const quotaEn='Credits are insufficient. Top up to continue.';
const authEn='Your sign-in has expired. Please sign in again.';
const forbidden=/could not connect just now|invalid api key|Account → Advanced|账号 → 高级|HTTP 401:|没连上/;
try {
const shots=[
  ['chat',402,`${out}/web-chat-402-topup.png`],
  ['aiplan',402,`${out}/web-aiplan-402-topup.png`],
  ['chat',401,`${out}/web-401-relogin.png`],
];
for (const [surface,status,shot] of shots) {
 const context=await browser.newContext({viewport:{width:1100,height:850}});
 await context.route('**/*',async route=>{if(route.request().url().startsWith(origin))return route.continue();return route.fulfill({status,contentType:'application/json',body:JSON.stringify({error:{message:status===401?'invalid api key':'quota exhausted'}})});});
 await context.addInitScript(()=>{localStorage.setItem('vsw.lang',JSON.stringify('en'));localStorage.setItem('vsw.key',JSON.stringify('fake-test-key'));localStorage.setItem('vsw.oauth_profile',JSON.stringify({}));localStorage.setItem('vsw.oauth_token',JSON.stringify({access_token:'fake-test-session'}));});
 const page=await context.newPage();await page.goto(origin+(surface==='chat'?'/#chat':'/'));
 await page.evaluate(()=>{window.__loginCalls=0;window.VSOauth.startLogin=()=>{window.__loginCalls++;return Promise.resolve({navigating:false});};});
 if(surface==='aiplan')await page.locator('#gen-ai-plan').click();
 await page.locator('#chat-input').fill('Make a short video of a cat in a garden');await page.locator('#chat-send').click();
 const action=page.locator(`#chat-plan-mount [data-i18n="${status===401?'relogin_btn':'topup_btn'}"]`).last();await action.waitFor({state:'visible'});
 const bodyText=await page.locator('body').innerText();
 if(status===402) assert.match(bodyText, new RegExp(quotaEn.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
 else assert.match(bodyText, new RegExp(authEn.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
 assert.doesNotMatch(bodyText, forbidden);
 await page.screenshot({path:shot,fullPage:true});
 await action.click();
 if(status===402) {await page.locator('dialog.payment-picker').waitFor({state:'visible'});assert.equal(new URL(page.url()).origin,origin);}
 else assert.equal(await page.evaluate(()=>window.__loginCalls),1);
 await context.close();
}
for (const status of [402,401]) {
 const context=await browser.newContext({viewport:{width:1100,height:850}});
 await context.route('**/*',r=>r.request().url().startsWith(origin)?r.continue():r.fulfill({status,contentType:'application/json',body:'{}'}));
 await context.addInitScript(status=>{localStorage.setItem('vsw.lang',JSON.stringify('en'));localStorage.setItem('vsw.tasks',JSON.stringify([{local_id:'fake-task',model:'wan2.6',state:'rejected',error:status===401?'AUTH':'QUOTA',http:status,created:Date.now()}]));},status);
 const page=await context.newPage();await page.goto(origin+'/#tasks');
 await page.evaluate(()=>{window.__loginCalls=0;window.VSOauth.startLogin=()=>{window.__loginCalls++;return Promise.resolve({navigating:false});};});
 const action=page.locator(status===402?'.task-credit-gate button':'.task button').filter({hasText:status===402?/Add credits|去充值/:/Re-login|重新登录/}).first();
 await action.waitFor({state:'visible'});
 const cardText=await page.locator('.task').first().innerText();
 if(status===402) assert.match(cardText, /Credits are insufficient\. Top up to continue\.|Insufficient credits/);
 else {
   assert.match(cardText, /Your sign-in has expired\. Please sign in again\./);
   assert.doesNotMatch(cardText, /Account → Advanced|invalid api key/);
 }
 await page.screenshot({path:`${out}/web-generate-${status}-recovery.png`,fullPage:true});await action.click();
 if(status===402)await page.locator('dialog.payment-picker').waitFor({state:'visible'});else assert.equal(await page.evaluate(()=>window.__loginCalls),1);
 await context.close();
}
for(const lang of ['zh','en','es','pt','ja','ko']){const text=await readFile(`js/lang/${lang}.js`,'utf8');assert.match(text,/relogin_btn:/);assert.match(text,/topup_btn:/);}
console.log('Headless recovery acceptance passed: chat, AI plan, generation tasks, six locales');
} finally {await browser.close();server.close();}
