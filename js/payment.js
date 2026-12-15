(function (root) {
  'use strict';
  var active = null, busy = false, dialog, timer, update = function () {};
  function notify(event, context, details) {
    try {
      var analytics = root.VSAnalytics;
      if (analytics && typeof analytics['notify_payment_' + event] === 'function') {
        var props = {package_id: context.package_id, channel: context.channel};
        if (event === 'start') props.source = 'dialog';
        Object.assign(props, details || {});
        analytics['notify_payment_' + event](props);
      }
    } catch (_) { /* Analytics must never interrupt payment. */ }
  }
  var redirectHosts = ['gateway.powerwinpay.com', 'powertokens.ai', 'www.powertokens.ai', 'www.paypal.com', 'paypal.com'];
  function validRedirect(url) {
    try { var u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && (!u.port || u.port === '443') && redirectHosts.includes(u.hostname); } catch (_) { return false; }
  }
  function payload(id, amount, channel) {
    var p = root.VSPaymentPackages.find(function (p) { return p.id === Number(id); });
    amount = p && p.amount_type === 1 ? p.sales_price : Number(amount);
    if (!p || !Number.isInteger(amount) || amount < 5 || amount > 2000 || !['limeng', 'paypal'].includes(channel)) throw Error('amount');
    return {amount: amount, package_id: p.id, payment_channel: channel};
  }
  // Emit shape/category information only; never pass server text or credentials to logs.
  function diagnostic(details) {
    if (root.console && root.console.info) root.console.info('[payment]', details);
  }
  function failure(details) {
    var error = Error('payment');
    details.error_code = details.fail_stage === 'transport' ? 'NETWORK' :
      details.http_status === 401 || details.http_status === 403 || details.api_status === 401 || details.api_status === 403 || details.message_category === 'authentication' ? 'AUTH' :
      details.fail_stage === 'checkout' ? 'VALIDATION' : 'UNKNOWN';
    error.paymentDiagnostics = details;
    return error;
  }
  function rawToken(token) { return typeof token === 'string' ? token.trim().replace(/^(?:Bearer\s+)+/i, '') : ''; }
  async function post(path, body, token) {
    var raw = rawToken(token), operation = path.split('/').pop();
    diagnostic({stage:'request', operation:operation,
      tokenLengthBucket: !raw ? 'empty' : raw.length < 64 ? 'short' : raw.length < 256 ? 'medium' : 'long',
      startsWithBearer: /^Bearer\s/i.test(token), headerUsesRawToken:false, headerUsesBearer:true});
    var r;
    try {
      r = await fetch('https://powertokens.ai/api' + path, {method: 'POST', credentials: 'omit', headers: {Authorization: 'Bearer ' + raw, 'Content-Type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(15000)});
    } catch (_) { diagnostic({stage:'transport', operation:operation, outcome:'network-cors-or-timeout'}); throw failure({fail_stage:'transport'}); }
    var details = {fail_stage:'response'};
    if (Number.isInteger(r.status) && r.status >= 100 && r.status <= 599) details.http_status = r.status;
    var data;
    try { data = await r.json(); } catch (_) { diagnostic({stage:'response', operation:operation, httpStatus:r.status, outcome:'invalid-json'}); throw failure(details); }
    if (!data || typeof data !== 'object') { diagnostic({stage:'response', operation:operation, httpStatus:r.status, outcome:'invalid-body'}); throw failure(details); }
    var msg = data.msg || data.message;
    details.message_category = typeof msg !== 'string' ? 'absent' : /token|unauthori|credential|登录|令牌/i.test(msg) ? 'authentication' : 'other-redacted';
    if (Number.isInteger(data.code) && data.code >= 0 && data.code <= 99999) details.api_status = data.code;
    diagnostic({stage:'response', operation:operation, httpStatus:r.status, code:typeof data.code === 'number' ? data.code : 'missing-or-nonnumeric',
      messageCategory: typeof msg !== 'string' ? 'absent' : /token|unauthori|credential|登录|令牌/i.test(msg) ? 'authentication' : 'other-redacted'});
    if (!r.ok || (path === '/v1/payment/create' ? data.code !== 200 : data.code !== undefined && data.code !== 200)) throw failure(details);
    return {body:data, diagnostics:details};
  }
  var pendingPrefix = 'vs-payment.pending.', donePrefix = 'vs-payment.done.';
  var retention = 48 * 60 * 60 * 1000, orders = Object.create(null);
  var observations = Object.create(null), attempts = Object.create(null);
  var recoveryOptions = {}, recoveryPrompt;
  function statusCheck(pending, result, details) {
    // Local order references stay in memory/storage; only enum buckets leave this module.
    var seen = observations[pending.order] || (observations[pending.order] = Object.create(null));
    var observation = result + ':' + ((details || {}).skip_reason || '');
    if (seen[observation]) return;
    seen[observation] = true;
    var n = attempts[pending.order] || 1, age = Date.now() - pending.created_at;
    notify('status_check', pending, Object.assign({result:result,
      attempt_bucket:n === 1 ? '1' : n <= 5 ? '2-5' : n <= 20 ? '6-20' : '21+',
      order_age_bucket:age < 300000 ? 'lt5m' : age < 1800000 ? '5-30m' : age < 7200000 ? '30m-2h' : age < 86400000 ? '2-24h' : '24-48h'
    }, details || {}));
  }
  function sessionState() {
    var O = root.VSOauth;
    return O && O.tokenState ? O.tokenState() : O && O.getAccessToken() ? 'valid' : 'none';
  }
  function syncRecoveryPrompt() {
    var doc = root.document;
    if (!doc || !doc.querySelector || !doc.body) return;
    var state = sessionState();
    var needed = state !== 'valid' && Object.keys(orders).some(function (id) {
      return state === 'expired' || orders[id].owner === ownerId();
    });
    if (!needed) { if (recoveryPrompt) recoveryPrompt.hidden = true; return; }
    if (!recoveryPrompt) {
      recoveryPrompt = doc.createElement('aside');
      recoveryPrompt.className = 'payment-recovery';
      recoveryPrompt.setAttribute('role', 'status');
      var text = doc.createElement('span'), button = doc.createElement('button');
      button.type = 'button'; button.className = 'payment-recovery-signin';
      button.onclick = function () { if (recoveryOptions.login) recoveryOptions.login(); };
      recoveryPrompt.appendChild(text); recoveryPrompt.appendChild(button);
      var header = doc.querySelector('.app-header');
      if (header) header.insertAdjacentElement('afterend', recoveryPrompt);
      else doc.body.appendChild(recoveryPrompt);
    }
    var lang = (doc.documentElement.lang || recoveryOptions.lang || 'en').split('-')[0];
    var copies = root.VSPaymentCopy || {}, copy = copies[lang] || copies.en || [];
    recoveryPrompt.children[0].textContent = copy[32] || 'Sign in to confirm your payment';
    recoveryPrompt.children[1].textContent = copy[33] || 'Sign in';
    recoveryPrompt.hidden = false;
  }
  function ownerId() {
    var profile = root.VSOauth && root.VSOauth.getProfile() || {};
    return profile.sub || profile.user_id || '';
  }
  function key(prefix, order) { return prefix + encodeURIComponent(order); }
  function remember() {
    if (!active) return;
    try { localStorage.setItem(key(pendingPrefix, active.order), JSON.stringify(active)); } catch (_) {}
  }
  function restore() {
    // Legacy session references may contain email owners; do not copy them.
    try { sessionStorage.removeItem('vs-payment'); } catch (_) {}
    try {
      Object.keys(localStorage).forEach(function (k) {
        if (k.indexOf(donePrefix) === 0) {
          if (Number(localStorage.getItem(k)) <= Date.now()) localStorage.removeItem(k);
          return;
        }
        if (k.indexOf(pendingPrefix) !== 0) return;
        var saved;
        try { saved = JSON.parse(localStorage.getItem(k)); } catch (_) {}
        if (!saved || !saved.order || !saved.owner || !Number.isFinite(saved.created_at) ||
            saved.created_at > Date.now() || Date.now() - saved.created_at >= retention ||
            localStorage.getItem(key(donePrefix, saved.order))) {
          localStorage.removeItem(k); return;
        }
        orders[saved.order] = saved;
      });
    } catch (_) {}
    Object.keys(orders).forEach(function (id) {
      var p = orders[id];
      if (Date.now() - p.created_at >= retention) {
        delete orders[id];
        try { localStorage.removeItem(key(pendingPrefix, id)); } catch (_) {}
      }
    });
    active = Object.keys(orders).map(function (id) { return orders[id]; })
      .filter(function (p) { return p.owner === ownerId(); })
      .sort(function (a, b) { return b.created_at - a.created_at; })[0] || null;
  }
  // Tell the app the balance may have changed (header chip, credit gates, chat gate).
  // Built-in English for the newest strings, so older copy stubs still render them.
  var COPY_FALLBACK = {27:'Go generate', 28:'Top-up successful', 29:'Current credits: {n}', 30:'Credits are on the way — this will refresh automatically.', 31:'Top up again'};
  var lastBaseline = null;
  function announceCredits() {
    try { if (root.dispatchEvent && root.CustomEvent) root.dispatchEvent(new root.CustomEvent('vs:credits-changed')); } catch (_) {}
  }
  // A paid order must refresh the profile (unless the credits-went-up inference just did), then
  // re-check a couple of times in case the credit lands a moment after the order flips to paid.
  async function refreshAfterSuccess(pending, token, alreadyFresh) {
    var O = root.VSOauth;
    function fresh() { return O && O.isLoggedIn() && O.getAccessToken() === token && ownerId() === pending.owner; }
    function raised() { return creditsInfo(pending).raised; }
    if (!alreadyFresh) { try { await O.refreshProfile(); } catch (_) {} }
    if (!fresh()) return;
    announceCredits();
    if (raised()) return;
    [3000, 8000].forEach(function (delay) {
      setTimeout(async function () {
        if (!fresh() || raised()) return;
        try { await O.refreshProfile(); } catch (_) {}
        if (fresh()) announceCredits();
      }, delay);
    });
  }
  // Balance known right now, and whether it rose above the order's baseline.
  function creditsInfo(pending) {
    var O = root.VSOauth, profile = O && O.getProfile && O.getProfile();
    var credits = profile && Number.isFinite(profile.credits) ? profile.credits : null;
    return {credits:credits, raised: !!pending && (!Number.isFinite(pending.baseline) || (credits !== null && credits > pending.baseline))};
  }
  function check() {
    // Serialize recovery across tabs where Web Locks is available.
    if (root.navigator && root.navigator.locks) {
      return root.navigator.locks.request('vs-payment-recovery', {ifAvailable:true}, function (lock) {
        if (lock) return checkOrders();
        timer = setTimeout(check, 4000);
      });
    }
    return checkOrders();
  }
  async function checkOrders() {
    if (busy) return;
    clearTimeout(timer);
    restore();
    var O = root.VSOauth;
    syncRecoveryPrompt();
    if (!O || !O.isLoggedIn() || !O.getAccessToken()) {
      Object.keys(orders).forEach(function (id) {
        statusCheck(orders[id], 'skipped', {skip_reason:sessionState() === 'expired' ? 'token_expired' : 'signed_out'});
      });
      if (Object.keys(orders).length) timer = setTimeout(check, 4000);
      return;
    }
    busy = true;
    try {
      var list = Object.keys(orders).map(function (id) { return orders[id]; });
      for (var pending of list) {
        attempts[pending.order] = (attempts[pending.order] || 0) + 1;
        if (pending.owner !== ownerId()) { statusCheck(pending, 'skipped', {skip_reason:'owner_mismatch'}); continue; }
        var token = O.getAccessToken();
        if (!O.isLoggedIn() || !token) break;
        var status, checkFailed = false;
        try {
          var response = await post('/finance/get-order-info', {order_no:pending.order}, token);
          var value = (response.body.data || response.body).status;
          if ([0, 1, 2, '0', '1', '2'].includes(value)) status = Number(value);
        } catch (error) {
          checkFailed = true;
          statusCheck(pending, 'error', {error_code:error.paymentDiagnostics && error.paymentDiagnostics.error_code || 'UNKNOWN'});
          if (error.paymentDiagnostics && error.paymentDiagnostics.error_code === 'AUTH') continue;
        }
        if (!O.isLoggedIn() || O.getAccessToken() !== token || ownerId() !== pending.owner) continue;
        var outcome = status === 1 ? 'success' : status === 2 ? 'cancelled' : null, inferred = false;
        if (!outcome) {
          try {
            var refreshed = await O.refreshProfile();
            var info = refreshed && typeof refreshed === 'object' ? refreshed : O.getProfile();
            if (refreshed && Number.isFinite(pending.baseline) && info && Number.isFinite(info.credits) && info.credits > pending.baseline) { outcome = 'success'; inferred = true; }
          } catch (_) {}
        }
        if (!O.isLoggedIn() || O.getAccessToken() !== token || ownerId() !== pending.owner || Date.now() - pending.created_at >= retention) continue;
        if (outcome) {
          if (outcome === 'success') { lastBaseline = pending.baseline; await refreshAfterSuccess(pending, token, inferred); }
          var completed = false;
          try {
            completed = !!localStorage.getItem(key(donePrefix, pending.order));
            localStorage.setItem(key(donePrefix, pending.order), String(pending.created_at + retention));
          } catch (_) {}
          if (!completed) {
            statusCheck(pending, outcome === 'success' ? 'paid' : 'failed');
            notify(outcome, pending);
            try { if (root.VSAnalytics && root.VSAnalytics.flush) root.VSAnalytics.flush(); } catch (_) {}
          }
          delete orders[pending.order];
          try { localStorage.removeItem(key(pendingPrefix, pending.order)); } catch (_) {}
          active = null;
          update(outcome);
        } else if (!checkFailed) { statusCheck(pending, status === 0 ? 'pending' : 'other'); }
      }
    } catch (_) { /* Recovery remains available after transient failures. */ }
    finally {
      busy = false;
      restore();
      update();
      syncRecoveryPrompt();
      if (active) timer = setTimeout(check, 4000);
    }
  }
  function resume() { check(); }
  if (root.addEventListener) {
    root.addEventListener('pageshow', resume);
    root.addEventListener('focus', resume);
    if (root.document && root.document.addEventListener) root.document.addEventListener('visibilitychange', function () {
      if (!root.document.hidden) resume();
    });
    root.addEventListener('load', resume);
  }
  // UI keys are distinct from official package ids.
  var uiCards = [
    {key:'preset-5', packageId:35, amount:5, credits:5000, recommended:true},
    {key:'22', packageId:22},
    {key:'23', packageId:23},
    {key:'custom', packageId:33, custom:true}
  ];
  var intentKey = 'vsw.topup_intent', intentTTL = 15 * 60 * 1000;
  function clearIntent() { try { localStorage.removeItem(intentKey); } catch (_) {} }
  function readIntent() {
    try {
      var value = JSON.parse(localStorage.getItem(intentKey));
      if (!value) { clearIntent(); return null; }
      if (!Number.isFinite(value.at) || value.at > Date.now() || Date.now() - value.at > intentTTL ||
          !['limeng', 'paypal'].includes(value.channel) || !uiCards.some(function (card) { return card.key === value.selection; }) ||
          (value.selection === 'custom' && (!Number.isInteger(value.custom_amount) || value.custom_amount < 5 || value.custom_amount > 2000))) { clearIntent(); return null; }
      return {selection:value.selection, channel:value.channel, customAmount:value.custom_amount};
    } catch (_) { clearIntent(); return null; }
  }
  function resumeIntent(options) {
    recoveryOptions = options || {};
    resume();
    var intent = readIntent();
    if (!intent || !root.VSOauth || !root.VSOauth.isLoggedIn()) return;
    clearIntent();
    show(Object.assign({}, options, {preselect:intent}));
  }
  function show(options) {
    var O = root.VSOauth;
    if (dialog && dialog.open) return;
    var token = O.getAccessToken(), c = root.VSPaymentCopy[options.lang] || root.VSPaymentCopy.en;
    restore();
    dialog = document.createElement('dialog'); dialog.className = 'payment-picker';
    function el(tag, text, parent) { var n = document.createElement(tag); if (text) n.textContent = text; (parent || dialog).appendChild(n); return n; }
    el('h2', 'Video Studio · ' + c[0]);
    function copyOr(i) { var en = (root.VSPaymentCopy || {}).en; return typeof c[i] === 'string' ? c[i] : (en && typeof en[i] === 'string' ? en[i] : COPY_FALLBACK[i] || null); }
    var shortfall = Number(options.shortfall), needTpl = copyOr(26), needLine = null;
    if (needTpl && needTpl.indexOf('{n}') >= 0 && Number.isFinite(shortfall) && shortfall > 0) {
      needLine = el('p', needTpl.replace('{n}', Math.ceil(shortfall).toLocaleString()));
      needLine.className = 'payment-need';
    }
    var close = el('button', '×'); close.className = 'payment-close'; close.setAttribute('aria-label', c[8]); close.onclick = function () { dialog.close(); };
    var select = {value: options.suggestedAmount === 20 ? '22' : options.suggestedAmount === 50 ? '23' : 'preset-5'}, channel = {value: 'limeng'};
    var cards = el('div'); cards.className = 'payment-packages';
    var packageButtons = [];
    uiCards.forEach(function (card) {
      var p = root.VSPaymentPackages.find(function (p) { return p.id === card.packageId; });
      var b = el('button', '', cards); b.type = 'button'; b.className = 'payment-card'; b.setAttribute('data-package', p.id); b.setAttribute('data-selection', card.key);
      if (card.recommended) { var badge = el('span', c[1], b); badge.className = 'payment-badge'; }
      var price = el('strong', card.custom ? c[16] : '$' + (card.amount || p.sales_price), b);
      price.className = 'payment-price';
      var estCopy = root.VSPaymentCopy || {};
      function copyAt(i) { return typeof c[i] === 'string' ? c[i] : (estCopy.en && typeof estCopy.en[i] === 'string' ? estCopy.en[i] : null); }
      if (card.custom) {
        price.className += ' payment-price-custom';
        el('span', copyAt(24) || c[2], b).className = 'payment-custom-range';
      } else {
        var creditsLine = el('span', (card.credits || p.credits_amount).toLocaleString(), b); creditsLine.className = 'payment-credits';
        el('span', c[15], creditsLine).className = 'payment-credits-label';
        var chipTpl = copyAt(23);
        var estCredits = Number(card.credits || p.credits_amount);
        if (chipTpl && chipTpl.indexOf('{n}') >= 0 && estCredits > 0) {
          el('span', chipTpl.replace('{n}', String(Math.floor(estCredits / 155))), b).className = 'payment-video-estimate';
        }
      }
      packageButtons.push({button:b, id:card.key});
      b.onclick = function () { select.value = card.key; resetDone(); updateSelection(); notify('package_select', {package_id:card.packageId}, {selection:({'22':'preset-20','23':'preset-50'}[card.key] || card.key)}); };
    });
    var custom = el('label'); custom.className = 'payment-custom';
    el('span', c[2], custom);
    var amount = el('input', '', custom); amount.type = 'number'; amount.min = 5; amount.max = 2000; amount.step = 1; amount.value = 5; amount.setAttribute('aria-label', c[2]);
    var estimate = el('span', '', custom);
    amount.oninput = function () { estimate.textContent = '$' + amount.value + ' · ' + (Number(amount.value) * 1000).toLocaleString() + ' ' + c[15]; }; amount.oninput();
    var methods = el('div'); methods.className = 'payment-methods';
    var methodButtons = [];
    ['limeng','paypal'].forEach(function (v, i) {
      var b = el('label', '', methods); b.className = 'payment-method';
      var radio = el('input', '', b); radio.type = 'radio'; radio.name = 'payment-channel'; radio.value = v; radio.setAttribute('data-channel', v);
      var ns = 'http://www.w3.org/2000/svg';
      var icon = document.createElementNS(ns, 'svg');
      icon.setAttribute('class', 'payment-icon');
      icon.setAttribute('viewBox', '0 0 32 24');
      icon.setAttribute('width', '32'); icon.setAttribute('height', '24');
      icon.setAttribute('aria-hidden', 'true'); icon.setAttribute('focusable', 'false');
      function shape(tag, attrs) {
        var node = document.createElementNS(ns, tag);
        Object.keys(attrs).forEach(function (key) { node.setAttribute(key, attrs[key]); });
        icon.appendChild(node);
      }
      if (i) {
        // Filled, slanted P silhouettes; the rear mark sits down and right.
        shape('path', {fill:'#009CDE', d:'M16 6H24C31 6 29 18 21 18H18L17 23H11Z'});
        shape('path', {fill:'#003087', d:'M10 1H19C29 1 27 14 18 14H14L12 21H6Z'});
      } else {
        shape('rect', {x:1, y:2, width:30, height:20, rx:3, fill:'none', stroke:'#267d70', 'stroke-width':2});
        shape('path', {d:'M2 7H30V11H2Z', fill:'#267d70'});
        shape('rect', {x:6, y:14, width:6, height:5, rx:1, fill:'#267d70'});
        shape('path', {d:'M17 18H25', stroke:'#267d70', 'stroke-width':2, 'stroke-linecap':'round'});
      }
      b.appendChild(icon);
      el('span', c[3+i], b); methodButtons.push({button:radio, id:v});
      radio.onclick = function () { channel.value = v; updateSelection(); notify('channel_select', {channel:v}); };
    });
    function updateSelection() {
      packageButtons.forEach(function (x) { x.button.setAttribute('aria-pressed', String(x.id === select.value)); });
      methodButtons.forEach(function (x) { x.button.checked = x.id === channel.value; });
      custom.hidden = select.value !== 'custom';
    }
    var preselect = options.preselect;
    if (preselect && uiCards.some(function (card) { return card.key === preselect.selection; }) &&
        ['limeng', 'paypal'].includes(preselect.channel) &&
        (preselect.selection !== 'custom' || (Number.isInteger(preselect.customAmount) && preselect.customAmount >= 5 && preselect.customAmount <= 2000))) {
      select.value = preselect.selection; channel.value = preselect.channel;
      if (select.value === 'custom') { amount.value = preselect.customAmount; amount.oninput(); }
    }
    clearIntent();
    updateSelection();
    // UI-only: "Cancel / choose again" hides the wait for this order. The order stays tracked, so a late payment still lands.
    var dismissedOrder = null;
    function waiting() { return !!(active && active.order !== dismissedOrder); }
    var message = el('p', active ? c[6] : ''); message.className = 'payment-status'; message.setAttribute('role','status');
    var buy = el('button', c[5]); buy.className = 'payment-buy'; buy.hidden = false; buy.disabled = !!active;
    // After a successful payment the primary action is to go back and generate.
    var done = false;
    var success = el('div'); success.className = 'payment-success'; success.hidden = true;
    success.setAttribute('role', 'status');
    var checkIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    checkIcon.setAttribute('class', 'payment-success-icon'); checkIcon.setAttribute('viewBox', '0 0 64 64');
    checkIcon.setAttribute('width', '64'); checkIcon.setAttribute('height', '64'); checkIcon.setAttribute('aria-hidden', 'true'); checkIcon.setAttribute('focusable', 'false');
    var circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', '32'); circle.setAttribute('cy', '32'); circle.setAttribute('r', '30'); circle.setAttribute('class', 'payment-success-circle');
    var tick = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    tick.setAttribute('d', 'M19 33.5 28 42 45 23.5'); tick.setAttribute('class', 'payment-success-tick');
    checkIcon.appendChild(circle); checkIcon.appendChild(tick); success.appendChild(checkIcon);
    var successTitle = el('h3', copyOr(28) || '', success); successTitle.className = 'payment-success-title';
    var successBalance = el('p', '', success); successBalance.className = 'payment-success-balance';
    function paintBalance() {
      var info = creditsInfo({baseline: lastBaseline});
      var tpl = copyOr(29), pendingText = copyOr(30);
      if (info.raised && info.credits !== null && tpl && tpl.indexOf('{n}') >= 0) {
        successBalance.textContent = tpl.replace('{n}', info.credits.toLocaleString());
        if (successBalance.classList) successBalance.classList.remove('is-pending');
      } else {
        successBalance.textContent = pendingText || '';
        if (successBalance.classList) successBalance.classList.add('is-pending');
      }
    }
    function syncSuccess() {
      var on = done && notice.hidden;
      success.hidden = !on;
      if (dialog.classList) dialog.classList.toggle('is-success', on);
      if (on) paintBalance();
    }
    var go = el('button', copyOr(27) || '', success); go.type = 'button'; go.className = 'payment-go'; go.hidden = false;
    var again = el('button', copyOr(31) || '', success); again.type = 'button'; again.className = 'payment-again';
    again.onclick = function () { resetDone(); };
    go.onclick = function () { dialog.close(); if (typeof options.onGenerate === 'function') options.onGenerate(); };
    function resetDone() { if (!done) return; done = false; if (message.textContent === c[9]) message.textContent = ''; syncWaiting(); }
    var wait = el('div'); wait.className = 'payment-waiting'; wait.hidden = true;
    var manual = el('button', c[7], wait); manual.type = 'button'; manual.className = 'payment-check';
    var reopen = el('a', c[22], wait); reopen.className = 'payment-reopen'; reopen.target = '_blank'; reopen.rel = 'noopener'; reopen.hidden = true;
    var cancel = el('button', c[21], wait); cancel.type = 'button'; cancel.className = 'payment-cancel';
    var notice = el('div'); notice.className = 'payment-auth-notice'; notice.hidden = true;
    notice.setAttribute('role', 'status');
    var noticeText = el('p', '', notice);
    var confirm = el('button', '', notice); confirm.type = 'button'; confirm.className = 'payment-confirm';
    function reconfirm() {
      var returning = !!O.getProfile();
      try { if (root.VSAnalytics) root.VSAnalytics.track('payment_reconfirm_shown', {reason: returning ? 'resume' : 'signin'}); } catch (_) {}
      noticeText.textContent = c[returning ? 17 : 19];
      confirm.textContent = c[returning ? 18 : 20]; buy.hidden = true; notice.hidden = false; wait.hidden = true;
    }
    confirm.onclick = function () {
      var intent = {selection:select.value, channel:channel.value, at:Date.now()};
      if (select.value === 'custom') {
        var value = Number(amount.value);
        if (!Number.isInteger(value) || value < 5 || value > 2000) { message.textContent = c[12]; return; }
        intent.custom_amount = value;
      }
      try { localStorage.setItem(intentKey, JSON.stringify(intent)); } catch (_) {}
      try { if (root.VSAnalytics) root.VSAnalytics.track('payment_reconfirm_continue', {}); } catch (_) {}
      options.login();
    };
    var links = el('div'); links.className = 'payment-links';
    var history = el('a', c[13], links); history.href = 'https://powertokens.ai/billing'; history.target = '_blank'; history.rel = 'noopener';
    var noteCopy = root.VSPaymentCopy || {};
    var noteText = typeof c[25] === 'string' ? c[25] : (noteCopy.en && typeof noteCopy.en[25] === 'string' ? noteCopy.en[25] : null);
    if (noteText) el('p', noteText, links).className = 'payment-video-note';
    function syncWaiting() {
      syncSuccess();
      var on = waiting() && notice.hidden;
      wait.hidden = !on;
      buy.hidden = on || !notice.hidden || done;
      buy.disabled = on;
      if (!on) reopen.hidden = true;
    }
    update = function (outcome) {
      if (outcome) done = outcome === 'success';
      if (outcome === 'success' && needLine) needLine.hidden = true;
      if (outcome) message.textContent = outcome === 'success' ? '' : c[10];
      if (outcome && message.classList) message.classList.toggle('is-error', outcome === 'cancelled');
      if (!outcome && !waiting() && message.textContent === c[6]) message.textContent = '';
      else if (!waiting() && message.textContent === c[6]) message.textContent = '';
      syncWaiting();
      if (outcome === 'success') options.refresh();
    };
    manual.onclick = function () { clearTimeout(timer); check(); };
    cancel.onclick = function () {
      if (active) dismissedOrder = active.order;
      message.textContent = '';
      syncWaiting();
    };
    buy.onclick = async function () {
      if (busy || waiting()) return;
      if (!O.isLoggedIn() || !O.getAccessToken()) { reconfirm(); return; }
      token = O.getAccessToken();
      var body;
      try { var card = uiCards.find(function (card) { return card.key === select.value; }); body = payload(card.packageId, card.custom ? amount.value : card.amount, channel.value); } catch (_) { message.textContent = c[12]; return; }
      // Reserve a tab synchronously so mobile popup blockers allow checkout.
      var checkout = window.open('about:blank', '_blank'); if (checkout) checkout.opener = null;
      busy = true; buy.disabled = true;
      var checkoutBaseline = (O.getProfile() || {}).credits, checkoutOwner = ownerId();
      var funnel = {package_id: body.package_id, channel: body.payment_channel};
      notify('start', funnel);
      try {
        var response = await post('/v1/payment/create', body, token), result = response.body, data = result.data || {};
        var passed = validRedirect(data.redirectUrl), redirectShape = {stage:'redirect', protocol:'invalid', hostname:'invalid', passed:passed};
        // Only known hosts are logged: an untrusted hostname could itself contain secrets.
        try { var redirect = new URL(data.redirectUrl); redirectShape.protocol = ['https:', 'http:'].includes(redirect.protocol) ? redirect.protocol : 'other'; redirectShape.hostname = redirectHosts.includes(redirect.hostname) ? redirect.hostname : 'unlisted'; } catch (_) {}
        diagnostic(redirectShape);
        diagnostic({stage:'checkout', hasOrderNumber:!!data.orderNo, acceptedCode:result.code === 200});
        if (!data.orderNo || !passed) throw failure(Object.assign({}, response.diagnostics, {fail_stage:'checkout', has_payment_ref:!!data.orderNo, redirect_ok:passed, redirect_protocol:redirectShape.protocol.replace(':',''), redirect_host:redirectShape.hostname}));
        active = {owner:checkoutOwner, order: data.orderNo, baseline: checkoutBaseline, package_id:body.package_id, channel:body.payment_channel, created_at:Date.now()};
        orders[active.order] = active;
        remember();
        message.textContent = c[6]; if (message.classList) message.classList.remove('is-error');
        // Only offer a link when the browser blocked the new tab; otherwise checkout is already open.
        if (checkout) checkout.location.replace(data.redirectUrl);
        else { reopen.href = data.redirectUrl; reopen.hidden = false; }
        syncWaiting();
        if (!checkout) reopen.hidden = false;
        notify('checkout_opened', funnel);
        timer = setTimeout(check, 2500);
      } catch (error) { notify('failed', funnel, error.paymentDiagnostics || {error_code:'UNKNOWN'}); if (checkout) checkout.close(); if (error.paymentDiagnostics && error.paymentDiagnostics.error_code === 'AUTH') reconfirm(); else { message.textContent = c[11]; if (message.classList) message.classList.add('is-error'); } buy.disabled = false; }
      finally { busy = false; }
    };
    function onCreditsChanged() { if (!success.hidden) paintBalance(); }
    if (root.addEventListener) root.addEventListener('vs:credits-changed', onCreditsChanged);
    dialog.addEventListener('close', function () { try { root.removeEventListener('vs:credits-changed', onCreditsChanged); } catch (_) {} clearIntent(); notify('dialog_closed', {}, {pending_checkout:!!active}); dialog.remove(); });
    document.body.appendChild(dialog); dialog.showModal();
    // Signed out: say so up front instead of after Buy; the picked package is kept through sign-in.
    if (!O.isLoggedIn() || !O.getAccessToken()) reconfirm();
    syncWaiting();
    if (active) check();
  }
  root.VSPayment = {show:show, resumeIntent:resumeIntent, resume:resume, refreshPrompt:syncRecoveryPrompt, payload:payload, validRedirect:validRedirect};
})(globalThis);
