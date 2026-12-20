import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const hash = scryptSync(String(password), salt, 64).toString('hex');
  return { hash, salt };
}
export function verifyPassword(password, hash, salt) {
  if (!hash || !salt) return false;
  const a = Buffer.from(scryptSync(String(password), salt, 64).toString('hex'));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Pakistani-friendly phone normaliser: 0300 1234567, 92300..., +92300... all become +923001234567. */
export function normPhone(raw) {
  const p = String(raw ?? '').replace(/[\s\-().]/g, '');
  if (/^\+\d{8,15}$/.test(p)) return p;
  if (/^00\d{8,15}$/.test(p)) return '+' + p.slice(2);
  if (/^0\d{10}$/.test(p)) return '+92' + p.slice(1);
  if (/^92\d{10}$/.test(p)) return '+' + p;
  if (/^3\d{9}$/.test(p)) return '+92' + p;
  return null;
}

const sha = (s) => createHash('sha256').update(s).digest('hex');
const TTL = 14 * 86400000;

export function createAuthSession(db, userId, now) {
  const token = randomBytes(32).toString('base64url');
  db.run('INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)', sha(token), userId, now + TTL);
  db.run('DELETE FROM auth_sessions WHERE expires_at<?', now);
  return { token, maxAge: TTL / 1000 };
}
export function userFromToken(db, token, now) {
  if (!token) return null;
  const r = db.get(`SELECT u.* FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1`, sha(token), now);
  return r || null;
}
export function destroyAuthSession(db, token) { if (token) db.run('DELETE FROM auth_sessions WHERE token_hash=?', sha(token)); }

export function publicUser(u) {
  if (!u) return null;
  return { id: u.id, role: u.role, name: u.name, phone: u.phone, email: u.email, lang: u.lang,
    notify_sms: !!u.notify_sms, notify_whatsapp: !!u.notify_whatsapp, notify_email: !!u.notify_email, no_show_count: u.no_show_count };
}

/** tiny in-memory sliding-window limiter (per key) */
export class Limiter {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  take(key, now = Date.now()) {
    const arr = (this.hits.get(key) || []).filter(t => now - t < this.windowMs);
    if (arr.length >= this.max) { this.hits.set(key, arr); return false; }
    arr.push(now); this.hits.set(key, arr);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (!v.some(t => now - t < this.windowMs)) this.hits.delete(k);
    return true;
  }
  reset(key) { this.hits.delete(key); }
}
