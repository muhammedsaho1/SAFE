// Cloudflare Pages entry for /api/* : same code as netlify/functions/api.mjs
import { bridge, ipOf, runCron } from "../../cloudflare/adapter.js";

export async function onRequest({ request, env }) {
  bridge(env);
  if (new URL(request.url).pathname === "/api/cron")
    return runCron(request, env, async () => (await import("../../netlify/lib/core.mjs")).cleanup()); // hourly cleanup
  const { default: handler } = await import("../../netlify/functions/api.mjs");
  return handler(request, { ip: ipOf(request) });
}
