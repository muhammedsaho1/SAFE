# safe.gm shield

## 1. In the code (edge/src/index.js), already done
- Blocks attack tools (sqlmap, nikto, nuclei, wpscan, masscan…) before they reach our database or a customer's site.
- Blocks requests for secret files: .env, .git, .aws, .ssh, database backups (.sql, .bak), phpMyAdmin, server-status.
- Blocks obvious injection attempts in the address (SQL injection, Log4Shell `${jndi:`, ../../ path tricks, <script>).
- Refuses odd HTTP methods and uploads over 25 MB to customers' sites.
- Passes the real visitor IP to the customer's server (X-Forwarded-For), so their own limits and logs work.
- Adds safe headers to customers' pages when they didn't set their own, and hides "Server"/"X-Powered-By".
- Optional per-visitor speed limit (see 3).

Deploy the Worker as you normally do (from the edge folder):
    npx wrangler deploy

## 2. In Cloudflare (free, 5 minutes): safe.gm zone
1. Security → Bots → Bot Fight Mode: ON
2. Security → Settings → Security level: Medium. Browser Integrity Check: ON
3. SSL/TLS → Overview → Full (strict)
4. SSL/TLS → Edge Certificates → Always Use HTTPS: ON. Minimum TLS Version: 1.2. HSTS: enable (6 months, include subdomains)
5. Security → WAF → Rate limiting rules → Create rule:
   - Name: Slow down floods
   - If: Hostname does not equal safe.gm   (covers every customer name)
   - When rate exceeds: 100 requests per 10 seconds, counted by IP
   - Then: Block for 10 seconds
6. Security → WAF → Managed rules: keep "Cloudflare Free Managed Ruleset" ON (it is on by default)
DDoS protection is automatic on every Cloudflare plan.

## 3. Optional: speed limit inside the Worker
Add to the Worker's wrangler.toml, then deploy:

    [[unsafe.bindings]]
    name = "RATE_LIMITER"
    type = "ratelimit"
    namespace_id = "1001"
    simple = { limit = 120, period = 60 }

That allows 120 requests a minute per visitor per name. Without it, everything else still works.
