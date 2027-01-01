// Browser and request smoke for Seedance 2.6, Seedance 2.6 Flash and Kling 4.5 Preview.
// External network requests are blocked; VSApi.submit and OAuth are stubbed. No real generation or payment.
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
  console.log('smoke-new-video-models: skipped (playwright not installed)');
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

async function openApp(browser, { width = 1440, height = 900, lang = 'zh', signedIn = true, credits = 100, genForm = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  let currentCredits = credits;
  const pageErrors = [];
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(origin)) return route.continue();
    if (url.includes('/oauth/userinfo')) {
      return route.fulfill({ json: { sub: 'smoke-user', name: 'Smoke User', credits: currentCredits } });
    }
    return route.abort('blockedbyclient');
  });
  await context.addInitScript(({ lang, signedIn, credits, genForm }) => {
    if (sessionStorage.getItem('smoke-seeded')) return;
    sessionStorage.setItem('smoke-seeded', '1');
    localStorage.setItem('vsw.lang', JSON.stringify(lang));
    if (genForm) localStorage.setItem('vsw.gen_form', JSON.stringify(genForm));
    if (signedIn) {
      localStorage.setItem('vsw.oauth_token', JSON.stringify({ access_token: 'smoke-token', expires_at: Date.now() + 3600_000 }));
      localStorage.setItem('vsw.oauth_profile', JSON.stringify({ sub: 'smoke-user', name: 'Smoke User', credits }));
      localStorage.setItem('vsw.key', JSON.stringify('smoke-key'));
    }
  }, { lang, signedIn, credits, genForm });

  const page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(`${origin}/#generate`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.VSApi && window.VSOauth && document.querySelectorAll('#gen-example-chips .example-chip').length > 0);
  await page.evaluate(() => {
    window.__submitCalls = 0;
    const origSubmit = window.VSApi.submit;
    window.VSApi.submit = function (plan) {
      window.__submitCalls++;
      const rec = {
        local_id: 'smoke-task-' + window.__submitCalls,
        task_id: 'smoke-remote-' + window.__submitCalls,
        state: 'done',
        model: plan.model,
        prompt: plan.prompt,
        duration: plan.duration,
        resolution: plan.resolution,
        ratio: plan.ratio,
        cost: plan.cost,
        created: Date.now(),
        video_url: '',
      };
      const tasks = window.VSApi.loadTasks();
      tasks.unshift(rec);
      window.VSApi.store.set('tasks', tasks);
      window.VSApi.store.set('last_single', rec.local_id);
      if (window.VSApi._onUpdate) window.VSApi._onUpdate(rec);
      return Promise.resolve(rec);
    };
    void origSubmit;
  });
  return {
    context,
    page,
    pageErrors,
    setCredits(next) { currentCredits = next; },
  };
}

const SD = 'dreamina-seedance-2-6-261215';
const FLASH = 'dreamina-seedance-2-6-flash-261215';
const KLING = 'kling-4.5-preview';
const MINI = 'dreamina-seedance-2-0-mini-260615';
const LANGS = ['zh', 'en', 'es', 'pt', 'ja', 'ko'];
const shots = process.env.NEW_MODELS_SHOTS || '';
if (shots) await mkdir(shots, { recursive: true });

const unit = vm.createContext({ URL });
vm.runInContext(readFileSync('js/models.js', 'utf8'), unit);
const M = unit.VSModels;
const plain = (x) => JSON.parse(JSON.stringify(x));
const packs = {};
for (const lang of LANGS) {
  vm.runInNewContext(readFileSync('js/lang/' + lang + '.js', 'utf8'), { VSI18n: { register: (l, meta, p) => { packs[l] = p || meta; } } });
}

const specs = {
  [SD]: { min: 4, max: 30, rates: { '720p': 253, '1080p': 623, '4k': 1011 }, key: 'model_desc_seedance_26', name: 'Seedance 2.6', brand: 'Seedance' },
  [FLASH]: { min: 4, max: 30, rates: { '480p': 51, '720p': 102, '1080p': 205 }, key: 'model_desc_seedance_26_flash', name: 'Seedance 2.6 Flash', brand: 'Seedance' },
  [KLING]: { min: 3, max: 45, rates: { '480p': 66, '1080p': 246 }, key: 'model_desc_kling_45_preview', name: 'Kling 4.5 Preview', brand: 'Kling' },
};
const ratios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'];
const first = { type: 'first_frame', url: 'https://example.com/first.png' };
const last = { type: 'last_frame', url: 'https://example.com/last.png' };

assert.equal(M.DEFAULT_MODEL_ID, MINI);
for (const [id, sp] of Object.entries(specs)) {
  const m = M.getModel(id);
  assert.equal(m.id, id);
  assert.equal(m.display_name, sp.name);
  assert.equal(m.display_name_zh, sp.name);
  assert.deepEqual(plain(m.durations), Array.from({ length: sp.max - sp.min + 1 }, (_, i) => sp.min + i));
  assert.deepEqual(plain(m.resolutions), Object.keys(sp.rates));
  assert.deepEqual(plain([...m.ratios].sort()), [...ratios].sort());
  for (const lang of LANGS) assert.ok(packs[lang][sp.key], lang + ' ' + sp.key);
  for (const [res, rate] of Object.entries(sp.rates)) {
    for (const d of m.durations) {
      assert.equal(M.estimateCreditsFromUsd(M.estimateCost(d, res, id).total), rate * d, id + ' ' + d + ' ' + res);
      const built = M.buildRequest(id, 'local test', d, res, '16:9', []);
      if (id === KLING) {
        assert.equal(built.submitPath, '/kling/text-to-video');
        assert.deepEqual(plain(built.body), { model_name: KLING, prompt: 'local test', settings: { duration: d, resolution: res, aspect_ratio: '16:9' } });
        assert.equal(M.pollPath('task1', built.pollKind), '/kling/tasks?task_ids=task1');
      } else {
        assert.equal(built.submitPath, '/v1/videos');
        assert.equal(built.body.model, id);
        assert.equal(built.body.seconds, String(d));
        assert.equal(built.body.size, res);
        assert.equal(built.body.ratio, '16:9');
        assert.equal(built.body.generate_audio, true);
        assert.equal(M.pollPath('task1', built.pollKind), '/v1/videos/task1');
      }
    }
    const img = M.buildRequest(id, 'local test', 5, res, '16:9', [first, last]);
    if (id === KLING) {
      assert.equal(img.submitPath, '/kling/image-to-video');
      assert.deepEqual(plain(img.body), {
        model_name: KLING,
        contents: [{ type: 'prompt', text: 'local test' }, first, last],
        settings: { duration: 5, resolution: res },
      });
    } else {
      assert.equal(img.body.ratio, 'adaptive', 'Seedance 2.6 frame input keeps first-frame ratio');
      assert.deepEqual(plain(img.body.media.slice(1)), [first, last]);
      const ref = M.buildRequest(id, 'local test', 5, res, '9:16', [{ type: 'reference_image', url: first.url }]);
      assert.equal(ref.body.ratio, '9:16');
    }
  }
}
assert.throws(() => M.buildRequest(KLING, 'x', 5, '720p', '16:9', []));
assert.throws(() => M.buildRequest(SD, 'x', 5, '480p', '16:9', []));
assert.throws(() => M.buildRequest(FLASH, 'x', 5, '5k', '16:9', []));
assert.throws(() => M.buildRequest(KLING, '', 5, '480p', '16:9', [first]));
assert.throws(() => M.buildRequest(KLING, 'x', 5, '480p', '16:9', [last]));
{
  const data = M.buildRequest(KLING, 'x', 5, '480p', '16:9', [{ type: 'first_frame', url: 'data:image/png;base64,AAAA' }]);
  assert.equal(data.body.contents[1].url, 'AAAA');
  const old = M.buildRequest('kling-v3', 'x', 5, '720p', '16:9', []);
  assert.equal(old.submitPath, '/kling/v1/videos/text2video');
  const k = M.getModel(KLING);
  assert.equal(M.snapParams(k, 5, '4k', '16:9').resolution, '1080p');
  assert.equal(M.formatAdjustNotice(k, M.snapParams(k, 5, '4k', '16:9').changes, 'zh'), 'Kling 4.5 Preview 最高 1080p，已自动调整');
  const sd = M.getModel(SD);
  assert.equal(M.formatAdjustNotice(sd, M.snapParams(sd, 5, '480p', '16:9').changes, 'zh'), 'Seedance 2.6 最低 720p，已自动调整');
}

// Exercise the real API client against an in-memory fetch; no network.
async function checkKlingApi(media, fail) {
  const calls = [];
  const data = new Map();
  const localStorage = {
    getItem: (k) => data.has(k) ? data.get(k) : null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
  const ctx = vm.createContext({
    setTimeout, clearTimeout, AbortController, URL, console, localStorage,
    crypto: globalThis.crypto, VS_POLL_INTERVAL: 10,
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
      let out;
      if (init.method === 'POST') out = { code: 0, message: '', data: { id: '893605946402811985', status: 'submitted' } };
      else out = { code: 0, message: '', data: [{
        id: '893605946402811985', status: fail ? 'failed' : 'succeeded', message: fail ? 'mock failure' : '',
        outputs: fail ? [] : [{ type: 'video', id: 'v1', url: 'https://example.com/out.mp4' }],
      }] };
      return { status: 200, ok: true, text: async () => JSON.stringify(out) };
    },
  });
  ctx.window = ctx;
  for (const f of ['js/models.js', 'js/api.js']) vm.runInContext(readFileSync(f, 'utf8'), ctx);
  const built = ctx.VSModels.buildRequest(KLING, 'local test', 5, '480p', '16:9', media);
  const rec = await ctx.VSApi.submit({ model: KLING, prompt: 'local test', duration: 5, resolution: '480p', ratio: '16:9', cost: 0.33 }, built, 'test-key');
  assert.equal(rec.task_id, '893605946402811985');
  let task;
  for (let i = 0; i < 100; i++) {
    task = ctx.VSApi.getTask(rec.local_id);
    if (task && ['done', 'failed'].includes(task.state)) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(calls[0].url, 'https://api.powertokens.ai' + (media.length ? '/kling/image-to-video' : '/kling/text-to-video'));
  assert.equal(calls[1].url, 'https://api.powertokens.ai/kling/tasks?task_ids=893605946402811985');
  assert.equal(calls[1].method, 'GET');
  assert.equal(task.state, fail ? 'failed' : 'done');
  if (!fail) assert.equal(task.video_url, 'https://example.com/out.mp4');
}

async function state(page) {
  return page.evaluate(() => ({
    model: document.getElementById('gen-model').value,
    duration: document.getElementById('gen-duration').value,
    res: document.getElementById('gen-res').value,
    ratio: document.getElementById('gen-ratio').value,
    cost: document.getElementById('gen-cost').textContent.trim(),
    notice: document.getElementById('gen-notice').hidden ? '' : document.getElementById('gen-notice').textContent.trim(),
    resolutions: [...document.querySelectorAll('#gen-res option')].map((o) => o.value),
  }));
}
async function expand(page) {
  if (await page.locator('#more-models-toggle').getAttribute('aria-expanded') !== 'true') await page.click('#more-models-toggle');
  assert.equal(await page.locator('#more-models-panel').isVisible(), true);
}
async function choose(page, id) {
  await expand(page);
  const common = [MINI, 'wan3.0-video', 'happywan'].includes(id);
  await page.click((common ? '.common-models' : '#more-models-panel') + ' [data-model="' + id + '"]');
  assert.equal(await page.locator('#gen-model').inputValue(), id);
}
async function setParams(page, res, duration = 5) {
  await page.locator('#gen-duration').fill(String(duration));
  await page.locator('#gen-duration').dispatchEvent('change');
  await page.evaluate((res) => {
    const el = document.getElementById('gen-res');
    el.value = res;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, res);
}
function creditNumber(text) {
  const match = text.replace(/[,，.\s\u00a0\u202f](?=\d{3}\b)/g, '').match(/\d+/);
  return match ? Number(match[0]) : null;
}
async function shot(page, selector, name, offset = 110) {
  if (!shots) return;
  await page.evaluate(({ selector, offset }) => {
    document.activeElement?.blur();
    const el = document.querySelector(selector);
    window.scrollTo(0, Math.max(0, window.scrollY + el.getBoundingClientRect().top - offset));
  }, { selector, offset });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(shots, name), animations: 'disabled' });
}
async function checkPicker(page) {
  const featured = ['dreamina-seedance-2-0-mini-260615', 'wan3.0-video', 'happywan'];
  assert.deepEqual(await page.locator('.common-models [data-model]').evaluateAll((els) => els.map((e) => e.dataset.model)), featured);
  await expand(page);
  for (const [id, sp] of Object.entries(specs)) {
    const card = page.locator('#more-models-panel [data-model="' + id + '"]');
    assert.equal(await card.count(), 1);
    assert.equal(await card.isVisible(), true);
    assert.equal((await card.locator('strong').textContent()).trim(), sp.name);
    assert.equal((await page.locator('#more-models-panel .model-brand').filter({ has: page.locator('[data-model="' + id + '"]') }).locator('h4').textContent()).trim(), sp.brand);
  }
}

let browser;
try {
  await checkKlingApi([], false);
  await checkKlingApi([first, last], false);
  await checkKlingApi([], true);

  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });

  for (const [width, height] of [[1440, 1000], [390, 844]]) {
    const s = await openApp(browser, { width, height, credits: 10000, lang: 'zh' });
    const { page } = s;
    let st = await state(page);
    assert.deepEqual([st.model, st.duration, st.res, st.ratio], [MINI, '5', '720p', '16:9']);
    await checkPicker(page);

    await shot(page, '#more-models-toggle', width > 1000 ? '01-desktop-more-models.png' : '04-phone-more-models.png', width > 1000 ? 70 : 72);
    if (width < 1000) await shot(page, '.model-brand:has([data-model="kling-4.5-preview"])', '05-phone-more-models-kling.png', 300);

    for (const [id, res, duration, credits] of [
      [SD, '720p', 5, 1265], [SD, '1080p', 5, 3115], [SD, '4k', 5, 5055],
      [FLASH, '720p', 5, 510], [FLASH, '480p', 5, 255], [FLASH, '480p', 4, 204],
      [KLING, '480p', 5, 330], [KLING, '480p', 3, 198], [KLING, '1080p', 5, 1230],
    ]) {
      await choose(page, id);
      await setParams(page, res, duration);
      st = await state(page);
      assert.deepEqual([st.model, st.res, st.duration], [id, res, String(duration)]);
      assert.deepEqual(st.resolutions, Object.keys(specs[id].rates));
      assert.equal(st.cost, '预计约 ' + new Intl.NumberFormat(await page.evaluate(() => document.documentElement.lang || 'zh-CN')).format(credits) + ' 积分', id + ' cost: ' + st.cost);
      if (width > 1000 && id === FLASH && res === '720p') {
        if (shots) {
          await page.click('#more-models-toggle');
          await shot(page, '.selected-more-model', '02-desktop-seedance-26-flash.png', 90);
          await page.click('#more-models-toggle');
        }
      }
    }

    await choose(page, MINI);
    await setParams(page, '720p', 5);
    await choose(page, KLING);
    st = await state(page);
    assert.equal(st.res, '480p');
    assert.equal(st.notice, 'Kling 4.5 Preview 不支持 720p，已改为 480p');
    assert.equal(creditNumber(st.cost), 330);
    if (width > 1000 && shots) {
      await page.click('#more-models-toggle');
      await shot(page, '.selected-more-model', '03-desktop-kling-720p-to-480p.png', 90);
      await page.click('#more-models-toggle');
    }

    for (const id of [SD, FLASH, KLING]) {
      await choose(page, id);
      assert.equal(await page.locator('#gen-model-desc').textContent(), await page.evaluate((text) => {
        const i = text.indexOf('。'); return i >= 0 ? text.slice(0, i) + '。' : text;
      }, packs.zh[specs[id].key]));
      if (!(await page.locator('#gen-model-full').isVisible())) await page.click('#gen-model-details');
      assert.equal(await page.locator('#gen-model-full p').textContent(), packs.zh[specs[id].key]);
      const hrefs = await page.locator('#gen-model-full a').evaluateAll((els) => els.map((a) => a.href));
      assert.equal(hrefs.length, 2);
      hrefs.forEach((href, i) => {
        const u = new URL(href);
        assert.equal(u.searchParams.get('utm_source'), 'videostudio');
        assert.equal(u.searchParams.get('utm_medium'), 'web');
        assert.equal(u.searchParams.get('utm_campaign'), 'video-studio');
        assert.equal(u.searchParams.get('utm_content'), i === 0 ? 'web.model_price' : 'web.model_docs');
        if (i === 0) assert.ok(u.pathname.endsWith('/models/' + id));
      });
      await page.click('#gen-model-details');

      await page.fill('#gen-prompt', 'A calm ocean wave at sunrise');
      await page.evaluate(() => {
        if (window.__captureSubmit) return;
        window.__captureSubmit = true;
        const stub = window.VSApi.submit;
        window.VSApi.submit = function (plan, built, key, onStatus) {
          window.__lastRequest = { plan, built };
          return stub.call(this, plan, built, key, onStatus);
        };
      });
      const before = await page.evaluate(() => window.__submitCalls);
      await page.click('#gen-submit');
      await page.waitForFunction((n) => window.__submitCalls === n + 1, before);
      const sent = await page.evaluate(() => window.__lastRequest);
      assert.equal(sent.plan.model, id);
      assert.equal(sent.built.body.model || sent.built.body.model_name, id);
      await page.waitForFunction(() => !document.getElementById('gen-submit').disabled);

      // Submitted requests may navigate to results; return to the generate view if needed.
      if (!(await page.locator('#more-models-toggle').isVisible())) {
        await page.evaluate(() => { location.hash = '#generate'; });
        await page.locator('#more-models-toggle').waitFor({ state: 'visible' });
      }
    }

    if (width < 1000) {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'phone has no horizontal overflow');
    }
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  for (const lang of LANGS) {
    const s = await openApp(browser, { lang, credits: 10000 });
    const { page } = s;
    await choose(page, KLING);
    assert.equal((await state(page)).notice, packs[lang].kling45_720_notice, lang + ' notice');
    if (lang !== 'en' && lang !== 'zh') assert.notEqual((await state(page)).notice, packs.en.kling45_720_notice);
    for (const id of [SD, FLASH, KLING]) {
      await choose(page, id);
      assert.equal(await page.locator('#gen-model-full p').textContent(), packs[lang][specs[id].key], lang + ' ' + id);
    }
    await choose(page, MINI);
    await setParams(page, '720p', 2);
    // Seedance minimum duration is 4; use Wan to set 2 seconds.
    await page.click('.common-models [data-model="wan3.0-video"]');
    await setParams(page, '720p', 2);
    await choose(page, KLING);
    const combined = await state(page);
    assert.equal(combined.duration, '3');
    assert.ok(combined.notice.startsWith(packs[lang].kling45_720_notice));
    assert.ok(combined.notice.includes(lang === 'zh' ? 'Kling 4.5 Preview 最短 3 秒，已自动调整' : 'Kling 4.5 Preview supports at least 3 s'), combined.notice);
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  {
    const s = await openApp(browser, { credits: 100, lang: 'zh' });
    const st = await state(s.page);
    assert.deepEqual([st.model, st.duration, st.res], ['wan3.0-video', '2', '480p']);
    assert.equal(creditNumber(st.cost), 100);
    await checkPicker(s.page);
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }
  {
    const s = await openApp(browser, { signedIn: false, lang: 'zh' });
    assert.equal((await state(s.page)).model, MINI);
    await checkPicker(s.page);
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }
  console.log('smoke-new-video-models: PASS (more models, defaults, six languages, costs, links, stubbed requests, Kling polling, snapping, first-clip trial)');
} finally {
  if (browser) await browser.close();
  await new Promise((r) => server.close(r));
}
