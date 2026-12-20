// Public live status page for one token (opened from a printed slip or an SMS link). No login needed.
import { h, $, mount, icon, logo, api, setClock, fmtTime, fmtDay, mins, avatar } from './lib.js';
const DAY = (ms) => fmtDay(ms, (k) => ({ today: 'Today', tomorrow: 'Tomorrow' }[k] || k));

const code = location.pathname.split('/').pop(); const app = $('#app'); let timer;
const LABEL = { booked: ['Waiting for your turn', 'amber'], checked_in: ['You are checked in', 'ok'], called: ['Doctor is ready for you', 'brand'], completed: ['Visit complete', 'ok'], cancelled: ['Token cancelled', 'coral'], expired: ['Token missed', 'coral'] };

async function load() {
  try { const a = await api('/api/track/' + encodeURIComponent(code)); render(a); }
  catch (e) { mount(app, h('div', { class: 'empty', style: { paddingTop: '80px' } }, logo(56), h('h2', {}, e.status === 404 ? 'Token not found' : 'Cannot load status'), h('p', { class: 'muted' }, e.status === 404 ? 'Check the link or ask at the reception desk.' : e.message), h('button', { class: 'btn soft', onclick: load }, 'Try again'))); }
}
function render(a) {
  const [lab, kind] = LABEL[a.status] || [a.status, ''];
  const active = a.status === 'booked' || a.status === 'checked_in';
  mount(app,
    h('div', { class: 'topbar' }, h('div', { class: 'brand' }, logo(38), h('div', {}, h('b', {}, 'TurnAlert'), h('small', {}, a.clinic)))),
    h('section', { class: 'ticket' },
      h('div', { class: 'ticket-top' }, avatar(a.doctor.name, a.doctor.id), h('div', { class: 'grow' }, h('h2', {}, a.doctor.name), h('small', {}, [a.doctor.specialty, a.doctor.room].filter(Boolean).join(' · '))), h('span', { class: 'chip ' + kind }, a.status === 'booked' ? 'Waiting' : lab)),
      h('div', { class: 'ticket-mid' }, h('div', {}, h('div', { class: 'tk-label' }, `${a.first_name}'s token`), h('div', { class: 'tk-num num', 'aria-live': 'polite' }, a.token_no)),
        h('div', { style: { textAlign: 'end' } }, h('div', { class: 'tk-label' }, DAY(a.slot_time)), h('div', { class: 'num tnum', style: { fontSize: '28px', fontWeight: 700, lineHeight: 1.1 } }, fmtTime(a.slot_time)))),
      active || a.status === 'called' ? [h('div', { class: 'tear' }, h('i')),
        h('div', { class: 'ticket-stats' }, h('div', { class: 'stat' }, h('b', { class: 'num' }, a.now_serving ?? '–'), h('span', {}, 'Now serving')), h('div', { class: 'stat' }, h('b', { class: 'num' }, active ? a.ahead : '–'), h('span', {}, 'Ahead of you')), h('div', { class: 'stat' }, h('b', { class: 'num' }, active ? mins(a.eta_min) : '–'), h('span', {}, 'Est. wait')))] : h('p', { class: 'muted', style: { textAlign: 'center', padding: '8px 0 14px' } }, lab)),
    a.session.delay_minutes ? h('div', { class: 'banner amber', style: { marginTop: '12px' } }, icon('clock', 20), h('span', {}, `The doctor is running about ${a.session.delay_minutes} minutes late.`)) : null,
    a.push_count > 0 && active ? h('div', { class: 'banner amber', style: { marginTop: '12px' } }, icon('clock', 20), h('span', {}, `Your turn moved to ${fmtTime(a.slot_time)} because you were not at the clinic. Scan the clinic QR when you arrive.`)) : null,
    active && a.status === 'booked' ? h('div', { class: 'banner', style: { marginTop: '12px' } }, icon('scan', 20), h('span', {}, `On arrival, scan the QR code at the clinic desk. Check-in opens at ${fmtTime(a.checkin.opens_at)}.`)) : null,
    h('p', { class: 'muted', style: { textAlign: 'center', marginTop: '18px', fontSize: '13px' } }, 'This page updates by itself. Want alerts on your phone? ', h('a', { href: '/' }, 'Open TurnAlert')));
  clearTimeout(timer); timer = setTimeout(load, a.status === 'completed' || a.status === 'cancelled' || a.status === 'expired' ? 60000 : 6000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
load();
