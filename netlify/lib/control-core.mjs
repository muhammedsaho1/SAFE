// World School control link.
// The control panel at worldschoolwebsite.com/control signs each request with a private key
// that never leaves the owner's computer. This school checks the signature against the public
// keys it trusts (table control_keys), refuses old or repeated requests, and then lists or
// removes signed-in devices. No password or secret is stored here: only public keys.
//
// db must provide: q(text, params) -> rows   (plain SQL with $1, $2 ... placeholders)
// school: { id, list(), remove(id, reason), removePerson(kind, who, reason), removeAll(kind, reason) }

const ORIGINS = ['https://worldschoolwebsite.com', 'https://www.worldschoolwebsite.com', 'https://world-school-website.pages.dev'];
export function controlCors(req) {
  const o = (req.headers.get ? req.headers.get('Origin') : req.headers.origin) || '';
  const ok = ORIGINS.includes(o) || /^https:\/\/[a-z0-9]+\.world-school-website\.pages\.dev$/.test(o);
  return {
    'Access-Control-Allow-Origin': ok ? o : ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Control-Kid, X-Control-Sig',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json'
  };
}

const b64u = s => { s = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
export async function keyId(jwk) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(jwk.x) + '.' + String(jwk.y)));
  return [...new Uint8Array(d)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function verify(jwk, text, sig) {
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64u(sig), new TextEncoder().encode(text));
}

// What a code approves: the action and its target, in one fixed line (the panel builds the same line).
export async function argsHash(action, a) {
  a = a || {};
  const line = [action, a.id || '', a.kind || '', a.who || '', a.jwk ? (a.jwk.x + '.' + a.jwk.y) : '', a.kid || ''].join('|');
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(line));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
// Every request needs a code that safe.gm emailed to the owner. The school asks safe.gm whether
// the code is right for exactly this action. If safe.gm cannot be reached, nothing is done.
const SAFE_REDEEM = 'https://safe.gm/api/control/redeem';
async function approved(schoolId, kid, action, a) {
  const ap = a.approval || {};
  if (!ap.ticket || !ap.code) return 'An email code is needed';
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
  try {
    const r = await fetch(SAFE_REDEEM, { method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: String(ap.ticket), code: String(ap.code), school: schoolId, act: action, kid: String(kid), args_hash: await argsHash(action, a) }) });
    const j = await r.json().catch(() => ({}));
    return r.ok && j.ok === true ? '' : (j.error || 'The email code was not accepted');
  } catch (e) { return 'The code check could not be done. Try again.'; }
  finally { clearTimeout(t); }
}

let ready = false;
async function setup(db) {
  if (ready) return;
  await db.q(`CREATE TABLE IF NOT EXISTS control_keys (kid text PRIMARY KEY, jwk jsonb NOT NULL, label text, created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz)`);
  await db.q(`CREATE TABLE IF NOT EXISTS control_nonces (nonce text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())`);
  ready = true;
}

// returns { status, body } ; body is an object
export async function controlHandle(db, school, bodyText, kid, sig) {
  const no = (status, error) => ({ status, body: { success: false, error } });
  try {
    await setup(db);
    if (!kid || !sig || !bodyText) return no(401, 'Not signed');
    const k = await db.q(`SELECT jwk FROM control_keys WHERE kid = $1 AND revoked_at IS NULL`, [String(kid).slice(0, 40)]);
    if (!k.length) return no(401, 'This computer is not trusted by ' + school.id);
    const jwk = typeof k[0].jwk === 'string' ? JSON.parse(k[0].jwk) : k[0].jwk;
    if (!(await verify(jwk, bodyText, sig))) return no(401, 'Bad signature');
    let b; try { b = JSON.parse(bodyText); } catch (e) { return no(400, 'Bad request'); }
    if (b.school !== school.id) return no(400, 'Wrong school');
    if (!Number.isFinite(b.ts) || Math.abs(Date.now() - b.ts) > 5 * 60 * 1000) return no(401, 'Request too old: check this computer\'s clock');
    const nonce = String(b.nonce || '').slice(0, 64);
    if (nonce.length < 16) return no(400, 'Bad request');
    const used = await db.q(`INSERT INTO control_nonces (nonce) VALUES ($1) ON CONFLICT (nonce) DO NOTHING RETURNING nonce`, [nonce]);
    if (!used.length) return no(401, 'Repeated request');
    if (Math.random() < 0.05) { try { await db.q(`DELETE FROM control_nonces WHERE at < now() - interval '1 day'`); } catch (e) { } }
    const a = b.args || {}, reason = String(a.reason || '').slice(0, 200) || null;
    const why = await approved(school.id, kid, String(b.action || ''), a);
    if (why) return no(403, why);
    switch (b.action) {
      case 'list': return { status: 200, body: { success: true, school: school.id, devices: await school.list() } };
      case 'remove': return { status: 200, body: { success: true, removed: await school.remove(String(a.id || ''), reason) } };
      case 'remove-person': return { status: 200, body: { success: true, removed: await school.removePerson(String(a.kind || ''), String(a.who || ''), reason) } };
      case 'remove-all': return { status: 200, body: { success: true, removed: await school.removeAll(a.kind ? String(a.kind) : null, reason) } };
      case 'keys': return { status: 200, body: { success: true, keys: await db.q(`SELECT kid, label, created_at, revoked_at FROM control_keys ORDER BY created_at`) } };
      case 'add-key': {
        const j = a.jwk || {};
        if (j.kty !== 'EC' || j.crv !== 'P-256' || !j.x || !j.y) return no(400, 'Bad key');
        const nk = await keyId(j);
        await db.q(`INSERT INTO control_keys (kid, jwk, label) VALUES ($1, $2, $3) ON CONFLICT (kid) DO UPDATE SET revoked_at = NULL, label = EXCLUDED.label`, [nk, JSON.stringify({ kty: 'EC', crv: 'P-256', x: j.x, y: j.y }), String(a.label || '').slice(0, 80) || null]);
        return { status: 200, body: { success: true, kid: nk } };
      }
      case 'revoke-key': {
        if (String(a.kid) === String(kid)) return no(400, 'You cannot remove the key of the computer you are using');
        const r = await db.q(`UPDATE control_keys SET revoked_at = now() WHERE kid = $1 AND revoked_at IS NULL RETURNING kid`, [String(a.kid || '')]);
        return { status: 200, body: { success: true, revoked: r.length } };
      }
      default: return no(400, 'Unknown action');
    }
  } catch (e) {
    console.error('[control]', e);
    return no(500, 'Server error');
  }
}

// city, region and country of a Cloudflare request (from the internet connection, not GPS)
export function cfPlace(cf) {
  cf = cf || {};
  let country = cf.country || '';
  try { if (country && country.length === 2) country = new Intl.DisplayNames(['en'], { type: 'region' }).of(country) || country; } catch (e) { }
  return [cf.city, cf.region && cf.region !== cf.city ? cf.region : '', country].filter(Boolean).join(', ').slice(0, 120) || '';
}

// signature, time and nonce check only (used by safe.gm for "ask")
export async function controlHandleRaw(db, schoolId, bodyText, kid, sig) {
  try {
    await setup(db);
    if (!kid || !sig || !bodyText) return { status: 401, error: 'Not signed' };
    const k = await db.q(`SELECT jwk FROM control_keys WHERE kid = $1 AND revoked_at IS NULL`, [String(kid).slice(0, 40)]);
    if (!k.length) return { status: 401, error: 'This computer is not trusted by ' + schoolId };
    const jwk = typeof k[0].jwk === 'string' ? JSON.parse(k[0].jwk) : k[0].jwk;
    if (!(await verify(jwk, bodyText, sig))) return { status: 401, error: 'Bad signature' };
    let b; try { b = JSON.parse(bodyText); } catch (e) { return { status: 400, error: 'Bad request' }; }
    if (b.school !== schoolId) return { status: 400, error: 'Wrong school' };
    if (!Number.isFinite(b.ts) || Math.abs(Date.now() - b.ts) > 5 * 60 * 1000) return { status: 401, error: 'Request too old' };
    const nonce = String(b.nonce || '').slice(0, 64);
    if (nonce.length < 16) return { status: 400, error: 'Bad request' };
    const used = await db.q(`INSERT INTO control_nonces (nonce) VALUES ($1) ON CONFLICT (nonce) DO NOTHING RETURNING nonce`, [nonce]);
    if (!used.length) return { status: 401, error: 'Repeated request' };
    return { status: 200, body: b, kid: String(kid) };
  } catch (e) { console.error('[control]', e); return { status: 500, error: 'Server error' }; }
}
