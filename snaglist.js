/*!
 * Snaglist — drop-in comment layer (prototype)
 *
 *   optional: data-hash-routes  (single-page sites routed on #page: each #page gets its own pins)
 *   optional: data-dashboard="https://github.com/orgs/…/projects/1" (adds an "Open board" link)
 *
 * Clients click anything on the live page to pin a comment. Pins are anchored
 * to the element (selector + text fingerprint + offset inside it), not to x/y,
 * so they follow the layout across breakpoints.
 *
 * Shared mode:  <script src="https://snaglist.example/snaglist.js" data-project="pk_…" defer></script>
 *               (data-api="https://…" overrides the API origin; defaults to where the script is served from)
 * Local mode:   no data-project → comments stay in this browser's localStorage.
 *
 * Opt-in switch: if a site's loader sets localStorage "snaglist:on" = "1" (e.g. after ?feedback),
 * the toolbar gets a × that clears it and reloads the page without ?feedback / ?snag.
 */
(function () {
  'use strict';
  if (window.__snaglist) return;
  window.__snaglist = true;

  const SCRIPT = document.currentScript;
  // Optional link in the panel footer (e.g. to your GitHub board). Off unless set.
  const DASHBOARD = SCRIPT && SCRIPT.dataset.dashboard;
  const HASH_ROUTES = !!(SCRIPT && SCRIPT.hasAttribute('data-hash-routes'));

  const KEY = 'snaglist:issues:v1';
  const USER_KEY = 'snaglist:user';
  const STATUSES = [
    { id: 'open', label: 'Open' },
    { id: 'in-progress', label: 'In progress' },
    { id: 'review', label: 'Ready for review' },
    { id: 'resolved', label: 'Resolved' },
    { id: 'wontfix', label: "Won't fix" },
  ];
  const CLOSED = ['resolved', 'wontfix'];
  const kindLabel = k => (k === 'improvement' ? 'Improvement' : 'Bug');
  const statusLabel = id => (STATUSES.find(s => s.id === id) || STATUSES[0]).label;

  /* ---------------- storage ----------------
   * With data-project="pk_…" the snippet talks to the Snaglist API (shared, multi-user).
   * Without it, it falls back to localStorage (single browser, for trying it out).
   * Both expose the same async interface: list(path), create(data), act(id, action).
   */
  const PROJECT = SCRIPT && SCRIPT.dataset.project;
  const API = (SCRIPT && SCRIPT.dataset.api) || (SCRIPT && SCRIPT.src ? new URL(SCRIPT.src).origin : location.origin);

  const RemoteStore = {
    remote: true,
    async req(path, opts) {
      const res = await fetch(API + '/api/p/' + encodeURIComponent(PROJECT) + path, Object.assign({
        headers: { 'content-type': 'application/json' }, credentials: 'omit', mode: 'cors',
      }, opts));
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || ('Request failed (' + res.status + ')'));
      return body;
    },
    list(path) { return RemoteStore.req('/issues?path=' + encodeURIComponent(path)); },
    create(data) { return RemoteStore.req('/issues', { method: 'POST', body: JSON.stringify(data) }); },
    act(id, action) { return RemoteStore.req('/issues/' + encodeURIComponent(id) + '/activity', { method: 'POST', body: JSON.stringify(action) }); },
  };

  const LocalStore = {
    remote: false,
    all() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } },
    write(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) {} },
    async list(path) { return LocalStore.all().filter(x => x.page && x.page.path === path).sort((a, b) => a.n - b.n); },
    async create(data) {
      const list = LocalStore.all();
      const at = now();
      const issue = Object.assign({}, data, {
        id: uid(), n: list.reduce((m, x) => Math.max(m, x.n || 0), 0) + 1, status: 'open', createdAt: at, updatedAt: at,
        activity: [{ type: 'created', by: data.author, via: 'client', at }],
      });
      list.push(issue); LocalStore.write(list);
      return issue;
    },
    async act(id, action) {
      const list = LocalStore.all();
      const it = list.find(x => x.id === id);
      if (!it) throw new Error('Issue not found');
      const at = now();
      if (action.type === 'reply') it.activity.push({ type: 'reply', text: action.text, by: action.by, via: 'client', at });
      if (action.type === 'status' && action.to !== it.status) {
        it.activity.push({ type: 'status', from: it.status, to: action.to, by: action.by, via: 'client', at });
        it.status = action.to;
      }
      it.updatedAt = at; LocalStore.write(list);
      return it;
    },
  };
  const Store = PROJECT ? RemoteStore : LocalStore;

  /* ---------------- console error buffer (attached to new reports) ---------------- */
  const errors = [];
  const pushErr = msg => {
    errors.push({ at: new Date().toISOString(), msg: String(msg).slice(0, 300) });
    if (errors.length > 20) errors.shift();
  };
  window.addEventListener('error', e => pushErr(e.message || 'Script error'));
  window.addEventListener('unhandledrejection', e => pushErr('Unhandled promise: ' + ((e.reason && e.reason.message) || e.reason)));
  const origError = console.error;
  console.error = function () {
    pushErr(Array.from(arguments).map(a => (a && a.message) || String(a)).join(' '));
    return origError.apply(console, arguments);
  };

  /* ---------------- helpers ---------------- */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
  const now = () => new Date().toISOString();
  const pagePath = () => location.pathname.replace(/index\.html?$/, '') + (HASH_ROUTES && location.hash.length > 1 ? location.hash : '');
  const getUser = () => { try { return localStorage.getItem(USER_KEY) || ''; } catch (e) { return ''; } };
  const setUser = n => { try { localStorage.setItem(USER_KEY, n); } catch (e) {} };
  const who = () => {
    let u = getUser();
    if (!u) { u = (prompt('Your name (shown on your comments):') || '').trim() || 'Anonymous'; setUser(u); }
    return u;
  };
  function ago(iso) {
    const s = Math.round((Date.now() - new Date(iso)) / 1000);
    if (s < 60) return 'just now';
    const m = Math.round(s / 60); if (m < 60) return m + 'm ago';
    const h = Math.round(m / 60); if (h < 24) return h + 'h ago';
    const d = Math.round(h / 24); if (d < 30) return d + 'd ago';
    return new Date(iso).toLocaleDateString();
  }
  function cleanUrl() { const u = new URL(location.href); u.searchParams.delete('snag'); if (!HASH_ROUTES) u.hash = ''; return u.href; }
  function env() {
    const ua = navigator.userAgent;
    const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
      : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Other';
    const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS'
      : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Other';
    return { vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio || 1, browser, os, ua };
  }

  /* ---------------- anchoring ---------------- */
  const fingerprint = el => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const uniqueId = el => el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1;

  function cssPath(el) {
    if (uniqueId(el)) return '#' + CSS.escape(el.id);
    const parts = [];
    while (el && el.nodeType === 1 && el !== document.body && el !== document.documentElement) {
      if (uniqueId(el)) { parts.unshift('#' + CSS.escape(el.id)); break; }
      let part = el.tagName.toLowerCase();
      const parent = el.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter(c => c.tagName === el.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
      }
      parts.unshift(part);
      el = parent;
    }
    if (!parts.length || !parts[0].startsWith('#')) parts.unshift('body');
    return parts.join(' > ');
  }

  // selector first (checked against the text), then text match, then selector alone
  function resolveAnchor(a) {
    let el = null;
    try { el = document.querySelector(a.selector); } catch (e) {}
    if (el === host) el = null;
    if (el && (!a.text || fingerprint(el) === a.text)) return { el, how: 'exact' };
    if (a.text) {
      const cands = document.getElementsByTagName(a.tag);
      for (let i = 0; i < cands.length; i++) if (fingerprint(cands[i]) === a.text) return { el: cands[i], how: 'text' };
    }
    if (el) return { el, how: 'changed' };
    return null;
  }

  function isShown(el) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    return getComputedStyle(el).visibility !== 'hidden';
  }

  /* ---------------- UI shell (Shadow DOM so site CSS can't leak in) ---------------- */
  const CSS_TEXT = `
:host{--bg:#fff;--fg:#1b1b1f;--muted:#666672;--line:#e3e3e9;--soft:#f4f4f7;--accent:#ff4d2e;--accent-fg:#fff;
  --open:#e0412f;--in-progress:#c88200;--review:#2f6fdb;--resolved:#2b8a55;--wontfix:#85858f;
  font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--fg)}
@media (prefers-color-scheme:dark){:host{--bg:#1d1d22;--fg:#ececf1;--muted:#a0a0ab;--line:#35353d;--soft:#28282f}}
*{box-sizing:border-box}
[hidden]{display:none!important}
button,select,textarea,input{font:inherit;color:inherit}
.btn{appearance:none;border:1px solid var(--line);background:var(--bg);border-radius:999px;padding:8px 14px;cursor:pointer;
  font-weight:600;box-shadow:0 2px 10px rgba(0,0,0,.12);display:inline-flex;align-items:center;gap:6px}
.btn:hover{border-color:var(--muted)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-fg)}
.btn.small{padding:5px 10px;font-size:13px;box-shadow:none}
.btn:focus-visible,.icon:focus-visible,.pin:focus-visible,.item:focus-visible{outline:2px solid var(--review);outline-offset:2px}
.count{background:var(--soft);border-radius:999px;padding:0 7px;font-size:12px}
.bar{position:fixed;right:16px;bottom:16px;display:flex;gap:8px}

.layer{position:absolute;top:0;left:0}
.pin{position:absolute;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50% 50% 50% 4px;border:2px solid #fff;
  background:var(--open);color:#fff;font-weight:700;font-size:12px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35);
  display:grid;place-items:center;padding:0;transition:transform .15s}
.pin:hover,.pin.active{transform:scale(1.18);z-index:2}
.pin.active{box-shadow:0 0 0 4px rgba(47,111,219,.45),0 2px 8px rgba(0,0,0,.35)}
.pin.pulse{animation:pulse 1s ease-out 2}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(255,77,46,.7)}100%{box-shadow:0 0 0 16px rgba(255,77,46,0)}}
.s-open{background:var(--open)}.s-in-progress{background:var(--in-progress)}.s-review{background:var(--review)}
.s-resolved{background:var(--resolved)}.s-wontfix{background:var(--wontfix)}
.pin.s-resolved,.pin.s-wontfix{opacity:.6}
.target{position:absolute;outline:2px solid var(--review);outline-offset:2px;border-radius:3px;pointer-events:none;background:rgba(47,111,219,.06)}

.hover{position:fixed;pointer-events:none;outline:2px dashed var(--accent);outline-offset:1px;background:rgba(255,77,46,.07);border-radius:3px}
.hover .tag{position:absolute;left:-2px;top:-24px;background:var(--accent);color:#fff;font:600 11px/1 ui-monospace,Menlo,monospace;padding:4px 6px;border-radius:3px;white-space:nowrap}
.banner{position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#1b1b1f;color:#fff;padding:8px 14px;border-radius:999px;
  font-weight:600;box-shadow:0 4px 18px rgba(0,0,0,.3);display:flex;gap:10px;align-items:center;white-space:nowrap}
.banner button{background:none;border:0;color:#fff;opacity:.75;cursor:pointer;text-decoration:underline}
kbd{font:600 11px ui-monospace,Menlo,monospace;background:rgba(255,255,255,.18);border-radius:4px;padding:2px 5px}

.card{background:var(--bg);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,.22)}
.composer{position:fixed;width:300px;padding:12px;display:grid;gap:8px}
.composer .on{font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.composer label.field{display:grid;gap:3px;font-size:12px;font-weight:600}
.composer .who{font-size:12px;color:var(--muted)}
.kindpick{display:flex;gap:6px;border:0;margin:0;padding:0}
.kindpick legend{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.kindpick label{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;padding:5px 8px;border:1px solid var(--line);
  border-radius:999px;font-size:13px;font-weight:600;cursor:pointer}
.kindpick input{position:absolute;opacity:0;pointer-events:none}
.kindpick label:has(input:checked){background:var(--fg);border-color:var(--fg);color:var(--bg)}
.kindpick label:has(input:focus-visible){outline:2px solid var(--review);outline-offset:2px}
.kind{display:inline-block;font-size:11px;font-weight:600;padding:0 7px;border-radius:999px;border:1px solid var(--line);color:var(--fg)}
textarea,input[type=text],select{width:100%;border:1px solid var(--line);border-radius:8px;padding:8px 10px;background:var(--bg)}
textarea{min-height:84px;resize:vertical}
textarea:focus,input:focus,select:focus{outline:2px solid var(--review);outline-offset:0;border-color:transparent}
.row{display:flex;gap:8px;justify-content:flex-end;align-items:center}
.row .spacer{flex:1}

.panel{position:fixed;top:0;right:0;bottom:0;width:380px;max-width:100%;background:var(--bg);border-left:1px solid var(--line);
  box-shadow:-10px 0 40px rgba(0,0,0,.15);display:flex;flex-direction:column}
@media (max-width:520px){.panel{width:100%}}
.ph{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--line)}
.ph .title{flex:1;min-width:0}
.ph .sub{display:block;font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.icon{appearance:none;border:0;background:none;width:32px;height:32px;border-radius:8px;cursor:pointer;font-size:18px;line-height:1}
.icon:hover{background:var(--soft)}
.tools{display:flex;gap:8px;align-items:center;padding:10px 14px}
.tools label{margin-left:auto;font-size:13px;color:var(--muted);display:flex;gap:6px;align-items:center;cursor:pointer}
.tabs{display:flex;gap:4px;padding:0 14px 8px;border-bottom:1px solid var(--line)}
.tabs button{appearance:none;border:0;background:none;padding:6px 10px;border-radius:999px;cursor:pointer;font-size:13px;color:var(--muted)}
.tabs button.on{background:var(--soft);color:var(--fg);font-weight:600}
.scroll{flex:1;overflow:auto}
.items{list-style:none;margin:0;padding:6px}
.item{display:flex;gap:10px;width:100%;text-align:left;border:0;background:none;padding:10px;border-radius:10px;cursor:pointer}
.item:hover{background:var(--soft)}
.num{flex:none;width:24px;height:24px;border-radius:50% 50% 50% 4px;color:#fff;font-size:11px;font-weight:700;display:grid;place-items:center}
.body{min-width:0;display:grid;gap:3px}
.txt{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.meta{font-size:12px;color:var(--muted)}
.chip{display:inline-block;font-size:11px;font-weight:600;padding:1px 7px;border-radius:999px;color:#fff}
.warn{font-size:12px;color:#8a5a00;background:#fff4d6;border-radius:6px;padding:4px 8px}
@media (prefers-color-scheme:dark){.warn{color:#ffd88a;background:#3a2f12}}
.empty{padding:28px 18px;color:var(--muted);text-align:center}
.pf{padding:10px 14px;border-top:1px solid var(--line);font-size:13px;display:flex;justify-content:space-between}
.pf a{color:var(--review);text-decoration:none;font-weight:600}

.detail{padding:14px;display:grid;gap:12px}
.detail .text{margin:0;font-size:15px;white-space:pre-wrap}
.by{font-size:12px;color:var(--muted);margin-top:-6px}
.statusrow{display:flex;gap:8px;align-items:center}
.statusrow select{width:auto;flex:1}
.review{background:var(--soft);border-radius:10px;padding:10px;display:grid;gap:8px;font-size:13px}
dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:6px 12px;font-size:13px}
dt{color:var(--muted)}dd{margin:0;min-width:0;overflow-wrap:anywhere}
code{font:12px ui-monospace,Menlo,monospace;background:var(--soft);padding:1px 4px;border-radius:4px}
details{font-size:13px}summary{cursor:pointer;color:var(--muted)}
details ul{margin:6px 0 0;padding-left:18px;font:12px ui-monospace,Menlo,monospace;color:var(--open)}
h4{margin:4px 0 0;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.tl{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.tl li{font-size:13px}
.tl .when{color:var(--muted);font-size:12px}
.bubble{margin-top:4px;background:var(--soft);border-radius:10px;padding:8px 10px;white-space:pre-wrap}
.reply{display:grid;gap:8px;padding:12px 14px;border-top:1px solid var(--line)}
.reply textarea{min-height:60px}
.toast{position:fixed;left:50%;bottom:72px;transform:translateX(-50%);background:#1b1b1f;color:#fff;padding:10px 16px;border-radius:10px;
  box-shadow:0 6px 24px rgba(0,0,0,.3);max-width:calc(100vw - 32px);font-weight:500}
.statuschip{font-size:13px;color:var(--muted)}
.linkbtn{appearance:none;border:0;background:none;color:var(--review);cursor:pointer;padding:0;font-weight:600;font-size:13px}
`;

  const OFF_KEY = 'snaglist:on';
  let OPTED_IN = false;
  try { OPTED_IN = localStorage.getItem(OFF_KEY) === '1'; } catch (e) { /* storage blocked */ }

  const host = document.createElement('snag-list');
  host.setAttribute('data-snaglist', '');
  host.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;z-index:2147483000;display:block;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CSS_TEXT}</style>
    <div class="layer" part="layer"></div>
    <div class="hover" hidden><span class="tag"></span></div>
    <div class="banner" hidden role="status">Click anything to comment on it <kbd>Esc</kbd><button type="button" data-action="cancelmode">Cancel</button></div>
    <form class="composer card" hidden></form>
    <aside class="panel" hidden aria-label="Page feedback"></aside>
    <div class="toast" hidden role="alert"></div>
    <div class="bar">
      <button type="button" class="btn primary" data-action="add">＋ Comment</button>
      <button type="button" class="btn" data-action="list" aria-label="Show feedback list">Snags <span class="count">0</span></button>
      ${OPTED_IN ? '<button type="button" class="btn" data-action="turnoff" aria-label="Turn off feedback mode" title="Turn off feedback mode">×</button>' : ''}
    </div>`;
  const $ = sel => root.querySelector(sel);
  const layer = $('.layer'), hoverBox = $('.hover'), banner = $('.banner'),
    composer = $('.composer'), panel = $('.panel'), bar = $('.bar'), toastEl = $('.toast');

  const S = {
    issues: [], where: {}, whereSig: '',
    mode: false, draft: null,
    panelOpen: false, activeId: null, filter: 'active', showPins: true, pulseId: null,
  };
  const pinEls = new Map();
  let targetEl = null;

  async function load() {
    try {
      S.issues = await Store.list(pagePath());
      S.offline = false;
    } catch (e) {
      if (!S.offline) toast("Couldn't load comments: " + e.message);
      S.offline = true;
    }
  }
  // Replace one issue in place after a write (no full reload needed)
  function put(issue) {
    const i = S.issues.findIndex(x => x.id === issue.id);
    if (i >= 0) S.issues[i] = issue; else S.issues.push(issue);
    S.issues.sort((a, b) => a.n - b.n);
    S.whereSig = '';
    renderPanel();
    layout();
  }
  let toastTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 5000);
  }
  const matchesFilter = it => S.filter === 'all' ? true : S.filter === 'closed' ? CLOSED.includes(it.status) : !CLOSED.includes(it.status);

  /* ---------------- pin layout ---------------- */
  function layout() {
    const hr = host.getBoundingClientRect();
    const where = {};
    const keep = new Set();
    let target = null;

    S.issues.forEach(it => {
      const found = resolveAnchor(it.anchor);
      if (!found) { where[it.id] = 'missing'; return; }
      if (!isShown(found.el)) { where[it.id] = 'hidden'; return; }
      where[it.id] = found.how === 'changed' ? 'changed' : 'ok';
      const r = found.el.getBoundingClientRect();
      const x = r.left - hr.left + r.width * it.anchor.ox;
      const y = r.top - hr.top + r.height * it.anchor.oy;
      if (it.id === S.activeId) target = { x: r.left - hr.left, y: r.top - hr.top, w: r.width, h: r.height, px: x, py: y };
      if (!S.showPins || !(matchesFilter(it) || it.id === S.activeId)) return;

      let pin = pinEls.get(it.id);
      if (!pin) {
        pin = document.createElement('button');
        pin.type = 'button';
        pin.dataset.action = 'open';
        pin.dataset.id = it.id;
        layer.appendChild(pin);
        pinEls.set(it.id, pin);
      }
      pin.className = 'pin s-' + it.status + (it.id === S.activeId ? ' active' : '') + (it.id === S.pulseId ? ' pulse' : '');
      pin.textContent = it.n;
      pin.setAttribute('aria-label', `Snag ${it.n}: ${statusLabel(it.status)} — ${it.text.slice(0, 60)}`);
      pin.style.left = x + 'px';
      pin.style.top = y + 'px';
      keep.add(it.id);
    });

    pinEls.forEach((el, id) => { if (!keep.has(id)) { el.remove(); pinEls.delete(id); } });

    if (target) {
      if (!targetEl) { targetEl = document.createElement('div'); targetEl.className = 'target'; layer.prepend(targetEl); }
      Object.assign(targetEl.style, { left: target.x + 'px', top: target.y + 'px', width: target.w + 'px', height: target.h + 'px' });
    } else if (targetEl) { targetEl.remove(); targetEl = null; }

    S.where = where;
    const sig = JSON.stringify(where);
    if (sig !== S.whereSig) { S.whereSig = sig; renderPanel(); }
    return target;
  }

  let raf = 0;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; layout(); }); };

  /* ---------------- comment mode ---------------- */
  function enterMode() {
    S.mode = true;
    closeComposer();
    banner.hidden = false;
    document.documentElement.classList.add('snaglist-picking');
  }
  function exitMode() {
    S.mode = false;
    banner.hidden = true;
    hoverBox.hidden = true;
    document.documentElement.classList.remove('snaglist-picking');
  }
  function showHover(el) {
    const r = el.getBoundingClientRect();
    Object.assign(hoverBox.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    hoverBox.querySelector('.tag').textContent = el.tagName.toLowerCase() + (el.id ? '#' + el.id : el.classList[0] ? '.' + el.classList[0] : '');
    hoverBox.hidden = false;
  }
  const isOurs = e => e.composedPath().includes(host);

  document.addEventListener('pointermove', e => {
    if (!S.mode || isOurs(e)) { if (S.mode) hoverBox.hidden = true; return; }
    if (e.target && e.target.nodeType === 1) showHover(e.target);
  }, true);

  ['pointerdown', 'mousedown', 'mouseup', 'pointerup'].forEach(type =>
    document.addEventListener(type, e => { if (S.mode && !isOurs(e)) { e.preventDefault(); e.stopPropagation(); } }, true));

  document.addEventListener('click', e => {
    if (!S.mode || isOurs(e)) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    const el = e.target;
    if (!el || el.nodeType !== 1) return;
    const r = el.getBoundingClientRect();
    const clamp = v => Math.min(1, Math.max(0, v));
    S.draft = {
      el,
      anchor: {
        selector: cssPath(el), tag: el.tagName.toLowerCase(), text: fingerprint(el),
        ox: r.width ? clamp((e.clientX - r.left) / r.width) : 0.5,
        oy: r.height ? clamp((e.clientY - r.top) / r.height) : 0.5,
      },
    };
    exitMode();
    showHover(el);
    openComposer(e.clientX, e.clientY);
  }, true);

  /* ---------------- composer ---------------- */
  function openComposer(x, y) {
    const user = getUser();
    composer.innerHTML = `
      <div class="on">On: <code>${esc(S.draft.anchor.tag)}</code> ${esc(S.draft.anchor.text.slice(0, 40))}</div>
      <fieldset class="kindpick"><legend>Type</legend>
        <label><input type="radio" name="kind" value="bug" checked> Bug</label>
        <label><input type="radio" name="kind" value="improvement"> Improvement</label></fieldset>
      <textarea name="text" placeholder="What needs changing?" aria-label="Comment" required></textarea>
      <div class="whobox">${user ? whoLine(user) : nameField('')}</div>
      <div class="row"><span class="meta">${innerWidth}px wide</span><span class="spacer"></span>
        <button type="button" class="btn small" data-action="cancelcompose">Cancel</button>
        <button type="submit" class="btn small primary">Post</button></div>`;
    composer.hidden = false;
    const w = 300, h = composer.offsetHeight || 200;
    composer.style.left = Math.max(8, Math.min(x + 12, innerWidth - w - 8)) + 'px';
    composer.style.top = Math.max(8, Math.min(y + 12, innerHeight - h - 8)) + 'px';
    composer.querySelector('textarea').focus();
  }
  function whoLine(user) {
    return `<div class="who">Posting as <b>${esc(user)}</b> · <button type="button" class="linkbtn" data-action="changename">Not you?</button></div>`;
  }
  function nameField(v) {
    return `<label class="field">Your name <input type="text" name="name" value="${esc(v)}" placeholder="e.g. Aoife Byrne" autocomplete="name" maxlength="80" required></label>`;
  }
  function closeComposer() { composer.hidden = true; composer.innerHTML = ''; S.draft = null; hoverBox.hidden = true; }

  composer.addEventListener('submit', e => {
    e.preventDefault();
    const text = composer.querySelector('textarea').value.trim();
    const nameEl = composer.querySelector('input[name=name]');
    if (!text || !S.draft) return composer.querySelector('textarea').focus();
    if (nameEl) { if (!nameEl.value.trim()) return nameEl.focus(); setUser(nameEl.value.trim()); }
    const kindEl = composer.querySelector('input[name=kind]:checked');
    const kind = kindEl && kindEl.value === 'improvement' ? 'improvement' : 'bug';
    const btn = composer.querySelector('[type=submit]');
    btn.disabled = true; btn.textContent = 'Posting…';
    Store.create({
      page: { path: pagePath(), url: cleanUrl(), title: document.title },
      text, kind, author: getUser(), anchor: S.draft.anchor, env: env(), errors: errors.slice(-10),
    }).then(issue => {
      closeComposer();
      S.pulseId = issue.id;
      setTimeout(() => { S.pulseId = null; schedule(); }, 2200);
      put(issue);
    }).catch(err => {
      btn.disabled = false; btn.textContent = 'Post';
      toast("Couldn't post: " + err.message);
    });
  });

  /* ---------------- panel ---------------- */
  function whereNote(id) {
    const w = S.where[id];
    const it = S.issues.find(x => x.id === id);
    if (w === 'hidden') return `Not visible at this width — logged at ${it.env.vw}px`;
    if (w === 'missing') return 'The element this was pinned to is no longer on the page';
    if (w === 'changed') return 'The content of this element has changed since it was pinned';
    return '';
  }

  function listHTML() {
    const counts = {
      active: S.issues.filter(x => !CLOSED.includes(x.status)).length,
      closed: S.issues.filter(x => CLOSED.includes(x.status)).length,
      all: S.issues.length,
    };
    const items = S.issues.filter(matchesFilter);
    const tab = (v, label) => `<button type="button" data-action="filter" data-v="${v}" class="${S.filter === v ? 'on' : ''}" aria-pressed="${S.filter === v}">${label} ${counts[v]}</button>`;
    return `
      <header class="ph"><div class="title"><strong>Feedback</strong><span class="sub">${esc(document.title)}</span></div>
        <button type="button" class="icon" data-action="close" aria-label="Close panel">×</button></header>
      <div class="tools"><button type="button" class="btn small primary" data-action="add">＋ Add comment</button>
        <label><input type="checkbox" data-action="togglepins" ${S.showPins ? 'checked' : ''}> Show pins</label></div>
      <div class="tabs">${tab('active', 'Active')}${tab('closed', 'Done')}${tab('all', 'All')}</div>
      <div class="scroll">${items.length ? `<ul class="items">${items.map(it => {
        const note = whereNote(it.id);
        const replies = it.activity.filter(a => a.type === 'reply').length;
        return `<li><button type="button" class="item" data-action="open" data-id="${it.id}">
          <span class="num s-${it.status}">${it.n}</span>
          <span class="body"><span class="txt">${esc(it.text)}</span>
            <span class="meta"><span class="chip s-${it.status}">${statusLabel(it.status)}</span> <span class="kind">${kindLabel(it.kind)}</span> · ${esc(it.author)} · ${ago(it.createdAt)} · ${it.env.vw}px${replies ? ` · ${replies} repl${replies > 1 ? 'ies' : 'y'}` : ''}</span>
            ${note ? `<span class="warn">${esc(note)}</span>` : ''}</span></button></li>`;
      }).join('')}</ul>` : `<div class="empty">${S.issues.length ? 'Nothing in this view.' : 'No comments on this page yet.<br>Press <b>＋ Add comment</b>, then click anything.'}</div>`}</div>
      <footer class="pf"><span class="meta">${getUser() ? 'You: ' + esc(getUser()) : ''}</span>${DASHBOARD ? `<a href="${esc(DASHBOARD)}" target="_blank" rel="noopener">Open board ↗</a>` : ''}</footer>`;
  }

  function activityHTML(a) {
    const head = `<b>${esc(a.by)}</b>`;
    const when = `<span class="when"> · ${ago(a.at)}</span>`;
    if (a.type === 'created') return `<li>${head} reported this${when}</li>`;
    if (a.type === 'status') return `<li>${head} moved it from <span class="chip s-${a.from}">${statusLabel(a.from)}</span> to <span class="chip s-${a.to}">${statusLabel(a.to)}</span>${when}</li>`;
    if (a.type === 'reply') return `<li>${head}${when}<div class="bubble">${esc(a.text)}</div></li>`;
    return '';
  }

  function detailHTML(it) {
    const note = whereNote(it.id);
    const e = it.env;
    return `
      <header class="ph"><button type="button" class="icon" data-action="back" aria-label="Back to list">←</button>
        <div class="title"><strong>Snag ${it.n}</strong><span class="sub">${esc(it.page.title)}</span></div>
        <button type="button" class="icon" data-action="close" aria-label="Close panel">×</button></header>
      <div class="scroll"><div class="detail">
        <div class="statusrow"><span class="num s-${it.status}">${it.n}</span>
          <span class="chip s-${it.status}">${statusLabel(it.status)}</span>
          <span class="kind">${kindLabel(it.kind)}</span>
          <span class="statuschip">· updated ${ago(it.updatedAt)}</span></div>
        ${it.status === 'review' ? `<div class="review">Is this fixed now?
          <div class="row" style="justify-content:flex-start"><button type="button" class="btn small primary" data-action="confirm">✓ Looks fixed</button>
          <button type="button" class="btn small" data-action="reopen">✗ Still an issue</button></div></div>` : ''}
        ${note ? `<div class="warn">${esc(note)}</div>` : ''}
        <p class="text">${esc(it.text)}</p>
        <div class="by">Reported by <b>${esc(it.author)}</b> · ${ago(it.createdAt)}</div>
        <dl>
          <dt>Screen</dt><dd>${e.vw} × ${e.vh}${e.dpr > 1 ? ' @' + e.dpr + 'x' : ''}${e.vw !== innerWidth ? ` · <button type="button" class="linkbtn" data-action="openwidth">Open at ${e.vw}px ↗</button>` : ''}</dd>
          <dt>Browser</dt><dd>${esc(e.browser)} · ${esc(e.os)}</dd>
          <dt>Element</dt><dd><code>${esc(it.anchor.selector)}</code></dd>
        </dl>
        ${it.errors && it.errors.length ? `<details><summary>${it.errors.length} console error${it.errors.length > 1 ? 's' : ''} at the time</summary><ul>${it.errors.map(x => `<li>${esc(x.msg)}</li>`).join('')}</ul></details>` : ''}
        <h4>Activity</h4>
        <ol class="tl">${it.activity.map(activityHTML).join('')}</ol>
      </div></div>
      <form class="reply" data-action="reply"><textarea name="reply" placeholder="Reply…" aria-label="Reply"></textarea>
        <div class="row"><button type="submit" class="btn small primary">Reply</button></div></form>`;
  }

  function renderPanel() {
    const count = S.issues.filter(x => !CLOSED.includes(x.status)).length;
    bar.querySelector('.count').textContent = count;
    if (!S.panelOpen) { panel.hidden = true; bar.hidden = false; return; }
    const ta = panel.querySelector('textarea');
    const draft = ta ? ta.value : '';
    const hadFocus = ta && root.activeElement === ta;
    const scroller = panel.querySelector('.scroll');
    const scrollTop = scroller ? scroller.scrollTop : 0;
    const it = S.activeId && S.issues.find(x => x.id === S.activeId);
    if (S.activeId && !it) S.activeId = null;
    panel.innerHTML = it ? detailHTML(it) : listHTML();
    panel.hidden = false;
    bar.hidden = true;
    const nta = panel.querySelector('textarea');
    if (nta && draft) nta.value = draft;
    if (nta && hadFocus) nta.focus();
    const ns = panel.querySelector('.scroll');
    if (ns) ns.scrollTop = scrollTop;
  }

  function openIssue(id, scroll) {
    S.panelOpen = true;
    S.activeId = id;
    renderPanel();
    const t = layout();
    if (scroll && t) {
      const hr = host.getBoundingClientRect();
      const docY = t.py + hr.top + scrollY;
      window.scrollTo({ top: Math.max(0, docY - innerHeight / 3), behavior: 'smooth' });
    }
  }

  function act(id, action) {
    return Store.act(id, Object.assign({ by: who() }, action))
      .then(put)
      .catch(err => { toast("Couldn't save: " + err.message); throw err; });
  }
  // Clients can only confirm or reopen something the studio marked "Ready for review".
  const setStatus = (id, to) => act(id, { type: 'status', to }).catch(() => {});

  /* ---------------- events ---------------- */
  root.addEventListener('click', e => {
    const t = e.target.closest('[data-action]');
    if (!t) return;
    const a = t.dataset.action;
    if (a === 'add') { S.panelOpen && innerWidth <= 520 && (S.panelOpen = false, renderPanel()); enterMode(); }
    else if (a === 'cancelmode') exitMode();
    else if (a === 'changename') {
      const box = composer.querySelector('.whobox');
      box.innerHTML = nameField(getUser());
      const inp = box.querySelector('input'); inp.focus(); inp.select();
      composer.style.top = Math.max(8, Math.min(parseFloat(composer.style.top) || 8, innerHeight - composer.offsetHeight - 8)) + 'px';
    }
    else if (a === 'turnoff') {
      try { localStorage.removeItem(OFF_KEY); } catch (err) { /* ignore */ }
      const u = new URL(location.href);
      u.searchParams.delete('feedback'); u.searchParams.delete('snag');
      location.replace(u.href);
    }
    else if (a === 'cancelcompose') closeComposer();
    else if (a === 'list') { S.panelOpen = true; S.activeId = null; renderPanel(); layout(); }
    else if (a === 'close') { S.panelOpen = false; S.activeId = null; renderPanel(); layout(); }
    else if (a === 'back') { S.activeId = null; renderPanel(); layout(); }
    else if (a === 'filter') { S.filter = t.dataset.v; renderPanel(); layout(); }
    else if (a === 'togglepins') { S.showPins = t.checked; layout(); }
    else if (a === 'open') openIssue(t.dataset.id, !t.classList.contains('pin'));
    else if (a === 'confirm') setStatus(S.activeId, 'resolved');
    else if (a === 'reopen') setStatus(S.activeId, 'open');
    else if (a === 'openwidth') {
      const it = S.issues.find(x => x.id === S.activeId);
      const u = new URL(it.page.url); u.searchParams.set('snag', it.id);
      window.open(u.href, 'snaglist-' + it.env.vw, `width=${it.env.vw},height=${Math.min(it.env.vh, screen.availHeight)}`);
    }
  });
  root.addEventListener('submit', e => {
    if (e.target.dataset.action !== 'reply') return;
    e.preventDefault();
    const ta = e.target.querySelector('textarea');
    const text = ta.value.trim();
    if (!text || !S.activeId) return;
    const btn = e.target.querySelector('[type=submit]');
    btn.disabled = true;
    act(S.activeId, { type: 'reply', text })
      .then(() => { const t = panel.querySelector('textarea'); if (t) t.value = ''; })
      .catch(() => {})
      .finally(() => { const b = panel.querySelector('.reply [type=submit]'); if (b) b.disabled = false; });
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!composer.hidden) closeComposer();
    else if (S.mode) exitMode();
    else if (S.panelOpen) { S.panelOpen = false; S.activeId = null; renderPanel(); layout(); }
  });
  // Pick up changes from the studio / other people: poll the API while the tab is visible.
  // (Local mode: another tab writing localStorage fires a storage event instead.)
  window.addEventListener('storage', e => { if (!Store.remote && e.key === KEY) refresh(); });
  if (Store.remote) {
    setInterval(() => { if (!document.hidden && !S.mode && composer.hidden) refresh(); }, 20000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }

  async function refresh() { await load(); S.whereSig = ''; renderPanel(); layout(); }
  // Hash-routed sites: a new #page is a new page, so drop drafts and load its pins.
  if (HASH_ROUTES) addEventListener('hashchange', () => {
    if (!composer.hidden) closeComposer();
    if (S.mode) exitMode();
    S.activeId = null; S.issues = []; S.whereSig = ''; renderPanel(); layout();
    setTimeout(refresh, 0);
  });

  /* ---------------- boot ---------------- */
  function boot() {
    const pick = document.createElement('style');
    pick.textContent = 'html.snaglist-picking,html.snaglist-picking *{cursor:crosshair!important}';
    document.head.appendChild(pick);
    document.body.appendChild(host);
    renderPanel();
    refresh().then(() => {
      const deep = new URL(location.href).searchParams.get('snag');
      if (deep && S.issues.some(x => x.id === deep)) setTimeout(() => openIssue(deep, true), 300);
    });
    addEventListener('resize', schedule);
    addEventListener('load', schedule);
    new ResizeObserver(schedule).observe(document.body);
    new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

  window.Snaglist = { Store, STATUSES, refresh };
})();
