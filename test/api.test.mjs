// Runs the real API against an in-memory Postgres (PGlite) and a fake Cloudflare.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
globalThis.__SAFE_Q__ = async (t, p) => (await db.query(t, p)).rows;
globalThis.__SAFE_ENV__ = { BASE_DOMAIN: "safe.gm", ADMIN_EMAILS: "boss@safe.gm", CF_API_TOKEN: "t", CF_ZONE_ID: "zone", PAY_INFO: "Pay by mobile money.", BREVO_API_KEY: "xkeysib-test" };
const sent = [];

// fake Cloudflare DNS
const cfRecords = new Map(); let cfNext = 1; let cfFailNext = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith("https://fake-bank-login.example") ) return new Response('<html><head><title>Ecobank Online Banking - Sign in</title></head><body><h1>Ecobank</h1><form><input name=u><input type=password name=p></form></body></html>', { headers: { "content-type": "text/html" } });
  if (u.startsWith("https://card-shop.example")) return new Response('<html><head><title>Kora Shop</title><meta name="description" content="Handmade bags"></head><body><h1>Kora Shop</h1><p>Buy now GMD 500</p><form>Card number <input name=c> CVV <input name=v></form></body></html>', { headers: { "content-type": "text/html" } });
  if (u.startsWith("https://good.example")) return new Response('<html><head><title>Awa Portfolio</title></head><body><h1>About me</h1><p>My work and portfolio</p></body></html>', { headers: { "content-type": "text/html" } });
  if (u.startsWith("https://security.cloudflare-dns.com/")) { // fake malware-blocking DNS: any host with "evil" is blocked
    const name = new URL(u).searchParams.get("name");
    return Response.json({ Status: 0, Answer: [{ name, type: 1, data: name.includes("evil") ? "0.0.0.0" : "93.184.216.34" }] });
  }
  if (u.startsWith("https://api.brevo.com/")) {
    assert.equal(init.headers["api-key"], "xkeysib-test");
    const b = JSON.parse(init.body); // shaped back into the fields the tests read
    sent.push({ to: b.to.map((x) => x.email), subject: b.subject, text: b.textContent, html: b.htmlContent, headers: b.headers, from: b.sender, reply_to: b.replyTo });
    return Response.json({ messageId: "<m" + sent.length + ">" }, { status: 201 });
  }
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
// press the link in the newest "Confirm your email" message sent to this address
async function confirm(email) {
  const m = [...sent].reverse().find((x) => x.to[0] === email && /is your SAFE code/.test(x.subject));
  return call("POST", "/verify", { token: m.text.match(/#verify=(\S+)/)[1] });
}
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
  const prot = (await call("GET", "/available/ecobank-login")).d; // protected: can be claimed, admin approves
  assert.equal(prot.available, true); assert.equal(prot.protected, true);
  assert.equal((await call("GET", "/available/alice")).d.protected, false);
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

test("new accounts confirm their email before reserving", async () => {
  const me = await call("GET", "/me", undefined, alice);
  assert.equal(me.d.verified, false);
  const r = await call("POST", "/sites", { name: "early" }, alice);
  assert.equal(r.status, 403); assert.match(r.d.error, /Confirm your email/);
  assert.equal((await call("POST", "/verify", { token: "x".repeat(30) })).status, 400);
  assert.equal((await call("POST", "/resend-verify", {}, alice)).status, 200);
  const ok = await confirm("alice@example.com");
  assert.equal(ok.status, 200);
  assert.equal((await call("GET", "/me", undefined, alice)).d.verified, true);
  // the link works once
  const m = [...sent].reverse().find((x) => x.to[0] === "alice@example.com" && /is your SAFE code/.test(x.subject));
  assert.equal((await call("POST", "/verify", { token: m.text.match(/#verify=(\S+)/)[1] })).status, 400);
  assert.equal((await confirm("boss@safe.gm")).status, 200);
});

test("the 6-digit code in the email confirms too, with limited tries", async () => {
  const erin = (await call("POST", "/register", { email: "erin@x.com", key: KEY })).cookie;
  const m = [...sent].reverse().find((x) => x.to[0] === "erin@x.com");
  const code = m.subject.match(/^(\d{6}) is your/)[1];
  assert.match(m.text, new RegExp(code));
  const wrong = code === "000000" ? "111111" : "000000";
  assert.equal((await call("POST", "/verify-code", { code: "12" }, erin)).status, 400);
  const w = await call("POST", "/verify-code", { code: wrong }, erin);
  assert.equal(w.status, 400); assert.match(w.d.error, /4 tries left/);
  assert.equal((await call("POST", "/verify-code", { code: code.slice(0, 3) + " " + code.slice(3) }, erin)).status, 200);
  assert.equal((await call("GET", "/me", undefined, erin)).d.verified, true);
  // too many wrong tries locks the code
  const fay = (await call("POST", "/register", { email: "fay@x.com", key: KEY })).cookie;
  const fc = [...sent].reverse().find((x) => x.to[0] === "fay@x.com").subject.slice(0, 6);
  const bad = fc === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) await call("POST", "/verify-code", { code: bad }, fay);
  assert.match((await call("POST", "/verify-code", { code: fc }, fay)).d.error, /too many wrong tries/);
  await call("DELETE", "/me", { confirm: "erin@x.com" }, erin); await call("DELETE", "/me", { confirm: "fay@x.com" }, fay);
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
  const prot = await call("POST", "/sites", { name: "paypal-help" }, alice);
  assert.equal(prot.status, 200); assert.equal(prot.d.protected, true);
  const ov = await call("GET", "/admin/overview", undefined, boss);
  const ps = ov.d.sites.find((s) => s.name === "paypal-help");
  assert.equal(ps.protected, true); assert.equal(ps.expires_at, null); // not live until the admin approves
  assert.equal((await call("DELETE", "/sites/paypal-help", undefined, alice)).status, 200);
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

test("no limit on how many names a customer holds", async () => {
  const names = ["a1x", "a2x", "a3x", "a4x", "a5x", "a6x", "a7x"];
  for (const x of names) assert.equal((await call("POST", "/sites", { name: x }, alice)).status, 200);
  assert.equal((await call("GET", "/sites", undefined, alice)).d.length, 8);
  for (const x of names) assert.equal((await call("DELETE", "/sites/" + x, undefined, alice)).status, 200);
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

test("NS, SRV and CAA records: checked and shaped for Cloudflare", async () => {
  const add = (type, host, value) => call("POST", "/sites/alice/records", { type, host, value }, alice);
  const list = async () => (await call("GET", "/sites/alice/records", undefined, alice)).d;
  const del = (id) => call("DELETE", "/sites/alice/records/" + id, undefined, alice);
  const cf = (t) => [...cfRecords.values()].filter((r) => r.type === t);
  const before = cfRecords.size;

  // SRV
  assert.equal((await add("SRV", "www", "10 5 5060 sip.example.com")).status, 400);
  assert.equal((await add("SRV", "_sip._tcp", "10 5 sip.example.com")).status, 400);
  assert.equal((await add("SRV", "_sip._tcp", "10 5 99999 sip.example.com")).status, 400);
  assert.equal((await add("SRV", "_sip._tcp", "10 5 5060 sip.example.com")).status, 200);
  assert.equal(cf("SRV")[0].name, "_sip._tcp.alice.safe.gm");
  assert.deepEqual(cf("SRV")[0].data, { priority: 10, weight: 5, port: 5060, target: "sip.example.com" });

  // CAA (stored without quotes, sent to Cloudflare as flags / tag / value)
  assert.equal((await add("CAA", "@", '0 nonsense "x.com"')).status, 400);
  assert.equal((await add("CAA", "@", "0 iodef not-a-url")).status, 400);
  assert.equal((await add("CAA", "@", '0 issue "letsencrypt.org"')).status, 200);
  assert.deepEqual(cf("CAA")[0].data, { flags: 0, tag: "issue", value: "letsencrypt.org" });
  assert.equal((await list()).find((r) => r.type === "CAA").value, "0 issue letsencrypt.org");

  // NS on a sub-name: checked, and that name stays NS-only
  assert.equal((await add("NS", "shop", "203.0.113.5")).status, 400);
  assert.equal((await add("NS", "shop", "ns1.bob.safe.gm")).status, 400);
  assert.equal((await add("NS", "shop", "ns1.example.net")).status, 200);
  assert.equal((await add("NS", "shop", "ns2.example.net")).status, 200);
  assert.equal((await add("TXT", "shop", "x")).status, 400);
  assert.deepEqual(cf("NS").map((r) => r.name), ["shop.alice.safe.gm", "shop.alice.safe.gm"]);

  // NS on @ is for the Nameservers section, not Advanced DNS
  assert.match((await add("NS", "@", "ns1.example.net")).d.error, /Nameservers section/);

  for (const r of (await list()).filter((r) => ["NS", "SRV", "CAA"].includes(r.type))) assert.equal((await del(r.id)).status, 200);
  assert.equal(cfRecords.size, before);
});

test("name servers: switching keeps host records saved, switching back turns them on again", async () => {
  const ns = (servers) => call("POST", "/sites/alice/nameservers", { servers }, alice);
  const list = async () => (await call("GET", "/sites/alice/records", undefined, alice)).d;
  const cf = (t) => [...cfRecords.values()].filter((r) => r.type === t);
  const placeholders = () => [...cfRecords.values()].filter((r) => r.comment === "safe.gm placeholder").length;
  const before = (await list()).map((r) => `${r.type} ${r.host} ${r.value}`); // MX @ and CNAME blog
  assert.equal(before.length, 2); assert.equal(cfRecords.size, 3);

  assert.equal((await ns([])).status, 400);
  assert.equal((await ns(["ns1.example.net"])).status, 400);                     // at least 2
  assert.equal((await call("POST", "/sites/bob-none/nameservers", { servers: ["ns1.example.net"] }, alice)).status, 404);
  assert.equal((await ns(["ns1.example.net", "ns1.example.net"])).status, 400);   // same one twice
  assert.equal((await ns(["203.0.113.5", "ns2.example.net"])).status, 400);      // an IP is not a name server
  assert.equal((await ns(["ns1.bob.safe.gm", "ns2.example.net"])).status, 400);  // not inside safe.gm

  // custom DNS on, with host records still there: they stay saved but leave Cloudflare
  assert.equal((await ns(["NS1.Example.net.", "ns2.example.net", "ns3.example.org", "ns4.example.org"])).status, 200);
  assert.deepEqual(cf("NS").map((r) => r.name), Array(4).fill("alice.safe.gm"));
  assert.equal(cf("MX").length, 0); assert.equal(cf("CNAME").length, 0); assert.equal(placeholders(), 0);
  assert.equal(cfRecords.size, 4);
  let recs = await list();
  assert.equal(recs.length, 6);
  assert.deepEqual(recs.filter((r) => r.paused).map((r) => r.type).sort(), ["CNAME", "MX"]);
  const site = (await call("GET", "/sites/alice", undefined, alice)).d;
  assert.deepEqual(site.nameservers, ["ns1.example.net", "ns2.example.net", "ns3.example.org", "ns4.example.org"]);
  assert.equal(site.hostRecords, 2);
  assert.equal((await call("GET", "/sites", undefined, alice)).d.find((x) => x.name === "alice").custom, true);

  // host records can still be added and edited while custom DNS is on; they wait, switched off
  const add = await call("POST", "/sites/alice/records", { type: "TXT", host: "@", value: "saved-for-later" }, alice);
  assert.equal(add.status, 200); assert.equal(add.d.paused, true);
  assert.equal(cf("TXT").length, 0);

  // changing them replaces the old set
  assert.equal((await ns(["ns1.other.net", "ns2.other.net"])).status, 200);
  assert.deepEqual(cf("NS").map((r) => r.content), ["ns1.other.net", "ns2.other.net"]);

  // Cloudflare refusing leaves the old set in place
  cfFailNext = true;
  assert.equal((await ns(["ns9.example.net", "ns8.example.net"])).status, 400);
  assert.deepEqual((await list()).filter((r) => r.type === "NS").map((r) => r.value), ["ns1.other.net", "ns2.other.net"]);
  assert.equal(cf("NS").length, 2); assert.equal(cf("MX").length, 0);

  // back to safe.gm DNS: NS goes, every saved record goes live again, placeholder comes back
  assert.equal((await call("DELETE", "/sites/alice/nameservers", undefined, alice)).status, 200);
  assert.equal(cf("NS").length, 0);
  recs = await list();
  assert.equal(recs.some((r) => r.paused), false);
  assert.equal((await call("GET", "/sites", undefined, alice)).d.find((x) => x.name === "alice").custom, false);
  assert.equal(cf("MX").length, 1); assert.equal(cf("CNAME").length, 1); assert.equal(cf("TXT").length, 1); assert.equal(placeholders(), 1);
  await call("DELETE", "/sites/alice/records/" + recs.find((r) => r.type === "TXT").id, undefined, alice);
  assert.deepEqual((await list()).map((r) => `${r.type} ${r.host} ${r.value}`), before);
  assert.equal(cfRecords.size, 3);
});

test("editing a record updates Cloudflare, and rolls back if Cloudflare refuses", async () => {
  const list = async () => (await call("GET", "/sites/alice/records", undefined, alice)).d;
  const edit = (id, b) => call("PUT", "/sites/alice/records/" + id, b, alice);
  const cname = (await list()).find((r) => r.type === "CNAME");
  assert.equal(cname.ttl, 1); // Automatic

  assert.equal((await edit(cname.id, { type: "CNAME", host: "blog", value: "new-blog.netlify.app", ttl: 3600 })).status, 200);
  let cf = [...cfRecords.values()].filter((r) => r.type === "CNAME");
  assert.equal(cf.length, 1); assert.equal(cf[0].content, "new-blog.netlify.app"); assert.equal(cf[0].ttl, 3600);
  assert.equal((await list()).find((r) => r.id === cname.id).ttl, 3600);

  assert.equal((await edit(cname.id, { type: "CNAME", host: "blog", value: "x.netlify.app", ttl: 7 })).status, 400); // TTL not in the list
  assert.equal((await edit(cname.id, { type: "NS", host: "@", value: "ns1.example.net" })).status, 400);
  assert.equal((await edit(999999, { type: "TXT", host: "@", value: "x" })).status, 404);
  assert.equal((await call("PUT", "/sites/alice/records/" + cname.id, { type: "TXT", host: "@", value: "x" }, boss)).status, 404);

  cfFailNext = true;
  assert.equal((await edit(cname.id, { type: "CNAME", host: "blog", value: "refused.netlify.app" })).status, 400);
  cf = [...cfRecords.values()].filter((r) => r.type === "CNAME");
  assert.equal(cf.length, 1); assert.equal(cf[0].content, "new-blog.netlify.app");
  assert.equal((await list()).find((r) => r.id === cname.id).value, "new-blog.netlify.app");

  assert.equal((await edit(cname.id, { type: "CNAME", host: "blog", value: "my-blog.netlify.app", ttl: 1 })).status, 200);
  assert.equal(cfRecords.size, 3);
});

test("typing just a Netlify project name points the name at it", async () => {
  assert.equal(core.expandTarget("my-shop"), "https://my-shop.netlify.app");
  assert.equal(core.expandTarget("shop.example.com/x"), "https://shop.example.com/x");
  assert.equal((await call("PUT", "/sites/alice", { mode: "proxy", target: "Alice-Shop" }, alice)).status, 200);
  assert.equal((await call("GET", "/sites/alice", undefined, alice)).d.target, "https://alice-shop.netlify.app/");
  assert.equal((await call("PUT", "/sites/alice", { mode: "redirect", target: "http://x.com" }, alice)).status, 400);
  assert.equal((await call("PUT", "/sites/alice", { mode: "redirect", target: "alice-shop.netlify.app" }, alice)).status, 200);
});

test("moving a name to another account keeps it live and its DNS untouched", async () => {
  const dave = (await call("POST", "/register", { email: "dave@x.com", key: KEY })).cookie;
  const cfBefore = JSON.stringify([...cfRecords.values()]);
  assert.equal((await call("POST", "/sites/alice/transfer", { email: "alice@example.com" }, alice)).status, 400); // own email
  assert.equal((await call("POST", "/sites/alice/transfer", { email: "dave@x.com" }, boss)).status, 404);       // not boss's name
  assert.equal((await call("POST", "/sites/alice/transfer", { email: "Dave@x.com" }, alice)).status, 200);
  assert.equal(sent.find((m) => m.to[0] === "dave@x.com" && /being moved/.test(m.subject)) !== undefined, true);
  assert.equal((await call("GET", "/sites/alice", undefined, alice)).d.transfer, "dave@x.com");

  // dave must confirm his email before he can see or accept it
  assert.deepEqual((await call("GET", "/transfers", undefined, dave)).d, []);
  assert.equal((await call("POST", "/transfers/alice/accept", {}, dave)).status, 403);
  await confirm("dave@x.com");
  const offers = (await call("GET", "/transfers", undefined, dave)).d;
  assert.equal(offers.length, 1); assert.equal(offers[0].site, "alice"); assert.equal(offers[0].from_email, "alice@example.com");
  assert.equal((await call("POST", "/transfers/alice/accept", {}, boss)).status, 404); // not offered to boss

  assert.equal((await call("POST", "/transfers/alice/accept", {}, dave)).status, 200);
  assert.equal((await call("GET", "/sites", undefined, dave)).d[0].name, "alice");
  assert.equal((await call("GET", "/sites/alice", undefined, alice)).status, 404);
  assert.equal(JSON.stringify([...cfRecords.values()]), cfBefore); // nothing in Cloudflare changed
  assert.ok(sent.find((m) => m.to[0] === "alice@example.com" && /accepted/.test(m.subject)));

  // and back again, this time declined first, then the admin moves it directly
  assert.equal((await call("POST", "/sites/alice/transfer", { email: "alice@example.com" }, dave)).status, 200);
  assert.equal((await call("POST", "/transfers/alice/decline", {}, alice)).status, 200);
  assert.equal((await call("GET", "/sites/alice", undefined, dave)).d.transfer, null);
  assert.equal((await call("POST", "/admin/sites/alice/owner", { email: "nobody@x.com" }, boss)).status, 404);
  assert.equal((await call("POST", "/admin/sites/alice/owner", { email: "alice@example.com" }, dave)).status, 403);
  assert.equal((await call("POST", "/admin/sites/alice/owner", { email: "alice@example.com" }, boss)).status, 200);
  assert.equal((await call("GET", "/sites/alice", undefined, alice)).status, 200);
  assert.equal(JSON.stringify([...cfRecords.values()]), cfBefore);
  await call("DELETE", "/me", { confirm: "dave@x.com" }, dave);
});

test("away for 3 days: login asks for an email code; idle sessions log out", async () => {
  const gus = (await call("POST", "/register", { email: "gus@x.com", key: KEY, news: true })).cookie;
  await confirm("gus@x.com");
  assert.equal((await call("GET", "/me", undefined, gus)).d.news, true);
  // used recently: plain login
  assert.equal((await call("POST", "/login", { email: "gus@x.com", key: KEY })).d.ok, true);
  // 4 days later the old session no longer works
  await db.query("update users set last_seen_at = now() - interval '4 days' where email='gus@x.com'");
  assert.equal((await call("GET", "/me", undefined, gus)).status, 401);
  // and login wants a code
  const l = await call("POST", "/login", { email: "gus@x.com", key: KEY });
  assert.equal(l.d.needCode, true); assert.equal(l.cookie, "");
  const code = () => [...sent].reverse().find((m) => m.to[0] === "gus@x.com" && /login code/.test(m.subject)).subject.slice(0, 6);
  const first = code();
  assert.equal((await call("POST", "/login", { email: "gus@x.com", key: KEY2 })).status, 401); // wrong password never gets a code
  assert.equal((await call("POST", "/login-code", { ticket: l.d.ticket, code: first === "000000" ? "111111" : "000000" })).status, 400);
  assert.equal((await call("POST", "/login-code/resend", { ticket: l.d.ticket })).status, 200);
  const second = code();
  const ok = await call("POST", "/login-code", { ticket: l.d.ticket, code: second });
  assert.equal(ok.status, 200); assert.match(ok.cookie, /^__Host-sid=/);
  assert.equal((await call("GET", "/me", undefined, ok.cookie)).status, 200);
  assert.equal((await call("POST", "/login-code", { ticket: l.d.ticket, code: second })).status, 400); // used up
  await call("DELETE", "/me", { confirm: "gus@x.com" }, ok.cookie);
});

test("email updates: subscribe, admin sends, one-click unsubscribe", async () => {
  const hal = (await call("POST", "/register", { email: "hal@x.com", key: KEY })).cookie;
  await confirm("hal@x.com");
  assert.equal((await call("GET", "/me", undefined, hal)).d.news, false); // off unless they tick it
  assert.equal((await call("PUT", "/me/news", { on: true }, hal)).d.news, true);
  assert.equal((await call("GET", "/admin/news", undefined, hal)).status, 403);
  const before = (await call("GET", "/admin/news", undefined, boss)).d.subscribers;
  assert.ok(before >= 1);
  assert.equal((await call("POST", "/admin/news", { subject: "Hi", body: "short" }, boss)).status, 400);
  let mark = sent.length;
  const t = await call("POST", "/admin/news", { subject: "New: name servers", body: "You can now use custom DNS.\n\nOpen Manage to try it.", test: true }, boss);
  assert.equal(t.d.sent, 1); assert.equal(sent[mark].to[0], "boss@safe.gm"); assert.match(sent[mark].subject, /^\[Test\]/);
  mark = sent.length;
  const r = await call("POST", "/admin/news", { subject: "New: name servers", body: "You can now use custom DNS.\n\nOpen Manage to try it." }, boss);
  assert.equal(r.d.sent, before);
  const mine = sent.slice(mark).find((m) => m.to[0] === "hal@x.com");
  assert.match(mine.html, /Unsubscribe/); assert.ok(mine.headers["List-Unsubscribe"]);
  const link = mine.text.match(/Unsubscribe: (\S+)/)[1];
  assert.equal((await call("GET", "/admin/news", undefined, boss)).d.past[0].subject, "New: name servers");
  // one-click unsubscribe from the mail app (form POST, not JSON)
  const u = new URL(link);
  const res = await api(new Request("https://safe.gm" + u.pathname + u.search, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }), {});
  assert.equal(res.status, 200);
  assert.equal((await call("GET", "/me", undefined, hal)).d.news, false);
  const page = await api(new Request("https://safe.gm/api/unsubscribe?t=" + "x".repeat(30)), {});
  assert.equal(page.status, 400); assert.match(await page.text(), /doesn't work/);
  await call("DELETE", "/me", { confirm: "hal@x.com" }, hal);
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
  await confirm("carol@x.com");
  sent.length = 0;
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

test("harmful links never switch a name off: the admins get a warning instead", async () => {
  await call("POST", "/sites", { name: "dave-shop" }, carol);
  await call("POST", "/admin/sites/dave-shop/paid", { years: 1 }, boss);
  sent.length = 0;
  // saving a flagged target goes through, and only the admins are warned
  const bad = await call("PUT", "/sites/dave-shop", { mode: "redirect", target: "https://evil-phish.example/login" }, carol);
  assert.equal(bad.status, 200);
  assert.equal((await db.query("select status from sites where name='dave-shop'")).rows[0].status, "active");
  assert.ok(sent.some((m) => m.to.includes("boss@safe.gm") && /Warning: dave-shop/.test(m.subject)));
  assert.ok(!sent.some((m) => m.to.includes("carol@x.com"))); // the owner isn't told
  let ov = await call("GET", "/admin/overview", undefined, boss);
  const rep = ov.d.reports.find((r) => r.site === "dave-shop");
  assert.ok(rep.auto); assert.equal(rep.status, "active"); assert.match(rep.reason, /^WARNING: .*flagged.*Still live/);
  // the hourly scan doesn't suspend either, and doesn't repeat the same warning within a week
  sent.length = 0;
  assert.equal((await core.cleanup()).warned, 0);
  assert.equal(sent.filter((m) => /Warning:/.test(m.subject)).length, 0);
  await db.query("delete from reports where site='dave-shop'");
  await db.query("update sites set target='https://evil-later.example' where name='dave-shop'");
  assert.equal((await core.cleanup()).warned, 1);
  assert.equal((await db.query("select status from sites where name='dave-shop'")).rows[0].status, "active");
  assert.ok(sent.some((m) => m.to.includes("boss@safe.gm") && /Warning: dave-shop/.test(m.subject)));
  // only the admin takes it down
  assert.equal((await call("POST", "/admin/sites/dave-shop/status", { status: "suspended" }, boss)).status, 200);
  assert.equal((await db.query("select status from sites where name='dave-shop'")).rows[0].status, "suspended");
  ov = await call("GET", "/admin/overview", undefined, boss);
  assert.equal(ov.d.reports.find((r) => r.site === "dave-shop").status, "suspended");
});

test("page check: knows what a site is about, blocks brand phishing, flags card forms", async () => {
  await call("POST", "/sites", { name: "erin-site" }, carol);
  await call("POST", "/admin/sites/erin-site/paid", { years: 1 }, boss);
  const phish = await call("PUT", "/sites/erin-site", { mode: "proxy", target: "https://fake-bank-login.example" }, carol);
  assert.equal(phish.status, 200); // saved, but reported
  let ov0 = await call("GET", "/admin/overview", undefined, boss);
  assert.ok(ov0.d.reports.some((r) => r.site === "erin-site" && /looks like ecobank/.test(r.reason)));
  await db.query("delete from reports where site='erin-site'");
  assert.equal((await call("PUT", "/sites/erin-site", { mode: "proxy", target: "https://card-shop.example" }, carol)).status, 200);
  const ov = await call("GET", "/admin/overview", undefined, boss);
  assert.ok(ov.d.reports.some((r) => r.site === "erin-site" && /card numbers/.test(r.reason)));
  const ins = await call("GET", "/admin/sites/erin-site/inspect", undefined, boss);
  assert.equal(ins.d.verdict, "review"); assert.match(ins.d.about, /Kora Shop.*shop/);
  assert.equal((await call("PUT", "/sites/erin-site", { mode: "proxy", target: "https://good.example" }, carol)).status, 200);
  const ok = await call("GET", "/admin/sites/erin-site/inspect", undefined, boss);
  assert.equal(ok.d.verdict, "safe"); assert.match(ok.d.about, /Awa Portfolio.*portfolio/);
  assert.equal((await call("GET", "/admin/sites/erin-site/inspect", undefined, carol)).status, 403);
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
  for (const n of ["send", "resend", "bounce", "terms", "em", "brevo"]) assert.equal((await call("GET", "/available/" + n)).d.available, false);
});
