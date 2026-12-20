// SQLite access layer (built-in node:sqlite, no native modules needed).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'patient' CHECK(role IN('patient','reception','doctor','admin')),
  name TEXT NOT NULL,
  phone TEXT UNIQUE,
  email TEXT,
  pass_hash TEXT, pass_salt TEXT,
  lang TEXT NOT NULL DEFAULT 'en' CHECK(lang IN('en','ur')),
  notify_sms INTEGER NOT NULL DEFAULT 1,
  notify_whatsapp INTEGER NOT NULL DEFAULT 0,
  notify_email INTEGER NOT NULL DEFAULT 0,
  no_show_count INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_sessions(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS doctors(
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  name TEXT NOT NULL,
  specialty TEXT NOT NULL DEFAULT '',
  room TEXT NOT NULL DEFAULT '',
  fee INTEGER,
  bio TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS schedules(
  id INTEGER PRIMARY KEY,
  doctor_id INTEGER NOT NULL REFERENCES doctors(id),
  weekday INTEGER NOT NULL CHECK(weekday BETWEEN 0 AND 6),
  start TEXT NOT NULL, end TEXT NOT NULL,
  slot_minutes INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sessions(
  id INTEGER PRIMARY KEY,
  doctor_id INTEGER NOT NULL REFERENCES doctors(id),
  date TEXT NOT NULL,
  start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
  slot_minutes INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN('scheduled','live','paused','closed')),
  delay_minutes INTEGER NOT NULL DEFAULT 0,
  overflow_slots INTEGER NOT NULL DEFAULT 0,
  avg_consult_min REAL,
  idle_since INTEGER, started_at INTEGER, closed_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(doctor_id, start_ms)
);
CREATE TABLE IF NOT EXISTS appointments(
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  patient_id INTEGER REFERENCES users(id),
  walkin_name TEXT, walkin_phone TEXT, walkin_lang TEXT,
  token_no INTEGER NOT NULL,
  slot_time INTEGER NOT NULL,
  slot_original INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN('booked','checked_in','called','completed','cancelled','expired')),
  source TEXT NOT NULL DEFAULT 'online',
  want_earlier INTEGER NOT NULL DEFAULT 1,
  alert_at INTEGER NOT NULL DEFAULT 2,
  travel_min INTEGER,
  push_count INTEGER NOT NULL DEFAULT 0,
  pulled INTEGER NOT NULL DEFAULT 0,
  due_since INTEGER,
  priority_reason TEXT,
  track_code TEXT NOT NULL UNIQUE,
  alerts TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  checked_in_at INTEGER, called_at INTEGER, completed_at INTEGER, cancelled_at INTEGER,
  checkin_via TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_slot
  ON appointments(session_id, slot_time) WHERE status IN ('booked','checked_in','called');
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_patient
  ON appointments(session_id, patient_id) WHERE patient_id IS NOT NULL AND status IN ('booked','checked_in','called');
CREATE INDEX IF NOT EXISTS idx_appt_session ON appointments(session_id, status);
CREATE INDEX IF NOT EXISTS idx_appt_patient ON appointments(patient_id, status);
CREATE TABLE IF NOT EXISTS waitlist(
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  patient_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN('waiting','offered','booked','left')),
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_waitlist ON waitlist(session_id, patient_id) WHERE status IN ('waiting','offered');
CREATE TABLE IF NOT EXISTS offers(
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  slot_time INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN('waitlist','upgrade')),
  waitlist_id INTEGER REFERENCES waitlist(id),
  appt_id INTEGER REFERENCES appointments(id),
  patient_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','accepted','declined','expired')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offers ON offers(session_id, slot_time, status);
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  appt_id INTEGER,
  kind TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN('inapp','sms','whatsapp','email')),
  to_addr TEXT,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','sent','simulated','failed','read')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, channel, id);
CREATE INDEX IF NOT EXISTS idx_notif_pending ON notifications(status, channel);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  session_id INTEGER, appt_id INTEGER,
  actor TEXT NOT NULL DEFAULT 'system',
  type TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, id);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export class DB {
  constructor(file = ':memory:') {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.raw.exec(SCHEMA);
    this.depth = 0;
    this.later = [];
    this.cache = new Map();
  }
  _prep(sql) {
    let st = this.cache.get(sql);
    if (!st) { st = this.raw.prepare(sql); this.cache.set(sql, st); }
    return st;
  }
  static _clean(p) {
    return p.map(v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
  }
  get(sql, ...p) { return this._prep(sql).get(...DB._clean(p)); }
  all(sql, ...p) { return this._prep(sql).all(...DB._clean(p)); }
  run(sql, ...p) { return this._prep(sql).run(...DB._clean(p)); }
  exec(sql) { this.raw.exec(sql); }
  /** Run fn inside a transaction (re-entrant). Side effects queued with after() run only after commit. */
  tx(fn) {
    if (this.depth > 0) { this.depth++; try { return fn(); } finally { this.depth--; } }
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    let result;
    try {
      result = fn();
      this.raw.exec('COMMIT');
    } catch (e) {
      try { this.raw.exec('ROLLBACK'); } catch { /* ignore */ }
      this.later = [];
      this.depth = 0;
      throw e;
    }
    this.depth = 0;
    const jobs = this.later; this.later = [];
    for (const j of jobs) { try { j(); } catch (e) { console.error('after-commit hook failed', e); } }
    return result;
  }
  after(fn) { if (this.depth > 0) this.later.push(fn); else fn(); }
  close() { this.raw.close(); }
}
