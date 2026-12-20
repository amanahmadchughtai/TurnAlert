import os from 'node:os';
// TurnAlert HTTP server: JSON API + Server-Sent Events + static files. No framework, no build step.
import http from 'node:http';
import { readFileSync, existsSync, statSync, createReadStream } from 'node:fs';
import { join, extname, normalize, sep, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { DB } from './src/db.js';
import * as E from './src/engine.js';
import { hashPassword, verifyPassword, normPhone, createAuthSession, userFromToken, destroyAuthSession, publicUser, Limiter } from './src/auth.js';
import { makeCode, verifyCode } from './src/qr.js';
import { deliverPending, providersConfigured } from './src/notify.js';
import { report } from './src/reports.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const PAGES = { '/': 'index.html', '/staff': 'staff.html', '/display': 'display.html', '/slip': 'slip.html' };
const COOKIE = 'ta_sid';

const SETTING_RULES = {
  grace_min: [1, 30], pulled_grace_min: [1, 30], pushback_positions: [1, 10], max_pushbacks: [0, 10], early_window_min: [0, 120],
  booking_lead_min: [0, 240], offer_ttl_min: [1, 30], reminder_min: [0, 720], auto_call: [0, 1], auto_start: [0, 1], strike_limit: [0, 20],
  default_alert_at: [1, 3], booking_days: [1, 30], allow_overflow: [0, 1], max_overflow: [0, 20],
};
const SETTING_TEXT = { clinic_name: 80, clinic_phone: 30, base_url: 200 };

export function createServer({ dbFile = process.env.DB_FILE || join(ROOT, 'data', 'turnalert.db'), db = null, demo = process.env.DEMO_MODE === '1', autoTick = true, quiet = false } = {}) {
  db = db || new DB(dbFile);
  const clock = { offset: 0 };
  const nowMs = () => Date.now() + clock.offset;
  const log = (...a) => { if (!quiet) console.log(...a); };

  // secrets are generated once and kept in the database
  const S0 = E.getSettings(db);
  if (!S0.qr_secret) E.setSetting(db, 'qr_secret', randomBytes(32).toString('base64url'));
  if (!S0.display_key) E.setSetting(db, 'display_key', randomBytes(9).toString('base64url'));

  const loginLimit = new Limiter(8, 10 * 60000), registerLimit = new Limiter(10, 3600000), writeLimit = new Limiter(120, 60000);

  /* ----------------------------------------------------------------- helpers */
  const bad = (msg, code = 'BAD_INPUT', status = 400) => new E.AppError(code, msg, status);
  const str = (v, name, { min = 1, max = 120, optional = false } = {}) => {
    if (v == null || v === '') { if (optional) return null; throw bad(`${name} is required`); }
    if (typeof v !== 'string') throw bad(`${name} must be text`);
    const t = v.trim();
    if (t.length < min || t.length > max) throw bad(`${name} must be ${min}-${max} characters`);
    return t;
  };
  const int = (v, name, lo, hi) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`${name} must be a whole number from ${lo} to ${hi}`); return n; };
  const emailOf = (v) => { if (v == null || v === '') return null; if (typeof v !== 'string' || !/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(v.trim())) throw bad('Email address looks wrong'); return v.trim().toLowerCase(); };
  const phoneOf = (v, optional = false) => { if ((v == null || v === '') && optional) return null; const p = normPhone(v); if (!p) throw bad('Phone number looks wrong. Example: 0300 1234567'); return p; };
  const langOf = (v) => (v === 'ur' ? 'ur' : 'en');
  const origin = (req) => {
    const b = E.getSettings(db).base_url; if (b) return b.replace(/\/$/, '');
    return `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host}`;
  };
  const svgOf = (text, dark = '#0a3d3a') => QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark, light: '#0000' } });

  function staffSession(user, id) {
    const s = E.getSession(db, id); if (!s) throw new E.AppError('NOT_FOUND', 'Session not found', 404);
    if (user.role === 'doctor') {
      const d = db.get('SELECT id FROM doctors WHERE user_id=?', user.id);
      if (!d || d.id !== s.doctor_id) throw new E.AppError('FORBIDDEN', 'This is another doctor\'s session', 403);
    }
    return s;
  }
  function staffAppt(user, id) {
    const a = E.getAppt(db, id); if (!a) throw new E.AppError('NOT_FOUND', 'Token not found', 404);
    staffSession(user, a.session_id); return a;
  }
  const actorOf = (u) => `${u.role}:${u.name}`;
  const stateFor = (id, now) => E.sessionState(db, id, now, { staff: true });

  /* ----------------------------------------------------------------- routes */
  const routes = [];
  const route = (method, path, auth, fn) => {
    const keys = []; const re = new RegExp('^' + path.replace(/:([a-z]+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    routes.push({ method, re, keys, auth, fn });
  };

  /* ---- public / config */
  route('GET', '/api/config', 'public', ({ now }) => {
    const S = E.getSettings(db);
    return { clinic_name: S.clinic_name, clinic_phone: S.clinic_phone, demo, now, tz_offset_min: E.TZ_MIN, early_window_min: S.early_window_min,
      grace_min: S.grace_min, pulled_grace_min: S.pulled_grace_min, pushback_positions: S.pushback_positions, booking_lead_min: S.booking_lead_min, offer_ttl_min: S.offer_ttl_min };
  });

  /* ---- auth */
  route('POST', '/api/auth/register', 'public', ({ body, req, res, now }) => {
    if (!registerLimit.take(req.socket.remoteAddress, now)) throw bad('Too many sign-ups from this device. Try later.', 'RATE_LIMIT', 429);
    const name = str(body.name, 'Name', { min: 2, max: 60 }), phone = phoneOf(body.phone), email = emailOf(body.email);
    const password = str(body.password, 'Password', { min: 6, max: 100 });
    const { hash, salt } = hashPassword(password);
    const ex = db.get('SELECT * FROM users WHERE phone=?', phone);
    let id;
    if (ex) {
      if (ex.pass_hash || ex.role !== 'patient') throw bad('This phone number is already registered. Please sign in.', 'PHONE_TAKEN', 409);
      db.run('UPDATE users SET name=?, email=?, pass_hash=?, pass_salt=?, lang=? WHERE id=?', name, email, hash, salt, langOf(body.lang), ex.id); // claim a reception-created profile
      id = ex.id;
    } else {
      id = Number(db.run('INSERT INTO users(role,name,phone,email,pass_hash,pass_salt,lang,notify_email,created_at) VALUES(?,?,?,?,?,?,?,?,?)', 'patient', name, phone, email, hash, salt, langOf(body.lang), email ? 1 : 0, now).lastInsertRowid);
    }
    setSession(res, req, id, now);
    return { user: publicUser(db.get('SELECT * FROM users WHERE id=?', id)) };
  });
  route('POST', '/api/auth/login', 'public', ({ body, req, res, now }) => {
    const phone = phoneOf(body.phone); const key = req.socket.remoteAddress + '|' + phone;
    if (!loginLimit.take(key, now)) throw bad('Too many attempts. Please wait a few minutes.', 'RATE_LIMIT', 429);
    const u = db.get('SELECT * FROM users WHERE phone=? AND active=1', phone);
    if (!u || !verifyPassword(String(body.password ?? ''), u.pass_hash, u.pass_salt)) throw bad('Phone number or password is incorrect', 'LOGIN_FAILED', 401);
    loginLimit.reset(key);
    setSession(res, req, u.id, now);
    return { user: publicUser(u) };
  });
  route('POST', '/api/auth/logout', 'public', ({ req, res }) => { destroyAuthSession(db, cookies(req)[COOKIE]); res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`); return { ok: true }; });
  route('GET', '/api/me', 'optional', ({ user }) => ({ user: publicUser(user) }));
  route('PATCH', '/api/me', 'user', ({ user, body }) => {
    const f = {};
    if (body.name !== undefined) f.name = str(body.name, 'Name', { min: 2, max: 60 });
    if (body.email !== undefined) f.email = emailOf(body.email);
    if (body.lang !== undefined) f.lang = langOf(body.lang);
    for (const k of ['notify_sms', 'notify_whatsapp', 'notify_email']) if (body[k] !== undefined) f[k] = body[k] ? 1 : 0;
    if (f.notify_email && !(f.email ?? user.email)) throw bad('Add an email address first');
    if (body.password) {
      const pw = str(body.password, 'Password', { min: 6, max: 100 });
      if (!verifyPassword(String(body.current_password ?? ''), user.pass_hash, user.pass_salt)) throw bad('Current password is incorrect', 'LOGIN_FAILED', 401);
      const { hash, salt } = hashPassword(pw); f.pass_hash = hash; f.pass_salt = salt;
    }
    const keys = Object.keys(f);
    if (keys.length) db.run(`UPDATE users SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`, ...keys.map(k => f[k]), user.id);
    return { user: publicUser(db.get('SELECT * FROM users WHERE id=?', user.id)) };
  });

  /* ---- browsing doctors and slots (public) */
  route('GET', '/api/doctors', 'optional', ({ now }) => {
    const S = E.getSettings(db); const today = E.clinicDate(now), last = E.clinicDate(now + S.booking_days * E.DAY);
    return { doctors: db.all('SELECT * FROM doctors WHERE active=1 ORDER BY name').map(d => ({
      id: d.id, name: d.name, specialty: d.specialty, room: d.room, fee: d.fee, bio: d.bio,
      sessions: db.all("SELECT * FROM sessions WHERE doctor_id=? AND status<>'closed' AND date BETWEEN ? AND ? AND end_ms>? ORDER BY start_ms", d.id, today, last, now).map(s => {
        const sl = E.listSlots(db, s.id, now);
        return { id: s.id, date: s.date, start_ms: s.start_ms, end_ms: s.end_ms, slot_minutes: s.slot_minutes, status: s.status, delay_minutes: s.delay_minutes,
          free: sl.filter(x => x.state === 'free').length, total: sl.length };
      }),
    })) };
  });
  route('GET', '/api/sessions/:id/slots', 'optional', ({ params, user, now }) => {
    const s = E.getSession(db, +params.id); if (!s) throw new E.AppError('NOT_FOUND', 'Session not found', 404);
    const d = E.getDoctor(db, s.doctor_id);
    const mine = user ? db.get(`SELECT slot_time FROM appointments WHERE session_id=? AND patient_id=? AND status IN ${E.ACTIVE}`, s.id, user.id) : null;
    const slots = E.listSlots(db, s.id, now).map(x => ({ ...x, mine: !!mine && mine.slot_time === x.time }));
    const wl = user ? db.get("SELECT id,status FROM waitlist WHERE session_id=? AND patient_id=? AND status IN ('waiting','offered')", s.id, user.id) : null;
    return { session: { id: s.id, date: s.date, status: s.status, start_ms: s.start_ms, end_ms: s.end_ms, slot_minutes: s.slot_minutes, delay_minutes: s.delay_minutes },
      doctor: { id: d.id, name: d.name, specialty: d.specialty, room: d.room, fee: d.fee }, slots, my_waitlist: wl, waitlist_size: db.get("SELECT COUNT(*) n FROM waitlist WHERE session_id=? AND status IN ('waiting','offered')", s.id).n };
  });

  /* ---- patient: tokens */
  route('POST', '/api/appointments', 'patient', ({ user, body, now }) => {
    if (!writeLimit.take('book' + user.id, now)) throw bad('Too many requests', 'RATE_LIMIT', 429);
    const a = E.bookSlot(db, { session_id: int(body.session_id, 'Session', 1, 1e9), patient_id: user.id, slot_time: int(body.slot_time, 'Slot', 0, 1e15),
      want_earlier: body.want_earlier !== false, alert_at: body.alert_at, travel_min: body.travel_min === '' ? null : body.travel_min, now });
    return { appointment: E.apptLive(db, a, now) };
  });
  route('GET', '/api/appointments/mine', 'patient', ({ user, now }) => ({ ...E.patientAppointments(db, user.id, now), unread: db.get("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND channel='inapp' AND status='sent'", user.id).n }));
  route('PATCH', '/api/appointments/:id', 'patient', ({ user, params, body, now }) => {
    E.updateAppt(db, +params.id, { patient_id: user.id, alert_at: body.alert_at, want_earlier: body.want_earlier, travel_min: body.travel_min, now });
    return { appointment: E.apptLive(db, E.getAppt(db, +params.id), now) };
  });
  route('POST', '/api/appointments/:id/cancel', 'patient', ({ user, params, now }) => {
    E.cancelAppt(db, +params.id, { now, actor: `patient:${user.id}`, patient_id: user.id });
    return { ok: true };
  });
  route('POST', '/api/checkin', 'patient', ({ user, body, now }) => {
    const S = E.getSettings(db);
    const v = verifyCode(S.qr_secret, String(body.code ?? ''), now, S.qr_window_sec, S.qr_slack);
    if (!v.ok) throw bad(v.reason === 'expired' ? 'This QR code has expired. Please scan the live code on the clinic screen.' : 'This is not a valid clinic QR code.', v.reason === 'expired' ? 'QR_EXPIRED' : 'QR_INVALID');
    const done = E.checkInPatient(db, user.id, { now, via: 'qr' });
    return { appointments: done.map(a => E.apptLive(db, a, now)) };
  });
  route('POST', '/api/waitlist', 'patient', ({ user, body, now }) => {
    E.joinWaitlist(db, { session_id: int(body.session_id, 'Session', 1, 1e9), patient_id: user.id, now }); return { ok: true };
  });
  route('POST', '/api/waitlist/:id/leave', 'patient', ({ user, params, now }) => { E.leaveWaitlist(db, +params.id, { patient_id: user.id, now }); return { ok: true }; });
  route('POST', '/api/offers/:id/:action', 'patient', ({ user, params, now }) => {
    if (!['accept', 'decline'].includes(params.action)) throw bad('Unknown action');
    const r = E.respondOffer(db, +params.id, { patient_id: user.id, accept: params.action === 'accept', now });
    if (r.status === 'expired') throw new E.AppError('OFFER_EXPIRED', r.message, 409);
    return { status: r.status, appointment: r.appt ? E.apptLive(db, r.appt, now) : null };
  });

  /* ---- notifications inbox */
  route('GET', '/api/notifications', 'user', ({ user }) => ({
    items: db.all("SELECT id,kind,title,body,status,created_at,appt_id FROM notifications WHERE user_id=? AND channel='inapp' ORDER BY id DESC LIMIT 40", user.id),
  }));
  route('POST', '/api/notifications/read', 'user', ({ user }) => { db.run("UPDATE notifications SET status='read' WHERE user_id=? AND channel='inapp' AND status='sent'", user.id); return { ok: true }; });

  /* ---- public live tracking by link (works for walk-ins with no account) */
  route('GET', '/api/track/:code', 'public', ({ params, now }) => E.trackView(db, params.code, now));
  route('GET', '/api/track/:code/qr.svg', 'public', async ({ params, req, res }) => {
    if (!db.get('SELECT 1 x FROM appointments WHERE track_code=?', params.code)) throw new E.AppError('NOT_FOUND', 'Not found', 404);
    send(res, 200, await svgOf(`${origin(req)}/t/${params.code}`), 'image/svg+xml', { 'cache-control': 'private, max-age=3600' }); return RAW;
  });

  /* ---- staff */
  route('GET', '/api/staff/sessions', 'staff', ({ user, query, now }) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(query.date || '') ? query.date : E.clinicDate(now);
    let rows = db.all("SELECT s.*, d.name doctor, d.room, d.specialty, d.user_id duid FROM sessions s JOIN doctors d ON d.id=s.doctor_id WHERE s.date=? OR s.status IN ('live','paused') ORDER BY s.start_ms", date);
    if (user.role === 'doctor') rows = rows.filter(r => r.duid === user.id);
    return { date, sessions: rows.map(r => {
      const c = Object.fromEntries(db.all('SELECT status, COUNT(*) n FROM appointments WHERE session_id=? GROUP BY status', r.id).map(x => [x.status, x.n]));
      return { id: r.id, doctor: r.doctor, room: r.room, specialty: r.specialty, date: r.date, status: r.status, start_ms: r.start_ms, end_ms: r.end_ms, slot_minutes: r.slot_minutes, delay_minutes: r.delay_minutes,
        waiting: (c.booked || 0) + (c.checked_in || 0), serving: c.called || 0, completed: c.completed || 0 };
    }) };
  });
  route('GET', '/api/staff/sessions/:id', 'staff', ({ user, params, now }) => { staffSession(user, +params.id); return stateFor(+params.id, now); });
  route('POST', '/api/staff/sessions/:id/:action', 'staff', ({ user, params, body, now }) => {
    const id = +params.id; staffSession(user, id); const o = { now, actor: actorOf(user) };
    switch (params.action) {
      case 'start': E.startSession(db, id, o); break;
      case 'pause': E.pauseSession(db, id, o); break;
      case 'resume': E.resumeSession(db, id, o); break;
      case 'close': E.closeSession(db, id, o); break;
      case 'delay': E.postDelay(db, id, body.minutes, o); break;
      case 'call-next': E.callNext(db, id, { ...o, appt_id: body.appt_id ? +body.appt_id : null }); break;
      case 'walkin': {
        const phone = phoneOf(body.phone, true);
        const existing = phone ? db.get("SELECT id FROM users WHERE phone=? AND role='patient'", phone) : null;
        const a = E.addWalkIn(db, { session_id: id, name: str(body.name, 'Name', { min: 1, max: 80 }), phone, patient_id: existing?.id ?? null, lang: langOf(body.lang),
          priority_reason: body.priority_reason ? str(body.priority_reason, 'Reason', { max: 120 }) : null, now, actor: actorOf(user) });
        return { ...stateFor(id, now), created: { id: a.id, token_no: a.token_no, track_code: a.track_code } };
      }
      case 'book': { // reception books for someone on the phone
        const phone = phoneOf(body.phone), name = str(body.name, 'Name', { min: 1, max: 80 });
        let u = db.get("SELECT * FROM users WHERE phone=? AND role='patient'", phone);
        if (!u) { const rid = Number(db.run('INSERT INTO users(role,name,phone,lang,created_at) VALUES(?,?,?,?,?)', 'patient', name, phone, langOf(body.lang), now).lastInsertRowid); u = db.get('SELECT * FROM users WHERE id=?', rid); }
        const a = E.bookSlot(db, { session_id: id, patient_id: u.id, slot_time: int(body.slot_time, 'Slot', 0, 1e15), source: 'phone', want_earlier: true, now });
        return { ...stateFor(id, now), created: { id: a.id, token_no: a.token_no, track_code: a.track_code } };
      }
      default: throw bad('Unknown action');
    }
    return stateFor(id, now);
  });
  route('GET', '/api/staff/sessions/:id/slots', 'staff', ({ user, params, now }) => { staffSession(user, +params.id); return { slots: E.listSlots(db, +params.id, now) }; });
  route('POST', '/api/staff/appointments/:id/:action', 'staff', ({ user, params, body, now }) => {
    const a = staffAppt(user, +params.id); const o = { now, actor: actorOf(user) };
    switch (params.action) {
      case 'arrive': E.checkIn(db, a.id, { ...o, via: 'reception', force: true }); break;
      case 'call': E.callNext(db, a.session_id, { ...o, appt_id: a.id }); break;
      case 'complete': E.completeAppt(db, a.id, o); break;
      case 'pushback': E.staffPushBack(db, a.id, o); break;
      case 'priority': E.prioritize(db, a.id, { ...o, reason: str(body.reason, 'Reason', { max: 120, optional: true }) || 'Priority' }); break;
      case 'noshow': E.markNoShow(db, a.id, o); break;
      case 'cancel': E.cancelAppt(db, a.id, o); break;
      default: throw bad('Unknown action');
    }
    return stateFor(a.session_id, now);
  });
  route('POST', '/api/staff/scan', 'staff', ({ user, body, now }) => { // reception scans a patient's token QR
    const m = /([a-z0-9]{8})\/?$/.exec(String(body.text || '')); if (!m) throw bad('Not a TurnAlert token QR');
    const a = db.get('SELECT * FROM appointments WHERE track_code=?', m[1]); if (!a) throw new E.AppError('NOT_FOUND', 'Token not found', 404);
    staffSession(user, a.session_id);
    const r = E.checkIn(db, a.id, { now, via: 'reception-scan', force: true, actor: actorOf(user) });
    return { appointment: E.apptLive(db, r.appt, now), already: r.already, state: stateFor(a.session_id, now) };
  });
  route('GET', '/api/staff/qr', 'staff', async ({ req, now }) => {
    const S = E.getSettings(db); const code = makeCode(S.qr_secret, now, S.qr_window_sec);
    return { code, url: `${origin(req)}/#/checkin/${code}`, svg: await svgOf(`${origin(req)}/#/checkin/${code}`), expires_in: S.qr_window_sec - Math.floor((now / 1000) % S.qr_window_sec), window: S.qr_window_sec, display_key: S.display_key };
  });
  route('GET', '/api/staff/patients', 'staff', ({ query }) => {
    const q = String(query.q || '').trim(); if (q.length < 3) return { patients: [] };
    const like = '%' + q.replace(/[%_]/g, '') + '%';
    return { patients: db.all("SELECT id,name,phone,no_show_count FROM users WHERE role='patient' AND (phone LIKE ? OR name LIKE ?) ORDER BY name LIMIT 8", like, like) };
  });

  /* ---- waiting-room display (screen is authorised by a secret key in its URL) */
  const displayOK = (q) => q.k && q.k === E.getSettings(db).display_key;
  async function displayPayload(req, now) {
    const S = E.getSettings(db); const today = E.clinicDate(now);
    const rows = db.all("SELECT s.id FROM sessions s WHERE (s.date=? AND s.status<>'closed') OR s.status IN ('live','paused') ORDER BY s.start_ms", today);
    const code = makeCode(S.qr_secret, now, S.qr_window_sec);
    return { clinic: S.clinic_name, now, window: S.qr_window_sec, expires_in: S.qr_window_sec - Math.floor((now / 1000) % S.qr_window_sec),
      qr_svg: await svgOf(`${origin(req)}/#/checkin/${code}`), early_window_min: S.early_window_min,
      sessions: rows.map(r => { const st = E.sessionState(db, r.id, now);
        return { ...st, queue: st.queue.slice(0, 6).map(q => ({ token_no: q.token_no, slot_time: q.slot_time, status: q.status, pulled: q.pulled, late: q.push_count > 0, priority: q.priority })) }; }) };
  }
  route('GET', '/api/display', 'public', async ({ query, req, now }) => { if (!displayOK(query)) throw new E.AppError('FORBIDDEN', 'Invalid display key', 403); return displayPayload(req, now); });

  /* ---- admin */
  route('GET', '/api/admin/overview', 'admin', ({ now }) => {
    const S = E.getSettings(db);
    return { settings: Object.fromEntries(Object.entries(S).filter(([k]) => !['qr_secret'].includes(k))), providers: providersConfigured(), demo, now,
      doctors: db.all('SELECT d.*, u.phone login_phone FROM doctors d LEFT JOIN users u ON u.id=d.user_id ORDER BY d.name'),
      schedules: db.all('SELECT sc.*, d.name doctor FROM schedules sc JOIN doctors d ON d.id=sc.doctor_id WHERE sc.active=1 ORDER BY sc.weekday, sc.start'),
      staff: db.all("SELECT id,name,phone,role,active FROM users WHERE role<>'patient' ORDER BY role, name"),
      patients: db.get("SELECT COUNT(*) n FROM users WHERE role='patient'").n };
  });
  route('PUT', '/api/admin/settings', 'admin', ({ body }) => {
    for (const [k, v] of Object.entries(body)) {
      if (SETTING_RULES[k]) E.setSetting(db, k, int(v, k, ...SETTING_RULES[k]));
      else if (SETTING_TEXT[k] !== undefined) E.setSetting(db, k, typeof v === 'string' ? v.trim().slice(0, SETTING_TEXT[k]) : '');
      else throw bad(`Setting ${k} cannot be changed here`);
    }
    return { ok: true };
  });
  route('POST', '/api/admin/doctors', 'admin', ({ body, now }) => {
    const name = str(body.name, 'Name', { min: 2, max: 80 });
    let user_id = null;
    if (body.login_phone) {
      const phone = phoneOf(body.login_phone), pw = str(body.login_password, 'Login password', { min: 6, max: 100 }); const { hash, salt } = hashPassword(pw);
      if (db.get('SELECT 1 x FROM users WHERE phone=?', phone)) throw bad('That phone number already has an account', 'PHONE_TAKEN', 409);
      user_id = Number(db.run('INSERT INTO users(role,name,phone,pass_hash,pass_salt,created_at) VALUES(?,?,?,?,?,?)', 'doctor', name, phone, hash, salt, now).lastInsertRowid);
    }
    const id = Number(db.run('INSERT INTO doctors(user_id,name,specialty,room,fee,bio) VALUES(?,?,?,?,?,?)', user_id, name, str(body.specialty, 'Specialty', { max: 80, optional: true }) || '',
      str(body.room, 'Room', { max: 40, optional: true }) || '', body.fee ? int(body.fee, 'Fee', 0, 1e7) : null, str(body.bio, 'Bio', { max: 300, optional: true }) || '').lastInsertRowid);
    return { id };
  });
  route('PATCH', '/api/admin/doctors/:id', 'admin', ({ params, body }) => {
    const d = E.getDoctor(db, +params.id); if (!d) throw new E.AppError('NOT_FOUND', 'Doctor not found', 404);
    db.run('UPDATE doctors SET name=?, specialty=?, room=?, fee=?, bio=?, active=? WHERE id=?', body.name ? str(body.name, 'Name', { max: 80 }) : d.name,
      body.specialty ?? d.specialty, body.room ?? d.room, body.fee === undefined ? d.fee : (body.fee ? int(body.fee, 'Fee', 0, 1e7) : null), body.bio ?? d.bio, body.active === undefined ? d.active : (body.active ? 1 : 0), d.id);
    return { ok: true };
  });
  route('POST', '/api/admin/schedules', 'admin', ({ body, now }) => {
    const doctor_id = int(body.doctor_id, 'Doctor', 1, 1e9); if (!E.getDoctor(db, doctor_id)) throw new E.AppError('NOT_FOUND', 'Doctor not found', 404);
    const days = (Array.isArray(body.weekdays) ? body.weekdays : [body.weekday]).map(d => int(d, 'Weekday', 0, 6));
    E.localToMs('2026-01-01', body.start); E.localToMs('2026-01-01', body.end);
    const slot = int(body.slot_minutes, 'Slot length', 3, 120);
    if (body.end <= body.start) throw bad('End time must be after start time');
    for (const wd of days) db.run('INSERT INTO schedules(doctor_id,weekday,start,end,slot_minutes) VALUES(?,?,?,?,?)', doctor_id, wd, body.start, body.end, slot);
    return { created_sessions: E.ensureSessions(db, now) };
  });
  route('DELETE', '/api/admin/schedules/:id', 'admin', ({ params }) => { db.run('UPDATE schedules SET active=0 WHERE id=?', +params.id); return { ok: true }; });
  route('POST', '/api/admin/sessions', 'admin', ({ body, now }) => {
    const s = E.createSession(db, { doctor_id: int(body.doctor_id, 'Doctor', 1, 1e9), date: String(body.date), start: String(body.start), end: String(body.end), slot_minutes: body.slot_minutes, note: body.note || '', now });
    return { id: s.id };
  });
  route('POST', '/api/admin/users', 'admin', ({ body, now }) => {
    const role = ['reception', 'doctor', 'admin'].includes(body.role) ? body.role : null; if (!role) throw bad('Role must be reception, doctor or admin');
    const phone = phoneOf(body.phone), name = str(body.name, 'Name', { min: 2, max: 60 }), pw = str(body.password, 'Password', { min: 6, max: 100 });
    if (db.get('SELECT 1 x FROM users WHERE phone=?', phone)) throw bad('That phone number already has an account', 'PHONE_TAKEN', 409);
    const { hash, salt } = hashPassword(pw);
    return { id: Number(db.run('INSERT INTO users(role,name,phone,pass_hash,pass_salt,created_at) VALUES(?,?,?,?,?,?)', role, name, phone, hash, salt, now).lastInsertRowid) };
  });
  route('PATCH', '/api/admin/users/:id', 'admin', ({ params, body, user }) => {
    const u = db.get("SELECT * FROM users WHERE id=? AND role<>'patient'", +params.id); if (!u) throw new E.AppError('NOT_FOUND', 'User not found', 404);
    if (body.active !== undefined) { if (u.id === user.id && !body.active) throw bad('You cannot disable your own account'); db.run('UPDATE users SET active=? WHERE id=?', body.active ? 1 : 0, u.id); }
    if (body.password) { const { hash, salt } = hashPassword(str(body.password, 'Password', { min: 6, max: 100 })); db.run('UPDATE users SET pass_hash=?, pass_salt=? WHERE id=?', hash, salt, u.id); }
    return { ok: true };
  });
  route('GET', '/api/admin/report', 'admin', ({ query, now }) => {
    const to = /^\d{4}-\d{2}-\d{2}$/.test(query.to || '') ? query.to : E.clinicDate(now);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(query.from || '') ? query.from : E.clinicDate(now - 6 * E.DAY);
    return report(db, from, to);
  });
  route('GET', '/api/admin/outbox', 'admin', ({ query }) => ({
    items: db.all("SELECT n.id,n.kind,n.channel,n.to_addr,n.body,n.status,n.error,n.created_at FROM notifications n WHERE n.channel<>'inapp' ORDER BY n.id DESC LIMIT ?", Math.min(+query.limit || 40, 200)),
    providers: providersConfigured() }));
  route('GET', '/api/admin/events', 'admin', ({ query }) => ({
    items: db.all('SELECT e.*, d.name doctor FROM events e LEFT JOIN sessions s ON s.id=e.session_id LEFT JOIN doctors d ON d.id=s.doctor_id WHERE (?=0 OR e.session_id=?) ORDER BY e.id DESC LIMIT ?', +query.session || 0, +query.session || 0, Math.min(+query.limit || 60, 300)) }));
  // Demo time machine: lets you show the no-show chain without waiting in real time.
  route('POST', '/api/admin/demo/advance', 'admin', ({ body }) => {
    if (!demo) throw new E.AppError('FORBIDDEN', 'Demo mode is off (start with DEMO_MODE=1)', 403);
    clock.offset += int(body.minutes, 'Minutes', 0, 600) * 60000; E.tick(db, nowMs()); E.bus.emit('session', 0); return { now: nowMs() };
  });
  route('POST', '/api/admin/demo/reset-clock', 'admin', () => { if (!demo) throw new E.AppError('FORBIDDEN', 'Demo mode is off', 403); clock.offset = 0; E.bus.emit('session', 0); return { now: nowMs() }; });

  /* ----------------------------------------------------------------- plumbing */
  const RAW = Symbol('raw');
  function cookies(req) { const o = {}; for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } return o; }
  function setSession(res, req, userId, now) {
    const { token, maxAge } = createAuthSession(db, userId, now);
    const secure = (req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted) ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
  }
  const SEC = {
    'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY',
    'permissions-policy': 'camera=(self), geolocation=(), microphone=()',
    'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  };
  function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
    const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, { 'content-type': type, 'content-length': buf.length, ...SEC, ...extra }); res.end(buf);
  }
  async function readBody(req) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return {};
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 60000) throw bad('Request too large', 'TOO_LARGE', 413); chunks.push(c); }
    if (!n) return {};
    if (!/application\/json/.test(req.headers['content-type'] || '')) throw bad('Content-Type must be application/json', 'BAD_TYPE', 415);
    try { const b = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (b === null || typeof b !== 'object' || Array.isArray(b)) throw 0; return b; } catch { throw bad('Invalid JSON', 'BAD_JSON'); }
  }
  const ROLE_OK = { public: () => true, optional: () => true, user: (u) => !!u, patient: (u) => u?.role === 'patient',
    staff: (u) => u && ['reception', 'doctor', 'admin'].includes(u.role), admin: (u) => u?.role === 'admin' };

  async function handleApi(req, res, url) {
    const now = nowMs();
    const origin_ = req.headers.origin;
    if (origin_ && req.method !== 'GET') {
      let h = null; try { h = new URL(origin_).host; } catch { /* malformed origin */ }
      if (h !== req.headers.host) throw new E.AppError('FORBIDDEN', 'Cross-site request blocked', 403);
    }
    const user = userFromToken(db, cookies(req)[COOKIE], now);
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname); if (!m) continue;
      if (!ROLE_OK[r.auth](user)) throw user ? new E.AppError('FORBIDDEN', 'You do not have access to this', 403) : new E.AppError('AUTH', 'Please sign in', 401);
      const params = {}; r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      const query = Object.fromEntries(url.searchParams);
      const out = await r.fn({ req, res, params, query, body: await readBody(req), user, now });
      if (out === RAW) return;
      return send(res, 200, out, 'application/json; charset=utf-8', { 'cache-control': 'no-store' });
    }
    throw new E.AppError('NOT_FOUND', 'Unknown endpoint', 404);
  }

  /* ---- live updates (Server-Sent Events) */
  const clients = new Set();
  function openStream(req, res, meta) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no', ...SEC });
    res.write('retry: 3000\n\n');
    const c = { res, ...meta }; clients.add(c); req.on('close', () => clients.delete(c));
  }
  const push = (c, ev, data) => { try { c.res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch { clients.delete(c); } };
  E.bus.on('session', (id) => { for (const c of clients) push(c, 'update', { session: id }); });
  E.bus.on('user', (p) => { for (const c of clients) if (c.user_id === p.user_id) push(c, 'notify', p); });
  const pinger = setInterval(() => { for (const c of clients) { try { c.res.write(': ping\n\n'); } catch { clients.delete(c); } } }, 25000); pinger.unref();

  let outboxTimer = null;
  E.bus.on('outbox', () => { if (!outboxTimer) outboxTimer = setTimeout(async () => { outboxTimer = null; try { await deliverPending(db, nowMs()); } catch (e) { console.error('delivery', e); } }, 300); });

  /* ---- static files */
  function serveStatic(req, res, pathname) {
    let rel = PAGES[pathname];
    if (!rel && /^\/t\/[a-z0-9]{8}$/.test(pathname)) rel = 'track.html';
    if (!rel) rel = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
    const file = join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + sep) || !existsSync(file) || !statSync(file).isFile()) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    const ext = extname(file); const immutable = ext === '.woff2' || pathname.startsWith('/vendor/');
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=604800, immutable' : 'no-cache', ...SEC });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/api/stream') {
        const user = userFromToken(db, cookies(req)[COOKIE], nowMs());
        if (!user) throw new E.AppError('AUTH', 'Please sign in', 401);
        return openStream(req, res, { user_id: user.id });
      }
      if (url.pathname === '/api/display/stream') {
        if (!displayOK(Object.fromEntries(url.searchParams))) throw new E.AppError('FORBIDDEN', 'Invalid display key', 403);
        return openStream(req, res, { display: true });
      }
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');
      serveStatic(req, res, url.pathname);
    } catch (e) {
      if (e instanceof E.AppError) return send(res, e.status, { error: { code: e.code, message: e.message, ...e.extra } });
      if (/UNIQUE constraint/.test(String(e.message))) return send(res, 409, { error: { code: 'CONFLICT', message: 'That just changed. Please refresh and try again.' } });
      console.error(e); send(res, 500, { error: { code: 'SERVER', message: 'Something went wrong on our side. Please try again.' } });
    }
  });

  /* ---- background loop */
  let timer = null, last = 0;
  function loop() {
    const n = nowMs();
    try { if (n - last > 3600000) { E.ensureSessions(db, n); last = n; } E.tick(db, n); } catch (e) { console.error('tick failed', e); }
    // safety net: retry anything still pending (provider hiccup, or queued while the server was down)
    deliverPending(db, n).catch((e) => console.error('delivery', e));
  }
  const start = (port = Number(process.env.PORT) || 3000, host = process.env.HOST || '0.0.0.0') => new Promise((resolve) => {
    E.ensureSessions(db, nowMs()); last = nowMs();
    if (autoTick) { setTimeout(() => deliverPending(db, nowMs()).catch(() => {}), 500).unref(); timer = setInterval(loop, 5000); timer.unref(); }
    server.listen(port, host, () => resolve(server.address().port));
  });
  const close = () => new Promise((resolve) => { clearInterval(timer); clearInterval(pinger); for (const c of clients) { try { c.res.end(); } catch { /* ignore */ } } server.close(() => resolve()); server.closeAllConnections?.(); });
  return { server, db, start, close, clock, nowMs, loop, log };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = createServer();
  const port = await app.start();
  const S = E.getSettings(app.db);
  const demo = process.env.DEMO_MODE === '1';
  console.log(`\n  TurnAlert is running${demo ? '  [DEMO MODE: time machine enabled]' : ''}\n`);
  console.log(`  Patient app      http://localhost:${port}/`);
  console.log(`  Staff console    http://localhost:${port}/staff`);
  console.log(`  Waiting-room TV  http://localhost:${port}/display?k=${S.display_key}`);
  const lan = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  if (lan.length) console.log(`\n  ON YOUR PHONE (same WiFi)   http://${lan[0]}:${port}/\n`); else console.log('');
  const p = providersConfigured();
  console.log(`  Notifications    in-app: live   SMS: ${p.sms ? 'live' : 'simulated'}   WhatsApp: ${p.whatsapp ? 'live' : 'simulated'}   Email: ${p.email ? 'live' : 'simulated'}\n`);
  const stop = () => { app.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
