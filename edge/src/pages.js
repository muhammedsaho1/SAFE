// HTML for everything the Worker shows on a customer name.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const LOCK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const LOGO = '<svg viewBox="0 0 64 64" width="22" height="22" aria-hidden="true"><defs><linearGradient id="sgm" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3B5BFF"/><stop offset="1" stop-color="#0C2796"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#sgm)"/><path d="M23 29v-5a9 9 0 0 1 18 0v5" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><rect x="16" y="28" width="32" height="23" rx="7" fill="#fff"/><circle cx="32" cy="38.5" r="3.6" fill="#1236C8"/><rect x="30.4" y="39" width="3.2" height="6.5" rx="1.6" fill="#1236C8"/></svg>';

function shell(base, title, body, extraCss = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(title)}</title><meta name="theme-color" content="#1236C8">
<link rel="icon" href="https://${esc(base)}/favicon.svg" type="image/svg+xml">
<style>
@font-face{font-family:BG;font-display:swap;font-weight:200 800;src:url(https://${esc(base)}/fonts/bricolage-grotesque-latin-wght-normal.woff2) format("woff2")}
@font-face{font-family:IS;font-display:swap;font-weight:400 700;src:url(https://${esc(base)}/fonts/instrument-sans-latin-wght-normal.woff2) format("woff2")}
:root{--ink:#0B1B3A;--ink2:#4A5873;--paper:#F4F6FB;--card:#fff;--line:#DCE2EE;--river:#1236C8;--soft:#E5EBFF;--flag:#D6182E;--bank:#17803C;
--d:BG,ui-sans-serif,system-ui,sans-serif;--b:IS,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--ink:#EAF0FF;--ink2:#A9B6D3;--paper:#0A1126;--card:#111B38;--line:#25315A;--river:#5B78FF;--soft:#16224D;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:var(--paper);color:var(--ink);font:400 17px/1.6 var(--b);-webkit-font-smoothing:antialiased}
h1,h2{font-family:var(--d);letter-spacing:-.03em;line-height:1.05;margin:0}
a{color:var(--river)}
.flag{height:6px;background:linear-gradient(90deg,#1236C8,#5B6CFF 50%,#8B5CF6)}
.foot{margin-top:auto;padding:22px 16px calc(22px + env(safe-area-inset-bottom,0px));display:flex;flex-wrap:wrap;gap:8px 18px;justify-content:center;align-items:center;color:var(--ink2);font-size:14px}
.foot a{color:var(--ink2);text-decoration:none;display:inline-flex;gap:7px;align-items:center}.foot a:hover{color:var(--river)}
.btn{display:inline-flex;align-items:center;gap:8px;border-radius:999px;padding:13px 24px;font:600 16px/1 var(--b);text-decoration:none;background:var(--river);color:#fff}
.btn.red{background:#D6182E}.btn.ghost{background:transparent;color:var(--ink);box-shadow:inset 0 0 0 1.5px var(--line)}
.addr{display:inline-flex;align-items:center;gap:8px;max-width:100%;background:#fff;color:#0B1B3A;border-radius:999px;padding:10px 20px;font:700 clamp(18px,4.6vw,26px)/1.2 var(--d);letter-spacing:-.02em;box-shadow:0 12px 30px -14px rgba(5,15,70,.45);word-break:break-all}
.addr svg{color:#17803C;flex:none}
${extraCss}
</style></head><body>${body}</body></html>`;
}

const footer = (base, name) => `<div class="foot"><a href="https://${esc(base)}/">${LOGO}Made with ${esc(base)}</a>${name ? `<a href="https://${esc(base)}/app#report=${encodeURIComponent(name)}">Report this page</a>` : ""}<a href="https://${esc(base)}/terms">Terms</a></div>`;

// Paragraphs, line breaks and clickable https links. Everything else is plain text.
function richText(s) {
  return esc(s).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) =>
    "<p>" + p.replace(/\n/g, "<br>").replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)"']/g, (u) => `<a href="${u}" rel="nofollow noopener ugc" target="_blank">${u}</a>`) + "</p>").join("");
}

// The customer's own simple page.
export function sitePage({ base, name, title, content }) {
  const t = title || name;
  const initial = (t.trim()[0] || name[0]).toUpperCase();
  return shell(base, t, `<div class="flag"></div>
<main>
  <section class="cover"><div class="glow"></div></section>
  <article class="card">
    <div class="av" aria-hidden="true">${esc(initial)}</div>
    <h1>${esc(t)}</h1>
    <div class="url">${LOCK}${esc(name)}.${esc(base)}</div>
    <div class="text">${richText(content || "Coming soon.")}</div>
  </article>
</main>${footer(base, name)}`, `
main{width:100%;max-width:720px;margin:0 auto;padding:0 16px}
.cover{height:190px;margin:0 -16px;background:linear-gradient(135deg,#1236C8,#0C2796 55%,#7C3AED);position:relative;overflow:hidden}
@media (min-width:752px){.cover{margin:24px 0 0;border-radius:28px}}
.cover .glow{position:absolute;right:-60px;top:-80px;width:280px;height:280px;border-radius:50%;background:radial-gradient(circle,rgba(147,197,253,.55),transparent 65%)}
.card{position:relative;background:var(--card);border:1.5px solid var(--line);border-radius:26px;margin:-70px 0 0;padding:64px clamp(20px,5vw,44px) 36px;text-align:center;box-shadow:0 30px 60px -40px rgba(5,15,70,.45)}
.av{position:absolute;left:50%;top:-44px;transform:translateX(-50%);width:88px;height:88px;border-radius:50%;background:#D6182E;color:#fff;display:grid;place-items:center;font:800 38px var(--d);border:5px solid var(--card)}
.card h1{font-size:clamp(32px,7vw,52px);font-weight:800;word-break:break-word}
.url{display:inline-flex;gap:6px;align-items:center;margin-top:12px;background:var(--soft);color:var(--river);border-radius:999px;padding:5px 12px;font-weight:600;font-size:14px;word-break:break-all}
.url svg{color:var(--bank)}
.text{margin-top:24px;text-align:left;font-size:18px}
.text p{margin:0 0 14px}.text a{word-break:break-all}`);
}

// Not taken, reserved, expired, suspended, broken: one designed layout.
export function infoPage({ base, name, kind }) {
  const full = `${name}.${base}`;
  const K = {
    free: { title: `${full} is available`, h: "This name is free.", p: "Make it yours: a short, easy address for your shop, portfolio or project. One payment a year.",
      a: `<a class="btn red" href="https://${esc(base)}/app#claim=${encodeURIComponent(name)}">Claim ${esc(name)}</a><a class="btn ghost" href="https://${esc(base)}/">See how it works</a>`, tone: "#17803C" },
    reserved: { title: `${full} is coming soon`, h: "Coming soon.", p: "Someone has reserved this name and is getting it ready. Check back shortly.",
      a: `<a class="btn ghost" href="https://${esc(base)}/">Get your own name</a>`, tone: "#9A5B00" },
    expired: { title: `${full} has expired`, h: "This name has expired.", p: "If it's yours, log in and renew it within 30 days to keep it. After that it's released.",
      a: `<a class="btn" href="https://${esc(base)}/app">Log in to renew</a>`, tone: "#9A5B00" },
    suspended: { title: "Page suspended", h: "This page has been suspended.", p: `It broke the ${esc(base)} rules, for example by being used for scams or phishing. If you own it and think this is a mistake, contact us.`,
      a: `<a class="btn ghost" href="https://${esc(base)}/">Go to ${esc(base)}</a>`, tone: "#D6182E" },
    notfound: { title: "Not found", h: "Nothing here.", p: "There's no page at this address.", a: `<a class="btn ghost" href="https://${esc(base)}/">Go to ${esc(base)}</a>`, tone: "#4A5873" },
    down: { title: "Back in a moment", h: "Back in a moment.", p: "We couldn't load this page just now. Refresh in a few seconds.", a: "", tone: "#9A5B00" },
    bad: { title: "Can't reach this site", h: "The site behind this name isn't answering.", p: "The project this name points to didn't respond. If it's yours, check that it's online.", a: "", tone: "#9A5B00" },
  }[kind];
  return shell(base, K.title, `<div class="flag"></div>
<main class="hero"><div class="stars" aria-hidden="true"></div>
  <span class="dot" style="--t:${K.tone}"></span>
  <div class="addr">${LOCK}<span>${esc(full)}</span></div>
  <h1>${K.h}</h1><p>${K.p}</p>
  ${K.a ? `<div class="acts">${K.a}</div>` : ""}
</main>${footer(base, kind === "free" || kind === "notfound" ? "" : name)}`, `
.hero{position:relative;flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:18px;padding:60px 16px;color:#fff;overflow:hidden;
background:radial-gradient(800px 460px at 85% -10%,rgba(255,255,255,.16),transparent 60%),radial-gradient(640px 420px at -10% 110%,rgba(124,58,237,.42),transparent 60%),linear-gradient(160deg,#1236C8,#0C2796)}
.stars{position:absolute;inset:0;background:radial-gradient(2px 2px at 14% 28%,rgba(255,255,255,.7),transparent 60%),radial-gradient(1.5px 1.5px at 72% 18%,rgba(255,255,255,.8),transparent 60%),radial-gradient(2px 2px at 86% 68%,rgba(255,255,255,.5),transparent 60%),radial-gradient(1.5px 1.5px at 32% 80%,rgba(255,255,255,.6),transparent 60%)}
.dot{width:14px;height:14px;border-radius:50%;background:var(--t);box-shadow:0 0 0 6px color-mix(in srgb,var(--t) 30%,transparent)}
.hero h1{font-size:clamp(36px,8vw,64px);font-weight:800;max-width:14em;position:relative}
.hero p{max-width:32em;opacity:.92;font-size:18px;margin:0;position:relative}
.acts{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:6px}
.hero .btn.ghost{color:#fff;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.45)}
.hero .btn:not(.red):not(.ghost){background:#fff;color:#0C2796}`);
}
