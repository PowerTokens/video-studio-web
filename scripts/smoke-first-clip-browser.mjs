// Browser acceptance smoke for first-clip trial, sample-only presets, layout, and UTM links.
// External network requests are blocked; VSApi.submit and OAuth are stubbed. No real generation or payment.
import { createServer } from 'node:http';
import { readFile, access } from 'node:fs/promises';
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
  console.log('smoke-first-clip-browser: skipped (playwright not installed)');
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

let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });

  // 1. Balance matrix: 0, 99, 100, 154.99, 155, 1000
  for (const [credits, expectModel, expectDur, expectRes, expectInsufficient, expectBelow100] of [
    [0, 'dreamina-seedance-2-0-mini-260615', '5', '720p', true, true],
    [99, 'dreamina-seedance-2-0-mini-260615', '5', '720p', true, true],
    [100, 'wan3.0-video', '2', '480p', false, false],
    [154.99, 'wan3.0-video', '2', '480p', false, false],
    [155, 'dreamina-seedance-2-0-mini-260615', '5', '720p', false, false],
    [1000, 'dreamina-seedance-2-0-mini-260615', '5', '720p', false, false],
  ]) {
    const s = await openApp(browser, { credits, lang: 'zh' });
    const state = await s.page.evaluate(() => ({
      model: document.getElementById('gen-model').value,
      dur: document.getElementById('gen-duration').value,
      res: document.getElementById('gen-res').value,
      cost: document.getElementById('gen-cost').textContent.trim(),
      insuffHidden: document.getElementById('gen-insufficient').hidden,
      below100Hidden: document.getElementById('gen-budget-note').hidden,
      prompt: document.getElementById('gen-prompt').value,
    }));
    assert.equal(state.model, expectModel, `credits=${credits} model`);
    assert.equal(state.dur, expectDur, `credits=${credits} duration`);
    assert.equal(state.res, expectRes, `credits=${credits} resolution`);
    assert.equal(state.insuffHidden, !expectInsufficient, `credits=${credits} insufficient`);
    assert.equal(state.below100Hidden, !expectBelow100, `credits=${credits} below100`);
    assert.equal(state.prompt, '', `credits=${credits} empty prompt`);
    if (expectModel === 'wan3.0-video') assert.match(state.cost, /100/);
    if (expectInsufficient) {
      await s.page.click('#gen-submit');
      const modalOpen = await s.page.evaluate(() => !!document.querySelector('dialog.payment-picker[open]') && window.__submitCalls === 0);
      assert.equal(modalOpen, true, `credits=${credits} opens top-up without submitting`);
      const billingHref = await s.page.evaluate(() => document.querySelector('dialog.payment-picker .payment-links a')?.getAttribute('href') || '');
      assert.match(billingHref, /^https:\/\/powertokens\.ai\/zh-Hans\/billing\?.*utm_source=videostudio.*utm_content=web\.billing/);
    }
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  // 2. Dynamic balance transitions (100 -> 155 -> 120 -> null) & legacy gen_form
  {
    const s = await openApp(browser, {
      credits: 100,
      genForm: { model: 'dreamina-seedance-2-0-mini-260615', duration: 5, resolution: '720p', ratio: '16:9', prompt: '' },
    });
    assert.equal(await s.page.locator('#gen-model').inputValue(), 'wan3.0-video');
    for (const [nextCredits, expectedModel] of [[155, 'dreamina-seedance-2-0-mini-260615'], [120, 'wan3.0-video'], [null, 'wan3.0-video']]) {
      s.setCredits(nextCredits);
      await s.page.evaluate((c) => {
        localStorage.setItem('vsw.oauth_profile', JSON.stringify({ sub: 'smoke-user', name: 'Smoke User', credits: c }));
        window.dispatchEvent(new Event('vs:credits-changed'));
      }, nextCredits);
      assert.equal(await s.page.locator('#gen-model').inputValue(), expectedModel, `transition credits=${nextCredits}`);
    }
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  // 3. Completed trial retention after balance drops to 0 + empty prompt guard
  {
    const s = await openApp(browser, { credits: 100, lang: 'zh' });
    // Empty prompt must not submit
    await s.page.click('#gen-submit');
    assert.equal(await s.page.evaluate(() => window.__submitCalls), 0);
    assert.equal(await s.page.evaluate(() => document.getElementById('gen-error').hidden), false);

    // Fill prompt, submit stubbed trial clip, complete it, then drop balance to 0
    await s.page.fill('#gen-prompt', 'A calm ocean wave at sunrise');
    await s.page.click('#gen-submit');
    await s.page.waitForFunction(() => window.__submitCalls === 1);
    s.setCredits(0);
    await s.page.evaluate(() => {
      localStorage.setItem('vsw.oauth_profile', JSON.stringify({ sub: 'smoke-user', name: 'Smoke User', credits: 0 }));
      window.dispatchEvent(new Event('vs:credits-changed'));
    });
    const retained = await s.page.evaluate(() => ({
      model: document.getElementById('gen-model').value,
      dur: document.getElementById('gen-duration').value,
      res: document.getElementById('gen-res').value,
      saved: JSON.parse(localStorage.getItem('vsw.gen_form') || '{}'),
    }));
    assert.equal(retained.model, 'wan3.0-video');
    assert.equal(retained.dur, '2');
    assert.equal(retained.res, '480p');
    assert.equal(retained.saved.paramsSource, 'completed');
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  // 4. Signed-out state (zh + en) + model price/docs UTM links
  for (const [lang, expectedPending] of [['zh', '余额待确认'], ['en', 'Balance pending']]) {
    const s = await openApp(browser, { signedIn: false, lang });
    const cost = await s.page.locator('#gen-cost').textContent();
    assert.equal(cost.trim(), expectedPending, `signed out cost ${lang}`);
    await s.page.click('#gen-submit');
    assert.equal(await s.page.evaluate(() => document.getElementById('gen-signin-dialog').open), true);
    await s.page.evaluate(() => document.getElementById('gen-signin-dialog').close());
    await s.page.click('#gen-model-details');
    const hrefs = await s.page.evaluate(() => Array.from(document.querySelectorAll('#gen-model-full a')).map((a) => a.href));
    assert.equal(hrefs.length, 2);
    assert.match(hrefs[0], /utm_content=web\.model_price/);
    assert.match(hrefs[1], /utm_content=web\.model_docs/);
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  // 5. Preset click = sample only + no caption + Desktop & Phone layout
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const s = await openApp(browser, { width, height, credits: 100, lang: 'zh' });
    assert.equal((await s.page.locator('.examples-label').textContent()).trim(), '示例视频');
    assert.equal((await s.page.locator('[data-i18n="gen_desc"]').textContent()).trim(), '自己写描述，调整参数，生成带原生音效的视频。');

    const chip = s.page.locator('#gen-example-chips .example-chip').first();
    await chip.click();
    const afterClick = await s.page.evaluate(() => {
      const preview = document.getElementById('gen-preset-preview');
      const paramsCard = document.getElementById('gen-model').closest('section.card');
      const bar = document.getElementById('gen-sticky-bar');
      const barMain = document.querySelector('#panel-generate .gen-bar-main');
      return {
        prompt: document.getElementById('gen-prompt').value,
        model: document.getElementById('gen-model').value,
        dur: document.getElementById('gen-duration').value,
        res: document.getElementById('gen-res').value,
        previewHidden: preview.hidden,
        captionCount: preview.querySelectorAll('.preset-sample-label').length,
        paramsRect: paramsCard.getBoundingClientRect().toJSON(),
        barRect: bar.getBoundingClientRect().toJSON(),
        previewRect: preview.getBoundingClientRect().toJSON(),
        barMainPos: getComputedStyle(barMain).position,
      };
    });
    assert.equal(afterClick.prompt, '');
    assert.equal(afterClick.model, 'wan3.0-video');
    assert.equal(afterClick.dur, '2');
    assert.equal(afterClick.res, '480p');
    assert.equal(afterClick.previewHidden, false);
    assert.equal(afterClick.captionCount, 0, 'no caption above sample');
    assert.ok(afterClick.barRect.top >= afterClick.paramsRect.bottom - 2, `width=${width} Generate below parameters`);
    if (width >= 1000) {
      assert.ok(afterClick.previewRect.left >= afterClick.paramsRect.right - 2, 'desktop sample on right column');
      assert.ok(afterClick.barRect.right <= afterClick.previewRect.left + 2, 'desktop Generate not above/below sample');
    } else {
      assert.equal(afterClick.barMainPos, 'static', 'phone Generate not fixed');
    }
    // Second click hides preview
    await chip.click();
    assert.equal(await s.page.evaluate(() => document.getElementById('gen-preset-preview').hidden), true);
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  const formState = (page) => page.evaluate(() => ({
    model: document.getElementById('gen-model').value,
    dur: document.getElementById('gen-duration').value,
    res: document.getElementById('gen-res').value,
    ratio: document.getElementById('gen-ratio').value,
    saved: JSON.parse(localStorage.getItem('vsw.gen_form') || '{}'),
  }));
  const setBalance = async (s, c) => {
    s.setCredits(c);
    await s.page.evaluate((c) => {
      localStorage.setItem('vsw.oauth_profile', JSON.stringify({ sub: 'smoke-user', name: 'Smoke User', credits: c }));
      window.dispatchEvent(new Event('vs:credits-changed'));
    }, c);
  };
  const MINI = 'dreamina-seedance-2-0-mini-260615';

  // 6. User-chosen params survive balance changes
  {
    const s = await openApp(browser, { credits: 1000, lang: 'zh' });
    await s.page.click('#model-picker [data-model="happywan"]');
    let st = await formState(s.page);
    assert.equal(st.model, 'happywan');
    if (st.saved.paramsSource) assert.equal(st.saved.paramsSource, 'user');
    const chosen = { model: st.model, dur: st.dur, res: st.res, ratio: st.ratio };
    for (const c of [120, 40, 1000, 100]) {
      await setBalance(s, c);
      st = await formState(s.page);
      assert.deepEqual({ model: st.model, dur: st.dur, res: st.res, ratio: st.ratio }, chosen, `user params kept at ${c}`);
    }
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  // 7. Legacy Mini 5s 720p with only the ratio changed stays user (ratio not snapped by trial)
  for (const credits of [100, 120]) {
    const s = await openApp(browser, {
      credits,
      genForm: { model: MINI, duration: 5, resolution: '720p', ratio: '9:16', prompt: '' },
    });
    const st = await formState(s.page);
    assert.equal(st.model, MINI, `ratio-only legacy credits=${credits} model`);
    assert.equal(st.ratio, '9:16', `ratio-only legacy credits=${credits} ratio`);
    assert.equal(st.dur, '5');
    if (st.saved.paramsSource) assert.equal(st.saved.paramsSource, 'user');
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  // 8. Old last_single Wan 2s 480p history must not rewrite a default form at 1000 (or 120)
  for (const credits of [1000, 120]) {
    const s = await openApp(browser, { credits, lang: 'zh' });
    await s.page.evaluate(() => {
      localStorage.setItem('vsw.tasks', JSON.stringify([{ local_id: 'old-wan-history', task_id: 'old-remote', state: 'done', model: 'wan3.0-video', prompt: 'old clip', duration: 2, resolution: '480p', ratio: '9:16', created: Date.now() - 86400000, video_url: '' }]));
      localStorage.setItem('vsw.last_single', JSON.stringify('old-wan-history'));
      localStorage.removeItem('vsw.retained_trial');
    });
    await s.page.reload({ waitUntil: 'domcontentloaded' });
    await s.page.waitForFunction(() => window.VSApi && document.querySelectorAll('#gen-example-chips .example-chip').length > 0);
    await s.page.waitForTimeout(300);
    const st = await formState(s.page);
    assert.equal(st.model, credits >= 155 ? MINI : 'wan3.0-video', `old history credits=${credits} model`);
    if (credits >= 155) {
      assert.equal(st.dur, '5');
      assert.equal(st.res, '720p');
      assert.equal(st.ratio, '16:9', 'old history ratio not copied');
    }
    assert.notEqual(st.saved.paramsSource, 'completed', `old history credits=${credits} not retained`);
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  // 9. Balance drop below 100 after a trial submit keeps Wan 2s 480p and shows insufficient
  {
    const s = await openApp(browser, { credits: 100, lang: 'zh' });
    await s.page.fill('#gen-prompt', 'A calm ocean wave at sunrise');
    await s.page.click('#gen-submit');
    await s.page.waitForFunction(() => window.__submitCalls === 1);
    await setBalance(s, 40);
    const st = await formState(s.page);
    assert.equal(st.model, 'wan3.0-video', 'drop <100 keeps Wan');
    assert.equal(st.dur, '2');
    assert.equal(st.res, '480p');
    assert.equal(await s.page.evaluate(() => document.getElementById('gen-insufficient').hidden), false, 'insufficient shown');
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
    // Fresh default form below 100 still starts on Mini
    const f = await openApp(browser, { credits: 40, lang: 'zh' });
    const fs = await formState(f.page);
    assert.equal(fs.model, MINI);
    assert.equal(fs.dur, '5');
    await f.context.close();
  }

  // 10. Phone Generate stays visible while the prompt is focused (kbd-open)
  {
    const s = await openApp(browser, { width: 390, height: 844, credits: 100, lang: 'zh' });
    await s.page.click('#gen-prompt');
    await s.page.evaluate(() => document.body.classList.add('kbd-open'));
    await s.page.setViewportSize({ width: 390, height: 480 });
    const vis = await s.page.evaluate(() => {
      const btn = document.getElementById('gen-submit');
      const bar = document.querySelector('#panel-generate .gen-bar-main');
      const r = btn.getBoundingClientRect();
      return { display: getComputedStyle(bar).display, w: r.width, h: r.height, visible: !!(btn.offsetWidth || btn.offsetHeight || btn.getClientRects().length), focused: document.activeElement.id };
    });
    assert.equal(vis.focused, 'gen-prompt');
    assert.notEqual(vis.display, 'none', 'phone Generate bar not hidden with kbd-open');
    assert.equal(vis.visible, true, 'phone Generate visible');
    assert.ok(vis.w > 0 && vis.h > 0);
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  // 11. Clicking the already-selected model card does not mark params as user-chosen
  {
    const s = await openApp(browser, { credits: 100, lang: 'zh' });
    assert.equal(await s.page.locator('#gen-model').inputValue(), 'wan3.0-video');
    await s.page.click('#model-picker [data-model="wan3.0-video"]');
    let st = await formState(s.page);
    assert.notEqual(st.saved.paramsSource, 'user', 're-clicking selected model keeps default');
    await setBalance(s, 1000);
    st = await formState(s.page);
    assert.equal(st.model, MINI, 'trial still adapts to Mini at 1000');
    assert.equal(st.dur, '5');
    await s.page.click('#model-picker [data-model="' + MINI + '"]');
    await setBalance(s, 120);
    st = await formState(s.page);
    assert.equal(st.model, 'wan3.0-video', 're-clicking selected Mini keeps default');
    assert.deepEqual(s.pageErrors, []);
    await s.context.close();
  }

  // 12. Insufficient card suggestion text is readable in every theme
  {
    const lum = (c) => { const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    for (const ui of ['a', 'b', 'c', 'd', 'e', null]) {
      const s = await openApp(browser, { credits: 40, lang: 'zh' });
      const cols = await s.page.evaluate((ui) => {
        if (ui) document.documentElement.setAttribute('data-ui', ui); else document.documentElement.removeAttribute('data-ui');
        const el = document.getElementById('gen-insufficient-suggest');
        let bg = 'rgb(255, 255, 255)';
        for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) { bg = c; break; } }
        return { hidden: document.getElementById('gen-insufficient').hidden, fg: getComputedStyle(el).color, bg, text: el.textContent.length };
      }, ui);
      assert.equal(cols.hidden, false);
      assert.ok(cols.text > 0);
      const [l1, l2] = [lum(cols.fg), lum(cols.bg)].sort((x, y) => y - x);
      const ratio = (l1 + 0.05) / (l2 + 0.05);
      assert.ok(ratio >= 4.5, `theme=${ui} suggest contrast ${ratio.toFixed(2)}`);
      await s.context.close();
    }
  }

  console.log('smoke-first-clip-browser: PASS (balance matrix, transitions, completed retention, signed-out, sample-only presets, desktop/phone layout, UTM, user params, ratio-only legacy, old history, drop <100, kbd-open, re-click model, theme contrast)');
} finally {
  if (browser) await browser.close();
  await new Promise((r) => server.close(r));
}
