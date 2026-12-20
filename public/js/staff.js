// TurnAlert staff console: reception desk, doctor view and admin tools.
import { h, $, $$, mount, icon, logo, ecg, api, setClock, nowMs, fmtTime, fmtDay, fmtDateLong, dateKey, mmss, toast, chime, live, debounce, avatar } from './lib.js';

let SLOTS = [], SEEN = {}, CFG = {}, ME = null, view = 'desk', sid = null, STATE = null, SESS = [], stopLive = null, ticker = null;
const root = $('#root');
const ROLE_NAV = {
  reception: [['desk', 'Live desk', 'users']],
  doctor: [['desk', 'My clinic', 'steth']],
  admin: [['desk', 'Live desk', 'users'], ['clinic', 'Doctors & schedule', 'cal'], ['team', 'Team', 'user'], ['settings', 'Rules & settings', 'gear'], ['reports', 'Reports', 'chart'], ['outbox', 'Message outbox', 'send'], ['log', 'Activity log', 'list']],
};
const STATUS = { booked: ['Booked', ''], checked_in: ['Here', 'ok'], called: ['In consultation', 'brand'], completed: ['Done', 'ok'], cancelled: ['Cancelled', 'coral'], expired: ['Missed', 'coral'] };

/* ---------- small helpers ---------- */
const err = (e) => toast(e.message || 'Something went wrong', { kind: 'err' });
async function run(fn, ok) { try { const r = await fn(); if (ok) toast(ok, { kind: 'ok' }); return r; } catch (e) { err(e); return null; } }
function ask(title, msg, okLabel = 'Confirm', danger = false) {
  return new Promise((res) => {
    const close = (v) => { bg.remove(); res(v); };
    const bg = h('div', { class: 'sheet-bg', onclick: (e) => e.target === bg && close(false) },
      h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, h('h3', {}, title), h('p', { class: 'ink2', style: { margin: '8px 0 18px' } }, msg),
        h('div', { class: 'row', style: { justifyContent: 'flex-end', gap: '8px' } }, h('button', { class: 'btn ghost', onclick: () => close(false) }, 'Cancel'), h('button', { class: 'btn' + (danger ? ' danger' : ''), onclick: () => close(true) }, okLabel))));
    document.body.append(bg);
  });
}
function modal(title, body) {
  const bg = h('div', { class: 'sheet-bg', onclick: (e) => e.target === bg && close() });
  const close = () => { bg.remove(); bg.onclose?.(); };
  bg.append(h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'row', style: { marginBottom: '12px' } }, h('h3', { class: 'grow' }, title), h('button', { class: 'iconbtn', 'aria-label': 'Close', onclick: close }, icon('x', 18))), body(close, bg)));
  document.body.append(bg); return bg;
}
const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint && h('div', { class: 'hint' }, hint));
const inp = (o = {}) => h('input', { class: 'input', ...o });
const chip = (txt, kind = '') => h('span', { class: 'chip ' + kind }, txt);

/* ---------- boot ---------- */
async function boot() {
  try { CFG = await api('/api/config'); setClock(CFG); } catch (e) { return mount(root, h('div', { class: 'login-wrap' }, h('div', { class: 'card' }, h('b', {}, 'Cannot reach the server.'), h('p', { class: 'muted' }, e.message)))); }
  try { ME = (await api('/api/me')).user; } catch { ME = null; }
  if (ME && !ROLE_NAV[ME.role]) ME = null;
  if (!ME) return loginView();
  shell();
}
function loginView(msg) {
  const phone = inp({ type: 'tel', inputmode: 'tel', autocomplete: 'username', placeholder: '0300 1234567', required: true });
  const pass = inp({ type: 'password', autocomplete: 'current-password', placeholder: 'Password', required: true });
  const e = h('div', { class: 'err-text', role: 'alert' }, msg || '');
  const btn = h('button', { class: 'btn hero', type: 'submit' }, 'Sign in');
  const form = h('form', { class: 'card login-card stack', onsubmit: async (ev) => {
    ev.preventDefault(); btn.disabled = true; e.textContent = '';
    try { const r = await api('/api/auth/login', { method: 'POST', body: { phone: phone.value, password: pass.value } });
      if (!ROLE_NAV[r.user.role]) { await api('/api/auth/logout', { method: 'POST', body: {} }); throw new Error('This is the staff console. Patients please use the TurnAlert app.'); }
      ME = r.user; shell(); } catch (x) { e.textContent = x.message; btn.disabled = false; } } },
    h('div', { class: 'row' }, logo(44), h('div', {}, h('h2', {}, 'Staff console'), h('small', { class: 'muted' }, CFG.clinic_name))),
    field('Phone number', phone), field('Password', pass), e, btn);
  mount(root, h('div', { class: 'login-wrap' }, form)); phone.focus();
}

/* ---------- shell + router ---------- */
function shell() {
  const nav = ROLE_NAV[ME.role];
  const links = () => nav.map(([k, l, ic]) => h('a', { class: 'nv' + (k === view ? ' on' : ''), href: '#/' + k }, icon(ic, 19), l));
  const side = h('aside', { class: 'side' }, h('div', { class: 'brand' }, logo(38), h('div', {}, h('b', {}, 'TurnAlert'), h('small', {}, CFG.clinic_name))), h('nav', { id: 'sidelinks' }, ...links()),
    h('div', { class: 'sp' }), h('a', { class: 'nv', href: '/slip', target: '_blank', rel: 'noopener', style: { display: ME.role === 'doctor' ? 'none' : '' } }, icon('print', 19), 'Print token slip'),
    h('div', { class: 'me' }, h('b', {}, ME.name), h('small', {}, ME.role), h('button', { class: 'btn sm', onclick: async () => { await run(() => api('/api/auth/logout', { method: 'POST', body: {} })); location.reload(); } }, icon('out', 16), 'Sign out')));
  const mnav = h('nav', { class: 'mnav', id: 'mnav' }, ...nav.map(([k, l]) => h('a', { href: '#/' + k, class: k === view ? 'on' : '' }, l)), h('a', { href: '#', onclick: async (e) => { e.preventDefault(); await run(() => api('/api/auth/logout', { method: 'POST', body: {} })); location.reload(); } }, 'Sign out'));
  const main = h('main', { class: 'main', id: 'main' });
  mount(root, h('div', { class: 'shell' }, side, h('div', { style: { minWidth: 0 } }, mnav, main)));
  window.addEventListener('hashchange', route); route();
  stopLive?.(); stopLive = live('/api/stream', { onUpdate: debounce(() => { if (view === 'desk') loadDesk(false); }, 300), poll: 15000 });
  clearInterval(ticker); ticker = setInterval(tick, 1000);
}
function route() {
  const k = (location.hash.replace(/^#\//, '') || 'desk').split('?')[0];
  view = ROLE_NAV[ME.role].some(x => x[0] === k) ? k : 'desk';
  $$('#sidelinks a, #mnav a').forEach((a, i) => { const target = (a.getAttribute('href') || '').replace('#/', ''); a.classList.toggle('on', target === view); });
  const main = $('#main'); mount(main, h('div', { style: { padding: '40px', textAlign: 'center' } }, h('span', { class: 'spin' })));
  ({ desk: loadDesk, clinic: clinicView, team: teamView, settings: settingsView, reports: reportsView, outbox: outboxView, log: logView })[view](true);
}
function head(title, ...extra) { return h('div', { class: 'mhead' }, h('h1', {}, title), ...extra, h('div', { class: 'clockbox tnum', id: 'clock' }, fmtTime(nowMs()))); }
function tick() {
  const c = $('#clock'); if (c) c.textContent = fmtTime(nowMs());
  $$('[data-until]').forEach(el => { const s = Math.max(0, Math.round((+el.dataset.until - nowMs()) / 1000)); el.textContent = mmss(s); });
  $$('[data-qr-until]').forEach(el => { const s = Math.max(0, Math.round((+el.dataset.qrUntil - nowMs()) / 1000)); el.textContent = s + 's'; if (s <= 0 && !qrBusy) refreshQr(); });
  const f = $('#qrfill'); if (f) { const left = Math.max(0, (+f.dataset.until - nowMs()) / 1000); f.style.width = (left / QR_WIN * 100) + '%'; }
}

/* ---------- LIVE DESK ---------- */
let QR = null, QR_WIN = 30, qrBusy = false;
async function loadDesk(first) {
  const main = $('#main'); if (!main) return;
  try {
    const r = await api('/api/staff/sessions'); SESS = r.sessions;
    if (!SESS.find(s => s.id === sid)) sid = (SESS.find(s => s.status === 'live') || SESS.find(s => s.status === 'paused') || SESS[0])?.id ?? null;
    STATE = sid ? await api('/api/staff/sessions/' + sid) : null;
    SLOTS = sid ? (await api(`/api/staff/sessions/${sid}/slots`)).slots : [];
    if (STATE) { const ids = [...STATE.queue, ...(STATE.now_serving ? [STATE.now_serving] : [])]; const prev = SEEN[sid];
      if (prev && !first) ids.filter(x => !prev.has(x.id) && x.status === 'booked' && x.source !== 'walkin').forEach(x => { toast(`#${x.token_no} ${x.name} at ${fmtTime(x.slot_time)}`, { kind: 'ok', title: 'New booking' }); chime(); });
      SEEN[sid] = new Set(ids.map(x => x.id)); }
    if (first || !$('#deskbody')) QR = null;
    renderDesk();
    if (!QR && STATE && ME.role !== 'doctor') refreshQr();
  } catch (e) { if (e.status === 401) return loginView('Your session expired. Please sign in again.'); mount(main, h('div', { class: 'panel' }, h('b', {}, 'Could not load the desk. '), e.message)); }
}
async function refreshQr() {
  qrBusy = true;
  try { QR = await api('/api/staff/qr'); QR_WIN = QR.window; const box = $('#qrbox'); if (box) fillQr(box); } catch { /* retry next tick */ } finally { setTimeout(() => { qrBusy = false; }, 1500); }
}
function fillQr(box) {
  if (!QR) return; const until = nowMs() + QR.expires_in * 1000;
  box.innerHTML = QR.svg; const s = $('svg', box); if (s) s.setAttribute('role', 'img'), s.setAttribute('aria-label', 'Clinic check-in QR code');
  box.append(h('div', { class: 'bar' }, h('i', { id: 'qrfill', 'data-until': until, style: { width: '100%' } })), h('small', { class: 'muted' }, 'Changes in ', h('b', { class: 'tnum', 'data-qr-until': until }, QR.expires_in + 's')));
}
const act = (path, body = {}, ok) => run(async () => { const r = await api(path, { method: 'POST', body }); if (r.session) STATE = r; await loadDesk(false); return r; }, ok);

function renderDesk() {
  const main = $('#main'); const S = STATE; const demoOn = CFG.demo;
  const tabs = h('div', { class: 'sesstabs' }, SESS.map(s => h('button', { class: s.id === sid ? 'on' : '', onclick: () => { sid = s.id; QR = null; loadDesk(true); } },
    avatar(s.doctor, s.id, 38), h('div', {}, h('b', {}, s.doctor), h('small', {}, `${fmtTime(s.start_ms)} – ${fmtTime(s.end_ms)} · ${s.status}`)))));
  const demo = demoOn && ME.role === 'admin' ? h('div', { class: 'demobar' }, icon('fast', 18), 'Demo time machine:',
    [5, 10, 30].map(m => h('button', { class: 'btn xs', onclick: () => run(async () => { await api('/api/admin/demo/advance', { method: 'POST', body: { minutes: m } }); await loadDesk(false); }, `Clock moved forward ${m} min`) }, `+${m} min`)),
    h('button', { class: 'btn xs', onclick: () => run(async () => { await api('/api/admin/demo/reset-clock', { method: 'POST', body: {} }); await loadDesk(false); }, 'Clock reset') }, 'Reset'),
    h('span', { style: { fontWeight: 500 } }, 'Skips ahead so you can show no-shows and push-backs without waiting.')) : null;
  const top = head(ME.role === 'doctor' ? 'My clinic' : 'Live desk');
  if (!S) return mount(main, top, tabs, demo, h('div', { class: 'panel empty' }, icon('cal', 40), h('p', {}, 'No clinic sessions today.'), ME.role === 'admin' && h('a', { class: 'btn soft sm', href: '#/clinic' }, 'Add a schedule')));
  const s = S.session, ns = S.now_serving, q = S.queue, C = S.counts;
  const nowBox = h('div', { class: 'now' },
    h('div', {}, h('small', {}, 'Now serving'), h('div', { class: 'big' }, ns ? '#' + ns.token_no : '–')),
    h('div', {}, ns ? [h('b', { style: { fontSize: '20px' } }, ns.name), h('div', { style: { opacity: .85 } }, `${ns.phone || 'No phone'} · since ${fmtTime(ns.called_at)}`)] : h('div', { style: { opacity: .85 } }, s.status === 'live' ? 'Doctor is free. Call the next patient.' : s.status === 'paused' ? 'Session is paused.' : s.status === 'scheduled' ? 'Session has not started.' : 'Session closed.')),
    h('div', { class: 'btns' },
      ns && h('button', { class: 'btn w', onclick: () => act(`/api/staff/appointments/${ns.id}/complete`, {}, 'Marked done') }, icon('check', 18), 'Done'),
      s.status === 'live' && h('button', { class: 'btn ' + (ns ? 'o' : 'w'), disabled: !q.length, onclick: () => act(`/api/staff/sessions/${s.id}/call-next`, {}, 'Next patient called') }, icon('bolt', 18), ns ? 'Done & call next' : 'Call next', null)));
  // "Done & call next" = complete then call next
  if (ns && s.status === 'live') { const b = $$('button', nowBox).pop(); b.onclick = async () => { const r = await run(() => api(`/api/staff/appointments/${ns.id}/complete`, { method: 'POST', body: {} })); if (r && q.length) await run(() => api(`/api/staff/sessions/${s.id}/call-next`, { method: 'POST', body: {} })); loadDesk(false); }; b.disabled = !q.length; }
  const kpis = h('div', { class: 'statrow' }, [['Total tokens', C.slots_total], ['Booked', C.slots_total - C.slots_free], ['Free', C.slots_free], ['Waiting', C.waiting], ['Done', C.completed], ['Waitlist', S.waitlist], ['Avg consult', s.avg_consult_min + 'm'], ['Delay', s.delay_minutes ? s.delay_minutes + 'm' : 'None']].map(([l, v]) => h('div', { class: 'kpi' }, h('b', {}, v), h('span', {}, l))));
  const ctl = h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', marginBottom: '14px' } },
    chip(s.status.toUpperCase(), s.status === 'live' ? 'ok' : s.status === 'paused' ? 'amber' : s.status === 'closed' ? 'coral' : ''),
    s.status === 'scheduled' && h('button', { class: 'btn sm', onclick: () => act(`/api/staff/sessions/${s.id}/start`, {}, 'Session started') }, icon('play', 16), 'Start session'),
    s.status === 'live' && h('button', { class: 'btn sm amber', onclick: () => act(`/api/staff/sessions/${s.id}/pause`, {}, 'Session paused') }, icon('pause', 16), 'Pause'),
    s.status === 'paused' && h('button', { class: 'btn sm', onclick: () => act(`/api/staff/sessions/${s.id}/resume`, {}, 'Session resumed') }, icon('play', 16), 'Resume'),
    s.status !== 'closed' && h('button', { class: 'btn sm ghost', onclick: () => delayDialog(s) }, icon('clock', 16), 'Announce delay'),
    s.status !== 'closed' && h('button', { class: 'btn sm danger', onclick: async () => { if (await ask('Close this session?', 'Everyone still waiting will be marked missed and notified.', 'Close session', true)) act(`/api/staff/sessions/${s.id}/close`, {}, 'Session closed'); } }, icon('door', 16), 'Close'),
    h('span', { class: 'grow' }),
    s.status !== 'closed' && h('button', { class: 'btn sm soft', onclick: () => walkinDialog(S) }, icon('plus', 16), 'Walk-in token'),
    s.status !== 'closed' && h('button', { class: 'btn sm soft', onclick: () => phoneDialog(S) }, icon('phone', 16), 'Book by phone'),
    h('button', { class: 'btn sm soft', onclick: () => scanDialog() }, icon('scan', 16), 'Scan patient QR'));
  const rows = q.map(r => {
    const here = r.status === 'checked_in', due = r.grace_left_s != null;
    const [lab, kind] = STATUS[r.status] || [r.status, ''];
    return h('tr', { class: here ? 'here' : due ? 'due' : '' },
      h('td', {}, h('span', { class: 'tkb' }, r.token_no)),
      h('td', {}, h('b', {}, r.name), h('div', { class: 'muted', style: { fontSize: '12px' } }, r.phone || 'No phone', ' · ', r.source)),
      h('td', { class: 'tnum' }, fmtTime(r.slot_time), r.push_count > 0 && h('div', {}, chip(`pushed ×${r.push_count}`, 'amber')), r.pulled && h('div', {}, chip('pulled up', 'blue'))),
      h('td', {}, chip(lab, kind), r.priority && h('div', {}, chip('★ ' + (r.priority_reason || 'Priority'), 'coral')),
        due && h('div', { class: 'tnum', style: { fontSize: '12px', color: 'var(--amber-d)', fontWeight: 700 } }, 'Grace ', h('span', { 'data-until': nowMs() + r.grace_left_s * 1000 }, mmss(r.grace_left_s)))),
      h('td', { class: 'tnum' }, r.ahead + ' ahead', h('div', { class: 'muted', style: { fontSize: '12px' } }, `~${r.eta_min}m`)),
      h('td', {}, h('div', { class: 'acts' },
        !here && h('button', { class: 'btn xs soft', title: 'Patient arrived at the desk', onclick: () => act(`/api/staff/appointments/${r.id}/arrive`, {}, `#${r.token_no} marked present`) }, 'Arrived'),
        s.status === 'live' && h('button', { class: 'btn xs', onclick: () => act(`/api/staff/appointments/${r.id}/call`, {}, `#${r.token_no} called`) }, 'Call'),
        h('button', { class: 'btn xs ghost', title: 'Move behind the next patients', onclick: () => act(`/api/staff/appointments/${r.id}/pushback`, {}, `#${r.token_no} pushed back`) }, 'Push'),
        h('button', { class: 'btn xs amber', onclick: () => priorityDialog(r) }, '★'),
        h('button', { class: 'btn xs danger', title: 'Missed. Slot is reused', onclick: async () => { if (await ask(`Mark #${r.token_no} as no-show?`, `${r.name} will be marked missed and the slot goes to the next person.`, 'Mark no-show', true)) act(`/api/staff/appointments/${r.id}/noshow`, {}, 'Marked no-show'); } }, 'No-show'),
        h('button', { class: 'btn xs danger', onclick: async () => { if (await ask(`Cancel token #${r.token_no}?`, `${r.name}'s slot will be offered to the waitlist or to patients who asked for an earlier time.`, 'Cancel token', true)) act(`/api/staff/appointments/${r.id}/cancel`, {}, 'Token cancelled'); } }, 'Cancel'))));
  });
  const taken = SLOTS.filter(x => x.state === 'taken').length, freeN = SLOTS.filter(x => x.state === 'free').length, heldN = SLOTS.filter(x => x.state === 'held').length;
  const byTime = new Map([...q, ...(ns ? [ns] : [])].map(x => [x.slot_time, x]));
  const cell = (x) => { const a = byTime.get(x.time);
    if (x.state === 'free') return h('div', { class: 'sb free', title: 'Free' }, h('b', {}, '#' + x.token), h('span', {}, fmtTime(x.time)), h('small', {}, 'Free'));
    if (x.state === 'held') return h('div', { class: 'sb held', title: 'Offered to someone' }, h('b', {}, '#' + x.token), h('span', {}, fmtTime(x.time)), h('small', {}, 'On offer'));
    if (x.state === 'taken' && a) return h('div', { class: 'sb ' + (a.status === 'called' ? 'now' : a.status === 'checked_in' ? 'here' : 'bk'), title: `${a.name} (${a.source})` }, h('b', {}, '#' + a.token_no), h('span', {}, fmtTime(x.time)), h('small', {}, a.name.split(' ')[0]));
    return h('div', { class: 'sb done' }, h('b', {}, '#' + x.token), h('span', {}, fmtTime(x.time)), h('small', {}, x.state === 'taken' ? 'Done' : 'Passed')); };
  const boardP = h('div', { class: 'panel' }, h('h3', {}, icon('cal', 18), h('span', { class: 'grow' }, 'Token board'), chip(`${taken} booked`, 'blue'), chip(`${freeN} free`, 'ok'), heldN ? chip(`${heldN} on offer`, 'amber') : null),
    h('div', { class: 'sbgrid' }, SLOTS.map(cell)), h('p', { class: 'hint' }, 'Each token can be booked by only one patient, and a patient can hold only one active token per doctor session.'));
  const queue = h('div', { class: 'panel' }, h('h3', {}, icon('list', 18), `Waiting queue (${q.length})`),
    q.length ? h('div', { class: 'tablewrap' }, h('table', { class: 'q' }, h('thead', {}, h('tr', {}, ['Token', 'Patient', 'Time', 'Status', 'Position', ''].map(x => h('th', {}, x)))), h('tbody', {}, rows)))
      : h('div', { class: 'empty' }, icon('users', 36), h('p', {}, 'Nobody is waiting.')));
  const offers = S.pending_offers?.length ? h('div', { class: 'panel' }, h('h3', {}, icon('bolt', 18), 'Open slot offers'), S.pending_offers.map(o => h('div', { class: 'row', style: { padding: '6px 0' } }, chip(o.kind), h('span', { class: 'grow' }, fmtTime(o.slot_time)), h('small', { class: 'muted' }, 'expires ', h('span', { class: 'tnum', 'data-until': o.expires_at }, mmss((o.expires_at - nowMs()) / 1000)))))) : null;
  const side = h('div', {}, ME.role !== 'doctor' && h('div', { class: 'panel qrpanel' }, h('h3', {}, icon('qr', 18), 'Clinic check-in QR'), h('div', { id: 'qrbox' }, h('span', { class: 'spin' })), h('p', { class: 'hint' }, 'Patients scan this to check in. It rotates so a photo cannot be reused from home.'),
      h('a', { class: 'btn sm ghost', href: `/display?k=${QR?.display_key || ''}`, target: '_blank', rel: 'noopener', id: 'tvlink', style: { marginTop: '10px' } }, icon('tv', 16), 'Open TV display')),
    offers, h('div', { class: 'panel' }, h('h3', {}, icon('info', 18), 'How the queue behaves'),
      h('p', { class: 'ink2', style: { fontSize: '13px' } }, `Patients who have checked in are called first. If nobody is here when a slot is due, the token waits ${CFG.grace_min} min, then moves behind the next ${CFG.pushback_positions} people and the next patient takes the time. Free slots go to the waitlist first.`)));
  mount(main, top, demo, tabs, h('div', { id: 'deskbody' }, nowBox, kpis, ctl, boardP, h('div', { class: 'grid2' }, queue, side)));
  if (QR) { const box = $('#qrbox'); if (box) fillQr(box); const tv = $('#tvlink'); if (tv) tv.href = `/display?k=${QR.display_key}`; }
}
function delayDialog(s) {
  const m = inp({ type: 'number', min: 0, max: 240, value: s.delay_minutes || 15, inputmode: 'numeric' });
  modal('Announce a delay', (close) => h('div', { class: 'stack' }, h('p', { class: 'ink2' }, 'Patients are told the clinic is running late and their alerts are adjusted. Enter 0 to clear.'), field('Delay in minutes', m),
    h('button', { class: 'btn block', onclick: async () => { close(); await act(`/api/staff/sessions/${s.id}/delay`, { minutes: +m.value }, 'Delay announced'); } }, 'Send announcement')));
}
function priorityDialog(r) {
  const why = inp({ placeholder: 'e.g. Elderly, emergency, pregnant', maxlength: 120 });
  modal(`Priority for #${r.token_no}`, (close) => h('div', { class: 'stack' }, h('p', { class: 'ink2' }, `${r.name} moves to the front of the waiting line. Everyone else keeps their place.`), field('Reason', why),
    h('button', { class: 'btn block amber', onclick: async () => { close(); await act(`/api/staff/appointments/${r.id}/priority`, { reason: why.value }, 'Priority set'); } }, 'Move to front')));
}
function walkinDialog(S) {
  const name = inp({ placeholder: 'Patient name', maxlength: 80 }), phone = inp({ type: 'tel', inputmode: 'tel', placeholder: '0300 1234567 (for SMS alerts)' }), why = inp({ placeholder: 'Priority reason (optional)' });
  const lang = h('select', { class: 'input' }, h('option', { value: 'en' }, 'English messages'), h('option', { value: 'ur' }, 'اردو پیغامات'));
  modal('Walk-in token', (close) => {
    const e = h('div', { class: 'err-text', role: 'alert' });
    return h('div', { class: 'stack' }, h('p', { class: 'ink2' }, 'Added to the same live queue as online tokens. Add a phone number to send SMS or WhatsApp alerts.'), field('Name', name), field('Phone (optional)', phone), field('Language', lang), field('Priority reason', why), e,
      h('button', { class: 'btn block', onclick: async (ev) => { ev.target.disabled = true; try { const r = await api(`/api/staff/sessions/${S.session.id}/walkin`, { method: 'POST', body: { name: name.value, phone: phone.value, lang: lang.value, priority_reason: why.value } }); STATE = r; close(); slipDialog(r.created, S.session, name.value); loadDesk(false); } catch (x) { e.textContent = x.message; ev.target.disabled = false; } } }, 'Issue token'));
  }); name.focus();
}
function slipDialog(c, s, name) {
  modal(`Token #${c.token_no} issued`, (close) => h('div', { class: 'stack', style: { textAlign: 'center' } }, h('div', { class: 'num', style: { fontFamily: 'var(--display)', fontSize: '72px', fontWeight: 700, color: 'var(--brand-d)', lineHeight: 1 } }, '#' + c.token_no),
    h('p', {}, h('b', {}, name), ' · ', s.doctor), h('p', { class: 'muted', style: { fontSize: '13px' } }, 'The patient can follow the live queue on their phone by scanning the slip.'),
    h('div', { class: 'row', style: { justifyContent: 'center', gap: '8px' } }, h('a', { class: 'btn soft', target: '_blank', rel: 'noopener', href: `/slip?code=${c.track_code}` }, icon('print', 18), 'Print slip'), h('button', { class: 'btn ghost', onclick: close }, 'Done'))));
}
function phoneDialog(S) {
  const name = inp({ placeholder: 'Patient name' }), phone = inp({ type: 'tel', inputmode: 'tel', placeholder: '0300 1234567' }), sel = h('select', { class: 'input' }, h('option', { value: '' }, 'Loading slots…'));
  api(`/api/staff/sessions/${S.session.id}/slots`).then(r => { const f = r.slots.filter(x => x.state === 'free'); sel.replaceChildren(...(f.length ? f.map(x => h('option', { value: x.time }, `${fmtTime(x.time)} · token #${x.token}`)) : [h('option', { value: '' }, 'No free slots')])); }).catch(() => {});
  modal('Book for a caller', (close) => {
    const e = h('div', { class: 'err-text', role: 'alert' });
    return h('div', { class: 'stack' }, field('Name', name), field('Phone', phone), field('Slot', sel), e,
      h('button', { class: 'btn block', onclick: async (ev) => { ev.target.disabled = true; try { const r = await api(`/api/staff/sessions/${S.session.id}/book`, { method: 'POST', body: { name: name.value, phone: phone.value, slot_time: +sel.value } }); STATE = r; close(); slipDialog(r.created, S.session, name.value); loadDesk(false); } catch (x) { e.textContent = x.message; ev.target.disabled = false; } } }, 'Book token'));
  });
}
function scanDialog() {
  let stream, raf, stopped = false;
  const video = h('video', { class: 'scanvideo', playsinline: true, muted: true }), msg = h('p', { class: 'hint' }, 'Point the camera at the patient\'s token QR, or paste the link below.');
  const txt = inp({ placeholder: 'Paste token link or code' });
  const stop = () => { stopped = true; cancelAnimationFrame(raf); stream?.getTracks().forEach(t => t.stop()); };
  const submit = async (text) => { stop(); const r = await run(() => api('/api/staff/scan', { method: 'POST', body: { text } })); if (r) { toast(`${r.already ? 'Already checked in' : 'Checked in'}: token #${r.appointment.token_no}`, { kind: 'ok' }); bg.remove(); loadDesk(false); } else { bg.remove(); } };
  const bg = modal('Scan patient QR', () => h('div', { class: 'stack' }, video, msg, h('div', { class: 'row' }, txt, h('button', { class: 'btn sm', onclick: () => txt.value && submit(txt.value) }, 'Check in'))));
  bg.onclose = stop;
  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); video.srcObject = stream; await video.play();
      const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
      const loop = () => { if (stopped) return; if (video.videoWidth) { cv.width = video.videoWidth; cv.height = video.videoHeight; cx.drawImage(video, 0, 0); const d = cx.getImageData(0, 0, cv.width, cv.height); const c = window.jsQR?.(d.data, d.width, d.height); if (c?.data) return submit(c.data); } raf = requestAnimationFrame(loop); };
      loop();
    } catch { video.replaceWith(h('div', { class: 'notice' }, 'Camera is not available here (it needs HTTPS or localhost and permission). Paste the link instead.')); }
  })();
}

/* ---------- ADMIN: doctors & schedule ---------- */
const DAYN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
async function clinicView() {
  const main = $('#main');
  try {
    const o = await api('/api/admin/overview');
    const docs = h('div', { class: 'panel' }, h('h3', {}, icon('steth', 18), h('span', { class: 'grow' }, 'Doctors'), h('button', { class: 'btn sm', onclick: () => doctorDialog(o) }, icon('plus', 16), 'Add doctor')),
      h('table', { class: 'q mini' }, h('thead', {}, h('tr', {}, ['Doctor', 'Room', 'Login', 'Fee', ''].map(x => h('th', {}, x)))), h('tbody', {}, o.doctors.map(d => h('tr', {}, h('td', {}, h('b', {}, d.name), h('div', { class: 'muted' }, d.specialty)), h('td', {}, d.room), h('td', { class: 'tnum' }, d.login_phone || '–'), h('td', {}, d.fee ? 'Rs ' + d.fee : '–'),
        h('td', {}, h('button', { class: 'btn xs ' + (d.active ? 'ghost' : 'soft'), onclick: () => run(async () => { await api('/api/admin/doctors/' + d.id, { method: 'PATCH', body: { active: d.active ? 0 : 1 } }); clinicView(); }, d.active ? 'Doctor hidden from booking' : 'Doctor active') }, d.active ? 'Disable' : 'Enable')))))));
    const sch = h('div', { class: 'panel' }, h('h3', {}, icon('cal', 18), h('span', { class: 'grow' }, 'Weekly schedule'), h('button', { class: 'btn sm', onclick: () => scheduleDialog(o) }, icon('plus', 16), 'Add hours')),
      o.schedules.length ? h('table', { class: 'q mini' }, h('thead', {}, h('tr', {}, ['Doctor', 'Day', 'Hours', 'Slot', ''].map(x => h('th', {}, x)))), h('tbody', {}, o.schedules.map(s => h('tr', {}, h('td', {}, s.doctor), h('td', {}, DAYN[s.weekday]), h('td', { class: 'tnum' }, `${s.start} – ${s.end}`), h('td', {}, s.slot_minutes + ' min'),
        h('td', {}, h('button', { class: 'btn xs danger', onclick: async () => { if (await ask('Remove these hours?', 'Sessions already created are kept.', 'Remove', true)) run(async () => { await api('/api/admin/schedules/' + s.id, { method: 'DELETE' }); clinicView(); }, 'Removed'); } }, 'Remove'))))))
        : h('div', { class: 'empty' }, h('p', {}, 'No weekly hours yet.')), h('p', { class: 'hint' }, 'Sessions for the next days are created automatically from these hours.'),
      h('button', { class: 'btn sm ghost', style: { marginTop: '10px' }, onclick: () => sessionDialog(o) }, icon('plus', 16), 'One-off session'));
    mount(main, head('Doctors & schedule'), h('div', { class: 'stack' }, docs, sch));
  } catch (e) { err(e); }
}
function doctorDialog() {
  const f = { name: inp(), specialty: inp({ placeholder: 'e.g. Pediatrician' }), room: inp({ placeholder: 'Room 3' }), fee: inp({ type: 'number', min: 0, inputmode: 'numeric' }), login_phone: inp({ type: 'tel', placeholder: 'Optional doctor login' }), login_password: inp({ type: 'text', placeholder: 'Min 6 characters' }) };
  modal('Add doctor', (close) => { const e = h('div', { class: 'err-text' });
    return h('div', { class: 'stack' }, field('Name', f.name), h('div', { class: 'formrow' }, field('Specialty', f.specialty), field('Room', f.room)), field('Consultation fee (Rs)', f.fee), field('Doctor login phone', f.login_phone, 'Lets the doctor open their own queue.'), field('Login password', f.login_password), e,
      h('button', { class: 'btn block', onclick: async () => { try { await api('/api/admin/doctors', { method: 'POST', body: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.value])) }); close(); toast('Doctor added', { kind: 'ok' }); clinicView(); } catch (x) { e.textContent = x.message; } } }, 'Save doctor')); });
}
function scheduleDialog(o) {
  const doc = h('select', { class: 'input' }, o.doctors.filter(d => d.active).map(d => h('option', { value: d.id }, d.name)));
  const days = [1, 2, 3, 4, 5, 6, 0].map(d => h('label', { class: 'chip', style: { cursor: 'pointer', padding: '8px 12px' } }, h('input', { type: 'checkbox', value: d, checked: d >= 1 && d <= 5, style: { marginInlineEnd: '6px' } }), DAYN[d]));
  const st = inp({ type: 'time', value: '17:00' }), en = inp({ type: 'time', value: '21:00' }), sl = inp({ type: 'number', value: 10, min: 3, max: 120 });
  modal('Add weekly hours', (close) => { const e = h('div', { class: 'err-text' });
    return h('div', { class: 'stack' }, field('Doctor', doc), h('div', {}, h('span', { class: 'hint' }, 'Days'), h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '6px', marginTop: '6px' } }, days)), h('div', { class: 'formrow' }, field('From', st), field('To', en), field('Minutes per patient', sl)), e,
      h('button', { class: 'btn block', onclick: async () => { try { const wd = days.map(l => $('input', l)).filter(i => i.checked).map(i => +i.value); if (!wd.length) throw new Error('Pick at least one day'); await api('/api/admin/schedules', { method: 'POST', body: { doctor_id: +doc.value, weekdays: wd, start: st.value, end: en.value, slot_minutes: +sl.value } }); close(); toast('Schedule saved', { kind: 'ok' }); clinicView(); } catch (x) { e.textContent = x.message; } } }, 'Save hours')); });
}
function sessionDialog(o) {
  const doc = h('select', { class: 'input' }, o.doctors.filter(d => d.active).map(d => h('option', { value: d.id }, d.name)));
  const date = inp({ type: 'date', value: dateKey(nowMs()) }), st = inp({ type: 'time', value: '17:00' }), en = inp({ type: 'time', value: '21:00' }), sl = inp({ type: 'number', value: 10, min: 3, max: 120 });
  modal('One-off session', (close) => { const e = h('div', { class: 'err-text' });
    return h('div', { class: 'stack' }, field('Doctor', doc), field('Date', date), h('div', { class: 'formrow' }, field('From', st), field('To', en), field('Minutes per patient', sl)), e,
      h('button', { class: 'btn block', onclick: async () => { try { await api('/api/admin/sessions', { method: 'POST', body: { doctor_id: +doc.value, date: date.value, start: st.value, end: en.value, slot_minutes: +sl.value } }); close(); toast('Session created', { kind: 'ok' }); } catch (x) { e.textContent = x.message; } } }, 'Create')); });
}

/* ---------- ADMIN: team ---------- */
async function teamView() {
  const main = $('#main');
  try {
    const o = await api('/api/admin/overview');
    mount(main, head('Team'), h('div', { class: 'panel' }, h('h3', {}, icon('users', 18), h('span', { class: 'grow' }, 'Staff accounts'), h('button', { class: 'btn sm', onclick: () => userDialog() }, icon('plus', 16), 'Add staff')),
      h('table', { class: 'q mini' }, h('thead', {}, h('tr', {}, ['Name', 'Phone', 'Role', 'Status', ''].map(x => h('th', {}, x)))), h('tbody', {}, o.staff.map(u => h('tr', {}, h('td', {}, h('b', {}, u.name)), h('td', { class: 'tnum' }, u.phone), h('td', {}, chip(u.role, u.role === 'admin' ? 'dark' : 'brand')), h('td', {}, chip(u.active ? 'Active' : 'Disabled', u.active ? 'ok' : 'coral')),
        h('td', {}, h('div', { class: 'acts' }, h('button', { class: 'btn xs ghost', onclick: () => resetPw(u) }, 'Reset password'), u.id !== ME.id && h('button', { class: 'btn xs ' + (u.active ? 'danger' : 'soft'), onclick: () => run(async () => { await api('/api/admin/users/' + u.id, { method: 'PATCH', body: { active: u.active ? 0 : 1 } }); teamView(); }, u.active ? 'Account disabled' : 'Account enabled') }, u.active ? 'Disable' : 'Enable'))))))),
      h('p', { class: 'hint' }, `${o.patients} registered patients.`)));
  } catch (e) { err(e); }
}
function userDialog() {
  const name = inp(), phone = inp({ type: 'tel' }), pw = inp({ placeholder: 'Min 6 characters' }), role = h('select', { class: 'input' }, ['reception', 'doctor', 'admin'].map(r => h('option', { value: r }, r)));
  modal('Add staff member', (close) => { const e = h('div', { class: 'err-text' }); return h('div', { class: 'stack' }, field('Name', name), field('Phone (login)', phone), field('Role', role), field('Password', pw), e,
    h('button', { class: 'btn block', onclick: async () => { try { await api('/api/admin/users', { method: 'POST', body: { name: name.value, phone: phone.value, password: pw.value, role: role.value } }); close(); toast('Account created', { kind: 'ok' }); teamView(); } catch (x) { e.textContent = x.message; } } }, 'Create account')); });
}
function resetPw(u) {
  const pw = inp({ placeholder: 'New password (min 6)' });
  modal('Reset password: ' + u.name, (close) => { const e = h('div', { class: 'err-text' }); return h('div', { class: 'stack' }, field('New password', pw), e, h('button', { class: 'btn block', onclick: async () => { try { await api('/api/admin/users/' + u.id, { method: 'PATCH', body: { password: pw.value } }); close(); toast('Password changed', { kind: 'ok' }); } catch (x) { e.textContent = x.message; } } }, 'Save')); });
}

/* ---------- ADMIN: settings ---------- */
const NUM = [
  ['grace_min', 'Grace period (min)', 'How long a due token waits for the patient to scan before moving back.'], ['pulled_grace_min', 'Grace for pulled-up patients (min)', 'Shorter notice patients get a little longer.'],
  ['pushback_positions', 'Push back by (people)', 'A missed token moves behind this many waiting patients.'], ['max_pushbacks', 'Max push-backs', 'After this the token goes to the end of the queue. Never lost.'],
  ['early_window_min', 'Check-in opens (min before)', 'Earliest a patient can scan before their time.'], ['booking_lead_min', 'Booking cut-off (min)', 'Online booking closes this long before the slot.'],
  ['offer_ttl_min', 'Offer time limit (min)', 'How long a freed slot is held for someone to accept.'], ['reminder_min', 'Reminder before slot (min)', '0 turns it off.'],
  ['strike_limit', 'Missed tokens before online block', '0 turns blocking off. Reception can still book.'], ['default_alert_at', 'Default alert distance', 'Patients are alerted when this many are ahead (1-3).'],
  ['booking_days', 'Days open for booking', ''], ['max_overflow', 'Max walk-in overflow slots', ''],
];
const TOG = [['auto_start', 'Start sessions automatically'], ['auto_call', 'Auto-call the next patient'], ['allow_overflow', 'Allow walk-ins after closing time']];
async function settingsView() {
  const main = $('#main');
  try {
    const o = await api('/api/admin/overview'), S = o.settings;
    const inputs = {}, toggles = {};
    const txt = ['clinic_name', 'clinic_phone', 'base_url'].map(k => (inputs[k] = inp({ value: S[k] || '' })));
    const save = async () => { const body = {}; for (const [k, el] of Object.entries(inputs)) body[k] = el.type === 'number' ? +el.value : el.value; for (const [k, el] of Object.entries(toggles)) body[k] = el.checked ? 1 : 0; await run(() => api('/api/admin/settings', { method: 'PUT', body }), 'Settings saved'); };
    const P = o.providers || {};
    mount(main, head('Rules & settings', h('button', { class: 'btn', onclick: save }, icon('check', 18), 'Save changes')),
      h('div', { class: 'panel' }, h('h3', {}, 'Clinic'), h('div', { class: 'set-grid' }, field('Clinic name', txt[0]), field('Clinic phone', txt[1]), field('Public web address', txt[2], 'Used in SMS links, e.g. https://clinic.example.com'))),
      h('div', { class: 'panel' }, h('h3', {}, icon('clock', 18), 'Queue rules'), h('div', { class: 'set-grid' }, NUM.map(([k, l, hint]) => field(l, (inputs[k] = inp({ type: 'number', value: S[k], inputmode: 'numeric' })), hint))),
        h('div', { class: 'stack', style: { marginTop: '14px' } }, TOG.map(([k, l]) => h('label', { class: 'row', style: { justifyContent: 'space-between' } }, h('span', {}, l), h('span', { class: 'switch' }, (toggles[k] = h('input', { type: 'checkbox', checked: !!S[k] })), h('i')))))),
      h('div', { class: 'panel' }, h('h3', {}, icon('send', 18), 'Alert delivery'), h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } }, [['SMS', P.sms], ['WhatsApp', P.whatsapp], ['Email', P.email]].map(([l, on]) => chip(`${l}: ${on ? 'connected' : 'simulated'}`, on ? 'ok' : 'amber'))),
        h('p', { class: 'hint' }, 'In-app alerts always work. SMS, WhatsApp and email go through a provider you connect with environment variables (see README). Until then they are logged as simulated in the outbox.')),
      h('div', { class: 'panel' }, h('h3', {}, icon('tv', 18), 'Waiting-room display'), h('p', { class: 'ink2' }, 'Open this address on the clinic TV. Keep it private; it is the screen\'s key.'),
        h('div', { class: 'row' }, inp({ readonly: true, value: `${location.origin}/display?k=${S.display_key}` }), h('a', { class: 'btn sm soft', target: '_blank', rel: 'noopener', href: `/display?k=${S.display_key}` }, 'Open'))));
  } catch (e) { err(e); }
}

/* ---------- ADMIN: reports ---------- */
async function reportsView() {
  const main = $('#main'); let days = 7;
  const draw = async () => {
    const to = dateKey(nowMs()), from = dateKey(nowMs() - (days - 1) * 86400000);
    const r = await run(() => api(`/api/admin/report?from=${from}&to=${to}`)); if (!r) return; const T = r.totals;
    const bars = (rows, key, label, cls = '') => { const mx = Math.max(1, ...rows.map(x => x[key])); return h('div', { class: 'barchart' }, rows.map(x => h('div', { class: 'col' }, h('b', {}, x[key] || ''), h('i', { class: cls, style: { height: (x[key] / mx * 100) + '%' } }), h('small', {}, label(x))))); };
    const body = h('div', { class: 'stack' },
      h('div', { class: 'statrow' }, [['Tokens', T.tokens], ['Completed', T.completed], ['Online', T.online], ['Walk-in', T.walkin], ['Avg wait', T.avg_wait_min == null ? '–' : T.avg_wait_min + 'm'], ['Avg consult', T.avg_consult_min == null ? '–' : T.avg_consult_min + 'm'], ['No-show rate', T.no_show_rate == null ? '–' : T.no_show_rate + '%'], ['Pushed back', T.pushed_back], ['Saved by push-back', T.saved_by_pushback]].map(([l, v]) => h('div', { class: 'kpi' }, h('b', {}, v), h('span', {}, l)))),
      h('div', { class: 'grid2' },
        h('div', { class: 'panel' }, h('h3', {}, 'Patients per day'), r.by_day.length ? bars(r.by_day, 'completed', x => x.date.slice(5)) : h('p', { class: 'muted' }, 'No data in this period.')),
        h('div', { class: 'panel' }, h('h3', {}, 'Busiest hours'), r.by_hour.some(x => x.completed) ? bars(r.by_hour, 'completed', x => x.hour, 'b2') : h('p', { class: 'muted' }, 'No data in this period.'))),
      h('div', { class: 'panel' }, h('h3', {}, 'By doctor'), h('table', { class: 'q mini' }, h('thead', {}, h('tr', {}, ['Doctor', 'Tokens', 'Completed', 'Avg wait', 'Avg consult'].map(x => h('th', {}, x)))), h('tbody', {}, r.by_doctor.map(d => h('tr', {}, h('td', {}, h('b', {}, d.doctor)), h('td', {}, d.total), h('td', {}, d.completed), h('td', {}, d.avg_wait_min == null ? '–' : d.avg_wait_min + ' min'), h('td', {}, d.avg_consult_min == null ? '–' : d.avg_consult_min + ' min')))))),
      h('div', { class: 'panel' }, h('h3', {}, 'Alerts sent'), h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } }, (r.notifications || []).map(x => chip(`${x.channel} ${x.status}: ${x.n}`)), !(r.notifications || []).length && h('span', { class: 'muted' }, 'None yet'))));
    const slot = $('#rep'); slot.replaceChildren(body);
  };
  mount(main, head('Reports', h('div', { class: 'seg' }, [7, 14, 30].map(n => h('button', { class: n === days ? 'on' : '', onclick: (e) => { days = n; $$('button', e.target.parentNode).forEach(b => b.classList.toggle('on', b === e.target)); draw(); } }, n + ' days')))), h('div', { id: 'rep' }));
  draw();
}

/* ---------- ADMIN: outbox + log ---------- */
async function outboxView() {
  const main = $('#main');
  try {
    const r = await api('/api/admin/outbox'); const ic = { sms: 'sms', whatsapp: 'wa', email: 'mail' };
    mount(main, head('Message outbox'), h('div', { class: 'panel' }, h('p', { class: 'hint', style: { marginBottom: '10px' } }, 'Every SMS, WhatsApp and email the system sends. "simulated" means no provider is connected yet.'),
      r.items.length ? h('table', { class: 'q mini' }, h('thead', {}, h('tr', {}, ['When', 'Channel', 'To', 'Message', 'Status'].map(x => h('th', {}, x)))), h('tbody', {}, r.items.map(n => h('tr', {}, h('td', { class: 'tnum' }, fmtTime(n.created_at)), h('td', {}, h('span', { class: 'row', style: { gap: '6px' } }, icon(ic[n.channel] || 'msg', 16), n.channel)), h('td', { class: 'tnum' }, n.to_addr), h('td', { style: { maxWidth: '420px' } }, n.body),
        h('td', {}, chip(n.status, n.status === 'sent' ? 'ok' : n.status === 'simulated' ? 'amber' : n.status === 'failed' ? 'coral' : ''), n.error && h('div', { class: 'muted', style: { fontSize: '11px' } }, n.error)))))) : h('div', { class: 'empty' }, icon('send', 36), h('p', {}, 'No messages yet.'))));
  } catch (e) { err(e); }
}
async function logView() {
  const main = $('#main');
  try {
    const r = await api('/api/admin/events?limit=120');
    mount(main, head('Activity log'), h('div', { class: 'panel log' }, r.items.map(e => h('div', {}, h('small', { class: 'tnum' }, fmtTime(e.ts)), h('span', {}, h('b', {}, e.type), e.doctor && ` · ${e.doctor}`, ' ', h('span', { class: 'ink2' }, e.detail || ''), ' ', h('small', {}, `(${e.actor})`))))));
  } catch (e) { err(e); }
}

boot();
