// UTM and analytics smoke for new video models. All external requests are mocked or blocked.
import { createServer } from 'node:http';
import { readFile, access, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { resolve, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import assert from 'node:assert/strict';

let chromium;
for (const candidate of [
  process.env.PLAYWRIGHT_MODULE,
  'playwright',
  'playwright-core',
  '/usr/local/lib/pnpm/5/.pnpm/node_modules/playwright/index.mjs',
  '/usr/local/lib/pnpm/5/.pnpm/node_modules/playwright-core/index.mjs',
  resolve(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'),
  resolve(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/index.mjs'),
  new URL('../node_modules/playwright/index.mjs', import.meta.url).href,
  new URL('../node_modules/playwright-core/index.mjs', import.meta.url).href,
].filter(Boolean)) {
  try {
    const mod = candidate.startsWith('file:') || !candidate.includes('/') ? candidate : pathToFileURL(candidate).href;
    ({ chromium } = await import(mod));
    if (chromium) break;
  } catch {}
}
if (!chromium) {
  console.log('smoke-new-video-models-tracking: skipped (playwright not installed)');
  process.exit(0);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webmanifest': 'application/manifest+json',
};

const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname.replace(/\/$/, '/index.html');
    const file = resolve('.', '.' + pathname);
    res.setHeader('Content-Type', MIME[extname(file)] || 'application/octet-stream');
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}`;

let executablePath = process.env.CHROME_PATH;
if (!executablePath) {
  for (const candidate of [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]) {
    try { await access(candidate); executablePath = candidate; break; } catch {}
  }
}


const SD = 'dreamina-seedance-2-6-261215';
const FLASH = 'dreamina-seedance-2-6-flash-261215';
const KLING = 'kling-4.5-preview';
const MINI = 'dreamina-seedance-2-0-mini-260615';
const NEW = [SD, FLASH, KLING];
const PRIVATE = 'Private prompt person@example.test';
const docs = {
  [SD]: 'byteplus/dreamina-seedance-2-6-text-to-video',
  [FLASH]: 'byteplus/dreamina-seedance-2-6-flash-text-to-video',
  [KLING]: 'kling/kling-4.5-preview-text2video',
};

async function openApp(browser, { width = 1440, lang = 'zh', credits = 10000, form = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height: width > 1000 ? 1000 : 844 } });
  const events = [];
  const requests = [];
  const errors = [];
  const control = { mode: 'success', delayed: false };
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  };
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith(origin)) return route.continue();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.includes('posthog.com')) {
      try {
        const data = JSON.parse(req.postData() || '{}');
        events.push({ event: data.event, props: data.properties || {} });
      } catch (e) { errors.push('Invalid analytics payload: ' + e); }
      return route.fulfill({ status: 200, headers: cors, json: { status: 1 } });
    }
    if (url.startsWith('https://api.powertokens.ai/')) {
      const u = new URL(url);
      const known = ['/v1/videos', '/kling/text-to-video', '/kling/image-to-video', '/kling/tasks'];
      if (req.method() === 'POST' && known.includes(u.pathname)) {
        const payload = JSON.parse(req.postData() || '{}');
        const id = payload.model || payload.model_name;
        const taskId = 'task' + (requests.length + 1);
        requests.push({ method: 'POST', path: u.pathname, id, taskId, mode: control.mode });
        if (control.mode === 'reject') {
          return route.fulfill({ status: 400, headers: cors, json: { code: 400, message: 'invalid request parameters' } });
        }
        if (control.mode === 'quota') {
          return route.fulfill({ status: 402, headers: cors, json: { code: 402, message: 'insufficient credits' } });
        }
        return route.fulfill({ status: 200, headers: cors, json: u.pathname.startsWith('/kling/')
          ? { code: 0, data: { id: taskId, status: 'submitted' } }
          : { id: taskId, status: 'queued' } });
      }
      if (req.method() === 'GET' && (u.pathname === '/kling/tasks' || u.pathname.startsWith('/v1/videos/'))) {
        const kling = u.pathname === '/kling/tasks';
        const taskId = kling ? u.searchParams.get('task_ids') : u.pathname.split('/').pop();
        const submitted = requests.find((r) => r.method === 'POST' && r.taskId === taskId);
        requests.push({ method: 'GET', path: u.pathname, taskId });
        if (submitted && control.delayed) {
          return route.fulfill({ status: 200, headers: cors, json: kling
            ? { code: 0, data: [{ id: taskId, status: 'processing' }] }
            : { id: taskId, status: 'processing' } });
        }
        const fail = submitted && submitted.mode === 'fail';
        const response = kling
          ? { code: 0, data: [{ id: taskId, status: fail ? 'failed' : 'succeeded', message: fail ? 'mock failure' : '',
              outputs: fail ? [] : [{ type: 'video', id: 'v1', url: 'https://example.com/out.mp4' }] }] }
          : { id: taskId, status: fail ? 'failed' : 'succeeded', video_url: fail ? undefined : 'https://example.com/out.mp4' };
        return route.fulfill({ status: 200, headers: cors, json: response });
      }
    }
    if (url.includes('/oauth/userinfo')) {
      return route.fulfill({ headers: cors, json: { sub: 'smoke-user', name: 'Smoke User', credits } });
    }
    return route.abort('blockedbyclient');
  });
  await context.addInitScript(({ lang, credits, form }) => {
    window.VS_ANALYTICS_CONFIG = { posthogProjectKey: 'phc_smoketestkey', posthogHost: 'https://us.i.posthog.com' };
    window.VS_POLL_INTERVAL = 30;
    if (sessionStorage.getItem('smoke-seeded')) return;
    sessionStorage.setItem('smoke-seeded', '1');
    localStorage.setItem('vsw.lang', JSON.stringify(lang));
    localStorage.setItem('vsw.oauth_token', JSON.stringify({ access_token: 'smoke-token', expires_at: Date.now() + 3600000 }));
    localStorage.setItem('vsw.oauth_profile', JSON.stringify({ sub: 'smoke-user', name: 'Smoke User', credits }));
    localStorage.setItem('vsw.key', JSON.stringify('smoke-key'));
    if (form) localStorage.setItem('vsw.gen_form', JSON.stringify(form));
  }, { lang, credits, form });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(String(e)));
  const ready = async () => {
    await page.waitForFunction(() => window.VSApi && window.VSAnalytics && document.querySelector('#model-picker [data-model]'));
    await page.waitForTimeout(150);
  };
  await page.goto(origin + '/?utm_source=newsletter&utm_medium=email&utm_campaign=external#generate', { waitUntil: 'domcontentloaded' });
  await ready();
  const flush = async () => {
    await page.waitForTimeout(100);
    await page.evaluate(async () => {
      window.VSAnalytics.flush();
      for (let i = 0; i < 50 && window.VSAnalytics.pending().length; i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
    });
    return events;
  };
  return { context, page, events, requests, errors, control, flush, ready };
}

async function expand(page) {
  if (await page.locator('#more-models-toggle').getAttribute('aria-expanded') !== 'true') await page.click('#more-models-toggle');
}
async function choose(page, id, source) {
  await page.evaluate(() => { location.hash = '#generate'; });
  await page.locator('#more-models-toggle').waitFor({ state: 'visible' });
  const featured = source ? source === 'featured' : [MINI, 'wan3.0-video', 'happywan'].includes(id);
  if (!featured) await expand(page);
  await page.click((featured ? '.common-models' : '#more-models-panel') + ' [data-model="' + id + '"]');
  assert.equal(await page.locator('#gen-model').inputValue(), id);
}
function assertLink(href, id, kind, lang) {
  const u = new URL(href);
  const expected = kind === 'price'
    ? 'https://powertokens.ai/' + (lang === 'zh' ? 'zh-Hans/' : '') + 'models/' + id
    : 'https://docs.powertokens.ai/' + (lang === 'zh' ? 'zh-Hans/' : 'en/') + 'zmodelVideo/' + docs[id];
  assert.equal(u.origin + u.pathname, expected);
  const wanted = {
    utm_source: 'videostudio',
    utm_medium: 'web',
    utm_campaign: 'video-studio',
    utm_content: kind === 'price' ? 'web.model_price' : 'web.model_docs',
  };
  for (const [k, v] of Object.entries(wanted)) assert.deepEqual(u.searchParams.getAll(k), [v], id + ' ' + kind + ' ' + k);
}
async function links(page, id, lang) {
  if (!(await page.locator('#gen-model-full').isVisible())) await page.click('#gen-model-details');
  const hrefs = await page.locator('#gen-model-full a').evaluateAll((els) => els.map((a) => a.href));
  assert.equal(hrefs.length, 2);
  assertLink(hrefs[0], id, 'price', lang);
  assertLink(hrefs[1], id, 'docs', lang);
  const all = await page.evaluate((id) => {
    const m = window.VSModels.getModel(id);
    return ['zh', 'en'].flatMap((l) => [
      [l, 'price', window.VSModels.priceSource(m, l)],
      [l, 'docs', window.VSModels.docsUrl(m, l)],
    ]);
  }, id);
  for (const [l, kind, href] of all) assertLink(href, id, kind, l);
  // No other rendered link for this model may omit the product attribution.
  const related = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.href));
  for (const href of related) {
    const u = new URL(href);
    if (u.hostname === 'powertokens.ai' && u.pathname.replace(/^\/zh-Hans/, '') === '/models/' + id) assertLink(href, id, 'price', lang);
    if (u.hostname === 'docs.powertokens.ai' && u.pathname.endsWith('/zmodelVideo/' + docs[id])) assertLink(href, id, 'docs', lang);
  }
}
const selected = (s) => s.events.filter((e) => e.event === 'model_card_select').map((e) => [e.props.model, e.props.source, e.props.brand_group]);
function checkPrivacy(s) {
  const raw = JSON.stringify(s.events);
  for (const secret of [PRIVATE, 'person@example.test', 'smoke-token', 'smoke-key', 'Smoke User', 'smoke-user', 'mock failure']) {
    assert.equal(raw.includes(secret), false, 'Analytics leaked private data: ' + secret);
  }
  assert.deepEqual(s.errors, []);
}
async function closePayment(page) {
  if (await page.locator('dialog.payment-picker[open]').count()) {
    await page.locator('dialog.payment-picker[open] .payment-close').click();
    await page.locator('dialog.payment-picker[open]').waitFor({ state: 'detached' }).catch(() => {});
  }
}
async function generate(page) {
  await page.evaluate(() => { location.hash = '#generate'; });
  await page.locator('#gen-submit').waitFor({ state: 'visible' });
  await page.fill('#gen-prompt', PRIVATE);
  await page.waitForFunction(() => !document.getElementById('gen-submit').disabled);
  await page.click('#gen-submit');
}

let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });

  for (const width of [1440, 390]) {
    const s = await openApp(browser, { width });
    const { page, control, events } = s;
    await s.flush();
    assert.equal(await page.locator('#gen-model').inputValue(), MINI);
    assert.deepEqual(selected(s), []);

    await choose(page, MINI);
    await s.flush();
    assert.deepEqual(selected(s), [], 'reselecting default card');

    const expectedSelections = [];
    for (const [id, source, brand] of [
      ['wan3.0-video', 'featured', 'Wan / HappyWan'],
      ['happywan', 'featured', 'Wan / HappyWan'],
      [MINI, 'featured', 'Seedance'],
      [SD, 'more', 'Seedance'],
      [FLASH, 'more', 'Seedance'],
      [KLING, 'more', 'Kling'],
      ['kling-v3', 'more', 'Kling'],
      ['viduq4-preview', 'more', 'Vidu'],
      ['MiniMax-H3', 'more', 'MiniMax / Hailuo'],
    ]) {
      await choose(page, id, source);
      expectedSelections.push([id, source, brand]);
      await choose(page, id, source);
      if (source === 'more') await page.click('.selected-more-model [data-model="' + id + '"]');
      await s.flush();
      assert.deepEqual(selected(s), expectedSelections);
    }

    for (const id of NEW) {
      await choose(page, id);
      for (const lang of ['zh', 'en', 'es', 'pt', 'ja', 'ko']) {
        await page.selectOption('#lang-select', lang);
        const linkLang = lang === 'zh' ? 'zh' : 'en';
        await page.waitForFunction(({ id, linkLang }) => {
          const a = document.querySelector('#gen-model-full a');
          return a && a.href.includes('/' + id) && a.href.includes('/zh-Hans/models/') === (linkLang === 'zh');
        }, { id, linkLang });
        await links(page, id, linkLang);
      }
      await page.selectOption('#lang-select', 'zh');
      await page.waitForFunction(() => document.documentElement.lang.startsWith('zh'));
    }

    for (const id of [MINI, ...NEW]) {
      for (const mode of ['success', 'fail', 'reject', 'quota']) {
        await choose(page, id);
        await s.flush();
        const mark = events.length;
        control.mode = mode;
        control.delayed = true;
        const before = await page.evaluate(() => window.VSApi.loadTasks().map((t) => t.local_id));
        await generate(page);
        await page.waitForFunction((before) => {
          const t = window.VSApi.loadTasks().find((x) => !before.includes(x.local_id));
          return t && t.state !== 'submitting';
        }, before);
        const task = await page.evaluate((before) => window.VSApi.loadTasks().find((x) => !before.includes(x.local_id)), before);
        assert.equal(task.model, id);
        // Changing the picker while a task runs must not change the model recorded for that task.
        if (mode === 'success' || mode === 'fail') {
          const other = id === MINI ? SD : MINI;
          await choose(page, other);
        }
        control.delayed = false;
        const finalState = mode === 'success' ? 'done' : mode === 'fail' ? 'failed' : 'rejected';
        await page.waitForFunction(({ id, finalState }) => window.VSApi.getTask(id).state === finalState, { id: task.local_id, finalState });
        await s.flush();
        const genEvents = events.slice(mark).filter((e) => ['generation_start', 'generation_success', 'generation_failed'].includes(e.event));
        assert.deepEqual(genEvents.map((e) => [e.event, e.props.model, e.props.generation_id]), [
          ['generation_start', id, task.local_id],
          [mode === 'success' ? 'generation_success' : 'generation_failed', id, task.local_id],
        ], id + ' ' + mode);
        if (mode !== 'success') {
          assert.equal(genEvents[1].props.error_code, mode === 'fail' ? 'SERVER_FAILED' : mode === 'quota' ? 'QUOTA' : 'PARAM');
        }
        const post = s.requests.filter((r) => r.method === 'POST').at(-1);
        assert.equal(post.id, id);
        assert.equal(post.path, id === KLING ? '/kling/text-to-video' : '/v1/videos');

        if (mode === 'quota') {
          await choose(page, id === MINI ? SD : MINI);
          const taskTopup = page.locator('[data-local-id="' + task.local_id + '"] .task-credit-gate .topup:visible').first();
          await taskTopup.waitFor({ state: 'visible' });
          const topMark = events.length;
          await taskTopup.click();
          await s.flush();
          const bills = events.slice(topMark).filter((e) => e.event === 'billing_click');
          assert.deepEqual(bills.map((e) => [e.props.source, e.props.model]), [['quota', id], ['quota_tip', id]]);
          await closePayment(page);
        }
      }
    }
    checkPrivacy(s);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await s.ready();
    await s.flush();
    assert.deepEqual(selected(s).length > 0, true);
    checkPrivacy(s);
    await s.context.close();
  }

  {
    const s = await openApp(browser, { credits: 100 });
    const { page, events } = s;
    await s.flush();
    assert.equal(await page.locator('#gen-model').inputValue(), 'wan3.0-video');
    assert.deepEqual(selected(s), [], 'automatic low-balance default');
    for (const id of NEW) {
      await choose(page, 'wan3.0-video');
      await page.locator('#gen-duration').fill('2');
      await page.locator('#gen-duration').dispatchEvent('change');
      await page.evaluate(() => {
        const el = document.getElementById('gen-res');
        el.value = '480p';
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await s.flush();
      let mark = events.length;
      await choose(page, id);
      await s.flush();
      assert.deepEqual(events.slice(mark).filter((e) => e.event === 'credit_gate_shown').map((e) => e.props.model), [id]);

      mark = events.length;
      const posts = s.requests.filter((r) => r.method === 'POST').length;
      await generate(page);
      await page.locator('dialog.payment-picker[open]').waitFor({ state: 'visible' });
      await s.flush();
      assert.deepEqual(events.slice(mark).filter((e) => e.event === 'credit_gate_blocked').map((e) => e.props.model), [id]);
      assert.deepEqual(events.slice(mark).filter((e) => e.event === 'billing_click').map((e) => [e.props.source, e.props.model]), [['generate_tip', id]]);
      assert.equal(s.requests.filter((r) => r.method === 'POST').length, posts);
      await closePayment(page);

      mark = events.length;
      await page.click('#billing-chip');
      await s.flush();
      assert.deepEqual(events.slice(mark).filter((e) => e.event === 'billing_click').map((e) => [e.props.source, e.props.model]), [['credits_chip', id]]);
      await closePayment(page);
    }

    const mark = events.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await s.ready();
    await s.flush();
    assert.equal(events.slice(mark).filter((e) => e.event === 'model_card_select').length, 0, 'restored selection');

    await page.evaluate(() => {
      window.VSAnalytics.track('model_card_select', {
        model: 'kling-4.5-preview', source: 'person@example.test', brand_group: 'person@example.test',
        prompt: 'private', token: 'private', email: 'person@example.test',
      });
    });
    await s.flush();
    const bad = events.filter((e) => e.event === 'model_card_select').at(-1).props;
    for (const k of ['source', 'brand_group', 'prompt', 'token', 'email']) assert.equal(k in bad, false, k);
    checkPrivacy(s);
    await s.context.close();
  }
  console.log('smoke-new-video-models-tracking: PASS (UTM links, model selection, mocked generation, credits and top-up)');
} finally {
  if (browser) await browser.close();
  await new Promise((r) => server.close(r));
}
