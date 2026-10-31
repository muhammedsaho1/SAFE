// safe.gm edge: serves every customer name like alice.safe.gm.
// Looks the name up in Neon (read-only login), caches the answer for a minute,
// then shows the page, redirects, or shows the customer's project under their name.
import { neon } from "@neondatabase/serverless";
import { sitePage, infoPage } from "./pages.js";

const SEC = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
};

export default {
  fetch: (req, env, ctx) => handle(req, env, ctx),
};

/* ---------- shield: stops attack tools and junk before they reach our database or a customer's site ---------- */
// Paths that are never a real page: leaked secrets, source control, server admin panels.
const BAD_PATH = /(^|\/)(\.env(\.|$)|\.git(\/|$)|\.svn|\.hg|\.aws|\.ssh|\.docker|\.DS_Store|id_rsa|\.htpasswd|\.npmrc|server-status|phpmyadmin|pma\/|adminer\.php|vendor\/phpunit|cgi-bin\/|wp-config\.php|config\.php\.)|\.(sql|bak|old|swp)(\.gz|\.zip)?$/i;
// Attack and scanning tools that announce themselves.
const BAD_AGENT = /(sqlmap|nikto|nmap|masscan|zgrab|acunetix|nessus|openvas|wpscan|dirbuster|gobuster|feroxbuster|ffuf|nuclei|jaeles|whatweb|havij|netsparker|appscan|w3af|zmeu|morfeus|fimap|commix|xsstrike|censysinspect|internet-measurement|expanseinc|leakix)/i;
// Obvious injection attempts in the address.
const BAD_QUERY = /(union(\s|%20|\+)+select|<script|%3cscript|\.\.\/\.\.\/|\.\.%2f\.\.%2f|etc\/passwd|\$\{jndi:|base64_decode\(|eval\(|\bsleep\(\d|benchmark\(|information_schema)/i;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const MAX_BODY = 25 * 1024 * 1024; // 25 MB per request to a customer's site

export function shield(req, url) {
  if (!METHODS.has(req.method)) return 405;
  const ua = req.headers.get("user-agent") || "";
  if (BAD_AGENT.test(ua)) return 403;
  let path = url.pathname;
  try { path = decodeURIComponent(path); } catch { return 400; }
  if (BAD_PATH.test(path)) return 404;
  let qs = url.search;
  try { qs = decodeURIComponent(qs); } catch {}
  if (BAD_QUERY.test(path) || BAD_QUERY.test(qs)) return 403;
  if (Number(req.headers.get("content-length") || 0) > MAX_BODY) return 413;
  return 0;
}

export async function handle(req, env, ctx, deps = {}) {
  const base = (env.BASE_DOMAIN || "safe.gm").toLowerCase();
  const url = new URL(req.url);
  const host = url.hostname.toLowerCase();

  if (host === `www.${base}`) return Response.redirect(`https://${base}${url.pathname}${url.search}`, 301);
  if (!host.endsWith(`.${base}`)) return fetch(req); // not ours (e.g. the main site): pass through

  const name = host.slice(0, -(base.length + 1));
  const html = (body, status = 200, cache = "public, max-age=60") =>
    new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": cache, ...SEC,
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; font-src https://${base}; img-src https://${base} data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` } });

  // www.alice.safe.gm is just another way to type alice.safe.gm
  const www = name.match(/^www\.([a-z0-9-]{1,30})$/);
  if (www) return Response.redirect(`https://${www[1]}.${base}${url.pathname}${url.search}`, 302);

  if (name.includes(".") || !/^[a-z0-9-]{1,30}$/.test(name)) return html(infoPage({ base, name, kind: "notfound" }), 404);

  // block attack tools and junk early: no database lookup, nothing reaches the customer's site
  const blocked = shield(req, url);
  if (blocked) return new Response(blocked === 405 ? "Method not allowed" : blocked === 413 ? "Too large" : "Blocked", {
    status: blocked, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...SEC } });

  // optional per-visitor speed limit (Cloudflare Workers rate limiting binding called RATE_LIMITER)
  if (env.RATE_LIMITER) {
    const ip = req.headers.get("cf-connecting-ip") || "unknown";
    try {
      const { success } = await env.RATE_LIMITER.limit({ key: `${ip}:${name}` });
      if (!success) return new Response("Too many requests. Slow down and try again in a minute.", {
        status: 429, headers: { "Content-Type": "text/plain; charset=utf-8", "Retry-After": "60", "Cache-Control": "no-store", ...SEC } });
    } catch {}
  }

  let site;
  try {
    site = await lookup(name, base, env, ctx, deps);
  } catch (e) {
    console.error("lookup failed", name, e?.message);
    return html(infoPage({ base, name, kind: "down" }), 503, "no-store");
  }

  if (!site) return html(infoPage({ base, name, kind: "free" }), 404);
  if (site.status === "suspended") return html(infoPage({ base, name, kind: "suspended" }), 451);
  if (!site.expires_at) return html(infoPage({ base, name, kind: "reserved" }));
  if (site.expires_at < Date.now()) return html(infoPage({ base, name, kind: "expired" }), 410);

  if (site.mode === "page" || !site.target) return html(sitePage({ base, name, title: site.title, content: site.content }));

  const target = new URL(site.target);
  if (!safeTarget(target, base)) return html(infoPage({ base, name, kind: "bad" }), 502, "no-store");
  const dest = new URL(target.pathname.replace(/\/$/, "") + url.pathname + url.search, target.origin);
  if (url.pathname === "/" && !url.search) dest.pathname = target.pathname || "/";

  if (site.mode === "redirect") {
    return new Response(null, { status: 302, headers: { Location: dest.toString(), "Cache-Control": "public, max-age=60" } });
  }

  // proxy: show the customer's project under their name
  const headers = new Headers(req.headers);
  headers.delete("host");
  headers.delete("cookie"); // never forward safe.gm cookies to someone else's server
  headers.set("X-Forwarded-Host", url.host);
  headers.set("X-Forwarded-Proto", "https");
  // tell the customer's server who the real visitor is, so their own limits and logs work
  const visitor = req.headers.get("cf-connecting-ip");
  if (visitor) { headers.set("X-Forwarded-For", visitor); headers.set("X-Real-IP", visitor); }
  let up;
  try {
    up = await (deps.fetch || fetch)(dest.toString(), {
      method: req.method, headers, redirect: "manual",
      body: ["GET", "HEAD"].includes(req.method) ? undefined : req.body,
    });
  } catch {
    return html(infoPage({ base, name, kind: "bad" }), 502, "no-store");
  }
  const out = new Headers(up.headers);
  const loc = out.get("location");
  if (loc) {
    try {
      const l = new URL(loc, dest);
      if (l.host === target.host) { l.protocol = "https:"; l.host = url.host; out.set("location", l.toString()); }
    } catch {}
  }
  out.delete("strict-transport-security");
  out.set("X-Content-Type-Options", "nosniff");
  // basic protection for customers' visitors, only where their site didn't set its own
  if (!out.has("x-frame-options") && !out.has("content-security-policy")) out.set("X-Frame-Options", "SAMEORIGIN");
  if (!out.has("referrer-policy")) out.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (!out.has("permissions-policy")) out.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), interest-cohort=()");
  out.delete("x-powered-by"); out.delete("server");
  return new Response(up.body, { status: up.status, statusText: up.statusText, headers: out });
}

function safeTarget(u, base) {
  const h = u.hostname.toLowerCase();
  return u.protocol === "https:" && h.includes(".") && !/^[\d.]+$/.test(h) && !h.includes(":") && !h.startsWith("[") &&
    h !== "localhost" && h !== base && !h.endsWith("." + base);
}

/*
  Two copies are kept in Cloudflare's cache for each name:
  - a fresh copy for 60 seconds, so dashboard changes show within a minute, and
  - a backup copy for 30 days, used only when Neon can't be reached.
  So live customer sites keep working during database trouble, maintenance or an update.
*/
async function lookup(name, base, env, ctx, deps) {
  if (deps.lookup) return deps.lookup(name);
  const cache = caches.default;
  const key = new Request(`https://${base}/__site-cache/${name}`);
  const backupKey = new Request(`https://${base}/__site-backup/${name}`);
  const hit = await cache.match(key);
  if (hit) return hit.json();

  let site;
  try {
    const sql = neon(env.DATABASE_URL);
    const rows = await sql.query("select mode, target, title, content, status, expires_at from sites where name = $1", [name]);
    const r = rows[0];
    site = r ? { ...r, expires_at: r.expires_at ? new Date(r.expires_at).getTime() : null } : null;
  } catch (e) {
    const old = await cache.match(backupKey);
    if (old) return old.json();
    throw e;
  }
  const put = (k, age) => cache.put(k, new Response(JSON.stringify(site), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${age}` } }));
  ctx.waitUntil(Promise.all([put(key, 60), put(backupKey, 2592000)]));
  return site;
}
