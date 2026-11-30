# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

5DO (5th Dimensional Oscillator) — a web-based sound healing platform with healing frequency library, frequency generator, and AI-powered Akashic resonance analysis. Deployed on Render.com at 5do.app (app) and 5do.co.kr (landing page).

## Commands

```bash
npm install          # Install dependencies
npm run dev          # Start dev server (NODE_ENV=development, port 10000)
npm start            # Start production server (port 10000)
```

No build step — pure HTML/JS frontend served statically by Express.

## Architecture

### Server (server.js)

Express server with host-based routing:
- `5do.app` → `public/5do.html` (main app)
- `5do.co.kr` → `public/landing/index.html` (landing page)
- any host in `NATAL_HOSTS` → `public/natal-app/index.html` (5DOracle, the
  standalone natal reading app)
- **anything else → the 5DO landing.** This is a default, not a 404: a domain
  pointed at this server but missing from `NATAL_HOSTS` silently serves the 5DO
  landing page. `tests/natal-app-routing.test.mjs` pins the branches.
- `/akashic-frequency` → sub-app router from `akashic-frequency/api.js` (Claude API proxy)
- `/api/webhooks/stripe` — Stripe webhook (raw body, before express.json())
- `/api/subscription/checkout` — Stripe checkout session
- `/api/flags` — Feature flags from Supabase

### Frontend (public/5do.html)

Single-file SPA (~4,400 lines) with inline `<script>` blocks. No framework, no build tools.

**Script load order matters:**
1. Supabase UMD (CDN) → `config.js` → inline `SB = createClient()` → `supabase-api.js`
2. `subscription.js` → `i18n.js` (defines `LANG`, `I18N`, `applyLang()`)
3. Inline `<script>` blocks (8 total, app logic)
4. `account-ui.js` → `auth.js` (loaded at end of body)

**Key globals:** `SB` (Supabase client), `LANG` ('ko'|'en'), `STATE` (app state), `SUB` (subscription gating), `APP_USER` (auth user)

### Akashic Frequency Sub-App (akashic-frequency/)

React SPA loaded via CDN (no build step). Mounted at `/akashic-frequency`. Proxies to Claude API via `POST /api/analyze`. Embedded in main app via iframe in the "Akashic AI" tab.

Key data modules (plain JS, no modules):
- `saju-data.js` — 만세력 (Korean traditional calendar) engine with 절기 solar term boundaries (1940-2060), accurate day/month/year pillar calculation
- `astro-events.js` — Meeus algorithm for moon phases + pre-computed retrogrades/eclipses (2024-2035)

### Supabase Integration

- **Storage bucket `media`**: Audio tracks, thumbnails (folder.webp/folder_e.webp for KO/EN), meta.json
- **Database tables**: `profiles`, `subscription_events`, `feature_flags` (schema in `supabase-schema.sql`)
- **Auth**: Google, Apple, Kakao OAuth (configured in Supabase dashboard)
- **Client-side**: Anon key in `public/js/config.js` (read-only storage access)
- **Server-side**: Service role key via `SUPABASE_SERVICE_ROLE_KEY` env var

### Subscription System

Feature gating via `subscription.js` with `SUB.isLive()` flag (default: false = everyone gets full access). When live:
- **Free**: Divine_Tunes, Chakra_Activation, Crystal_Frequencies, White_Noise only. No binaural/harmonics/WAV export/Akashic AI. 3 presets, 1 playlist.
- **Basic** ($4.99/mo, $39.99/yr): Full access except Bio Feedback.
- **Premium**: Basic + Bio Feedback (placeholder).

Launch activation: `UPDATE feature_flags SET enabled=true WHERE key='subscription_live'`

### CSS Architecture

Separate CSS files in `public/css/`: `base.css` (variables/resets), `layout.css` (sticky header/tabs/nav), `components.css` (cards/modals/search), `player.css` (audio player), `generator-metallic.css` (generator UI).

Sticky stack: header (z:20, top:0) → tab-bar (z:19, top:41px) → nav-row (z:18, top:81px) → searchbar (z:17, top:121px).

### 5DOracle — standalone natal app (public/natal-app/)

The natal reading sold on its own, served by this same server and picked by Host
header. It runs **the same code as the 5DO tab, not a copy**: the module lives at
`akashic-frequency/public/natal/` and is mounted twice —

- `/akashic-frequency/natal/…` for 5DO (via the sub-app router)
- `/lib/natal/…` + `/lib/vendor/…` for 5DOracle

The two `/lib` mounts must stay siblings: `natal/index.js` resolves the ephemeris
as `../vendor/cnh.js` relative to its own URL.

The shell is plain HTML — no React, no Babel, no payment SDK — because the natal
module is framework-free. Keep it that way. The display name lives only in
`window.PRODUCT`; the directory is deliberately named after the feature, not the
brand, so a rename stays cheap.

Shared modules under `natal/`, used by both hosts:

- `pdf.js` — the reading as a PDF, plus `registerFonts()` and `safeCutRows()`,
  which the Soul Code exporter uses too. `opts.brand` names the product in the
  page footer and has **no default** on purpose.
- `http.js` — `createReadingClient({ authHeaders })`. Only the auth header
  differs between the two hosts.

Neither may hardcode a mount path: `natal/` is served at two URLs, so the font
is resolved with `new URL('./fonts/…', import.meta.url)`.
`akashic-frequency/public/index.html` is a classic Babel script and cannot
import, so it reaches both through `window.NatalPdf` / `window.NatalHttp`, set
by one module script near the top of `<body>`.

**Entitlement.** The same natal endpoints serve both products under different
rules, chosen by Host:

- 5DO → `isProEffective(profiles.tier, …)`, unchanged. A Pro subscription covers
  every chart.
- 5DOracle → a row in `natal_entitlements` for that exact `(user, chart_key,
  lang)`. Language is part of the unit because ko and en are separately written
  originals, billed once each.

Host is not a security boundary and does not need to be: forging it changes which
grant is demanded, never what is granted, and neither product's grant satisfies
the other's check. The two are never OR-ed.

`scope: 'own'` (the chart list, the entitlement list) lets a signed-in 5DOracle
user read back their own rows; on 5DO it still requires Pro, because loosening it
would hand lapsed subscribers back their saved readings.

A chart key must be read through `normalizeChartKey()` everywhere — it ties the
cache, the chart row and the entitlement together, and a stray space once meant a
paid reading answered "purchase required".

Staged rollout: stages 1–3 (routing, shell, providers, entitlement, sign-in) are
in behind `NATAL_HOSTS`. Readings are gated off (`entitlement.canRead: false`) until the
per-chart purchase flow lands. No geocoder is wired: 5DO uses the public OSM
Nominatim instance, whose usage policy rules out a paid product, so the module
falls back to its 173-entry place list plus manual coordinates until a licensed
provider is chosen.

### Landing Pages (public/landing/)

Standalone HTML pages (no shared JS with app). KO at `/landing/index.html`, EN at `/landing/en/index.html`. Category thumbnails use Supabase URLs: `folder.webp` (KO), `folder_e.webp` (EN). Generator manual at `generator-manual.html`.

### i18n

`LANG` global ('ko'|'en'). `I18N` object in `i18n.js` with key-value pairs. DOM elements use `data-i18n` attribute. Menu content loaded from `public/texts/{key}_{ko|en}.txt`. Akashic iframe receives language via `postMessage({ type: 'setLang', lang })`.

## Environment Variables

```
SUPABASE_SERVICE_ROLE_KEY  # Server-side DB admin (never expose to client)
STRIPE_SECRET_KEY          # Stripe API
STRIPE_WEBHOOK_SECRET      # Webhook signature verification
STRIPE_PRICE_MONTHLY       # Stripe price ID for monthly plan
STRIPE_PRICE_YEARLY        # Stripe price ID for yearly plan
ANTHROPIC_API_KEY          # Claude API for Akashic analysis
KAKAO_REST_KEY             # Kakao Local keyword search for the wellness finder
                           # (/api/wellness/nearby). Unset = finder page shows a
                           # setup notice; nothing else changes.
NATAL_HOSTS                # Comma-separated hosts for 5DOracle — every form it
                           # answers on (apex and www, each domain). Unset = the
                           # standalone app is simply not reachable; nothing
                           # about 5DO changes.
NATAL_CANONICAL_HOST       # The single host users and payment providers see.
                           # The other NATAL_HOSTS 301 to it, except /api/.
                           # Unset = no redirect.
```

### 5DOracle hosts (decided)

```
NATAL_HOSTS          = 5doracle.com,www.5doracle.com,5doracle.app,www.5doracle.app
NATAL_CANONICAL_HOST = 5doracle.com
```

`5doracle.com` (apex, no www) is what users, receipts and payment callbacks see.
The other three 301 to it. `.app` is on the HSTS preload list, so it is
unreachable — not merely warned about — until its certificate issues; do not
launch on it.

### Why 5DOracle needs one canonical host

It answers on two domains, which is two browser origins, and a Supabase session
lives in one origin's storage: sign in on `.com` and you are signed out on
`.app`, with a paid chart apparently gone. `NATAL_CANONICAL_HOST` collapses them.

`/api/` is exempt from that redirect on purpose. Payment providers post to a
fixed URL and do not follow redirects — 5DO lost a Stripe webhook to exactly
this, on the apex 307. Point every callback at the canonical host anyway, but a
callback arriving elsewhere is answered rather than moved.

## Key Constraints

- **iOS audio**: `<audio>.volume` is read-only on iOS. Crossfade uses Web Audio API GainNode on desktop/Android, simulation fallback on iOS. Never connect main player to AudioContext (breaks background playback).
- **Visualizer**: Hybrid — real AnalyserNode on desktop/Android, CSS simulation on iOS. Detection via `_isIOS` flag.
- **Divine_Tunes folder**: Mixer panel hidden when playing tracks from this category. BGM disabled.
- **5do.html is a god file**: ~4,400 lines. Known issue tracked in REFACTOR_PLAN.md. Avoid making it larger; prefer extracting to `/js/` modules.
- **No build step**: All frontend JS is plain ES5/ES6 loaded via `<script>` tags. Akashic sub-app uses Babel transpilation via CDN for JSX.
- **Normal/QTX dual output**: Tracks have two versions — `filename.mp3` (normal, 5kHz lowpass + compression) and `filename_qtx.mp3` (PEMF optimized). Toggle in player switches URL. `_qtx` files filtered from library listing.

## 5DO Design System (Apple HIG)

### 컬러 토큰 (Dark Theme First)
- --bg: #0A0A0F (기본 배경)
- --bg-elevated: #141420 (높은 레벨 배경)
- --bg-card: #1A1A2E (카드 배경)
- --surface: #252540 (입력필드, 비활성 요소)
- --border: #2A2A45 (구분선, 테두리)
- --primary: #7C5CFC (메인 CTA, 활성 탭, 주요 강조)
- --primary-light: #9B7FFF
- --primary-dark: #5A3AD9
- --secondary: #3ECFCF (보조 강조, 상태 라벨)
- --accent: #FF6B9D (포인트)
- --accent-warm: #FFB86C (알림, 배지)
- --success: #4ADE80
- --warning: #FBBF24
- --error: #F87171
- --text-primary: #F0F0FF
- --text-secondary: #A0A0C0
- --text-tertiary: #6B6B8D
- --glass: rgba(26, 26, 46, 0.7) (블러 오버레이)

### 타이포그래피
- Display: SF Pro Display, 32-56px, weight 800, tracking -2
- Title 1: SF Pro Display, 24px, weight 700, tracking -0.5
- Title 2: SF Pro Display, 20px, weight 700
- Title 3: SF Pro Display, 18px, weight 600
- Body: SF Pro Text, 15px, weight 400, line-height 1.5
- Caption: SF Pro Text, 12px, weight 400
- Overline: SF Mono, 11px, weight 600, tracking 1, uppercase

### 간격 체계
- Base unit: 4px (모든 간격은 4의 배수)
- Content margin: 16px
- Card padding: 16-24px
- Section gap: 32-48px
- Touch target: 최소 44x44pt

### 컴포넌트 규칙
- 버튼: Primary(gradient #7C5CFC→#5A3AD9), Secondary(solid #252540), Destructive(solid #F87171)
- 카드: border-radius 14px, 1px border, bg-card 배경
- 입력: 48px 높이, 14px radius, surface 배경
- 아이콘: Lucide 또는 SF Symbols, 20px 기본

### 네비게이션 (iOS Tab Bar)
5개 탭: Home, Explore, Akashic(중앙), Library, Profile
Player는 bottom sheet → full screen modal

### 접근성
- WCAG AA 준수 (텍스트 대비 4.5:1, UI 대비 3:1)
- Dynamic Type 지원
- VoiceOver label + hint 필수
- Reduce Motion 대응 필수

### 다국어
- 한국어/영어 토글 지원
- 레이아웃 리플로우 없이 언어 전환
