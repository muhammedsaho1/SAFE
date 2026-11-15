// Shared logic for the safe.gm API and the hourly cleanup.
import { neon } from "@neondatabase/serverless";
import { scrypt as _scrypt, randomBytes, randomInt, createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { isIPv4, isIPv6 } from "node:net";

const scrypt = promisify(_scrypt);

// ---------- env + db ----------
export const env = (k) => globalThis.__SAFE_ENV__?.[k] ?? process.env[k] ?? "";

let _sql;
export async function q(text, params = []) {
  if (globalThis.__SAFE_Q__) return globalThis.__SAFE_Q__(text, params); // tests
  _sql ??= neon(env("DATABASE_URL"));
  return _sql.query(text, params);
}

export function cfg() {
  return {
    base: (env("BASE_DOMAIN") || "safe.gm").toLowerCase(),
    currency: env("CURRENCY") || "USD",
    priceDefault: Number(env("PRICE_DEFAULT") || 10),
    priceShort: Number(env("PRICE_SHORT") || 50),
    shortMax: Number(env("SHORT_MAX") || 4),
    payInfo: env("PAY_INFO"),
    sitekey: env("TURNSTILE_SITEKEY"),
    admins: env("ADMIN_EMAILS").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean),
    dns: !!(env("CF_API_TOKEN") && env("CF_ZONE_ID")),
  };
}
export const priceOf = (name, c = cfg()) => (name.length <= c.shortMax ? c.priceShort : c.priceDefault);

// ---------- errors ----------
export class HttpError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export const fail = (m, s = 400) => { throw new HttpError(m, s); };

// ---------- names ----------
export const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
const RESERVED = new Set(("www api app admin administrator mail email smtp imap pop ftp ns ns1 ns2 ns3 dns cdn static assets img images media " +
  "status help support blog docs dashboard login logout signup register account accounts billing pay payment payments secure security " +
  "root test dev staging beta safe gm abuse postmaster hostmaster webmaster webmail autodiscover autoconfig localhost official verify " +
  "verification news info contact about send resend bounce bounces noreply no-reply terms privacy legal em brevo mta mx smtp2 dkim dmarc spf").split(" "));
// Anything that looks like a bank, wallet, telecom, government or big brand is "protected": anyone can claim it,
// but it only goes live after the admin checks the person and approves it (same Approve step as every name).
const BLOCK_PARTS = ["bank", "paypal", "google", "facebook", "whatsapp", "instagram", "microsoft", "appleid", "apple-id", "icloud",
  "binance", "coinbase", "afrimoney", "qmoney", "wavemoney", "wave-money", "gtbank", "ecobank", "trustbank", "accessbank", "zenith",
  "standardchartered", "westernunion", "moneygram", "nawec", "gamtel", "gamcel", "africell", "qcell", "comium", "government", "ministry",
  "police", "centralbank", "netflix", "amazon", "tiktok", "telegram", "login", "signin", "wallet", "crypto"];
const BLOCK_EXACT = new Set(["wave", "gra", "cbg", "gov", "gambia", "thegambia", "statehouse", "army", "gaf", "mtn", "orange", "visa", "mastercard"]);

export function nameProblem(n) {
  if (!NAME_RE.test(n)) return "Use 1 to 30 letters, numbers or hyphens. A hyphen can't be first or last.";
  if (n.includes("--")) return "Don't use two hyphens in a row.";
  if (RESERVED.has(n)) return "That name isn't available.";
  return null;
}
export const isProtected = (n) => BLOCK_EXACT.has(n) || BLOCK_PARTS.some((p) => n.includes(p));

// ---------- auth ----------
export async function hashKey(key) {
  const salt = randomBytes(16);
  const h = await scrypt(key, salt, 32);
  return `s1$${salt.toString("hex")}$${h.toString("hex")}`;
}
export async function checkKey(key, stored) {
  const [v, s, h] = String(stored).split("$");
  if (v !== "s1" || !s || !h) return false;
  const d = await scrypt(key, Buffer.from(s, "hex"), 32);
  return timingSafeEqual(d, Buffer.from(h, "hex"));
}
export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
export const newCode = () => String(randomInt(0, 1000000)).padStart(6, "0");

export async function verifyTurnstile(token, ip) {
  const secret = env("TURNSTILE_SECRET");
  if (!secret) return;
  if (!token) fail("Please complete the check below.");
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", body: new URLSearchParams({ secret, response: token, remoteip: ip }),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.success) fail("The check didn't pass. Try again.");
}

// ---------- email (Brevo, or Resend as a fallback) ----------
// Brevo (BREVO_API_KEY) is used when set; Resend (RESEND_API_KEY) still works as a fallback.
export const emailEnabled = () => !!(env("BREVO_API_KEY") || env("RESEND_API_KEY"));
const escH = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// One clean, branded layout for every email. lines = paragraphs, button = { label, url }.
// opts: { unsub, code }. code is shown big and bold in its own box, easy to read and copy.
export function emailHtml(title, lines, button, opts = {}) {
  if (typeof opts === "string") opts = { unsub: opts };
  const base = cfg().base, brand = env("EMAIL_BRAND") || "SAFE", unsub = opts.unsub;
  const code = opts.code ? String(opts.code) : "";
  return `<!doctype html><html><head><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"></head>
<body style="margin:0;background:#F4F6FB;font-family:Helvetica,Arial,sans-serif;color:#0B1B3A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6FB;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #DCE2EE">
<tr><td style="height:6px;background:linear-gradient(90deg,#1236C8,#5B6CFF,#8B5CF6);background-color:#1236C8"></td></tr>
<tr><td style="padding:24px 28px 6px"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="vertical-align:middle"><img src="https://${escH(base)}/email-logo.png" width="40" height="40" alt="" style="display:block;border:0;border-radius:10px"></td>
<td style="vertical-align:middle;padding-left:12px;font-size:22px;font-weight:800;letter-spacing:.06em;color:#0B1B3A">${escH(brand)}</td></tr></table></td></tr>
<tr><td style="padding:14px 28px 0;font-size:26px;line-height:1.2;font-weight:800">${escH(title)}</td></tr>
${code ? `<tr><td style="padding:22px 28px 6px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td align="center" style="background:#EEF2FF;border:1px solid #D5DDFF;border-radius:14px;padding:20px 12px">
<div style="font-size:13px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#4A5873">Your code</div>
<div style="margin-top:8px;font-family:'SF Mono',Menlo,Consolas,'Courier New',monospace;font-size:40px;line-height:1;font-weight:800;letter-spacing:.28em;color:#1236C8">${escH(code)}</div>
</td></tr></table></td></tr>` : ""}
${lines.map((l) => `<tr><td style="padding:14px 28px 0;font-size:16px;line-height:1.55;color:#4A5873">${escH(l)}</td></tr>`).join("")}
${button ? `<tr><td style="padding:24px 28px 4px"><a href="${escH(button.url)}" style="display:inline-block;background:#1236C8;color:#ffffff;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:999px">${escH(button.label)}</a></td></tr>` : ""}
<tr><td style="padding:26px 28px 28px;font-size:13px;color:#8A96B2">${unsub ? `You're getting this because you subscribed to updates from ${escH(brand)} (${escH(base)}). <a href="${escH(unsub)}" style="color:#8A96B2">Unsubscribe</a>` : `You're getting this because you have an account at ${escH(base)}.`}</td></tr>
</table></td></tr></table></body></html>`;
}

// opts.unsub: an unsubscribe link, shown in the footer and sent as List-Unsubscribe so mail apps show their own button
const emailBody = (to, subject, title, lines, button, opts = {}) => {
  const c = cfg();
  const text = [title, "", ...(opts.code ? [`Your code: ${opts.code}`, ""] : []), ...lines, ...(button ? ["", `${button.label}: ${button.url}`] : []), ...(opts.unsub ? ["", `Unsubscribe: ${opts.unsub}`] : [])].join("\n");
  return {
    from: env("EMAIL_FROM") || `${env("EMAIL_BRAND") || "SAFE"} <no-reply@${c.base}>`, to: [to], subject, text,
    ...(env("EMAIL_REPLY_TO") ? { reply_to: env("EMAIL_REPLY_TO") } : {}), html: emailHtml(title, lines, button, opts),
    ...(opts.unsub ? { headers: { "List-Unsubscribe": `<${opts.unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}),
  };
};
// "safe.gm <no-reply@safe.gm>" -> { name, email }
const addr = (v) => { const m = String(v).match(/^\s*(.*?)\s*<([^>]+)>\s*$/); return m ? { name: m[1] || undefined, email: m[2] } : { email: String(v).trim() }; };
async function deliver(m) {
  if (env("BREVO_API_KEY")) {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env("BREVO_API_KEY"), "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ sender: addr(m.from), to: m.to.map((email) => ({ email })), subject: m.subject, htmlContent: m.html, textContent: m.text,
        ...(m.reply_to ? { replyTo: addr(m.reply_to) } : {}), ...(m.headers ? { headers: m.headers } : {}) }),
    });
    if (!r.ok) console.error("email failed", r.status, await r.text().catch(() => ""));
    return r.ok;
  }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify(m),
  });
  if (!r.ok) console.error("email failed", r.status, await r.text().catch(() => ""));
  return r.ok;
}
export async function sendEmail(to, subject, title, lines, button, opts) {
  if (!emailEnabled()) return false;
  try { return await deliver(emailBody(to, subject, title, lines, button, opts)); }
  catch (e) { console.error("email failed", e.message); return false; }
}
// many emails, a few at a time. msgs = [{ to, subject, title, lines, button, opts }]
export async function sendBatch(msgs) {
  if (!emailEnabled()) return 0;
  let sent = 0;
  for (let i = 0; i < msgs.length; i += 10) {
    const ok = await Promise.all(msgs.slice(i, i + 10).map((m) => sendEmail(m.to, m.subject, m.title, m.lines, m.button, m.opts)));
    sent += ok.filter(Boolean).length;
  }
  return sent;
}
const day = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

export async function emailLive(name) {
  const c = cfg();
  const [s] = await q("select s.expires_at, u.email from sites s join users u on u.id=s.user_id where s.name=$1", [name]);
  if (!s) return;
  await sendEmail(s.email, `${name}.${c.base} is live`, `${name}.${c.base} is live`,
    [`Thanks for your payment. Your name is active until ${day(s.expires_at)}.`, "You can change where it points any time from your dashboard."],
    { label: `Open ${name}.${c.base}`, url: `https://${name}.${c.base}` });
}

// ---------- targets (redirect / proxy) ----------
// Customers can type just their Netlify project name ("my-shop"), a bare domain ("shop.example.com") or a full https:// address.
export function expandTarget(t) {
  let s = String(t || "").trim();
  if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)) return `https://${s.toLowerCase()}.netlify.app`;
  if (s && !/^[a-z][a-z0-9+.-]*:/i.test(s)) s = "https://" + s.replace(/^\/+/, "");
  return s;
}
export function cleanTarget(t, base) {
  let u;
  try { u = new URL(expandTarget(t)); } catch { fail("Enter your project's full address, starting with https://"); }
  if (u.protocol !== "https:") fail("The address must start with https://");
  const h = u.hostname.toLowerCase();
  if (isIPv4(h) || h.includes(":") || h.startsWith("[") || h === "localhost" || !h.includes(".")) fail("Use a web address, not an IP address.");
  if (h === base || h.endsWith("." + base)) fail(`Point it at your project, not at a ${base} address.`);
  if (u.username || u.password) fail("Remove the username and password from the address.");
  u.hash = "";
  const s = u.toString();
  if (s.length > 500) fail("That address is too long.");
  return s;
}

// ---------- DNS records ----------
const LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?";
const HOST_RE = new RegExp(`^(?:@|${LABEL}(?:\\.${LABEL})*)$`);
const DOMAIN_RE = new RegExp(`^(?=.{1,253}$)(?:${LABEL}\\.)+[a-z]{2,63}$`);
const privV4 = (ip) => {
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
};

const RECORD_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "SRV", "CAA"];
const inRange = (s, max) => /^\d{1,5}$/.test(s) && Number(s) <= max;

// TTL choices, in seconds. 1 means "Automatic" in Cloudflare (5 minutes for DNS-only records).
export const TTLS = [1, 60, 300, 600, 1800, 3600, 7200, 14400, 43200, 86400];
const isApexNs = (r) => r.host === "@" && r.type === "NS";

/*
  Check one record. "existing" is every other record of the name.
  A name has two sets of records that are never live together, like Namecheap:
    - its custom name servers (NS on @), set from the Nameservers box (allowApexNs), and
    - its host records (everything else), managed in Advanced DNS.
  While custom name servers are on, host records stay saved but switched off.
*/
export function cleanRecord(b, existing, base, { allowApexNs = false } = {}) {
  const type = String(b.type || "").toUpperCase();
  let host = String(b.host || "@").trim().toLowerCase().replace(/\.$/, "") || "@";
  let value = String(b.value || "").trim();
  if (!RECORD_TYPES.includes(type)) fail("Pick A, AAAA, CNAME, MX, TXT, NS, SRV or CAA.");
  if (host.length > 100 || !HOST_RE.test(host)) fail("The record name can be @ or something like blog or _dmarc.");
  if (!value) fail("Enter a value for the record.");

  if (type === "A") {
    if (!isIPv4(value) || privV4(value)) fail("An A record needs a public IPv4 address, like 203.0.113.10.");
  } else if (type === "AAAA") {
    if (!isIPv6(value) || /^(::1?$|f[cd]|fe80)/i.test(value)) fail("An AAAA record needs a public IPv6 address.");
    value = value.toLowerCase();
  } else if (type === "CNAME") {
    value = value.toLowerCase().replace(/\.$/, "");
    if (!DOMAIN_RE.test(value)) fail("A CNAME needs a domain, like my-site.netlify.app.");
  } else if (type === "MX") {
    const m = value.toLowerCase().replace(/\.$/, "").match(/^(?:(\d{1,5})\s+)?(\S+)$/);
    if (!m || !DOMAIN_RE.test(m[2]) || Number(m[1] ?? 10) > 65535) fail("An MX record looks like: 10 mail.example.com");
    value = `${Number(m[1] ?? 10)} ${m[2]}`;
  } else if (type === "TXT") {
    if (value.length > 2048 || /[\u0000-\u001f]/.test(value)) fail("TXT records can be up to 2048 plain characters.");
  } else if (type === "NS") {
    value = value.toLowerCase().replace(/\.$/, "");
    if (!DOMAIN_RE.test(value) || isIPv4(value)) fail("An NS record needs a name server, like ns1.example.com.");
    if (base && (value === base || value.endsWith("." + base))) fail(`Use a name server outside ${base}.`);
  } else if (type === "SRV") {
    if (!/^_[a-z0-9-]+\._[a-z0-9-]+(\.|$)/.test(host)) fail("An SRV name looks like _sip._tcp.");
    const [pr, wt, pt, tg0, ...extra] = value.toLowerCase().split(/\s+/);
    const tg = tg0 === "." ? "." : (tg0 || "").replace(/\.$/, "");
    if (extra.length || !inRange(pr, 65535) || !inRange(wt, 65535) || !inRange(pt, 65535) || !(tg === "." || DOMAIN_RE.test(tg)))
      fail("An SRV record looks like: 10 5 5060 sip.example.com (priority, weight, port, server).");
    value = `${Number(pr)} ${Number(wt)} ${Number(pt)} ${tg}`;
  } else if (type === "CAA") {
    const m = value.match(/^(\d{1,3})\s+(issue|issuewild|iodef)\s+(.+)$/i);
    const tag = m && m[2].toLowerCase();
    const v = m ? m[3].trim().replace(/^"(.*)"$/, "$1").trim() : "";
    const okV = tag === "iodef"
      ? /^(?:mailto:[^\s"]{3,200}|https?:\/\/[^\s"]{4,200})$/i.test(v)
      : /^(?:;|[a-z0-9][a-z0-9.-]{0,100}(?:\s*;\s*[a-z0-9_.-]+=[a-z0-9_.:-]+)*)$/i.test(v);
    if (!m || Number(m[1]) > 255 || !okV) fail('A CAA record looks like: 0 issue "letsencrypt.org"');
    value = `${Number(m[1])} ${tag} ${v}`;
  }

  const ttl = b.ttl === undefined || b.ttl === null || b.ttl === "" ? 1 : Number(b.ttl);
  if (!TTLS.includes(ttl)) fail("Pick a TTL from the list.");

  const apex = type === "NS" && host === "@";
  if (apex && !allowApexNs) fail("To use other name servers for the whole name, use the Nameservers section.");
  if (existing.length >= 30) fail("You can have up to 30 records per name.");
  const set = existing.filter((r) => isApexNs(r) === apex); // only records that can be live together can clash
  const same = set.filter((r) => r.host === host);
  if (same.some((r) => r.type === type && r.value === value)) fail("That record already exists.");
  if (type === "NS" ? same.some((r) => r.type !== "NS") : same.some((r) => r.type === "NS"))
    fail("A name that has NS records can't have other records at the same name. Use a different name or delete the others.");
  if ((type === "CNAME" && same.length) || same.some((r) => r.type === "CNAME"))
    fail("A CNAME can't share its name with other records. Use a different name or delete the other records.");
  return { type, host, value, ttl };
}

// ---------- Cloudflare ----------
async function cf(path, method = "GET", body) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${env("CF_ZONE_ID")}${path}`, {
    method,
    headers: { Authorization: `Bearer ${env("CF_API_TOKEN")}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (method === "DELETE" && r.status === 404) return {};
  if (!r.ok || d.success === false) throw new HttpError(d.errors?.[0]?.message || `Cloudflare error ${r.status}`, 502);
  return d.result || {};
}
export const fqdnOf = (host, name, base) => (host === "@" ? `${name}.${base}` : `${host}.${name}.${base}`);
const cfBody = (r, fqdn) => {
  if (r.type === "MX") {
    const [p, h] = r.value.split(" ");
    return { type: "MX", name: fqdn, content: h, priority: Number(p), ttl: r.ttl || 1, proxied: false, comment: "safe.gm customer" };
  }
  if (r.type === "SRV") {
    const [priority, weight, port, target] = r.value.split(" ");
    return { type: "SRV", name: fqdn, data: { priority: Number(priority), weight: Number(weight), port: Number(port), target }, ttl: r.ttl || 1, proxied: false, comment: "safe.gm customer" };
  }
  if (r.type === "CAA") {
    const m = r.value.match(/^(\d+) (\S+) (.*)$/);
    return { type: "CAA", name: fqdn, data: { flags: Number(m[1]), tag: m[2], value: m[3] }, ttl: r.ttl || 1, proxied: false, comment: "safe.gm customer" };
  }
  return { type: r.type, name: fqdn, content: r.value, ttl: r.ttl || 1, proxied: false, comment: "safe.gm customer" };
};
export const isLive = (s) => s && s.status === "active" && s.expires_at && new Date(s.expires_at).getTime() > Date.now();

/*
  Make Cloudflare match the database for one name.
  Live names get their records pushed; expired, suspended or deleted names get them pulled.
  If a name has any record of its own but no A/AAAA/CNAME on "@", the *.safe.gm wildcard stops covering it,
  so we add a proxied placeholder A record that keeps the Worker in front of it.
*/
export const isDelegated = (recs) => recs.some(isApexNs);

export async function syncSite(name, { off = false } = {}) {
  const c = cfg();
  if (!c.dns) return;
  const [s] = await q("select * from sites where name=$1", [name]);
  if (!s) return;
  const recs = await q("select * from records where site=$1 order by id", [name]);
  const live = !off && isLive(s);
  const custom = isDelegated(recs);
  // with custom name servers only the NS set is published; the host records wait, saved, until the customer switches back
  const wanted = (r) => live && (custom ? isApexNs(r) : true);
  const hosts = recs.filter((r) => !isApexNs(r));
  const needPh = live && !custom && hosts.length > 0 && !hosts.some((r) => r.host === "@" && ["A", "AAAA", "CNAME"].includes(r.type));

  // remove first, then add: Cloudflare won't hold NS and other records on the same name at once
  if (!needPh && s.cf_placeholder) {
    await cf(`/dns_records/${s.cf_placeholder}`, "DELETE");
    await q("update sites set cf_placeholder=null where name=$1", [name]);
  }
  for (const r of recs) {
    if (!wanted(r) && r.cf_id) {
      await cf(`/dns_records/${r.cf_id}`, "DELETE");
      await q("update records set cf_id=null where id=$1", [r.id]);
    }
  }
  // www.<name> works too (the edge sends it to <name>), unless the customer runs their own www or name servers
  try { await syncWwwOne(name, live && !custom && !recs.some((r) => r.host === "www")); } catch (e) { console.error("www", name, e.message); }
  for (const r of recs) {
    if (wanted(r) && !r.cf_id) {
      const res = await cf("/dns_records", "POST", cfBody(r, fqdnOf(r.host, name, c.base)));
      await q("update records set cf_id=$1 where id=$2", [res.id, r.id]);
    }
  }
  if (needPh && !s.cf_placeholder) {
    const res = await cf("/dns_records", "POST",
      { type: "A", name: `${name}.${c.base}`, content: "192.0.2.1", proxied: true, ttl: 1, comment: "safe.gm placeholder" });
    await q("update sites set cf_placeholder=$1 where name=$2", [res.id, name]);
  }
}

// ---------- www.<name> ----------
/*
  The *.safe.gm wildcard only covers one level, so www.alice.safe.gm needs its own record.
  We add a proxied placeholder A record (tagged WWW_TAG) for every live name; the edge Worker
  then sends www.alice.safe.gm to alice.safe.gm. Records we didn't tag are never touched.
*/
const WWW_TAG = "safe.gm www";
const wwwRecord = (fqdn) => ({ type: "A", name: fqdn, content: "192.0.2.1", proxied: true, ttl: 1, comment: WWW_TAG });

export async function syncWwwOne(name, want) {
  const c = cfg();
  if (!c.dns) return;
  const fqdn = `www.${name}.${c.base}`;
  const found = await cf(`/dns_records?name=${encodeURIComponent(fqdn)}`);
  const list = Array.isArray(found) ? found : [];
  if (want && !list.length) await cf("/dns_records", "POST", wwwRecord(fqdn));
  if (!want) for (const r of list.filter((x) => x.comment === WWW_TAG)) await cf(`/dns_records/${r.id}`, "DELETE");
}

// Hourly: make Cloudflare match the database for every name (adds missing www records, removes stale ones).
// Works in small batches so one run stays well inside Cloudflare's per-request limits.
export async function syncAllWww(max = 35) {
  const c = cfg();
  if (!c.dns) return { skipped: true };
  const want = new Set((await q(`select s.name from sites s where s.status='active' and s.expires_at > now()
    and not exists (select 1 from records r where r.site=s.name and (r.host='www' or (r.host='@' and r.type='NS')))`)).map((r) => r.name));
  const tagged = new Map(), taken = new Set(), suffix = `.${c.base}`;
  for (let page = 1; page <= 10; page++) {
    const res = await cf(`/dns_records?per_page=1000&page=${page}`);
    const rows = Array.isArray(res) ? res : [];
    for (const r of rows) {
      const n = r.name.toLowerCase();
      if (!n.startsWith("www.") || !n.endsWith(suffix)) continue;
      const name = n.slice(4, -suffix.length);
      if (name.includes(".")) continue;
      taken.add(name);
      if (r.comment === WWW_TAG) tagged.set(name, r.id);
    }
    if (rows.length < 1000) break;
  }
  let added = 0, removed = 0, budget = max;
  for (const [name, id] of tagged) {
    if (budget <= 0) break;
    if (!want.has(name)) { try { await cf(`/dns_records/${id}`, "DELETE"); removed++; } catch (e) { console.error("www remove", name, e.message); } budget--; }
  }
  for (const name of want) {
    if (budget <= 0) break;
    if (taken.has(name)) continue;
    try { await cf("/dns_records", "POST", wwwRecord(`www.${name}${suffix}`)); added++; } catch (e) { console.error("www add", name, e.message); }
    budget--;
  }
  return { added, removed, pending: Math.max(0, [...want].filter((n) => !taken.has(n)).length - added) };
}

// ---------- harmful-link protection ----------
/*
  Keeps an eye on safe.gm for Google's blocklists: a name that points at (or links to) malware or phishing
  is reported to the admins (on save and by the hourly scan). Nothing is switched off automatically.
  Checks used:
   1. Cloudflare's malware-blocking DNS (1.1.1.2). Free, no key. It answers 0.0.0.0 for known malware/phishing hosts.
   2. Google Safe Browsing, the same list Chrome uses, when SAFE_BROWSING_KEY is set in Netlify.
  If a check can't be reached, the link is allowed (we never block a customer because a check was down).
*/
export const linksIn = (text) => [...new Set((String(text || "").match(/https?:\/\/[^\s"'<>()]+/gi) || []).map((u) => u.replace(/[.,;:!?]+$/, "")))].slice(0, 50);
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };

async function cfMalwareDns(host) {
  try {
    const r = await fetch(`https://security.cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
      { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) return false;
    const d = await r.json();
    return (d.Answer || []).some((a) => a.type === 1 && a.data === "0.0.0.0");
  } catch { return false; }
}

async function googleSafeBrowsing(urls) {
  const key = env("SAFE_BROWSING_KEY");
  if (!key || !urls.length) return new Map();
  try {
    const r = await fetch(`https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(key)}`, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ client: { clientId: "safe-gm", clientVersion: "1.0" }, threatInfo: {
        threatTypes: ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"],
        platformTypes: ["ANY_PLATFORM"], threatEntryTypes: ["URL"], threatEntries: urls.slice(0, 500).map((url) => ({ url })) } }),
    });
    if (!r.ok) { console.error("safe browsing", r.status); return new Map(); }
    const d = await r.json();
    const kind = { MALWARE: "malware", SOCIAL_ENGINEERING: "phishing", UNWANTED_SOFTWARE: "unwanted software", POTENTIALLY_HARMFUL_APPLICATION: "harmful apps" };
    return new Map((d.matches || []).map((m) => [m.threat.url, kind[m.threatType] || "harmful content"]));
  } catch { return new Map(); }
}

// Returns null when everything is clean, or a short reason like "https://bad.example is flagged for phishing".
export async function findThreat(urls) {
  urls = [...new Set(urls.filter(Boolean))];
  if (!urls.length) return null;
  const g = await googleSafeBrowsing(urls);
  for (const u of urls) if (g.has(u)) return `${u} is flagged for ${g.get(u)}`;
  const hosts = [...new Set(urls.map(hostOf).filter(Boolean))];
  for (let i = 0; i < hosts.length; i += 10) {
    const res = await Promise.all(hosts.slice(i, i + 10).map(async (h) => (await cfMalwareDns(h)) && h));
    const bad = res.find(Boolean);
    if (bad) return `${bad} is flagged for malware or phishing`;
  }
  return null;
}

// Full check for one name: block lists first, then read the page it points at.
export async function checkSite(s) {
  const listed = await findThreat(siteUrls(s));
  if (listed) return { verdict: "danger", why: listed };
  if (s.mode === "page" || !s.target) return { verdict: "safe" };
  const p = await inspectPage(s.target);
  return { verdict: p.verdict, why: p.reasons.length ? `${s.target} is a ${p.reasons.join("; ")}` : "", about: p.about, page: p };
}
/*
  Page check: opens the page a name points at and works out what it is about.
  - "danger": a login/password page that dresses up as a bank, wallet, telecom or big brand it isn't
    (classic phishing). Reported to the admins with an email; stays live until an admin acts.
  - "review": asks for card numbers, PINs, OTP codes or wallet recovery phrases, or uses a brand name in its
    title. Allowed, but the admin gets a report to look at.
*/
const BRANDS = ["paypal", "google", "gmail", "facebook", "whatsapp", "instagram", "microsoft", "outlook", "office365", "apple", "icloud",
  "binance", "coinbase", "metamask", "trust wallet", "afrimoney", "qmoney", "wave", "gtbank", "ecobank", "trust bank", "access bank", "zenith",
  "standard chartered", "western union", "moneygram", "nawec", "gamtel", "gamcel", "africell", "qcell", "netflix", "amazon", "tiktok",
  "telegram", "central bank", "visa", "mastercard", "safe.gm"];
const SECRETS = /\b(card number|cvv|cvc|security code|expiry date|\bpin\b|one[- ]time (pass)?code|otp|seed phrase|recovery phrase|secret phrase|private key|12[- ]word|24[- ]word)/i;
const SCAMS = /\b(double your (money|bitcoin|crypto)|send (btc|bitcoin|usdt|eth) and (get|receive)|guaranteed (profit|returns)|claim your (prize|reward) now|your account (has been|will be) (suspended|locked|closed))/i;
const textOf = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

export async function inspectPage(url) {
  const out = { url, reachable: false, title: "", description: "", about: "", verdict: "safe", reasons: [] };
  let html = "";
  try {
    const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(7000),
      headers: { "user-agent": "Mozilla/5.0 (compatible; SafeGmLinkCheck/1.0; +https://safe.gm)", accept: "text/html" } });
    out.status = r.status; out.finalUrl = r.url || url;
    if (!(r.headers.get("content-type") || "").includes("html")) { out.reachable = r.ok; out.about = r.headers.get("content-type") || "not a web page"; return out; }
    const reader = r.body.getReader(); let size = 0; const chunks = [];
    while (size < 400000) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; }
    reader.cancel().catch(() => {});
    html = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    out.reachable = r.ok;
  } catch { out.about = "Couldn't open the page."; return out; }

  const pick = (re) => (html.match(re)?.[1] || "").replace(/\s+/g, " ").trim().slice(0, 200);
  out.title = textOf(pick(/<title[^>]*>([\s\S]*?)<\/title>/i));
  out.description = pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i) || pick(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)/i);
  const heads = textOf((html.match(/<h[12][^>]*>[\s\S]*?<\/h[12]>/gi) || []).slice(0, 4).join(" ")).toLowerCase();
  const text = textOf(html).toLowerCase();
  const forms = (html.match(/<form[\s\S]*?<\/form>/gi) || []).join(" ").toLowerCase();
  const hasPassword = /type=["']?password/i.test(html);
  const host = (hostOf(out.finalUrl) || "").replace(/^www\./, "");
  const brandInTitle = BRANDS.find((b) => (out.title.toLowerCase() + " " + heads).includes(b) && !host.replace(/[.-]/g, "").includes(b.replace(/[ .]/g, "")));
  const brandInForm = BRANDS.find((b) => forms.includes(b) && !host.replace(/[.-]/g, "").includes(b.replace(/[ .]/g, "")));
  const brand = brandInTitle || brandInForm;
  const asksSecrets = SECRETS.test(forms) || (hasPassword && SECRETS.test(text.slice(0, 5000)));
  const scam = SCAMS.test(text.slice(0, 20000));

  // what kind of page is it?
  const kinds = [];
  if (hasPassword) kinds.push("login page");
  if (/add to cart|checkout|price|buy now|\$\s?\d|gmd|dalasi/.test(text)) kinds.push("shop");
  if (/school|students|admission|pupils|term/.test(text)) kinds.push("school");
  if (/church|mosque|islamic|quran|bible/.test(text)) kinds.push("religious");
  if (/blog|posted on|read more|article/.test(text)) kinds.push("blog / news");
  if (/portfolio|my work|about me|hire me/.test(text)) kinds.push("portfolio");
  if (/casino|betting|bet now|jackpot|slots/.test(text)) kinds.push("gambling");
  if (/bitcoin|crypto|usdt|forex|investment plan/.test(text)) kinds.push("crypto / investment");
  out.about = [out.title || out.description || "No title", kinds.length ? `(${kinds.join(", ")})` : ""].join(" ").trim();

  if (hasPassword && brand) { out.verdict = "danger"; out.reasons.push(`login page that looks like ${brand} but isn't on ${brand}'s website`); }
  if (scam) { out.verdict = "danger"; out.reasons.push("scam wording (guaranteed profit, double your money or fake account warning)"); }
  if (out.verdict !== "danger") {
    if (asksSecrets) { out.verdict = "review"; out.reasons.push("asks for card numbers, PINs, codes or a wallet recovery phrase"); }
    if (brand) { out.verdict = "review"; out.reasons.push(`uses the name ${brand}`); }
    if (kinds.includes("gambling")) { out.verdict = "review"; out.reasons.push("gambling content"); }
  }
  return out;
}

export const siteUrls = (s) => [s.mode !== "page" ? s.target : null, ...linksIn(s.content)];

/*
  Warn-only: nothing is ever switched off automatically. A flagged name stays live,
  and the admins (ADMIN_EMAILS) get a report in Admin plus an email, at most once a week per name.
  Only an admin decides to suspend or delete it.
*/
export async function warnAdmins(s, verdict, why, about) {
  const c = cfg();
  const seen = await q("select 1 from reports where site=$1 and ip='auto-scan' and created_at > now() - interval '7 days'", [s.name]);
  if (seen.length) return false;
  const reason = verdict === "danger" ? `WARNING: ${why}.${about ? ` Page: ${about}` : ""} Still live, your call.` : `Please check: ${why}.${about ? ` Page: ${about}` : ""}`;
  await q("insert into reports(site, reason, ip) values($1,$2,'auto-scan')", [s.name, reason]);
  if (verdict === "danger") {
    for (const a of c.admins) await sendEmail(a, `Warning: ${s.name}.${c.base} may be harmful`, "A name needs your attention",
      [`${s.name}.${c.base}${s.email ? ` (owner ${s.email})` : ""}: ${why}.`, about ? `What the page is about: ${about}` : "",
        "It is still live. Nothing was switched off. Open Admin to look at it and suspend it yourself if needed."].filter(Boolean),
      { label: "Open Admin", url: `https://${c.base}/app` }).catch(() => {});
  }
  return true;
}

// Hourly scan: reports flagged names to the admins. Never suspends anything.
export async function scanLinks() {
  const live = await q(`select s.name, s.mode, s.target, s.content, u.email from sites s join users u on u.id=s.user_id
    where s.status='active' and s.expires_at > now() and (s.mode <> 'page' or s.content ilike '%http%')`);
  let warned = 0;
  for (const s of live) {
    const r = await checkSite(s);
    if (r.verdict === "safe") continue;
    if ((await warnAdmins(s, r.verdict, r.why, r.about)) && r.verdict === "danger") warned++;
  }
  return warned;
}

// ---------- hourly cleanup ----------
export async function cleanup() {
  const log = { released: 0, unpublished: 0, deleted: 0 };
  const stale = await q("delete from sites where expires_at is null and created_at < now() - interval '72 hours' returning name");
  log.released = stale.length;

  const off = await q(`select distinct s.name from sites s left join records r on r.site=s.name and r.cf_id is not null
    where (s.status <> 'active' or s.expires_at < now()) and (r.id is not null or s.cf_placeholder is not null)`);
  for (const { name } of off) {
    try { await syncSite(name); log.unpublished++; } catch (e) { console.error("unpublish", name, e.message); }
  }

  const gone = await q("select name from sites where expires_at < now() - interval '30 days'");
  for (const { name } of gone) {
    try { await syncSite(name, { off: true }); await q("delete from sites where name=$1", [name]); log.deleted++; }
    catch (e) { console.error("release", name, e.message); }
  }
  // renewal reminders, 7 days before expiry (once per term)
  log.reminded = 0;
  if (emailEnabled()) {
    const c = cfg();
    const due = await q(`select s.name, s.expires_at, u.email from sites s join users u on u.id=s.user_id
      where s.status='active' and s.expires_at > now() and s.expires_at < now() + interval '7 days'
      and (s.reminded_at is null or s.reminded_at < s.expires_at - interval '8 days') limit 200`);
    for (const s of due) {
      const ok = await sendEmail(s.email, `Renew ${s.name}.${c.base} before ${day(s.expires_at)}`, `Time to renew ${s.name}.${c.base}`,
        [`Your name expires on ${day(s.expires_at)}. Renew for ${c.currency} ${priceOf(s.name, c)} to keep it for another year.`,
          c.payInfo || "Your dashboard shows how to pay.", "If you don't renew, the page stops on that day and the name is released 30 days later."],
        { label: "Open my dashboard", url: `https://${c.base}/app` });
      if (ok) { await q("update sites set reminded_at=now() where name=$1", [s.name]); log.reminded++; }
    }
  }
  try { log.warned = await scanLinks(); } catch (e) { console.error("link scan", e.message); }
  await q("delete from password_resets where expires_at < now()");
  await q("delete from email_tokens where expires_at < now()");
  await q("delete from login_codes where expires_at < now()");
  await q("delete from transfers where expires_at < now()");
  await q("delete from sessions where expires_at < now()");
  await q("delete from auth_attempts where at < now() - interval '1 day'");
  return log;
}
