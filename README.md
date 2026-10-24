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
| `PAY_INFO` | how customers pay, e.g. `Send the amount by Wave to 300 0000, then WhatsApp us the payment note.` |
| `CURRENCY` | optional, default `USD` (use `GMD` for dalasi) |
| `PRICE_DEFAULT` | optional, default `10` |
| `PRICE_SHORT` | optional, default `50` |
| `SHORT_MAX` | optional, default `4` (names this short or shorter cost `PRICE_SHORT`) |
| `MAX_SITES` | optional, default `5` names per account |

3. Deploy. Then Domain management → add `safe.gm`. Netlify gets the HTTPS certificate on its own.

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

## How money works
Customers reserve a name (held 72 hours), pay you using `PAY_INFO`, and you press **Paid +1 year** in Admin. No card processor is needed.

## Rules the system enforces
- Names that copy banks, wallets, telecoms, government or big brands are blocked (`netlify/lib/core.mjs`).
- Unpaid reservations are released after 72 hours. Expired names go offline, then are freed after 30 days.
- Suspended names show a "suspended" page and lose their DNS records until restored.
- Redirect and proxy targets must be `https://` web addresses, never IPs or other safe.gm names.
- Passwords are stretched in the browser (PBKDF2) and again on the server (scrypt). Login is rate-limited.

## Tests
```bash
npm install
npm test
```
Runs the API against an in-memory Postgres with a fake Cloudflare, and the Worker against fake sites.

Preview the dashboard without a server: open `/app#demo`.
