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

  // One-click unsubscribe: mail apps POST a form here, and the token alone decides, so it skips the JSON rule below.
  if (p[0] === "unsubscribe" && p.length === 1 && (m === "GET" || m === "POST")) return unsubscribe(url.searchParams.get("t"), m);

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
    return json({ available: r.length === 0, price: C.priceOf(n, c), protected: C.isProtected(n) });
  }

  if (m === "POST" && (p[0] === "register" || p[0] === "login") && p.length === 1) return auth(p[0], body, ip);
  if (m === "POST" && p[0] === "forgot" && p.length === 1) return forgot(body, ip, c);
  if (m === "POST" && p[0] === "reset" && p.length === 1) return reset(body, ip);
  if (m === "POST" && p[0] === "verify" && p.length === 1) return verify(body, ip);
  if (m === "POST" && p[0] === "login-code" && p.length === 1) return loginCode(body, ip);
  if (m === "POST" && p[0] === "login-code" && p[1] === "resend" && p.length === 2) return loginCodeResend(body, ip);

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
    return json({ email: user.email, verified: user.verified, news: !!user.news, emailOn: C.emailEnabled(), base: c.base, isAdmin, dns: c.dns, currency: c.currency,
      priceDefault: c.priceDefault, priceShort: c.priceShort, shortMax: c.shortMax, payInfo: c.payInfo });

  if (m === "POST" && p[0] === "verify-code" && p.length === 1) {
    if (user.verified) return json({ ok: true, already: true });
    return verifyCode(user, body, ip);
  }
  if (m === "POST" && p[0] === "resend-verify" && p.length === 1) {
    if (user.verified) return json({ ok: true, already: true });
    await limit(ip);
    await sendVerify(user.id, user.email, c);
    return json({ ok: true });
  }
  if (m === "PUT" && p[0] === "me" && p[1] === "news" && p.length === 2) {
    await q("update users set news_opt_in=$1, news_token=coalesce(news_token,$2) where id=$3", [body.on === true, C.newToken(), user.id]);
    return json({ ok: true, news: body.on === true });
  }
  if (p[0] === "transfers") return incoming(m, p, { ...user, isAdmin }, c);
  if (p[0] === "sites") return sites(m, p, body, { ...user, isAdmin }, c);
  if (p[0] === "admin") {
    if (!isAdmin) fail("Not allowed.", 403);
    return admin(m, p, body, user, c);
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
    const r = await q(`insert into users(email, pass, news_opt_in, news_token, last_seen_at) values($1,$2,$3,$4, now())
      on conflict (email) do nothing returning id`, [email, await C.hashKey(key), body.news === true, C.newToken()]);
    if (!r.length) fail("That email already has an account. Log in instead.", 409);
    userId = r[0].id;
    // without an email service nobody could ever confirm, so accounts count as confirmed until an email service is set up
    if (C.emailEnabled()) await sendVerify(userId, email, C.cfg());
    else await q("update users set email_verified_at=now() where id=$1", [userId]);
  } else {
    const [u] = await q("select id, pass, email_verified_at, last_seen_at > now() - interval '3 days' as recent from users where email=$1", [email]);
    if (!u || !(await C.checkKey(key, u.pass))) fail("Wrong email or password.", 401);
    userId = u.id;
    // away for 3 days or more: prove it's really them with a code sent to their email
    if (!u.recent && C.emailEnabled()) {
      const ticket = C.newToken();
      await q("delete from login_codes where user_id=$1", [userId]);
      await q("insert into login_codes(ticket_hash, user_id, code_hash, expires_at) values($1,$2,'', now() + interval '15 minutes')", [C.sha256(ticket), userId]);
      await sendLoginCode(C.sha256(ticket), userId, email);
      return json({ needCode: true, ticket, email });
    }
  }
  return startSession(userId);
}

async function startSession(userId) {
  await q("update users set last_seen_at=now() where id=$1", [userId]);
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

// ---------- login code (after 3 days away) ----------
async function sendLoginCode(ticketHash, userId, email) {
  const code = C.newCode(), c = C.cfg();
  await q("update login_codes set code_hash=$1, tries=0, expires_at=now() + interval '15 minutes' where ticket_hash=$2", [C.sha256(`${userId}:${code}`), ticketHash]);
  await C.sendEmail(email, `${code} is your SAFE login code`, "Your login code",
    ["Type this code on the login page to finish logging in. It works for 15 minutes.",
      "We ask for a code when an account hasn't been used for 3 days, to keep your names safe.",
      "If you didn't try to log in, change your password. Someone may know it."], null, { code });
}
async function loginCode(body, ip) {
  const ticket = String(body.ticket || ""), code = String(body.code || "").replace(/\D/g, "");
  if (!/^[A-Za-z0-9_-]{20,}$/.test(ticket)) fail("Bad request.");
  if (code.length !== 6) fail("Enter the 6-digit code from the email.");
  await limit(ip);
  const [t] = await q("select * from login_codes where ticket_hash=$1 and expires_at > now()", [C.sha256(ticket)]);
  if (!t || t.tries >= 5) fail("This code has expired or had too many wrong tries. Log in again for a new one.", 400);
  if (t.code_hash !== C.sha256(`${t.user_id}:${code}`)) {
    await q("update login_codes set tries=tries+1 where ticket_hash=$1", [t.ticket_hash]);
    fail(`That code isn't right. ${Math.max(0, 4 - t.tries)} tries left.`);
  }
  await q("delete from login_codes where user_id=$1", [t.user_id]);
  // the code came to their inbox, so the email is theirs
  await q("update users set email_verified_at=coalesce(email_verified_at, now()) where id=$1", [t.user_id]);
  return startSession(t.user_id);
}
async function loginCodeResend(body, ip) {
  const ticket = String(body.ticket || "");
  if (!/^[A-Za-z0-9_-]{20,}$/.test(ticket)) fail("Bad request.");
  await limit(ip);
  const [t] = await q("select l.ticket_hash, l.user_id, u.email from login_codes l join users u on u.id=l.user_id where l.ticket_hash=$1", [C.sha256(ticket)]);
  if (!t) fail("Log in again for a new code.", 400);
  await sendLoginCode(t.ticket_hash, t.user_id, t.email);
  return json({ ok: true });
}

// ---------- unsubscribe (link in every update email) ----------
async function unsubscribe(t, m) {
  const c = C.cfg();
  t = String(t || "");
  const ok = /^[A-Za-z0-9_-]{20,}$/.test(t) && (await q("update users set news_opt_in=false where news_token=$1 returning id", [t])).length > 0;
  if (m === "POST") return json({ ok });
  const msg = ok ? ["You're unsubscribed", `You won't get update emails from ${c.base} any more. Account emails, like login codes and renewal reminders, still arrive.`]
    : ["This link doesn't work", "It may be old. You can turn email updates off in your dashboard."];
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${msg[0]}</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#F4F6FB;font-family:system-ui,sans-serif;color:#0B1B3A;padding:20px">
<div style="max-width:440px;background:#fff;border-radius:24px;padding:32px;box-shadow:0 20px 50px -20px rgba(11,27,58,.25)">
<p style="margin:0;font-weight:700;color:#1236C8">${c.base}</p><h1 style="margin:10px 0 0;font-size:28px">${msg[0]}</h1>
<p style="color:#4A5873;line-height:1.55">${msg[1]}</p><a href="https://${c.base}/app" style="display:inline-block;margin-top:8px;background:#1236C8;color:#fff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600">Open my dashboard</a></div>`,
    { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

// ---------- email confirmation ----------
async function sendVerify(userId, email, c) {
  const token = C.newToken(), code = C.newCode();
  await q("delete from email_tokens where user_id=$1", [userId]);
  await q("insert into email_tokens(token_hash, user_id, code_hash, expires_at) values($1,$2,$3, now() + interval '3 days')",
    [C.sha256(token), userId, C.sha256(`${userId}:${code}`)]);
  await C.sendEmail(email, `${code} is your SAFE code`, "Confirm your email",
    [`Welcome to ${c.base}. Type this code into your dashboard, or press the button below. Both work for 3 days.`,
      "Your names are tied to this email. It's where we send payment confirmations, renewal reminders and password resets.",
      "If you didn't create an account, ignore this email."],
    { label: "Confirm my email", url: `https://${c.base}/app#verify=${token}` }, { code });
}
// the 6-digit code from the email, typed into the dashboard while logged in
async function verifyCode(user, body, ip) {
  const code = String(body.code || "").replace(/\D/g, "");
  if (code.length !== 6) fail("Enter the 6-digit code from the email.");
  await limit(ip);
  const [t] = await q("select token_hash, code_hash, tries from email_tokens where user_id=$1 and expires_at > now()", [user.id]);
  if (!t || t.tries >= 5) fail("This code has expired or had too many wrong tries. Press Resend for a new one.", 400);
  if (t.code_hash !== C.sha256(`${user.id}:${code}`)) {
    await q("update email_tokens set tries=tries+1 where token_hash=$1", [t.token_hash]);
    fail(`That code isn't right. ${Math.max(0, 4 - t.tries)} tries left.`);
  }
  await q("delete from email_tokens where user_id=$1", [user.id]);
  await q("update users set email_verified_at=coalesce(email_verified_at, now()) where id=$1", [user.id]);
  return json({ ok: true });
}
async function verify(body, ip) {
  const token = String(body.token || "");
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) fail("Bad request.");
  await limit(ip);
  const [r] = await q("delete from email_tokens where token_hash=$1 and expires_at > now() returning user_id", [C.sha256(token)]);
  if (!r) fail("This link has expired or was already used. Log in and press Resend to get a new one.", 400);
  await q("update users set email_verified_at=coalesce(email_verified_at, now()) where id=$1", [r.user_id]);
  return json({ ok: true });
}

// ---------- names offered to this account ----------
async function incoming(m, p, user, c) {
  if (m === "GET" && p.length === 1) {
    if (!user.verified) return json([]);
    const rows = await q(`select t.site, u.email as from_email, t.expires_at from transfers t join users u on u.id=t.from_user
      where t.to_email=$1 and t.expires_at > now() order by t.created_at`, [user.email]);
    return json(rows.map((r) => ({ ...r, expires_at: ms(r.expires_at) })));
  }
  const name = String(p[1] || "").toLowerCase();
  if (m === "POST" && p.length === 3 && ["accept", "decline"].includes(p[2])) {
    if (!user.verified) fail("Confirm your email address first.", 403);
    const [t] = await q("select * from transfers where site=$1 and to_email=$2 and expires_at > now()", [name, user.email]);
    if (!t) fail("That offer has expired or was cancelled.", 404);
    if (p[2] === "decline") { await q("delete from transfers where site=$1", [name]); return json({ ok: true }); }
    // only the owner changes: DNS, where it points and the expiry date stay exactly the same, so nothing goes offline
    const moved = await q("update sites set user_id=$1, updated_at=now() where name=$2 and user_id=$3 returning name", [user.id, name, t.from_user]);
    await q("delete from transfers where site=$1", [name]);
    if (!moved.length) fail("That offer has expired or was cancelled.", 404);
    const [from] = await q("select email from users where id=$1", [t.from_user]);
    if (from) await C.sendEmail(from.email, `${name}.${c.base} was accepted`, `${name}.${c.base} has moved`,
      [`${user.email} accepted ${name}.${c.base}. It's now in their account and no longer in yours.`]);
    return json({ ok: true });
  }
  fail("Not found.", 404);
}

async function currentUser(req) {
  const tokens = [...(req.headers.get("cookie") || "").matchAll(/(?:^|;\s*)__Host-sid=([A-Za-z0-9_-]{20,})/g)].map((m) => m[1]).slice(0, 3);
  for (const t of tokens) {
    const h = C.sha256(t);
    const [u] = await q(`select u.id, u.email, u.email_verified_at is not null as verified, u.news_opt_in as news,
      u.last_seen_at > now() - interval '3 days' as recent, u.last_seen_at < now() - interval '10 minutes' as stale
      from sessions s join users u on u.id=s.user_id where s.token_hash=$1 and s.expires_at > now()`, [h]);
    if (!u) continue;
    // nobody used this account for 3 days: log out, so the next login asks for an email code
    if (!u.recent && C.emailEnabled()) { await q("delete from sessions where token_hash=$1", [h]); continue; }
    if (u.stale !== false) await q("update users set last_seen_at=now() where id=$1", [u.id]);
    return { ...u, tokenHash: h };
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
    const rows = await q(`select s.name, s.mode, s.target, s.title, s.content, s.status, s.expires_at,
      exists(select 1 from records r where r.site=s.name and r.host='@' and r.type='NS') as custom
      from sites s where s.user_id=$1 order by s.created_at`, [user.id]);
    return json(rows.map((r) => ({ ...r, expires_at: ms(r.expires_at), price: C.priceOf(r.name, c) })));
  }

  if (p.length === 1 && m === "POST") {
    const n = String(b.name || "").trim().toLowerCase();
    const why = C.nameProblem(n);
    if (why) fail(why);
    if (!user.verified) fail("Confirm your email address first. Check your inbox for the link, or press Resend.", 403);
    const f = siteFields({ mode: "page", title: b.title || n, content: b.content || "Coming soon." }, c);
    const r = await q(`insert into sites(name, user_id, mode, title, content) values($1,$2,$3,$4,$5)
      on conflict (name) do nothing returning name`, [n, user.id, f.mode, f.title, f.content]);
    if (!r.length) fail("That name was just taken. Try another.", 409);
    return json({ ok: true, price: C.priceOf(n, c), protected: C.isProtected(n) });
  }

  if (p.length === 2 && m === "GET") {
    const s = await ownSite(name, user);
    const recs = await q("select host, type, value from records where site=$1 order by id", [name]);
    return json({ name: s.name, mode: s.mode, target: s.target, title: s.title, content: s.content, status: s.status,
      expires_at: ms(s.expires_at), created_at: ms(s.created_at), price: C.priceOf(s.name, c),
      nameservers: recs.filter((r) => r.host === "@" && r.type === "NS").map((r) => r.value),
      hostRecords: recs.filter((r) => !(r.host === "@" && r.type === "NS")).length,
      owner: user.email, transfer: (await q("select to_email from transfers where site=$1 and expires_at > now()", [name]))[0]?.to_email || null });
  }

  if (p.length === 2 && m === "PUT") {
    const s = await ownSite(name, user);
    const f = siteFields(b, c, s);
    await q("update sites set mode=$1, target=$2, title=$3, content=$4, updated_at=now() where name=$5", [f.mode, f.target, f.title, f.content, name]);
    // warn-only: the save always goes through; a flagged target is reported to the admins
    const chk = await C.checkSite(f);
    if (chk.verdict !== "safe") await C.warnAdmins({ name, email: user.email }, chk.verdict, chk.why, chk.about);
    return json({ ok: true });
  }

  if (p.length === 2 && m === "DELETE") {
    await ownSite(name, user);
    await C.syncSite(name, { off: true });
    await q("delete from sites where name=$1", [name]);
    return json({ ok: true });
  }

  // ----- move a name to another account (like Namecheap's push) -----
  if (p[2] === "transfer" && p.length === 3) {
    const s = await ownSite(name, user);
    if (m === "DELETE") { await q("delete from transfers where site=$1", [name]); return json({ ok: true }); }
    if (m === "POST") {
      const to = cleanEmail(b.email);
      if (to === user.email) fail("That's your own email. Enter the email of the account it should go to.");
      await q(`insert into transfers(site, from_user, to_email) values($1,$2,$3)
        on conflict (site) do update set to_email=$3, from_user=$2, created_at=now(), expires_at=now() + interval '7 days'`, [name, user.id, to]);
      const full = `${s.name}.${c.base}`;
      await C.sendEmail(to, `${full} is being moved to you`, `${full} is waiting for you`,
        [`${user.email} wants to move ${full} into your ${c.base} account.`,
          `Log in or create an account with this email address (${to}) and press Accept. The offer lasts 7 days.`,
          "Everything keeps working while it moves: where it points, its DNS records and its expiry date stay the same."],
        { label: "Open my dashboard", url: `https://${c.base}/app` });
      return json({ ok: true, emailed: C.emailEnabled() });
    }
  }

  if (p[2] === "records") {
    const s = await ownSite(name, user);
    if (p.length === 3 && m === "GET") {
      const rows = await q("select id, host, type, value, ttl from records where site=$1 order by id", [name]);
      const custom = C.isDelegated(rows);
      // "paused": saved, but switched off while the name uses custom name servers
      return json(rows.map((r) => ({ ...r, paused: custom && !(r.host === "@" && r.type === "NS") })));
    }
    if (p.length === 3 && m === "POST") {
      if (!c.dns) fail("DNS records aren't switched on yet.");
      if (!C.isLive(s)) fail("DNS records work once the name is paid and active.");
      const existing = await q("select host, type, value from records where site=$1", [name]);
      const rec = C.cleanRecord(b, existing, c.base);
      const [row] = await q("insert into records(site, host, type, value, ttl) values($1,$2,$3,$4,$5) returning id", [name, rec.host, rec.type, rec.value, rec.ttl]);
      try {
        await C.syncSite(name);
      } catch (e) {
        await q("delete from records where id=$1", [row.id]);
        await C.syncSite(name).catch(() => {});
        fail(e.message, 400);
      }
      return json({ ok: true, id: row.id, paused: C.isDelegated(existing) });
    }
    if (p.length === 4 && m === "PUT") {
      if (!c.dns) fail("DNS records aren't switched on yet.");
      if (!C.isLive(s)) fail("DNS records work once the name is paid and active.");
      const [old] = await q("select * from records where id=$1 and site=$2", [Number(p[3]) || 0, name]);
      if (!old) fail("That record is gone. Refresh the page.", 404);
      if (old.host === "@" && old.type === "NS") fail("Change name servers in the Nameservers section.");
      const existing = await q("select host, type, value from records where site=$1 and id<>$2", [name, old.id]);
      const rec = C.cleanRecord(b, existing, c.base);
      const put = async (r) => {
        const [cur] = await q("select cf_id from records where id=$1", [old.id]);
        if (cur?.cf_id) { await q("update records set cf_id=null where id=$1", [old.id]); await deleteCf(cur.cf_id); }
        await q("update records set host=$1, type=$2, value=$3, ttl=$4 where id=$5", [r.host, r.type, r.value, r.ttl, old.id]);
        await C.syncSite(name);
      };
      try {
        await put(rec);
      } catch (e) {
        await put(old).catch(() => {}); // put the old record back
        fail(e.message, 400);
      }
      return json({ ok: true });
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
  if (p[2] === "nameservers") {
    const s = await ownSite(name, user);
    if (p.length !== 3) fail("Not found.", 404);
    if (!c.dns) fail("DNS records aren't switched on yet.");
    if (!C.isLive(s)) fail("Name servers work once the name is paid and active.");
    const dropOld = async (rows) => {
      for (const o of rows) {
        await q("update records set cf_id=null where id=$1", [o.id]);
        await q("delete from records where id=$1", [o.id]);
        if (o.cf_id) await deleteCf(o.cf_id);
      }
    };
    const old = await q("select * from records where site=$1 and host='@' and type='NS' order by id", [name]);

    // back to safe.gm DNS: the saved host records go live again
    if (m === "DELETE") {
      await dropOld(old);
      try { await C.syncSite(name); }
      catch (e) { return json({ ok: true, warning: `Back on ${c.base}, but one record couldn't be switched on: ${e.message}` }); }
      return json({ ok: true });
    }
    if (m === "POST") {
      const wanted = (Array.isArray(b.servers) ? b.servers : []).map((x) => String(x || "").trim()).filter(Boolean);
      if (wanted.length < 2) fail("Enter at least 2 name servers. Your provider gives you 2 to 4.");
      if (wanted.length > 8) fail("Use up to 8 name servers.");
      const rest = (await q("select host, type, value from records where site=$1", [name])).filter((r) => !(r.host === "@" && r.type === "NS"));
      const added = [];
      for (const v of wanted) added.push(C.cleanRecord({ type: "NS", host: "@", value: v }, [...rest, ...added], c.base, { allowApexNs: true }));

      await dropOld(old);
      const ids = [];
      for (const rec of added) {
        const [row] = await q("insert into records(site, host, type, value, ttl) values($1,'@','NS',$2,$3) returning id", [name, rec.value, rec.ttl]);
        ids.push(row.id);
      }
      try {
        await C.syncSite(name);
      } catch (e) {
        for (const id of ids) {
          const [r] = await q("select cf_id from records where id=$1", [id]);
          if (r?.cf_id) await deleteCf(r.cf_id);
          await q("delete from records where id=$1", [id]);
        }
        for (const o of old) await q("insert into records(site, host, type, value, ttl) values($1,'@','NS',$2,$3)", [name, o.value, o.ttl]);
        await C.syncSite(name).catch(() => {});
        fail(e.message, 400);
      }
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
async function admin(m, p, b, user, c) {
  // ----- email updates to subscribers -----
  if (p[1] === "news" && p.length === 2) {
    if (m === "GET") {
      const [{ n }] = await q("select count(*)::int as n from users where news_opt_in and email_verified_at is not null");
      const past = await q("select id, subject, sent_count, sent_at from news_sends order by sent_at desc limit 20");
      return json({ subscribers: n, emailOn: C.emailEnabled(), past: past.map((x) => ({ ...x, sent_at: ms(x.sent_at) })) });
    }
    if (m === "POST") {
      const subject = String(b.subject || "").trim(), text = String(b.body || "").trim();
      if (subject.length < 3 || subject.length > 150) fail("Write a subject of 3 to 150 characters.");
      if (text.length < 10 || text.length > 10000) fail("Write a message of at least 10 characters.");
      if (!C.emailEnabled()) fail("Email isn't switched on yet. Add BREVO_API_KEY in Netlify first.", 503);
      const lines = text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
      const to = b.test ? await q("select email, news_token from users where id=$1", [user.id])
        : await q("select email, news_token from users where news_opt_in and email_verified_at is not null order by id");
      for (const r of to) if (!r.news_token) { r.news_token = C.newToken(); await q("update users set news_token=$1 where email=$2", [r.news_token, r.email]); }
      const sent = await C.sendBatch(to.map((r) => ({ to: r.email, subject: b.test ? `[Test] ${subject}` : subject, title: subject, lines,
        opts: { unsub: `https://${c.base}/api/unsubscribe?t=${r.news_token}` } })));
      if (!b.test) await q("insert into news_sends(subject, body, sent_count) values($1,$2,$3)", [subject, text, sent]);
      return json({ ok: true, sent, total: to.length });
    }
  }
  if (m === "GET" && p[1] === "overview") {
    const sites = await q(`select s.name, s.mode, s.target, s.status, s.expires_at, u.email
      from sites s join users u on u.id=s.user_id order by s.created_at desc limit 1000`);
    const reports = await q(`select r.id, r.site, r.reason, r.created_at, r.ip='auto-scan' as auto, s.status
      from reports r left join sites s on s.name=r.site order by r.created_at desc limit 200`);
    return json({ sites: sites.map((s) => ({ ...s, expires_at: ms(s.expires_at), protected: C.isProtected(s.name) })), reports: reports.map((r) => ({ ...r, created_at: ms(r.created_at) })) });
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
    if (m === "GET" && p[3] === "inspect") {
      const [full] = await q("select name, mode, target, content from sites where name=$1", [name]);
      const r = await C.checkSite(full);
      return json({ verdict: r.verdict, why: r.why || "", about: r.about || (full.mode === "page" ? "Simple page on safe.gm" : ""), page: r.page || null });
    }
    if (m === "POST" && p[3] === "status") {
      if (!["active", "suspended"].includes(b.status)) fail("Bad status.");
      await q("update sites set status=$1, updated_at=now() where name=$2", [b.status, name]);
      await C.syncSite(name);
      return json({ ok: true });
    }
    if (m === "POST" && p[3] === "owner") {
      const email = cleanEmail(b.email);
      const [u] = await q("select id from users where email=$1", [email]);
      if (!u) fail("No account uses that email yet. Ask them to sign up first, or send the name from its Transfer tab.", 404);
      await q("update sites set user_id=$1, updated_at=now() where name=$2", [u.id, name]);
      await q("delete from transfers where site=$1", [name]);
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
