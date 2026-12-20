// Demo data: clinic, staff, doctors, patients, and a clinic day that is already in progress.
//   npm run demo      (reset + seed + start server in DEMO_MODE)
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmSync, existsSync } from 'node:fs';
import { DB } from '../src/db.js';
import * as E from '../src/engine.js';
import { hashPassword } from '../src/auth.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = process.env.DB_FILE || join(root, 'data', 'turnalert.db');
const reset = process.argv.includes('--reset');
if (reset) for (const f of [file, file + '-wal', file + '-shm']) if (existsSync(f)) rmSync(f);
const db = new DB(file);
if (db.get('SELECT COUNT(*) n FROM users').n > 0) { console.log('Database already has data. Run with --reset to start over.'); process.exit(0); }

const now = Date.now();
const user = (role, name, phone, pw, lang = 'en') => {
  const { hash, salt } = hashPassword(pw);
  return Number(db.run('INSERT INTO users(role,name,phone,pass_hash,pass_salt,lang,created_at) VALUES(?,?,?,?,?,?,?)', role, name, phone, hash, salt, lang, now - 30 * E.DAY).lastInsertRowid);
};
E.setSetting(db, 'clinic_name', 'Shifa Care Clinic');
E.setSetting(db, 'clinic_phone', '042 3555 0100');
user('admin', 'Clinic Admin', '+923001111111', 'Admin@123');
user('reception', 'Reception Desk', '+923002222222', 'Recep@123');
const docs = [
  ['Dr. Ayesha Khan', 'General Physician', 'Room 1', 800, 'MBBS, FCPS. Family medicine and chronic care.', '+923003333331', 10],
  ['Dr. Hamza Malik', 'Pediatrician', 'Room 2', 1200, 'Child health, vaccination and growth.', '+923003333332', 12],
  ['Dr. Sana Rauf', 'Dermatologist', 'Room 3', 1500, 'Skin, hair and allergy care.', '+923003333333', 10],
].map(([name, spec, room, fee, bio, phone, slot]) => {
  const uid = user('doctor', name, phone, 'Doctor@123');
  return { id: Number(db.run('INSERT INTO doctors(user_id,name,specialty,room,fee,bio) VALUES(?,?,?,?,?,?)', uid, name, spec, room, fee, bio).lastInsertRowid), slot };
});
const names = ['Demo Patient', 'Bilal Ahmed', 'Fatima Noor', 'Usman Tariq', 'Zainab Ali', 'Hassan Raza', 'Maryam Siddiqui', 'Ahmed Farooq', 'Hira Imran',
  'Salman Butt', 'Noor ul Ain', 'Kamran Akbar', 'Sadia Pervaiz', 'Imran Shah', 'Rabia Aslam', 'Talha Mahmood', 'Iqra Javed', 'Daniyal Chaudhry'];
const pts = names.map((n, i) => user('patient', n, '+92300' + String(1234567 + (i ? i * 1111 : 0)).padStart(7, '0'), 'demo1234', i % 5 === 3 ? 'ur' : 'en'));
db.run("UPDATE users SET phone='+923001234567' WHERE id=?", pts[0]);

const hhmm = (ms) => { const d = new Date(ms + E.TZ_MIN * E.MIN); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
const floor10 = (ms) => Math.floor((ms + E.TZ_MIN * E.MIN) / (10 * E.MIN)) * 10 * E.MIN - E.TZ_MIN * E.MIN;
const mk = (doc, startMs, slots) => {
  const endMs = startMs + slots * doc.slot * E.MIN;
  const date = E.clinicDate(startMs);
  return E.createSession(db, { doctor_id: doc.id, date, start: hhmm(startMs), end: E.clinicDate(endMs) === date ? hhmm(endMs) : '23:59', slot_minutes: doc.slot, now: now - E.DAY });
};
const book = (s, p, idx, extra = {}) => E.bookSlot(db, { session_id: s.id, patient_id: pts[p], slot_time: E.slotTime(s, idx), now: s.start_ms - 3 * 3600000, ...extra });

// 1. Dr. Ayesha: a clinic already 30 minutes in. Two patients seen, one with the doctor, one waiting in the clinic.
const t = floor10(now) - 30 * E.MIN;
const s1 = mk(docs[0], t, 24);
const a = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((p, i) => book(s1, p, i, { want_earlier: i % 3 !== 0 }));
book(s1, 0, 10);                                            // the demo patient
E.startSession(db, s1.id, { now: s1.start_ms });
E.checkIn(db, a[0].id, { now: s1.start_ms + 2 * E.MIN, via: 'qr' }); E.completeAppt(db, a[0].id, { now: s1.start_ms + 11 * E.MIN });
E.checkIn(db, a[1].id, { now: s1.start_ms + 9 * E.MIN, via: 'qr' }); E.completeAppt(db, a[1].id, { now: s1.start_ms + 19 * E.MIN });
E.checkIn(db, a[2].id, { now: s1.start_ms + 18 * E.MIN, via: 'qr' });
E.checkIn(db, a[3].id, { now: s1.start_ms + 28 * E.MIN, via: 'qr' });
E.addWalkIn(db, { session_id: s1.id, name: 'Haji Abdul Rehman', phone: '+923214567890', lang: 'ur', now: s1.start_ms + 29 * E.MIN, actor: 'reception' });

// 2. Dr. Hamza: starts in about an hour, a few bookings.
const s2 = mk(docs[1], floor10(now) + 60 * E.MIN, 18);
[1, 5, 8, 11, 12].forEach((p, i) => book(s2, p, i * 2));

// 3. Dr. Sana: a short session that is completely full, with someone on the waiting list.
const s3 = mk(docs[2], floor10(now) + 40 * E.MIN, 6);
[2, 4, 6, 9, 13, 14].forEach((p, i) => book(s3, p, i));
E.joinWaitlist(db, { session_id: s3.id, patient_id: pts[15], now });

// recurring weekly schedules so the system keeps generating sessions
for (const d of docs) for (const wd of [1, 2, 3, 4, 5, 6]) db.run('INSERT INTO schedules(doctor_id,weekday,start,end,slot_minutes) VALUES(?,?,?,?,?)', d.id, wd, '17:00', '21:00', d.slot);
E.ensureSessions(db, now);
E.tick(db, now);

console.log('\n  Demo data ready.\n');
console.log('  Patient   0300 1234567  /  demo1234   (has a token with Dr. Ayesha)');
console.log('  Reception 0300 2222222  /  Recep@123');
console.log('  Doctor    0300 3333331  /  Doctor@123  (Dr. Ayesha)');
console.log('  Admin     0300 1111111  /  Admin@123\n');
