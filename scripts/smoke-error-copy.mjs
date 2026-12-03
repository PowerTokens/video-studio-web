// Offline assertions: 402/401 user-facing copy is plain and consistent in all 6 packs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const langs = ['zh', 'en', 'es', 'ja', 'ko', 'pt'];
const expectedQuota = {
  zh: '积分不够了，充值后可以继续',
  en: 'Credits are insufficient. Top up to continue.',
  es: 'No hay créditos suficientes. Recarga para continuar.',
  ja: 'クレジットが足りません。チャージすると続けられます。',
  ko: '크레딧이 부족합니다. 충전하면 계속할 수 있습니다.',
  pt: 'Os créditos são insuficientes. Recarregue para continuar.',
};
const expectedAuth = {
  zh: '登录已过期，请重新登录',
  en: 'Your sign-in has expired. Please sign in again.',
  es: 'Tu sesión ha caducado. Vuelve a iniciar sesión.',
  ja: 'ログインの有効期限が切れました。再ログインしてください。',
  ko: '로그인이 만료되었습니다. 다시 로그인해 주세요.',
  pt: 'Sua sesión expirou. Entre novamente.',
};
// typo check - pt auth is "Sua sessão expirou"
expectedAuth.pt = 'Sua sessão expirou. Entre novamente.';

function value(src, key) {
  const m = src.match(new RegExp(key + ':\\s*([\'"])(.*?)\\1'));
  assert.ok(m, 'missing ' + key);
  return m[2];
}

for (const lang of langs) {
  const src = readFileSync(join(rootDir, 'js/lang', lang + '.js'), 'utf8');
  assert.equal(value(src, 'err_quota'), expectedQuota[lang], lang + ' err_quota');
  assert.equal(value(src, 'chat_flash_free_down'), expectedQuota[lang], lang + ' chat_flash_free_down');
  assert.equal(value(src, 'err_auth'), expectedAuth[lang], lang + ' err_auth');
  const authSlice = src.split('err_auth')[1].slice(0, 160);
  assert.doesNotMatch(authSlice, /Account → Advanced|账号 → 高级|アカウント →|계정 →|Cuenta →|Conta →/);
  assert.doesNotMatch(value(src, 'err_quota') + value(src, 'chat_flash_free_down') + value(src, 'err_auth'),
    /could not connect just now|没连上|invalid api key|HTTP 401/);
  // out-of-scope help text may still mention Advanced
  assert.match(src, /need_key:/);
}

const app = readFileSync(join(rootDir, 'js/app.js'), 'utf8');
assert.match(app, /if \(e === 'AUTH' \|\| e === 'query_auth'\) return t\('err_auth'\);/);
assert.match(app, /if \(e === 'QUOTA'\) return t\('err_quota'\);/);
assert.doesNotMatch(app, /if \(e === 'AUTH'\) return t\('err_auth'\) \+ detail;/);

const chat = readFileSync(join(rootDir, 'js/chat-pilot.js'), 'utf8');
assert.match(chat, /t\('err_auth'\)/);
assert.match(chat, /t\('err_quota'\)/);
assert.doesNotMatch(chat, /textModelIsFree\(opts\.model\) && isBillingQuotaFailure/);

console.log('smoke-error-copy ok');
