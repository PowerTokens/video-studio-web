# PowerTokens Video Studio · Web

Web UI for **PowerTokens Video Studio 1.23** — **Wan · Seedance · Kling · and more** (companion to the Windows desktop app and the unsigned Mac Beta for Apple silicon and Intel). Seedance 2.0 Mini is the default model and leads the picker. Credit and sign-in errors show plain messages with top-up and re-login buttons.

Live page: https://powertokens.github.io/video-studio-web/

Desktop app (Windows, unsigned Mac Beta for Apple silicon and Intel, Chat, AI planning, batch, model compare, storyboard, continue from the previous clip, in-app credit top-up): https://github.com/PowerTokens/video-studio

If the web or desktop app is useful, please star [video-studio](https://github.com/PowerTokens/video-studio) and follow [@PowerTokens](https://github.com/PowerTokens).

Get an API key: https://powertokens.ai/api-keys?utm_source=github&utm_medium=readme&utm_campaign=video-studio-web

To point Cursor, Claude Code, OpenCode, or Cherry Studio at the same API, see the [client cookbook](https://github.com/PowerTokens/client-cookbook).

网页版（Video Studio **1.23** 配套，支持 **Wan · Seedance · Kling 等**）已发布在上面的地址。Seedance 2.0 Mini 为默认模型并排在选择器最前；余额或登录出错时提供充值和重新登录按钮。桌面版（Windows、未签名、Apple 芯片和 Intel 芯片通用的 Mac Beta、对话、AI 构思、批量、模型对比、分镜、接上一段、应用内充值）见 [PowerTokens/video-studio](https://github.com/PowerTokens/video-studio)。

如果网页版或桌面版对你有用，欢迎给 [video-studio](https://github.com/PowerTokens/video-studio) 点星，并关注 [@PowerTokens](https://github.com/PowerTokens)。

获取 API Key：https://powertokens.ai/zh-Hans/api-keys?utm_source=github&utm_medium=readme&utm_campaign=video-studio-web

把 Cursor、Claude Code、OpenCode 或 Cherry Studio 接到同一套 API，见 [client cookbook](https://github.com/PowerTokens/client-cookbook)。

## Try it

1. Open the [live page](https://powertokens.github.io/video-studio-web/).
2. Sign in with PowerTokens (header). Paste an API key only under **Account → Advanced** if you need to.
3. Tabs: **Chat** (对话出片), **Generate** (default landing tab), **History**, **Account**. On a phone, the tabs use short labels (Chat / Generate / History / Account).
4. On **Generate**, tap a preset (Pet daily, Fantasy scene, Fun short, or Drama dialogue) to fill the prompt and match duration, ratio, and resolution. Then **Generate video**.
5. Batch import, model compare, storyboard, and continue-from-previous stay in the [desktop app](https://github.com/PowerTokens/video-studio/releases/latest) (Windows and unsigned Mac Beta for Apple silicon and Intel). Web no longer ships Batch or Compare tabs.

## Chat to video

**对话出片** is a first-class tab (available alongside the default Generate tab; `?pilot=off` still disables Chat). It calls cheap chat models via `POST https://api.powertokens.ai/v1/chat/completions` (prefer `glm-4.7-flash` with `thinking` disabled; on repeated upstream 429/1305 fall back to `glm-4.5-air` then `deepseek-flash`) using the same Bearer key as Generate, then offers **填进生成表**. Transient errors retry with backoff; on failure you can retry, draft from your text, or fall back to classic Generate.

On **Generate**, “Can't write it? Let AI help me plan” opens Chat with the current prompt. Applying a plan fills the Generate form and highlights the fields that changed.

在「生成」页点击「不会写？让 AI 帮我构思」，会带着当前提示词打开对话。应用方案后会填回生成表，并高亮有改动的字段。

## OAuth sign-in (web)

Video Studio Web can sign in with PowerTokens OAuth 2.0 (Authorization Code + PKCE S256).

- **Authorize (browser):** `https://www.powertokens.ai/oauth/authorize`
- **Token / userinfo / revoke:** `https://powertokens.ai/api/oauth/*`
- **client_id:** `powerbaze_desktop_v1`
- **redirect_uri (whitelist this exact string):**
  `https://powertokens.github.io/video-studio-web/oauth/callback.html`

After userinfo, the default account `key` is saved into the same local key pool as a manual paste; the header shows name + credits. Sign-out calls `/oauth/revoke` and clears the OAuth session and removes login-only keys from the local pool; keys you pasted remain.

There is no green “paste a Key” banner for new users — Sign in in the header is the main path. Manual API Key paste remains under **Account → Advanced** (collapsed).

After you sign in, the credits chip in the header opens an in-app checkout. You can pick a package or enter a custom amount (USD 5–2000) and pay by credit card or PayPal; when payment completes, credits refresh in the app. History and invoices still open the official billing page. If you are not signed in, the chip starts sign-in first.

登录后，顶栏积分入口会打开应用内充值：可选择套餐或输入自定义金额（5–2000 美元），支持信用卡和 PayPal；付款完成后积分会在应用内刷新。历史订单和发票仍会打开官网账单页。未登录时，该入口会先引导登录。

## Languages

Language is a dropdown in the header. On first visit it follows the browser language (zh / en / es / pt / ja / ko). Unrecognized locales default to English. After you pick a language, that choice is stored and always honored.

## Desktop download

Public desktop downloads should go through the jump page so inbound UTM is captured before the file:

https://powertokens.github.io/video-studio-web/download.html

That page offers the latest Windows installer (`PowerTokensVideoStudio.exe`) and the unsigned Mac Beta for Apple silicon and Intel (`PowerTokensVideoStudio-macOS-arm64.dmg`) from [GitHub Releases](https://github.com/PowerTokens/video-studio/releases/latest).

## Add to Home Screen

On a phone, after you have used the page for a short time, a dismissible banner can help you add Video Studio to the home screen. iPhone: follow the in-page guide and use Safari’s Share → Add to Home Screen (the website cannot open that system menu). Android: the Add button uses the browser’s install confirmation when the browser provides it; otherwise the guide points to the browser menu. The page still needs an internet connection after it is added. This is not an offline app. The offer is hidden on desktop, when the page is already running in standalone mode, and for a while after you dismiss it.
