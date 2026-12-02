# Setup guide: macOS Big Sur 11.7.11 + Visual Studio Code

This guide starts from an empty folder and ends with the app live on your own domain. Every command runs in **Terminal** (Applications → Utilities → Terminal). Nothing here needs Docker, Homebrew, virtualization or macOS 12+.

**Compatibility summary (checked November 2026)**

| Tool | Version to use | Why |
|---|---|---|
| Node.js | **22 LTS** (22.x) | Official Node 24+ binaries require macOS 13.5+. Node 22 is supported until April 2027. |
| VS Code | **1.106** (last version for Big Sur) | Updates for Big Sur stopped after 1.106. Turn off auto-update. |
| Git | Apple Command Line Tools | `xcode-select --install` works on Big Sur. |
| Supabase CLI | not installed locally | Built with Go ≥ 1.25, which needs macOS 12+. GitHub Actions runs it instead. |
| Wrangler (Cloudflare CLI) | not installed locally | Requires macOS 13.5+. Pages deploys from GitHub instead. |
| Browser | Safari 16+, Chrome or Firefox | Needs ES modules, `<dialog>` and CSS logical properties. |

---

## Step 1: Check the macOS version

```bash
sw_vers
```
Expected: `ProductVersion: 11.7.11`.

## Step 2: Check the CPU architecture

```bash
uname -m
```
`x86_64` = Intel Mac, `arm64` = Apple Silicon (M1). Both work. If an M1 prints `x86_64`, Terminal is running under Rosetta: Finder → Applications → Utilities → Terminal → Get Info → untick "Open using Rosetta".

## Step 3: Install Node.js 22 LTS

**Option A: Official installer (simplest).**
1. Open https://nodejs.org/en/download and choose **v22 (LTS)** → **macOS Installer (.pkg)**. Older 22.x installers are at https://nodejs.org/dist/latest-v22.x/ (`node-v22.x.x.pkg`).
2. Double-click the `.pkg` and follow the steps.

**Option B: nvm (lets you switch versions later).**
```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
# close and reopen Terminal, then:
nvm install 22
nvm alias default 22
```

Verify:
```bash
node -v    # v22.x.x
npm -v     # 10.x
```
⚠️ Do **not** install Node 24 or 25. Their official builds target macOS 13.5+ and may crash or fail on Big Sur.

## Step 4: Install a compatible VS Code (1.106)

1. Open https://code.visualstudio.com/updates/v1_106 and use the **macOS Universal** download link at the top of the page.
2. Unzip it and drag **Visual Studio Code.app** to **Applications**.
3. **Turn off updates** so it never installs a version that won't run on Big Sur: VS Code → Code → Settings → Settings → search `update mode` → set to **none**. The project's `.vscode/settings.json` also sets this.
4. Add the `code` command: press `Cmd+Shift+P`, type **Shell Command: Install 'code' command in PATH**, press Enter.

If VS Code won't start, delete it and install the **1.105** build from https://code.visualstudio.com/updates/v1_105 instead.

Install git (needed for GitHub):
```bash
xcode-select --install     # click "Install" in the dialog; skip if it says already installed
git --version
```

## Step 5: Create the project directory

```bash
mkdir -p ~/Projects
cd ~/Projects
```
Unzip the project here so you have `~/Projects/ai-ads-manager`:
```bash
unzip ~/Downloads/ai-ads-manager.zip -d ~/Projects
cd ~/Projects/ai-ads-manager
ls
```

## Step 6: Open it in VS Code

```bash
code .
```
Accept the suggested extensions if you want them (ESLint, Deno, Live Server). None are required.

## Step 7: Initialize npm

`package.json` is already included and has **no dependencies**, so there is nothing to install. Check it works:
```bash
npm run check:env
```
To start a project from scratch instead you would run `npm init -y`, but don't run it here: it would overwrite the scripts.

## Step 8: The file structure

The full tree is already in place. It's explained in [README.md](../README.md#2-file-structure). To see it:
```bash
find . -type f -not -path './.git/*' | sort
```

## Step 9: Configure Supabase

1. Go to https://supabase.com/dashboard and create a **New project**. Pick a region close to your users (e.g. Frankfurt for Iraq/Gulf) and save the database password.
2. **Project Settings → API (or API Keys):** copy the **Project URL** and the **anon / publishable key**.
3. In VS Code, open `public/assets/js/config.js` and replace:
   ```js
   SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co',
   SUPABASE_ANON_KEY: 'YOUR-SUPABASE-ANON-OR-PUBLISHABLE-KEY',
   ```
   ⚠️ Never put the **service_role / secret** key here.
4. **Authentication → URL Configuration:**
   - Site URL: `http://localhost:5173` for now (change it to your domain in Step 16).
   - Redirect URLs: add `http://localhost:5173/**`
5. **Authentication → Sign In / Providers → Email:** keep it enabled. "Confirm email" is recommended (on).
6. *(Optional, for Arabic users)* **Authentication → Email Templates:** translate the confirmation and reset emails.
7. **Storage → Settings:** the Free plan's global upload limit is 50 MB. Raise it on a paid plan if you need videos up to 500 MB.

## Step 10: Run the SQL migrations

In Supabase: **SQL Editor → New query**. For each file **in this order**:

1. Open the file in VS Code, `Cmd+A`, `Cmd+C`.
2. Paste it into the SQL Editor and click **Run**.
3. Wait for "Success. No rows returned".

| Order | File |
|---|---|
| 1 | `supabase/migrations/0001_core_schema.sql` |
| 2 | `supabase/migrations/0002_functions_rls.sql` |
| 3 | `supabase/migrations/0003_storage.sql` |
| 4 | `supabase/migrations/0004_seed_settings.sql` |
| 5 | `supabase/migrations/0005_phase3_campaigns.sql` |
| 6 | `supabase/migrations/0006_phase4_optimization.sql` |
| 7 | `supabase/migrations/0007_phase5_billing_teams.sql` |

Verify in **Table Editor**: you should see 28 tables. (Upgrading? Run only the files you haven't run yet, e.g. just 7.) Each one should show a shield icon (RLS enabled).

After you register your first account (Step 14), make yourself an admin by running this in the SQL Editor:
```sql
insert into public.user_roles (user_id, role)
select id, 'admin' from auth.users where email = 'you@example.com'
on conflict do nothing;
```

## Step 11: Configure the Meta Developer App

You can **skip this for now** and use simulation mode (Step 13). When you're ready for real accounts:

1. https://developers.facebook.com/apps → **Create app** → use case **"Create & manage ads with Marketing API"** (or type **Business**) → link your Business portfolio.
2. Add the **Facebook Login for Business** product (or Facebook Login).
3. **Facebook Login → Settings → Valid OAuth Redirect URIs:**
   ```
   https://YOUR-PROJECT-REF.supabase.co/functions/v1/meta-oauth
   ```
4. **App settings → Basic:** add the App domain, **Privacy Policy URL** (`https://your-domain.com/privacy.html`), **User data deletion** → Instructions URL (`https://your-domain.com/data-deletion.html`) and Terms URL. Copy the **App ID** and **App Secret**.
5. *(Login for Business)* Create a **Configuration** that requests the permissions below and copy its **Configuration ID** (`META_LOGIN_CONFIG_ID`).
6. Permissions used: `ads_management, ads_read, business_management, pages_show_list, pages_read_engagement`. Add `pages_manage_ads` or `instagram_basic` only after Meta enables and approves them for the app.
7. While the app is in development mode, only people with a role on the app can connect. For customers you need **App Review (Advanced Access)** and **Business Verification**. Plan for this early, as it can take weeks.

## Step 12: Configure the OpenAI API

Used for creative analysis and campaign planning. Create a key at https://platform.openai.com/api-keys, set a monthly **usage limit** under Billing, and store it **only** as the Edge Function secret `OPENAI_API_KEY` (Step 13). Never put it in `config.js`.

- `OPENAI_MODEL` defaults to `gpt-5.5`. Change the secret to use another vision-capable model that supports Structured Outputs.
- No key yet? Set `AI_SIMULATION=true` to get clearly labelled sample analyses and plans.

## Step 13: Deploy Edge Functions + secrets (no CLI on the Mac)

**13a. Generate the token encryption key**
```bash
openssl rand -base64 32
```
Copy the output.

**13b. Set the secrets:** Supabase → **Edge Functions → Secrets** (or *Manage secrets*). Add:

| Name | Value |
|---|---|
| `APP_URL` | `http://localhost:5173` (later `https://your-domain.com`) |
| `ALLOWED_ORIGINS` | `http://localhost:5173` (later add `,https://your-domain.com`) |
| `TOKEN_ENCRYPTION_KEY` | output of 13a |
| `META_SIMULATION` | `true` (switch to `false` when the Meta app is ready) |
| `META_API_VERSION` | `v26.0` |
| `META_APP_ID` / `META_APP_SECRET` | from Step 11 (live mode only) |
| `META_REDIRECT_URI` | `https://YOUR-PROJECT-REF.supabase.co/functions/v1/meta-oauth` |
| `META_LOGIN_CONFIG_ID` | optional, from Step 11.5 |
| `OPENAI_API_KEY` | from Step 12 |
| `OPENAI_MODEL` | `gpt-5.5` (optional) |
| `AI_SIMULATION` | `true` until you add an OpenAI key, then `false` |
| `CRON_SECRET` | output of `openssl rand -hex 32` (used by scheduled jobs, Step 13e) |
| `META_WEBHOOK_VERIFY_TOKEN` | output of `openssl rand -hex 16` (Step 13f) |
| `BILLING_SIMULATION` | `true` to offer the "Simulated payment" method for testing; `false` in production |

Payment methods (Step 13g). Add only the ones you have merchant accounts for:

| Name | Value |
|---|---|
| `QICARD_BASE_URL` · `QICARD_USERNAME` · `QICARD_PASSWORD` · `QICARD_TERMINAL_ID` | from Qi Card (test base: `https://uat-sandbox-3ds-api.qi.iq/api/v1`) |
| `FIB_BASE_URL` · `FIB_CLIENT_ID` · `FIB_CLIENT_SECRET` | from FIB (test base: `https://fib.stage.fib.iq`) |
| `ZAINCASH_BASE_URL` · `ZAINCASH_CLIENT_ID` · `ZAINCASH_CLIENT_SECRET` · `ZAINCASH_API_KEY` · `ZAINCASH_SERVICE_TYPE` · `ZAINCASH_SCOPE` | from ZainCash's merchant portal |
| `STRIPE_SECRET_KEY` · `STRIPE_WEBHOOK_SECRET` | Stripe dashboard → Developers (needs a company in a supported country) |
| `PAYPAL_CLIENT_ID` · `PAYPAL_CLIENT_SECRET` · `PAYPAL_ENV` | developer.paypal.com → Apps; `PAYPAL_ENV` = `sandbox` or `live` |

⚠️ Don't change `TOKEN_ENCRYPTION_KEY` after users connect. Existing tokens couldn't be decrypted and users would have to reconnect.

**13c. Push the code to GitHub**
1. Create an **empty private** repository at https://github.com/new (no README).
2. In Terminal:
```bash
cd ~/Projects/ai-ads-manager
git init
git add .
git status            # make sure no .env file is listed
git commit -m "AI Ads Manager: phases 1-2"
git branch -M main
git remote add origin https://github.com/YOUR-USER/ai-ads-manager.git
git push -u origin main
```
When asked for a password, use a **GitHub Personal Access Token** (GitHub → Settings → Developer settings → Tokens), not your account password.

**13d. Let GitHub deploy the functions**
1. Create a Supabase access token: https://supabase.com/dashboard/account/tokens
2. GitHub repo → **Settings → Secrets and variables → Actions → New repository secret**:
   - `SUPABASE_ACCESS_TOKEN` = the token
   - `SUPABASE_PROJECT_REF` = the id in your project URL (`https://<ref>.supabase.co`)
3. **Actions** tab → *Deploy Supabase Edge Functions* → **Run workflow**. It also runs automatically on every push that changes `supabase/functions/`.
4. Check Supabase → **Edge Functions**: `meta-oauth`, `meta-accounts`, `ai-analysis`, `meta-campaigns`, `meta-insights`, `ai-optimization`, `meta-webhooks`, `billing`, `billing-webhooks`, `team`, `admin` and `contact` should be listed. Confirm **"Verify JWT" is OFF** for all twelve: the functions check the caller themselves (user session, cron secret, provider signature, or nothing for the public contact form, which is rate limited).

**13e. Schedule the automatic jobs (pg_cron)**
1. Supabase → **Integrations → Cron** → enable (or Database → Extensions → enable `pg_cron` and `pg_net`).
2. Open `scripts/schedule-jobs.sql` in VS Code. In the **SQL Editor** (not in the file you commit), replace `<PROJECT_REF>` and `<CRON_SECRET>` (the same value as the `CRON_SECRET` function secret), then **Run**.
3. Check:
   ```sql
   select jobname, schedule, active from cron.job;
   ```
   You should see `ai-ads-insights` (every 3 h), `ai-ads-optimization` (every 6 h) and `ai-ads-cleanup` (daily; also expires ended plans and sends renewal reminders). Times are UTC.
4. To run a job immediately for testing: `select public.call_edge_function('meta-insights', '{"action":"cron"}');`, then check `select status_code, content from net._http_response order by id desc limit 1;`

**13f. Meta webhooks (optional, live mode)**
1. Meta app → **Webhooks** → product **Ad Account** → Callback URL `https://YOUR-PROJECT-REF.supabase.co/functions/v1/meta-webhooks`, Verify token = your `META_WEBHOOK_VERIFY_TOKEN` → **Verify and save**.
2. Subscribe to the fields `with_issues_ad_objects` and `in_process_ad_objects`.
3. For each customer ad account, the app must be connected to receive events (`POST /act_<ID>/subscribed_apps` with the user's token). Until you automate this, the 3-hourly job still catches every status change.

**13g. Payment providers**
1. Get merchant/test credentials from each provider you want and add the secrets above.
2. Set each provider's notification (webhook) URL where it asks for one:

| Provider | Notification URL |
|---|---|
| Qi Card | sent automatically with each payment |
| FIB | sent automatically with each payment |
| ZainCash | sent automatically (redirect URL carries a signed token) |
| Stripe | Dashboard → Webhooks → `https://YOUR-PROJECT-REF.supabase.co/functions/v1/billing-webhooks?provider=stripe`, event `checkout.session.completed`; copy the signing secret into `STRIPE_WEBHOOK_SECRET` |
| PayPal | developer.paypal.com → your app → Webhooks → `…/billing-webhooks?provider=paypal`, events `CHECKOUT.ORDER.APPROVED` and `PAYMENT.CAPTURE.COMPLETED` |

3. Sign in as an admin → **Admin → Platform settings → Payment methods**: switch off any method you don't offer, set your bank details (English + Arabic) and check the plan prices (USD and IQD).
4. Start with `BILLING_SIMULATION=true` and the providers' test environments. Switch to production URLs and live keys only after a full test payment.

## Step 14: Test locally

```bash
cd ~/Projects/ai-ads-manager
npm run dev
```
Open http://localhost:5173 in Safari or Chrome and walk through the checklist:

| # | Test | Expected |
|---|---|---|
| 1 | Register | "Check your inbox". Confirming the link opens the dashboard. |
| 2 | Log out / log in | Wrong password shows "Incorrect email or password". |
| 3 | Forgot password | Email arrives. The link opens "Choose a new password". |
| 4 | Language button | The whole UI switches to Arabic, right-to-left. Reload keeps it. |
| 5 | Theme button | Dark/light switches and is remembered. |
| 6 | Connected accounts → Connect Facebook (simulation) | Returns with "SIMULATED" ad accounts and Pages. |
| 7 | Select 2 ad accounts on the trial plan | Second one is refused with the plan-limit message. |
| 8 | Settings → turn on autonomous publishing without caps | Validation error. Saving with caps + acknowledgement works. |
| 9 | Creative library → drop an MP4 and a PNG | Progress bar, then preview cards. A .gif is rejected. |
| 10 | Admin console (after Step 10 admin SQL) | Counts, users and audit log. Non-admins are redirected. |
| 11 | Narrow the window to phone width | Sidebar becomes a slide-out menu. |
| 12 | AI analysis → pick a creative → Analyze | Score, verdict, per-dimension scores, improvements. Videos show "Extracting frames…" first. |
| 13 | Create campaign → steps 1–3 | AI plan with verified interests, a budget never above your input or caps, and editable ad text with a live preview. |
| 14 | Step 2 with a budget above your daily cap | Field error. The server refuses it too. |
| 15 | Step 4 with autonomous publishing **off** | Campaign is created paused, with a "not published" explanation. |
| 16 | Turn autonomous publishing on (Settings) → Publish | Status "In review". In simulation it becomes "Active" about 2 minutes later after **Check status**. |
| 17 | Pause / Delete on the details page | Status updates. Deleted campaigns disappear from the default list. |
| 18 | Analytics → **Update now** (simulation, an active campaign) | KPIs, daily spend and clicks charts, spend by campaign, a table view for each chart. |
| 19 | Hover a chart, or Tab to it and use ← → | Crosshair and tooltip with the day's value. |
| 20 | Settings: Autonomous optimization **off** → campaign details → **Review now** | Either "No action" with a reason (e.g. not enough impressions) or a proposal with **Apply / Dismiss**. |
| 21 | Set "Pause if CTR below" to 50% → **Review now** | Campaign is paused (or a pause proposal appears), with reason "Your rule". |
| 22 | `select public.call_edge_function('ai-optimization','{"action":"cron"}');` | Function logs in Supabase show `"job":"optimization"`. |
| 23 | `BILLING_SIMULATION=true` → **Billing** → Yearly → Professional → Simulated payment → **Continue** → **Simulate successful payment** | "Payment confirmed"; plan chip shows Professional, paid until one year from today. |
| 24 | Billing → Bank transfer → Continue | Bank details + reference `AIA-…`, status "Awaiting confirmation". |
| 25 | Admin → Subscriptions → **Confirm payment** on that transfer | Order "Paid", subscription extended; the owner gets a notification. |
| 26 | Billing → Qi Card / FIB / ZainCash (test credentials) | Redirect to the provider's test page (FIB: QR code); after paying, the page shows "Payment confirmed". |
| 27 | Team → invite a second email as **Viewer** → open the link in a private window, register with that email → **Accept** | The viewer sees the business; Settings and Connect Facebook are disabled; Billing is hidden. |
| 28 | Owner: change the member to **Editor** | The member can upload creatives and run analyses but not change Settings. |
| 29 | Admin → Users → **Suspend** a test user | That user is signed out and can't sign in. |
| 30 | Public **Contact** page → send a message | It appears in Admin → Contact messages, and admins get a notification. |

**Server unit tests** (any machine with Deno, or in CI): `cd supabase/functions && deno test tests/` runs 23 tests that cover the campaign guard rails, payment security (Stripe signatures, ZainCash tokens incl. `alg: none`), pricing, optimization bounds (max % increase, every cap, never below spend, cooldowns, plan limits), the insights sync window, the simulated-spend cap and the OpenAI client.

**RLS isolation test:** register a second account in a private window. It must not see the first account's accounts or creatives. You can also test in the SQL Editor:
```sql
-- impersonate user B (find the UUID in Authentication → Users), run as one block
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"<USER-B-UUID>","role":"authenticated"}';
select count(*) from public.businesses;                -- 1 (only B's own)
select meta_user_name from public.meta_connections;    -- only B's rows
-- select * from public.meta_connections;              -- would fail: token columns are protected
rollback;
```

Other useful commands:
```bash
npm run i18n:check     # every English key has an Arabic translation
npm run lint:js        # JavaScript syntax check
PORT=8080 npm run dev  # use another port
```
Stop the server with `Ctrl+C`.

## Step 15: Deploy the website (Cloudflare Pages)

1. https://dash.cloudflare.com → **Workers & Pages → Create → Pages → Connect to Git** → choose your repository.
2. Build settings:
   - Framework preset: **None**
   - Build command: *(leave empty)*
   - Build output directory: **`public`**
3. **Save and Deploy.** You get `https://ai-ads-manager.pages.dev`.
4. Every `git push` to `main` redeploys automatically. Pull requests get preview URLs.

`public/_headers` is applied automatically (CSP, HSTS, no framing, no caching of dashboard pages).

## Step 16: Configure the custom domain

1. Cloudflare Pages project → **Custom domains → Set up a custom domain** → `app.your-domain.com` (or the root domain). If the domain's DNS is on Cloudflare, the record is created automatically. Otherwise add the CNAME it shows.
2. HTTPS certificates are issued automatically (allow a few minutes).
3. Update everything that references the URL:
   - Supabase → Authentication → URL Configuration: Site URL `https://app.your-domain.com` and Redirect URL `https://app.your-domain.com/**`
   - Edge Function secrets: `APP_URL=https://app.your-domain.com` and `ALLOWED_ORIGINS=https://app.your-domain.com,http://localhost:5173`
   - Meta app: App domains, Privacy Policy and Data deletion URLs
4. Recommended Cloudflare settings: **SSL/TLS → Full (strict)**, **Always Use HTTPS**. Add a **WAF rate-limiting rule** on `/login.html` and `/register.html` (Security → WAF → Rate limiting rules).

## Step 17: Monitor errors and logs

| Where | What you see |
|---|---|
| Supabase → **Edge Functions → (function) → Logs / Invocations** | Structured JSON logs: function, status and duration for each request, plus error details |
| Supabase → **Logs → Postgres / Auth / Storage** | Database errors, sign-in failures, upload rejections |
| Supabase → **Reports** | API, database and storage usage |
| Table `audit_logs` (or the Admin console) | Who connected/disconnected Meta and who changed budget limits |
| Cloudflare Pages → **Deployments** | Build/deploy history; roll back in one click |
| Cloudflare → **Analytics → Web Analytics** | Traffic, Core Web Vitals |
| GitHub → **Actions** | Edge Function deploy results |
| Browser → **Develop → Show Web Inspector** (Safari) / DevTools (Chrome) → Console & Network | Front-end errors |

Turn on email alerts: Supabase → Organization → Usage/billing alerts. Also set an OpenAI usage limit.

---

## Common errors and fixes

| Symptom | Cause | Fix |
|---|---|---|
| "Configuration needed" on every page | `config.js` still has placeholders | Step 9.3 |
| Blank page; console shows CSP error for `cdn.jsdelivr.net` | Edited `_headers` | Keep `https://cdn.jsdelivr.net` in `script-src` |
| `Failed to fetch` on login | Wrong Supabase URL or no internet | Check `SUPABASE_URL` and open it in the browser (should return JSON) |
| Confirmation link opens a "localhost refused" page | Site URL / Redirect URLs not set | Step 9.4 |
| `Server function "meta-oauth" is not deployed yet` | Functions not deployed | Step 13d. Check the GitHub Actions log. |
| Connect Facebook → `401` | "Verify JWT" switched on | Turn it off for both functions (Step 13d.4) |
| CORS error calling a function | Origin missing in `ALLOWED_ORIGINS` | Add the exact origin, e.g. `http://localhost:5173` |
| "Meta integration is not configured" | Live mode without app secrets | Set `META_APP_ID`, `META_APP_SECRET`, `META_REDIRECT_URI`, or `META_SIMULATION=true` |
| Facebook: "URL blocked … redirect URI" | Redirect URI mismatch | It must match `META_REDIRECT_URI` exactly (Step 11.3) |
| "Required permissions were not granted" | Permission unticked, or app not approved | Reconnect and allow all; for customers you need App Review |
| Upload fails at 50 MB | Supabase Free plan limit | Raise Storage upload limit (paid plan) |
| `.mov` preview is blank but upload works | Browser can't decode HEVC | Normal. Meta can still process it. Export as H.264 MP4 for previews. |
| `npm run dev`: `EADDRINUSE` | Port busy | `PORT=8080 npm run dev` |
| `node: bad CPU type` / crash on start | Node 24+ or wrong architecture | Install Node 22 (Step 3) |
| VS Code won't launch after an update | Auto-update to an unsupported release | Reinstall 1.106 and set `update.mode` to `none` |
| SQL: `relation "auth.users" does not exist` | Running SQL outside Supabase | Use Supabase's SQL Editor |
| SQL: `policy … already exists` | Re-running an old copy | Files are re-runnable; use the latest versions |
| Arabic text shows in English | Missing translation key | `npm run i18n:check` shows which key |
| "AI is not configured on the server" | No `OPENAI_API_KEY` | Add it, or set `AI_SIMULATION=true` |
| Video analysis: "could not read frames" | Browser can't decode the codec (often HEVC .mov) | Export as H.264 MP4 and re-upload |
| "Your business currency doesn't match the ad account currency" | Settings currency ≠ Meta ad account currency | Settings → Default currency = the ad account's currency |
| "Daily budget is below Meta's minimum" | Meta's per-account minimum | Raise the daily budget |
| Campaign stuck at "Setting up" (video) | Meta still processing the video | Wait a minute, then **Continue setup** |
| Campaign "Needs attention" | A Meta API step failed | The red box shows the step and Meta's message. Fix it, then **Continue setup** |
| Publish refused: "monthly cap" | Running campaigns + this one exceed the monthly cap | Pause or delete another campaign, or raise the cap |
| Analytics stays empty | Campaign not approved yet, or no sync has run | Wait for "Active", then **Update now**. Check that the cron jobs exist (Step 13e). |
| Cron job runs but nothing changes | `CRON_SECRET` in Vault ≠ Edge Function secret | Re-run `schedule-jobs.sql` with the same value. `net._http_response` shows 401 when they differ. |
| `function vault.create_secret does not exist` | Vault not enabled | Supabase → Integrations → Vault → enable, then re-run |
| Optimization always "No action" | Minimum days/impressions not reached yet | Expected for new campaigns. The thresholds are in Settings → Automation. |
| Billing: "No payment method is available yet" | No provider secrets set, or all switched off | Add secrets (13b) and/or set `BILLING_SIMULATION=true`; check Admin → Platform settings |
| A method is missing from the list | Its secrets are incomplete, or it has no price in its currency | Set every secret for that provider; set the IQD price for Qi Card / FIB / ZainCash / bank transfer |
| "The payment provider could not start the payment" | Wrong credentials or base URL, or test vs live mix | Supabase → Edge Functions → `billing` → Logs shows the provider's message |
| Paid, but the plan didn't change | Provider couldn't reach the webhook and you closed the page | Open Billing → the order → **Check payment status**. Stripe/PayPal: check the webhook URL and secret |
| Stripe webhook `400 invalid signature` | Wrong `STRIPE_WEBHOOK_SECRET` | Copy the signing secret of *that* endpoint |
| Invitation: "sent to a different email" | Signed in with another account | Sign out and register/sign in with the invited email |
| "Your plan has no free seats" | Members + pending invitations = plan limit | Revoke an invitation, remove a member, or upgrade |
| Team member sees "Your team role doesn't allow this action" | Role too low | The owner changes the role on Team |
| "This suggestion is older than 72 hours" | Proposal expired | Click **Review now** for a fresh one |
| Meta webhook verification fails | Verify token mismatch, or "Verify JWT" ON | Match `META_WEBHOOK_VERIFY_TOKEN`. Turn Verify JWT off for `meta-webhooks`. |
