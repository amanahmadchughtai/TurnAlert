// TurnAlert queue engine.
//
// Model
//  * A session is one doctor's clinic period, cut into equal slots. Token number = slot number.
//  * Every active appointment owns exactly one slot (enforced by a unique index).
//  * All re-ordering (no-show push-back, early call, priority) is a ROTATION of the slot times of the
//    waiting appointments, so slots are never lost, duplicated or left empty.
//  * Nothing here reads the clock: every public function takes `now` (ms) so behaviour is testable.
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { render } from './messages.js';

export const bus = new EventEmitter();
bus.setMaxListeners(0);

export const MIN = 60000;
export const DAY = 86400000;
export const TZ_MIN = Number(process.env.TZ_OFFSET_MIN ?? 300); // Asia/Karachi = UTC+5 (no DST)
export const ACTIVE = "('booked','checked_in','called')";
export const WAITING = "('booked','checked_in')";

export class AppError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message || code);
    this.code = code; this.status = status; this.extra = extra;
  }
}
const E = (code, message, status, extra) => new AppError(code, message, status, extra);

/* ------------------------------------------------------------------ time helpers */
export const clinicDate = (ms) => new Date(ms + TZ_MIN * MIN).toISOString().slice(0, 10);
export function localToMs(date, hhmm) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) throw E('BAD_TIME', 'Invalid date or time');
  const [y, mo, d] = date.split('-').map(Number);
  const [h, m] = hhmm.split(':').map(Number);
  return Date.UTC(y, mo - 1, d, h, m) - TZ_MIN * MIN;
}
export function fmtTime(ms) {
  const d = new Date(ms + TZ_MIN * MIN);
  let h = d.getUTCHours(); const m = d.getUTCMinutes();
  const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')} ${ap}`;
}
export const fmtDate = (ms) => new Date(ms + TZ_MIN * MIN).toUTCString().slice(0, 11);
const code8 = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; const b = randomBytes(8); return [...b].map(x => a[x % a.length]).join(''); };

/* ------------------------------------------------------------------ settings */
export const DEFAULTS = {
  clinic_name: 'TurnAlert Clinic', clinic_phone: '', base_url: '',
  grace_min: 5,            // minutes a called-up patient has to be present before being pushed back
  pulled_grace_min: 8,     // grace for someone who was just moved up by the chain
  pushback_positions: 3,   // "after the next 3 people"
  max_pushbacks: 2,        // after this many pushes the token goes to the end (it is still never cancelled)
  early_window_min: 20,    // QR check-in opens this many minutes before the slot
  booking_lead_min: 10,    // online booking closes this long before a slot
  offer_ttl_min: 4,        // how long a freed slot is held for one patient
  reminder_min: 60,
  auto_call: 1, auto_start: 1,
  strike_limit: 3,         // unattended tokens before online booking is blocked
  default_alert_at: 2,
  booking_days: 7,
  allow_overflow: 1, max_overflow: 6,
  qr_window_sec: 30, qr_slack: 4,
  qr_secret: '', display_key: '',
};
export function getSettings(db) {
  const o = { ...DEFAULTS };
  for (const r of db.all('SELECT key,value FROM settings')) {
    if (!(r.key in DEFAULTS)) continue;
    o[r.key] = typeof DEFAULTS[r.key] === 'number' ? Number(r.value) : r.value;
  }
  return o;
}
export function setSetting(db, key, value) {
  if (!(key in DEFAULTS)) throw E('BAD_SETTING', `Unknown setting ${key}`);
  db.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, String(value));
}

/* ------------------------------------------------------------------ slot arithmetic */
export const slotMs = (s) => s.slot_minutes * MIN;
export const slotCount = (s) => Math.floor((s.end_ms - s.start_ms) / slotMs(s)) + s.overflow_slots;
export const slotTime = (s, i) => s.start_ms + i * slotMs(s);
export function slotIndex(s, t) { const i = (t - s.start_ms) / slotMs(s); return Number.isInteger(i) ? i : -1; }
export const tokenOf = (s, t) => slotIndex(s, t) + 1;

/* ------------------------------------------------------------------ small data helpers */
export const getSession = (db, id) => db.get('SELECT * FROM sessions WHERE id=?', id);
export const getAppt = (db, id) => db.get('SELECT * FROM appointments WHERE id=?', id);
export const getDoctor = (db, id) => db.get('SELECT * FROM doctors WHERE id=?', id);
export const waitingList = (db, sid) =>
  db.all(`SELECT * FROM appointments WHERE session_id=? AND status IN ${WAITING} ORDER BY slot_time,id`, sid);
const calledAppt = (db, sid) => db.get("SELECT * FROM appointments WHERE session_id=? AND status='called'", sid);
const slotTaken = (db, sid, t) => !!db.get(`SELECT 1 x FROM appointments WHERE session_id=? AND slot_time=? AND status IN ${ACTIVE}`, sid, t);
const slotHeld = (db, sid, t, now, exceptOffer = 0) =>
  !!db.get("SELECT 1 x FROM offers WHERE session_id=? AND slot_time=? AND status='pending' AND expires_at>? AND id<>?", sid, t, now, exceptOffer);
const touch = (db, sid) => db.after(() => bus.emit('session', sid));

export function logEvent(db, { session_id = null, appt_id = null, actor = 'system', type, detail = '', now }) {
  db.run('INSERT INTO events(ts,session_id,appt_id,actor,type,detail) VALUES(?,?,?,?,?,?)', now, session_id, appt_id, actor, type, detail);
}

/* ------------------------------------------------------------------ notifications */
function contactOf(db, a) {
  if (a.patient_id) {
    const u = db.get('SELECT * FROM users WHERE id=?', a.patient_id);
    return { user_id: u.id, name: u.name, phone: u.phone, email: u.email, lang: u.lang,
      sms: !!(u.notify_sms && u.phone), wa: !!(u.notify_whatsapp && u.phone), mail: !!(u.notify_email && u.email) };
  }
  return { user_id: null, name: a.walkin_name, phone: a.walkin_phone, email: null, lang: a.walkin_lang || 'ur',
    sms: !!a.walkin_phone, wa: false, mail: false };
}
function notifyAppt(db, a, kind, extra = {}, { inappOnly = false, now } = {}) {
  const s = getSession(db, a.session_id); const d = getDoctor(db, s.doctor_id); const S = getSettings(db);
  const c = contactOf(db, a);
  const t = extra.slot_time ?? a.slot_time;
  const vars = {
    token: extra.token ?? a.token_no, time: fmtTime(t), date: fmtDate(t), doctor: d.name,
    room: d.room ? ` (${d.room})` : '', opens: fmtTime(a.slot_time - S.early_window_min * MIN),
    link: S.base_url ? `${S.base_url.replace(/\/$/, '')}/t/${a.track_code}` : '',
    grace: S.pulled_grace_min, ttl: S.offer_ttl_min, ...extra,
  };
  const { title, body } = render(kind, c.lang, vars);
  const ins = 'INSERT INTO notifications(user_id,appt_id,kind,channel,to_addr,title,body,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)';
  if (c.user_id) db.run(ins, c.user_id, a.id, kind, 'inapp', null, title, body, 'sent', now);
  if (!inappOnly) {
    if (c.sms) db.run(ins, c.user_id, a.id, kind, 'sms', c.phone, title, body, 'pending', now);
    if (c.wa) db.run(ins, c.user_id, a.id, kind, 'whatsapp', c.phone, title, body, 'pending', now);
    if (c.mail) db.run(ins, c.user_id, a.id, kind, 'email', c.email, title, body, 'pending', now);
  }
  db.after(() => {
    if (c.user_id) bus.emit('user', { user_id: c.user_id, kind, title, body, appt_id: a.id });
    bus.emit('outbox');
  });
}

/* ------------------------------------------------------------------ sessions */
export function createSession(db, { doctor_id, date, start, end, slot_minutes, note = '', now = Date.now() }) {
  const start_ms = localToMs(date, start), end_ms = localToMs(date, end);
  slot_minutes = Number(slot_minutes);
  if (!getDoctor(db, doctor_id)) throw E('NOT_FOUND', 'Doctor not found', 404);
  if (!(end_ms > start_ms)) throw E('BAD_TIME', 'End time must be after start time');
  if (!Number.isInteger(slot_minutes) || slot_minutes < 3 || slot_minutes > 120) throw E('BAD_SLOT', 'Slot length must be 3 to 120 minutes');
  if (end_ms - start_ms < slot_minutes * MIN) throw E('BAD_TIME', 'Session is shorter than one slot');
  const clash = db.get('SELECT 1 x FROM sessions WHERE doctor_id=? AND start_ms<? AND end_ms>?', doctor_id, end_ms, start_ms);
  if (clash) throw E('OVERLAP', 'This doctor already has a session at that time', 409);
  const r = db.run('INSERT INTO sessions(doctor_id,date,start_ms,end_ms,slot_minutes,avg_consult_min,note,created_at) VALUES(?,?,?,?,?,?,?,?)',
    doctor_id, date, start_ms, end_ms, slot_minutes, slot_minutes, String(note).slice(0, 200), now);
  return getSession(db, Number(r.lastInsertRowid));
}

/** Create sessions from weekly schedules for the booking window. Safe to call repeatedly. */
export function ensureSessions(db, now) {
  const S = getSettings(db); let created = 0;
  const scheds = db.all('SELECT sc.* FROM schedules sc JOIN doctors d ON d.id=sc.doctor_id WHERE sc.active=1 AND d.active=1');
  for (let i = 0; i < S.booking_days; i++) {
    const date = clinicDate(now + i * DAY);
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
    for (const sc of scheds) {
      if (sc.weekday !== weekday) continue;
      if (localToMs(date, sc.end) < now) continue;
      try { createSession(db, { doctor_id: sc.doctor_id, date, start: sc.start, end: sc.end, slot_minutes: sc.slot_minutes, now }); created++; }
      catch (e) { if (!(e instanceof AppError)) throw e; }
    }
  }
  return created;
}

export function startSession(db, id, { now, actor = 'system' }) {
  return db.tx(() => {
    const s = getSession(db, id); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
    if (s.status === 'live') return s;
    if (s.status === 'closed') throw E('SESSION_CLOSED', 'Session is closed');
    db.run("UPDATE sessions SET status='live', started_at=COALESCE(started_at,?), idle_since=? WHERE id=?", now, now, id);
    db.run('UPDATE appointments SET due_since=NULL WHERE session_id=?', id);
    logEvent(db, { session_id: id, actor, type: 'session_start', now });
    touch(db, id);
    dispatch(db, id, now);
    return getSession(db, id);
  });
}
export function pauseSession(db, id, { now, actor = 'system' }) {
  return db.tx(() => {
    const s = getSession(db, id); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
    if (s.status !== 'live') throw E('BAD_STATE', 'Only a live session can be paused');
    db.run("UPDATE sessions SET status='paused' WHERE id=?", id);
    for (const a of waitingList(db, id)) notifyAppt(db, a, 'paused', {}, { inappOnly: true, now });
    logEvent(db, { session_id: id, actor, type: 'session_pause', now }); touch(db, id);
    return getSession(db, id);
  });
}
export function resumeSession(db, id, { now, actor = 'system' }) {
  return db.tx(() => {
    const s = getSession(db, id); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
    if (s.status !== 'paused') throw E('BAD_STATE', 'Session is not paused');
    db.run("UPDATE sessions SET status='live', idle_since=? WHERE id=?", now, id);
    db.run('UPDATE appointments SET due_since=NULL WHERE session_id=?', id);
    logEvent(db, { session_id: id, actor, type: 'session_resume', now }); touch(db, id);
    dispatch(db, id, now);
    return getSession(db, id);
  });
}
export function closeSession(db, id, { now, actor = 'system' }) {
  return db.tx(() => {
    const s = getSession(db, id); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
    if (s.status === 'closed') return s;
    for (const a of db.all(`SELECT * FROM appointments WHERE session_id=? AND status IN ${ACTIVE}`, id)) {
      if (a.status === 'called') { db.run("UPDATE appointments SET status='completed', completed_at=? WHERE id=?", now, a.id); continue; }
      db.run("UPDATE appointments SET status='expired' WHERE id=?", a.id);
      if (a.status === 'booked' && a.patient_id && a.slot_time <= now) db.run('UPDATE users SET no_show_count=no_show_count+1 WHERE id=?', a.patient_id);
      notifyAppt(db, a, 'expired', {}, { inappOnly: true, now });
    }
    db.run("UPDATE offers SET status='expired' WHERE session_id=? AND status='pending'", id);
    db.run("UPDATE waitlist SET status='left' WHERE session_id=? AND status IN ('waiting','offered')", id);
    db.run("UPDATE sessions SET status='closed', closed_at=? WHERE id=?", now, id);
    logEvent(db, { session_id: id, actor, type: 'session_close', now }); touch(db, id);
    return getSession(db, id);
  });
}
export function postDelay(db, id, minutes, { now, actor = 'system' }) {
  return db.tx(() => {
    const s = getSession(db, id); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
    minutes = Number(minutes);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 240) throw E('BAD_INPUT', 'Delay must be 0 to 240 minutes');
    if (s.status === 'closed') throw E('SESSION_CLOSED', 'Session is closed');
    db.run('UPDATE sessions SET delay_minutes=? WHERE id=?', minutes, id);
    const kind = minutes === 0 ? 'delay_clear' : 'delay';
    if (minutes !== s.delay_minutes) for (const a of waitingList(db, id)) notifyAppt(db, a, kind, { delay: minutes }, { inappOnly: a.status === 'checked_in', now });
    logEvent(db, { session_id: id, actor, type: 'delay', detail: String(minutes), now }); touch(db, id);
    return getSession(db, id);
  });
}

/* ------------------------------------------------------------------ booking */
function insertAppt(db, s, f, now) {
  const idx = slotIndex(s, f.slot_time);
  const S = getSettings(db);
  const r = db.run(
    `INSERT INTO appointments(session_id,patient_id,walkin_name,walkin_phone,walkin_lang,token_no,slot_time,slot_original,status,source,
       want_earlier,alert_at,travel_min,track_code,created_at,checked_in_at,checkin_via)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    s.id, f.patient_id ?? null, f.walkin_name ?? null, f.walkin_phone ?? null, f.walkin_lang ?? null, idx + 1, f.slot_time, f.slot_time,
    f.status ?? 'booked', f.source ?? 'online', f.want_earlier ?? 1, f.alert_at ?? S.default_alert_at, f.travel_min ?? null,
    code8(), now, f.status === 'checked_in' ? now : null, f.status === 'checked_in' ? (f.via ?? 'reception') : null);
  return getAppt(db, Number(r.lastInsertRowid));
}

export function bookSlot(db, { session_id, patient_id, slot_time, source = 'online', want_earlier = 1, alert_at, travel_min = null, now }) {
  return db.tx(() => {
    const S = getSettings(db);
    const s = getSession(db, session_id); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
    if (s.status === 'closed' || now >= s.end_ms + slotMs(s)) throw E('SESSION_CLOSED', 'This session is closed');
    const u = db.get('SELECT * FROM users WHERE id=?', patient_id); if (!u) throw E('NOT_FOUND', 'Patient not found', 404);
    const idx = slotIndex(s, slot_time);
    if (idx < 0 || idx >= slotCount(s)) throw E('BAD_SLOT', 'That is not a valid slot');
    if (source === 'online') {
      if (S.strike_limit > 0 && u.no_show_count >= S.strike_limit) throw E('BLOCKED', 'Online booking is paused for your account after missed tokens. Please book at the reception desk.', 403);
      if (slot_time < now + S.booking_lead_min * MIN) throw E('SLOT_PASSED', `Online booking closes ${S.booking_lead_min} minutes before the slot`);
    } else if (slot_time + slotMs(s) <= now) throw E('SLOT_PASSED', 'That slot has already passed');
    if (db.get(`SELECT 1 x FROM appointments WHERE session_id=? AND patient_id=? AND status IN ${ACTIVE}`, session_id, patient_id))
      throw E('ALREADY_BOOKED', 'You already have a token with this doctor for this session', 409);
    if (slotTaken(db, session_id, slot_time)) throw E('SLOT_TAKEN', 'That slot was just taken. Please pick another.', 409);
    if (slotHeld(db, session_id, slot_time, now)) throw E('SLOT_HELD', 'That slot is being offered to someone else. Please pick another.', 409);
    const a = insertAppt(db, s, { patient_id, slot_time, source, want_earlier: want_earlier ? 1 : 0, alert_at: clampInt(alert_at, 1, 3, S.default_alert_at), travel_min: travel_min == null ? null : clampInt(travel_min, 0, 240, null) }, now);
    db.run("UPDATE waitlist SET status='booked' WHERE session_id=? AND patient_id=? AND status IN ('waiting','offered')", session_id, patient_id);
    notifyAppt(db, a, 'booked', {}, { now });
    logEvent(db, { session_id, appt_id: a.id, actor: `patient:${patient_id}`, type: 'book', detail: `slot ${fmtTime(slot_time)}`, now });
    touch(db, session_id);
    return getAppt(db, a.id);
  });
}
function clampInt(v, lo, hi, dflt) { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : dflt; }

/** Reception creates a token for a person standing at the desk (or phoning). They are marked present. */
export function addWalkIn(db, { session_id, name, phone = null, patient_id = null, lang = 'ur', priority_reason = null, now, actor = 'reception' }) {
  return db.tx(() => {
    const S = getSettings(db);
    const s = getSession(db, session_id); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
    if (s.status === 'closed') throw E('SESSION_CLOSED', 'This session is closed');
    if (!name || !String(name).trim()) throw E('BAD_INPUT', 'Patient name is required');
    if (patient_id && db.get(`SELECT 1 x FROM appointments WHERE session_id=? AND patient_id=? AND status IN ${ACTIVE}`, session_id, patient_id))
      throw E('ALREADY_BOOKED', 'This patient already has a token in this session', 409);
    let t = null;
    for (let i = 0; i < slotCount(s); i++) {
      const c = slotTime(s, i);
      if (c + slotMs(s) <= now) continue;               // slot already fully elapsed
      if (slotTaken(db, session_id, c) || slotHeld(db, session_id, c, now)) continue;
      t = c; break;
    }
    if (t == null) {
      if (!S.allow_overflow || s.overflow_slots >= S.max_overflow) throw E('SESSION_FULL', 'The session is full', 409);
      db.run('UPDATE sessions SET overflow_slots=overflow_slots+1 WHERE id=?', session_id);
      t = slotTime(s, slotCount(s));
    }
    const a = insertAppt(db, s, { patient_id, walkin_name: String(name).trim().slice(0, 80), walkin_phone: phone, walkin_lang: lang,
      slot_time: t, status: 'checked_in', source: 'walkin', want_earlier: 0, via: 'reception' }, now);
    notifyAppt(db, a, 'walkin', {}, { now });
    logEvent(db, { session_id, appt_id: a.id, actor, type: 'walkin', detail: `token ${a.token_no}`, now });
    touch(db, session_id);
    if (priority_reason) prioritize(db, a.id, { reason: priority_reason, now, actor });
    else dispatch(db, session_id, now);
    return getAppt(db, a.id);
  });
}

export function cancelAppt(db, id, { now, actor = 'system', patient_id = null }) {
  return db.tx(() => {
    const a = getAppt(db, id); if (!a) throw E('NOT_FOUND', 'Token not found', 404);
    if (patient_id != null && a.patient_id !== patient_id) throw E('FORBIDDEN', 'Not your token', 403);
    if (a.status !== 'booked' && a.status !== 'checked_in') throw E('BAD_STATE', a.status === 'called' ? 'You are already with the doctor' : 'This token is no longer active');
    db.run("UPDATE appointments SET status='cancelled', cancelled_at=? WHERE id=?", now, id);
    logEvent(db, { session_id: a.session_id, appt_id: id, actor, type: 'cancel', detail: `slot ${fmtTime(a.slot_time)}`, now });
    notifyAppt(db, a, 'cancelled', {}, { inappOnly: actor.startsWith('patient'), now });
    const s = getSession(db, a.session_id);
    touch(db, s.id);
    fillHole(db, s, a.slot_time, now);
    dispatch(db, s.id, now);
    return getAppt(db, id);
  });
}

/* ------------------------------------------------------------------ check-in */
export const checkinOpensAt = (a, s, S) => (a.push_count > 0 ? 0 : a.slot_time - S.early_window_min * MIN);

export function checkIn(db, id, { now, via = 'qr', force = false, actor = 'system' }) {
  return db.tx(() => {
    const S = getSettings(db);
    const a = getAppt(db, id); if (!a) throw E('NOT_FOUND', 'Token not found', 404);
    if (a.status === 'checked_in' || a.status === 'called') return { appt: a, already: true };
    if (a.status !== 'booked') throw E('BAD_STATE', 'This token is no longer active');
    const s = getSession(db, a.session_id);
    if (s.status === 'closed') throw E('SESSION_CLOSED', 'This session is closed');
    const opens = checkinOpensAt(a, s, S);
    if (!force && now < opens) throw E('TOO_EARLY', `Check-in opens at ${fmtTime(opens)}`, 400, { opens_at: opens });
    db.run("UPDATE appointments SET status='checked_in', checked_in_at=?, checkin_via=?, due_since=NULL WHERE id=?", now, via, id);
    logEvent(db, { session_id: s.id, appt_id: id, actor, type: 'checkin', detail: via, now });
    touch(db, s.id);
    dispatch(db, s.id, now);
    return { appt: getAppt(db, id), already: false };
  });
}

/** Patient scanned the clinic QR: check in whichever of their tokens today is eligible. */
export function checkInPatient(db, patient_id, { now, via = 'qr' }) {
  return db.tx(() => {
    const today = clinicDate(now), S = getSettings(db);
    const mine = db.all(`SELECT a.* FROM appointments a JOIN sessions s ON s.id=a.session_id
        WHERE a.patient_id=? AND a.status IN ('booked','checked_in','called') AND s.date=? AND s.status<>'closed' ORDER BY a.slot_time`, patient_id, today);
    if (!mine.length) throw E('NO_APPT', 'You have no active token for today');
    const done = []; let earliest = null;
    for (const a of mine) {
      if (a.status !== 'booked') { done.push(getAppt(db, a.id)); continue; }
      const s = getSession(db, a.session_id), opens = checkinOpensAt(a, s, S);
      if (now < opens) { earliest = earliest == null ? opens : Math.min(earliest, opens); continue; }
      done.push(checkIn(db, a.id, { now, via, actor: `patient:${patient_id}` }).appt);
    }
    if (!done.length) throw E('TOO_EARLY', `Check-in opens at ${fmtTime(earliest)}`, 400, { opens_at: earliest });
    return done;
  });
}

/* ------------------------------------------------------------------ the heart: dispatch + no-show chain */
function rotate(db, s, list, from, to) {
  if (from === to) return [];
  const times = list.map(a => a.slot_time);
  const order = list.slice(); const [m] = order.splice(from, 1); order.splice(to, 0, m);
  const changes = [];
  order.forEach((a, i) => { if (a.slot_time !== times[i]) changes.push({ appt: a, from: a.slot_time, to: times[i] }); });
  for (const c of changes) db.run('UPDATE appointments SET slot_time=? WHERE id=?', -c.appt.id, c.appt.id); // park (unique index)
  for (const c of changes) {
    db.run('UPDATE appointments SET slot_time=?, token_no=?, due_since=NULL WHERE id=?', c.to, tokenOf(s, c.to), c.appt.id);
    c.appt.slot_time = c.to; c.appt.token_no = tokenOf(s, c.to); c.appt.due_since = null;
  }
  return changes;
}

function announceShifts(db, changes, { exceptId = null, headId = null, now }) {
  for (const c of changes) {
    if (c.appt.id === exceptId) continue;
    if (c.to < c.from) {
      if (c.appt.status === 'booked') db.run('UPDATE appointments SET pulled=1 WHERE id=?', c.appt.id);
      notifyAppt(db, c.appt, c.appt.id === headId ? 'moved_up' : 'shift', {}, { inappOnly: c.appt.id !== headId || c.appt.status !== 'booked', now });
    } else {
      notifyAppt(db, c.appt, 'shift', {}, { inappOnly: true, now });
    }
  }
}

function setCalled(db, s, a, now) {
  db.run("UPDATE appointments SET status='called', called_at=?, due_since=NULL, checked_in_at=COALESCE(checked_in_at,?) WHERE id=?", now, now, a.id);
  db.run('UPDATE appointments SET due_since=NULL WHERE session_id=?', s.id);
  notifyAppt(db, getAppt(db, a.id), 'your_turn', {}, { now });
  logEvent(db, { session_id: s.id, appt_id: a.id, type: 'call', detail: `token ${getAppt(db, a.id).token_no}`, now });
  touch(db, s.id);
}

/**
 * Call appointment `a` in to the doctor. A present patient is never made to wait behind an absent one, so `a`
 * may be served ahead of the head of the queue. Nobody else's slot is touched: the absent head simply keeps
 * its place and its grace clock restarts when the doctor is free again.
 */
function callAppt(db, s, a, now, actor = 'system') {
  const L = waitingList(db, s.id);
  const idx = L.findIndex(x => x.id === a.id);
  if (idx < 0) throw E('BAD_STATE', 'This token is not waiting');
  if (idx > 0) logEvent(db, { session_id: s.id, appt_id: a.id, actor, type: 'early_call', detail: `served ahead of ${idx} absent patient(s)`, now });
  setCalled(db, s, a, now);
  return getAppt(db, a.id);
}

/**
 * Called after every state change and on every tick.
 *  1. doctor busy                      -> nothing (and nobody's grace clock runs)
 *  2. someone is present               -> call the first present patient (no idle doctor)
 *  3. nobody present, head not yet due -> wait
 *  4. head is due and absent           -> grace clock; when it runs out, push back and promote the next
 */
export function dispatch(db, sessionId, now) {
  return db.tx(() => {
    const s = getSession(db, sessionId);
    if (!s || s.status !== 'live') return null;
    const S = getSettings(db);
    if (calledAppt(db, s.id)) { db.run('UPDATE appointments SET due_since=NULL WHERE session_id=? AND due_since IS NOT NULL', s.id); return null; }
    const L = waitingList(db, s.id);
    if (!L.length) return null;
    const present = L.find(a => a.status === 'checked_in');
    if (present) return S.auto_call ? callAppt(db, s, present, now) : null;
    const H = L[0];
    if (now < H.slot_time) return null;
    if (H.due_since == null) { db.run('UPDATE appointments SET due_since=? WHERE id=?', now, H.id); return null; }
    const grace = (H.pulled ? S.pulled_grace_min : S.grace_min) * MIN;
    if (now >= H.due_since + grace) return pushBack(db, s, H, now, { reason: 'no-show', actor: 'system' });
    return null;
  });
}

/** Move an absent patient after the next N waiting patients (or to the end after too many misses). */
function pushBack(db, s, H, now, { reason, actor }) {
  const S = getSettings(db);
  const L = waitingList(db, s.id);
  const idx = L.findIndex(x => x.id === H.id);
  if (idx < 0) return null;
  const toEnd = H.push_count >= S.max_pushbacks;
  const to = toEnd ? L.length - 1 : Math.min(idx + S.pushback_positions, L.length - 1);
  if (to === idx) { db.run('UPDATE appointments SET due_since=? WHERE id=?', now, H.id); return null; } // nobody else is waiting
  const changes = rotate(db, s, L, idx, to);
  db.run('UPDATE appointments SET push_count=push_count+1, pulled=0, due_since=NULL WHERE id=?', H.id);
  const fresh = getAppt(db, H.id);
  const newHead = waitingList(db, s.id)[0];
  notifyAppt(db, fresh, toEnd ? 'pushed_end' : 'pushed_back', { n: to - idx }, { now });
  announceShifts(db, changes, { exceptId: H.id, headId: newHead?.id, now });
  logEvent(db, { session_id: s.id, appt_id: H.id, actor, type: 'pushback', detail: `${reason}; token ${H.token_no} -> ${fresh.token_no}`, now });
  touch(db, s.id);
  return fresh;
}

/* ------------------------------------------------------------------ staff actions */
export function callNext(db, sessionId, { now, actor = 'staff', appt_id = null }) {
  return db.tx(() => {
    const s = getSession(db, sessionId); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
    if (s.status !== 'live') throw E('BAD_STATE', 'Start the session first');
    if (calledAppt(db, s.id)) throw E('DOCTOR_BUSY', 'Finish the current consultation first', 409);
    const L = waitingList(db, s.id);
    if (!L.length) throw E('EMPTY', 'Nobody is waiting', 409);
    const a = appt_id ? L.find(x => x.id === appt_id) : (L.find(x => x.status === 'checked_in') || L[0]);
    if (!a) throw E('BAD_STATE', 'That token is not waiting');
    return callAppt(db, s, a, now, actor);
  });
}

export function completeAppt(db, id, { now, actor = 'staff' }) {
  return db.tx(() => {
    const a = getAppt(db, id); if (!a) throw E('NOT_FOUND', 'Token not found', 404);
    if (a.status !== 'called') throw E('BAD_STATE', 'This patient is not with the doctor');
    const s = getSession(db, a.session_id);
    const dur = Math.min(90, Math.max(1, (now - a.called_at) / MIN));
    const avg = 0.75 * (s.avg_consult_min || s.slot_minutes) + 0.25 * dur;
    db.run("UPDATE appointments SET status='completed', completed_at=? WHERE id=?", now, id);
    db.run('UPDATE sessions SET avg_consult_min=?, idle_since=? WHERE id=?', avg, now, s.id);
    logEvent(db, { session_id: s.id, appt_id: id, actor, type: 'complete', detail: `${dur.toFixed(1)} min`, now });
    touch(db, s.id);
    dispatch(db, s.id, now);
    return getAppt(db, id);
  });
}

export function prioritize(db, id, { reason, now, actor = 'staff' }) {
  return db.tx(() => {
    const a = getAppt(db, id); if (!a) throw E('NOT_FOUND', 'Token not found', 404);
    if (a.status !== 'booked' && a.status !== 'checked_in') throw E('BAD_STATE', 'Only a waiting token can be prioritised');
    const s = getSession(db, a.session_id);
    const L = waitingList(db, s.id); const idx = L.findIndex(x => x.id === id);
    const changes = rotate(db, s, L, idx, 0);
    db.run('UPDATE appointments SET priority_reason=?, due_since=NULL WHERE id=?', String(reason || 'Priority').slice(0, 120), id);
    notifyAppt(db, getAppt(db, id), 'priority', {}, { now });
    announceShifts(db, changes, { exceptId: id, now });
    logEvent(db, { session_id: s.id, appt_id: id, actor, type: 'priority', detail: String(reason || ''), now });
    touch(db, s.id);
    dispatch(db, s.id, now);
    return getAppt(db, id);
  });
}

export function staffPushBack(db, id, { now, actor = 'staff' }) {
  return db.tx(() => {
    const a = getAppt(db, id); if (!a) throw E('NOT_FOUND', 'Token not found', 404);
    if (a.status !== 'booked' && a.status !== 'checked_in') throw E('BAD_STATE', 'Only a waiting token can be moved');
    const s = getSession(db, a.session_id);
    const r = pushBack(db, s, a, now, { reason: 'manual', actor });
    dispatch(db, s.id, now);
    return r || getAppt(db, id);
  });
}

export function markNoShow(db, id, { now, actor = 'staff' }) {
  return db.tx(() => {
    const a = getAppt(db, id); if (!a) throw E('NOT_FOUND', 'Token not found', 404);
    if (a.status !== 'booked' && a.status !== 'checked_in') throw E('BAD_STATE', 'This token is not waiting');
    db.run("UPDATE appointments SET status='expired' WHERE id=?", id);
    if (a.status === 'booked' && a.patient_id) db.run('UPDATE users SET no_show_count=no_show_count+1 WHERE id=?', a.patient_id);
    notifyAppt(db, a, 'expired', {}, { inappOnly: true, now });
    logEvent(db, { session_id: a.session_id, appt_id: id, actor, type: 'noshow', now });
    touch(db, a.session_id);
    dispatch(db, a.session_id, now);
    return getAppt(db, id);
  });
}

/* ------------------------------------------------------------------ freed slots: waitlist, then earlier-slot offers */
export function joinWaitlist(db, { session_id, patient_id, now }) {
  return db.tx(() => {
    const s = getSession(db, session_id); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
    if (s.status === 'closed') throw E('SESSION_CLOSED', 'This session is closed');
    if (db.get(`SELECT 1 x FROM appointments WHERE session_id=? AND patient_id=? AND status IN ${ACTIVE}`, session_id, patient_id)) throw E('ALREADY_BOOKED', 'You already have a token for this session', 409);
    if (listSlots(db, session_id, now).some(x => x.state === 'free')) throw E('SLOTS_AVAILABLE', 'Slots are still available. Please book directly.', 409);
    if (db.get("SELECT 1 x FROM waitlist WHERE session_id=? AND patient_id=? AND status IN ('waiting','offered')", session_id, patient_id)) throw E('ALREADY_WAITING', 'You are already on the waiting list', 409);
    const r = db.run('INSERT INTO waitlist(session_id,patient_id,created_at) VALUES(?,?,?)', session_id, patient_id, now);
    touch(db, session_id);
    return db.get('SELECT * FROM waitlist WHERE id=?', Number(r.lastInsertRowid));
  });
}
export function leaveWaitlist(db, id, { patient_id, now }) {
  return db.tx(() => {
    const w = db.get('SELECT * FROM waitlist WHERE id=?', id);
    if (!w || w.patient_id !== patient_id) throw E('NOT_FOUND', 'Not on the waiting list', 404);
    db.run("UPDATE waitlist SET status='left' WHERE id=?", id);
    db.run("UPDATE offers SET status='declined' WHERE waitlist_id=? AND status='pending'", id);
    return true;
  });
}

/**
 * A slot became free (cancellation or an accepted move). Offer it, one person at a time:
 *   1. the session waiting list (people with no token at all), first come first served;
 *   2. booked patients who asked for an earlier slot, nearest later slot first. If they accept, THEIR old
 *      slot becomes the new hole and the same process repeats, so the gap travels to the end of the session.
 * With nobody interested the slot simply returns to the bookable pool.
 */
export function fillHole(db, s, slot_time, now) {
  return db.tx(() => {
    const S = getSettings(db);
    s = getSession(db, s.id);
    if (s.status === 'closed') return null;
    if (slot_time < now + S.booking_lead_min * MIN) return null;
    if (slotTaken(db, s.id, slot_time) || slotHeld(db, s.id, slot_time, now)) return null;
    const asked = "SELECT {c} FROM offers WHERE session_id=? AND slot_time=? AND {c} IS NOT NULL";
    const w = db.get(`SELECT * FROM waitlist WHERE session_id=? AND status='waiting'
        AND id NOT IN (${asked.replace(/\{c\}/g, 'waitlist_id')}) ORDER BY id LIMIT 1`, s.id, s.id, slot_time);
    if (w) return createOffer(db, s, slot_time, { kind: 'waitlist', waitlist_id: w.id, patient_id: w.patient_id }, now);
    const a = db.get(`SELECT * FROM appointments WHERE session_id=? AND status='booked' AND want_earlier=1 AND patient_id IS NOT NULL AND slot_time>?
        AND id NOT IN (${asked.replace(/\{c\}/g, 'appt_id')})
        AND patient_id NOT IN (SELECT patient_id FROM offers WHERE session_id=? AND status='pending')
        ORDER BY slot_time LIMIT 1`, s.id, slot_time, s.id, slot_time, s.id);
    if (a) return createOffer(db, s, slot_time, { kind: 'upgrade', appt_id: a.id, patient_id: a.patient_id }, now);
    return null;
  });
}
function createOffer(db, s, slot_time, f, now) {
  const S = getSettings(db);
  const r = db.run('INSERT INTO offers(session_id,slot_time,kind,waitlist_id,appt_id,patient_id,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?)',
    s.id, slot_time, f.kind, f.waitlist_id ?? null, f.appt_id ?? null, f.patient_id, now + S.offer_ttl_min * MIN, now);
  if (f.waitlist_id) db.run("UPDATE waitlist SET status='offered' WHERE id=?", f.waitlist_id);
  const u = db.get('SELECT * FROM users WHERE id=?', f.patient_id);
  const fake = f.appt_id ? getAppt(db, f.appt_id) : { id: null, session_id: s.id, patient_id: u.id, slot_time, token_no: tokenOf(s, slot_time), track_code: '', walkin_name: null };
  notifyAppt(db, { ...fake, slot_time, token_no: tokenOf(s, slot_time) }, f.kind === 'upgrade' ? 'offer' : 'offer_waitlist', { slot_time, token: tokenOf(s, slot_time) }, { now });
  logEvent(db, { session_id: s.id, actor: 'system', type: 'offer', detail: `${f.kind} ${fmtTime(slot_time)} -> user ${f.patient_id}`, now });
  touch(db, s.id);
  return db.get('SELECT * FROM offers WHERE id=?', Number(r.lastInsertRowid));
}

export function respondOffer(db, offerId, { patient_id, accept, now }) {
  return db.tx(() => {
    const o = db.get('SELECT * FROM offers WHERE id=?', offerId);
    if (!o || o.patient_id !== patient_id) throw E('NOT_FOUND', 'Offer not found', 404);
    if (o.status !== 'pending') throw E('OFFER_CLOSED', 'This offer is no longer available', 409);
    const s = getSession(db, o.session_id);
    const release = (status) => {            // offer is dead: free the slot for the next candidate
      db.run('UPDATE offers SET status=? WHERE id=?', status, o.id);
      if (o.waitlist_id) db.run("UPDATE waitlist SET status='waiting' WHERE id=? AND status='offered'", o.waitlist_id);
      fillHole(db, s, o.slot_time, now);
      touch(db, s.id);
    };
    if (!accept) { release('declined'); return { status: 'declined' }; }
    if (o.expires_at <= now || s.status === 'closed') { release('expired'); return { status: 'expired', message: 'Sorry, this offer has expired.' }; }
    if (slotTaken(db, s.id, o.slot_time) || o.slot_time < now) { release('expired'); return { status: 'expired', message: 'That slot is no longer free.' }; }
    let appt;
    if (o.kind === 'waitlist') {
      appt = insertAppt(db, s, { patient_id, slot_time: o.slot_time, source: 'online' }, now);
      db.run("UPDATE waitlist SET status='booked' WHERE id=?", o.waitlist_id);
      db.run("UPDATE offers SET status='accepted' WHERE id=?", o.id);
      notifyAppt(db, appt, 'booked', {}, { now });
    } else {
      const a = getAppt(db, o.appt_id);
      if (!a || a.status !== 'booked') { release('expired'); return { status: 'expired', message: 'Your token changed, so the offer was withdrawn.' }; }
      const old = a.slot_time;
      db.run('UPDATE appointments SET slot_time=?, token_no=?, due_since=NULL, pulled=0, alerts=? WHERE id=?', o.slot_time, tokenOf(s, o.slot_time), '{}', a.id);
      db.run("UPDATE offers SET status='accepted' WHERE id=?", o.id);
      appt = getAppt(db, a.id);
      notifyAppt(db, appt, 'moved_earlier', {}, { inappOnly: true, now });
      fillHole(db, s, old, now);
    }
    logEvent(db, { session_id: s.id, appt_id: appt.id, actor: `patient:${patient_id}`, type: 'offer_accept', detail: `${o.kind} ${fmtTime(o.slot_time)}`, now });
    touch(db, s.id);
    dispatch(db, s.id, now);
    return { status: 'accepted', appt: getAppt(db, appt.id) };
  });
}

export function expireOffers(db, now) {
  return db.tx(() => {
    let n = 0;
    for (const o of db.all("SELECT * FROM offers WHERE status='pending' AND expires_at<=?", now)) {
      db.run("UPDATE offers SET status='expired' WHERE id=?", o.id);
      if (o.waitlist_id) db.run("UPDATE waitlist SET status='waiting' WHERE id=? AND status='offered'", o.waitlist_id);
      fillHole(db, getSession(db, o.session_id), o.slot_time, now);
      n++;
    }
    return n;
  });
}

/* ------------------------------------------------------------------ periodic work */
export function tick(db, now) {
  return db.tx(() => {
    const S = getSettings(db);
    expireOffers(db, now);
    for (const s of db.all("SELECT * FROM sessions WHERE status<>'closed'")) {
      if (s.status === 'scheduled' && S.auto_start && now >= s.start_ms && now < s.end_ms) startSession(db, s.id, { now, actor: 'system' });
      const cur = getSession(db, s.id);
      if (cur.status === 'live') { dispatch(db, cur.id, now); runAlerts(db, cur, now, S); }
      if (cur.status !== 'closed') runReminders(db, cur, now, S);
      const busy = db.get(`SELECT 1 x FROM appointments WHERE session_id=? AND status IN ${ACTIVE}`, cur.id);
      if (now > cur.end_ms && (!busy || now > cur.end_ms + 4 * 60 * MIN)) closeSession(db, cur.id, { now, actor: 'system' });
    }
  });
}

const jget = (a) => { try { return JSON.parse(a.alerts || '{}'); } catch { return {}; } };
function runReminders(db, s, now, S) {
  if (S.reminder_min <= 0) return;
  for (const a of db.all("SELECT * FROM appointments WHERE session_id=? AND status='booked'", s.id)) {
    const al = jget(a);
    if (al.reminder || now >= a.slot_time || now < a.slot_time - S.reminder_min * MIN) continue;
    al.reminder = 1; db.run('UPDATE appointments SET alerts=? WHERE id=?', JSON.stringify(al), a.id);
    if (a.created_at <= a.slot_time - S.reminder_min * MIN) notifyAppt(db, a, 'reminder', {}, { now });
  }
}
function runAlerts(db, s, now, S) {
  const L = waitingList(db, s.id), called = calledAppt(db, s.id);
  L.forEach((a, idx) => {
    if (a.status !== 'booked') return;
    const al = jget(a); let dirty = false;
    if (idx <= a.alert_at && (al.alert || 0) % 2 === 0) { al.alert = (al.alert || 0) + 1; dirty = true; notifyAppt(db, a, 'alert', { ahead: idx }, { now }); }
    else if (idx > a.alert_at + 1 && al.alert === 1) { al.alert = 2; dirty = true; } // moved back: allow one more alert later
    const eta = etaMinutes(s, called, idx, now);
    if (a.travel_min && !al.leave && eta <= a.travel_min + 5) { al.leave = 1; dirty = true; notifyAppt(db, a, 'leave_now', { mins: Math.max(eta, 1) }, { now }); }
    if (dirty) db.run('UPDATE appointments SET alerts=? WHERE id=?', JSON.stringify(al), a.id);
  });
}

/* ------------------------------------------------------------------ read models */
export function etaMinutes(s, called, idx, now) {
  const avg = s.avg_consult_min || s.slot_minutes;
  if (s.status === 'live' || s.status === 'paused') {
    const rem = called ? Math.max(1, avg - (now - called.called_at) / MIN) : 0;
    return Math.max(0, Math.round(rem + idx * avg));
  }
  return Math.max(0, Math.round(Math.max(0, (s.start_ms - now) / MIN) + idx * avg + s.delay_minutes));
}

export function listSlots(db, sessionId, now) {
  const s = getSession(db, sessionId); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
  const S = getSettings(db);
  const taken = new Set(db.all(`SELECT slot_time t FROM appointments WHERE session_id=? AND status IN ${ACTIVE}`, sessionId).map(r => r.t));
  const held = new Set(db.all("SELECT slot_time t FROM offers WHERE session_id=? AND status='pending' AND expires_at>?", sessionId, now).map(r => r.t));
  const out = [];
  for (let i = 0; i < slotCount(s); i++) {
    const t = slotTime(s, i);
    let state = 'free';
    if (taken.has(t)) state = 'taken'; else if (held.has(t)) state = 'held';
    else if (s.status === 'closed' || t < now + S.booking_lead_min * MIN) state = 'past';
    out.push({ time: t, token: i + 1, state, overflow: i >= Math.floor((s.end_ms - s.start_ms) / slotMs(s)) });
  }
  return out;
}

const nameOf = (db, a) => (a.patient_id ? db.get('SELECT name FROM users WHERE id=?', a.patient_id)?.name : a.walkin_name) || 'Patient';
const phoneOf = (db, a) => (a.patient_id ? db.get('SELECT phone FROM users WHERE id=?', a.patient_id)?.phone : a.walkin_phone) || '';

export function sessionState(db, sessionId, now, { staff = false } = {}) {
  const s = getSession(db, sessionId); if (!s) throw E('NOT_FOUND', 'Session not found', 404);
  const d = getDoctor(db, s.doctor_id), S = getSettings(db);
  const called = calledAppt(db, s.id), L = waitingList(db, s.id);
  const cnt = Object.fromEntries(db.all('SELECT status, COUNT(*) n FROM appointments WHERE session_id=? GROUP BY status', s.id).map(r => [r.status, r.n]));
  const slots = listSlots(db, s.id, now);
  const row = (a, idx) => ({
    id: a.id, token_no: a.token_no, slot_time: a.slot_time, status: a.status, push_count: a.push_count, pulled: !!a.pulled,
    priority: !!a.priority_reason, priority_reason: staff ? a.priority_reason : undefined, source: a.source,
    ahead: idx, eta_min: etaMinutes(s, called, idx, now), checked_in_at: a.checked_in_at,
    grace_left_s: a.due_since && a.status === 'booked' ? Math.max(0, Math.round((a.due_since + (a.pulled ? S.pulled_grace_min : S.grace_min) * MIN - now) / 1000)) : null,
    ...(staff ? { name: nameOf(db, a), phone: phoneOf(db, a), track_code: a.track_code, patient_id: a.patient_id, opens_at: checkinOpensAt(a, s, S) } : {}),
  });
  return {
    session: { id: s.id, doctor_id: d.id, doctor: d.name, specialty: d.specialty, room: d.room, date: s.date, status: s.status, start_ms: s.start_ms, end_ms: s.end_ms,
      slot_minutes: s.slot_minutes, delay_minutes: s.delay_minutes, avg_consult_min: Math.round((s.avg_consult_min || s.slot_minutes) * 10) / 10, note: s.note },
    now_serving: called ? { ...row(called, 0), ahead: null, eta_min: 0, called_at: called.called_at } : null,
    queue: L.map(row),
    counts: { waiting: L.length, serving: called ? 1 : 0, completed: cnt.completed || 0, cancelled: cnt.cancelled || 0, expired: cnt.expired || 0,
      slots_total: slots.length, slots_free: slots.filter(x => x.state === 'free').length },
    waitlist: db.get("SELECT COUNT(*) n FROM waitlist WHERE session_id=? AND status IN ('waiting','offered')", s.id).n,
    pending_offers: staff ? db.all("SELECT id,kind,slot_time,patient_id,expires_at FROM offers WHERE session_id=? AND status='pending'", s.id) : undefined,
    now,
  };
}

/** Everything a patient screen or tracking page needs about one token. */
export function apptLive(db, a, now, { includeSelf = true } = {}) {
  const s = getSession(db, a.session_id), d = getDoctor(db, s.doctor_id), S = getSettings(db);
  const called = calledAppt(db, s.id), L = s.status === 'closed' ? [] : waitingList(db, s.id);
  const idx = L.findIndex(x => x.id === a.id);
  const waiting = idx >= 0;
  const opens = checkinOpensAt(a, s, S);
  const head = L[0];
  return {
    id: a.id, token_no: a.token_no, slot_time: a.slot_time, slot_original: a.slot_original, status: a.status, source: a.source,
    push_count: a.push_count, pulled: !!a.pulled, priority: !!a.priority_reason, want_earlier: !!a.want_earlier, alert_at: a.alert_at, travel_min: a.travel_min,
    track_code: includeSelf ? a.track_code : undefined, checked_in_at: a.checked_in_at, called_at: a.called_at, completed_at: a.completed_at,
    session: { id: s.id, status: s.status, date: s.date, start_ms: s.start_ms, end_ms: s.end_ms, delay_minutes: s.delay_minutes, slot_minutes: s.slot_minutes },
    doctor: { id: d.id, name: d.name, specialty: d.specialty, room: d.room },
    now_serving: called ? called.token_no : null,
    next_token: head ? head.token_no : null,
    ahead: waiting ? idx : null,
    eta_min: waiting ? etaMinutes(s, called, idx, now) : null,
    grace_left_s: waiting && a.status === 'booked' && a.due_since ? Math.max(0, Math.round((a.due_since + (a.pulled ? S.pulled_grace_min : S.grace_min) * MIN - now) / 1000)) : null,
    checkin: { opens_at: opens, can_now: a.status === 'booked' && now >= opens && s.status !== 'closed', done: a.status === 'checked_in' || a.status === 'called' || a.status === 'completed' },
    now,
  };
}

export function patientAppointments(db, patient_id, now) {
  const rows = db.all('SELECT * FROM appointments WHERE patient_id=? ORDER BY slot_time DESC LIMIT 60', patient_id);
  const active = rows.filter(a => ['booked', 'checked_in', 'called'].includes(a.status));
  const past = rows.filter(a => !['booked', 'checked_in', 'called'].includes(a.status)).slice(0, 15);
  const offers = db.all("SELECT * FROM offers WHERE patient_id=? AND status='pending' AND expires_at>?", patient_id, now).map(o => {
    const s = getSession(db, o.session_id), d = getDoctor(db, s.doctor_id);
    return { id: o.id, kind: o.kind, slot_time: o.slot_time, token_no: tokenOf(s, o.slot_time), expires_at: o.expires_at, doctor: d.name, session_id: s.id };
  });
  const waitlist = db.all("SELECT w.id, w.session_id, w.status FROM waitlist w WHERE w.patient_id=? AND w.status IN ('waiting','offered')", patient_id).map(w => {
    const s = getSession(db, w.session_id), d = getDoctor(db, s.doctor_id);
    return { ...w, doctor: d.name, date: s.date, start_ms: s.start_ms };
  });
  return { active: active.map(a => apptLive(db, a, now)).sort((x, y) => x.slot_time - y.slot_time), past: past.map(a => apptLive(db, a, now)), offers, waitlist };
}

export function trackView(db, code, now) {
  const a = db.get('SELECT * FROM appointments WHERE track_code=?', String(code));
  if (!a) throw E('NOT_FOUND', 'Token not found', 404);
  const v = apptLive(db, a, now, { includeSelf: false });
  return { ...v, clinic: getSettings(db).clinic_name, first_name: nameOf(db, a).split(' ')[0] };
}

export function updateAppt(db, id, { patient_id, alert_at, want_earlier, travel_min, now }) {
  return db.tx(() => {
    const a = getAppt(db, id);
    if (!a || a.patient_id !== patient_id) throw E('NOT_FOUND', 'Token not found', 404);
    if (a.status !== 'booked' && a.status !== 'checked_in') throw E('BAD_STATE', 'This token is no longer active');
    if (alert_at !== undefined) { const v = clampInt(alert_at, 1, 3, null); if (v == null) throw E('BAD_INPUT', 'Alert distance must be 1, 2 or 3'); db.run('UPDATE appointments SET alert_at=?, alerts=? WHERE id=?', v, '{}', id); }
    if (want_earlier !== undefined) db.run('UPDATE appointments SET want_earlier=? WHERE id=?', want_earlier ? 1 : 0, id);
    if (travel_min !== undefined) { const v = travel_min === null || travel_min === '' ? null : clampInt(travel_min, 0, 240, undefined); if (v === undefined) throw E('BAD_INPUT', 'Travel time must be 0 to 240 minutes'); db.run('UPDATE appointments SET travel_min=? WHERE id=?', v, id); }
    touch(db, a.session_id);
    return getAppt(db, id);
  });
}
