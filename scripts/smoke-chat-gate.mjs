/**
 * Chat gate (sign-in / credits) before Send. Derived from smoke-chat-credits.
 * All balances use deepseek-flash only, including busy retries and quota refusals.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

function makeNode(tag) {
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    className: '',
    id: '',
    textContent: '',
    hidden: false,
    type: '',
    value: '',
    children: [],
    parentNode: null,
    attrs: {},
    style: {},
    _listeners: {},
    classList: {
      toggle() {},
      add() {},
      remove() {}
    },
    appendChild(child) {
      node.children.push(child);
      child.parentNode = node;
      return child;
    },
    removeChild(child) {
      node.children = node.children.filter((c) => c !== child);
      child.parentNode = null;
    },
    setAttribute(key, value) { node.attrs[key] = String(value); },
    getAttribute(key) { return Object.prototype.hasOwnProperty.call(node.attrs, key) ? node.attrs[key] : null; },
    removeAttribute(key) { delete node.attrs[key]; },
    addEventListener(type, fn) {
      (node._listeners[type] = node._listeners[type] || []).push(fn);
    },
    removeEventListener() {},
    click() {
      (node._listeners.click || []).forEach((fn) => fn({ preventDefault() {} }));
    },
    querySelector(sel) { return query(node, sel); },
    focus() {},
    select() {},
    scrollIntoView() {},
    remove() { if (node.parentNode) node.parentNode.removeChild(node); }
  };
  Object.defineProperty(node, 'innerHTML', {
    get() { return node._html || ''; },
    set(value) {
      node._html = value;
      if (value === '') node.children = [];
    }
  });
  return node;
}

function matches(node, sel) {
  if (sel === '[data-soft-credits]') return node.attrs['data-soft-credits'] != null;
  if (sel.charAt(0) === '.') return String(node.className || '').split(/\s+/).indexOf(sel.slice(1)) >= 0;
  if (sel.charAt(0) === '#') return node.id === sel.slice(1);
  return false;
}

function query(node, sel) {
  const kids = node.children || [];
  for (let i = 0; i < kids.length; i++) {
    if (matches(kids[i], sel)) return kids[i];
    const hit = query(kids[i], sel);
    if (hit) return hit;
  }
  return null;
}

function walk(node, visit) {
  visit(node);
  (node.children || []).forEach((child) => walk(child, visit));
}

function createDocument() {
  const byId = {};
  function register(id, tag) {
    const node = makeNode(tag || 'div');
    node.id = id;
    byId[id] = node;
    return node;
  }
  ['chat-gate', 'chat-gate-text', 'chat-gate-btn', 'chat-plan-mount', 'chat-thread', 'chat-input', 'chat-send', 'chat-status', 'chat-examples', 'chat-reset', 'chat-pilot-entry', 'chat-pilot-entry-wrap', 'chat-example-chips', 'panel-chat'].forEach((id) => register(id));
  const body = makeNode('body');
  const doc = {
    body,
    getElementById(id) { return byId[id] || null; },
    createElement: makeNode,
    querySelector(sel) {
      if (sel === '.chat-scroll') return null;
      return query(body, sel);
    },
    execCommand() { return false; }
  };
  return { doc, byId };
}

function loadChatPilot(doc) {
  const sandbox = {
    console: { info() {}, warn() {}, error() {}, log() {} },
    setTimeout,
    clearTimeout,
    Promise,
    URLSearchParams,
    document: doc,
    location: { search: '', hash: '' },
    navigator: { clipboard: null },
    sessionStorage: { _d: {}, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  createContext(sandbox);
  runInContext(readFileSync(join(rootDir, 'js/models.js'), 'utf8'), sandbox);
  runInContext(readFileSync(join(rootDir, 'js/chat-pilot.js'), 'utf8').replace('  root.VSChatPilot = {', '  root.__testChat = { runFlash: runFlash, showError: showError, seed: function () { messages = [{role: \'user\', content: \'A cat in a garden\'}]; } }; root.VSChatPilot = {'), sandbox, { filename: 'js/chat-pilot.js' });
  return sandbox;
}

function textsOf(node) {
  const out = [];
  walk(node, (n) => { if (n.textContent) out.push(n.textContent); });
  return out.join('\n');
}

function findButton(mount, label) {
  let found = null;
  walk(mount, (n) => {
    if (n.tagName === 'BUTTON' && n.textContent === label) found = n;
  });
  return found;
}


const { doc, byId } = createDocument();
const sandbox = loadChatPilot(doc);
const pilot = sandbox.VSChatPilot;
let apiCalls = 0, payments = 0, logins = 0;
sandbox.VSApi = {
  api() { apiCalls++; return Promise.resolve({ code: 402, body: { error: { code: 'insufficient_user_quota', message: 'FAKE' } } }); },
  apiChatStream() { apiCalls++; return Promise.resolve({ code: 402, body: { error: { code: 'insufficient_user_quota', message: 'FAKE' } } }); },
  store: { get(k, d) { return d; }, set() {}, remove() {} }
};
let loggedIn = false, credits = null;
const deps = {
  t(key) { return key; }, getLang() { return 'en'; }, getKey() { return 'fake-key'; },
  isLoggedIn() { return loggedIn; }, getCredits() { return credits; },
  promptLogin() { logins++; }, openPayment() { payments++; }, toast() {}, copyText() { return Promise.resolve(); }
};
const gate = byId['chat-gate'], gateText = byId['chat-gate-text'], gateBtn = byId['chat-gate-btn'], input = byId['chat-input'];

// 1. Signed out: banner up front; Send keeps the text and never calls the API.
pilot.init(deps);
assert.equal(gate.hidden, false, 'signed-out banner visible on open');
assert.equal(gateText.textContent, 'chat_gate_signin');
assert.equal(gateBtn.textContent, 'chat_login_confirm');
input.value = 'A cat jumping onto a sofa';
byId['chat-send'].click();
assert.equal(input.value, 'A cat jumping onto a sofa', 'draft kept');
assert.equal(apiCalls, 0);
gateBtn.click();
assert.equal(logins, 1, 'banner button starts sign-in');

// 2. Signed in with a low balance: no credit banner, Send still chats (single model).
loggedIn = true; credits = 4;
pilot.renderGate();
assert.equal(gate.hidden, true, 'low credits never show a chat credit banner');
let modelsCalled = [], reply = { code: 429, body: { error: { message: 'overloaded FAKE' } } };
const record = (...args) => { const body = args.find(a => a && typeof a === "object" && a.model); modelsCalled.push(body && body.model); apiCalls++; return Promise.resolve(reply); };
sandbox.VSApi.api = record; sandbox.VSApi.apiChatStream = record;
const t0 = Date.now();
byId['chat-send'].click();
await new Promise(r => setTimeout(r, 1600));
const elapsed = Date.now() - t0;
assert.ok(modelsCalled.length >= 1, 'low-credit signed-in Send reaches the deepseek chat model');
assert.ok(modelsCalled.every(m => m === 'deepseek-flash'), 'no paid fallback model when credits are low: ' + modelsCalled.join(','));
assert.ok(modelsCalled.length <= 2, 'at most one short retry on the single model');
assert.ok(elapsed < 2500, 'busy reply is fast');
const thread = byId['chat-thread'], mount = byId['chat-plan-mount'];
assert.ok(textsOf(thread).includes('chat_free_busy'), 'friendly single-model busy message');
assert.ok(findButton(mount, 'chat_retry_short'), 'Retry button on busy');
assert.ok(textsOf(thread).includes('A cat jumping onto a sofa'), 'sent message stays visible');
assert.equal(input.value, 'A cat jumping onto a sofa', 'text goes back to the composer');
const classicBusy = findButton(mount, 'chat_goto_classic');
assert.ok(classicBusy && classicBusy.hidden, 'Classic Generate (video step) gives way when credits are short');
console.log('low-credit chat: sent to single model only, models=' + modelsCalled.join(',') + ', elapsed<2.5s');

// 3. Retry after busy stays on the single model and uses the same turn (no duplicate user bubble).
modelsCalled = []; reply = { code: 200, body: {}, content: JSON.stringify({ assistant_message: 'Sure, a cat.', ready: false, plan: null }) };
const rb = findButton(mount, 'chat_retry_short'); assert.ok(rb, 'Retry button present'); rb.click();
await new Promise(r => setTimeout(r, 1500));
assert.deepEqual(modelsCalled, ['deepseek-flash']);
assert.equal(input.value, '', 'restored text cleared once it is retried');
assert.equal(textsOf(thread).split('A cat jumping onto a sofa').length - 1, 1, 'no duplicate user bubble');

// 4. Sufficient and unknown balances use the same model and retry policy.
credits = 100000; modelsCalled = []; reply = { code: 429, body: { error: { message: 'overloaded FAKE' } } };
input.value = 'A dog on the beach';
byId['chat-send'].click();
await new Promise(r => setTimeout(r, 2600));
assert.deepEqual(modelsCalled, ['deepseek-flash', 'deepseek-flash'], 'sufficient balance keeps the single-model retry policy');
credits = null; modelsCalled = [];
input.value = 'A fox in snow'; byId['chat-send'].click();
await new Promise(r => setTimeout(r, 1600));
assert.deepEqual(modelsCalled, ['deepseek-flash', 'deepseek-flash'], 'unknown balance keeps the single-model retry policy');

// 5. A low-balance 402 from the server still shows Add credits.
credits = 4;
modelsCalled = []; reply = { code: 402, body: { error: { code: 'insufficient_user_quota', message: 'FAKE' } } };
input.value = 'A bird';
byId['chat-send'].click();
await new Promise(r => setTimeout(r, 1600));
assert.deepEqual(modelsCalled, ['deepseek-flash'], 'quota does not retry or fall back');
assert.ok(textsOf(thread).includes('err_quota'));
assert.ok(findButton(mount, 'topup_btn'), 'top-up CTA on 402');
assert.ok(findButton(mount, 'chat_retry'), 'Retry stays on 402');
console.log('busy retry, balance-independent routing and 402 top-up passed');

// 4. Example tapped while signed out is shown after sign-in, without pasting its prompt into the composer.
loggedIn = false; credits = null; input.value = '';
pilot.resetConversation();
let chip = null;
walk(byId['chat-thread'], n => { if (!chip && n.className === 'chat-example-chip') chip = n; });
assert.ok(chip, 'example chip rendered');
chip.click();
assert.equal(input.value, '', 'composer stays empty');
assert.equal(sandbox.sessionStorage.getItem('vsw.chat.pendingExample'), chip.getAttribute('data-example'));
loggedIn = true; credits = 100000;
pilot.init(deps);
assert.equal(sandbox.sessionStorage.getItem('vsw.chat.pendingExample'), null, 'pending example consumed');
assert.ok(textsOf(byId['chat-thread']).includes('example_' + chip.getAttribute('data-example') + '_label'), 'tapped example is posted after sign-in');
console.log('smoke-chat-gate: signed-out banner, low-credit chat not blocked, single-model busy, pending example passed');
