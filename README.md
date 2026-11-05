# safe.gm


Short web addresses like `alice.safe.gm`. People reserve a name, pay once a year, and point it at a simple page, a redirect, or their own site.

| Part | Where it runs | Folder |
|---|---|---|
| Landing page + dashboard | Netlify | `public/` |
| API (`/api/*`) + hourly cleanup | Netlify Functions | `netlify/` |
| Data | Neon Postgres | `db/` |
| Every customer name (`*.safe.gm`) | Cloudflare Worker | `edge/` |

## Setup (about 30 minutes)

### 1. Neon
1. Create a project. In **SQL Editor**, run `db/schema.sql`.
2. Open `db/edge-role.sql`, replace `CHANGE_ME` with a long random password, and run it.
3. Keep two connection strings:
   - **main**: from Dashboard → Connect (for Netlify)
   - **edge**: the same string with `safe_edge:YOUR_PASSWORD` as user and password (for the Worker)

### 2. GitHub
```bash
git init
git add .
git commit -m "safe.gm"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/safe.git
git push -u origin main
```

### 3. Cloudflare (safe.gm zone)
1. **DNS records**
   - `@` → CNAME to `YOUR-SITE.netlify.app`, **DNS only** (grey cloud)
   - `*` → A `192.0.2.1`, **Proxied** (orange cloud). The Worker answers these; the IP is never used.
2. **API token**: My Profile → API Tokens → Create Token → "Edit zone DNS" template → Zone: `safe.gm`. Copy it.
3. **Zone ID**: on the safe.gm Overview page, right column.
4. **Turnstile** (bot check): Turnstile → Add site → domain `safe.gm`. Copy the site key and secret key.

### 4. Netlify
1. Add new site → Import from Git → pick the repo. Build settings come from `netlify.toml`.
2. Site configuration → Environment variables:

| Name | Value |
|---|---|
| `DATABASE_URL` | Neon **main** connection string |
| `BASE_DOMAIN` | `safe.gm` |
| `ADMIN_EMAILS` | your email (comma-separated for more than one) |
| `CF_API_TOKEN` | Cloudflare API token |
| `CF_ZONE_ID` | Cloudflare zone ID |
| `TURNSTILE_SITEKEY` | Turnstile site key |
| `TURNSTILE_SECRET` | Turnstile secret key |
| `BREVO_API_KEY` | from Brevo (step 4b). Turns on every email: codes, password reset, payment confirmations, reminders, updates |
| `EMAIL_FROM` / `EMAIL_REPLY_TO` | optional. Sender, default `safe.gm <no-reply@safe.gm>`, and where replies go |
| `EMAIL_FROM` | optional, default `safe.gm <hello@safe.gm>` (must be on your verified Resend domain) |
| `PAY_INFO` | how customers pay, e.g. `Send the amount by Wave to 300 0000, then WhatsApp us the payment note.` |
| `CURRENCY` | optional, default `USD` (use `GMD` for dalasi) |
| `PRICE_DEFAULT` | optional, default `10` |
| `PRICE_SHORT` | optional, default `50` |
| `SHORT_MAX` | optional, default `4` (names this short or shorter cost `PRICE_SHORT`) |

3. Deploy. Then Domain management → add `safe.gm`. Netlify gets the HTTPS certificate on its own.

### 4b. Email (Brevo, free plan)
1. Sign up at https://www.brevo.com (free, no card).
2. Senders, Domains & Dedicated IPs → **Domains → Add a domain** → `safe.gm` → choose to add the records yourself. Add every record it shows in Cloudflare → safe.gm → DNS, all **DNS only** (grey cloud). Press **Authenticate** in Brevo.
3. **Senders → Add a sender:** name `safe.gm`, email `no-reply@safe.gm`.
4. SMTP & API → **API Keys → Generate a new API key**. In Netlify add `BREVO_API_KEY` (tick "Contains secret values"), plus `EMAIL_FROM` = `safe.gm <no-reply@safe.gm>` and `EMAIL_REPLY_TO` = your own inbox. Redeploy.
5. To receive mail at `hello@safe.gm`: Cloudflare → safe.gm → Email → Email Routing → forward `hello@` to your inbox.

### 5. Worker
```bash
cd edge
npm install
npx wrangler login
npx wrangler secret put DATABASE_URL
npx wrangler deploy
```
For `DATABASE_URL`, paste the **edge** connection string.

### 6. Check it
- `https://safe.gm` shows the landing page.
- Sign up with your `ADMIN_EMAILS` address, reserve a name, open **Admin** at the bottom of the dashboard, press **Paid +1 year**.
- Open `https://yourname.safe.gm`. Changes show within a minute (the Worker caches for 60 seconds).

### 7. Backups (do this before taking money)
Neon → your project → Settings → set the history/restore window as long as your plan allows. Restores let you roll the database back to any moment inside that window. Also download a copy now and then:
```bash
pg_dump "YOUR_MAIN_CONNECTION_STRING" > safe-backup.sql
```

### 8. Public Suffix List (later)
Read `PSL-SUBMISSION.md`. Submit once safe.gm has steady real usage.

## Customer accounts
- Every customer signs up with their own email and gets their own dashboard: Domain List, Manage, Advanced DNS and Transfer. They see only their own names. Admins also see the Admin section.
- **Email confirmation:** new accounts get an email with a 6-digit code and a button. They type the code into the dashboard or press the button. Names can only be reserved once the email is confirmed. Codes last 3 days and stop working after 5 wrong tries. Accounts made before this update count as confirmed. Until `BREVO_API_KEY` is set, emails can't be sent, so new accounts are confirmed automatically.
- **Moving a name to a customer:** Manage → Transfer → type their email → Send. They get an email, log in (or sign up) with that email and press Accept. The offer lasts 7 days. Admins can also press **Move to…** in Admin to move a name straight into an existing account. Moving never changes DNS, where the name points or its expiry, so the site stays live.
- **Login code after 3 days away:** if an account hasn't been used for 3 days, its session ends and the next login emails a 6-digit code (15 minutes, 5 tries) that must be typed on the login page. Needs Brevo; without it, login works as before.
- **Email updates:** customers can tick "Email me news and updates" at sign-up or flip the switch in their dashboard. Admins write and send updates in **Send an update** (send a test to yourself first). Only confirmed emails get them, and every update has an unsubscribe link plus one-click unsubscribe in mail apps. Needs `db/migrate-login-news.sql`.
- Needs `db/migrate-accounts.sql` run once in the Neon SQL Editor before uploading the code.

## What customers get by email
- Email confirmation code and link when they sign up
- "A name is waiting for you" when someone moves a name to them, and "accepted" to the sender
- Password reset link (1 hour, single use, logs out other devices)
- "Your name is live" when you mark a payment
- Renewal reminder 7 days before expiry

## How money works
Customers reserve a name (held 72 hours), pay you using `PAY_INFO`, and you press **Paid +1 year** in Admin. No card processor is needed.

## Rules the system enforces
- **Customer dashboard (like Namecheap):** `/app` shows a Domain List with a **Manage** button on every name. Manage has two tabs. **Domain** shows status and expiry, **Point to my project** (customers can type just their Netlify project name, like `my-shop`, and it becomes `https://my-shop.netlify.app`), **Nameservers** (`safe.gm DNS` or `Custom DNS` with 2 to 8 nameservers) and Delete. **Advanced DNS** lists host records (Type, Host, Value, TTL) with edit, delete and **Add new record**.
- Customers can add A, AAAA, CNAME, MX, TXT, NS, SRV and CAA records, each with a TTL (Automatic, 1 min to 1 day). A name that has NS records can't have other records at the same name. `www.<name>.safe.gm` redirects to `<name>.safe.gm`.
- **Custom DNS works like Namecheap:** switching a name to custom nameservers keeps its host records saved but takes them out of Cloudflare. Switching back to safe.gm DNS puts them all back live. Customers don't have to delete anything. Netlify DNS can be the target (Add custom domain → their name → Options → Set up Netlify DNS → copy the 4 nameservers). Cloudflare only allows a subdomain as its own zone on Enterprise plans. Databases made before NS, SRV and CAA existed need `db/migrate-record-types.sql` run once in the Neon SQL Editor.
- Names that look like banks, wallets, telecoms, government or big brands are **protected** (`netlify/lib/core.mjs`): anyone can claim them, but they are flagged "Protected · check owner" in Admin and only go live when you approve them. System names like www, mail and api stay blocked.
- Unpaid reservations are released after 72 hours. Expired names go offline, then are freed after 30 days.
- Suspended names show a "suspended" page and lose their DNS records until restored.
- Redirect and proxy targets must be `https://` web addresses, never IPs or other safe.gm names.
- Passwords are stretched in the browser (PBKDF2) and again on the server (scrypt). Login and reset are rate-limited.
- The login cookie is `__Host-sid`: customer names on *.safe.gm can't plant or read it.
- Customers can delete their account (and every name and DNS record) from the dashboard.

## Updating without breaking live sites
Customer names (like `nurr.safe.gm`) are served by the Cloudflare Worker straight from Neon. The dashboard and API run on Netlify. Updating one doesn't stop the other.
- **Never disable or pause the Netlify project to update.** Just commit to GitHub. Netlify builds the new version next to the old one and switches over in one step only when the build succeeds. A failed build leaves the old version running.
- **Undo a bad update in one click:** Netlify → Deploys → pick the last good deploy → **Publish deploy**. For the Worker: `npx wrangler rollback` inside `edge/`.
- **Database changes are always additive** (new columns or tables, never deleting or renaming), so the old and new versions can both run during the switch. A zip that needs SQL says so, and you run the SQL **before** uploading the code.
- **The Worker keeps a 30-day backup copy of every name** in Cloudflare's cache. If Neon can't be reached, live sites keep working from that copy.
- Names only go offline when they expire, are suspended, or are deleted. An update never changes `expires_at` or `status`.

## Tests
```bash
npm install
npm test
```
Runs the API against an in-memory Postgres with a fake Cloudflare, and the Worker against fake sites.

Preview the dashboard without a server: open `/app#demo` (sample names, Manage pages and DNS records, nothing is saved).

## Safety: harmful links are reported to you, never switched off automatically

To keep safe.gm off Google's blocklists, every name is checked, but **only an admin takes a name down**:

- **When a customer saves** a redirect, proxy or page links, Safe checks them. The save always goes through. If it looks harmful (known malware or phishing, or a login page dressed up as a bank, wallet, telecom or big brand), every `ADMIN_EMAILS` address gets a **Warning** email and it shows under **Warnings & reports** in Admin. The customer isn't told.
- **Every hour** the cleanup re-checks all live names and warns you the same way, at most once a week per name. It never suspends anything.
- **"Needs a look"**: pages that ask for card numbers, PINs, OTP codes or wallet recovery phrases, use a brand name, or show gambling get a quieter report in Admin (no email).
- In **Warnings & reports** each entry shows whether the name is still Live, with **Inspect**, **Suspend** (or **Restore**) and **Looks fine** buttons.
- **Inspect** (Admin → any name) opens the page and tells you what it's about: its title, what kind of site it is (shop, school, login page, blog…) and whether it looks safe.

Checks used: Cloudflare's free malware-blocking DNS (1.1.1.2), Safe's own page reader, and, optionally, Google Safe Browsing (the list Chrome uses). For Google, add `SAFE_BROWSING_KEY` in Netlify (free key from Google Cloud → APIs → Safe Browsing API).
