// Real headless browser acceptance; all external requests are intercepted.
// Set PLAYWRIGHT_MODULE when playwright-core is not installed locally.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || new URL('../node_modules/playwright-core/index.mjs', 'file://' + process.execPath).href);
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
const out=process.env.ACCEPT_DIR || '/tmp/error-topup-accept';
await mkdir(out,{recursive:true});
const server=createServer(async(req,res)=>{try {const path=resolve('.','.'+new URL(req.url,'http://localhost').pathname.replace(/\/$/,'/index.html'));const body=await readFile(path);res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(path)]||'application/octet-stream');res.end(body);}catch{res.writeHead(404);res.end();}}).listen(0,'127.0.0.1');
await new Promise(r=>server.once('listening',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--no-sandbox']});
try {
for(const [surface,status] of [['chat',402],['aiplan',402],['chat',401],['aiplan',401]]) {
 const context=await browser.newContext({viewport:{width:1100,height:850}});
 await context.route('**/*',async route=>{if(route.request().url().startsWith(origin))return route.continue();return route.fulfill({status,contentType:'application/json',body:JSON.stringify({error:{message:status===401?'invalid api key':'quota exhausted'}})});});
 await context.addInitScript(()=>{localStorage.setItem('vsw.lang',JSON.stringify('en'));localStorage.setItem('vsw.key',JSON.stringify('fake-test-key'));localStorage.setItem('vsw.oauth_profile',JSON.stringify({}));localStorage.setItem('vsw.oauth_token',JSON.stringify({access_token:'fake-test-session'}));});
 const page=await context.newPage();await page.goto(origin+(surface==='chat'?'/#chat':'/'));
 await page.evaluate(()=>{window.__loginCalls=0;window.VSOauth.startLogin=()=>{window.__loginCalls++;return Promise.resolve({navigating:false});};});
 if(surface==='aiplan')await page.locator('#gen-ai-plan').click();
 await page.locator('#chat-input').fill('Make a short video of a cat in a garden');await page.locator('#chat-send').click();
 const action=page.locator(`#chat-plan-mount [data-i18n="${status===401?'relogin_btn':'topup_btn'}"]`).last();await action.waitFor({state:'visible'});
 await page.screenshot({path:`${out}/${status===401?'web-401-relogin':`web-${surface}-402-topup`}.png`,fullPage:true});
 await action.click();
 if(status===402) {await page.locator('dialog.payment-picker').waitFor({state:'visible'});assert.equal(new URL(page.url()).origin,origin);}
 else assert.equal(await page.evaluate(()=>window.__loginCalls),1);
 await context.close();
}
for (const status of [402,401]) {
 const context=await browser.newContext({viewport:{width:1100,height:850}});
 await context.route('**/*',r=>r.request().url().startsWith(origin)?r.continue():r.fulfill({status,contentType:'application/json',body:'{}'}));
 await context.addInitScript(status=>{localStorage.setItem('vsw.tasks',JSON.stringify([{local_id:'fake-task',model:'wan2.6',state:'rejected',error:status===401?'AUTH':'QUOTA',http:status,created:Date.now()}]));},status);
 const page=await context.newPage();await page.goto(origin+'/#tasks');
 await page.evaluate(()=>{window.__loginCalls=0;window.VSOauth.startLogin=()=>{window.__loginCalls++;return Promise.resolve({navigating:false});};});
 const action=page.locator(status===402?'.task-credit-gate button':'.task button').filter({hasText:status===402?/Add credits|去充值/:/Re-login|重新登录/}).first();
 await action.waitFor({state:'visible'});await page.screenshot({path:`${out}/web-generate-${status}-recovery.png`,fullPage:true});await action.click();
 if(status===402)await page.locator('dialog.payment-picker').waitFor({state:'visible'});else assert.equal(await page.evaluate(()=>window.__loginCalls),1);
 await context.close();
}
for(const lang of ['zh','en','es','pt','ja','ko']){const text=await readFile(`js/lang/${lang}.js`,'utf8');assert.match(text,/relogin_btn:/);assert.match(text,/topup_btn:/);}
console.log('Headless recovery acceptance passed: chat, AI plan, generation tasks, six locales');
} finally {await browser.close();server.close();}
