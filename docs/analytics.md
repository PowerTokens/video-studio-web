# Video Studio web — usage analytics

Minimal PostHog *capture* of critical events. This is not `posthog-js`:
autocapture, session replay, heatmaps, and person-profile enrichment are off.

Capture starts automatically when a project key is
configured for an official ingest host. The committed key is empty; nothing is
live, and offline smoke tests are not a verified backend integration.

## Config names (required before any real event can be verified)

| Name | Where | Value |
| --- | --- | --- |
| `VS_ANALYTICS_CONFIG.posthogProjectKey` | `js/analytics-config.js` (committed default is empty) | PostHog project API key, `phc_...` |
| `VS_ANALYTICS_CONFIG.posthogHost` | same file | Only `https://us.i.posthog.com` or `https://eu.i.posthog.com` |
| `window.VS_POSTHOG_PROJECT_KEY` | Optional host script before `analytics-config.js` | Overrides the file |
| `window.VS_POSTHOG_HOST` | same | Overrides the file |

The client posts to `{host}/i/v0/e/` as documented in the
[Capture API](https://posthog.com/docs/api/capture). Any other host is ignored.
Until a key is present, events are not queued for later upload.
GitHub Pages has no server env, so fill `analytics-config.js` at deploy time or
inject the `window.VS_POSTHOG_*` values from a private build step.

### CSP

`index.html` and `oauth/callback.html` already allow `connect-src 'self' https:`,
which includes the official ingest hosts (and the PowerTokens API).
`download.html` stays `connect-src 'self'` and does not load the analytics
scripts.

### Project settings (after a key exists, before claiming anonymity)

Per [Controlling data collection](https://posthog.com/docs/privacy/data-collection):

- Every event sets `$process_person_profile: false`.
- Events omit `$geoip_disable` so the existing GeoIP transformation
  (`template-geoip`, execution order 1) can enrich country server-side.
- A separate Filter Properties project transformation after enrichment will keep
  only `$geoip_country_code` and `$geoip_country_name` (and their
  `$initial_geoip_country_*` counterparts if they appear). City, subdivision,
  coordinates, postal code, timezone, and continent are not kept.
- `$ip` is omitted; the client never sends a client-generated IP or coordinates.
  **Discard client IP data** (`anonymize_ips`) is already enabled in the project.
  Ingest still sees the request IP in transit; this client does **not** claim IP
  anonymity.
- Historical events cannot be backfilled with country. Only events captured
  after this change ships will have country.

## Default-on policy (2026-11-12)

Analytics starts automatically with an official public project key. Stored denied
and unset states migrate to granted on load. There is no consent banner or
account toggle. Without a destination, no events are queued or sent.

## Identity (MVP)

`distinct_id` is a random install UUID created locally, shared across
tabs in `localStorage`. This MVP does **not** link events to a PowerTokens
account. `login_success` is a funnel step only.

## Event schema

Shared properties: `platform=web`, `app_version` (`web-1.22`), `session_id`,
`install_id`. Hash tab changes do not fire `app_open`. Switching away from the
tab pauses `active_ms` but does not end the session. A new session starts after
30 minutes idle, or after a real unload. Ended sessions store `prev_session_id`,
`prev_duration_ms` and `prev_active_ms` locally; the next `app_open` carries them
and clears the pending values. A fresh process recovers crash residue from an
earlier page only. No path sends `session_end`; old queued copies are discarded.
Durations are integer milliseconds capped at 12 hours. First opens omit `prev_*`.
The landing tab is `app_open.initial_surface` and enters `surfaces_seen`; only
unseen subsequent tabs emit `surface_open`. Boot runs before asynchronous UI setup.
Do not compare historical `session_end` medians with new `prev_*`: the old startup
bug depressed those medians, and new durations are attributed to the next open.
The final session remains local until the device returns.

| Event | When it fires | Extra properties |
| --- | --- | --- |
| `app_open` | Once per session on startup or idle rotation | `initial_surface`; optional `prev_session_id`, `prev_duration_ms`, `prev_active_ms` |
| `session_end` | Historical only; never queued or sent | Replaced by next-open `prev_*` |
| `login_start` | User started the OAuth redirect (login button or in-app login start). Not a completed sign-in | — |
| `login_success` | Once per session, inside OAuth `handleCallback` after a successful sign-in | `key_applied` |
| `login_failed` | OAuth/login finished unsuccessfully | safe `error_code` only |
| `logout` | User confirmed Sign out | — |
| `billing_click` | User clicked through to the official credits/billing page. Not a completed payment | `source`: `header`, `account`, `quota`, `credits_chip`, or `chat` |
| `desktop_download_click` | User clicked the in-app Windows download CTA or All releases link, or landed on `download.html` (auto-redirect). Not proof that the desktop app was installed | `source`: `cta`, `releases`, or `redirect` |
| `surface_open` | Only real switches to surfaces not yet seen this session; landing tab is merged into `app_open.initial_surface` | `surface`: `chat`, `generate`, `tasks`, `account` |
| `key_verified` | Advanced Key-pool **校验并保存** succeeded | — |
| `key_verify_failed` | That same verify-and-save failed | safe `error_code` only |
| `language_set` | User manually changed the UI language (not first-run detection) | `language`: `zh`, `en`, `es`, `pt`, `ja`, `ko` |
| `generation_start` | New `VSApi.submit` only. Polling resume after a reload is not a new start | `generation_id` (`local_id`), `model` (catalog-like token only), `surface`, optional `requested_duration_s`, `input_mode` (`t2v` or `i2v` when a first-frame image/url was or was not attached; omitted if unknown). The image and prompt are never sent |
| `generation_success` | Task reaches `done` (including a later resume of the same `local_id`) | `duration_ms`, optional `input_mode` |
| `generation_failed` | Only irreversible states: `rejected` or `failed`. `stopped`, `timeout`, `query_down`, and `ready_no_url` can be resumed and do not close the funnel | safe `error_code`, optional `input_mode` |
| `video_download` | User clicks **Download video** on a task card (including a “opened in a new tab” fallback). Not fired for in-player playback | `model`, `surface` |
| `ai_plan_click` | Generate prompt assist button clicked | `source=generate`, optional `from_example` |
| `ai_plan_applied` | Existing plan card fills Generate | `source=ai_plan` when the assist button was used this session, otherwise `source=chat`, `surface=generate` |
| `chat_submit` | User confirmed **Send** (or Retry) with a non-empty message after the login gate. Not a completed reply | `chat_id`, `surface=chat`, optional `model` |
| `chat_success` | The chat API/model reply for that `chat_id` completed | `chat_id`, `surface=chat`, optional `model` |
| `chat_failed` | The chat API/model reply for that `chat_id` failed | `chat_id`, safe `error_code` only |
| `pwa_offer_shown` | The Add to Home Screen banner actually becomes visible. Once per session. Keyboard hide/show flicker is not a new offer. Deterministic 10% install sample | `sample_rate=0.1` |
| `pwa_offer_dismissed` | User persistently dismissed the banner (close control, 30-day cooldown). The in-sheet **Got it** control only hides the offer for this visit and is not this event | — |
| `pwa_install_click` | User tapped the Add CTA. This is a click, not a confirmed install | `cta_kind`: `native-prompt`, `ios-safari-sheet`, `ios-other-sheet`, `android-menu-sheet`, or `none` |
| `pwa_install_accepted` | Chromium `beforeinstallprompt` `userChoice` was `accepted`, or the `appinstalled` event fired. The two signals for the same install are deduped to one success. Never fired for iOS guide sheets | — |
| `pwa_install_prompt_dismissed` | The native Chromium install dialog was dismissed (`userChoice` = `dismissed`). Not the same as the banner's 30-day dismiss | — |
| `pwa_standalone_launch` | Page is already running as a standalone display (`display-mode: standalone` or iOS `navigator.standalone`). Once per session, alongside `app_open`. Not an install-accepted event. This is the only later signal for an iOS Add to Home Screen, which cannot be confirmed at add time | — |


Existing chat-pilot `track()` stubs still log to the console / `gtag`. Legacy
`chat_*` names (`chat_user_message`, `chat_flash_ok`, and similar) stay dropped
by the PostHog allowlist. Only `chat_submit` / `chat_success` / `chat_failed`
are sent, with no message text.

Never sent: prompts, API keys, tokens, OAuth codes, URL query strings, email,
name, avatar, media, credits, raw error text, or account ids.

## Dashboard (setup notes only — not proof of ingestion)

Use the same project as desktop if you want a combined view; filter `platform`.

1. **Daily opens** — `app_open`, unique `install_id`.
2. **DAU** — unique `install_id` per day on `app_open`.
3. **Funnel** — `app_open` → `login_success` → `generation_start` →
   `generation_success` → `video_download`. The last step is meaningful on web.
4. **Retention** — unique `install_id`, weekly.
5. **Generation health** — success rate by `model`; failures by `error_code`.

Do not compute revenue or credits from these client events.

## Tests

```text
node scripts/smoke-analytics.mjs
```

## Deploy packaging

The committed `js/analytics-config.js` key stays empty, so the default Pages
build sends no traffic. At deploy time, fill that file (or inject
`window.VS_POSTHOG_PROJECT_KEY` / `window.VS_POSTHOG_HOST`) with the public
project capture token only (`phc_...`). Personal or admin keys are refused by
`publicProjectKey()`.

`scripts/prepare-analytics-config.mjs` can write an untracked
`js/analytics-config.local.js` for local use. Do not add a script tag for that
file on the production `index.html` (a missing file would 404 on GitHub Pages).
`index.html` and `oauth/callback.html` already allow `connect-src https:`, which
includes `https://us.i.posthog.com` and `https://eu.i.posthog.com`.
`download.html` allows only those two official ingest hosts (plus `'self'`),
so a `desktop_download_click` can be flushed with `sendBeacon`
before the exe redirect; the download is not delayed on failure.

## Synthetic / test markers

Set `window.VS_ANALYTICS_ENVIRONMENT` / `VS_ANALYTICS_CONFIG.environment` to
`synthetic` or `test`, and `VS_ANALYTICS_TEST_RUN_ID` / `testRunId`, to tag
events so they can be excluded from production insights. Shipped pages set `environment=production` by default. Filter production dashboards with `environment = production` (or `environment != synthetic`).

## Step chain (nonlinear)

These steps are related by the same anonymous `install_id` / `session_id`. The product is not a mandatory funnel.

1. **Daily opens and session length** — `app_open` (`platform=web`) with `initial_surface`; the next `app_open` carries the previous session’s `prev_duration_ms` / `prev_active_ms` and `prev_session_id`. Use averages on those fields, noting cross-day reporting.
2. **Actual chat occurred** — `chat_submit` (user confirmed Send) vs `chat_success` (server reply completed). A local typo-clarify emits submit only.
3. **Video generated** — `generation_start` → `generation_success`, with `input_mode` `t2v` or `i2v` when known.
4. **Added to the phone home screen** — Weight `pwa_offer_shown` by ×10 (divide by `sample_rate`); clicks, accepts, dismissals and standalone launches remain full volume with no sample rate. For a funnel, restrict to sampled installs or weight the offer denominator; raw counts inflate conversion.  the web app now has an Add to Home Screen offer (manifest + dismissible banner and instruction sheets). Measure it as: `pwa_offer_shown` (banner visible) → `pwa_install_click` (Add tapped) → `pwa_install_accepted` (Chromium `userChoice=accepted` or `appinstalled`, deduped). A 30-day banner close is `pwa_offer_dismissed`; a native dialog cancel is `pwa_install_prompt_dismissed`. iOS (and Android without `beforeinstallprompt`) only opens a guide sheet: the click is real, but the add itself cannot be confirmed at that moment. The only later iOS signal is `pwa_standalone_launch` when a subsequent visit already runs in standalone display mode. Do not treat standalone launch as "install accepted".
5. **Social sharing** — **no existing share feature** (`navigator.share`, social buttons, or a confirmed publish callback). Still unmeasurable. Do not label a post as published. Clipboard copies are not share events.

Filter production dashboards with `environment = production`.

## Automatic UTM and payment funnel

Every newly queued event carries plain `utm_source`,
`utm_medium`, `utm_campaign`, optional `utm_content` / `utm_term`, plus the
corresponding `initial_utm_*` fields. Attribution comes from `VSUtm.lastTouch()`
and `VSUtm.firstTouch()`; only those five known fields are copied. Missing core
fields use videostudio / web / video-studio, including when the helper is absent
or fails. Values are trimmed and must match `[A-Za-z0-9._-]{1,80}`; unsafe or
overlong values are omitted. Click ids, URLs and query strings are never copied.
Caller-provided attribution cannot override these touches.

Payment uses the same names intended for desktop:

| Event | Trigger | Properties |
| --- | --- | --- |
| `payment_package_select` | Explicit package card click only | `selection` (preset-5, preset-20, preset-50, custom), `package_id` |
| `payment_channel_select` | Explicit payment method click only | `channel` (limeng, paypal) |
| `payment_dialog_closed` | Native dialog close, including Escape and close control | boolean `pending_checkout` |
| `payment_cancelled` | Poll/manual check sees official status 2; once per pending checkout | `package_id`, `channel` when known |
| `payment_start` | Confirmed buy, immediately before create request | `package_id`, `channel`, `source=dialog` |
| `payment_checkout_opened` | Successful create with accepted redirect and checkout handoff | `package_id`, `channel` |
| `payment_failed` | Create rejection, network failure or invalid redirect before handoff | `package_id`, `channel`, normalized `error_code` |
| `payment_success` | Existing polling detects paid status or its profile-refresh completion fallback | `package_id`, `channel` when known |

Live official package ids are 35/22/23 (fixed $5/$20/$50) plus custom 33 (amount_type 2, $5–$2000). The default fixed $5 UI preset uses package 35; only this card has the Recommended badge. Package 24 is not a current official package. Package ids are strings; the sanitizer also accepts historical package id 24. Channels are limeng/paypal.
CHECKOUT normalizes to VALIDATION and PAYMENT to UNKNOWN. Payment helpers are
`notify_payment_start`, `notify_payment_checkout_opened`, `notify_payment_failed`,
`notify_payment_success`, `notify_payment_package_select`, `notify_payment_channel_select`,
`notify_payment_dialog_closed`, and `notify_payment_cancelled`; all analytics failures are ignored by checkout.
Safe package/channel context survives pending-payment restoration; old saved
payments may omit it. The create API transport and body remain unchanged.
No payment amounts, balances, credits, order identifiers, checkout URLs, account
identifiers, credentials or raw error messages are analytics properties.

Offline verification: `scripts/smoke-analytics.mjs` and
`scripts/smoke-payment.mjs`. The latter drives the actual dialog handlers in a
mock DOM, stubs every network call and popup, polls success, and exercises create
rejection, invalid redirect, network failure and throwing analytics. It checks
queued event counts, UTM defaults and forbidden-field exclusion. No checkout tab
or live order is created by these tests.


## Funnel and login diagnostics

`example_click` and `prompt_edited` accept `surface` and `example_id` from shopping, canyon, seal, locker. Example cycles live in memory. Manual edits emit once per cycle. Submission metadata accepts `from_example`, `prompt_edited`, `prompt_matches_example`, `example_id`, `is_repeat`, `after_success`, and `text_len_bucket` from b0_20, b21_50, b51_100, b101_200, b201_plus. Prompt comparisons normalize whitespace and use bundled translations.

`quota_spent` and `quota_estimate` accept integers from 0 through 1000000. The latter uses an existing catalog estimate. `quota_spent` is the known job cost at generation success, omitted when unknown or invalid. It is not a wallet delta. Shared balance refreshes are never used. Never use credits, balance, amount, or credit-prefixed property names. Forbidden keys remain rejected even if allowlisted.

`login_start` accepts header, account, chat, generate, billing, quota, credits_chip, dialog, other sources. Web no longer sends `login_return_unsigned` (back, reopen or missing_code); stored retries are discarded. Login start, success and failed events are unchanged.

Every event includes device_class and os enums. Web also includes browser, is_pwa, is_in_app_browser. No raw user-agent is captured. Desktop has no example chips. `payment_success` retains its existing notification and deduplication flow.

Payment failure diagnostics are accepted only on `payment_failed`. Unknown values
are omitted. `fail_stage` is transport (no usable response), response (HTTP,
JSON/body, or business rejection), or checkout (missing payment reference or
rejected redirect after successful create). `http_status` is an integer 100–599;
`api_status` is an integer 0–99999 from the business status. `message_category`
is absent, authentication, or other-redacted; server text is never captured.
`has_payment_ref` and `redirect_ok` are strict booleans. `redirect_protocol` is
https, http, other, or invalid. `redirect_host` is gateway.powerwinpay.com,
powertokens.ai, www.powertokens.ai, www.paypal.com, paypal.com, unlisted, or invalid; arbitrary hosts are
never captured. NETWORK identifies transport failures; AUTH identifies HTTP or
business 401/403 or the authentication message category; VALIDATION identifies
checkout validation failures; remaining create failures use UNKNOWN.
Package selection maps UI keys preset-5/22/23/custom to
preset-5/preset-20/preset-50/custom and package ids 35/22/23/33. Opening the
dialog emits no selection events. Closing it reports whether checkout remains
pending; opening checkout in another tab does not close the dialog. Status 2
clears pending context and emits cancellation rather than a start failure.

Generate submissions from the AI planning bridge carry `source=ai_plan` through start, success and failure, including resumed task records. Light edits preserve attribution. Applying a preset, clearing the prompt or replacing the entire prompt clears attribution. Field highlights persist until that field is edited. Generate, presets and whole-prompt replacement dismiss the review notice.

### Web payment outcome recovery (2026-11-20)

Payment polling lives outside the billing dialog. A minimal pending reference in sessionStorage includes an absolute five-minute deadline; load, pageshow, visibility return and reopening billing resume it. Closing the dialog does not cancel polling. Terminal outcomes clear pending state before notification, so repeated checks emit once. Expired legacy records without a deadline are discarded rather than extended indefinitely.

Official paid status emits success even if profile refresh fails. Credits can support success only when official status cannot be read and both comparison values are finite numbers. An official pending status cannot be overridden by credits. No order reference, checkout URL, amount or credits enter analytics. Consent and transport behavior are unchanged; missing events do not establish zero successful payments.

Contract checked against the public [official billing frontend](https://powertokens.ai/billing): its [API module](https://powertokens.ai/_next/static/chunks/49ec20af22da258a.js) uses POST `/finance/get-order-info` and numeric envelope success code 200; its [billing caller](https://powertokens.ai/_next/static/chunks/a7c6502a076586cc.js) passes `{order_no}`, recognizes status 1 as paid and status 2 as terminal failure. These assets were inspected without credentials or live order requests.

Offline validation: `node scripts/smoke-payment-outcomes.mjs`, `node scripts/smoke-payment.mjs`, `node scripts/smoke-analytics.mjs`, `node scripts/smoke-api-client.mjs`. The outcome smoke covers closed-dialog paid/cancelled, repeated return events, reload recovery, expiry, failed profile refresh, status precedence and both events reaching analytics transport without private fields.

## Unshipped analytics additions

- `payment_reconfirm_shown`: `reason=resume`.
- `payment_reconfirm_continue`: .
- `credit_gate_shown`: `surface=generate`, `selection=preset-5`.
- `credit_gate_blocked`: `surface=generate`.
- `prompt_clear`: `surface=chat`, `reason=button`.
- `chat_entry_click`: `source=generate_banner`.
- `chat_plan_ready`: `surface=chat`.
- `chat_need_login_show`: `source=send`.

Reconfirm shown reasons: resume for an existing profile, signin otherwise. Continue carries no event-specific properties and fires immediately before login after validation. No profile data is captured. Generate gate visibility is captured once per hidden-to-visible transition; selection is optional and limited to preset-5 / preset-20 / preset-50. Blocked is emitted only on an attempted submit shortfall. Clear uses surface generate or chat, reason button or (Generate only) example_deselect, and does not emit prompt_edited. Chat entry sources: generate_banner, tab, panel_show; AI-plan entry remains ai_plan_click. Plan readiness carries no content. Login gate source: send. Billing accepts generate_tip and quota_tip; task cards retain quota. Suggested preselection emits no package selection. All hooks fail open.

## Engagement and example sampling

`VS_ANALYTICS_CONFIG.sampleNeverLoggedInEngagement` defaults to `true` in both
committed and generated config; existing boolean overrides are preserved.
`window.VS_ANALYTICS_SAMPLE_NEVER_LOGGED_IN_ENGAGEMENT` takes precedence.
The shipped default is enabled. Only never-logged-in installs’ `app_open` / `surface_open` use a
one-third device sample (`sample_rate=0.333`). `login_success` persists
`has_logged_in_once=true`; logout retains it, with no account identifier.
`login_start`, `login_success`, `login_failed`, all `generation_*`, all `chat_*`, `credit_gate_shown`, `billing_click` and every `payment_*` event remain full volume. With an explicit false override, engagement
has no `sample_rate`. Sampled counts need inverse-rate weighting; funnels
mixing sampled opens and full-volume conversions require care.

All three samples use the pure uint32 hash: strip hyphens, lowercase, start n=0,
then `n=(n*33+charCode)>>>0`. PWA offers and example clicks send when n%100<10; engagement sends when n%3=0.
Unsampled offers are still marked handled for the session. Only numeric 0.1,
0.333 or 1 pass the sample-rate whitelist. Initial surfaces share the safe
surface enum; previous session identifiers share the 80-character limit.

`example_click` sends only for a deterministic 10% of installs, with `sample_rate=0.1`; other installs send no example clicks. This uses the same install bucket as `pwa_offer_shown`, independently of login or the engagement override. Weight sampled example counts by ×10. It records explicit chip clicks only (`opts.userClick === true`).
Automatic Generate preset filling emits no click. Chat chip behavior is unchanged.

Pages deployment runs `node scripts/prepare-analytics-config.mjs --format committed --out js/analytics-config.js` before copying the site to `_site/`. The generator reads `VS_POSTHOG_PROJECT_KEY` and `VS_POSTHOG_HOST` from repository secrets; the sampling default is written as true by code, not read from an environment variable. Local generated config also defaults to true and preserves an existing false override.

### Web payment status checks

`payment_status_check` diagnoses recovery of locally pending orders. `result` is
`paid | pending | failed | other | error | skipped`. Only `error` accepts an
`error_code` from the existing safe buckets (for example `AUTH`, `NETWORK`,
`VALIDATION`, `UNKNOWN`); only `skipped` accepts `skip_reason` of
`signed_out | token_expired | owner_mismatch`. Exact enum strings only:
`attempt_bucket=1 | 2-5 | 6-20 | 21+` (checks this page) and
`order_age_bucket=lt5m | 5-30m | 30m-2h | 2-24h | 24-48h`.
Existing safe `package_id` and `channel` context is retained. No order number,
amount, credits, credentials, email, server text or other PII is sent.

Each distinct non-final result/skip reason is emitted once per order per page
session (errors share one observation regardless of error bucket). Final
`paid`/`failed` is emitted immediately before the once-only
`payment_success`/`payment_cancelled`, behind the existing persistent done key.
Analytics remains fail-open. Pending orders keep polling while signed out. Any
normal sign-in path returning to the app restores the same owner’s orders and
checks them on load; pageshow, focus and visible-page resume also trigger checks.
No payment recovery UI is added.
