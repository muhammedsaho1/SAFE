// The safe.gm API. Every request to /api/* lands here.
import * as C from "../lib/core.mjs";

export const config = { path: "/api/*" };

const json = (d, status = 200, headers = {}) =>
  new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
const { fail, q } = C;
const ms = (t) => (t ? new Date(t).getTime() : null);
// "__Host-" means only safe.gm itself can set this cookie; customer names (*.safe.gm) can't plant or overwrite it.
const sessionCookie = (t, age = 2592000) => `__Host-sid=${t}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;

export default async function handler(req, context = {}) {
  try {
    return await route(req, context);
  } catch (e) {
    if (e instanceof C.HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Something went wrong. Try again." }, 500);
  }
}

async function route(req, context) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const m = req.method;
  const ip = context.ip || req.headers.get("x-nf-client-connection-ip") || "0.0.0.0";
  const c = C.cfg();

  // Writes must be JSON from our own pages: blocks cross-site form posts.
  let body = {};
  if (m !== "GET" && m !== "HEAD") {
    if (!(req.headers.get("content-type") || "").includes("application/json")) fail("Bad request.", 415);
    const origin = req.headers.get("origin");
    if (origin && new URL(origin).host !== url.host) fail("Bad request.", 403);
    body = await req.json().catch(() => ({}));
  }

  // ----- public -----
  if (m === "GET" && p[0] === "config" && p.length === 1)
    return json({ base: c.base, sitekey: c.sitekey, currency: c.currency, priceDefault: c.priceDefault, priceShort: c.priceShort, shortMax: c.shortMax });

  if (m === "GET" && p[0] === "available" && p.length === 2) {
    const n = p[1].toLowerCase();
    const why = C.nameProblem(n);
    if (why) return json({ available: false, reason: why });
    const r = await q("select 1 from sites where name=$1", [n]);
    return json({ available: r.length === 0, price: C.priceOf(n, c) });
  }

  if (m === "POST" && (p[0] === "register" || p[0] === "login") && p.length === 1) return auth(p[0], body, ip);
  if (m === "POST" && p[0] === "forgot" && p.length === 1) return forgot(body, ip, c);
  if (m === "POST" && p[0] === "reset" && p.length === 1) return reset(body, ip);

  if (m === "POST" && p[0] === "report" && p.length === 1) {
    const name = String(body.name || "").trim().toLowerCase().replace(new RegExp(`\\.${c.base.replace(/\./g, "\\.")}$`), "");
    const reason = String(body.reason || "").trim();
    if (!C.NAME_RE.test(name)) fail("Enter the name, like alice.");
    if (reason.length < 5 || reason.length > 2000) fail("Tell us what's wrong in a sentence or two.");
    const [{ n }] = await q("select count(*)::int as n from reports where ip=$1 and created_at > now() - interval '1 hour'", [ip]);
    if (n >= 10) fail("Too many reports. Try again later.", 429);
    await C.verifyTurnstile(body.ts, ip);
    const s = await q("select 1 from sites where name=$1", [name]);
    if (!s.length) fail("We couldn't find that name.", 404);
    await q("insert into reports(site, reason, ip) values($1,$2,$3)", [name, reason, ip]);
    return json({ ok: true });
  }

  // ----- signed in -----
  const user = await currentUser(req);
  if (!user) fail("Please log in.", 401);
  const isAdmin = c.admins.includes(user.email);

  if (m === "POST" && p[0] === "logout") {
    await q("delete from sessions where token_hash=$1", [user.tokenHash]);
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
  }

  if (m === "DELETE" && p[0] === "me" && p.length === 1) {
    if (String(body.confirm || "").trim().toLowerCase() !== user.email) fail("Type your email address to confirm.");
    const mine = await q("select name from sites where user_id=$1", [user.id]);
    for (const { name } of mine) await C.syncSite(name, { off: true });
    await q("delete from users where id=$1", [user.id]); // names, records and sessions go with it
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
  }

  if (m === "GET" && p[0] === "me")
    return json({ email: user.email, base: c.base, max: c.maxSites, isAdmin, dns: c.dns, currency: c.currency,
      priceDefault: c.priceDefault, priceShort: c.priceShort, shortMax: c.shortMax, payInfo: c.payInfo });

  if (p[0] === "sites") return sites(m, p, body, user, c);
  if (p[0] === "admin") {
    if (!isAdmin) fail("Not allowed.", 403);
    return admin(m, p, body);
  }
  fail("Not found.", 404);
}

// ---------- auth ----------
async function auth(kind, body, ip) {
  const email = cleanEmail(body.email);
  const key = String(body.key || "");
  if (!/^[0-9a-f]{64}$/.test(key)) fail("Bad request.");
  await limit(ip);
  await C.verifyTurnstile(body.ts, ip);

  let userId;
  if (kind === "register") {
    const r = await q("insert into users(email, pass) values($1,$2) on conflict (email) do nothing returning id", [email, await C.hashKey(key)]);
    if (!r.length) fail("That email already has an account. Log in instead.", 409);
    userId = r[0].id;
  } else {
    const [u] = await q("select id, pass from users where email=$1", [email]);
    if (!u || !(await C.checkKey(key, u.pass))) fail("Wrong email or password.", 401);
    userId = u.id;
  }
  return startSession(userId);
}

async function startSession(userId) {
  const token = C.newToken();
  await q("insert into sessions(token_hash, user_id, expires_at) values($1,$2, now() + interval '30 days')", [C.sha256(token), userId]);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token) });
}

async function limit(ip) {
  const [{ n }] = await q("select count(*)::int as n from auth_attempts where ip=$1 and at > now() - interval '15 minutes'", [ip]);
  if (n >= 20) fail("Too many tries. Wait 15 minutes and try again.", 429);
  await q("insert into auth_attempts(ip) values($1)", [ip]);
}
const cleanEmail = (e) => {
  const email = String(e || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("Enter a valid email address.");
  return email;
};

// Forgot password: always answers the same way, so nobody can test which emails have accounts.
async function forgot(body, ip, c) {
  const email = cleanEmail(body.email);
  if (!C.emailEnabled()) fail("Password reset by email isn't switched on yet. Contact support.", 503);
  await limit(ip);
  await C.verifyTurnstile(body.ts, ip);
  const [u] = await q("select id from users where email=$1", [email]);
  if (u) {
    const token = C.newToken();
    await q("delete from password_resets where user_id=$1", [u.id]);
    await q("insert into password_resets(token_hash, user_id, expires_at) values($1,$2, now() + interval '1 hour')", [C.sha256(token), u.id]);
    await C.sendEmail(email, `Reset your ${c.base} password`, "Reset your password",
      ["Someone asked to reset the password for this account. If it was you, use the button below. The link works for 1 hour.",
        "If it wasn't you, ignore this email. Your password stays the same."],
      { label: "Choose a new password", url: `https://${c.base}/app#reset=${token}` });
  }
  return json({ ok: true });
}

async function reset(body, ip) {
  const email = cleanEmail(body.email);
  const token = String(body.token || "");
  if (!/^[0-9a-f]{64}$/.test(String(body.key || "")) || !/^[A-Za-z0-9_-]{20,}$/.test(token)) fail("Bad request.");
  await limit(ip);
  const [r] = await q(`select r.user_id, u.email from password_resets r join users u on u.id=r.user_id
    where r.token_hash=$1 and r.expires_at > now()`, [C.sha256(token)]);
  if (!r || r.email !== email) fail("This link has expired or doesn't match that email. Ask for a new one.", 400);
  await q("update users set pass=$1 where id=$2", [await C.hashKey(body.key), r.user_id]);
  await q("delete from password_resets where user_id=$1", [r.user_id]);
  await q("delete from sessions where user_id=$1", [r.user_id]); // log out every other device
  return startSession(r.user_id);
}

async function currentUser(req) {
  const tokens = [...(req.headers.get("cookie") || "").matchAll(/(?:^|;\s*)__Host-sid=([A-Za-z0-9_-]{20,})/g)].map((m) => m[1]).slice(0, 3);
  for (const t of tokens) {
    const h = C.sha256(t);
    const [u] = await q("select u.id, u.email from sessions s join users u on u.id=s.user_id where s.token_hash=$1 and s.expires_at > now()", [h]);
    if (u) return { ...u, tokenHash: h };
  }
  return null;
}

// ---------- sites + DNS records ----------
function siteFields(b, c, current = {}) {
  const mode = b.mode ?? current.mode ?? "page";
  if (!["page", "redirect", "proxy"].includes(mode)) fail("Pick how this name should work.");
  const title = String(b.title ?? current.title ?? "").trim();
  const content = String(b.content ?? current.content ?? "").trim();
  if (title.length > 100) fail("Keep the page title under 100 characters.");
  if (content.length > 5000) fail("Keep the page text under 5000 characters.");
  let target = current.target ?? null;
  if (mode !== "page") target = C.cleanTarget(b.target ?? current.target, c.base);
  else if (b.target) target = String(b.target).trim().slice(0, 500);
  return { mode, title, content, target };
}

async function ownSite(name, user) {
  const [s] = await q("select * from sites where name=$1 and user_id=$2", [name, user.id]);
  if (!s) fail("We couldn't find that name in your account.", 404);
  return s;
}

async function sites(m, p, b, user, c) {
  const name = (p[1] || "").toLowerCase();

  if (p.length === 1 && m === "GET") {
    const rows = await q("select name, mode, target, title, content, status, expires_at from sites where user_id=$1 order by created_at", [user.id]);
    return json(rows.map((r) => ({ ...r, expires_at: ms(r.expires_at), price: C.priceOf(r.name, c) })));
  }

  if (p.length === 1 && m === "POST") {
    const n = String(b.name || "").trim().toLowerCase();
    const why = C.nameProblem(n);
    if (why) fail(why);
    const [{ k }] = await q("select count(*)::int as k from sites where user_id=$1", [user.id]);
    if (k >= c.maxSites) fail(`You can have up to ${c.maxSites} names.`);
    const f = siteFields({ mode: "page", title: b.title || n, content: b.content || "Coming soon." }, c);
    const r = await q(`insert into sites(name, user_id, mode, title, content) values($1,$2,$3,$4,$5)
      on conflict (name) do nothing returning name`, [n, user.id, f.mode, f.title, f.content]);
    if (!r.length) fail("That name was just taken. Try another.", 409);
    return json({ ok: true, price: C.priceOf(n, c) });
  }

  if (p.length === 2 && m === "PUT") {
    const s = await ownSite(name, user);
    const f = siteFields(b, c, s);
    await q("update sites set mode=$1, target=$2, title=$3, content=$4, updated_at=now() where name=$5", [f.mode, f.target, f.title, f.content, name]);
    return json({ ok: true });
  }

  if (p.length === 2 && m === "DELETE") {
    await ownSite(name, user);
    await C.syncSite(name, { off: true });
    await q("delete from sites where name=$1", [name]);
    return json({ ok: true });
  }

  if (p[2] === "records") {
    const s = await ownSite(name, user);
    if (p.length === 3 && m === "GET") {
      return json(await q("select id, host, type, value, ttl from records where site=$1 order by id", [name]));
    }
    if (p.length === 3 && m === "POST") {
      if (!c.dns) fail("DNS records aren't switched on yet.");
      if (!C.isLive(s)) fail("DNS records work once the name is paid and active.");
      const existing = await q("select host, type, value from records where site=$1", [name]);
      const rec = C.cleanRecord(b, existing);
      const [row] = await q("insert into records(site, host, type, value) values($1,$2,$3,$4) returning id", [name, rec.host, rec.type, rec.value]);
      try {
        await C.syncSite(name);
      } catch (e) {
        await q("delete from records where id=$1", [row.id]);
        await C.syncSite(name).catch(() => {});
        fail(e.message, 400);
      }
      return json({ ok: true, id: row.id });
    }
    if (p.length === 4 && m === "DELETE") {
      const [r] = await q("select * from records where id=$1 and site=$2", [Number(p[3]) || 0, name]);
      if (!r) fail("That record is already gone.", 404);
      await q("update records set cf_id=null where id=$1", [r.id]);
      await q("delete from records where id=$1", [r.id]);
      if (r.cf_id && C.cfg().dns) await deleteCf(r.cf_id);
      await C.syncSite(name);
      return json({ ok: true });
    }
  }
  fail("Not found.", 404);
}

async function deleteCf(id) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${C.env("CF_ZONE_ID")}/dns_records/${id}`,
    { method: "DELETE", headers: { Authorization: `Bearer ${C.env("CF_API_TOKEN")}` } });
  if (!r.ok && r.status !== 404) console.error("cloudflare delete failed", id, r.status);
}

// ---------- admin ----------
async function admin(m, p, b) {
  if (m === "GET" && p[1] === "overview") {
    const sites = await q(`select s.name, s.mode, s.target, s.status, s.expires_at, u.email
      from sites s join users u on u.id=s.user_id order by s.created_at desc limit 1000`);
    const reports = await q("select id, site, reason, created_at from reports order by created_at desc limit 200");
    return json({ sites: sites.map((s) => ({ ...s, expires_at: ms(s.expires_at) })), reports: reports.map((r) => ({ ...r, created_at: ms(r.created_at) })) });
  }
  if (p[1] === "sites" && p[2]) {
    const name = p[2].toLowerCase();
    const [s] = await q("select name from sites where name=$1", [name]);
    if (!s) fail("No such name.", 404);
    if (m === "POST" && p[3] === "paid") {
      const years = Math.min(5, Math.max(1, Number(b.years) || 1));
      await q(`update sites set expires_at = greatest(now(), coalesce(expires_at, now())) + make_interval(years => $2::int), updated_at=now()
        where name=$1`, [name, years]);
      await C.syncSite(name);
      await C.emailLive(name);
      return json({ ok: true });
    }
    if (m === "POST" && p[3] === "status") {
      if (!["active", "suspended"].includes(b.status)) fail("Bad status.");
      await q("update sites set status=$1, updated_at=now() where name=$2", [b.status, name]);
      await C.syncSite(name);
      return json({ ok: true });
    }
    if (m === "DELETE" && p.length === 3) {
      await C.syncSite(name, { off: true });
      await q("delete from sites where name=$1", [name]);
      return json({ ok: true });
    }
  }
  if (m === "DELETE" && p[1] === "reports" && p[2]) {
    await q("delete from reports where id=$1", [Number(p[2]) || 0]);
    return json({ ok: true });
  }
  fail("Not found.", 404);
}
