// Shared browser helpers: DOM builder, API client, clock (server-synced, clinic time zone), icons, toasts, live updates.
const SVG = 'http://www.w3.org/2000/svg';

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export function mount(root, ...kids) { root.replaceChildren(); add(root, kids); }

/* ---------- icons (static, trusted markup) ---------- */
const P = {
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/><path d="M10 19.5v-5h4v5"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  ticket: '<path d="M4 8.5A2.5 2.5 0 0 0 4 13.5V16a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 16v-2.5a2.5 2.5 0 0 1 0-5V6.5A1.5 1.5 0 0 0 18.5 5h-13A1.5 1.5 0 0 0 4 6.5Z"/><path d="M14.5 5v2.5M14.5 11v2M14.5 16.5V19" stroke-dasharray="0"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15Z"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/>',
  user: '<circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5c.8-4 3.7-6 7.5-6s6.7 2 7.5 6"/>',
  scan: '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>',
  qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2.5v2.5H14zM19.5 14v2M14 19.5h2.5M19.5 19.5V20"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', users: '<circle cx="9" cy="8.5" r="3.3"/><path d="M2.8 19.5c.6-3.4 3-5.2 6.2-5.2s5.6 1.8 6.2 5.2"/><path d="M16 5.6a3.3 3.3 0 0 1 0 5.8M18.2 14.6c1.8.7 2.8 2.3 3.2 4.9"/>',
  pause: '<rect x="6.5" y="5" width="3.6" height="14" rx="1"/><rect x="13.9" y="5" width="3.6" height="14" rx="1"/>', play: '<path d="M8 5.5v13l11-6.5Z"/>',
  steth: '<path d="M6 3.5v6a4 4 0 0 0 8 0v-6"/><path d="M10 13.5v1.5a4.5 4.5 0 0 0 9 0v-1.5"/><circle cx="19" cy="11.5" r="2"/>',
  phone: '<path d="M6.5 4h3l1.5 4-2 1.3a11 11 0 0 0 5.7 5.7l1.3-2 4 1.5v3A2 2 0 0 1 18 19.5 14.5 14.5 0 0 1 4.5 6 2 2 0 0 1 6.5 4Z"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.4 5.2 3.4 8.5s-1 6.1-3.4 8.5c-2.4-2.4-3.4-5.2-3.4-8.5S9.6 5.9 12 3.5Z"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>', back: '<path d="M19 12H5M11 6l-6 6 6 6"/>', chev: '<path d="m9 6 6 6-6 6"/>',
  alert: '<path d="M12 4 2.8 19.5h18.4Z"/><path d="M12 10v4.5M12 17.4v.1"/>', info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.1"/>',
  print: '<path d="M7 9V4h10v5M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2"/><rect x="7" y="14" width="10" height="6" rx="1"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M5.6 18.4l1.7-1.7M16.7 7.3l1.7-1.7"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', out: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9"/>',
  star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8Z"/>',
  send: '<path d="M21 3 10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5Z"/>', mail: '<rect x="3" y="5.5" width="18" height="13" rx="3"/><path d="m4 8 8 5.5L20 8"/>',
  wa: '<path d="M4 20l1.3-4.2A8 8 0 1 1 8.4 18.8Z"/><path d="M9 9.5c.2 2.3 2.5 4.8 5 5.5l1.4-1.3-1.8-1-.8.8c-.9-.4-1.9-1.4-2.3-2.3l.8-.8-1-1.8Z"/>',
  sms: '<path d="M4 5.5h16a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1H9l-5 3.5V6.5a1 1 0 0 1 1-1Z"/>', door: '<path d="M6 20.5V4.5h8.5v16M3.5 20.5h17"/><path d="M11.5 12v.1"/>',
  bolt: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6Z"/>', run: '<circle cx="14" cy="5" r="2"/><path d="m8 21 3-6 3 2 1.5 4M7 12l3.5-3.5 3 1.5 3 3 3 .5M10.5 8.5 8 10"/>', cross: '<path d="M10 4h4v6h6v4h-6v6h-4v-6H4v-4h6Z"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>', copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>', trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/>',
  fast: '<path d="m4 6 7 6-7 6ZM13 6l7 6-7 6Z"/>', tv: '<rect x="3" y="4.5" width="18" height="12.5" rx="2.5"/><path d="M8 20.5h8M12 17v3.5"/>', msg: '<path d="M4 5.5h16v11H11l-4.5 3.5V16.5H4Z"/>',
};
export function icon(name, size = 20, cls = '') {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('class', ('i ' + cls).trim()); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = P[name] || P.info;
  return s;
}
export function logo(size = 38) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 40 40'); s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('class', 'logo'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#14b8a6"/><stop offset="1" stop-color="#0a5f58"/></linearGradient></defs><rect width="40" height="40" rx="13" fill="url(#lg)"/><path d="M20 9v22M9 20h22" stroke="#fff" stroke-opacity=".32" stroke-width="5" stroke-linecap="round"/><path d="M7.5 21h6.5l2.2-6 3.6 11.5 3-8.5 1.6 3H32.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>';
  return s;
}
export function ecg(cls = '') {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 220 44'); s.setAttribute('class', ('ecg ' + cls).trim()); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<path d="M0 24h62l8-3 6 3 8-17 9 33 8-16 5 0h114"/>';
  return s;
}

/* ---------- clock: server-synced, clinic time zone ---------- */
let tzOff = 300, skew = 0;
export function setClock(cfg) { if (!cfg) return; tzOff = cfg.tz_offset_min ?? tzOff; skew = (cfg.now ?? Date.now()) - Date.now(); }
export const nowMs = () => Date.now() + skew;
const pad = (n) => String(n).padStart(2, '0');
export const local = (ms) => new Date(ms + tzOff * 60000);
export function fmtTime(ms) { const d = local(ms); let hh = d.getUTCHours(); const ap = hh >= 12 ? 'PM' : 'AM'; hh = hh % 12 || 12; return `\u2066${hh}:${pad(d.getUTCMinutes())} ${ap}\u2069`; }
export const dateKey = (ms) => local(ms).toISOString().slice(0, 10);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDay(ms, t = (k) => k) {
  const k = dateKey(ms), today = dateKey(nowMs());
  if (k === today) return t('today'); if (k === dateKey(nowMs() + 86400000)) return t('tomorrow');
  const d = local(ms); return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONS[d.getUTCMonth()]}`;
}
export const fmtDateLong = (ms) => { const d = local(ms); return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
export const mmss = (s) => `${Math.floor(Math.max(0, s) / 60)}:${pad(Math.max(0, s) % 60)}`;
export function mins(m, t = (k) => k) { if (m == null) return '-'; if (m < 1) return t('under_min'); if (m < 60) return `${m} ${t('min')}`; return `${Math.floor(m / 60)}h ${m % 60 ? pad(m % 60) + 'm' : ''}`.trim(); }

/* ---------- API ---------- */
export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try { res = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); }
  catch { const e = new Error('No connection. Please check your internet and try again.'); e.code = 'OFFLINE'; throw e; }
  let data = null; try { data = await res.json(); } catch { /* not json */ }
  if (data && data.now) setClock({ now: data.now });
  if (!res.ok) { const e = new Error(data?.error?.message || 'Something went wrong'); e.code = data?.error?.code; e.status = res.status; e.info = data?.error; throw e; }
  return data;
}

/* ---------- toasts + sound + notifications ---------- */
let toastBox;
export function toast(msg, { kind = 'info', title = '', ms = 4200 } = {}) {
  if (!toastBox) { toastBox = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastBox); }
  const el = h('div', { class: 'toast ' + kind }, icon(kind === 'err' ? 'alert' : kind === 'ok' ? 'check' : 'bell', 20), h('div', {}, title && h('b', {}, title), h('span', {}, msg)));
  toastBox.append(el); setTimeout(() => el.remove(), ms); el.addEventListener('click', () => el.remove());
}
let actx;
export function chime() {
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const t0 = actx.currentTime;
    [[784, 0], [1046, .16], [1318, .32]].forEach(([f, d]) => { const o = actx.createOscillator(), g = actx.createGain(); o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.22, t0 + d + .02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + .5); o.start(t0 + d); o.stop(t0 + d + .55); });
  } catch { /* audio not allowed yet */ }
}
export function systemNotify(title, body) {
  try { if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, icon: '/icon.svg', tag: 'turnalert' }); } catch { /* ignore */ }
  try { navigator.vibrate?.([180, 80, 180]); } catch { /* ignore */ }
}
export async function askNotifyPermission() { try { if ('Notification' in window && Notification.permission === 'default') return await Notification.requestPermission(); } catch { /* ignore */ } return null; }

/* ---------- live updates: SSE + safety-net polling ---------- */
export function live(url, { onUpdate, onNotify, poll = 20000 } = {}) {
  let es, timer, closed = false;
  const open = () => {
    if (closed) return; es = new EventSource(url);
    es.addEventListener('update', (e) => onUpdate?.(JSON.parse(e.data)));
    es.addEventListener('notify', (e) => onNotify?.(JSON.parse(e.data)));
    es.onerror = () => { es.close(); setTimeout(open, 3000); };
  };
  open();
  if (poll) timer = setInterval(() => onUpdate?.({ poll: true }), poll);
  return () => { closed = true; es?.close(); clearInterval(timer); };
}
export function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export function initials(name) { return String(name || '?').replace(/^(Dr\.?|Mr\.?|Mrs\.?|Ms\.?)\s+/i, '').split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() || '').join(''); }
export const hue = (id) => { const c = [['#0d9488', '#0a5f58'], ['#2f7cb8', '#1b4f7d'], ['#7c5cc4', '#4b3490'], ['#d9772b', '#9c4b10'], ['#c24b72', '#8a2a4d'], ['#3a8f4b', '#1f5c2c']]; return c[Math.abs(id) % c.length]; };
export function avatar(name, id, size) { const [a, b] = hue(id); return h('div', { class: 'avatar', style: { '--c1': a, '--c2': b, ...(size ? { width: size + 'px', height: size + 'px' } : {}) } }, initials(name)); }
