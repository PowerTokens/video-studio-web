/** Desktop bottom CTA: OS detection picks the primary download; the other OS is a small link. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const ctx = vm.createContext({ console, setTimeout, clearTimeout, navigator: {}, URLSearchParams });
ctx.globalThis = ctx; ctx.self = ctx; ctx.window = ctx; ctx.__vswPwaSkipAuto = true;
vm.runInContext(fs.readFileSync('js/pwa-install.js', 'utf8'), ctx);
const P = ctx.VSWPwaInstall;
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const WIN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
assert.equal(P.desktopOs({ userAgentData: { platform: 'macOS' }, userAgent: WIN_UA }), 'mac', 'Client Hints platform wins');
assert.equal(P.desktopOs({ userAgentData: { platform: 'Windows' }, userAgent: MAC_UA }), 'windows');
assert.equal(P.desktopOs({ userAgent: MAC_UA }), 'mac', 'UA fallback');
assert.equal(P.desktopOs({ userAgent: WIN_UA }), 'windows');
assert.equal(P.desktopOs({ userAgent: LINUX_UA }), 'other');
assert.equal(P.desktopOs({ userAgentData: { platform: 'Linux' }, userAgent: LINUX_UA }), 'other');
assert.equal(P.desktopOs({ userAgent: IPHONE_UA }), 'other', 'iPhone is not a Mac desktop');
assert.equal(P.desktopOs({}), 'other');

const html = fs.readFileSync('index.html', 'utf8');
const cta = html.slice(html.indexOf('id="web-bottom-cta"'), html.indexOf('</aside>', html.indexOf('id="web-bottom-cta"')));
assert.match(cta, /id="desktop-download-windows-link" hidden/);
assert.match(cta, /id="desktop-download-mac-link" hidden/);
assert.match(cta, /href="https:\/\/github.com\/PowerTokens\/video-studio\/releases\/latest\/download\/PowerTokensVideoStudio\.exe"[^>]*id="desktop-download-windows-link"/);
assert.match(cta, /href="https:\/\/github.com\/PowerTokens\/video-studio\/releases\/latest\/download\/PowerTokensVideoStudio-macOS-arm64\.dmg"[^>]*id="desktop-download-mac-link"/);
assert.match(cta, /id="web-bottom-phone" hidden/);
for (const lang of ['zh', 'en', 'es', 'pt', 'ja', 'ko']) {
  const pack = {}; vm.runInNewContext(fs.readFileSync('js/lang/' + lang + '.js', 'utf8'), { VSI18n: { register: (l, m, v) => Object.assign(pack, v) } });
  assert.ok(pack.desktop_cta_windows_link && pack.desktop_cta_mac_link, lang + ' link copy');
  assert.equal(pack.desktop_cta_mac_note, undefined, 'no Apple silicon note (universal Mac build is separate)');
}
console.log('smoke-desktop-cta-os: OS detection, primary/secondary markup, six locales passed');
