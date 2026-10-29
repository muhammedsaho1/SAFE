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
