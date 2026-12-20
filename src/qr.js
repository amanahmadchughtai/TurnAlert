// Rotating clinic check-in code. The QR on the waiting-room screen changes every `windowSec` seconds, so a
// photo of it sent to someone at home stops working within a couple of minutes.
import { createHmac, timingSafeEqual } from 'node:crypto';

const mac = (secret, w) => createHmac('sha256', secret).update('checkin:' + w).digest('base64url').slice(0, 16);

export function makeCode(secret, now, windowSec = 30) {
  const w = Math.floor(now / (windowSec * 1000));
  return `${w.toString(36)}.${mac(secret, w)}`;
}

/** @returns {{ok:true}|{ok:false, reason:'invalid'|'expired'}} */
export function verifyCode(secret, code, now, windowSec = 30, slack = 4) {
  const m = /^([0-9a-z]{1,10})\.([A-Za-z0-9_-]{16})$/.exec(String(code || ''));
  if (!m) return { ok: false, reason: 'invalid' };
  const w = parseInt(m[1], 36);
  const good = Buffer.from(mac(secret, w)), got = Buffer.from(m[2]);
  if (good.length !== got.length || !timingSafeEqual(good, got)) return { ok: false, reason: 'invalid' };
  const cur = Math.floor(now / (windowSec * 1000));
  if (w > cur + 1 || cur - w > slack) return { ok: false, reason: 'expired' };
  return { ok: true };
}
