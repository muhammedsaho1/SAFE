// Cloudflare Pages entry for /api/* : same code as netlify/functions/api.mjs
import { bridge, ipOf, runCron } from "../../cloudflare/adapter.js";

export async function onRequest({ request, env, waitUntil }) {
  bridge(env);
  const path = new URL(request.url).pathname;
  if (path === "/api/cron")
    return runCron(request, env, async () => {
      const out = await (await import("../../netlify/lib/core.mjs")).cleanup(); // hourly cleanup
      // www records run as their own request, so they get their own Cloudflare request budget
      const u = new URL("/api/cron-www", request.url); u.searchParams.set("key", env.CRON_SECRET || "");
      waitUntil?.(fetch(u).catch(() => {}));
      return out;
    });
  if (path === "/api/cron-www")
    return runCron(request, env, async () => (await import("../../netlify/lib/core.mjs")).syncAllWww());
  if (path === "/api/control/ask" || path === "/api/control/redeem" || path === "/api/control/login-ask")
    return (await import("../../netlify/lib/control-otp.mjs")).controlRoute(request, path);
  const { default: handler } = await import("../../netlify/functions/api.mjs");
  return handler(request, { ip: ipOf(request) });
}
