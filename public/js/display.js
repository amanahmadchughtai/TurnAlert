// Waiting-room TV: live "now serving" per doctor plus the rotating check-in QR.
import { h, $, mount, logo, api, setClock, nowMs, fmtTime, chime, live, debounce, avatar } from './lib.js';

const key = new URLSearchParams(location.search).get('k') || '';
const root = $('#tv'); let sound = false, last = {}, qrUntil = 0, win = 30, cfg = null, data = null;

async function load() {
  try {
    const d = await api('/api/display?k=' + encodeURIComponent(key)); data = d; setClock({ now: d.now }); win = d.window; qrUntil = nowMs() + d.expires_in * 1000; render(d);
  } catch (e) {
    if (e.status === 403) return mount(root, h('div', { class: 'tvlock' }, h('div', {}, logo(64), h('h2', { style: { marginTop: '14px' } }, 'Display key needed'), h('p', { style: { color: '#8cc3bb', marginTop: '6px' } }, 'Open this screen from Staff console → Settings → Waiting-room display.'))));
    if (!data) mount(root, h('div', { class: 'tvlock' }, h('div', {}, h('span', { class: 'spin' }), h('p', { style: { marginTop: '12px' } }, 'Connecting…'))));
  }
}
function render(d) {
  const cards = d.sessions.length ? d.sessions.map(card) : [h('div', { class: 'dc', style: { gridColumn: '1/-1', justifyContent: 'center', alignItems: 'center', textAlign: 'center' } }, h('h2', {}, 'No clinic running right now'), h('p', { style: { color: '#8cc3bb', marginTop: '8px' } }, 'Tokens will appear here when a doctor starts.'))];
  mount(root, h('div', { class: 'tvwrap' },
    h('div', { class: 'tvhead' }, h('div', { class: 'brand' }, logo(52), h('div', {}, h('b', {}, d.clinic), h('small', {}, 'Live queue · TurnAlert'))), h('span', { class: 'grow', style: { flex: 1 } }),
      h('button', { class: 'tvsound', id: 'snd', onclick: (e) => { sound = !sound; e.currentTarget.textContent = sound ? '🔔 Sound on' : '🔕 Sound off'; if (sound) chime(); } }, sound ? '🔔 Sound on' : '🔕 Sound off'), h('div', { class: 'tvclock tnum', id: 'tvclock' }, fmtTime(nowMs()))),
    h('div', { class: 'docs' }, cards),
    h('div', { class: 'tvside' }, h('div', { class: 'qrcard' }, h('h3', {}, 'Scan to check in'), h('p', {}, `Opens ${d.early_window_min} min before your time`), h('div', { id: 'qr' }), h('div', { class: 'bar' }, h('i', { id: 'qbar', style: { width: '100%' } }))),
      h('div', { class: 'tvnote' }, 'Booked online? Scan the code with your phone camera when you arrive. Missed your turn? Scan any time and you will be called after the next patients.'))));
  $('#qr').innerHTML = d.qr_svg;
  d.sessions.forEach(s => { const n = s.now_serving?.token_no ?? null; if (last[s.session.id] !== undefined && n && n !== last[s.session.id]) { if (sound) chime(); const el = document.getElementById('big' + s.session.id); el?.classList.add('pulse'); } last[s.session.id] = n; });
}
function card(s) {
  const ns = s.now_serving, q = s.queue, st = s.session.status;
  return h('div', { class: 'dc' }, h('div', { class: 'who' }, avatar(s.session.doctor, s.session.doctor_id, 54), h('div', {}, h('b', {}, s.session.doctor), h('small', {}, `${s.session.specialty || ''}${s.session.room ? ' · ' + s.session.room : ''}`)), h('span', { class: 'st ' + st }, st === 'live' ? '● LIVE' : st === 'paused' ? 'PAUSED' : st.toUpperCase())),
    h('div', { class: 'serve' }, h('div', {}, h('small', {}, 'NOW SERVING'), h('div', { class: 'big', id: 'big' + s.session.id }, ns ? ns.token_no : '–')),
      h('div', { class: 'nextl' }, h('small', {}, 'NEXT'), h('div', { class: 'row' }, q.length ? q.map((x, i) => h('div', { class: 'nt' + (i === 0 ? ' first' : '') + (x.status === 'checked_in' ? ' here' : '') + (x.late ? ' late' : ''), title: x.status === 'checked_in' ? 'Here' : '' }, x.token_no)) : h('span', { style: { color: '#8cc3bb' } }, 'No one waiting')))),
    s.session.delay_minutes ? h('div', { class: 'delay' }, `Running about ${s.session.delay_minutes} minutes late. Thank you for your patience.`) : null,
    h('div', { class: 'foot' }, h('span', {}, h('b', {}, s.counts.waiting), ' waiting'), h('span', {}, h('b', {}, s.counts.completed), ' seen'), h('span', {}, 'Avg ', h('b', {}, s.session.avg_consult_min + ' min'))));
}
setInterval(() => {
  const c = $('#tvclock'); if (c) c.textContent = fmtTime(nowMs());
  const b = $('#qbar'); if (b) b.style.width = Math.max(0, Math.min(100, (qrUntil - nowMs()) / (win * 10))) + '%';
  if (data && nowMs() > qrUntil + 500) { qrUntil = nowMs() + 3000; load(); }
}, 500);
live('/api/display/stream?k=' + encodeURIComponent(key), { onUpdate: debounce(load, 250), poll: 12000 });
load();
