// TurnAlert patient app (no framework): hash router, live updates, EN/UR.
import { h, $, $$, mount, icon, logo, ecg, api, setClock, nowMs, fmtTime, fmtDay, mmss, toast, chime, systemNotify, askNotifyPermission, live, debounce, avatar } from './lib.js';
import { t, setLang, getLang, initLang } from './i18n.js';

const S = { cfg: null, user: null, mine: null, unread: 0, offline: false };
const root = document.getElementById('app');
let stopLive = null, renderToken = 0;

/* ------------------------------------------------------------------ data */
async function refreshMine() {
  if (!S.user) return;
  try { const m = await api('/api/appointments/mine'); S.mine = m; S.unread = m.unread; S.offline = false; }
  catch (e) { if (e.status === 401) { S.user = null; S.mine = null; } else S.offline = true; }
}
async function act(fn, { ok } = {}) {
  try { const r = await fn(); if (ok) toast(ok, { kind: 'ok' }); return r; }
  catch (e) { if (e.status === 401) { S.user = null; stopStream(); render(); return; } toast(e.message || t('err_generic'), { kind: 'err' }); return null; }
}

/* ------------------------------------------------------------------ live */
function startStream() {
  stopStream();
  stopLive = live('/api/stream', {
    onUpdate: debounce(async () => { await refreshMine(); softRender(); }, 350),
    onNotify: (n) => { toast(n.body, { title: n.title, kind: 'info', ms: 7000 }); systemNotify(n.title, n.body); chime(); },
    poll: 20000,
  });
}
function stopStream() { stopLive?.(); stopLive = null; }
function softRender() { // keep sheets, scanner and focused inputs undisturbed
  if ($('.sheet-bg') || $('.scan') || document.activeElement?.matches?.('input, select, textarea')) return;
  const r = route()[0];
  if (['', 'home', 'token', 'tokens', 'inbox'].includes(r)) render();
}

/* ------------------------------------------------------------------ router */
const route = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
window.addEventListener('hashchange', () => render());

function render() {
  const tk = ++renderToken, parts = route(), r = parts[0] || 'home';
  document.body.className = 'patient';
  if (r === 'checkin') return mount(root, shell(checkinView(parts[1]), ''));
  if (!S.user) return mount(root, r === 'register' ? authView('register') : authView('login'));
  if (r === 'login' || r === 'register') { location.hash = '#/'; return; }
  let view, nav = r;
  switch (r) {
    case 'home': view = homeView(); break;
    case 'book': view = bookView(); break;
    case 'slots': view = slotsView(+parts[1]); nav = 'book'; break;
    case 'token': view = tokenView(+parts[1]); nav = 'home'; break;
    case 'tokens': view = tokensView(); break;
    case 'inbox': view = inboxView(); break;
    case 'me': view = meView(); break;
    default: view = homeView(); nav = 'home';
  }
  mount(root, shell(view, nav));
  void tk;
}
function shell(view, active) {
  return [
    h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, logo(38), h('div', { style: { minWidth: 0 } }, h('b', {}, 'TurnAlert'), h('small', {}, S.cfg?.clinic_name || ''))),
      h('button', { class: 'langbtn', onclick: () => switchLang(getLang() === 'en' ? 'ur' : 'en'), 'aria-label': 'Language' }, getLang() === 'en' ? 'اردو' : 'EN'),
      S.user && h('button', { class: 'iconbtn', onclick: () => (location.hash = '#/inbox'), 'aria-label': t('nav_alerts') }, icon('bell', 20), S.unread > 0 && h('i', { class: 'dot' }))),
    h('main', {}, view),
    S.user && navBar(active),
  ];
}
function navBar(active) {
  const item = (to, ic, label, badge) => h('a', { href: '#/' + (to === 'home' ? '' : to), class: active === to ? 'on' : '' }, icon(ic, 22), label, badge > 0 && h('span', { class: 'badge' }, badge));
  return h('nav', { class: 'nav' }, h('div', { class: 'nav-in' },
    item('home', 'home', t('nav_home')), item('book', 'cal', t('nav_book')), item('tokens', 'ticket', t('nav_tokens')), item('inbox', 'bell', t('nav_alerts'), S.unread), item('me', 'user', t('nav_me'))));
}
async function switchLang(l) {
  setLang(l);
  if (S.user) await act(() => api('/api/me', { method: 'PATCH', body: { lang: l } }));
  render();
}

/* ------------------------------------------------------------------ auth */
function authView(mode) {
  const reg = mode === 'register';
  const err = h('div', { class: 'err-text', role: 'alert' });
  const f = { name: h('input', { class: 'input', autocomplete: 'name', required: true }), phone: h('input', { class: 'input', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '0300 1234567', required: true }),
    email: h('input', { class: 'input', type: 'email', autocomplete: 'email' }), pw: h('input', { class: 'input', type: 'password', autocomplete: reg ? 'new-password' : 'current-password', required: true, minlength: 6 }) };
  const btn = h('button', { class: 'btn block', type: 'submit' }, reg ? t('create') : t('sign_in'));
  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true;
    try {
      const body = { phone: f.phone.value, password: f.pw.value, ...(reg ? { name: f.name.value, email: f.email.value || null, lang: getLang() } : {}) };
      const r = await api('/api/auth/' + (reg ? 'register' : 'login'), { method: 'POST', body });
      S.user = r.user; if (r.user.lang !== getLang() && !reg) setLang(r.user.lang);
      await refreshMine(); startStream();
      const pending = sessionStorage.getItem('ta_pending_checkin');
      if (pending) { sessionStorage.removeItem('ta_pending_checkin'); location.hash = '#/checkin/' + pending; render(); } else { location.hash = '#/'; render(); }
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  } },
    reg && h('label', { class: 'field' }, h('span', {}, t('name')), f.name),
    h('label', { class: 'field' }, h('span', {}, t('phone')), f.phone, h('small', { class: 'muted' }, t('phone_hint'))),
    reg && h('label', { class: 'field' }, h('span', {}, t('email_opt')), f.email),
    h('label', { class: 'field' }, h('span', {}, t('password')), f.pw, reg && h('small', { class: 'muted' }, t('pw_hint'))),
    err, btn,
    h('a', { href: reg ? '#/login' : '#/register', class: 'btn ghost block' }, reg ? t('have_acct') : t('no_acct')));
  return h('div', { class: 'app' },
    h('header', { class: 'topbar' }, h('div', { class: 'brand' }, logo(38), h('div', {}, h('b', {}, 'TurnAlert'), h('small', {}, S.cfg?.clinic_name || ''))),
      h('button', { class: 'langbtn', onclick: () => { setLang(getLang() === 'en' ? 'ur' : 'en'); render(); } }, getLang() === 'en' ? 'اردو' : 'EN')),
    h('div', { class: 'hero-auth' }, ecg(), h('h1', {}, t('hero1'), ' ', h('em', {}, t('hero2'))), h('p', { class: 'lead', style: { marginTop: '12px' } }, t('hero_sub'))),
    h('div', { class: 'card', style: { marginTop: '18px' } }, form),
    h('div', { class: 'stack', style: { marginTop: '22px', padding: '0 4px' } },
      feature('bolt', t('f1_t'), t('f1_d')), feature('bell', t('f2_t'), t('f2_d')), feature('clock', t('f3_t'), t('f3_d'))));
}
const feature = (ic, a, b) => h('div', { class: 'feature' }, h('div', { class: 'ic' }, icon(ic, 20)), h('div', {}, h('b', {}, a), h('small', {}, b)));

/* ------------------------------------------------------------------ home + ticket */
function homeView() {
  const m = S.mine || { active: [], offers: [], waitlist: [], past: [] };
  const first = S.user.name.split(' ')[0];
  const box = h('div', { class: 'stack' });
  box.append(h('div', { style: { padding: '4px 4px 0' } }, h('h1', { class: 'title' }, t('hello', { name: first })), h('p', { class: 'lead' }, t('hello_sub'))));
  if (S.offline) box.append(h('div', { class: 'banner amber' }, icon('alert', 20), t('offline')));
  m.offers.forEach(o => box.append(offerCard(o)));
  m.active.forEach((a, i) => box.append(i === 0 ? ticketCard(a) : miniToken(a)));
  m.waitlist.forEach(w => box.append(h('div', { class: 'card' }, h('div', { class: 'row' }, h('div', { class: 'item' }, h('div', { class: 'ic' }, icon('users', 20))), h('div', { class: 'grow' }, h('b', {}, t('on_wl')), h('p', { class: 'ink2' }, `${w.doctor} · ${fmtDay(w.start_ms, t)}`), h('small', { class: 'muted' }, t('on_wl_d')))))));
  if (!m.active.length && !m.waitlist.length) box.append(h('div', { class: 'card empty' }, icon('ticket', 44), h('h3', { style: { color: 'var(--ink)' } }, t('no_token_t')), h('p', { style: { margin: '6px 0 16px' } }, t('no_token_d')), h('a', { class: 'btn', href: '#/book' }, icon('plus', 18), t('book_now'))));
  else box.append(h('div', { class: 'row' }, h('a', { class: 'btn ghost grow', href: '#/book' }, icon('plus', 18), t('book_now'))));
  return box;
}

function miniToken(a) {
  return h('a', { href: '#/token/' + a.id, class: 'card row dcard' }, avatar(a.doctor.name, a.doctor.id), h('div', { class: 'grow' }, h('b', {}, a.doctor.name), h('small', { class: 'muted', style: { display: 'block' } }, `${fmtDay(a.slot_time, t)} · ${fmtTime(a.slot_time)}`)),
    h('div', { style: { textAlign: 'end' } }, h('div', { class: 'tk-label' }, t('your_token')), h('div', { class: 'num', style: { fontFamily: 'var(--display)', fontSize: '28px', fontWeight: 700, color: 'var(--brand-d)', lineHeight: 1 } }, a.token_no)));
}

function ticketCard(a, { settings = false } = {}) {
  const liveNow = a.session.status === 'live' || a.session.status === 'paused';
  const turn = a.status === 'called', urgent = a.status === 'booked' && a.grace_left_s != null && liveNow;
  const step = { booked: 0, checked_in: 1, called: 2, completed: 3 }[a.status] ?? 0;
  const waiting = a.status === 'booked' || a.status === 'checked_in';
  const chips = [];
  if (a.push_count > 0 && waiting) chips.push(h('span', { class: 'chip amber' }, icon('clock', 13), '↻ ' + a.push_count));
  if (a.priority) chips.push(h('span', { class: 'chip coral' }, icon('star', 13), t('b_priority').replace('.', '')));
  return h('section', { class: 'ticket' + (turn ? ' turn' : urgent ? ' urgent' : ''), 'aria-label': t('your_token') },
    h('div', { class: 'ticket-top' }, avatar(a.doctor.name, a.doctor.id), h('div', { class: 'grow' }, h('h2', {}, a.doctor.name), h('small', {}, [a.doctor.specialty, a.doctor.room].filter(Boolean).join(' · '))),
      liveNow && waiting || turn ? h('span', { class: 'chip ok' }, h('i', { class: 'livedot' }), 'LIVE') : h('span', { class: 'chip' }, t('s_' + a.status))),
    h('div', { class: 'ticket-mid' },
      h('div', {}, h('div', { class: 'tk-label' }, t('your_token')), h('div', { class: 'tk-num num', 'aria-live': 'polite' }, a.token_no)),
      h('div', { style: { textAlign: 'end' } }, h('div', { class: 'tk-label' }, fmtDay(a.slot_time, t)), h('div', { class: 'num tnum', style: { fontSize: '28px', fontWeight: 700, lineHeight: 1.1 } }, fmtTime(a.slot_time)), h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '6px' } }, chips))),
    h('div', { class: 'journey', role: 'img', 'aria-label': t('j_booked') }, ['j_booked', 'j_arrived', 'j_doctor', 'j_done'].map((k, i) => h('div', { class: 'jstep' + (i < step ? ' done' : i === step ? ' cur' : '') }, t(k)))),
    waiting && [h('div', { class: 'tear' }, h('i')),
      h('div', { class: 'ticket-stats' },
        h('div', { class: 'stat' }, h('b', { class: 'num' }, a.now_serving ?? '–'), h('span', {}, t('now_serving'))),
        h('div', { class: 'stat' }, h('b', { class: 'num' }, a.ahead ?? '–'), h('span', {}, t('ahead'))),
        h('div', { class: 'stat' }, h('b', { class: 'num' }, a.eta_min != null && liveNow ? [String(a.eta_min), h('small', {}, ' ' + t('min'))] : '–'), h('span', {}, t('est_wait')))),
      h('div', { class: 'strip' }, h('div', { class: 'pill now' }, a.now_serving ? h('small', {}, t('now').toUpperCase()) : null, a.now_serving ?? '–'), h('div', { class: 'pill gap' }, a.ahead > 0 ? t('ahead_n', { n: a.ahead }) : '→'), h('div', { class: 'pill me' }, h('small', {}, t('you').toUpperCase()), a.token_no))],
    h('div', { class: 'ticket-foot stack-s' }, statusBanner(a, liveNow), ticketActions(a, settings)));
}

function statusBanner(a, liveNow) {
  const room = a.doctor.room || a.doctor.name;
  const out = [];
  if (a.status === 'called') out.push(banner('ok', 'bell', t('b_called', { room })));
  else if (a.status === 'completed') out.push(banner('ok', 'check', t('b_done')));
  else if (a.status === 'checked_in') out.push(banner('blue', 'check', t('b_checked_in')));
  else if (a.status === 'booked') {
    if (a.grace_left_s != null && liveNow) out.push(banner('coral', 'alert', [t('b_grace'), h('span', { class: 'count countdown', 'data-until': a.now + a.grace_left_s * 1000 }, mmss(a.grace_left_s)), t('b_grace_tail', { n: S.cfg?.pushback_positions ?? 3 })]));
    else if (a.push_count > 0) out.push(banner('amber', 'clock', t('b_pushed', { n: a.token_no, time: fmtTime(a.slot_time) })));
    else if (a.pulled) out.push(banner('amber', 'bolt', t('b_pulled', { time: fmtTime(a.slot_time) })));
    else if (a.checkin.can_now) out.push(banner('', 'scan', t('b_can_scan')));
    else out.push(banner('', 'clock', t('b_before', { time: fmtTime(a.checkin.opens_at) })));
  }
  if (a.session.status === 'scheduled' && (a.status === 'booked' || a.status === 'checked_in')) out.push(banner('', 'clock', t('b_opens', { time: fmtTime(a.session.start_ms) })));
  if (a.session.status === 'paused') out.push(banner('amber', 'pause', t('b_paused')));
  if (a.session.delay_minutes > 0 && (a.status === 'booked' || a.status === 'checked_in')) out.push(banner('amber', 'clock', t('b_delay', { n: a.session.delay_minutes })));
  return h('div', { class: 'stack-s' }, out);
}
const banner = (kind, ic, ...body) => h('div', { class: 'banner ' + kind }, icon(ic, 20), h('div', { class: 'grow' }, body));

function ticketActions(a, settings) {
  const row = [];
  if (a.status === 'booked') row.push(h('button', { class: a.checkin.can_now || a.grace_left_s != null ? 'btn hero' : 'btn soft block', onclick: openScanner }, icon('scan', 22), t('scan_qr')));
  if (!settings && (a.status === 'booked' || a.status === 'checked_in')) row.push(h('a', { href: '#/token/' + a.id, class: 'btn ghost block sm' }, icon('gear', 17), t('details')));
  return h('div', { class: 'stack-s' }, row);
}

function offerCard(o) {
  const body = o.kind === 'upgrade' ? t('offer_up', { time: fmtTime(o.slot_time), n: o.token_no }) : t('offer_wl', { doctor: o.doctor, time: fmtTime(o.slot_time), n: o.token_no });
  const respond = async (what) => {
    const r = await act(() => api(`/api/offers/${o.id}/${what}`, { method: 'POST' }));
    if (r && what === 'accept') toast(t('moved_ok', { n: r.appointment.token_no }), { kind: 'ok' });
    await refreshMine(); render();
  };
  return h('div', { class: 'card', style: { background: 'var(--amber-l)', borderColor: 'transparent' } },
    h('div', { class: 'row', style: { alignItems: 'flex-start' } }, icon('bolt', 22), h('div', { class: 'grow' }, h('b', {}, t('offer_t')), h('p', { class: 'ink2', style: { margin: '2px 0 8px' } }, body),
      h('small', { class: 'muted' }, t('offer_left') + ' ', h('b', { class: 'countdown', 'data-until': o.expires_at }, mmss(Math.round((o.expires_at - nowMs()) / 1000)))))),
    h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { class: 'btn grow', onclick: () => respond('accept') }, t('accept')), h('button', { class: 'btn ghost', onclick: () => respond('decline') }, t('decline'))));
}

/* ------------------------------------------------------------------ token detail */
function tokenView(id) {
  const a = [...(S.mine?.active || []), ...(S.mine?.past || [])].find(x => x.id === id);
  if (!a) return h('div', { class: 'card empty' }, t('no_hist'), h('p', {}, h('a', { href: '#/' }, t('back'))));
  const box = h('div', { class: 'stack' }, h('a', { href: '#/', class: 'btn ghost sm', style: { alignSelf: 'flex-start' } }, icon('back', 16), t('back')), ticketCard(a, { settings: true }));
  const active = a.status === 'booked' || a.status === 'checked_in';
  if (!active) return box;
  const patch = async (body) => { await act(() => api('/api/appointments/' + a.id, { method: 'PATCH', body }), { ok: t('saved') }); await refreshMine(); render(); };
  const seg = h('div', { class: 'seg' }, [1, 2, 3].map(n => h('button', { class: a.alert_at === n ? 'on' : '', onclick: () => patch({ alert_at: n }) }, t('alert_n', { n }))));
  const trav = h('select', { class: 'input sm', style: { width: 'auto' }, onchange: (e) => patch({ travel_min: e.target.value === '' ? null : +e.target.value }) },
    [['', t('travel_off')], ...[10, 15, 20, 30, 45, 60, 90].map(n => [String(n), `${n} ${t('min')}`])].map(([v, l]) => h('option', { value: v, selected: String(a.travel_min ?? '') === v }, l)));
  const earlier = h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: a.want_earlier, onchange: (e) => patch({ want_earlier: e.target.checked }) }), h('i'));
  box.append(h('div', { class: 'card' },
    h('div', { class: 'setting', style: { display: 'block' } }, h('b', {}, t('alert_title')), h('small', { class: 'muted', style: { display: 'block', margin: '2px 0 10px' } }, t('alert_d')), seg),
    h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', {}, t('travel_title')), h('small', {}, t('travel_d'))), trav),
    h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', {}, t('earlier_title')), h('small', {}, t('earlier_d'))), earlier)));
  const link = `${location.origin}/t/${a.track_code}`;
  box.append(h('div', { class: 'card' }, h('div', { class: 'row', style: { alignItems: 'flex-start' } },
    h('img', { src: `/api/track/${a.track_code}/qr.svg`, width: 96, height: 96, alt: 'QR', style: { borderRadius: '12px', background: '#fff', padding: '4px', border: '1px solid var(--line)' } }),
    h('div', { class: 'grow' }, h('b', {}, t('track_link')), h('p', { class: 'notice', style: { margin: '2px 0 8px' } }, t('reception_qr')),
      h('button', { class: 'btn ghost sm', onclick: async () => { try { await navigator.clipboard.writeText(link); toast(t('copied'), { kind: 'ok' }); } catch { toast(link); } } }, icon('copy', 15), t('copy_link'))))));
  box.append(h('button', { class: 'btn danger block', onclick: () => confirmSheet({ title: t('cancel_q'), body: t('cancel_d'), yes: t('yes_cancel'), no: t('keep'), danger: true, onYes: async () => { await act(() => api(`/api/appointments/${a.id}/cancel`, { method: 'POST' }), { ok: t('s_cancelled') }); await refreshMine(); location.hash = '#/'; render(); } }) }, icon('x', 18), t('cancel_token')));
  return box;
}

/* ------------------------------------------------------------------ booking */
function bookView() {
  const box = h('div', { class: 'stack' }, h('h1', { class: 'title', style: { padding: '4px 4px 0' } }, t('choose_doctor')));
  const body = h('div', { class: 'stack' }, [1, 2].map(() => h('div', { class: 'card skeleton', style: { height: '120px' } })));
  box.append(body, h('p', { class: 'notice', style: { padding: '0 6px' } }, t('booking_note', { n: S.cfg?.booking_lead_min ?? 10 })));
  api('/api/doctors').then(({ doctors }) => {
    if (!doctors.length) return mount(body, h('div', { class: 'card empty' }, t('no_sessions')));
    mount(body, doctors.map(d => h('div', { class: 'card' },
      h('div', { class: 'row' }, avatar(d.name, d.id, 52), h('div', { class: 'grow' }, h('h3', {}, d.name), h('small', { class: 'muted' }, [d.specialty, d.room].filter(Boolean).join(' · '))), d.fee ? h('span', { class: 'chip' }, `${t('rs')} ${d.fee}`) : null),
      d.bio && h('p', { class: 'ink2', style: { margin: '10px 0 0', fontSize: '13.5px' } }, d.bio),
      h('div', { class: 'stack-s', style: { marginTop: '12px' } }, d.sessions.length ? d.sessions.map(s => h('a', { class: 'sess', href: '#/slots/' + s.id },
        h('div', {}, h('b', {}, `${fmtDay(s.start_ms, t)} · ${fmtTime(s.start_ms)} – ${fmtTime(s.end_ms)}`), h('small', {}, s.status === 'live' ? t('session_started') : s.delay_minutes ? t('b_delay', { n: s.delay_minutes }) : `${s.slot_minutes} ${t('min')}`)),
        s.free > 0 ? h('span', { class: 'chip brand' }, t('free_n', { n: s.free })) : h('span', { class: 'chip coral' }, t('full')))) : h('p', { class: 'muted notice' }, t('no_sessions'))))));
  }).catch(e => mount(body, h('div', { class: 'card empty' }, e.message)));
  return box;
}

function slotsView(sid) {
  const box = h('div', { class: 'stack' });
  const body = h('div', { class: 'stack' }, h('div', { class: 'card skeleton', style: { height: '260px' } }));
  box.append(h('a', { href: '#/book', class: 'btn ghost sm', style: { alignSelf: 'flex-start' } }, icon('back', 16), t('back')), body);
  const load = async () => {
    let d; try { d = await api(`/api/sessions/${sid}/slots`); } catch (e) { return mount(body, h('div', { class: 'card empty' }, e.message)); }
    const free = d.slots.filter(s => s.state === 'free').length;
    const grid = h('div', { class: 'slots' }, d.slots.map(s => {
      const el = h('button', { class: `slot ${s.mine ? 'mine' : s.state}`, disabled: s.state !== 'free', 'aria-label': `${fmtTime(s.time)} ${s.state}`, onclick: () => { $$('.slot.on', grid).forEach(x => x.classList.remove('on')); el.classList.add('on'); openConfirm(d, s, load); } },
        h('span', { class: 'tnum' }, fmtTime(s.time)), h('small', {}, s.mine ? t('legend_you') : s.state === 'free' ? `#${s.token}` : s.state === 'held' ? '⏳' : ''));
      return el;
    }));
    mount(body,
      h('div', { class: 'card' }, h('div', { class: 'row' }, avatar(d.doctor.name, d.doctor.id, 52), h('div', { class: 'grow' }, h('h3', {}, d.doctor.name), h('small', { class: 'muted' }, [d.doctor.specialty, d.doctor.room].filter(Boolean).join(' · '))),
        h('div', { style: { textAlign: 'end' } }, h('b', {}, fmtDay(d.session.start_ms, t)), h('small', { class: 'muted', style: { display: 'block' } }, `${fmtTime(d.session.start_ms)} – ${fmtTime(d.session.end_ms)}`)))),
      free ? h('div', { class: 'card' }, h('div', { class: 'row sb', style: { marginBottom: '12px' } }, h('b', {}, t('pick_slot')), h('div', { class: 'legend' }, h('span', { class: 'f' }, h('i'), t('legend_free')), h('span', { class: 't' }, h('i'), t('legend_taken')))), grid)
        : h('div', { class: 'card' }, d.my_waitlist ? h('div', { class: 'stack-s' }, h('div', { class: 'banner' }, icon('users', 20), h('div', {}, h('b', {}, t('on_wl')), h('div', {}, t('on_wl_d')))),
          h('button', { class: 'btn ghost block', onclick: async () => { await act(() => api(`/api/waitlist/${d.my_waitlist.id}/leave`, { method: 'POST' })); await refreshMine(); load(); } }, t('leave_wl')))
          : h('div', { class: 'stack-s' }, h('h3', {}, t('slot_full_t')), h('p', { class: 'ink2' }, t('slot_full_d')), h('button', { class: 'btn block', onclick: async () => { const r = await act(() => api('/api/waitlist', { method: 'POST', body: { session_id: sid } }), { ok: t('wl_joined') }); if (r) { await refreshMine(); load(); } } }, icon('users', 18), t('join_wl')))));
  };
  load();
  return box;
}

function openConfirm(d, slot, reload) {
  let alertAt = 2, travel = '', earlier = true;
  const seg = h('div', { class: 'seg' }); const drawSeg = () => mount(seg, [1, 2, 3].map(n => h('button', { type: 'button', class: alertAt === n ? 'on' : '', onclick: () => { alertAt = n; drawSeg(); } }, t('alert_n', { n }))));
  drawSeg();
  const trav = h('select', { class: 'input sm', style: { width: 'auto' }, onchange: (e) => { travel = e.target.value; } }, [['', t('travel_off')], ...[10, 15, 20, 30, 45, 60].map(n => [String(n), `${n} ${t('min')}`])].map(([v, l]) => h('option', { value: v }, l)));
  const sw = h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { earlier = e.target.checked; } }), h('i'));
  const btn = h('button', { class: 'btn hero', onclick: async () => {
    btn.disabled = true;
    const r = await act(() => api('/api/appointments', { method: 'POST', body: { session_id: d.session.id, slot_time: slot.time, alert_at: alertAt, travel_min: travel === '' ? null : +travel, want_earlier: earlier } }));
    if (!r) { btn.disabled = false; closeSheet(); reload(); return; }
    closeSheet(); toast(t('booked_ok'), { kind: 'ok' }); askNotifyPermission(); await refreshMine(); location.hash = '#/'; render();
  } }, icon('check', 22), t('confirm'));
  openSheet(h('div', { class: 'stack' },
    h('div', { class: 'row' }, h('div', {}, h('div', { class: 'tk-label' }, t('confirm_t')), h('div', { class: 'tk-num num', style: { fontSize: '64px' } }, '#' + slot.token)), h('div', { class: 'grow', style: { textAlign: 'end' } }, h('b', {}, d.doctor.name), h('div', { class: 'ink2' }, `${fmtDay(slot.time, t)} · ${fmtTime(slot.time)}`))),
    h('div', { class: 'card', style: { boxShadow: 'none' } },
      h('div', { class: 'setting', style: { display: 'block' } }, h('b', {}, t('alert_title')), h('small', { class: 'muted', style: { display: 'block', margin: '2px 0 10px' } }, t('alert_d')), seg),
      h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', {}, t('travel_title')), h('small', {}, t('travel_d'))), trav),
      h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('b', {}, t('earlier_title')), h('small', {}, t('earlier_d'))), sw)),
    btn));
}

/* ------------------------------------------------------------------ tokens, inbox, profile */
function tokensView() {
  const m = S.mine || { active: [], past: [] };
  const row = (a) => h('a', { href: '#/token/' + a.id, class: 'card row dcard', style: { marginTop: '10px' } }, avatar(a.doctor.name, a.doctor.id), h('div', { class: 'grow' }, h('b', {}, a.doctor.name), h('small', { class: 'muted', style: { display: 'block' } }, `${fmtDay(a.slot_time, t)} · ${fmtTime(a.slot_time)}`)),
    h('div', { style: { textAlign: 'end' } }, h('div', { class: 'num', style: { fontFamily: 'var(--display)', fontSize: '24px', fontWeight: 700 } }, '#' + a.token_no), h('span', { class: 'chip ' + ({ completed: 'ok', cancelled: '', expired: 'coral', booked: 'brand', checked_in: 'blue', called: 'ok' }[a.status] || '') }, t('s_' + a.status))));
  return h('div', {}, h('h1', { class: 'title', style: { padding: '4px 4px 0' } }, t('hist_t')),
    m.active.length ? [h('div', { class: 'h-sec' }, t('hist_active')), m.active.map(row)] : null,
    h('div', { class: 'h-sec' }, t('hist_past')), m.past.length ? m.past.map(row) : h('div', { class: 'card empty' }, icon('ticket', 36), h('p', {}, t('no_hist'))));
}

function inboxView() {
  const body = h('div', { class: 'card' }, h('div', { class: 'skeleton', style: { height: '90px' } }));
  api('/api/notifications').then(async ({ items }) => {
    const ic = { booked: 'check', walkin: 'ticket', reminder: 'clock', alert: 'bell', leave_now: 'run', your_turn: 'bolt', moved_up: 'bolt', shift: 'list', pushed_back: 'clock', pushed_end: 'clock', priority: 'star', offer: 'bolt', offer_waitlist: 'bolt', moved_earlier: 'check', delay: 'clock', delay_clear: 'check', cancelled: 'x', expired: 'x', paused: 'pause' };
    mount(body, items.length ? items.map(n => h('div', { class: 'item' + (n.status === 'sent' ? ' unread' : '') }, h('div', { class: 'ic' }, icon(ic[n.kind] || 'bell', 19)), h('div', { class: 'grow' }, h('b', {}, n.title), h('p', {}, n.body), h('small', {}, `${fmtDay(n.created_at, t)} · ${fmtTime(n.created_at)}`)))) : h('div', { class: 'empty' }, icon('bell', 40), h('p', {}, t('no_alerts'))));
    if (S.unread > 0) { await api('/api/notifications/read', { method: 'POST' }).catch(() => {}); S.unread = 0; $('.topbar .dot')?.remove(); $('.nav .badge')?.remove(); }
  }).catch(e => mount(body, h('div', { class: 'empty' }, e.message)));
  return h('div', {}, h('h1', { class: 'title', style: { padding: '4px 4px 12px' } }, t('inbox_t')), body);
}

function meView() {
  const u = S.user;
  const save = async (body) => { const r = await act(() => api('/api/me', { method: 'PATCH', body }), { ok: t('saved') }); if (r) { S.user = r.user; render(); } };
  const ch = (ic, label, desc, key, on, disabled) => h('div', { class: 'setting' }, h('div', { class: 'item', style: { padding: 0, border: 0 } }, h('div', { class: 'ic' }, icon(ic, 19))), h('div', { class: 'grow' }, h('b', {}, label), h('small', {}, desc)),
    h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: on, disabled, onchange: (e) => save({ [key]: e.target.checked }) }), h('i')));
  return h('div', { class: 'stack' },
    h('div', { class: 'card row' }, avatar(u.name, u.id, 56), h('div', { class: 'grow' }, h('h2', {}, u.name), h('small', { class: 'muted' }, u.phone))),
    u.no_show_count > 0 && h('div', { class: 'banner amber' }, icon('info', 20), t('strikes', { n: u.no_show_count, m: 3 })),
    h('div', { class: 'card' }, h('h3', { style: { marginBottom: '12px' } }, t('notif_t')),
      ch('bell', t('ch_inapp'), t('ch_inapp_d'), 'x', true, true), ch('sms', t('ch_sms'), t('ch_sms_d'), 'notify_sms', u.notify_sms), ch('wa', t('ch_wa'), t('ch_wa_d'), 'notify_whatsapp', u.notify_whatsapp),
      ch('mail', t('ch_mail'), u.email || t('ch_mail_d'), 'notify_email', u.notify_email, !u.email),
      'Notification' in window && Notification.permission === 'default' && h('button', { class: 'btn soft block sm', style: { marginTop: '10px' }, onclick: async () => { await askNotifyPermission(); render(); } }, icon('bell', 16), t('allow_notif'))),
    h('div', { class: 'card' }, h('div', { class: 'row sb' }, h('b', {}, t('language')), h('div', { class: 'seg' }, h('button', { class: getLang() === 'en' ? 'on' : '', onclick: () => switchLang('en') }, 'English'), h('button', { class: getLang() === 'ur' ? 'on' : '', onclick: () => switchLang('ur') }, 'اردو')))),
    h('button', { class: 'btn ghost block', onclick: pwSheet }, icon('gear', 18), t('change_pw')),
    h('button', { class: 'btn danger block', onclick: async () => { await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); stopStream(); S.user = null; S.mine = null; location.hash = '#/login'; render(); } }, icon('out', 18), t('logout')));
}
function pwSheet() {
  const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' }), nw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: 6 });
  openSheet(h('div', { class: 'stack' }, h('h3', {}, t('change_pw')), h('label', { class: 'field' }, h('span', {}, t('cur_pw')), cur), h('label', { class: 'field' }, h('span', {}, t('new_pw')), nw),
    h('button', { class: 'btn block', onclick: async () => { const r = await act(() => api('/api/me', { method: 'PATCH', body: { password: nw.value, current_password: cur.value } }), { ok: t('saved') }); if (r) closeSheet(); } }, t('save'))));
}

/* ------------------------------------------------------------------ check-in */
function checkinView(code) {
  const box = h('div', { class: 'stack' }, h('div', { class: 'card empty' }, h('span', { class: 'spin' }), h('p', { style: { marginTop: '10px' } }, t('ci_t'))));
  if (!S.user) { try { sessionStorage.setItem('ta_pending_checkin', code || ''); } catch { /* ignore */ } setTimeout(() => { location.hash = '#/login'; render(); }, 0); return box; }
  api('/api/checkin', { method: 'POST', body: { code } }).then(async (r) => {
    await refreshMine(); const a = r.appointments[0];
    mount(box, h('div', { class: 'card', style: { textAlign: 'center', padding: '34px 20px' } },
      h('div', { style: { width: '84px', height: '84px', margin: '0 auto 14px', borderRadius: '50%', background: 'var(--ok-l)', color: 'var(--ok)', display: 'grid', placeItems: 'center' } }, icon('check', 46)),
      h('h1', { class: 'title' }, a.status === 'called' ? t('b_called', { room: a.doctor.room || a.doctor.name }) : t('ci_ok')), h('p', { class: 'lead', style: { margin: '8px 0 6px' } }, a.status === 'called' ? '' : t('ci_ok_d')),
      h('div', { class: 'tk-num num', style: { margin: '10px 0' } }, a.token_no), h('a', { class: 'btn block', href: '#/' }, t('nav_home'))));
  }).catch(e => mount(box, h('div', { class: 'card', style: { textAlign: 'center', padding: '30px 20px' } }, h('div', { style: { color: 'var(--coral)' } }, icon('alert', 44)), h('h2', { style: { margin: '10px 0 6px' } }, e.message),
    h('div', { class: 'stack-s', style: { marginTop: '14px' } }, h('button', { class: 'btn block', onclick: openScanner }, icon('scan', 20), t('scan_qr')), h('a', { class: 'btn ghost block', href: '#/' }, t('nav_home'))))));
  return box;
}
function extractCode(text) { const m = /([0-9a-z]{1,10}\.[A-Za-z0-9_-]{16})/.exec(String(text)); return m ? m[1] : null; }
function openScanner() {
  const video = h('video', { playsinline: true, muted: true, autoplay: true });
  const msg = h('div', { class: 'msg' }, t('ci_hint'));
  let stream, raf, stopped = false;
  const stop = () => { stopped = true; cancelAnimationFrame(raf); stream?.getTracks().forEach(x => x.stop()); ov.remove(); };
  const ov = h('div', { class: 'scan', role: 'dialog', 'aria-label': t('scan_qr') }, video, h('div', { class: 'bar' }, h('b', {}, t('scan_qr')), h('button', { class: 'iconbtn', onclick: stop, 'aria-label': t('close') }, icon('x', 20))), h('div', { class: 'frame' }, h('i', { class: 'beam' })), msg);
  document.body.append(ov);
  if (!navigator.mediaDevices?.getUserMedia || !window.jsQR) { msg.textContent = t('ci_nocam'); return; }
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
  const loop = () => {
    if (stopped) return;
    if (video.readyState >= 2 && video.videoWidth) {
      const sc = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight)); cv.width = Math.round(video.videoWidth * sc); cv.height = Math.round(video.videoHeight * sc);
      ctx.drawImage(video, 0, 0, cv.width, cv.height);
      const img = ctx.getImageData(0, 0, cv.width, cv.height), r = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      const code = r && extractCode(r.data);
      if (code) { stop(); const target = '#/checkin/' + code; if (location.hash === target) render(); else location.hash = target; return; }
    }
    raf = requestAnimationFrame(loop);
  };
  navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false })
    .then((s) => { if (stopped) { s.getTracks().forEach(x => x.stop()); return; } stream = s; video.srcObject = s; video.play().catch(() => {}); loop(); })
    .catch(() => { msg.textContent = t('ci_nocam'); });
}

/* ------------------------------------------------------------------ sheets + confirm */
function openSheet(content) {
  closeSheet();
  const bg = h('div', { class: 'sheet-bg', onclick: (e) => { if (e.target === bg) closeSheet(); } }, h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'grab' }), content));
  document.body.append(bg);
}
function closeSheet() { $('.sheet-bg')?.remove(); }
function confirmSheet({ title, body, yes, no, danger, onYes }) {
  openSheet(h('div', { class: 'stack' }, h('h2', {}, title), h('p', { class: 'ink2' }, body),
    h('button', { class: 'btn block ' + (danger ? 'danger' : ''), onclick: async () => { closeSheet(); await onYes(); } }, yes), h('button', { class: 'btn ghost block', onclick: closeSheet }, no)));
}

/* ------------------------------------------------------------------ clock ticker */
setInterval(() => {
  const n = nowMs();
  $$('[data-until]').forEach(el => {
    const s = Math.round((+el.dataset.until - n) / 1000); el.textContent = mmss(s);
    if (s <= -2 && !el.dataset.fired) { el.dataset.fired = '1'; refreshMine().then(softRender); }
  });
}, 1000);

/* ------------------------------------------------------------------ boot */
(async function boot() {
  try { S.cfg = await api('/api/config'); setClock(S.cfg); } catch { S.cfg = {}; }
  try { S.user = (await api('/api/me')).user; } catch { /* signed out */ }
  initLang(S.user?.lang);
  if (S.user) { await refreshMine(); startStream(); }
  render();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.user) refreshMine().then(softRender); });
})();
