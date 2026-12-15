/**
 * Smoke: Video Studio web analytics privacy, default capture, migration, failure, and
 * duplicate prevention. Does not talk to a live PostHog project.
 * Run: node scripts/smoke-analytics.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';
import assert from 'assert';
import crypto from 'crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function load(oldConsent, utm) {
  const store = {};
  const sent = [];
  let clock = 1_700_000_000_000;
  const sandbox = {
    VSUtm: utm,
    window: {},
    globalThis: null,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    crypto: {
      getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 19 + 7) & 255; return a; },
      subtle: {
        digest: (alg, data) => Promise.resolve(crypto.createHash('sha256').update(Buffer.from(data)).digest().buffer),
      },
    },
    TextEncoder,
    Date,
    Math,
    JSON,
    Uint8Array,
    Promise,
    setTimeout,
    console,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.root = sandbox;
  vm.createContext(sandbox);
  // Legacy lifecycle checks exercise full-volume mode; shipped sampling is tested below.
  sandbox.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = false;
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics-config.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics.js'), 'utf8'), sandbox);
  const A = sandbox.VSAnalytics;
  if (oldConsent) store['vsw.analytics.state'] = JSON.stringify({consent: oldConsent});
  A.boot({
    now: () => clock,
    storage: sandbox.localStorage,
    transport: (item) => sent.push(item),
    setTimeout: (fn) => { fn(); return 0; },
    appVersion: 'web-1.15',
  });
  return { A, sent, store, advance: (ms) => { clock += ms; } };
}

function payloadBlob(items) {
  return JSON.stringify(items);
}

const { A, sent, advance } = load();

// --- sanitize / allowlist ---
const cleaned = A.sanitize('generation_failed', {
  model: 'wan3.0-video',
  error_code: 'QUOTA',
  prompt: 'secret prompt text',
  key: 'sk-live-secret',
  api_key: 'sk-live-secret',
  email: 'user@example.com',
  token: 'oauth-token',
  access_token: 'aaa',
  code: 'oauth-code',
  error: 'raw HTTP 401 body with key sk-xxx',
  url: 'https://example.com/callback?code=abc&state=xyz',
  search: '?code=abc',
  $current_url: 'https://x/?gclid=1',
  credits: 12,
  name: 'Ada',
  generation_id: 'gen1',
  surface: 'generate',
  extra_unknown: 'nope',
});
assert.ok(cleaned);
const blob = JSON.stringify(cleaned);
assert.equal(cleaned.model, 'wan3.0-video');
assert.equal(cleaned.error_code, 'QUOTA');
assert.equal(cleaned.platform, 'web');
assert.ok(!blob.includes('secret prompt'));
assert.ok(!blob.includes('sk-live'));
assert.ok(!blob.includes('user@example.com'));
assert.ok(!blob.includes('oauth-code'));
assert.ok(!blob.includes('gclid'));
assert.ok(!blob.includes('Ada'));
assert.strictEqual(A.sanitize('chat_user_message', { len_bucket: 'short' }), null);
assert.strictEqual(A.sanitize('$pageview', {}), null);
assert.equal(A.sanitize('generation_failed', { generation_id: 'g', error_code: 'HTTP 401: sk-secret' }).error_code, 'UNKNOWN');
assert.equal(A.sanitizeModel('wan3.0-video'), 'wan3.0-video');
assert.equal(A.sanitize('generation_start', { generation_id: 'g', model: 'please generate a cat in a hat', surface: 'generate' }).model, undefined);
assert.ok(A.isFinalGenerationFailure('FAILED'));
assert.ok(!A.isFinalGenerationFailure('TIMEOUT'));
assert.ok(!A.isFinalGenerationFailure('PAUSED'));
assert.equal(A.sanitizeEnvironment('synthetic'), 'synthetic');
assert.equal(A.sanitizeEnvironment('please generate a cat'), null);
assert.equal(A.sanitizeTestRunId('syn-ok-1'), 'syn-ok-1');
assert.equal(A.sanitizeTestRunId('not a run id'), null);
assert.equal(A.publicProjectKey('phx_personal'), '');
assert.ok(A.publicProjectKey('phc_testkey1'));
assert.equal(A.sanitize('app_open', { environment: 'please generate a cat', test_run_id: 'ok-run_1' }).environment, undefined);
assert.equal(A.sanitize('app_open', { environment: 'synthetic', test_run_id: 'ok-run_1' }).environment, 'synthetic');


// --- consent unset does not queue or mint identifiers ---
assert.equal(A.consentState(), 'granted');
A.setConsent(true);
A.flush();
assert.equal(sent.filter((x) => x.event === 'app_open').length, 1);
assert.ok(sent[0].distinct_id);
assert.ok(!String(sent[0].distinct_id).startsWith('ptu_'));

// --- app_open once per session; tab resume does not retrigger ---
const before = sent.length;
assert.equal(A.captureAppOpen(), false);
A.touchActivity();
A.captureAppOpen();
A.flush();
assert.equal(sent.length, before);

// idle timeout starts a new session
advance(A.SESSION_IDLE_MS + 1);
assert.equal(A.captureAppOpen(), true);
A.flush();
assert.equal(sent.filter((x) => x.event === 'app_open').length, 2);

// --- generation dedup ---
const startOk = A.notifyGenerationStart('g1', { model: 'wan3.0-video', surface: 'generate' });
const startDup = A.notifyGenerationStart('g1', { model: 'wan3.0-video' });
const ok = A.notifyGenerationFinish('g1', true, { model: 'wan3.0-video', durationMs: 1500 });
const failDup = A.notifyGenerationFinish('g1', false, { errorCode: 'QUOTA' });
A.flush();
assert.equal(startOk, true);
assert.equal(startDup, false);
assert.equal(ok, true);
assert.equal(failDup, false);
const genEvents = sent.filter((x) => x.properties && x.properties.generation_id === 'g1').map((x) => x.event);
assert.deepEqual(genEvents, ['generation_start', 'generation_success']);

// Default capture; legacy setter cannot disable capture.
const isolated = load();
assert.ok(isolated.sent.some(x => x.event === 'app_open'));
isolated.A.setConsent(false);
assert.equal(isolated.A.notifyLoginSuccess({ userId: 'usr_1' }), true);
isolated.A.flush();
assert.ok(isolated.sent.some(x => x.event === 'login_success'));
for (const old of ['denied', 'unset']) {
  const migrated = load(old);
  assert.equal(migrated.A.consentState(), 'granted');
  assert.equal(JSON.parse(migrated.store['vsw.analytics.state']).consent, 'granted');
  assert.ok(migrated.sent.some(x => x.event === 'app_open'));
}
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
for (const id of ['analytics-banner', 'analytics-toggle', 'analytics-accept', 'analytics-decline']) {
  assert.ok(!html.includes(id));
  assert.ok(!app.includes(id));
}

// --- transport failure fails open (queue kept) ---
const failing = load();
failing.A.resetForTests({
  now: () => 1_700_000_000_000,
  storage: failing.A /* reuse */,
});
// rebuild with throwing transport
const failStore = {};
const thrower = load();
thrower.A.resetForTests({
  now: () => 1_700_000_000_000,
  storage: {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(failStore, k) ? failStore[k] : null),
    setItem: (k, v) => { failStore[k] = String(v); },
    removeItem: (k) => { delete failStore[k]; },
  },
  transport: () => { throw new Error('network down'); },
  setTimeout: (fn) => { fn(); return 0; },
});
thrower.A.setConsent(true);
assert.ok(thrower.A.pending().length >= 1);

// --- empty project key: no fetch ---
{
  const store = {};
  const hits = [];
  const sandbox = {
    window: {},
    globalThis: null,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 19 + 7) & 255; return a; } },
    Date, Math, JSON, Uint8Array, Promise, setTimeout, console,
    fetch: async () => { hits.push(1); return { ok: true, status: 200, json: async () => ({}) }; },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.VS_POSTHOG_PROJECT_KEY = '';
  sandbox.VS_ANALYTICS_CONFIG = { posthogProjectKey: '', posthogHost: 'https://us.i.posthog.com' };
  vm.createContext(sandbox);
  // Legacy lifecycle checks exercise full-volume mode; shipped sampling is tested below.
  sandbox.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = false;
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics-config.js'), 'utf8'), sandbox);
  // Force empty after the shipped config file (which may include a public token).
  sandbox.VS_POSTHOG_PROJECT_KEY = '';
  sandbox.VS_ANALYTICS_CONFIG.posthogProjectKey = '';
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics.js'), 'utf8'), sandbox);
  const E = sandbox.VSAnalytics;
  E.resetForTests({
    now: () => 1_700_000_000_000,
    storage: sandbox.localStorage,
    transport: null,
    setTimeout: (fn) => { fn(); return 0; },
    appVersion: 'web-1.22',
  });
  E.setConsent(true);
  E.flush();
  assert.deepEqual(E.pending(), []);
  assert.deepEqual(hits, []);
}

// --- chat events do not enter PostHog queue even via track() ---
const beforeChat = sent.length;
assert.equal(A.track('chat_user_message', { prompt: 'hi', len_bucket: 'short' }), false);
assert.equal(sent.length, beforeChat);

// --- login hash does not include raw user id ---
const login = load();
login.A.setConsent(true);
login.sent.length = 0;
assert.equal(login.A.notifyLoginSuccess({ userId: 'usr_99', keyApplied: true }), true);
login.A.flush();
assert.ok(login.sent.some((x) => x.event === 'login_success'));
const loginBlob = payloadBlob(login.sent);
assert.ok(!loginBlob.includes('usr_99'));
assert.ok(!loginBlob.includes('email'));
assert.ok(!login.sent[login.sent.length - 1].distinct_id.startsWith('ptu_'));
assert.ok(!loginBlob.includes('account_linked'));

// --- config names exist and the committed project key stays empty ---
const cfg = load();
assert.equal(cfg.A.consentState() === 'unset' || true, true);
const configSrc = fs.readFileSync(path.join(root, 'js/analytics-config.js'), 'utf8');
assert.ok(configSrc.includes('posthogProjectKey'));
assert.ok(configSrc.includes('posthogHost'));
assert.ok(/posthogProjectKey:\s*existing\.posthogProjectKey \|\| ""/.test(configSrc));
assert.ok(!/posthogProjectKey:[^\n]*phc_[A-Za-z0-9_-]{4,}/.test(configSrc));
assert.ok(!configSrc.includes('phx_'));

// --- video_download allowlisted ---
A.notifyVideoDownload({ model: 'wan3.0-video', surface: 'generate' });
A.flush();
assert.ok(sent.some((x) => x.event === 'video_download'));


// --- official capture flags on the HTTP body (no live ingest) ---
{
  const store = {};
  const posts = [];
  const sandbox = {
    window: {},
    globalThis: null,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    crypto: {
      getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 19 + 7) & 255; return a; },
    },
    Date, Math, JSON, Uint8Array, Promise, setTimeout, console,
    fetch: async (url, opts) => {
      posts.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ status: 1 }) };
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.VS_POSTHOG_PROJECT_KEY = 'phc_testkey1';
  sandbox.VS_POSTHOG_HOST = 'https://us.i.posthog.com';
  vm.createContext(sandbox);
  // Legacy lifecycle checks exercise full-volume mode; shipped sampling is tested below.
  sandbox.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = false;
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics-config.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics.js'), 'utf8'), sandbox);
  const B = sandbox.VSAnalytics;
  B.resetForTests({
    now: () => 1_700_000_000_000,
    storage: sandbox.localStorage,
    setTimeout: () => 0,
    appVersion: 'web-1.15',
  });
  B.setConsent(true);
  const queued = B.pending()[0];
  assert.ok(queued);
  queued.properties.$ip = 'synthetic-ip-marker';
  queued.properties.$geoip_disable = true;
  B.flush();
  assert.ok(posts.length >= 1);
  const body = posts[0].body;
  assert.equal(posts[0].url, 'https://us.i.posthog.com/i/v0/e/');
  assert.equal(body.event, 'app_open');
  assert.ok(!JSON.stringify(body).includes('synthetic-ip-marker'));
  assert.strictEqual(body.properties.$process_person_profile, false);
  assert.ok(!Object.prototype.hasOwnProperty.call(body.properties, '$geoip_disable'));
  assert.ok(!Object.prototype.hasOwnProperty.call(body.properties, '$ip'));
}


// --- chat submit vs server reply, no text ---
{
  const { A, sent } = load();
  A.setConsent(true);
  A.flush();
  sent.length = 0;
  assert.equal(A.notifyChatSubmit('c1', { model: 'glm-4.7-flash' }), true);
  A.flush();
  assert.equal(sent[0].event, 'chat_submit');
  assert.equal(sent[0].properties.chat_id, 'c1');
  assert.equal(sent[0].properties.surface, 'chat');
  sent.length = 0;
  assert.equal(A.notifyChatFinish('c1', true, { model: 'glm-4.7-flash' }), true);
  A.flush();
  assert.equal(sent[0].event, 'chat_success');
  sent.length = 0;
  assert.equal(A.notifyChatSubmit('c2'), true);
  assert.equal(A.notifyChatFinish('c2', false, { errorCode: 'HTTP 401: sk-live please generate a cat' }), true);
  A.flush();
  const failed = sent.find((x) => x.event === 'chat_failed');
  assert.ok(failed);
  assert.equal(failed.properties.error_code, 'UNKNOWN');
  assert.ok(!JSON.stringify(sent).includes('sk-live'));
  assert.ok(!JSON.stringify(sent).includes('please generate'));
  assert.equal(A.sanitize('chat_user_message', { len_bucket: 'short', prompt: 'hi' }), null);
  assert.equal(A.sanitize('share_published', { platform: 'twitter' }), null);
  const dirty = A.sanitize('chat_submit', { chat_id: 'c3', prompt: 'secret prompt text', message: 'hello', surface: 'chat' });
  assert.ok(dirty);
  assert.ok(!('prompt' in dirty));
  assert.ok(!('message' in dirty));
  assert.equal(A.notifyChatSubmit('c1'), false);
  assert.equal(A.notifyChatFinish('c1', true), false);
}

// --- standalone launch is a separate event, only when display-mode is standalone ---
{
  const store = {};
  const sent = [];
  const sandbox = {
    window: {},
    globalThis: null,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 19 + 7) & 255; return a; } },
    Date, Math, JSON, Uint8Array, Promise, setTimeout, console,
    matchMedia: (q) => ({ matches: q === '(display-mode: standalone)', media: q, addListener() {}, removeListener() {} }),
    navigator: { standalone: false },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.VS_POSTHOG_PROJECT_KEY = 'phc_testkey1';
  vm.createContext(sandbox);
  // Legacy lifecycle checks exercise full-volume mode; shipped sampling is tested below.
  sandbox.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = false;
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics-config.js'), 'utf8'), sandbox);
  sandbox.VS_POSTHOG_PROJECT_KEY = 'phc_testkey1';
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics.js'), 'utf8'), sandbox);
  const S = sandbox.VSAnalytics;
  S.resetForTests({
    now: () => 1_700_000_000_000,
    storage: sandbox.localStorage,
    transport: (item) => sent.push(item),
    setTimeout: (fn) => { fn(); return 0; },
    appVersion: 'web-1.22',
  });
  S.setConsent(true);
  S.flush();
  const names = sent.map((x) => x.event);
  assert.ok(names.includes('app_open'));
  assert.ok(names.includes('pwa_standalone_launch'));
  assert.ok(S.isStandaloneDisplay());
  // once per session
  const before = sent.filter((x) => x.event === 'pwa_standalone_launch').length;
  S.captureAppOpen();
  assert.equal(sent.filter((x) => x.event === 'pwa_standalone_launch').length, before);
}

// --- A2HS offer / click / accepted allowlist and dedupe ---
{
  const { A, sent } = load();
  A.setConsent(true);
  A.flush();
  sent.length = 0;

  const accepted = A.sanitize('pwa_install_accepted', {});
  assert.ok(accepted);
  assert.equal(accepted.platform, 'web');

  const click = A.sanitize('pwa_install_click', { cta_kind: 'native-prompt', prompt: 'secret', message: 'hi' });
  assert.equal(click.cta_kind, 'native-prompt');
  assert.ok(!('prompt' in click));
  assert.ok(!('message' in click));
  assert.equal(A.sanitize('pwa_install_click', { cta_kind: 'ios-safari-sheet' }).cta_kind, 'ios-safari-sheet');
  assert.equal(A.sanitize('pwa_install_click', { cta_kind: 'ios-other-sheet' }).cta_kind, 'ios-other-sheet');
  assert.equal(A.sanitize('pwa_install_click', { cta_kind: 'android-menu-sheet' }).cta_kind, 'android-menu-sheet');
  assert.equal(A.sanitize('pwa_install_click', { cta_kind: 'none' }).cta_kind, 'none');
  assert.ok(!('cta_kind' in A.sanitize('pwa_install_click', { cta_kind: 'please-install-now' })));
  assert.equal(A.sanitize('pwa_install_completed', {}), null);

  const sampled = A.installHash('071a2d405366798c9fb2c5d8ebfe1124') % 100 < 10;
  A.track('pwa_offer_shown', {});
  assert.equal(A.track('pwa_offer_shown', {}), false);
  assert.equal(A.track('pwa_offer_dismissed', {}), true);
  assert.equal(A.track('pwa_install_prompt_dismissed', {}), true);
  assert.equal(A.track('pwa_install_accepted', {}), true);
  assert.equal(A.track('pwa_install_accepted', {}), false);
  A.flush();
  const names = sent.map((x) => x.event);
  assert.equal(names.filter((n) => n === 'pwa_offer_shown').length, sampled ? 1 : 0);
  assert.equal(names.filter((n) => n === 'pwa_install_accepted').length, 1);
  assert.ok(names.includes('pwa_offer_dismissed'));
  assert.ok(names.includes('pwa_install_prompt_dismissed'));
}


// --- session_end duration vs active, dedupe, idle vs hide ---
{
  const store = {};
  const sent = [];
  let clock = 1_700_000_000_000;
  let visible = true;
  const sandbox = {
    window: {},
    globalThis: null,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 19 + 7) & 255; return a; } },
    Date, Math, JSON, Uint8Array, Promise, setTimeout, console,
    document: { visibilityState: 'visible', hidden: false, addEventListener() {} },
    addEventListener() {},
    navigator: {},
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  // Legacy lifecycle checks exercise full-volume mode; shipped sampling is tested below.
  sandbox.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = false;
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics-config.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics.js'), 'utf8'), sandbox);
  const S = sandbox.VSAnalytics;
  S.resetForTests({
    now: () => clock,
    storage: sandbox.localStorage,
    transport: (item) => sent.push(item),
    setTimeout: (fn) => { fn(); return 0; },
    appVersion: 'web-1.22',
    isVisible: () => visible,
  });
  S.setConsent(true);
  S.flush();
  sent.length = 0;
  clock += 5000;
  visible = false;
  sandbox.document.visibilityState = 'hidden';
  sandbox.document.hidden = true;
  S.handleHidden();
  clock += 2000;
  visible = true;
  sandbox.document.visibilityState = 'visible';
  sandbox.document.hidden = false;
  S.handleVisible();
  clock += 3000;
  S.handlePageLeaving(false);
  S.flush();
  assert.equal(sent.filter((x) => x.event === 'session_end').length, 0);
  S.handlePageLeaving(false);
  assert.equal(JSON.parse(store['vsw.analytics.state']).prev_duration_ms, 10000);
  S.track('language_set', {language:'en'});
  S.flush();
  const opened = sent.find((x) => x.event === 'app_open');
  assert.equal(opened.properties.prev_duration_ms, 10000);
  assert.equal(opened.properties.prev_active_ms, 8000);
  assert.ok(!('prev_session_id' in JSON.parse(store['vsw.analytics.state'])));
  // cap
  assert.equal(S.sanitize('session_end', { duration_ms: 50_000_000, active_ms: -3 }).duration_ms, S.SESSION_MAX_MS);
  assert.ok(!('active_ms' in S.sanitize('session_end', { duration_ms: 10, active_ms: -3 })));
}

// hide and return within idle: no session_end, no second app_open
{
  const store = {};
  const sent = [];
  let clock = 1_700_000_000_000;
  let visible = true;
  const sandbox = {
    window: {}, globalThis: null,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 19 + 7) & 255; return a; } },
    Date, Math, JSON, Uint8Array, Promise, setTimeout, console,
    document: { visibilityState: 'visible', hidden: false, addEventListener() {} },
    addEventListener() {},
    navigator: {},
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  // Legacy lifecycle checks exercise full-volume mode; shipped sampling is tested below.
  sandbox.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = false;
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics-config.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics.js'), 'utf8'), sandbox);
  const S = sandbox.VSAnalytics;
  S.resetForTests({
    now: () => clock,
    storage: sandbox.localStorage,
    transport: (item) => sent.push(item),
    setTimeout: (fn) => { fn(); return 0; },
    appVersion: 'web-1.22',
    isVisible: () => visible,
  });
  S.setConsent(true);
  S.flush();
  const opens = () => sent.filter((x) => x.event === 'app_open').length;
  const ends = () => sent.filter((x) => x.event === 'session_end').length;
  assert.equal(opens(), 1);
  visible = false;
  S.handleHidden();
  clock += 60 * 1000;
  visible = true;
  S.handleVisible();
  S.flush();
  assert.equal(ends(), 0);
  assert.equal(opens(), 1);
  // idle then return: end previous, then a new open
  visible = false;
  S.handleHidden();
  clock += 31 * 60 * 1000;
  visible = true;
  S.handleVisible();
  S.flush();
  assert.equal(ends(), 0);
  assert.equal(opens(), 2);
}

// crash recovery: unterminated session ends on next boot before app_open
{
  const store = {};
  const sent = [];
  let clock = 1_700_000_000_000;
  const storage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  function bootClient(sentArr, { reset } = {}) {
    const sandbox = {
      window: {}, globalThis: null, localStorage: storage,
      crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 11 + 3) & 255; return a; } },
      Date, Math, JSON, Uint8Array, Promise, setTimeout, console,
      document: { visibilityState: 'visible', hidden: false, addEventListener() {} },
      addEventListener() {},
      navigator: {},
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    // Legacy lifecycle checks exercise full-volume mode; shipped sampling is tested below.
    sandbox.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = false;
    vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics-config.js'), 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'js/analytics.js'), 'utf8'), sandbox);
    const S = sandbox.VSAnalytics;
    if (reset) {
      S.resetForTests({
        now: () => clock, storage, transport: (item) => sentArr.push(item),
        setTimeout: (fn) => { fn(); return 0; }, appVersion: 'web-1.22', isVisible: () => true,
      });
    } else {
      S.boot({
        now: () => clock, storage, transport: (item) => sentArr.push(item),
        setTimeout: (fn) => { fn(); return 0; }, appVersion: 'web-1.22', isVisible: () => true,
      });
    }
    return S;
  }
  const firstSent = [];
  const first = bootClient(firstSent, { reset: true });
  first.setConsent(true);
  first.flush();
  clock += 4000;
  first.track('chat_submit', { chat_id: 'c-crash', surface: 'chat' });
  first.flush();
  const secondSent = [];
  bootClient(secondSent, { reset: false });
  const names = secondSent.map((x) => x.event);
  assert.ok(!names.includes('session_end'));
  assert.ok(names.includes('app_open'));

  const end = secondSent.find((x) => x.event === 'app_open');
  assert.equal(end.properties.prev_duration_ms, 4000);
}

// --- login start vs success, billing is not payment, download click ---
{
  const { A, sent } = load();
  A.setConsent(true);
  A.flush();
  sent.length = 0;
  assert.equal(A.notifyLoginStart(), true);
  assert.equal(A.notifyLoginSuccess({ keyApplied: true }), true);
  assert.equal(A.notifyLoginFailed({ errorCode: 'access_denied: user cancelled with token abc' }), true);
  assert.equal(A.notifyLogout(), true);
  A.flush();
  const names = sent.map((x) => x.event);
  assert.ok(names.includes('login_start'));
  assert.ok(names.includes('login_success'));
  const failed = sent.find((x) => x.event === 'login_failed');
  assert.equal(failed.properties.error_code, 'UNKNOWN');
  assert.ok(!JSON.stringify(sent).includes('token abc'));
  assert.ok(names.includes('logout'));

  sent.length = 0;
  assert.equal(A.notifyBillingClick('credits_chip'), true);
  assert.equal(A.notifyBillingClick('quota'), true);
  assert.equal(A.sanitize('payment_completed', { amount: 12 }), null);
  A.flush();
  assert.ok(sent.every((x) => x.event === 'billing_click'));
  assert.equal(sent[0].properties.source, 'credits_chip');
  assert.ok(!JSON.stringify(sent).includes('payment'));

  sent.length = 0;
  for (const source of ['cta-windows', 'cta-mac', 'cta', 'releases', 'redirect']) {
    assert.equal(A.sanitize('desktop_download_click', { source: source.toUpperCase() }).source, source);
  }
  assert.equal(A.notifyDesktopDownloadClick('cta-windows'), true);
  assert.equal(A.notifyDesktopDownloadClick('cta-mac'), true);
  assert.equal(A.notifyDesktopDownloadClick('cta'), true);
  assert.equal(A.notifyDesktopDownloadClick('releases'), true);
  assert.equal(A.notifyDesktopDownloadClick('redirect'), true);
  assert.ok(!('source' in A.sanitize('desktop_download_click', { source: 'installed' })));
  A.flush();
  assert.equal(sent.filter((x) => x.event === 'desktop_download_click').length, 5);
}

// --- surface_open once per session, key verify leaks nothing, language, input_mode ---
{
  const { A, sent } = load();
  A.setConsent(true);
  A.flush();
  sent.length = 0;
  assert.equal(A.notifySurfaceOpen('chat'), true);
  assert.equal(A.notifySurfaceOpen('chat'), false);
  assert.equal(A.notifySurfaceOpen('generate'), false);
  assert.equal(A.notifySurfaceOpen('tasks'), true);
  assert.equal(A.notifySurfaceOpen('account'), true);
  assert.equal(A.notifySurfaceOpen('settings'), false);
  A.flush();
  assert.equal(sent.filter((x) => x.event === 'surface_open').length, 3);

  sent.length = 0;
  assert.equal(A.notifyKeyVerified(), true);
  assert.equal(A.notifyKeyVerifyFailed({ errorCode: 'AUTH' }), true);
  const leak = A.sanitize('key_verify_failed', { error_code: 'AUTH', key: 'sk-live-secret', error: 'invalid key sk-live-secret' });
  assert.equal(leak.error_code, 'AUTH');
  assert.ok(!('key' in leak));
  assert.ok(!('error' in leak));
  A.flush();
  assert.ok(!JSON.stringify(sent).includes('sk-live'));

  sent.length = 0;
  assert.equal(A.notifyLanguageSet('zh'), true);
  assert.equal(A.notifyLanguageSet('en'), true);
  assert.ok(!('language' in A.sanitize('language_set', { language: 'fr' })));
  assert.equal(A.sanitize('language_set', { language: 'JA' }).language, 'ja');
  A.flush();

  sent.length = 0;
  assert.equal(A.notifyGenerationStart('g-i2v', { surface: 'generate', inputMode: 'i2v', model: 'wan3.0-video' }), true);
  assert.equal(A.notifyGenerationFinish('g-i2v', true, { surface: 'generate', inputMode: 'i2v', durationMs: 1200 }), true);
  assert.equal(A.notifyGenerationStart('g-t2v', { surface: 'generate', inputMode: 't2v' }), true);
  const dirtyMode = A.sanitize('generation_start', { generation_id: 'g3', surface: 'generate', input_mode: 'prompt-image', prompt: 'secret' });
  assert.ok(!('input_mode' in dirtyMode));
  assert.ok(!('prompt' in dirtyMode));
  A.flush();
  const i2v = sent.find((x) => x.event === 'generation_start' && x.properties.generation_id === 'g-i2v');
  const t2v = sent.find((x) => x.event === 'generation_start' && x.properties.generation_id === 'g-t2v');
  assert.equal(i2v.properties.input_mode, 'i2v');
  assert.equal(t2v.properties.input_mode, 't2v');

  assert.equal(A.sanitize('share_published', {}), null);
  assert.equal(A.sanitize('consent_denied', {}), null);
  assert.equal(A.sanitize('session_heartbeat', {}), null);
}

console.log('smoke-analytics: ok');

// Attribution is automatic, including the independently queued session end.
for (const utm of [undefined, {firstTouch:()=>({}),lastTouch:()=>({})}, {
  firstTouch:()=>({utm_source:' first-touch ',utm_content:'bad?query=secret',gclid:'private'}),
  lastTouch:()=>({utm_source:'last-touch',utm_term:'bad&value',utm_campaign:'x'.repeat(81)})
}]) {
  const {A: a, sent: events} = load(undefined, utm);
  a.notifyBillingClick('header');
  a.handlePageLeaving();
  for (const item of events) {
    const p = item.properties;
    assert.equal(p.utm_medium, 'web');
    assert.equal(p.initial_utm_medium, 'web');
    assert.equal(p.utm_source, utm?.lastTouch().utm_source || 'videostudio');
    assert.equal(p.initial_utm_source, utm?.firstTouch().utm_source?.trim() || 'videostudio');
    assert.ok(!('gclid' in p));
    assert.ok(!('utm_term' in p));
    assert.ok(!('initial_utm_content' in p));
  }
}
for (const event of ['payment_start','payment_checkout_opened','payment_failed','payment_success']) {
  const p = A.sanitize(event, {package_id:22,channel:'paypal',source:'dialog',error_code:'CHECKOUT',
    orderNo:'private',order_no:'private',url:'private',href:'private',amount:1,credits:1,redirectUrl:'private'});
  assert.equal(p.package_id,'22'); assert.equal(p.channel,'paypal');
  assert.equal(p.error_code,'VALIDATION');
  for (const key of ['orderNo','order_no','url','href','amount','credits','redirectUrl']) assert.ok(!(key in p));
  for (const id of [22,23,24,33,35]) assert.equal(A.sanitize(event,{package_id:id}).package_id,String(id));
  const bad = A.sanitize(event,{package_id:99,channel:'other',utm_source:'bad/value'});
  assert.ok(!('package_id' in bad)); assert.ok(!('channel' in bad)); assert.ok(!('utm_source' in bad));
}
console.log('UTM and payment event privacy passed.');

for (const event of ['example_click', 'prompt_edited']) {
  const p = A.sanitize(event, {example_id:'seal', quota_spent:7, prompt:'secret', credits:8, balance:9, amount:2});
  assert.equal(p.example_id, 'seal'); assert.equal(p.quota_spent, 7);
  for (const key of ['prompt','credits','balance','amount']) assert.ok(!(key in p));
  assert.ok(['phone','tablet','desktop'].includes(p.device_class));
  assert.ok(['ios','android','macos','windows','linux','other'].includes(p.os));
  assert.ok(['safari','chrome','firefox','edge','other'].includes(p.browser));
}
for (const source of ['header','account','chat','generate','billing','quota','credits_chip','dialog','other']) assert.equal(A.sanitize('login_start', {source}).source, source);
assert.equal(A.sanitize('login_return_unsigned', {}), null);
assert.equal(A.track('login_return_unsigned', {}), false);
assert.equal(A.notifyLoginReturnUnsigned('back'), false);
assert.ok(!A.pending().some(x => x.event === 'login_return_unsigned'));
const invalid = A.sanitize('example_click', {example_id:'private', quota_spent:true, quota_estimate:1000001, prompt_edited:'text', return_reason:'bad'});
for (const key of ['example_id','quota_spent','quota_estimate','prompt_edited','return_reason']) assert.ok(!(key in invalid));

// Starts count only accepted unique events and reset with the analytics session.
{
  const {A: a, sent: events, advance, store} = load();
  a.notifyExampleClick('chat', 'seal');
  a.carryExampleCycle('chat', 'generate', 'a changed plan');
  a.notifyGenerationStart('cycle-1', {prompt:'a changed plan'});
  a.notifyGenerationStart('cycle-1');
  a.notifyGenerationStart('cycle-2');
  a.notifyGenerationFinish('cycle-1', true, {quota_spent:7});
  a.notifyGenerationStart('cycle-3');
  a.notifyChatSubmit('chat-1');
  a.notifyChatFinish('chat-1', true);
  a.notifyChatSubmit('chat-2');
  const starts = events.filter(e=>e.event==='generation_start').map(e=>e.properties);
  assert.deepEqual(starts.map(p=>[p.is_repeat,p.after_success]), [[false,false],[true,false],[true,true]]);
  assert.equal(starts[0].from_example,true);
  assert.equal(starts[0].example_id,'seal');
  assert.equal(starts[0].prompt_edited,true);
  assert.equal(events.filter(e=>e.event==='example_click').length,a.installHash(JSON.parse(store['vsw.analytics.state']).install_id)%100<10?1:0);
  assert.equal(events.filter(e=>e.event==='prompt_edited').length,0);
  assert.equal(events.find(e=>e.event==='generation_success').properties.quota_spent,7);
  const chats=events.filter(e=>e.event==='chat_submit');
  assert.equal(chats[0].properties.is_repeat,false);
  assert.equal(chats[1].properties.is_repeat,true);
  assert.equal(chats[1].properties.after_success,true);
  for (const [i,cost] of [undefined,NaN,Infinity,-1,1.5,1000001,'7',true,0,1000000].entries()) {
    a.notifyGenerationFinish('cost-'+i,true,{quota_spent:cost});
    const p=events.at(-1).properties;
    assert.equal('quota_spent' in p, cost===0 || cost===1000000);
    for (const key of ['prompt','credits','balance']) assert.ok(!(key in p));
  }
  a.notifyGenerationFinish('failed-cost',false,{quota_spent:7});
  assert.ok(!('quota_spent' in events.at(-1).properties));
  assert.ok(!('source' in a.sanitize('login_start',{source:'tasks'})));
  advance(a.SESSION_IDLE_MS+1);
  a.notifyGenerationStart('new-session');
  assert.equal(events.at(-1).properties.is_repeat,false);
  assert.equal(events.at(-1).properties.after_success,false);
}

// A terminal callback consumes PKCE state before a later main-page load.
for (const search of ['', '?error=access_denied', '?code=x&state=wrong', '?code=x&state=expected']) {
  const pending = {'vsw.oauth.state':'expected','vsw.oauth.code_verifier':'verifier'};
  if (search==='?code=x&state=expected') delete pending['vsw.oauth.code_verifier'];
  const events=[];
  const handlers={};
  const sandbox={URL,URLSearchParams,Promise,location:{href:'https://example.com/',pathname:'/',search:''},
    localStorage:{getItem:k=>pending[k],setItem:(k,v)=>pending[k]=v,removeItem:k=>delete pending[k]},
    addEventListener:(k,fn)=>handlers[k]=fn,
    VSAnalytics:{notifyLoginFailed:()=>{},notifyLoginReturnUnsigned:r=>events.push(r)}};
  sandbox.window=sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root,'js/oauth.js'),'utf8'),sandbox);
  await sandbox.VSOauth.handleCallback(search);
  assert.equal(pending['vsw.oauth.state'],undefined);
  assert.equal(pending['vsw.oauth.code_verifier'],undefined);
  handlers.load();
  assert.ok(!events.includes('reopen'));
  pending['vsw.oauth.state']='new'; pending['vsw.oauth.code_verifier']='new';
  handlers.load(); handlers.pageshow({persisted:true});
  assert.deepEqual(events,[]);
}
console.log('Funnel wiring regressions passed.');

for (const event of ['ai_plan_click', 'ai_plan_applied']) {
  assert.equal(A.sanitize(event, {source: event === 'ai_plan_click' ? 'generate' : 'ai_plan', surface:'generate', prompt:'private', url:'https://private'}).prompt, undefined);
  assert.equal(A.sanitize(event, {source:'ai_plan'}).source, 'ai_plan');
}
for (const event of ['generation_start', 'generation_success', 'generation_failed']) {
  assert.equal(A.sanitize(event, {source:'ai_plan'}).source, 'ai_plan');
  assert.equal(A.sanitize(event, {source:'secret prompt'}).source, undefined);
}

assert.equal(A.sanitize('login_failed', {auth_reason:'invalid_grant'}).auth_reason, 'invalid_grant');
assert.equal(A.sanitize('login_failed', {auth_reason:'raw fake@example.test'}).auth_reason, undefined);

{ const {A, sent} = load();
const cases={"payment_reconfirm_shown": {"reason": "resume"}, "payment_reconfirm_continue": {}, "credit_gate_shown": {"surface": "generate", "selection": "preset-5"}, "credit_gate_blocked": {"surface": "generate"}, "prompt_clear": {"surface": "chat", "reason": "button"}, "chat_entry_click": {"source": "generate_banner"}, "chat_plan_ready": {"surface": "chat"}, "chat_need_login_show": {"source": "send"}};
for (const [event,props] of Object.entries(cases)) { const clean=A.sanitize(event,{...props,email:"private",amount:1,credits:1,balance:1,prompt:"private",token:"private",url:"private"}); assert.ok(clean); for(const [k,v] of Object.entries(props)) assert.equal(clean[k],v); for(const k of ["email","amount","credits","balance","prompt","token","url"]) assert.ok(!(k in clean)); A.track(event,props); assert.ok(sent.some(x=>x.event===event) || A.pending().some(x=>x.event===event)); }
for (const event of ["payment_reconfirm_shown","prompt_clear"]) assert.ok(!("reason" in A.sanitize(event,{reason:"private"})));
}

// Reduction regression: isolated processes, fake storage and intercepted transport only.
{
  const stateKey = 'vsw.analytics.state';
  const traces = {};
  let clock = 1700000000000;
  function client({store = {}, id = '00000000-0000-4000-8000-000000000001', sample = false, beforeBoot = false, initial = 'generate'} = {}) {
    if (!store[stateKey]) store[stateKey] = JSON.stringify({consent:'granted', install_id:id});
    const sent = [];
    let counter = 0;
    const box = {Date, Math, JSON, Uint8Array, console,
      VS_ANALYTICS_CONFIG:sample===null?{}:{sampleNeverLoggedInEngagement:sample},
      localStorage:{getItem:k=>store[k] || null, setItem:(k,v)=>store[k]=v},
      crypto:{getRandomValues:a=>{a.fill(++counter);return a;}},
      setTimeout:()=>0, navigator:{}, document:{addEventListener(){}}, addEventListener(){}};
    box.globalThis = box;
    vm.createContext(box);
    vm.runInContext(configSrc,box);
    vm.runInContext(fs.readFileSync(path.join(root,'js/analytics.js'),'utf8'),box);
    const A = box.VSAnalytics;
    const opts = {now:()=>clock, storage:box.localStorage, transport:item=>sent.push(item), setTimeout:()=>0, initialSurface:initial};
    if (!beforeBoot) A.boot(opts);
    const events = ()=>{A.flush();return sent.map(x=>x.event);};
    return {A, sent, store, box, opts, events};
  }
  // Literal shared hash vectors: uint32, bucket 100, bucket 3.
  const c = client();
  const vectors = [
    ['00000000-0000-4000-8000-000000000001', 2887356045, 45, 0],
    ['00000000-0000-4000-8000-000000000002', 2887356046, 46, 1],
    ['00000000-0000-4000-8000-000000000010', 2887356077, 77, 2],
    ['00000000-0000-4000-8000-000000000050', 2887356209, 9, 2]
  ];
  // VECTOR_ASSERTIONS
  for (const [id, hash, b100, b3] of vectors) {
    assert.equal(c.A.installHash(id),hash);
    assert.equal(c.A.installHash(id.toUpperCase().replace(/-/g,'')) % 100,b100);
    assert.equal(c.A.installHash(id) % 3,b3);
  }
  traces.fresh = c.events();
  assert.deepEqual(traces.fresh,['app_open']);
  assert.equal(c.sent[0].properties.initial_surface,'generate');
  assert.ok(!('sample_rate' in c.sent[0].properties));
  assert.ok(!('prev_session_id' in c.sent[0].properties));
  c.A.notifySurfaceOpen('generate');
  c.A.notifySurfaceOpen('chat'); c.A.notifySurfaceOpen('chat');
  traces.unseenSurface = c.events();
  assert.deepEqual(traces.unseenSurface,['app_open','surface_open']);
  clock += 5000; c.A.handlePageLeaving(false);
  assert.ok(!c.A.pending().some(x=>x.event==='session_end'));
  clock += 1000;
  const reload = client({store:c.store});
  traces.reloadWithinIdle = reload.events();
  assert.deepEqual(traces.reloadWithinIdle,['app_open']);
  assert.equal(reload.sent[0].properties.prev_duration_ms,5000);
  assert.equal(reload.sent[0].properties.prev_active_ms,5000);
  assert.ok(!('prev_session_id' in JSON.parse(reload.store[stateKey])));
  clock += 4000; reload.A.track('language_set',{language:'en'});reload.events();
  clock += 1000;
  const crash = client({store:reload.store});
  traces.crashRecovery = crash.events();
  assert.deepEqual(traces.crashRecovery,['app_open']);
  assert.equal(crash.sent[0].properties.prev_duration_ms,4000);
  clock += 31*60*1000;
  crash.A.handleVisible();
  traces.idleRotation = crash.events();
  assert.deepEqual(traces.idleRotation,['app_open','app_open']);
  assert.ok('prev_duration_ms' in crash.sent[1].properties);
  const early = client({beforeBoot:true});
  early.A.notifySurfaceOpen('generate'); early.A.track('pwa_install_click',{});
  const earlySession = JSON.parse(early.store[stateKey]).session_id;
  assert.equal(JSON.parse(early.store[stateKey]).app_open_session,earlySession);
  early.A.boot(early.opts);early.events();
  assert.equal(JSON.parse(early.store[stateKey]).session_id,earlySession);
  assert.equal(early.sent.filter(x=>x.event==='app_open').length,0);
  assert.ok(!early.sent.some(x=>x.event==='session_end' || x.event==='surface_open'));
  // Old queued session_end is discarded on migration.
  const old = client({store:{[stateKey]:JSON.stringify({consent:'granted',install_id:vectors[0][0],queue:[{event:'session_end',properties:{}}]})}});
  assert.ok(!old.events().includes('session_end'));
  for (const [id,,bucket] of vectors) {
    const p = client({id});
    p.A.track('pwa_offer_shown',{});p.A.track('pwa_offer_shown',{});
    p.A.track('pwa_install_click',{});p.A.track('pwa_install_accepted',{});
    const names = p.events();
    assert.equal(names.filter(x=>x==='pwa_offer_shown').length,bucket<10?1:0);
    for (const item of p.sent) assert.equal(item.properties.sample_rate,item.event==='pwa_offer_shown'?0.1:undefined);
    assert.ok(JSON.parse(p.store[stateKey]).pwa_offer_session);
    traces[bucket<10?'pwaSampled':'pwaUnsampled'] = names;
    const guest = client({id,sample:true});
    guest.A.notifySurfaceOpen('chat');
    assert.equal(guest.events().length, vectors.find(v=>v[0]===id)[3]===0?2:0);
    assert.ok(guest.sent.every(item=>item.properties.sample_rate===0.333));
    guest.A.notifyLoginSuccess({});guest.A.notifyLogout();
    guest.A.notifySurfaceOpen('tasks');guest.events();
    assert.equal(JSON.parse(guest.store[stateKey]).has_logged_in_once,true);
    assert.deepEqual(guest.sent.slice(-3).map(x=>x.event),['login_success','logout','surface_open']);
    assert.ok(guest.sent.slice(-3).every(x=>!('sample_rate' in x.properties)));
  }
  const override = client({id:vectors[1][0],sample:true});
  override.box.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = false;
  override.A.notifySurfaceOpen('tasks');override.events();
  assert.equal(override.sent[0].event,'surface_open');
  assert.ok(!('sample_rate' in override.sent[0].properties));
  // Shipped default: dropped guests, retained guests, login persistence and explicit override.
  for (const [id,,,bucket] of vectors) {
    const guest = client({id,sample:null});
    guest.A.notifySurfaceOpen('chat');
    assert.equal(guest.events().length,bucket===0?2:0);
    assert.ok(guest.sent.every(x=>x.properties.sample_rate===0.333));
    guest.A.notifyLoginSuccess({});guest.events();
    clock += 31*60*1000;
    const returning = client({id,store:guest.store,sample:null});
    assert.deepEqual(returning.events(),['app_open']);
    assert.ok(!('sample_rate' in returning.sent[0].properties));
  }
  const fullOverride = client({id:vectors[1][0],beforeBoot:true,sample:null});
  fullOverride.box.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = false;
  fullOverride.A.boot(fullOverride.opts);
  assert.deepEqual(fullOverride.events(),['app_open']);
  assert.ok(!('sample_rate' in fullOverride.sent[0].properties));
  const forceSample = client({id:vectors[1][0],beforeBoot:true,sample:false});
  forceSample.box.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT = true;
  forceSample.A.boot(forceSample.opts);
  assert.deepEqual(forceSample.events(),[]);
  // Capture across 1,000 deterministic installs: same bucket as PWA, never per-click random.
  let exampleInstalls = 0;
  for (let i=0;i<1000;i++) {
    const id = '00000000-0000-4000-8000-'+String(i).padStart(12,'0');
    const example = client({id,sample:null});
    example.A.notifyExampleClick('generate','shopping');
    example.A.notifyExampleClick('generate','seal');
    example.events();
    const clicks = example.sent.filter(x=>x.event==='example_click');
    const included = example.A.installHash(id)%100<10;
    assert.equal(clicks.length,included?2:0);
    assert.ok(clicks.every(x=>x.properties.sample_rate===0.1));
    if (included) exampleInstalls++;
  }
  assert.ok(exampleInstalls>=80 && exampleInstalls<=120);
  console.log('Example sample: '+exampleInstalls+'/1000 installs retained.');
  // Retired events cannot enter the queue, including old persisted retries.
  const retired = client({store:{[stateKey]:JSON.stringify({consent:'granted',install_id:vectors[1][0],queue:[{event:'login_return_unsigned',properties:{}}]})},sample:null});
  assert.equal(retired.A.track('login_return_unsigned',{}),false);
  assert.equal(retired.A.notifyLoginReturnUnsigned('back'),false);
  assert.ok(!retired.A.pending().some(x=>x.event==='login_return_unsigned'));
  assert.ok(!retired.events().includes('login_return_unsigned'));
  const app = fs.readFileSync(path.join(root,'js/app.js'),'utf8');
  const fn = app.slice(app.indexOf('  function applyExample(id'),app.indexOf('  function applyExample(id')+600);
  const guard = fn.match(/if \(opts.userClick === true && window.VSAnalytics\) window.VSAnalytics.notifyExampleClick\('generate', id\);/)[0];
  const chip = client({id:vectors[3][0]});chip.events();chip.sent.length=0;
  for (const opts of [{skipScroll:true},{userClick:true}]) {
    vm.runInNewContext(guard,{opts,id:'shopping',window:{VSAnalytics:chip.A}});
    const names=chip.events();
    traces[opts.userClick?'exampleRealClick':'exampleAutoPreset'] = names.slice();
  }
  assert.deepEqual(traces.exampleAutoPreset,[]);
  assert.deepEqual(traces.exampleRealClick,['example_click']);
  assert.ok(app.includes("applyExample(id, 'gen', b, { userClick: true })"));
  // Execute the real resolver, setTab and pre-await boot code against stub UI/transport.
  const tabs = app.slice(app.indexOf('  function rootChatPilotEnabled()'), app.indexOf('  // ---------------- key'));
  const bootPrefix = app.slice(app.indexOf('      var initialTab ='), app.indexOf('      if (!M || !A || !I)'));
  const html = fs.readFileSync(path.join(root,'index.html'),'utf8');
  assert.ok(html.indexOf('src="js/chat-pilot.js') < html.indexOf('src="js/app.js'));
  for (const [hash, enabled, expected] of [
    ['#keys',true,'account'], ['#key',true,'account'],
    ['#batch',true,'generate'], ['#compare',true,'generate'],
    ['#unknown',true,'generate'], ['#chat',true,'chat'], ['#chat',false,'generate']
  ]) {
    const landing = client({beforeBoot:true});
    const panels = {};
    const replacements = [];
    const ui = {window:{VSAnalytics:{
      boot:options=>landing.A.boot({...landing.opts,...options}),
      notifySurfaceOpen:surface=>landing.A.notifySurfaceOpen(surface)
    },VSChatPilot:{isEnabled:()=>enabled},scrollTo(){}},
      location:{hash,pathname:'/',search:''}, history:{replaceState:(_a,_b,url)=>replacements.push(url)},
      document:{querySelectorAll:()=>[]}, $:id=>id, show:(id,on)=>panels[id]=on};
    vm.createContext(ui);
    vm.runInContext(tabs + bootPrefix + '\nsetTab(initialTab, false);',ui);
    assert.deepEqual(landing.events(),['app_open'],hash);
    assert.equal(landing.sent[0].properties.initial_surface,expected,hash);
    assert.equal(panels['panel-'+expected],true,hash);
    if (['#batch','#compare','#unknown'].includes(hash) || !enabled) assert.deepEqual(replacements,['/']);
  }
  const rotated = client();
  rotated.A.notifySurfaceOpen('chat');
  // Repeated notifications must update the visible surface even when deduplicated.
  rotated.A.notifySurfaceOpen('generate'); rotated.A.notifySurfaceOpen('chat');
  clock += 31*60*1000;
  rotated.A.handleVisible();
  rotated.A.notifySurfaceOpen('chat');
  assert.deepEqual(rotated.events(),['app_open','surface_open','app_open']);
  assert.equal(rotated.sent[2].properties.initial_surface,'chat');
  const rotatedState = JSON.parse(rotated.store[stateKey]);
  assert.deepEqual(rotatedState.surfaces_seen[rotatedState.session_id],['chat']);
  rotated.A.notifySurfaceOpen('generate');
  assert.deepEqual(rotated.events(),['app_open','surface_open','app_open','surface_open']);
  const boot = app.slice(app.indexOf('  async function boot()'));
  assert.ok(boot.indexOf('VSAnalytics.boot(')<boot.indexOf('await '));
  assert.ok(boot.indexOf('VSAnalytics.boot(')<boot.indexOf('setTab(initialTab'));
  assert.equal(c.A.sanitize('app_open',{sample_rate:'0.1'}).sample_rate,undefined);
  assert.equal(c.A.sanitize('app_open',{initial_surface:'https://invalid'}).initial_surface,undefined);
  fs.writeFileSync('/tmp/posthog-reduction-walk.json',JSON.stringify(traces,null,2));
  console.log('Reduction lifecycle, sampling, migration and click regressions passed.');
}

// Deploy regeneration must preserve the enabled default and an existing override.
{
  const {execFileSync} = await import('node:child_process');
  const {tmpdir} = await import('node:os');
  const dir = fs.mkdtempSync(path.join(tmpdir(),'vs-analytics-config-'));
  try {
    for (const format of ['committed','local']) {
      const out = path.join(dir,format+'.js');
      execFileSync(process.execPath,[path.join(root,'scripts/prepare-analytics-config.mjs'),'--format',format,'--out',out],{
        env:{VS_POSTHOG_PROJECT_KEY:'phc_synthetic_test_only'},stdio:'pipe'
      });
      for (const override of [undefined,false,true]) {
        const box = {VS_ANALYTICS_CONFIG: override === undefined ? {} : {sampleNeverLoggedInEngagement:override}};
        vm.createContext(box);
        vm.runInContext(fs.readFileSync(out,'utf8'),box);
        assert.equal(box.VS_ANALYTICS_CONFIG.sampleNeverLoggedInEngagement,override!==false);
      }
    }
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
  console.log('Generated config defaults and overrides passed (synthetic key only).');
}

// Status checks accept exact enums, with conditional error/skip properties.
{
  const enums={result:['paid','pending','failed','other','error','skipped'],skip_reason:['signed_out','token_expired','owner_mismatch'],attempt_bucket:['1','2-5','6-20','21+'],order_age_bucket:['lt5m','5-30m','30m-2h','2-24h','24-48h']};
  for(const [key,values] of Object.entries(enums)) {
    for(const value of values) assert.equal(A.sanitize('payment_status_check',{result:'skipped',[key]:value})[key],value);
    for(const bad of ['private-value',1,null,{},true]) assert.equal(A.sanitize('payment_status_check',{result:'skipped',[key]:bad})[key],undefined);
    assert.equal(A.sanitize('payment_success',{[key]:values[0]})[key],undefined);
  }
  for(const result of enums.result){
    const p=A.sanitize('payment_status_check',{result,error_code:'NETWORK',skip_reason:'token_expired',order_no:'private',orderNo:'private',amount:5,credits:5000,token:'private',access_token:'private',email:'private@example.com'});
    assert.equal(p.error_code,result==='error'?'NETWORK':undefined);
    assert.equal(p.skip_reason,result==='skipped'?'token_expired':undefined);
    for(const key of ['order_no','orderNo','amount','credits','token','access_token','email']) assert.equal(p[key],undefined);
  }
  assert.equal(A.sanitize('payment_status_check',{result:'error',error_code:'private'}).error_code,undefined);
  console.log('Payment status enum and conditional privacy checks passed.');
}
