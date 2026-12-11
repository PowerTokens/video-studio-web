# Preview analytics reduction, round 2

Scope: web only, branch `preview/analytics-reduce-2`, starting commit `2afcbd7`.
No push, PR, remote change, deployment or live PostHog capture was performed.

## Changes

- `js/analytics-config.js`: enable never-logged-in engagement sampling by default; preserve an existing explicit false config override.
- `scripts/prepare-analytics-config.mjs`: the committed/deployed and local generated config formats also default to true and preserve false.
- `js/analytics.js`: sample `example_click` at 10%; reject `login_return_unsigned`, retain its public helper as a no-op, and discard persisted retries of that retired event.
- `js/oauth.js`: remove unsigned-return analytics sends for back, reopen and missing-code callbacks. Keep login retry handling, PKCE cleanup, start, success and failure behavior.
- `index.html`, `download.html`, `oauth/callback.html`: refresh query versions for changed analytics/config/OAuth scripts so existing caches fetch them. No visible markup changes.
- `scripts/smoke-analytics.mjs`, `scripts/smoke-login-auth.mjs`: update expectations and add capture-stub regression checks. Older lifecycle checks explicitly disable sampling; dedicated checks load the actual shipped default and both generated formats.
- `docs/analytics.md`: document sampling, overrides, retired event and deployment behavior.

## Sampling

The existing deterministic install hash strips hyphens, lowercases the ID, starts at zero and computes `n=(n*33+charCode)>>>0`.

- Never-logged-in `app_open` and `surface_open`: retain installs where `n % 3 === 0`; attach numeric `sample_rate=0.333`. Dropped opens/surfaces still participate in existing session deduplication.
- `login_success` persists `has_logged_in_once=true`. Subsequent opens/surfaces are full volume, including after logout and later sessions. Existing same-session deduplication remains in effect.
- The boolean `window.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT` override takes precedence over config. False disables engagement sampling; true enables it for never-logged-in installs.
- `example_click`: retain installs where `n % 100 < 10`, the same bucket as `pwa_offer_shown`; attach numeric `sample_rate=0.1`. All other installs emit no example-click event. Existing real-user-click guards and example-cycle attribution remain unchanged. Sampling is independent of login and the engagement override.
- `login_return_unsigned` is never newly queued; persisted retries are removed on load.
- Login start/success/failed, every generation/chat event, credit gate, billing click and every payment event retain full volume. The only sampling branches are the two engagement events, example clicks and the pre-existing PWA offer sample.

Weight sampled counts by inverse sample rate; full-volume conversion events require appropriate funnel denominators.

## Deployment path

`.github/workflows/pages.yml` runs:

```sh
node scripts/prepare-analytics-config.mjs --format committed --out js/analytics-config.js
```

It supplies `VS_POSTHOG_PROJECT_KEY` and `VS_POSTHOG_HOST` from repository secrets, then copies the generated file into `_site/js/analytics-config.js`. The sampling default comes from generator code, not an environment value. Both generated formats were executed with a synthetic public key in smoke tests; unset/false/true existing config values behaved as expected. No workflow changes were needed.

## Verification

Node is not on PATH. Runtime used: `/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node` (v24.22.3).

Exact full-suite command (run from repository root):

```sh
python3 - <<'PY'
import subprocess, pathlib
node='/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node'
for p in sorted(pathlib.Path('scripts').glob('smoke-*')):
 r=subprocess.run([node,str(p)],capture_output=True,text=True)
 print(f'{p}: exit {r.returncode}\n{r.stdout}{r.stderr}',flush=True)
PY
```

All 24 scripts exited zero. `smoke-error-actions.mjs` initially reported a Playwright dependency skip; it was then run successfully, without skipping, using:

```sh
PLAYWRIGHT_MODULE='/Applications/ChatGPT.app/Contents/Resources/cua_node/lib/node_modules/playwright-core/index.mjs' '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node' scripts/smoke-error-actions.mjs
```

Result: `Headless recovery acceptance passed: chat, AI plan, generation tasks, six locales`.

The remaining 23 passed: smoke-ai-plan-bridge, smoke-analytics, smoke-api-client, smoke-chat-credits, smoke-chat-gate, smoke-chat-layout, smoke-chat-prompts, smoke-chat-stream, smoke-desktop-cta-os, smoke-download-jump, smoke-error-copy, smoke-generate-credits, smoke-ime-i18n, smoke-login-auth, smoke-logout-key, smoke-model-default, smoke-oauth-callback, smoke-payment-outcomes, smoke-payment, smoke-pwa-install, smoke-topup-reconfirm, smoke-topup-waiting, smoke-utm-billing (all `.mjs` under `scripts/`).

Final full-suite rerun after all source changes (all 24 passed, no skips):

```sh
PLAYWRIGHT_MODULE='/Applications/ChatGPT.app/Contents/Resources/cua_node/lib/node_modules/playwright-core/index.mjs' python3 - <<'PYRUN'
import subprocess, pathlib, sys
node='/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node'
failed=[]
for p in sorted(pathlib.Path('scripts').glob('smoke-*')):
 r=subprocess.run([node,str(p)],capture_output=True,text=True)
 print(f'{p}: exit {r.returncode}',flush=True)
 if r.returncode or 'skipped' in r.stdout:
  print(r.stdout+r.stderr,flush=True)
  failed.append(str(p))
sys.exit(bool(failed))
PYRUN
```

Additional analytics command:

```sh
'/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node' scripts/smoke-analytics.mjs
```

Capture-stub assertions confirm dropped guest opens/surfaces, sampled guest properties, full-volume app opens in a later session after login, override precedence, no retired event in the queue or transport, and real clicks versus automatic preset filling. Across 1,000 fixed install IDs, 93 retained both example clicks with rate 0.1; 907 emitted neither click. Payment outcome smoke passed both success and cancellation through queue and transport.

Browser comparison command:

```sh
'/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node' /tmp/reduce2-browser.cjs
```

This temporary diagnostic uses bundled Playwright and `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` headlessly. It intercepts local-origin requests and serves repository files in memory (baseline from `git show HEAD:<path>` before committing, i.e. `2afcbd7`; candidate from the working tree), with English and fresh storage. All six comparisons passed: Generate, Chat and Account at 1280×900 and 390×844. Before/after full-page PNG buffers are identical; no console errors or uncaught page errors. Screenshots are in `/tmp/reduce2-{1280,390}-{generate,chat,account}-{before,after}.png`; the mobile Generate screenshot was also visually inspected.

Final inspection commands:

```sh
git diff --check
git diff --exit-code HEAD -- js/payment.js js/payment-packages.js js/payment-copy.js
rg -n 'login_return_unsigned|notifyLoginReturnUnsigned' js
```

No whitespace errors. Payment files are byte-for-byte unchanged from the starting commit; `payment_success` and `payment_cancelled` producers and handlers are untouched. No billing source changes. Remaining retired-event references are its persisted-queue removal and compatibility no-op.

## Limits and uncertainties

No live deployment or PostHog ingestion was tested, and repository secrets were not read. Browser checks cover fresh signed-out desktop/mobile views and the existing browser recovery smoke, not a real OAuth or payment transaction. The first localhost-server attempt was sandbox-blocked; an elevated retry found port 8765 already in use. The screenshot comparison therefore used in-memory local request interception and did not rely on that port. Temporary browser artifacts are outside git and are not deliverables.
