import { DB } from '../src/db.js';
import * as E from '../src/engine.js';

export const MIN = 60000;
export const DATE = '2026-12-21';
export const T0 = E.localToMs(DATE, '18:00');

export function makeDb() {
  const db = new DB(':memory:');
  db.run("INSERT INTO doctors(name,specialty,room) VALUES('Dr. Test','GP','Room 1')");
  return db;
}
let phoneSeq = 3000000000;
export function addUser(db, name = 'Patient', extra = {}) {
  const phone = extra.phone || '+92' + (phoneSeq++);
  const r = db.run('INSERT INTO users(role,name,phone,lang,created_at,notify_sms) VALUES(?,?,?,?,?,1)', extra.role || 'patient', name, phone, extra.lang || 'en', 0);
  return Number(r.lastInsertRowid);
}
export function addSession(db, { start = '18:00', end = '21:00', slot = 10, doctor = 1 } = {}) {
  return E.createSession(db, { doctor_id: doctor, date: DATE, start, end, slot_minutes: slot, now: T0 - 86400000 });
}
/** book patients on consecutive slots starting at slot index `from` */
export function bookMany(db, s, n, from = 0, opts = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const u = addUser(db, 'P' + (from + i + 1));
    const a = E.bookSlot(db, { session_id: s.id, patient_id: u, slot_time: E.slotTime(s, from + i), now: T0 - 3600000 * 3, ...opts });
    out.push({ u, a });
  }
  return out;
}
export const order = (db, sid) => E.waitingList(db, sid).map(a => a.id);
export const tokens = (db, sid) => E.waitingList(db, sid).map(a => a.token_no);

/** structural invariants that must hold after ANY operation */
export function checkInvariants(db) {
  const bad = (m) => { throw new Error('INVARIANT: ' + m); };
  for (const s of db.all('SELECT * FROM sessions')) {
    const act = db.all("SELECT * FROM appointments WHERE session_id=? AND status IN ('booked','checked_in','called')", s.id);
    const slots = new Set(), toks = new Set();
    for (const a of act) {
      const idx = E.slotIndex(s, a.slot_time);
      if (idx < 0 || idx >= E.slotCount(s)) bad(`appt ${a.id} off-grid slot ${a.slot_time}`);
      if (a.token_no !== idx + 1) bad(`appt ${a.id} token ${a.token_no} != slot ${idx + 1}`);
      if (slots.has(a.slot_time)) bad('duplicate slot'); slots.add(a.slot_time);
      if (toks.has(a.token_no)) bad('duplicate token'); toks.add(a.token_no);
    }
    if (act.filter(a => a.status === 'called').length > 1) bad('two patients called');
    if (s.status === 'closed' && act.length) bad('active appointments in a closed session');
    if (s.status === 'scheduled' && act.some(a => a.status === 'called')) bad('called in a session that never started');
    const pend = db.all("SELECT slot_time, COUNT(*) n FROM offers WHERE session_id=? AND status='pending' GROUP BY slot_time", s.id);
    if (pend.some(p => p.n > 1)) bad('two pending offers for one slot');
    for (const p of pend) if (slots.has(p.slot_time)) bad('pending offer on an occupied slot');
  }
  const w = db.all("SELECT session_id, patient_id, COUNT(*) n FROM waitlist WHERE status IN ('waiting','offered') GROUP BY session_id, patient_id HAVING n>1");
  if (w.length) bad('duplicate waitlist rows');
}
