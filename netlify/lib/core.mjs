// Shared logic for the safe.gm API and the hourly cleanup.
import { neon } from "@neondatabase/serverless";
import { scrypt as _scrypt, randomBytes, createHash, timingSafeEqual } from "node:crypto";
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
    maxSites: Number(env("MAX_SITES") || 5),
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
  "verification news info contact about").split(" "));
// Anything that looks like a bank, wallet, telecom, government or big brand: blocked to stop phishing.
const BLOCK_PARTS = ["bank", "paypal", "google", "facebook", "whatsapp", "instagram", "microsoft", "appleid", "apple-id", "icloud",
  "binance", "coinbase", "afrimoney", "qmoney", "wavemoney", "wave-money", "gtbank", "ecobank", "trustbank", "accessbank", "zenith",
  "standardchartered", "westernunion", "moneygram", "nawec", "gamtel", "gamcel", "africell", "qcell", "comium", "government", "ministry",
  "police", "centralbank", "netflix", "amazon", "tiktok", "telegram", "login", "signin", "wallet", "crypto"];
const BLOCK_EXACT = new Set(["wave", "gra", "cbg", "gov", "gambia", "thegambia", "statehouse", "army", "gaf", "mtn", "orange", "visa", "mastercard"]);

export function nameProblem(n) {
  if (!NAME_RE.test(n)) return "Use 1 to 30 letters, numbers or hyphens. A hyphen can't be first or last.";
  if (n.includes("--")) return "Don't use two hyphens in a row.";
  if (RESERVED.has(n) || BLOCK_EXACT.has(n) || BLOCK_PARTS.some((p) => n.includes(p))) return "That name isn't available.";
  return null;
}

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

// ---------- targets (redirect / proxy) ----------
export function cleanTarget(t, base) {
  let u;
  try { u = new URL(String(t || "").trim()); } catch { fail("Enter your project's full address, starting with https://"); }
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

export function cleanRecord(b, existing) {
  const type = String(b.type || "").toUpperCase();
  let host = String(b.host || "@").trim().toLowerCase().replace(/\.$/, "") || "@";
  let value = String(b.value || "").trim();
  if (!["A", "AAAA", "CNAME", "MX", "TXT"].includes(type)) fail("Pick A, AAAA, CNAME, MX or TXT.");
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
  }

  if (existing.length >= 30) fail("You can have up to 30 records per name.");
  const same = existing.filter((r) => r.host === host);
  if (same.some((r) => r.type === type && r.value === value)) fail("That record already exists.");
  if ((type === "CNAME" && same.length) || same.some((r) => r.type === "CNAME"))
    fail("A CNAME can't share its name with other records. Use a different name or delete the other records.");
  return { type, host, value };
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
    return { type: "MX", name: fqdn, content: h, priority: Number(p), ttl: r.ttl || 300, proxied: false, comment: "safe.gm customer" };
  }
  return { type: r.type, name: fqdn, content: r.value, ttl: r.ttl || 300, proxied: false, comment: "safe.gm customer" };
};
export const isLive = (s) => s && s.status === "active" && s.expires_at && new Date(s.expires_at).getTime() > Date.now();

/*
  Make Cloudflare match the database for one name.
  Live names get their records pushed; expired, suspended or deleted names get them pulled.
  If a name has any record of its own but no A/AAAA/CNAME on "@", the *.safe.gm wildcard stops covering it,
  so we add a proxied placeholder A record that keeps the Worker in front of it.
*/
export async function syncSite(name, { off = false } = {}) {
  const c = cfg();
  if (!c.dns) return;
  const [s] = await q("select * from sites where name=$1", [name]);
  if (!s) return;
  const recs = await q("select * from records where site=$1 order by id", [name]);
  const live = !off && isLive(s);
  const needPh = live && recs.length > 0 && !recs.some((r) => r.host === "@" && ["A", "AAAA", "CNAME"].includes(r.type));

  if (!needPh && s.cf_placeholder) {
    await cf(`/dns_records/${s.cf_placeholder}`, "DELETE");
    await q("update sites set cf_placeholder=null where name=$1", [name]);
  }
  for (const r of recs) {
    if (live && !r.cf_id) {
      const res = await cf("/dns_records", "POST", cfBody(r, fqdnOf(r.host, name, c.base)));
      await q("update records set cf_id=$1 where id=$2", [res.id, r.id]);
    } else if (!live && r.cf_id) {
      await cf(`/dns_records/${r.cf_id}`, "DELETE");
      await q("update records set cf_id=null where id=$1", [r.id]);
    }
  }
  if (needPh && !s.cf_placeholder) {
    const res = await cf("/dns_records", "POST",
      { type: "A", name: `${name}.${c.base}`, content: "192.0.2.1", proxied: true, ttl: 1, comment: "safe.gm placeholder" });
    await q("update sites set cf_placeholder=$1 where name=$2", [res.id, name]);
  }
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
  await q("delete from sessions where expires_at < now()");
  await q("delete from auth_attempts where at < now() - interval '1 day'");
  return log;
}
