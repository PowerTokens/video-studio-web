/**
 * Minimal PostHog capture client for Video Studio web.
 *
 * Not the official posthog-js SDK: no autocapture, session replay, heatmaps, or
 * person-profile enrichment. Only allowlisted critical events are sent. Prompts,
 * keys, tokens, emails, assets, raw error text, OAuth codes, and URL query
 * strings are never accepted. Fail open; bounded queue when
 * a destination exists. Analytics is default on. This MVP
 * uses a random install UUID as distinct_id and does not link accounts.
 * Country is enriched server-side; a project transformation drops non-country
 * GeoIP fields. $ip is omitted and $process_person_profile=false is set.
 * The ingest host may still see the client IP; we do not claim IP anonymity.
 */
(function (root) {
  'use strict';

  var EVENTS = {
    payment_reconfirm_shown: true, payment_reconfirm_continue: true,
    credit_gate_shown: true, credit_gate_blocked: true, prompt_clear: true, chat_entry_click: true, chat_plan_ready: true, chat_need_login_show: true,
    example_click: true, prompt_edited: true, model_card_select: true,
    ai_plan_click: true, ai_plan_applied: true,
    app_open: true,
    login_success: true,
    generation_start: true,
    generation_success: true,
    generation_failed: true,
    video_download: true,
    chat_submit: true,
    chat_success: true,
    chat_failed: true,
    pwa_standalone_launch: true,
    pwa_offer_shown: true,
    pwa_offer_dismissed: true,
    pwa_install_click: true,
    pwa_install_accepted: true,
    pwa_install_prompt_dismissed: true,
    session_end: true,
    login_start: true,
    login_failed: true,
    logout: true,
    billing_click: true,
    payment_package_select: true, payment_channel_select: true, payment_dialog_closed: true, payment_cancelled: true,
    payment_status_check: true, payment_start: true, payment_checkout_opened: true, payment_failed: true, payment_success: true,
    desktop_download_click: true,
    surface_open: true,
    key_verified: true,
    key_verify_failed: true,
    language_set: true
  };

  var ALLOWED_PROPS = {
    initial_surface: true, prev_session_id: true, prev_duration_ms: true, prev_active_ms: true, sample_rate: true,
    result: true, skip_reason: true, attempt_bucket: true, order_age_bucket: true, reason: true,
    example_id: true, return_reason: true, device_class: true, os: true, browser: true, text_len_bucket: true, from_example: true, prompt_edited: true, prompt_matches_example: true, is_repeat: true, after_success: true, is_pwa: true, is_in_app_browser: true, quota_spent: true, quota_estimate: true,
    platform: true, app_version: true, session_id: true, install_id: true,
    surface: true, model: true, duration_ms: true, error_code: true, auth_reason: true,
    generation_id: true, requested_duration_s: true, key_applied: true,
    environment: true, test_run_id: true, chat_id: true,
    cta_kind: true, active_ms: true, source: true, language: true,
    package_id: true, channel: true, selection: true, pending_checkout: true,
    fail_stage: true, http_status: true, api_status: true, message_category: true,
    has_payment_ref: true, redirect_ok: true, redirect_protocol: true, redirect_host: true,
    utm_source: true, utm_medium: true, utm_campaign: true, utm_content: true, utm_term: true,
    initial_utm_source: true, initial_utm_medium: true, initial_utm_campaign: true, initial_utm_content: true, initial_utm_term: true,
    input_mode: true, brand_group: true
  };

  var FORBIDDEN = {
    prompt: true, key: true, api_key: true, token: true, access_token: true,
    refresh_token: true, authorization: true, authorization_code: true,
    code: true, oauth_code: true, verifier: true, code_verifier: true,
    email: true, name: true, display_name: true, avatar: true, picture: true,
    messages: true, error: true, error_detail: true, error_text: true,
    error_message: true, message: true, detail: true, exception: true,
    stack: true, traceback: true, url: true, href: true, search: true,
    query: true, current_url: true, $current_url: true, pathname: true,
    $pathname: true, referrer: true, $referrer: true, video_url: true,
    media: true, image: true, assets: true, credits: true, balance: true,
    password: true, secret: true, raw: true, userinfo: true, profile: true,
    amount: true, sales_price: true, currency: true, orderNo: true, order_no: true, order_id: true, order_number: true, redirectUrl: true, checkout_url: true,
    sub: true, user_id: true, distinct_email: true
  };

  var SAFE_ERROR = {
    AUTH: true, QUOTA: true, NOT_ALLOWED: true, RATE_LIMIT: true, PARAM: true,
    NETWORK: true, DOWNLOAD: true, PAUSED: true, TIMEOUT: true, UNKNOWN: true,
    SERVER_FAILED: true, QUERY_DOWN: true, QUERY_AUTH: true, READY_NO_URL: true,
    UNCERTAIN: true, STOPPED: true, CANCELLED: true, VALIDATION: true,
    POOL_EXHAUSTED: true, REJECTED: true, STORAGE: true, RANGE_UNSUPPORTED: true,
    NO_RESUME: true, QUERY_FORBIDDEN: true
  };

  var ERROR_ALIAS = { CANCELED: 'CANCELLED', UNCERTAIN_RELOAD: 'UNCERTAIN', CHECKOUT: 'VALIDATION', PAYMENT: 'UNKNOWN' };
  var SAFE_SURFACES = { generate: true, compare: true, batch: true, chat: true, tasks: true, account: true, history: true, keys: true };
  var SAFE_CTA_KIND = {
    'native-prompt': true,
    'ios-safari-sheet': true,
    'ios-other-sheet': true,
    'android-menu-sheet': true,
    'none': true
  };
  var SAFE_INPUT_MODE = { t2v: true, i2v: true };
  var SAFE_LANGUAGES = { zh: true, en: true, es: true, pt: true, ja: true, ko: true };
  var SAFE_BILLING_SOURCE = {
    dialog: true, header: true, account: true, quota: true, generate_tip: true, quota_tip: true, credits_chip: true, chat: true
  };
  var SAFE_DOWNLOAD_SOURCE = { cta: true, 'cta-windows': true, 'cta-mac': true, releases: true, redirect: true };
  var SESSION_MAX_MS = 12 * 60 * 60 * 1000;
  var MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var ALLOWED_INGEST_HOSTS = {
    'https://us.i.posthog.com': true,
    'https://eu.i.posthog.com': true
  };
  var FINAL_FAILURE = {
    AUTH: true, QUOTA: true, NOT_ALLOWED: true, PARAM: true, VALIDATION: true,
    REJECTED: true, POOL_EXHAUSTED: true, SERVER_FAILED: true, FAILED: true,
    CANCELLED: true, STORAGE: true, UNCERTAIN: true, UNKNOWN: true
  };
  var PLATFORM = 'web';
  var QUEUE_MAX = 50;
  var SESSION_IDLE_MS = 30 * 60 * 1000;
  var LIB_NAME = 'video-studio-web-analytics';
  var LIB_VERSION = '1.0.0';
  var APP_VERSION = 'web-1.22';
  var LS_STATE = 'vsw.analytics.state';
  var CONSENT_UNSET = 'unset';
  var CONSENT_GRANTED = 'granted';
  var CONSENT_DENIED = 'denied';

  function now() {
    return deps.now ? deps.now() : Date.now();
  }

  function storage() {
    return deps.storage || root.localStorage;
  }

  function safeGet(key) {
    try {
      var raw = storage().getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      storage().setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function uuid() {
    var buf, i;
    try {
      if (root.crypto && crypto.getRandomValues) {
        buf = new Uint8Array(16);
        crypto.getRandomValues(buf);
        var out = '';
        for (i = 0; i < buf.length; i++) out += (buf[i] + 256).toString(16).slice(1);
        return out;
      }
    } catch (e) { /* fall through */ }
    return 'x' + String(now()) + String(Math.random()).slice(2, 14);
  }


  function opaqueAccountId(userId, cb) {
    // MVP: no account linkage. Do not hash user ids.
    if (cb) cb(null);
  }


  function normalizeErrorCode(code) {
    var text = String(code || '').trim().toUpperCase().replace(/[-\s]/g, '_');
    if (SAFE_ERROR[text]) return text;
    return ERROR_ALIAS[text] || 'UNKNOWN';
  }


  var SAFE_ENVIRONMENTS = { synthetic: true, test: true, production: true };
  var TEST_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var PROJECT_KEY_RE = /^phc_[A-Za-z0-9_-]{4,}$/;

  function sanitizeEnvironment(value) {
    var text = String(value || '').trim().toLowerCase();
    return SAFE_ENVIRONMENTS[text] ? text : null;
  }

  function sanitizeTestRunId(value) {
    var text = String(value || '').trim();
    return text && TEST_RUN_ID_RE.test(text) ? text : null;
  }

  function publicProjectKey(raw) {
    var key = String(raw || '').trim();
    return PROJECT_KEY_RE.test(key) ? key : '';
  }

  function sanitize(event, props) {
    if (!EVENTS[event]) return null;
    var clean = {};
    var src = props || {};
    var key, value, text;
    for (key in src) {
      if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
      if (FORBIDDEN[key] || !ALLOWED_PROPS[key]) continue;
      value = src[key];
      var statusEnums = {result:['paid','pending','failed','other','error','skipped'], skip_reason:['signed_out','token_expired','owner_mismatch'], attempt_bucket:['1','2-5','6-20','21+'], order_age_bucket:['lt5m','5-30m','30m-2h','2-24h','24-48h']};
      if (Object.prototype.hasOwnProperty.call(statusEnums, key) &&
          (event !== 'payment_status_check' || !statusEnums[key].includes(value) || (key === 'skip_reason' && src.result !== 'skipped'))) continue;
      if (event === 'payment_status_check' && key === 'error_code' && (src.result !== 'error' || !Object.prototype.hasOwnProperty.call(SAFE_ERROR, value))) continue;
      if ((key === 'initial_surface' || key.indexOf('prev_') === 0) && event !== 'app_open') continue;
      if (key === 'reason' && !((event === 'payment_reconfirm_shown' && ['resume', 'signin'].includes(value)) || (event === 'prompt_clear' && (value === 'button' || (src.surface === 'generate' && value === 'example_deselect'))))) continue;
      if (key === 'auth_reason' && (event !== 'login_failed' || !['state_mismatch', 'missing_verifier', 'missing_code', 'token_exchange_failed', 'userinfo_failed', 'invalid_grant', 'invalid_request', 'unauthorized_client', 'pkce_unsupported', 'access_denied', 'network', 'timeout', 'unavailable'].includes(value))) continue;
      var diagnosticEnums = {fail_stage:['transport','response','checkout'], message_category:['absent','authentication','other-redacted'], redirect_protocol:['https','http','other','invalid'], redirect_host:['gateway.powerwinpay.com','powertokens.ai','www.powertokens.ai','www.paypal.com','paypal.com','unlisted','invalid']};
      if (Object.prototype.hasOwnProperty.call(diagnosticEnums, key)) {
        if (event !== 'payment_failed' || !diagnosticEnums[key].includes(value)) continue;
      } else if (key === 'http_status' || key === 'api_status') {
        if (event !== 'payment_failed' || !Number.isInteger(value) || value < (key === 'http_status' ? 100 : 0) || value > (key === 'http_status' ? 599 : 99999)) continue;
      } else if (key === 'has_payment_ref' || key === 'redirect_ok') {
        if (event !== 'payment_failed' || typeof value !== 'boolean') continue;
      } else if (key === 'pending_checkout') {
        if (event !== 'payment_dialog_closed' || typeof value !== 'boolean') continue;
      } else if (key === 'selection') {
        if (!(event === 'payment_package_select' && ['preset-5','preset-20','preset-50','custom'].includes(value)) && !(event === 'credit_gate_shown' && ['preset-5','preset-20','preset-50'].includes(value))) continue;
      } else if (key === 'example_id') { if (["shopping", "canyon", "seal", "locker"].indexOf(value) < 0) continue; } else if (key === 'return_reason') { if (["back", "reopen", "missing_code"].indexOf(value) < 0) continue; } else if (key === 'device_class') { if (["phone", "tablet", "desktop"].indexOf(value) < 0) continue; } else if (key === 'os') { if (["ios", "android", "macos", "windows", "linux", "other"].indexOf(value) < 0) continue; } else if (key === 'browser') { if (["safari", "chrome", "firefox", "edge", "other"].indexOf(value) < 0) continue; } else if (key === 'text_len_bucket') { if (["b0_20", "b21_50", "b51_100", "b101_200", "b201_plus"].indexOf(value) < 0) continue; } else if (key === 'from_example' || key === 'prompt_edited' || key === 'prompt_matches_example' || key === 'is_repeat' || key === 'after_success' || key === 'is_pwa' || key === 'is_in_app_browser') { if (typeof value !== 'boolean') continue; } else if (key === 'quota_spent' || key === 'quota_estimate') { if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1000000) continue; } else if (/^(initial_)?utm_/.test(key)) {
        value = safeUtm(value);
        if (!value) continue;
      } else if (key === 'package_id') {
        value = String(value);
        if (!/^(22|23|24|33|35)$/.test(value)) continue;
      } else if (key === 'channel') {
        if (value !== 'limeng' && value !== 'paypal') continue;
      } else if (key === 'error_code') value = normalizeErrorCode(value);
      else if (key === 'surface' || key === 'initial_surface') {
        value = String(value || '').trim().toLowerCase();
        if (!SAFE_SURFACES[value]) continue;
      } else if (key === 'duration_ms' || key === 'active_ms' || key === 'prev_duration_ms' || key === 'prev_active_ms') {
        value = parseInt(value, 10);
        if (!isFinite(value) || value < 0) continue;
        value = Math.floor(value);
        if (value > SESSION_MAX_MS) value = SESSION_MAX_MS;
      } else if (key === 'language') {
        value = String(value || '').trim().toLowerCase();
        if (!SAFE_LANGUAGES[value]) continue;
      } else if (key === 'input_mode') {
        value = String(value || '').trim().toLowerCase();
        if (!SAFE_INPUT_MODE[value]) continue;
      } else if (key === 'brand_group') {
        if (event !== 'model_card_select' || ['Seedance', 'Wan / HappyWan', 'MiniMax / Hailuo', 'Vidu', 'Kling'].indexOf(value) < 0) continue;
      } else if (event === 'model_card_select' && key === 'source') {
        if (value !== 'featured' && value !== 'more') continue;
      } else if (key === 'source') {
        value = String(value || '').trim().toLowerCase();
        if (event === 'chat_entry_click' && !['generate_banner','tab','panel_show'].includes(value)) continue;
        if (event === 'chat_need_login_show' && value !== 'send') continue;
        if (!((event === 'chat_entry_click' && ['generate_banner','tab','panel_show'].includes(value)) || (event === 'chat_need_login_show' && value === 'send') || (['ai_plan_click', 'ai_plan_applied', 'generation_start', 'generation_success', 'generation_failed'].indexOf(event) >= 0 && ['generate', 'chat', 'ai_plan'].indexOf(value) >= 0) || SAFE_BILLING_SOURCE[value] || SAFE_DOWNLOAD_SOURCE[value] || (event === 'login_start' && ['generate','billing','other'].indexOf(value) >= 0))) continue;
      } else if (key === 'requested_duration_s') {
        value = parseInt(value, 10);
        if (!isFinite(value) || value < 0 || value > 3600) continue;
      } else if (key === 'key_applied') {
        value = !!value;
      } else if (key === 'environment') {
        value = sanitizeEnvironment(value);
        if (!value) continue;
      } else if (key === 'test_run_id') {
        value = sanitizeTestRunId(value);
        if (!value) continue;
      } else if (key === 'model') {
        text = String(value || '').trim();
        if (!MODEL_ID_RE.test(text) || text.indexOf('@') >= 0) continue;
        value = text;
      } else if (key === 'cta_kind') {
        value = String(value || '').trim();
        if (!SAFE_CTA_KIND[value]) continue;
      } else if (key === 'sample_rate') {
        if (typeof value !== 'number' || [0.1, 0.333, 1].indexOf(value) < 0) continue;
      } else if (key === 'prev_session_id' || key === 'generation_id' || key === 'chat_id' || key === 'session_id' || key === 'install_id' || key === 'app_version' || key === 'platform') {
        text = String(value || '').trim();
        if (!text || text.length > 80) continue;
        value = text;
      }
      clean[key] = value;
    }
    var ua = String((root.navigator || {}).userAgent || '');
    clean.device_class = /iPad|Tablet/i.test(ua) || (/Macintosh/.test(ua) && (root.navigator || {}).maxTouchPoints > 1) ? 'tablet' : /Mobi|iPhone/i.test(ua) ? 'phone' : 'desktop';
    clean.os = /iPhone|iPad|iPod/.test(ua) || clean.device_class === 'tablet' && /Macintosh/.test(ua) ? 'ios' : /Android/i.test(ua) ? 'android' : /Windows/i.test(ua) ? 'windows' : /Mac/i.test(ua) ? 'macos' : /Linux/i.test(ua) ? 'linux' : 'other';
    clean.browser = /Edg/i.test(ua) ? 'edge' : /Firefox|FxiOS/i.test(ua) ? 'firefox' : /Chrome|CriOS/i.test(ua) ? 'chrome' : /Safari/i.test(ua) ? 'safari' : 'other';
    clean.is_pwa = isStandaloneDisplay();
    clean.is_in_app_browser = /MicroMessenger|Instagram|FBAN|FBAV|TikTok|Bytedance|Line\/|Twitter/i.test(ua);
    clean.platform = PLATFORM;
    return clean;
  }

  var deps = {};
  var state = { consent: CONSENT_UNSET, install_id: '', session_id: '', session_started_at: 0,
    last_activity: 0, app_open_session: '', queue: [], generation_seen: {},
    account_distinct_id: '', login_success_token: '', chat_seen: {}, pwa_standalone_session: '',
    pwa_offer_session: '', pwa_accepted: false, active_ms: 0, active_started_at: 0,
    session_end_id: '', surfaces_seen: {} };
  var flushTimer = null;
  var flushing = false;
  var openingAppOpen = false;
  var booted = false;
  var pageStartedAt = 0;
  var currentSurface = 'generate';
  function installHash(id) {
    var n = 0;
    String(id).replace(/-/g, '').toLowerCase().split('').forEach(function (ch) {
      n = (n * 33 + ch.charCodeAt(0)) >>> 0;
    });
    return n;
  }

  function loadState() {
    var saved = safeGet(LS_STATE);
    if (saved && typeof saved === 'object') {
      state.consent = saved.consent || CONSENT_UNSET;
      state.install_id = saved.install_id || '';
      state.session_id = saved.session_id || '';
      state.session_started_at = saved.session_started_at || 0;
      state.last_activity = saved.last_activity || 0;
      state.app_open_session = saved.app_open_session || '';
      state.queue = Array.isArray(saved.queue) ? saved.queue.filter(function (item) { return item.event !== 'session_end' && item.event !== 'login_return_unsigned'; }) : [];
      state.has_logged_in_once = saved.has_logged_in_once === true;
      ['prev_session_id', 'prev_duration_ms', 'prev_active_ms'].forEach(function (key) { if (saved[key] != null) state[key] = saved[key]; });
      state.generation_seen = saved.generation_seen || {};
      state.account_distinct_id = '';
      state.login_success_token = saved.login_success_token || '';
      state.chat_seen = saved.chat_seen || {};
      ['generation_started', 'chat_started', 'generation_succeeded', 'chat_succeeded'].forEach(function (key) { state[key] = Number(saved[key]) || 0; });
      state.pwa_standalone_session = saved.pwa_standalone_session || '';
      state.pwa_offer_session = saved.pwa_offer_session || '';
      state.pwa_accepted = !!saved.pwa_accepted;
      state.active_ms = parseInt(saved.active_ms, 10) || 0;
      if (state.active_ms < 0) state.active_ms = 0;
      state.active_started_at = parseInt(saved.active_started_at, 10) || 0;
      state.session_end_id = saved.session_end_id || '';
      state.surfaces_seen = saved.surfaces_seen && typeof saved.surfaces_seen === 'object' ? saved.surfaces_seen : {};
    }
    if (state.consent !== CONSENT_GRANTED) {
      state.queue = [];
      if (state.consent !== CONSENT_DENIED) {
        state.install_id = '';
        state.session_id = '';
        state.app_open_session = '';
        state.login_success_token = '';
      }
    }
    state.consent = CONSENT_GRANTED;
    persist();
  }

  function persist() {
    if (state.queue && state.queue.length > QUEUE_MAX) {
      state.queue = state.queue.slice(-QUEUE_MAX);
    }
    var seenKeys = Object.keys(state.generation_seen || {});
    if (seenKeys.length > 200) {
      var keep = {};
      seenKeys.slice(-200).forEach(function (k) { keep[k] = state.generation_seen[k]; });
      state.generation_seen = keep;
    }
    var chatKeys = Object.keys(state.chat_seen || {});
    if (chatKeys.length > 200) {
      var keepChat = {};
      chatKeys.slice(-200).forEach(function (k) { keepChat[k] = state.chat_seen[k]; });
      state.chat_seen = keepChat;
    }
    safeSet(LS_STATE, state);
  }

  function config() {
    var cfg = root.VS_ANALYTICS_CONFIG || {};
    var key = publicProjectKey(root.VS_POSTHOG_PROJECT_KEY || cfg.posthogProjectKey || '');
    var host = String(root.VS_POSTHOG_HOST || cfg.posthogHost || 'https://us.i.posthog.com').trim().replace(/\/$/, '');
    if (host && !ALLOWED_INGEST_HOSTS[host]) host = '';
    if (!host) host = 'https://us.i.posthog.com';
    return {
      sampleNeverLoggedInEngagement: typeof root.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT === 'boolean' ? root.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT : cfg.sampleNeverLoggedInEngagement === true,
      projectKey: key,
      host: host,
      environment: sanitizeEnvironment(root.VS_ANALYTICS_ENVIRONMENT || cfg.environment) || 'production',
      testRunId: sanitizeTestRunId(root.VS_ANALYTICS_TEST_RUN_ID || cfg.testRunId) || ''
    };
  }

  function hasDestination() {
    if (deps.transport) return true;
    var cfg = config();
    return !!(cfg.projectKey && ALLOWED_INGEST_HOSTS[cfg.host]);
  }

  function consentState() {
    ensureLoaded();
    return CONSENT_GRANTED;
  }

  function isEnabled() {
    return hasDestination();
  }

  function isPageVisible() {
    try {
      if (deps && typeof deps.isVisible === 'function') return !!deps.isVisible();
      if (root.document && root.document.visibilityState) return root.document.visibilityState === 'visible';
      if (root.document && typeof root.document.hidden === 'boolean') return !root.document.hidden;
    } catch (e) { /* ignore */ }
    return true;
  }

  function capDuration(ms) {
    ms = parseInt(ms, 10);
    if (!isFinite(ms) || ms < 0) return 0;
    return ms > SESSION_MAX_MS ? SESSION_MAX_MS : Math.floor(ms);
  }

  function pauseActive(at) {
    if (!state.active_started_at) return;
    var slice = Math.max(0, at - state.active_started_at);
    state.active_ms = capDuration((state.active_ms || 0) + slice);
    state.active_started_at = 0;
  }

  function resumeActive(at) {
    if (consentState() !== CONSENT_GRANTED) return;
    if (!state.session_id || state.session_end_id === state.session_id) return;
    if (state.active_started_at) return;
    state.active_started_at = at;
  }

  function finalizeActive(at) {
    pauseActive(at);
    var duration = capDuration(at - (state.session_started_at || at));
    var active = capDuration(state.active_ms || 0);
    if (active > duration) active = duration;
    return { duration_ms: duration, active_ms: active };
  }

  function enqueueSessionEnd(endAt, sessionId) {
    sessionId = sessionId || state.session_id;
    if (!sessionId) return false;
    if (state.session_end_id && state.session_end_id === sessionId) return false;
    if (consentState() !== CONSENT_GRANTED) return false;
    if (!state.install_id) return false;
    var times = finalizeActive(endAt || now());
    state.session_end_id = sessionId;
    state.prev_session_id = sessionId;
    state.prev_duration_ms = times.duration_ms;
    state.prev_active_ms = times.active_ms;
    persist();
    return true;
  }

  function beginNewSession(t) {
    state.generation_started = state.chat_started = state.generation_succeeded = state.chat_succeeded = 0;
    state.session_id = uuid();
    state.session_started_at = t;
    state.last_activity = t;
    state.app_open_session = '';
    state.pwa_standalone_session = '';
    state.pwa_offer_session = '';
    state.login_success_token = '';
    state.surfaces_seen = {};
    state.active_ms = 0;
    state.active_started_at = isPageVisible() ? t : 0;
    state.session_end_id = '';
    persist();
    return state.session_id;
  }

  function isIdleSince(t) {
    return !!(state.last_activity && (t - state.last_activity > SESSION_IDLE_MS));
  }

  function ensureSession() {
    if (consentState() !== CONSENT_GRANTED) return '';
    var t = now();
    var idle = isIdleSince(t);
    if (state.session_id && idle && state.session_end_id !== state.session_id) {
      enqueueSessionEnd(state.last_activity || t, state.session_id);
      if (hasDestination()) scheduleFlush();
    }
    if (!state.session_id || idle || (state.session_end_id && state.session_end_id === state.session_id)) {
      return beginNewSession(t);
    }
    state.last_activity = t;
    if (isPageVisible()) resumeActive(t);
    persist();
    return state.session_id;
  }

  function recoverClosedSession() {
    // Fresh boot / crash: end an unterminated previous session before app_open.
    if (consentState() !== CONSENT_GRANTED) return false;
    var sid = state.session_id;
    if (!sid || state.session_end_id === sid || state.session_started_at >= pageStartedAt) return false;
    var endAt = state.last_activity || state.session_started_at || now();
    enqueueSessionEnd(endAt, sid);
    return true;
  }

  function acceptUnique(event, clean) {
    var gen, already, token;
    if (event === 'app_open') {
      if (state.app_open_session && state.app_open_session === state.session_id) return false;
      state.app_open_session = state.session_id;
      return true;
    }
    if (event === 'pwa_standalone_launch') {
      if (state.pwa_standalone_session && state.pwa_standalone_session === state.session_id) return false;
      state.pwa_standalone_session = state.session_id;
      return true;
    }
    if (event === 'pwa_offer_shown') {
      if (state.pwa_offer_session && state.pwa_offer_session === state.session_id) return false;
      state.pwa_offer_session = state.session_id;
      return true;
    }
    if (event === 'pwa_install_accepted') {
      if (state.pwa_accepted) return false;
      state.pwa_accepted = true;
      return true;
    }
    if (event === 'session_end') {
      var sid = String((clean && clean.session_id) || state.session_id || '').trim();
      if (!sid) return false;
      if (state.session_end_id && state.session_end_id === sid) return false;
      state.session_end_id = sid;
      return true;
    }
    if (event === 'surface_open') {
      var surf = String((clean && clean.surface) || '').trim().toLowerCase();
      if (!surf || !SAFE_SURFACES[surf]) return false;
      var bag = state.surfaces_seen || {};
      var seen = bag[state.session_id] || [];
      if (seen.indexOf(surf) >= 0) return false;
      seen = seen.concat([surf]);
      bag[state.session_id] = seen;
      state.surfaces_seen = bag;
      return true;
    }
    if (event === 'chat_submit' || event === 'chat_success' || event === 'chat_failed') {
      gen = String(clean.chat_id || '').trim();
      if (!gen) return false;
      already = (state.chat_seen[gen] || []).slice();
      if (event === 'chat_submit') {
        if (already.indexOf('submit') >= 0) return false;
        already.push('submit');
      } else {
        if (already.indexOf('terminal') >= 0) return false;
        already.push('terminal');
      }
      state.chat_seen[gen] = already;
      return true;
    }
    if (event === 'generation_start' || event === 'generation_success' || event === 'generation_failed') {
      gen = String(clean.generation_id || '').trim();
      if (!gen) return false;
      already = (state.generation_seen[gen] || []).slice();
      if (event === 'generation_start') {
        if (already.indexOf('start') >= 0) return false;
        already.push('start');
      } else {
        if (already.indexOf('terminal') >= 0) return false;
        already.push('terminal');
      }
      state.generation_seen[gen] = already;
      return true;
    }
    if (event === 'login_success') {
      token = state.session_id || '';
      if (state.login_success_token === token) return false;
      state.login_success_token = token;
      return true;
    }
    return true;
  }

  function safeUtm(value) {
    if (typeof value !== 'string') return null;
    var text = value.trim();
    return /^[A-Za-z0-9._-]{1,80}$/.test(text) ? text : null;
  }

  function attachUtm(props) {
    var defaults = {utm_source: 'videostudio', utm_medium: 'web', utm_campaign: 'video-studio'};
    ['lastTouch', 'firstTouch'].forEach(function (method, index) {
      var touch = {};
      try { if (root.VSUtm) touch = root.VSUtm[method]() || {}; } catch (_) {}
      Object.keys(defaults).concat(['utm_content', 'utm_term']).forEach(function (key) {
        var target = (index ? 'initial_' : '') + key;
        delete props[target];
        var value = safeUtm(Object.prototype.hasOwnProperty.call(touch, key) ? touch[key] : defaults[key]);
        if (value) props[target] = value;
      });
    });
  }

  function enqueue(item) {
    attachUtm(item.properties);
    state.queue = (state.queue || []).concat([item]);
    if (state.queue.length > QUEUE_MAX) state.queue = state.queue.slice(-QUEUE_MAX);
  }

  function track(event, props) {
    try {
      return trackInner(event, props);
    } catch (e) {
      return false;
    }
  }

  function ensureLoaded() {
    if (booted) return;
    pageStartedAt = now();
    loadState();
    booted = true;
  }

  function trackInner(event, props) {
    ensureLoaded();
    var clean = sanitize(event, props);
    if (!clean) return false;
    if (consentState() !== CONSENT_GRANTED) return false;
    if (event === 'session_end') {
      return enqueueSessionEnd(now(), (clean && clean.session_id) || state.session_id);
    }
    var sessionId = ensureSession();
    if (!state.install_id) {
      state.install_id = uuid();
      persist();
    }
    if (!sessionId || !state.install_id) return false;
    if (event !== 'app_open' && event !== 'session_end' && !openingAppOpen && state.app_open_session !== sessionId) {
      openingAppOpen = true;
      try { captureAppOpen(event === 'surface_open' ? clean.surface : currentSurface); } finally { openingAppOpen = false; }
    }
    if (!acceptUnique(event, clean)) return false;
    if (event === 'login_success') state.has_logged_in_once = true;
    delete clean.sample_rate;
    if (event === 'app_open') {
      if (state.prev_session_id) {
        Object.assign(clean, sanitize('app_open', {prev_session_id: state.prev_session_id, prev_duration_ms: state.prev_duration_ms, prev_active_ms: state.prev_active_ms}));
        delete state.prev_session_id; delete state.prev_duration_ms; delete state.prev_active_ms;
      }
    }
    var rate = (event === 'pwa_offer_shown' || event === 'example_click') ? 0.1 :
      ((event === 'app_open' || event === 'surface_open') && config().sampleNeverLoggedInEngagement && !state.has_logged_in_once ? 0.333 : null);
    persist();
    if (rate) {
      if (rate === 0.1 ? installHash(state.install_id) % 100 >= 10 : installHash(state.install_id) % 3 !== 0) return false;
      clean.sample_rate = rate;
    }
    var family = event.indexOf('generation_') === 0 ? 'generation' : event.indexOf('chat_') === 0 ? 'chat' : '';
    if (event === 'generation_start' || event === 'chat_submit') { clean.is_repeat = !!state[family + '_started']; clean.after_success = !!state[family + '_succeeded']; state[family + '_started'] = (state[family + '_started'] || 0) + 1; }
    if (event === 'generation_success' || event === 'chat_success') state[family + '_succeeded'] = (state[family + '_succeeded'] || 0) + 1;
    clean.session_id = sessionId;
    clean.install_id = state.install_id;
    clean.app_version = APP_VERSION;
    var cfgNow = config();
    var envName = sanitizeEnvironment(clean.environment || cfgNow.environment);
    if (envName) clean.environment = envName;
    var runId = sanitizeTestRunId(clean.test_run_id || cfgNow.testRunId);
    if (runId) clean.test_run_id = runId;
    var item = {
      event: event,
      distinct_id: state.install_id,
      properties: clean,
      timestamp: new Date(now()).toISOString()
    };
    if (!hasDestination()) return true;
    enqueue(item);
    persist();
    scheduleFlush();
    return true;
  }

  function captureAppOpen(surface) {
    surface = SAFE_SURFACES[surface] ? surface : currentSurface;
    currentSurface = surface;
    if (state.app_open_session !== state.session_id) {
      state.surfaces_seen[state.session_id] = [surface];
    }
    var ok = track('app_open', {initial_surface: surface});
    maybeStandaloneLaunch();
    return ok;
  }

  function isStandaloneDisplay() {
    try {
      if (root.matchMedia && root.matchMedia('(display-mode: standalone)').matches) return true;
    } catch (e) { /* ignore */ }
    try {
      if (root.navigator && root.navigator.standalone === true) return true;
    } catch (e2) { /* ignore */ }
    return false;
  }

  function maybeStandaloneLaunch() {
    // Observable only: the page is already running as a standalone display.
    // This is not "install accepted". iOS Add to Home Screen cannot be
    // confirmed at add time (the app only opens a guide sheet); a later
    // standalone launch is the only later signal for those installs.
    if (!isStandaloneDisplay()) return false;
    return track('pwa_standalone_launch', {});
  }

  var exampleCycles = {};
  function notifyExampleClick(surface, id) {
    if (['shopping','canyon','seal','locker'].indexOf(id) < 0) return;
    exampleCycles[surface] = { id: id, edited: false };
    track('example_click', { surface: surface, example_id: id });
  }
  function carryExampleCycle(from, to, text) {
    var cycle = exampleCycles[from];
    if (!cycle) { delete exampleCycles[to]; return; }
    var changed = text != null && !promptContext(from, text).prompt_matches_example;
    exampleCycles[to] = { id: cycle.id, edited: cycle.edited || !!changed };
  }
  function notifyPromptEdited(surface) {
    var cycle = exampleCycles[surface];
    if (!cycle || cycle.edited) return;
    cycle.edited = true;
    track('prompt_edited', { surface: surface, example_id: cycle.id });
  }
  function promptContext(surface, text) {
    var cycle = exampleCycles[surface];
    var n = String(text || '').length;
    var result = { text_len_bucket: n <= 20 ? 'b0_20' : n <= 50 ? 'b21_50' : n <= 100 ? 'b51_100' : n <= 200 ? 'b101_200' : 'b201_plus' };
    if (!cycle) return result;
    result.from_example = true;
    result.example_id = cycle.id;
    result.prompt_edited = cycle.edited;
    var normalize = function (v) { return String(v || '').trim().replace(/\s+/g, ' '); };
    result.prompt_matches_example = false;
    var i18n = root.VSI18n;
    if (i18n && i18n.t) ['zh','en','es','pt','ja','ko'].forEach(function (lang) {
      var key = (surface === 'chat' ? 'chat_example_' : 'example_') + cycle.id + '_prompt';
      var value = i18n.t(lang, key);
      var fallback = i18n.t(lang, 'example_' + cycle.id + '_prompt');
      var alternate = i18n.t(lang, 'chat_example_' + cycle.id + '_prompt');
      if (normalize(fallback) === normalize(text) || (alternate !== 'chat_example_' + cycle.id + '_prompt' && normalize(alternate) === normalize(text))) result.prompt_matches_example = true;
      if (value && value !== key && normalize(value) === normalize(text)) result.prompt_matches_example = true;
    });
    return result;
  }
  var funnelContext = {};
  function notifyChatSubmit(chatId, opts) {
    opts = opts || {};
    var props = { chat_id: chatId, surface: 'chat' };
    if (opts.prompt != null) Object.assign(props, promptContext('chat', opts.prompt));
    if (opts.model) props.model = opts.model;
    return track('chat_submit', props);
  }

  function notifyChatFinish(chatId, ok, opts) {
    opts = opts || {};
    var props = { chat_id: chatId, surface: 'chat' };
    if (opts.model) props.model = opts.model;
    if (!ok) props.error_code = normalizeErrorCode(opts.errorCode);
    return track(ok ? 'chat_success' : 'chat_failed', props);
  }

  function setConsent(granted) {
    ensureLoaded();
    ensureSession();
    captureAppOpen();
    scheduleFlush();
  }

  function identifyAccount(userId, cb) {
    // MVP: no account linkage.
    if (cb) cb(null);
    return null;
  }


  function clearAccount() {
    ensureLoaded();
    state.account_distinct_id = '';
    persist();
  }

  function notifyLoginStart(source) {
    return track('login_start', { source: source });
  }

  function notifyLoginFailed(opts) {
    opts = opts || {};
    return track('login_failed', { error_code: normalizeErrorCode(opts.errorCode), auth_reason: opts.authReason });
  }

  function notifyLogout() {
    return track('logout', {});
  }

  function notifyLoginSuccess(opts) {
    opts = opts || {};
    if (consentState() !== CONSENT_GRANTED) return false;
    var props = {};
    if (typeof opts.keyApplied === 'boolean') props.key_applied = opts.keyApplied;
    return track('login_success', props);
  }

  function notifyBillingClick(source, model) {
    var props = { source: source };
    if (typeof model === 'string' && model) props.model = model;
    return track('billing_click', props);
  }

  function notifyDesktopDownloadClick(source) {
    return track('desktop_download_click', { source: source || 'cta' });
  }

  function notifySurfaceOpen(surface) {
    if (SAFE_SURFACES[surface]) currentSurface = surface;
    return track('surface_open', { surface: surface });
  }

  function notifyKeyVerified() {
    return track('key_verified', {});
  }

  function notifyKeyVerifyFailed(opts) {
    opts = opts || {};
    return track('key_verify_failed', { error_code: normalizeErrorCode(opts.errorCode) });
  }

  function notifyLanguageSet(language) {
    return track('language_set', { language: language });
  }

  function notifyGenerationStart(generationId, opts) {
    opts = opts || {};
    var props = { generation_id: generationId, surface: opts.surface || 'generate' };
    if (opts.source === 'ai_plan') props.source = opts.source;
    if (opts.model) props.model = opts.model;
    if (opts.requestedDurationS != null) props.requested_duration_s = opts.requestedDurationS;
    if (opts.inputMode) props.input_mode = opts.inputMode;
    if (opts.prompt != null) Object.assign(props, promptContext(props.surface, opts.prompt));
    if (opts.quota_estimate != null) props.quota_estimate = opts.quota_estimate;
    funnelContext[generationId] = { from_example: props.from_example, example_id: props.example_id };
    return track('generation_start', props);
  }

  function notifyGenerationFinish(generationId, ok, opts) {
    opts = opts || {};
    var props = { generation_id: generationId, surface: opts.surface || 'generate' };
    if (opts.source === 'ai_plan') props.source = opts.source;
    if (opts.model) props.model = opts.model;
    if (opts.durationMs != null) props.duration_ms = opts.durationMs;
    if (opts.inputMode) props.input_mode = opts.inputMode;
    if (!ok) props.error_code = normalizeErrorCode(opts.errorCode);
    if (ok && opts.quota_spent != null) props.quota_spent = opts.quota_spent;
    Object.assign(props, funnelContext[generationId] || {});
    return track(ok ? 'generation_success' : 'generation_failed', props);
  }

  function notifyVideoDownload(opts) {
    opts = opts || {};
    var props = { surface: opts.surface || 'generate' };
    if (opts.model) props.model = opts.model;
    return track('video_download', props);
  }

  function pending() {
    return (state.queue || []).slice();
  }

  function scheduleFlush() {
    if (!isEnabled() || !hasDestination()) return;
    if (flushTimer) return;
    flushTimer = (deps.setTimeout || setTimeout)(function () {
      flushTimer = null;
      flush();
    }, 0);
  }

  function deliver(item, cb, useBeacon) {
    if (deps.transport) {
      try { deps.transport(item); cb(true); } catch (e) { cb(false); }
      return;
    }
    var cfg = config();
    if (!cfg.projectKey || !cfg.host) { cb(false); return; }
    var props = {};
    var k;
    for (k in item.properties) {
      if (Object.prototype.hasOwnProperty.call(item.properties, k)) props[k] = item.properties[k];
    }
    if (!ALLOWED_INGEST_HOSTS[cfg.host]) { cb(false); return; }
    // Official anonymous capture: https://posthog.com/docs/api/capture
    // The ingest host still sees the TCP/TLS client IP; $ip is omitted.
    props.$lib = LIB_NAME;
    props.$lib_version = LIB_VERSION;
    delete props.$ip;
    delete props.$geoip_disable;
    props.$process_person_profile = false;
    var body = JSON.stringify({
      api_key: cfg.projectKey,
      event: item.event,
      distinct_id: item.distinct_id,
      properties: props,
      timestamp: item.timestamp
    });
    var url = cfg.host + '/i/v0/e/';
    try {
      if (useBeacon && root.navigator && typeof root.navigator.sendBeacon === 'function') {
        var blob = new Blob([body], { type: 'application/json' });
        cb(!!root.navigator.sendBeacon(url, blob));
        return;
      }
      if (typeof root.fetch !== 'function') { cb(false); return; }
      root.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        keepalive: true,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        mode: 'cors'
      }).then(function (res) { cb(!!(res && res.ok)); }, function () { cb(false); });
    } catch (e) {
      cb(false);
    }
  }

  function flush(opts) {
    opts = opts || {};
    if (!isEnabled() || !hasDestination()) return;
    if (flushing && !opts.unload) return;
    flushing = true;
    var useBeacon = !!opts.unload;
    function next() {
      if (!state.queue || !state.queue.length) {
        flushing = false;
        return;
      }
      var item = state.queue[0];
      deliver(item, function (ok) {
        if (!ok) {
          flushing = false;
          return;
        }
        if (state.queue[0] === item) state.queue.shift();
        else {
          var idx = state.queue.indexOf(item);
          if (idx >= 0) state.queue.splice(idx, 1);
        }
        persist();
        next();
      });
    }
    next();
  }

  var lifecycleBound = false;
  var bootMode = 'app';

  function handleHidden() {
    if (!booted || consentState() !== CONSENT_GRANTED) return;
    var t = now();
    pauseActive(t);
    if (state.session_id) {
      state.last_activity = t;
      persist();
    }
  }

  function handleVisible() {
    if (!booted || consentState() !== CONSENT_GRANTED) return;
    ensureLoaded();
    var t = now();
    if (state.session_id && state.session_end_id !== state.session_id && isIdleSince(t)) {
      enqueueSessionEnd(state.last_activity || t, state.session_id);
      beginNewSession(t);
      captureAppOpen();
      if (hasDestination()) scheduleFlush();
      return;
    }
    if (state.session_id && state.session_end_id !== state.session_id) {
      resumeActive(t);
      state.last_activity = t;
      persist();
    }
  }

  function handlePageLeaving(persisted) {
    if (bootMode === 'download') return;
    if (!booted || consentState() !== CONSENT_GRANTED) return;
    if (persisted) {
      handleHidden();
      return;
    }
    if (state.session_id && state.session_end_id !== state.session_id) {
      enqueueSessionEnd(now(), state.session_id);
      if (hasDestination()) flush({ unload: true });
    }
  }

  function bindLifecycle() {
    if (lifecycleBound || bootMode === 'download') return;
    lifecycleBound = true;
    try {
      if (root.document && root.document.addEventListener) {
        root.document.addEventListener('visibilitychange', function () {
          if (!root.document) return;
          if (root.document.visibilityState === 'hidden' || root.document.hidden) handleHidden();
          else handleVisible();
        });
      }
      if (root.addEventListener) {
        root.addEventListener('pagehide', function (ev) {
          handlePageLeaving(!!(ev && ev.persisted));
        });
        root.addEventListener('beforeunload', function () {
          handlePageLeaving(false);
        });
      }
    } catch (e) { /* ignore */ }
  }

  function boot(options) {
    deps = options || {};
    if (deps.appVersion) APP_VERSION = String(deps.appVersion);
    bootMode = deps.page === 'download' ? 'download' : 'app';
    if (!booted) { pageStartedAt = now(); loadState(); }
    if (SAFE_SURFACES[deps.initialSurface]) currentSurface = deps.initialSurface;
    booted = true;
    if (bootMode !== 'download') bindLifecycle();
    if (consentState() === CONSENT_GRANTED) {
      if (bootMode === 'download') {
        // Interstitial only: do not rotate sessions or fire app_open / session_end.
      } else {
        if (recoverClosedSession() && hasDestination()) scheduleFlush();
        ensureSession();
        captureAppOpen();
      }
    }
    return api;
  }

  function touchActivity() {
    if (!booted) return;
    handleVisible();
  }

  var api = {
    installHash: installHash,
    EVENTS: EVENTS,
    ALLOWED_PROPS: ALLOWED_PROPS,
    FORBIDDEN: FORBIDDEN,
    CONSENT_UNSET: CONSENT_UNSET,
    CONSENT_GRANTED: CONSENT_GRANTED,
    CONSENT_DENIED: CONSENT_DENIED,
    SESSION_IDLE_MS: SESSION_IDLE_MS,
    QUEUE_MAX: QUEUE_MAX,
    sanitize: sanitize,
    normalizeErrorCode: normalizeErrorCode,
    isFinalGenerationFailure: function (code) {
      return !!FINAL_FAILURE[normalizeErrorCode(code)];
    },
    sanitizeEnvironment: sanitizeEnvironment,
    sanitizeTestRunId: sanitizeTestRunId,
    publicProjectKey: publicProjectKey,
    sanitizeModel: function (value) {
      var text = String(value || '').trim();
      return MODEL_ID_RE.test(text) ? text : null;
    },
    boot: boot,
    track: track,
    captureAppOpen: captureAppOpen,
    setConsent: setConsent,
    consentState: consentState,
    isEnabled: isEnabled,
    identifyAccount: identifyAccount,
    clearAccount: clearAccount,
    notifyLoginStart: notifyLoginStart,
    notifyLoginFailed: notifyLoginFailed,
    notifyLogout: notifyLogout,
    notifyLoginSuccess: notifyLoginSuccess,
    notifyBillingClick: notifyBillingClick,
    notify_payment_package_select: function (props) { return track('payment_package_select', props); },
    notify_payment_channel_select: function (props) { return track('payment_channel_select', props); },
    notify_payment_dialog_closed: function (props) { return track('payment_dialog_closed', props); },
    notify_payment_cancelled: function (props) { return track('payment_cancelled', props); },
    notify_payment_start: function (props) { return track('payment_start', props); },
    notify_payment_checkout_opened: function (props) { return track('payment_checkout_opened', props); },
    notify_payment_failed: function (props) { return track('payment_failed', props); },
    notify_payment_status_check: function (props) { return track('payment_status_check', props); },
    notify_payment_success: function (props) { return track('payment_success', props); },
    notifyDesktopDownloadClick: notifyDesktopDownloadClick,
    notifySurfaceOpen: notifySurfaceOpen,
    notifyKeyVerified: notifyKeyVerified,
    notifyKeyVerifyFailed: notifyKeyVerifyFailed,
    notifyLanguageSet: notifyLanguageSet,
    carryExampleCycle: carryExampleCycle,
    notifyExampleClick: notifyExampleClick, notifyPromptEdited: notifyPromptEdited,
    // Retained for older callers; this event is retired.
    notifyLoginReturnUnsigned: function () { return false; },
    notifyGenerationStart: notifyGenerationStart,
    notifyGenerationFinish: notifyGenerationFinish,
    notifyVideoDownload: notifyVideoDownload,
    handleHidden: handleHidden,
    handleVisible: handleVisible,
    handlePageLeaving: handlePageLeaving,
    SESSION_MAX_MS: SESSION_MAX_MS,
    notifyChatSubmit: notifyChatSubmit,
    notifyChatFinish: notifyChatFinish,
    isStandaloneDisplay: isStandaloneDisplay,
    pending: pending,
    flush: flush,
    ensureSession: ensureSession,
    touchActivity: touchActivity,
    resetForTests: function (options) {
      state = { consent: CONSENT_UNSET, install_id: '', session_id: '', session_started_at: 0,
        last_activity: 0, app_open_session: '', queue: [], generation_seen: {},
        account_distinct_id: '', login_success_token: '', chat_seen: {}, pwa_standalone_session: '',
    pwa_offer_session: '', pwa_accepted: false, active_ms: 0, active_started_at: 0,
    session_end_id: '', surfaces_seen: {} };
      exampleCycles = {};
      funnelContext = {};
      booted = false;
      pageStartedAt = 0; currentSurface = 'generate';
      flushing = false;
      flushTimer = null;
      deps = {};
      try { storage().removeItem(LS_STATE); } catch (e) { /* ignore */ }
      if (options) boot(options);
    }
  };

  root.VSAnalytics = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
