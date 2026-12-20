import test from 'node:test';
import assert from 'node:assert/strict';
import { DB } from '../src/db.js';
import * as E from '../src/engine.js';
import { hashPassword } from '../src/auth.js';
import { createServer } from '../server.js';

async function boot() {
  const db = new DB(':memory:');
  const app = createServer({ db, autoTick: false, quiet: true, demo: true });
  const port = await app.start(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const client = () => {
    let cookie = '';
    const call = async (method, path, body, headers = {}) => {
      const res = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
      const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const type = res.headers.get('content-type') || '';
      return { status: res.status, headers: res.headers, json: type.includes('json') ? await res.json() : null, text: type.includes('json') ? null : await res.text() };
    };
    return { call, get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b) };
  };
  const mkStaff = (role, phone, pw) => { const { hash, salt } = hashPassword(pw); return Number(db.run('INSERT INTO users(role,name,phone,pass_hash,pass_salt,created_at) VALUES(?,?,?,?,?,0)', role, role, phone, hash, salt).lastInsertRowid); };
  return { app, db, base, client, mkStaff, close: () => app.close() };
}

test('full patient journey over HTTP', async (t) => {
  const { app, db, client, mkStaff, close } = await boot(); t.after(close);
  mkStaff('admin', '+923001111111', 'Admin@123'); mkStaff('reception', '+923002222222', 'Recep@123');
  const admin = client(), recep = client(), pat = client(), other = client();
  assert.equal((await admin.post('/api/auth/login', { phone: '0300 1111111', password: 'Admin@123' })).status, 200);
  assert.equal((await recep.post('/api/auth/login', { phone: '03002222222', password: 'Recep@123' })).status, 200);
  assert.equal((await pat.post('/api/auth/login', { phone: '0300', password: 'x' })).status, 400, 'bad phone rejected');
  assert.equal((await pat.post('/api/auth/login', { phone: '03009998888', password: 'wrongpass' })).status, 401);

  // admin creates a doctor and a session that starts in 2 hours
  const doc = (await admin.post('/api/admin/doctors', { name: 'Dr. Http', specialty: 'GP', room: 'R1' })).json.id;
  const now = app.nowMs();
  const startMs = Math.ceil((now + 2 * 3600000) / 600000) * 600000;
  const d = new Date(startMs + E.TZ_MIN * 60000);
  const hh = (x) => `${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}`;
  const date = d.toISOString().slice(0, 10), start = hh(d), end = hh(new Date(startMs + 3600000 + E.TZ_MIN * 60000));
  if (end < start) return t.skip('too close to midnight for this test');
  const sid = (await admin.post('/api/admin/sessions', { doctor_id: doc, date, start, end, slot_minutes: 10 })).json.id;
  assert.ok(sid);

  // access control
  assert.equal((await pat.get('/api/staff/sessions')).status, 401);
  const reg = await pat.post('/api/auth/register', { name: 'Test Patient', phone: '0300 5550001', password: 'secret12', lang: 'en' });
  assert.equal(reg.status, 200);
  assert.equal(reg.json.user.phone, '+923005550001');
  assert.equal((await pat.get('/api/staff/sessions')).status, 403, 'patients cannot use staff API');
  assert.equal((await recep.get('/api/admin/overview')).status, 403, 'reception is not admin');
  assert.equal((await client().post('/api/auth/register', { name: 'Dup', phone: '03005550001', password: 'secret12' })).status, 409);

  // browse + book
  const docs = (await pat.get('/api/doctors')).json.doctors;
  assert.equal(docs[0].sessions[0].free, 6);
  const slots = (await pat.get(`/api/sessions/${sid}/slots`)).json.slots;
  const bk = await pat.post('/api/appointments', { session_id: sid, slot_time: slots[2].time, alert_at: 2, travel_min: 20 });
  assert.equal(bk.status, 200);
  assert.equal(bk.json.appointment.token_no, 3);
  const second = await pat.post('/api/appointments', { session_id: sid, slot_time: slots[4].time });
  assert.equal(second.status, 409, 'one token per session');
  const rival = client(); await rival.post('/api/auth/register', { name: 'Rival', phone: '03005550002', password: 'secret12' });
  assert.equal((await rival.post('/api/appointments', { session_id: sid, slot_time: slots[2].time })).json.error.code, 'SLOT_TAKEN');

  // check-in with the rotating QR (too early first)
  const qr = (await recep.get('/api/staff/qr')).json;
  assert.match(qr.svg, /<svg/);
  const early = await pat.post('/api/checkin', { code: qr.code });
  assert.equal(early.status, 400); assert.equal(early.json.error.code, 'TOO_EARLY');
  assert.equal((await pat.post('/api/checkin', { code: 'garbage' })).json.error.code, 'QR_INVALID');
  app.clock.offset = startMs + 15 * 60000 - Date.now();       // jump to 5 min before token 3's slot (demo clock)
  const qr2 = (await recep.get('/api/staff/qr')).json;
  const ci = await pat.post('/api/checkin', { code: qr2.code });
  assert.equal(ci.status, 200);
  assert.equal(ci.json.appointments[0].status, 'checked_in');
  app.clock.offset += 10 * 60000;                              // QR from 10 minutes ago is expired
  assert.equal((await rival.post('/api/checkin', { code: qr2.code })).json.error.code, 'QR_EXPIRED');

  // reception runs the session
  assert.equal((await recep.post(`/api/staff/sessions/${sid}/start`)).status, 200);
  let st = (await recep.get(`/api/staff/sessions/${sid}`)).json;
  assert.equal(st.now_serving.token_no, 3, 'present patient is called straight in');
  assert.equal(st.now_serving.name, 'Test Patient');
  const mine = (await pat.get('/api/appointments/mine')).json;
  assert.equal(mine.active[0].status, 'called');
  assert.ok(mine.unread >= 2, 'booking + your-turn notifications in the inbox');
  const done = await recep.post(`/api/staff/appointments/${st.now_serving.id}/complete`);
  assert.equal(done.status, 200);
  assert.equal(done.json.now_serving, null);

  // walk-in with a public tracking link and QR
  const w = await recep.post(`/api/staff/sessions/${sid}/walkin`, { name: 'Walk In', phone: '03211234567', lang: 'ur' });
  assert.equal(w.status, 200);
  const tr = await client().get(`/api/track/${w.json.created.track_code}`);
  assert.equal(tr.status, 200); assert.equal(tr.json.first_name, 'Walk');
  assert.equal(tr.json.track_code, undefined, 'tracking page does not leak its own code or personal data');
  assert.match((await client().get(`/api/track/${w.json.created.track_code}/qr.svg`)).text, /<svg/);
  assert.ok(db.get("SELECT 1 x FROM notifications WHERE channel='sms' AND to_addr='+923211234567'"), 'walk-in gets an SMS (simulated)');

  // patient cancels nothing they do not own
  const mineId = mine.active[0].id;
  assert.equal((await rival.post(`/api/appointments/${mineId}/cancel`)).status, 403, "cannot cancel someone else's token");
});

test('security basics: cross-site posts, malformed bodies, static files, headers', async (t) => {
  const { client, close, base } = await boot(); t.after(close);
  const c = client();
  const evil = await c.call('POST', '/api/auth/login', { phone: '03001234567', password: 'x' }, { origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  const form = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'phone=1' });
  assert.equal(form.status, 415);
  assert.equal((await fetch(base + '/../package.json')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/package.json')).status, 404);
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await fetch(base + '/api/display?k=nope')).status, 403);
  assert.equal((await c.get('/api/nothing')).status, 404);
});

test('waitlist and earlier-slot offers through the API', async (t) => {
  const { app, db, client, mkStaff, close } = await boot(); t.after(close);
  mkStaff('admin', '+923001111111', 'Admin@123');
  const admin = client(); await admin.post('/api/auth/login', { phone: '03001111111', password: 'Admin@123' });
  const doc = (await admin.post('/api/admin/doctors', { name: 'Dr. Wait' })).json.id;
  const startMs = Math.ceil((app.nowMs() + 3 * 3600000) / 600000) * 600000;
  const d = new Date(startMs + E.TZ_MIN * 60000); const e = new Date(startMs + 20 * 60000 + E.TZ_MIN * 60000);
  const hh = (x) => `${String(x.getUTCHours()).padStart(2, '0')}:${String(x.getUTCMinutes()).padStart(2, '0')}`;
  if (hh(e) < hh(d)) return t.skip('midnight');
  const sid = (await admin.post('/api/admin/sessions', { doctor_id: doc, date: d.toISOString().slice(0, 10), start: hh(d), end: hh(e), slot_minutes: 10 })).json.id; // 2 slots
  const a = client(), b = client(), w = client();
  for (const [c, n, p] of [[a, 'Alice A', '03005551001'], [b, 'Bilal B', '03005551002'], [w, 'Waqas W', '03005551003']]) await c.post('/api/auth/register', { name: n, phone: p, password: 'secret12' });
  const slots = (await a.get(`/api/sessions/${sid}/slots`)).json.slots;
  const bkA = await a.post('/api/appointments', { session_id: sid, slot_time: slots[0].time });
  await b.post('/api/appointments', { session_id: sid, slot_time: slots[1].time });
  assert.equal((await w.post('/api/waitlist', { session_id: sid })).status, 200);
  assert.equal((await a.post(`/api/appointments/${bkA.json.appointment.id}/cancel`)).status, 200);
  const mine = (await w.get('/api/appointments/mine')).json;
  assert.equal(mine.offers.length, 1);
  const acc = await w.post(`/api/offers/${mine.offers[0].id}/accept`);
  assert.equal(acc.status, 200); assert.equal(acc.json.appointment.token_no, 1);
  const bMine = (await b.get('/api/appointments/mine')).json;
  assert.equal(bMine.active[0].token_no, 2);
  assert.ok(db.get("SELECT 1 x FROM notifications WHERE kind='offer_waitlist'"));
});
