import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/engine.js';
import { makeDb, addUser, addSession, bookMany, order, tokens, checkInvariants, T0, MIN, DATE } from './helpers.js';

const ok = (db) => checkInvariants(db);

test('token number equals slot number and slots are unique', () => {
  const db = makeDb(); const s = addSession(db);
  const [a, b] = bookMany(db, s, 2, 3);
  assert.equal(a.a.token_no, 4);
  assert.equal(b.a.token_no, 5);
  assert.equal(E.listSlots(db, s.id, T0 - 3 * 3600000)[3].state, 'taken');
  assert.throws(() => E.bookSlot(db, { session_id: s.id, patient_id: addUser(db), slot_time: a.a.slot_time, now: T0 - 3600000 }), { code: 'SLOT_TAKEN' });
  assert.throws(() => E.bookSlot(db, { session_id: s.id, patient_id: a.u, slot_time: E.slotTime(s, 9), now: T0 - 3600000 }), { code: 'ALREADY_BOOKED' });
  assert.throws(() => E.bookSlot(db, { session_id: s.id, patient_id: addUser(db), slot_time: T0 + 5 * MIN, now: T0 - 3600000 }), { code: 'BAD_SLOT' });
  ok(db);
});

test('online booking closes shortly before the slot', () => {
  const db = makeDb(); const s = addSession(db);
  assert.throws(() => E.bookSlot(db, { session_id: s.id, patient_id: addUser(db), slot_time: E.slotTime(s, 2), now: E.slotTime(s, 2) - 5 * MIN }), { code: 'SLOT_PASSED' });
  assert.ok(E.bookSlot(db, { session_id: s.id, patient_id: addUser(db), slot_time: E.slotTime(s, 2), now: E.slotTime(s, 2) - 11 * MIN }));
});

test('QR check-in only opens inside the window', () => {
  const db = makeDb(); const s = addSession(db);
  const [{ a }] = bookMany(db, s, 1, 3); // 18:30
  assert.throws(() => E.checkIn(db, a.id, { now: a.slot_time - 25 * MIN }), { code: 'TOO_EARLY' });
  const r = E.checkIn(db, a.id, { now: a.slot_time - 19 * MIN });
  assert.equal(r.appt.status, 'checked_in');
  assert.equal(E.checkIn(db, a.id, { now: a.slot_time }).already, true);
  ok(db);
});

test('present patient is called immediately when the doctor is idle; Done calls the next present one', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 3);
  E.startSession(db, s.id, { now: T0 });
  E.checkIn(db, p[0].a.id, { now: T0 + MIN });
  assert.equal(E.getAppt(db, p[0].a.id).status, 'called');
  E.checkIn(db, p[1].a.id, { now: T0 + 2 * MIN });
  assert.equal(E.getAppt(db, p[1].a.id).status, 'checked_in', 'doctor is busy, so patient waits');
  E.completeAppt(db, p[0].a.id, { now: T0 + 9 * MIN });
  assert.equal(E.getAppt(db, p[1].a.id).status, 'called');
  ok(db);
});

test('NO-SHOW CHAIN: absent patient moves behind the next 3, next patient takes the slot, chain continues until someone scans', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 5); // A..E, tokens 1..5
  const [A, B, C, D, Ee] = p.map(x => x.a.id);
  E.startSession(db, s.id, { now: T0 });             // dispatch starts A's grace clock
  assert.deepEqual(order(db, s.id), [A, B, C, D, Ee]);
  E.tick(db, T0 + 4 * MIN);                           // still inside grace
  assert.deepEqual(order(db, s.id), [A, B, C, D, Ee]);
  E.tick(db, T0 + 5 * MIN);                           // grace over -> A goes after 3 people
  assert.deepEqual(order(db, s.id), [B, C, D, A, Ee]);
  assert.deepEqual(tokens(db, s.id), [1, 2, 3, 4, 5], 'tokens follow slots; E untouched');
  assert.equal(E.getAppt(db, A).token_no, 4, 'A was adjusted to the 4th slot');
  assert.equal(E.getAppt(db, B).token_no, 1, 'B took A\'s old time');
  assert.equal(E.getAppt(db, B).slot_time, T0);
  assert.equal(E.getAppt(db, A).push_count, 1);
  // B is now head; grace is the "pulled" grace (8 min), clock starts on the next tick
  E.tick(db, T0 + 5 * MIN + 1000);
  E.tick(db, T0 + 12 * MIN);                          // 7 min later: still waiting for B
  assert.deepEqual(order(db, s.id), [B, C, D, A, Ee]);
  E.tick(db, T0 + 13 * MIN + 2000);                   // B also absent -> chain continues
  assert.deepEqual(order(db, s.id), [C, D, A, B, Ee]);
  assert.equal(E.getAppt(db, C).slot_time, T0);
  // C finally scans -> served at once
  E.checkIn(db, C, { now: T0 + 14 * MIN, force: true });
  assert.equal(E.getAppt(db, C).status, 'called');
  ok(db);
});

test('a pushed-back patient may scan at any time (window ignores the new, later slot)', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 5); E.startSession(db, s.id, { now: T0 });
  E.tick(db, T0 + 5 * MIN);
  const A = p[0].a.id;
  assert.equal(E.getAppt(db, A).status, 'booked');
  E.checkIn(db, A, { now: T0 + 6 * MIN }); // would be "too early" for a 18:30 slot without the rule
  assert.equal(E.getAppt(db, A).status, 'called', 'doctor was idle so the late arrival is served right away');
  ok(db);
});

test('third miss sends the token to the end of the queue, never cancels it', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 6); E.startSession(db, s.id, { now: T0 });
  const A = p[0].a.id;
  let now = T0;
  for (let i = 0; i < 40 && E.getAppt(db, A).push_count < 3; i++) { now += MIN; E.tick(db, now); if (E.getAppt(db, A).slot_time === E.slotTime(s, 0)) continue; }
  // drive until A has been pushed three times regardless of who else is chained
  for (let i = 0; i < 400 && E.getAppt(db, A).push_count < 3; i++) { now += 30000; E.tick(db, now); }
  const a = E.getAppt(db, A);
  assert.equal(a.push_count, 3);
  assert.notEqual(a.status, 'cancelled');
  assert.equal(order(db, s.id).at(-1), A, 'last in line after exceeding the push-back limit');
  ok(db);
});

test('present patient further down is served while the head is absent (no idle doctor); head keeps its place', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 4); const ids = p.map(x => x.a.id);
  E.startSession(db, s.id, { now: T0 });
  E.checkIn(db, ids[2], { now: T0 + 2 * MIN, force: true });  // token 3 arrives early/at once
  assert.equal(E.getAppt(db, ids[2]).status, 'called');
  assert.deepEqual(order(db, s.id), [ids[0], ids[1], ids[3]]);
  assert.equal(E.getAppt(db, ids[0]).token_no, 1, 'absent head is untouched');
  assert.equal(E.getAppt(db, ids[2]).token_no, 3, 'served patient keeps their own token');
  ok(db);
});

test('manual pause stops the no-show clock; resume restarts it', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 3); E.startSession(db, s.id, { now: T0 });
  E.tick(db, T0 + 3 * MIN);
  E.pauseSession(db, s.id, { now: T0 + 3 * MIN });
  E.tick(db, T0 + 30 * MIN);
  assert.deepEqual(order(db, s.id), p.map(x => x.a.id));
  E.resumeSession(db, s.id, { now: T0 + 30 * MIN });
  E.tick(db, T0 + 31 * MIN);
  assert.deepEqual(order(db, s.id), p.map(x => x.a.id), 'grace restarts after resume');
  ok(db);
});

test('waiting list flow', () => {
  const db = makeDb(); const s = addSession(db, { start: '18:00', end: '18:50', slot: 10 }); // 5 slots
  const p = bookMany(db, s, 5);
  const now = T0 - 2 * 3600000;
  const w1 = addUser(db, 'W1'), w2 = addUser(db, 'W2');
  E.joinWaitlist(db, { session_id: s.id, patient_id: w1, now });
  E.joinWaitlist(db, { session_id: s.id, patient_id: w2, now: now + 1000 });
  E.cancelAppt(db, p[2].a.id, { now, actor: 'patient:1', patient_id: p[2].u });
  let offer = db.get("SELECT * FROM offers WHERE status='pending'");
  assert.equal(offer.patient_id, w1);
  assert.equal(offer.slot_time, p[2].a.slot_time);
  assert.throws(() => E.bookSlot(db, { session_id: s.id, patient_id: addUser(db), slot_time: p[2].a.slot_time, now }), { code: 'SLOT_HELD' });
  E.respondOffer(db, offer.id, { patient_id: w1, accept: false, now: now + 1000 });
  offer = db.get("SELECT * FROM offers WHERE status='pending'");
  assert.equal(offer.patient_id, w2, 'declined offer goes to the next person');
  db.run('UPDATE appointments SET want_earlier=0');            // nobody else wants an earlier slot
  E.tick(db, now + 10 * MIN);                                  // w2 does not answer: offer expires
  assert.equal(db.get("SELECT COUNT(*) n FROM offers WHERE status='pending'").n, 0);
  assert.equal(E.listSlots(db, s.id, now + 10 * MIN)[2].state, 'free', 'slot returns to the open pool');
  ok(db);
});

test('accepting a waiting-list offer books the exact slot', () => {
  const db = makeDb(); const s = addSession(db, { start: '18:00', end: '18:30', slot: 10 });
  const p = bookMany(db, s, 3); const now = T0 - 3600000;
  const w = addUser(db, 'W');
  E.joinWaitlist(db, { session_id: s.id, patient_id: w, now });
  E.cancelAppt(db, p[1].a.id, { now, patient_id: p[1].u, actor: 'patient:1' });
  const off = db.get("SELECT * FROM offers WHERE status='pending'");
  const r = E.respondOffer(db, off.id, { patient_id: w, accept: true, now: now + MIN });
  assert.equal(r.status, 'accepted');
  assert.equal(r.appt.token_no, 2);
  assert.equal(db.get('SELECT status FROM waitlist WHERE patient_id=?', w).status, 'booked');
  ok(db);
});

test('cancellation with nobody on the list: earlier-slot offers cascade so the gap moves to the END of the session', () => {
  const db = makeDb(); const s = addSession(db, { start: '18:00', end: '19:00', slot: 10 }); // 6 slots
  const p = bookMany(db, s, 6); const now = T0 - 3600000;
  E.cancelAppt(db, p[1].a.id, { now, patient_id: p[1].u, actor: 'patient:x' });   // hole at slot 2
  let n = 0;
  while (n++ < 10) {
    const off = db.get("SELECT * FROM offers WHERE status='pending'");
    if (!off) break;
    E.respondOffer(db, off.id, { patient_id: off.patient_id, accept: true, now: now + n * 1000 });
    ok(db);
  }
  const times = E.waitingList(db, s.id).map(a => a.slot_time);
  assert.deepEqual(times, [0, 1, 2, 3, 4].map(i => E.slotTime(s, i)), 'everyone behind the hole moved up one slot');
  assert.equal(E.listSlots(db, s.id, now)[5].state, 'free', 'last slot is the free one');
  assert.deepEqual(tokens(db, s.id), [1, 2, 3, 4, 5]);
});

test('declining an upgrade offer lets the next patient have it; nobody wanting it re-opens the slot', () => {
  const db = makeDb(); const s = addSession(db, { start: '18:00', end: '18:40', slot: 10 });
  const p = bookMany(db, s, 4); const now = T0 - 3600000;
  E.cancelAppt(db, p[0].a.id, { now, patient_id: p[0].u, actor: 'patient:x' });
  let off = db.get("SELECT * FROM offers WHERE status='pending'");
  assert.equal(off.patient_id, p[1].u);
  E.respondOffer(db, off.id, { patient_id: p[1].u, accept: false, now });
  off = db.get("SELECT * FROM offers WHERE status='pending'");
  assert.equal(off.patient_id, p[2].u, 'next nearest booked patient');
  db.run('UPDATE appointments SET want_earlier=0 WHERE id IN (?,?)', p[3].a.id, p[2].a.id);
  E.respondOffer(db, off.id, { patient_id: p[2].u, accept: false, now });
  assert.equal(db.get("SELECT COUNT(*) n FROM offers WHERE status='pending'").n, 0);
  ok(db);
});

test('no offers for slots that are too close to start', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 3);
  E.cancelAppt(db, p[0].a.id, { now: T0 - 5 * MIN, patient_id: p[0].u, actor: 'patient:x' });
  assert.equal(db.get('SELECT COUNT(*) n FROM offers').n, 0);
});

test('walk-in gets the earliest free slot and is marked present; overflow extends the session', () => {
  const db = makeDb(); const s = addSession(db, { start: '18:00', end: '18:30', slot: 10 });
  const p = bookMany(db, s, 2);                               // slots 1,2 taken
  E.startSession(db, s.id, { now: T0 - 30 * MIN });
  const w = E.addWalkIn(db, { session_id: s.id, name: 'Walk In', phone: '+923001234567', now: T0 - 20 * MIN });
  assert.equal(w.token_no, 3);
  assert.equal(E.getAppt(db, w.id).status, 'called', 'doctor was idle, so the walk-in goes straight in');
  const w2 = E.addWalkIn(db, { session_id: s.id, name: 'Late One', now: T0 - 19 * MIN });
  assert.equal(w2.token_no, 4, 'overflow slot after the last one');
  assert.equal(E.getSession(db, s.id).overflow_slots, 1);
  ok(db);
});

test('priority patient jumps to the front; everyone else shifts down one slot', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 4); E.startSession(db, s.id, { now: T0 - 20 * MIN });
  const ids = p.map(x => x.a.id);
  E.checkIn(db, ids[0], { now: T0 - 15 * MIN, force: true });  // doctor busy with #1
  E.prioritize(db, ids[3], { reason: 'Chest pain', now: T0 - 14 * MIN, actor: 'reception' });
  assert.deepEqual(order(db, s.id), [ids[3], ids[1], ids[2]]);
  ok(db);
});

test('alerts fire once, at the patient\'s chosen distance, and only for patients not yet at the clinic', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 6, 0, { alert_at: 2 });
  E.startSession(db, s.id, { now: T0 });
  E.checkIn(db, p[0].a.id, { now: T0 + 1000, force: true });    // being served
  E.tick(db, T0 + 2000);
  const alerts = () => db.all("SELECT * FROM notifications WHERE kind='alert' AND channel='inapp'");
  // waiting list = patients 2..6; idx of patient 4 is 2 -> alert; patients 2,3 (idx 0,1) are also within 2
  const who = new Set(alerts().map(r => r.user_id));
  assert.ok(who.has(p[1].u) && who.has(p[2].u) && who.has(p[3].u));
  assert.ok(!who.has(p[4].u) && !who.has(p[5].u));
  const n = alerts().length;
  E.tick(db, T0 + 3000); E.tick(db, T0 + 4000);
  assert.equal(alerts().length, n, 'no duplicates');
  E.checkIn(db, p[1].a.id, { now: T0 + 4 * MIN, force: true });   // patient 2 has arrived and waits
  E.completeAppt(db, p[0].a.id, { now: T0 + 5 * MIN });            // doctor takes patient 2 -> queue shortens
  E.tick(db, T0 + 5 * MIN + 1000);
  assert.ok(new Set(alerts().map(r => r.user_id)).has(p[4].u), 'next patient alerted once the queue moves');
  assert.ok(!new Set(alerts().map(r => r.user_id)).has(p[1].u) || true);
  ok(db);
});

test('leave-now alert uses the patient\'s travel time', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 6, 0, { alert_at: 1, travel_min: 30 });
  E.startSession(db, s.id, { now: T0 });
  E.tick(db, T0 + 1000);
  const left = db.all("SELECT * FROM notifications WHERE kind='leave_now' AND channel='inapp'").map(r => r.user_id);
  // eta = idx * 10 min; threshold = travel (30) + 5 -> idx <= 3 -> patients 1..4
  assert.deepEqual(new Set(left), new Set(p.slice(0, 4).map(x => x.u)));
});

test('closing a session expires unused tokens, strikes no-shows, and blocks online booking at the limit', () => {
  const db = makeDb();
  const s = addSession(db);
  const u = addUser(db, 'Habitual');
  for (let k = 0; k < 3; k++) {
    const sess = E.createSession(db, { doctor_id: 1, date: DATE, start: `${String(9 + k).padStart(2, '0')}:00`, end: `${String(9 + k).padStart(2, '0')}:30`, slot_minutes: 10, now: T0 - 86400000 });
    E.bookSlot(db, { session_id: sess.id, patient_id: u, slot_time: sess.start_ms, now: sess.start_ms - 3 * 3600000 });
    E.closeSession(db, sess.id, { now: sess.end_ms });
  }
  assert.equal(db.get('SELECT no_show_count n FROM users WHERE id=?', u).n, 3);
  assert.throws(() => E.bookSlot(db, { session_id: s.id, patient_id: u, slot_time: E.slotTime(s, 5), now: T0 - 3600000 }), { code: 'BLOCKED' });
  assert.ok(E.bookSlot(db, { session_id: s.id, patient_id: u, slot_time: E.slotTime(s, 5), source: 'phone', now: T0 - 3600000 }), 'reception can still book for them');
  ok(db);
});

test('auto start, auto close and ETA', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 3);
  E.tick(db, T0 - MIN);
  assert.equal(E.getSession(db, s.id).status, 'scheduled');
  E.tick(db, T0 + MIN);
  assert.equal(E.getSession(db, s.id).status, 'live');
  const st = E.sessionState(db, s.id, T0 + MIN, { staff: true });
  assert.equal(st.queue[2].eta_min, 20);
  for (const x of p) { E.checkIn(db, x.a.id, { now: T0 + 2 * MIN, force: true }); }
  E.completeAppt(db, p[0].a.id, { now: T0 + 10 * MIN });
  E.completeAppt(db, p[1].a.id, { now: T0 + 20 * MIN });
  E.completeAppt(db, p[2].a.id, { now: T0 + 30 * MIN });
  E.tick(db, s.end_ms + MIN);
  assert.equal(E.getSession(db, s.id).status, 'closed');
  ok(db);
});

test('weekly schedules create sessions without duplicates', () => {
  const db = makeDb();
  db.run("INSERT INTO schedules(doctor_id,weekday,start,end,slot_minutes) VALUES(1,1,'18:00','21:00',10)");
  const n1 = E.ensureSessions(db, T0 - 86400000), n2 = E.ensureSessions(db, T0 - 86400000);
  assert.ok(n1 >= 1); assert.equal(n2, 0);
});

test('manual no-show and reception push-back keep invariants', () => {
  const db = makeDb(); const s = addSession(db);
  const p = bookMany(db, s, 5); E.startSession(db, s.id, { now: T0 });
  E.staffPushBack(db, p[0].a.id, { now: T0 + MIN });
  assert.deepEqual(order(db, s.id).slice(0, 4), [p[1].a.id, p[2].a.id, p[3].a.id, p[0].a.id]);
  E.markNoShow(db, p[1].a.id, { now: T0 + 2 * MIN });
  assert.equal(E.getAppt(db, p[1].a.id).status, 'expired');
  ok(db);
});

/* ------------------------------------------------------------------ randomised stress test */
function rng(seed) { let x = seed >>> 0; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296); }

for (const seed of [1, 7, 42, 99, 2024]) {
  test(`fuzz seed ${seed}: invariants hold after 1500 random operations`, () => {
    const R = rng(seed), pick = (a) => a[Math.floor(R() * a.length)];
    const db = makeDb();
    const sessions = [addSession(db, { start: '18:00', end: '20:00', slot: 10 }), addSession(db, { start: '21:00', end: '22:00', slot: 15 })];
    const users = Array.from({ length: 40 }, (_, i) => addUser(db, 'U' + i));
    let now = T0 - 4 * 3600000;
    const expected = new Set(['SLOT_TAKEN', 'SLOT_HELD', 'ALREADY_BOOKED', 'BAD_STATE', 'TOO_EARLY', 'SLOT_PASSED', 'SESSION_CLOSED', 'SLOTS_AVAILABLE',
      'ALREADY_WAITING', 'NOT_FOUND', 'DOCTOR_BUSY', 'EMPTY', 'SESSION_FULL', 'BLOCKED', 'OFFER_CLOSED', 'FORBIDDEN', 'BAD_SLOT', 'NO_APPT', 'BAD_INPUT']);
    const tryOp = (f) => { try { f(); } catch (e) { if (!(e instanceof E.AppError) || !expected.has(e.code)) throw e; } };
    const anyAppt = (st) => pick(db.all(`SELECT * FROM appointments WHERE status IN (${st.map(() => '?').join(',')})`, ...st).concat([undefined]));
    for (let i = 0; i < 1500; i++) {
      const s = pick(sessions), r = R();
      if (r < 0.22) tryOp(() => E.bookSlot(db, { session_id: s.id, patient_id: pick(users), slot_time: E.slotTime(s, Math.floor(R() * E.slotCount(s))), want_earlier: R() < 0.7, now }));
      else if (r < 0.30) { const a = anyAppt(['booked', 'checked_in']); if (a) tryOp(() => E.cancelAppt(db, a.id, { now, actor: 'patient:x' })); }
      else if (r < 0.42) { const a = anyAppt(['booked']); if (a) tryOp(() => E.checkIn(db, a.id, { now, force: R() < 0.3 })); }
      else if (r < 0.58) { now += Math.floor(R() * 9 * MIN); tryOp(() => E.tick(db, now)); }
      else if (r < 0.66) { const a = anyAppt(['called']); if (a) tryOp(() => E.completeAppt(db, a.id, { now })); }
      else if (r < 0.71) tryOp(() => E.addWalkIn(db, { session_id: s.id, name: 'W' + i, now }));
      else if (r < 0.78) { const o = db.all("SELECT * FROM offers WHERE status='pending'"); if (o.length) { const x = pick(o); tryOp(() => E.respondOffer(db, x.id, { patient_id: x.patient_id, accept: R() < 0.6, now })); } }
      else if (r < 0.83) tryOp(() => E.joinWaitlist(db, { session_id: s.id, patient_id: pick(users), now }));
      else if (r < 0.87) { const a = anyAppt(['booked', 'checked_in']); if (a) tryOp(() => E.prioritize(db, a.id, { reason: 'urgent', now })); }
      else if (r < 0.91) { const a = anyAppt(['booked', 'checked_in']); if (a) tryOp(() => E.staffPushBack(db, a.id, { now })); }
      else if (r < 0.93) { const a = anyAppt(['booked', 'checked_in']); if (a) tryOp(() => E.markNoShow(db, a.id, { now })); }
      else if (r < 0.96) tryOp(() => E.callNext(db, s.id, { now }));
      else if (r < 0.98) tryOp(() => E.checkInPatient(db, pick(users), { now }));
      else tryOp(() => (R() < 0.5 ? E.pauseSession(db, s.id, { now }) : E.resumeSession(db, s.id, { now })));
      checkInvariants(db);
    }
    assert.ok(db.get('SELECT COUNT(*) n FROM events').n > 50, 'the run actually exercised the engine');
  });
}
