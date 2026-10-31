// Runs the Cloudflare Worker logic with a fake database and fake upstream sites.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handle } from "../edge/src/index.js";

const DAY = 864e5;
const SITES = {
  page: { mode: "page", title: "Fatou <Cakes>", content: "Order here https://wa.me/2200000\n\nOpen daily", status: "active", expires_at: Date.now() + DAY },
  go: { mode: "redirect", target: "https://go-shop.netlify.app/", status: "active", expires_at: Date.now() + DAY },
  sub: { mode: "redirect", target: "https://x.netlify.app/shop", status: "active", expires_at: Date.now() + DAY },
  prox: { mode: "proxy", target: "https://prox.netlify.app/", status: "active", expires_at: Date.now() + DAY },
  wait: { mode: "page", status: "active", expires_at: null },
  old: { mode: "page", status: "active", expires_at: Date.now() - DAY },
  bad: { mode: "page", status: "suspended", expires_at: Date.now() + DAY },
  evil: { mode: "proxy", target: "https://alice.safe.gm/", status: "active", expires_at: Date.now() + DAY },
};
const env = { BASE_DOMAIN: "safe.gm" };
let lastUpstream;
const deps = {
  lookup: async (n) => { if (n === "boom") throw new Error("db down"); return SITES[n] || null; },
  fetch: async (url, init) => {
    lastUpstream = { url, init };
    return new Response("<h1>upstream</h1>", { status: 200, headers: { "content-type": "text/html", location: "https://prox.netlify.app/login" } });
  },
};
const go = (u, init) => handle(new Request(u, init), env, { waitUntil() {} }, deps);

test("www redirects to the main site", async () => {
  const r = await go("https://www.safe.gm/pricing?x=1");
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "https://safe.gm/pricing?x=1");
});

test("www.<name> goes to <name>, anything deeper is still not found", async () => {
  const r = await go("https://www.page.safe.gm/menu?x=1");
  assert.equal(r.status, 302); assert.equal(r.headers.get("location"), "https://page.safe.gm/menu?x=1");
  assert.equal((await go("https://www.a.b.safe.gm/")).status, 404);
});

test("simple page is escaped and links work", async () => {
  const r = await go("https://page.safe.gm/");
  const h = await r.text();
  assert.equal(r.status, 200);
  assert.ok(h.includes("Fatou &lt;Cakes&gt;")); assert.ok(!h.includes("<Cakes>"));
  assert.ok(h.includes('<a href="https://wa.me/2200000"'));
  assert.ok(h.includes("app#report=page"));
  assert.match(r.headers.get("content-security-policy"), /default-src 'none'/);
});

test("redirect keeps the path", async () => {
  let r = await go("https://go.safe.gm/");
  assert.equal(r.status, 302); assert.equal(r.headers.get("location"), "https://go-shop.netlify.app/");
  r = await go("https://go.safe.gm/products/1?c=red");
  assert.equal(r.headers.get("location"), "https://go-shop.netlify.app/products/1?c=red");
  r = await go("https://sub.safe.gm/");
  assert.equal(r.headers.get("location"), "https://x.netlify.app/shop");
  r = await go("https://sub.safe.gm/a");
  assert.equal(r.headers.get("location"), "https://x.netlify.app/shop/a");
});

test("proxy shows the project, strips cookies, rewrites its redirects", async () => {
  const r = await go("https://prox.safe.gm/about", { headers: { cookie: "sid=secret" } });
  assert.equal(r.status, 200); assert.equal(await r.text(), "<h1>upstream</h1>");
  assert.equal(lastUpstream.url, "https://prox.netlify.app/about");
  assert.equal(lastUpstream.init.headers.get("cookie"), null);
  assert.equal(lastUpstream.init.headers.get("x-forwarded-host"), "prox.safe.gm");
  assert.equal(r.headers.get("location"), "https://prox.safe.gm/login");
});

test("refuses to proxy back into safe.gm", async () => {
  const r = await go("https://evil.safe.gm/");
  assert.equal(r.status, 502);
});

test("every other state gets its own page", async () => {
  const free = await go("https://nobody.safe.gm/");
  assert.equal(free.status, 404); assert.ok((await free.text()).includes("app#claim=nobody"));
  assert.ok((await (await go("https://wait.safe.gm/")).text()).includes("Coming soon"));
  assert.equal((await go("https://old.safe.gm/")).status, 410);
  assert.equal((await go("https://bad.safe.gm/")).status, 451);
  assert.equal((await go("https://a.b.safe.gm/")).status, 404);
  const down = await go("https://boom.safe.gm/");
  assert.equal(down.status, 503); assert.equal(down.headers.get("cache-control"), "no-store");
});

test("shield blocks attack tools, secret files and injection attempts before the customer's site", async () => {
  lastUpstream = null;
  assert.equal((await go("https://prox.safe.gm/.env")).status, 404);
  assert.equal((await go("https://prox.safe.gm/.git/config")).status, 404);
  assert.equal((await go("https://prox.safe.gm/%2e%65nv")).status, 404);
  assert.equal((await go("https://prox.safe.gm/backup.sql.gz")).status, 404);
  assert.equal((await go("https://prox.safe.gm/", { headers: { "user-agent": "sqlmap/1.7" } })).status, 403);
  assert.equal((await go("https://prox.safe.gm/item?id=1%20UNION%20SELECT%20password")).status, 403);
  assert.equal((await go("https://prox.safe.gm/?x=${jndi:ldap://evil}")).status, 403);
  assert.equal((await go("https://prox.safe.gm/", { method: "PROPFIND" })).status, 405);
  assert.equal(lastUpstream, null); // none of it reached the customer's site
  // normal visitors still get through, with their real IP passed on
  const ok = await go("https://prox.safe.gm/shop?q=bags", { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "41.223.1.2" } });
  assert.equal(ok.status, 200);
  assert.equal(lastUpstream.init.headers.get("x-forwarded-for"), "41.223.1.2");
  assert.equal(ok.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(ok.headers.get("server"), null);
  assert.equal((await go("https://page.safe.gm/wp-content/uploads/cake.jpg")).status, 200); // WordPress paths are fine
});

test("optional speed limit returns 429 when the binding says so", async () => {
  const limited = { ...env, RATE_LIMITER: { limit: async () => ({ success: false }) } };
  const r = await handle(new Request("https://prox.safe.gm/"), limited, { waitUntil() {} }, deps);
  assert.equal(r.status, 429); assert.equal(r.headers.get("retry-after"), "60");
});
