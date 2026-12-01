# AI Ads Manager

An autonomous AI advertising SaaS for Facebook and Instagram. It is built with HTML, CSS and vanilla JavaScript (no framework and no build step), with Supabase as the backend and Cloudflare Pages for hosting. It supports **English and Arabic**, with a full right-to-left (RTL) layout for Arabic.

> **Status:** All 5 phases are complete (v0.5.0): authentication, Meta connection, creative uploads, AI creative analysis, the AI campaign wizard, publishing through the Meta Marketing API, reporting and analytics, rule-bounded AI optimization, scheduled jobs, Meta webhooks, **prepaid billing with 7 payment methods (Qi Card, FIB, ZainCash, Stripe, PayPal, bank transfer, simulated), team members with roles, the notifications page, the full admin area and the public pricing/features/about/contact pages**, all in English and Arabic.

**Setup on macOS Big Sur 11.7.11:** follow **[docs/SETUP-BIG-SUR.md](docs/SETUP-BIG-SUR.md)** step by step.

---

## 1. Architecture

```
 Browser (HTML/CSS/JS ES modules)                   Cloudflare Pages (static hosting, HTTPS, _headers)
 ├─ supabase-js (anon key only) ──── RLS-protected ───► Supabase Postgres  (21 tables + RLS)
 │                                                     Supabase Storage   (private "creatives" bucket)
 │                                                     Supabase Auth      (email + password)
 └─ fetch /functions/v1/* + user JWT ───────────────► Supabase Edge Functions (Deno, server-side)
                                                        ├─ meta-oauth     → Facebook Login, encrypted tokens
                                                        ├─ meta-accounts  → ad accounts / Pages / Instagram sync
                                                        ├─ ai-analysis    → AI creative review + AI campaign plan
                                                        ├─ meta-campaigns → build / publish / pause / delete / status
                                                        ├─ meta-insights  → daily performance + review status
                                                        ├─ ai-optimization→ bounded budget changes / pauses, proposals
                                                        └─ meta-webhooks  ← Meta ad-account events (signed)
 pg_cron (Supabase) ── every 3 h → meta-insights · every 6 h → ai-optimization · daily cleanup
                                                                │
                                                                ├──► Meta Marketing API (Graph v26.0, configurable)
                                                                └──► OpenAI API
```

**Key decisions**

| Decision | Why |
|---|---|
| **One server tier: Supabase Edge Functions** (no Cloudflare Workers) | Avoids duplicating logic. Cloudflare's local Workers tooling (`wrangler`/`workerd`) requires macOS 13.5+, so it can't run on Big Sur. |
| **Cloudflare Pages via Git integration** | Deploys without installing any CLI on the Mac. |
| **Edge Functions deployed by GitHub Actions** | The current Supabase CLI is built with Go ≥ 1.25, which needs macOS 12+. GitHub's Linux runners deploy instead. |
| **No bundler or npm dependencies in the app** | supabase-js loads as an ES module from jsDelivr. Nothing to compile, and nothing that can break on an old macOS. |
| **Budget limits enforced in the database** | `CHECK` constraints and triggers mean even a buggy client or function can't enable publishing without spending caps. |
| **Simulation mode** (`META_SIMULATION=true`, `AI_SIMULATION=true`) | Lets you develop the full flow before Meta App Review or without an OpenAI key. Every simulated record is flagged `is_simulated` and labelled in the UI. |
| **AI proposes, the server decides** | The AI returns strict JSON (OpenAI Structured Outputs). The server clamps it to the customer's limits, checks every value against Meta's rules, and looks up interests and cities in Meta's catalog. Invented targeting is discarded. |
| **Lifetime budget + end date** | The ad set gets a lifetime budget equal to the approved maximum, so Meta itself cannot spend more than the customer authorized. |
| **Create paused, publish separately** | Everything is created on Meta in the PAUSED state. Publishing is a second, guarded step, and "created" is never shown as "approved". |

**Security model**
- The browser only holds the Supabase **anon/publishable key**. Row Level Security isolates each customer's data.
- Meta tokens are **AES-256-GCM encrypted** and readable only by the service role. Token columns are excluded from client `SELECT` permissions.
- OAuth uses a single-use, 10-minute `state` (CSRF protection). Meta calls include `appsecret_proof`.
- Customers cannot change their own role, ownership, subscription or campaign rows. Those are written server-side only.
- Rate limiting runs in Postgres for the functions. Uploads are validated in the browser **and** by bucket MIME/size rules.
- Every guard-rail change and every Meta connection or disconnection is written to `audit_logs`.

---

## 2. File structure

```
ai-ads-manager/
├── public/                          ← everything deployed to Cloudflare Pages (public!)
│   ├── index.html                   landing page
│   ├── login.html · register.html · forgot-password.html · reset-password.html
│   ├── privacy.html · terms.html · data-deletion.html   (bilingual; required by Meta App Review)
│   ├── pricing.html · features.html · about.html · contact.html   public marketing pages
│   ├── 404.html
│   ├── _headers                     CSP, HSTS, frame/referrer policies, caching
│   ├── dashboard/
│   │   ├── dashboard.html           usage stats, setup checklist, automation, notifications
│   │   ├── connected-accounts.html  connect/sync/disconnect Meta, choose ad account & Page
│   │   ├── creative-library.html    drag-and-drop upload with progress, previews, archive/delete
│   │   ├── ai-analysis.html         AI creative report (score, hook, quality, CTA, policy risks, fixes)
│   │   ├── campaign-create.html     4-step wizard: creative → goal & budget → AI plan → launch
│   │   ├── campaign-manager.html    campaign list with status filter
│   │   ├── campaign-details.html    status, actions, audience, ad preview, performance, optimization log
│   │   ├── analytics.html           KPIs, daily charts, spend by campaign, AI optimization activity
│   │   ├── settings.html            business profile + autonomous publishing & budget limits
│   │   ├── billing.html             plan, usage, monthly/yearly plans, payment method, FIB QR, bank transfer, history
│   │   ├── team.html                members, roles, invitation links
│   │   ├── accept-invite.html       joins a business from an invitation link
│   │   ├── notifications.html       all notifications, unread filter, mark as read
│   │   └── profile.html             name, language, time zone, password, sign out everywhere
│   ├── admin/
│   │   ├── dashboard.html           platform counts, recent users, contact messages, audit log
│   │   ├── users.html               search, suspend / unsuspend, grant / revoke admin
│   │   ├── subscriptions.html       subscriptions, manual override, bank transfers to confirm, orders
│   │   ├── campaigns.html           every campaign on the platform
│   │   ├── ai-usage.html            AI analyses, plans, optimization reviews and tokens per business
│   │   ├── audit-logs.html          filterable audit trail
│   │   └── settings.html            maintenance, Meta API version, payment methods, plan prices & limits
│   └── assets/
│       ├── css/
│       │   ├── main.css             design tokens (CSS variables), themes, RTL rules, public layout
│       │   ├── components.css       buttons, forms, cards, badges, tables, toasts, dialogs, switches
│       │   ├── dashboard.css        app shell: sidebar, top bar, stats, lists, creative grid
│       │   └── responsive.css       tablet & mobile layouts (off-canvas sidebar)
│       ├── images/favicon.svg
│       └── js/
│           ├── config.js            PUBLIC config (Supabase URL + anon key) ← edit this
│           ├── theme-init.js        sets theme + lang/dir before first paint (no flash)
│           ├── i18n.js              translation engine (data-i18n attributes, t(), RTL)
│           ├── i18n/en.js           English dictionary
│           ├── i18n/ar.js           Arabic dictionary
│           ├── supabase.js          shared Supabase client
│           ├── auth.js              sign up/in/out, password reset, route guard
│           ├── api.js               calls Edge Functions with the user's JWT
│           ├── ui.js                toasts, dialogs, validation, formatting, app shell
│           ├── app.js               common bootstrap for authenticated pages (+ role guards)
│           ├── business.js          active workspace (business) and team-role helpers
│           ├── admin-common.js      table / filter helpers for admin pages
│           ├── creative-upload.js   file validation, metadata, upload with progress
│           ├── video-frames.js      extracts JPEG stills from videos in the browser for AI analysis
│           ├── analysis-view.js     renders the AI analysis report; runs an analysis
│           ├── campaigns.js         campaign status badges, formatting, server actions
│           ├── charts.js            dependency-free SVG line & bar charts (tooltips, keyboard, table view)
│           ├── performance.js       loads daily results; totals, KPI tiles, chart series
│           ├── optimization-log.js  AI decision list with Apply / Dismiss
│           └── pages/*.js           one script per page
│
├── supabase/                        ← private server code (never served to browsers)
│   ├── migrations/
│   │   ├── 0001_core_schema.sql     21 tables + oauth_states + rate limits, constraints, indexes
│   │   ├── 0002_functions_rls.sql   helper functions, triggers, Row Level Security
│   │   ├── 0003_storage.sql         private "creatives" bucket + storage policies
│   │   ├── 0004_seed_settings.sql   plan limits, upload limits, API version, maintenance flag
│   │   ├── 0005_phase3_campaigns.sql campaign build state, Page/IG links, frames, committed-spend function
│   │   ├── 0006_phase4_optimization.sql optimization states, webhook events, performance totals
│   │   └── 0007_phase5_billing_teams.sql team members & invitations, role-based RLS, payment orders,
│   │                                activate_order, billing housekeeping, IQD prices, contact messages
│   ├── functions/
│   │   ├── _shared/                 http, supabase, crypto, meta client, meta-connection,
│   │   │                            openai (Responses API + Structured Outputs), campaign-rules (guard rails),
│   │   │                            payments/ (stripe, paypal, iraq = Qi Card + FIB + ZainCash, bank transfer, simulated)
│   │   ├── meta-oauth/index.ts      Facebook Login start / callback / disconnect
│   │   ├── meta-accounts/index.ts   sync ad accounts, Pages, Instagram accounts
│   │   ├── ai-analysis/index.ts     analyze a creative; generate + validate a campaign plan
│   │   ├── meta-campaigns/index.ts  build (resumable), publish, pause, delete, refresh status
│   │   ├── meta-insights/index.ts   daily Insights import (manual + scheduled)
│   │   ├── ai-optimization/index.ts review / execute / propose changes within the rules
│   │   ├── meta-webhooks/index.ts   verified Meta webhooks → instant status refresh
│   │   ├── billing/index.ts         plan options, checkout, status check, cancel, simulated payment
│   │   ├── billing-webhooks/index.ts payment notifications (verified, then re-checked with the provider)
│   │   ├── team/index.ts            list, invite, accept, change role, remove, leave
│   │   ├── admin/index.ts           suspend users, grant admin, override subscriptions, confirm transfers
│   │   ├── contact/index.ts         public contact form (rate limited, honeypot)
│   │   └── tests/                   23 Deno unit tests (guard rails, optimization, insights, OpenAI, payments)
│   └── config.toml                  function settings (verify_jwt) for the CLI in CI
│
├── scripts/
│   ├── serve.js                     zero-dependency local server (applies _headers)
│   ├── check-env.sh                 verifies macOS/Node/git/VS Code setup
│   ├── i18n-check.mjs               fails if any English/Arabic key is missing
│   └── schedule-jobs.sql            pg_cron jobs (fill in your project ref + cron secret, run once)
│
├── docs/SETUP-BIG-SUR.md            full step-by-step guide (macOS 11.7.11 + VS Code)
├── .github/workflows/deploy-edge-functions.yml
├── .vscode/settings.json · extensions.json
├── .env.example                     every secret you'll need, with where it goes
├── .gitignore
└── package.json                     npm scripts only, no dependencies
```

`wrangler.toml` from the original spec is intentionally omitted: there are no Cloudflare Workers in this architecture, and Pages is configured in the Cloudflare dashboard.

---

## 3. Quick start

```bash
cd ~/Projects/ai-ads-manager
npm run check:env        # verify Big Sur, Node 22, git
npm run dev              # → http://localhost:5173
npm run i18n:check       # verify English/Arabic translations are complete
npm run lint:js          # syntax-check all JavaScript
```

Before the app works you must:
1. Create a Supabase project and run the 5 SQL files in order.
2. Put your Supabase URL and anon key in `public/assets/js/config.js`.
3. Deploy the Edge Functions and set their secrets.

All of this is covered in **[docs/SETUP-BIG-SUR.md](docs/SETUP-BIG-SUR.md)**.

---

## 4. Languages (English / Arabic)

- **Switching:** the button in every header (`العربية` / `English`), or Profile → Language. The choice is saved in the browser and in `profiles.locale`, so it follows the user across devices.
- **First visit:** the language comes from the browser's language setting.
- **RTL:** `<html dir="rtl">` is set before first paint. CSS uses logical properties (`inset-inline-start`, `border-inline-end`, …), so the sidebar, toasts, menus and switches mirror automatically.
- **Arabic typography:** uses the system Arabic fonts (SF Arabic / Geeza Pro on macOS, Segoe UI/Tahoma on Windows) with no letter-spacing and no upper-casing. IDs, emails and URLs stay left-to-right.
- **Server text:** Edge Function error *codes* are translated in the browser. Database notifications are written in the user's language.
- **Adding text:** add the key to **both** `i18n/en.js` and `i18n/ar.js`, use `data-i18n="key"` in HTML or `t('key')` in JS, then run `npm run i18n:check`.
- **Auth emails** (confirm sign-up, reset password) are sent by Supabase. Translate them in Supabase → Authentication → Email Templates.

---

## 5. Roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 | Architecture, file structure, Big Sur environment, setup | ✅ |
| 2 | Database + RLS, auth, app shell, Meta OAuth (live/simulated), account sync, creative uploads, guard rails, admin overview, EN/AR | ✅ |
| 3 | AI creative analysis, AI campaign wizard, Meta campaign build/publish/pause/delete/status, campaign manager & details | ✅ |
| 4 | Daily reporting, analytics charts, AI optimization (automatic or approve-first), scheduled jobs, Meta webhooks | ✅ |
| 5 | Prepaid billing (Qi Card, FIB, ZainCash, Stripe, PayPal, bank transfer, simulated), payment webhooks, team members & roles, notifications page, full admin area, public pricing/features/about/contact | ✅ |

---

## 6. How Phase 3 works

1. **Analyze** (`ai-analysis` → `analyze`): images are sent as-is. For videos the browser extracts up to 7 stills (the opening frame is the "hook") and the AI reviews those. Audio is not analyzed. The output is strict JSON with scores, verdict, improvements and policy risks, written in the user's language. Counts toward the plan's monthly AI limit.
2. **Plan** (`ai-analysis` → `recommend`): the customer gives a goal (traffic or awareness), link, countries/city, optional ages, maximum daily budget, duration and ad language. The AI proposes the configuration, and then the server:
   - fixes the objective to the customer's goal,
   - clamps the budget and duration to the customer's input **and** Settings caps,
   - looks up interests and cities in Meta's targeting search and drops anything not found,
   - refuses special ad categories (housing, employment, financial, political),
   - returns `validated`, `needs_clarification` (with the AI's questions) or `rejected`.
3. **Launch** (`meta-campaigns` → `create`): media upload → campaign → ad set (lifetime budget, explicit `advantage_audience: 0`, `is_adset_budget_sharing_enabled: false`) → creative → ad, all **PAUSED**. Each step's Meta ID is saved, so a failure or slow video processing can be resumed with **Continue setup**.
4. **Publish** is allowed only when autonomous publishing is on and acknowledged, daily and monthly caps exist, the budget fits the caps **including money already committed this month**, the subscription is active, and maintenance mode is off. Then status = *in review* until Meta reports the ad ACTIVE (**Check status**, also refreshed when the page opens).

Supported now: objectives **Traffic** (link clicks) and **Awareness** (reach/impressions), single image or video ads, Facebook + Instagram placements. Leads and Sales objectives need a lead form or pixel and are planned for later.

## 7. How Phase 4 works

**Reporting (`meta-insights`).** Every 3 hours, and on **Update now**, the job:
- reads each live campaign's review status (and notifies the owner when an ad is approved, rejected or has issues),
- imports daily results from the Insights API: impressions, reach, link clicks, spend, leads, purchases, ROAS. The first sync covers the whole campaign; later syncs re-read the last 3 days because Meta attributes late conversions.

Meta webhooks (`with_issues_ad_objects`, `in_process_ad_objects`) trigger the same status refresh immediately.

**Optimization (`ai-optimization`).** Every 6 hours, for each *active* campaign:
1. **Gate:** nothing happens until the campaign has your minimum days of data and minimum impressions, your minimum hours since the last change have passed, and the plan's monthly optimization limit isn't used up.
2. **Your rules first:** if CTR falls below, or cost per result rises above, the thresholds you set in Settings, the campaign is paused.
3. **AI suggestion:** otherwise the AI picks keep / increase / decrease / pause (strict JSON), citing the numbers.
4. **Bounds:** an increase is capped by your max % per change, the lifetime cap, the daily cap × duration, and the monthly cap *including other running campaigns*. A decrease never goes below money already spent.
5. **Execute or propose:** with **Autonomous optimization ON** the change is applied on Meta and logged as *Done automatically*. With it OFF, the change is stored as a proposal for you to **Apply** (re-checked against today's limits) or **Dismiss**.

Every decision, including skipped reviews when you click **Review now**, appears in the optimization activity log with its reason and the AI's rationale.

**Charts.** These are plain SVG with no chart library, following the project's data-viz rules: one axis per chart (spend and clicks are separate charts), hover and keyboard tooltips, a table view for every chart, colours validated for colour-blind safety in light and dark mode. Time runs left to right in both languages.

## 8. How Phase 5 works

**Plans are prepaid.** A customer buys 1 month or 12 months (yearly = monthly price × 10 by default, set in Admin → Platform settings). Nothing renews automatically, which works the same way for cards, wallets and bank transfers. Buying the same plan again adds time to the current period; a different plan starts now. Three days before the end, the owner gets a reminder; at the end the plan expires and publishing/AI actions stop (data is kept).

**Payment flow.**
1. The owner picks a plan, period and method on **Billing**. The server (`billing` → `checkout`) prices the order from `plan_limits` (USD or IQD, depending on the method), stores a `payment_orders` row and asks the provider to start a payment.
2. Qi Card, ZainCash, Stripe and PayPal return a hosted payment page; the browser goes there. **FIB** returns a QR code and a readable code; the page shows them and checks every 5 s. **Bank transfer** shows your bank details and a reference such as `AIA-7F3K2Q9D`; an admin confirms it in **Admin → Subscriptions**.
3. The provider calls `billing-webhooks`, and the customer returns to `billing.html?order=…`. **Both are only hints:** the server always asks the provider's API for the real status (and checks the amount) before calling `activate_order`, which is atomic and idempotent. A forged webhook or URL can't activate a plan.
4. Card numbers never touch this app. Only provider references are stored.

| Method | Currency | Who can use it |
|---|---|---|
| Qi Card (Visa/Mastercard) | IQD | Merchant account with Qi Card (Iraq) |
| FIB (First Iraqi Bank) | IQD | FIB business account + Online Shop API credentials |
| ZainCash | IQD | ZainCash merchant account |
| Stripe | USD | Company in a [Stripe-supported country](https://stripe.com/global) — **Iraq is not supported** |
| PayPal | USD | Business account in a country where PayPal can receive payments — **Iraq is not supported** |
| Bank transfer | IQD | Anyone; confirmed manually by an admin |
| Simulated | USD | Testing only (`BILLING_SIMULATION=true`) |

A method appears to customers only when it is switched on in **Admin → Platform settings** *and* its secrets are set. Ask each Iraqi provider for production base URLs and credentials; the defaults point to their test environments.

**Teams.** Each business has one owner and up to *plan users* members (pending invitations count too). Roles:

| Role | Can |
|---|---|
| Viewer | See everything in the business |
| Editor | + upload creatives, run AI analyses, create campaign drafts, run reviews |
| Admin | + connect Meta, change settings & limits, approve optimization proposals, see billing history |
| Owner | + buy plans, invite / remove members, change roles |

The owner creates an invitation on **Team** and sends the link (valid 7 days, single use; only a hash is stored). The invitee signs in or registers with the invited email and accepts. A person in several businesses switches between them in the sidebar. Roles are enforced by RLS in the database and again in every Edge Function; the UI only disables what you can't use.

**Admin area.** Users (suspend also bans the Supabase Auth user), Subscriptions (manual override, bank-transfer confirmation), All campaigns, AI usage per business, Audit logs with filters, and Platform settings (maintenance mode, Meta API version, payment methods, bank details, plan prices and limits). Every admin change is written to the audit log, including settings edits (by a database trigger).

## 9. Important notes

- **Meta App Review:** live mode needs `ads_management`, `ads_read`, `business_management`, `pages_show_list`, `pages_read_engagement`, `pages_manage_ads` and `instagram_basic` to be approved (Advanced Access), plus **Business Verification**. Until then, only app admins/testers can connect. Use simulation mode for development.
- **Campaign created ≠ ad approved.** The app shows "In review" until Meta reports the ad ACTIVE, and shows Meta's feedback if an ad is rejected.
- **No guaranteed results:** the UI and terms never promise conversions or sales.
- **Node.js 22 reaches end-of-life in April 2027.** Newer Node versions need macOS 13.5+. Plan a macOS upgrade, or keep Node 22 only for local serving, since nothing here runs Node in production.
