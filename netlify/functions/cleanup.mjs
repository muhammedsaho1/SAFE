// Runs every hour on Netlify: releases unpaid reservations after 72 hours,
// takes expired or suspended names offline, and frees names 30 days after expiry.
import { cleanup } from "../lib/core.mjs";

export const config = { schedule: "@hourly" };

export default async function () {
  const log = await cleanup();
  console.log("cleanup", JSON.stringify(log));
  return new Response(JSON.stringify(log), { headers: { "Content-Type": "application/json" } });
}
