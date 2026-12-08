/**
 * Chat gate (sign-in / credits) before Send. Derived from smoke-chat-credits.
 * Old header: Plan-card credit tip: free glm-4.7-flash must not surface a video estimateCost
 * shortfall. Paid text fallbacks may still show that soft note. Generate keeps
 * its own gate (syncGenerateAvailability / submitGen) — asserted from source.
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

// 2. Signed in with a balance below the cheapest video: top-up banner, Send blocked before any request.
loggedIn = true; credits = 4;
pilot.renderGate();
assert.equal(gate.hidden, false);
assert.equal(gateText.textContent, 'chat_gate_credits');
assert.equal(gateBtn.textContent, 'topup_btn');
byId['chat-send'].click();
assert.equal(apiCalls, 0, 'no request when credits are known to be too low');
assert.equal(input.value, 'A cat jumping onto a sofa', 'draft kept on credit gate');
gateBtn.click();
assert.equal(payments, 1, 'banner opens the in-app top-up');

// 3. Enough credits: banner hidden, request goes out; a server 402 shows only Add credits and raises the banner.
credits = 100000;
pilot.renderGate();
assert.equal(gate.hidden, true);
byId['chat-send'].click();
await new Promise(r => setTimeout(r, 900));
assert.ok(apiCalls >= 1);
const mount = byId['chat-plan-mount'];
assert.ok(findButton(mount, 'topup_btn'));
for (const label of ['chat_retry', 'chat_use_draft', 'chat_goto_classic']) assert.equal(findButton(mount, label), null, label + ' hidden');
assert.equal(gate.hidden, false, 'quota refusal raises the banner');
assert.ok(textsOf(byId['chat-thread']).includes('A cat jumping onto a sofa'), 'sent message stays visible');
credits = 105000;
pilot.renderGate();
assert.equal(gate.hidden, true, 'banner clears once credits go up');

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
console.log('smoke-chat-gate: signed-out banner, low-credit pre-check, quota-only actions, pending example passed');
