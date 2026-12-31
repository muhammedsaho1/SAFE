// safe.gm approval codes for the World School control center (worldschoolwebsite.com/control).
// 1. The control center (signed with the owner's computer key) asks for a code: "ask".
//    safe.gm emails a 6-digit code to the admins (ADMIN_EMAILS), saying exactly what it approves.
// 2. The owner types the code in the control center, which sends it with its request to the school.
// 3. The school checks the code here ("redeem") before it does anything. One code = one action
//    (or one 30-minute viewing session). 5 wrong tries and the code is dead. Codes last 10 minutes.
import { q, cfg, sendEmail, newCode } from "./core.mjs";
import { controlCors, controlHandleRaw } from "./control-core.mjs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Computers allowed to ask for codes: public keys only (safe to publish). The private keys never
// leave the owner's computers, which also need the owner's passphrase.
const TRUSTED = {
  "a0d35d09c5d70730": { kty: "EC", crv: "P-256", x: "wBoGyR8CWFmy0g7SnNxITxbvzb_2-S-QIgU8V1bQyyc", y: "jRw3HEivHVrI55Me8VT8GOgVJpXHt5zDU9EEosTVGO8" }
};
// the signature check reads keys through this: the list above, plus safe.gm's own tables for the rest
const kdb = { q: (t, p) => (/^SELECT jwk FROM control_keys/.test(t) ? Promise.resolve(TRUSTED[p[0]] ? [{ jwk: TRUSTED[p[0]] }] : []) : q(t, p)) };
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const SCHOOLS = { nurr: "Nurr Islamic Institute", imam: "Imam Malick", tallinding: "Tallinding Islamic Institute", amana: "Amaanah University", all: "all schools" };
const ACTS = new Set(["session", "remove", "remove-person", "remove-all", "add-key", "revoke-key"]);
let ready = false;
async function setup() {
  if (ready) return;
  await q(`CREATE TABLE IF NOT EXISTS control_approvals (ticket text PRIMARY KEY, code_hash text NOT NULL, kid text NOT NULL, act text NOT NULL,
    schools text[] NOT NULL, args_hash text, label text, attempts int NOT NULL DEFAULT 0, used_by text[] NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL)`);
  ready = true;
}
const json = (h, status, body) => new Response(JSON.stringify(body), { status, headers: h });
const mask = (e) => String(e).replace(/^(.)(.*)(.@.*)$/, (m, a, b, c) => a + "*".repeat(Math.min(6, b.length)) + c);

export async function controlRoute(req, path) {
  const h = controlCors(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "POST") return json(h, 405, { success: false });
  await setup();
  const text = await req.text();

  // the control center asks for a code (signed request)
  if (path === "/api/control/ask") {
    const r = await controlHandleRaw(kdb, "safe", text, req.headers.get("X-Control-Kid"), req.headers.get("X-Control-Sig"));
    if (r.error) return json(h, r.status, { success: false, error: r.error });
    const a = r.body.args || {}, act = String(a.act || "");
    if (r.body.action !== "ask" || !ACTS.has(act)) return json(h, 400, { success: false, error: "Bad request" });
    const schools = (Array.isArray(a.schools) ? a.schools : []).map(String).filter((s) => SCHOOLS[s] && s !== "all");
    if (!schools.length) return json(h, 400, { success: false, error: "Bad request" });
    const admins = cfg().admins;
    if (!admins.length) return json(h, 503, { success: false, error: "No admin email is set on safe.gm" });
    // at most 10 codes in 10 minutes for one computer
    const recent = await q(`SELECT count(*)::int AS n FROM control_approvals WHERE kid = $1 AND created_at > now() - interval '10 minutes'`, [r.kid]);
    if (recent[0].n >= 10) return json(h, 429, { success: false, error: "Too many codes. Wait 10 minutes." });
    const ticket = randomBytes(24).toString("hex"), code = newCode();
    const label = String(a.label || "").slice(0, 200);
    await q(`INSERT INTO control_approvals (ticket, code_hash, kid, act, schools, args_hash, label, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '10 minutes')`,
      [ticket, sha(ticket + ":" + code), r.kid, act, schools, act === "session" ? null : String(a.args_hash || ""), label]);
    try { await q(`DELETE FROM control_approvals WHERE expires_at < now() - interval '1 day'`); } catch (e) { }
    const what = act === "session" ? "Open the control center (12 hours on this computer)" : label || act;
    const where = schools.length > 1 ? "Schools: " + schools.map((s) => SCHOOLS[s]).join(", ") : "School: " + SCHOOLS[schools[0]];
    const ok = await sendEmail(admins[0], act === "session" ? "Control center sign-in code" : "Approve: " + what.slice(0, 80),
      act === "session" ? "Sign-in code" : "Approve this action", [
        "Action: " + what, where, "Computer: " + r.kid,
        "The code works once and only for this. It expires in 10 minutes.",
        "If this was not you, do not use the code: someone has your computer and passphrase. Remove that computer under Trusted computers."
      ], null, { code });
    if (!ok) return json(h, 502, { success: false, error: "The email could not be sent. Try again." });
    return json(h, 200, { success: true, ticket, to: mask(admins[0]) });
  }

  // a school's server asks for an owner sign-in code (after the owner's password was right).
  // The code always goes to the owner's own email, never to whoever asked, so a stranger gains nothing.
  if (path === "/api/control/login-ask") {
    let b = {}; try { b = JSON.parse(text); } catch (e) { return json(h, 400, { success: false }); }
    const school = String(b.school || "");
    if (!SCHOOLS[school] || school === "all") return json(h, 400, { success: false, error: "Bad request" });
    const user = String(b.user || "").slice(0, 60), dev = String(b.device || "").slice(0, 80), place = String(b.place || "").slice(0, 80), ip = String(b.ip || "").slice(0, 64);
    const kid = "login:" + school;
    const recent = await q(`SELECT count(*) FILTER (WHERE created_at > now() - interval '10 minutes')::int AS m, count(*)::int AS d FROM control_approvals WHERE kid = $1 AND created_at > now() - interval '1 day'`, [kid]);
    if (recent[0].m >= 6 || recent[0].d >= 40) return json(h, 429, { success: false, error: "Too many codes. Wait 10 minutes." });
    const admins = cfg().admins;
    if (!admins.length) return json(h, 503, { success: false, error: "No admin email is set on safe.gm" });
    const ticket = randomBytes(24).toString("hex"), code = newCode();
    await q(`INSERT INTO control_approvals (ticket, code_hash, kid, act, schools, args_hash, label, expires_at) VALUES ($1,$2,$3,'owner-login',$4,$5,$6, now() + interval '10 minutes')`,
      [ticket, sha(ticket + ":" + code), kid, [school], sha("owner-login|" + user), "Security sign-in at " + SCHOOLS[school]]);
    const ok = await sendEmail(admins[0], "Security sign-in code: " + SCHOOLS[school], "Security sign-in", [
      "School: " + SCHOOLS[school], "Account: " + user, "Device: " + (dev || "unknown"), "Place: " + (place || "unknown") + (ip ? " (" + ip + ")" : ""),
      "The code works once and expires in 10 minutes.",
      "If this was not you, do not use the code: someone knows your security password. Change it."
    ], null, { code });
    if (!ok) return json(h, 502, { success: false, error: "The email could not be sent. Try again." });
    return json(h, 200, { success: true, ticket, to: mask(admins[0]) });
  }

  // a school checks a code before it acts (server to server)
  if (path === "/api/control/redeem") {
    let b = {}; try { b = JSON.parse(text); } catch (e) { return json(h, 400, { ok: false }); }
    const ticket = String(b.ticket || "").slice(0, 64), code = String(b.code || "").replace(/\D/g, "").slice(0, 6);
    const school = String(b.school || ""), act = String(b.act || ""), kid = String(b.kid || ""), argsHash = String(b.args_hash || "");
    if (!/^[0-9a-f]{48}$/.test(ticket) || code.length !== 6) return json(h, 400, { ok: false, error: "Code needed" });
    const rows = await q(`SELECT * FROM control_approvals WHERE ticket = $1`, [ticket]);
    const t = rows[0];
    if (!t || new Date(t.expires_at) < new Date() || t.attempts >= 5) return json(h, 403, { ok: false, error: "The code has expired. Ask for a new one." });
    const good = (() => { const x = Buffer.from(sha(ticket + ":" + code)), y = Buffer.from(t.code_hash); return x.length === y.length && timingSafeEqual(x, y); })();
    if (!good) { await q(`UPDATE control_approvals SET attempts = attempts + 1 WHERE ticket = $1`, [ticket]); return json(h, 403, { ok: false, error: "Wrong code" }); }
    const readOnly = act === "list" || act === "keys";
    if (t.kid !== kid || !t.schools.includes(school)) return json(h, 403, { ok: false, error: "This code is not for this" });
    if (t.act === "session") {
      if (!readOnly) return json(h, 403, { ok: false, error: "This action needs its own code" });
      // a sign-in code must be typed within 10 minutes; once it works, viewing stays open 12 hours on that computer
      try { await q(`UPDATE control_approvals SET expires_at = greatest(expires_at, created_at + interval '12 hours') WHERE ticket = $1`, [ticket]); } catch (e) { }
      return json(h, 200, { ok: true });
    }
    if (t.act !== act || t.args_hash !== argsHash) return json(h, 403, { ok: false, error: "This code is not for this action" });
    const u = await q(`UPDATE control_approvals SET used_by = array_append(used_by, $2) WHERE ticket = $1 AND NOT ($2 = ANY(used_by)) RETURNING ticket`, [ticket, school]);
    if (!u.length) return json(h, 403, { ok: false, error: "This code was already used" });
    return json(h, 200, { ok: true });
  }
  return json(h, 404, { success: false });
}
