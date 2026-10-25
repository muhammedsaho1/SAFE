// Runs the real API against an in-memory Postgres (PGlite) and a fake Cloudflare.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
globalThis.__SAFE_Q__ = async (t, p) => (await db.query(t, p)).rows;
globalThis.__SAFE_ENV__ = { BASE_DOMAIN: "safe.gm", ADMIN_EMAILS: "boss@safe.gm", CF_API_TOKEN: "t", CF_ZONE_ID: "zone", PAY_INFO: "Pay by mobile money.", RESEND_API_KEY: "re_test" };
const sent = [];

// fake Cloudflare DNS
const cfRecords = new Map(); let cfNext = 1; let cfFailNext = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith("https://api.resend.com/")) { sent.push(JSON.parse(init.body)); return Response.json({ id: "em_" + sent.length }); }
  if (!u.startsWith("https://api.cloudflare.com/")) return realFetch(url, init);
  const id = u.split("/dns_records/")[1];
  if (init.method === "POST") {
    if (cfFailNext) { cfFailNext = false; return Response.json({ success: false, errors: [{ message: "Record already exists." }] }, { status: 400 }); }
    const rec = { id: "cf" + cfNext++, ...JSON.parse(init.body) };
    cfRecords.set(rec.id, rec);
    return Response.json({ success: true, result: rec });
  }
  if (init.method === "DELETE") return cfRecords.delete(id) ? Response.json({ success: true, result: { id } }) : Response.json({ success: false }, { status: 404 });
  return Response.json({ success: true, result: [] });
};

const { default: api } = await import("../netlify/functions/api.mjs");
const core = await import("../netlify/lib/core.mjs");

let n = 0;
async function call(method, path, body, cookie = "", ip = "10.0.0." + (++n % 200)) {
  const headers = { cookie, "content-type": "application/json" }; // the dashboard always sends this
  const r = await api(new Request("https://safe.gm/api" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { ip });
  const d = await r.json();
  return { status: r.status, d, cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
}
const KEY = "a".repeat(64), KEY2 = "b".repeat(64);
let alice, boss;

before(async () => {
  await db.exec(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
});

test("schema runs twice without errors", async () => {
  await db.exec(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
});

test("config and availability", async () => {
  const c = await call("GET", "/config");
  assert.equal(c.d.base, "safe.gm");
  assert.equal((await call("GET", "/available/alice")).d.available, true);
  assert.equal((await call("GET", "/available/ecobank-login")).d.available, false);
  assert.equal((await call("GET", "/available/www")).d.available, false);
  assert.equal((await call("GET", "/available/-bad")).d.available, false);
});

test("register, login, wrong password, me", async () => {
  const r = await call("POST", "/register", { email: "Alice@Example.com", key: KEY });
  assert.equal(r.status, 200); alice = r.cookie; assert.match(alice, /^__Host-sid=/);
  assert.equal((await call("POST", "/register", { email: "alice@example.com", key: KEY })).status, 409);
  assert.equal((await call("POST", "/login", { email: "alice@example.com", key: KEY2 })).status, 401);
  const l = await call("POST", "/login", { email: "alice@example.com", key: KEY });
  assert.equal(l.status, 200);
  const me = await call("GET", "/me", undefined, alice);
  assert.equal(me.d.email, "alice@example.com"); assert.equal(me.d.isAdmin, false); assert.equal(me.d.dns, true);
  assert.equal((await call("GET", "/me")).status, 401);
  boss = (await call("POST", "/register", { email: "boss@safe.gm", key: KEY })).cookie;
});

test("writes must be JSON from our own origin", async () => {
  const r = await api(new Request("https://safe.gm/api/sites", { method: "POST", headers: { cookie: alice, "content-type": "text/plain" }, body: "{}" }), {});
  assert.equal(r.status, 415);
  const r2 = await api(new Request("https://safe.gm/api/sites", { method: "POST", headers: { cookie: alice, "content-type": "application/json", origin: "https://evil.com" }, body: "{}" }), {});
  assert.equal(r2.status, 403);
});

test("rate limit on login", async () => {
  let last;
  for (let i = 0; i < 21; i++) last = await call("POST", "/login", { email: "x@y.com", key: KEY }, "", "9.9.9.9");
  assert.equal(last.status, 429);
});

test("reserve, list, edit", async () => {
  assert.equal((await call("POST", "/sites", { name: "alice" }, alice)).status, 200);
  assert.equal((await call("POST", "/sites", { name: "alice" }, boss)).status, 409);
  assert.equal((await call("POST", "/sites", { name: "paypal-help" }, alice)).status, 400);
  assert.equal((await call("GET", "/available/alice")).d.available, false);
  const list = await call("GET", "/sites", undefined, alice);
  assert.equal(list.d.length, 1); assert.equal(list.d[0].expires_at, null); assert.equal(list.d[0].price, 10);
  assert.equal((await call("PUT", "/sites/alice", { mode: "redirect", target: "http://x.com" }, alice)).status, 400);
  assert.equal((await call("PUT", "/sites/alice", { mode: "proxy", target: "https://bob.safe.gm" }, alice)).status, 400);
  assert.equal((await call("PUT", "/sites/alice", { mode: "proxy", target: "https://10.0.0.1" }, alice)).status, 400);
  assert.equal((await call("PUT", "/sites/alice", { mode: "redirect", target: "https://alice-shop.netlify.app" }, alice)).status, 200);
  assert.equal((await call("PUT", "/sites/alice", { mode: "page", title: "Alice", content: "Hello" }, boss)).status, 404);
  const s = (await call("GET", "/sites", undefined, alice)).d[0];
  assert.equal(s.mode, "redirect"); assert.equal(s.target, "https://alice-shop.netlify.app/");
});

test("max names per account", async () => {
  for (const x of ["a1x", "a2x", "a3x", "a4x"]) assert.equal((await call("POST", "/sites", { name: x }, alice)).status, 200);
  assert.equal((await call("POST", "/sites", { name: "a5x" }, alice)).status, 400);
  for (const x of ["a1x", "a2x", "a3x", "a4x"]) assert.equal((await call("DELETE", "/sites/" + x, undefined, alice)).status, 200);
});

test("DNS records need a paid name, then sync to Cloudflare", async () => {
  assert.match((await call("POST", "/sites/alice/records", { type: "TXT", host: "@", value: "hello" }, alice)).d.error, /paid/);
  assert.equal((await call("POST", "/admin/sites/alice/paid", { years: 1 }, alice)).status, 403);
  assert.equal((await call("POST", "/admin/sites/alice/paid", { years: 1 }, boss)).status, 200);
  const s = (await call("GET", "/sites", undefined, alice)).d[0];
  assert.ok(s.expires_at > Date.now() + 360 * 864e5);

  assert.equal((await call("POST", "/sites/alice/records", { type: "A", host: "@", value: "192.168.1.1" }, alice)).status, 400);
  assert.equal((await call("POST", "/sites/alice/records", { type: "MX", host: "@", value: "mail.example.com" }, alice)).status, 200);
  // a record on @ that isn't A/AAAA/CNAME means the placeholder must exist so the Worker keeps serving
  let ph = [...cfRecords.values()].filter((r) => r.comment === "safe.gm placeholder");
  assert.equal(ph.length, 1); assert.equal(ph[0].proxied, true); assert.equal(ph[0].name, "alice.safe.gm");
  const mx = [...cfRecords.values()].find((r) => r.type === "MX");
  assert.equal(mx.priority, 10); assert.equal(mx.content, "mail.example.com");

  assert.equal((await call("POST", "/sites/alice/records", { type: "CNAME", host: "blog", value: "my-blog.netlify.app" }, alice)).status, 200);
  assert.equal((await call("POST", "/sites/alice/records", { type: "TXT", host: "blog", value: "x" }, alice)).status, 400); // CNAME conflict
  assert.equal([...cfRecords.values()].find((r) => r.type === "CNAME").name, "blog.alice.safe.gm");

  // an A on @ hands the whole name to the customer's server: placeholder goes away
  assert.equal((await call("POST", "/sites/alice/records", { type: "A", host: "@", value: "203.0.113.10" }, alice)).status, 200);
  ph = [...cfRecords.values()].filter((r) => r.comment === "safe.gm placeholder");
  assert.equal(ph.length, 0);

  const recs = (await call("GET", "/sites/alice/records", undefined, alice)).d;
  assert.equal(recs.length, 3);
  const a = recs.find((r) => r.type === "A");
  assert.equal((await call("DELETE", "/sites/alice/records/" + a.id, undefined, alice)).status, 200);
  assert.equal([...cfRecords.values()].filter((r) => r.comment === "safe.gm placeholder").length, 1);
  assert.equal([...cfRecords.values()].filter((r) => r.type === "A" && !r.proxied).length, 0);

  // Cloudflare refusing a record rolls it back
  cfFailNext = true;
  const bad = await call("POST", "/sites/alice/records", { type: "TXT", host: "_dmarc", value: "v=DMARC1; p=none" }, alice);
  assert.equal(bad.status, 400); assert.match(bad.d.error, /already exists/);
  assert.equal((await call("GET", "/sites/alice/records", undefined, alice)).d.length, 2);
});

test("suspend pulls records from Cloudflare, restore puts them back", async () => {
  assert.equal((await call("POST", "/admin/sites/alice/status", { status: "suspended" }, boss)).status, 200);
  assert.equal(cfRecords.size, 0);
  assert.equal((await call("POST", "/admin/sites/alice/status", { status: "active" }, boss)).status, 200);
  assert.equal(cfRecords.size, 3); // MX, CNAME, placeholder
});

test("reports and admin overview", async () => {
  assert.equal((await call("POST", "/report", { name: "nobody", reason: "scam page here" })).status, 404);
  assert.equal((await call("POST", "/report", { name: "alice.safe.gm", reason: "fake bank login" })).status, 200);
  const o = await call("GET", "/admin/overview", undefined, boss);
  assert.equal(o.d.reports.length, 1); assert.equal(o.d.sites[0].email, "alice@example.com");
  assert.equal((await call("DELETE", "/admin/reports/" + o.d.reports[0].id, undefined, boss)).status, 200);
});

test("hourly cleanup: unpaid released, expired taken offline, old expired freed", async () => {
  await call("POST", "/sites", { name: "late-payer" }, boss);
  await db.query("update sites set created_at = now() - interval '73 hours' where name='late-payer'");
  await db.query("update sites set expires_at = now() - interval '1 day' where name='alice'");
  let log = await core.cleanup();
  assert.equal(log.released, 1); assert.equal(log.unpublished, 1);
  assert.equal(cfRecords.size, 0);
  assert.equal((await call("GET", "/sites", undefined, alice)).d.length, 1); // still in grace period
  await db.query("update sites set expires_at = now() - interval '31 days' where name='alice'");
  log = await core.cleanup();
  assert.equal(log.deleted, 1);
  assert.equal((await call("GET", "/available/alice")).d.available, true);
});

test("delete own name and logout", async () => {
  await call("POST", "/sites", { name: "bye-bye" }, alice);
  assert.equal((await call("DELETE", "/sites/bye-bye", undefined, alice)).status, 200);
  assert.equal((await call("POST", "/logout", {}, alice)).status, 200);
  assert.equal((await call("GET", "/me", undefined, alice)).status, 401);
});

test("edge-role.sql grants read-only access to the right columns", async () => {
  await db.exec(readFileSync(new URL("../db/edge-role.sql", import.meta.url), "utf8"));
  const r = await db.query("select column_name from information_schema.column_privileges where grantee='safe_edge' order by 1");
  assert.deepEqual(r.rows.map((x) => x.column_name), ["content", "expires_at", "mode", "name", "status", "target", "title"]);
});

test("admin marking paid emails the owner", async () => {
  const e = sent.find((m) => m.subject === "alice.safe.gm is live");
  assert.ok(e); assert.deepEqual(e.to, ["alice@example.com"]); assert.match(e.html, /alice\.safe\.gm/);
});

let carol;
test("forgot and reset password", async () => {
  sent.length = 0;
  assert.equal((await call("POST", "/forgot", { email: "nobody@x.com" })).status, 200);
  assert.equal(sent.length, 0); // same answer, no email: can't probe which accounts exist
  carol = (await call("POST", "/register", { email: "carol@x.com", key: KEY })).cookie;
  assert.equal((await call("POST", "/forgot", { email: "Carol@x.com" })).status, 200);
  assert.equal(sent.length, 1);
  const token = sent[0].text.match(/#reset=(\S+)/)[1];
  assert.equal((await call("POST", "/reset", { email: "boss@safe.gm", token, key: KEY2 })).status, 400);
  const r = await call("POST", "/reset", { email: "carol@x.com", token, key: KEY2 });
  assert.equal(r.status, 200); assert.match(r.cookie, /^__Host-sid=/);
  assert.equal((await call("GET", "/me", undefined, carol)).status, 401); // old devices logged out
  carol = r.cookie;
  assert.equal((await call("POST", "/login", { email: "carol@x.com", key: KEY })).status, 401);
  assert.equal((await call("POST", "/login", { email: "carol@x.com", key: KEY2 })).status, 200);
  assert.equal((await call("POST", "/reset", { email: "carol@x.com", token, key: KEY })).status, 400); // single use
});

test("a cookie planted by a customer name is ignored", async () => {
  const value = carol.split("=")[1];
  assert.equal((await call("GET", "/me", undefined, "sid=" + value)).status, 401);
  assert.equal((await call("GET", "/me", undefined, "sid=junk; __Host-sid=" + value)).status, 200);
});

test("renewal reminder is sent once per term", async () => {
  await call("POST", "/sites", { name: "carol-shop" }, carol);
  await call("POST", "/admin/sites/carol-shop/paid", { years: 1 }, boss);
  await db.query("update sites set expires_at = now() + interval '3 days' where name='carol-shop'");
  sent.length = 0;
  assert.equal((await core.cleanup()).reminded, 1);
  assert.match(sent[0].subject, /^Renew carol-shop\.safe\.gm/);
  assert.equal((await core.cleanup()).reminded, 0);
  // after renewal, the next term gets its own reminder
  await call("POST", "/admin/sites/carol-shop/paid", { years: 1 }, boss);
  await db.query("update sites set expires_at = now() + interval '2 days', reminded_at = now() - interval '1 year' where name='carol-shop'"); // a year later
  assert.equal((await core.cleanup()).reminded, 1);
});

test("delete account removes everything", async () => {
  await call("POST", "/sites/carol-shop/records", { type: "TXT", host: "@", value: "verify=1" }, carol);
  assert.ok(cfRecords.size > 0);
  assert.equal((await call("DELETE", "/me", { confirm: "wrong@x.com" }, carol)).status, 400);
  assert.equal((await call("DELETE", "/me", { confirm: "carol@x.com" }, carol)).status, 200);
  assert.equal(cfRecords.size, 0);
  assert.equal((await call("POST", "/login", { email: "carol@x.com", key: KEY2 })).status, 401);
  assert.equal((await call("GET", "/available/carol-shop")).d.available, true);
});

test("names used by the email provider are reserved", async () => {
  for (const n of ["send", "resend", "bounce", "terms"]) assert.equal((await call("GET", "/available/" + n)).d.available, false);
});
