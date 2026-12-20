// Delivery of queued notifications. Rows are written by the engine inside its transaction (outbox pattern);
// this worker sends them. With no provider configured a message is marked "simulated" and stays visible in the
// admin outbox, so the whole flow can be demonstrated without paying for SMS.
const env = process.env;
const T = 8000;

async function post(url, { headers = {}, body, json = true } = {}) {
  const res = await fetch(url, { method: 'POST', headers: { ...(json ? { 'content-type': 'application/json' } : {}), ...headers }, body, signal: AbortSignal.timeout(T) });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  return res;
}
const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

const senders = {
  async sms(n) {
    if (env.TWILIO_SID && env.TWILIO_TOKEN && (env.TWILIO_FROM || env.TWILIO_MESSAGING_SERVICE)) {
      const f = new URLSearchParams({ To: n.to_addr, Body: n.body });
      if (env.TWILIO_MESSAGING_SERVICE) f.set('MessagingServiceSid', env.TWILIO_MESSAGING_SERVICE); else f.set('From', env.TWILIO_FROM);
      await post(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_SID}/Messages.json`, { headers: { authorization: basic(env.TWILIO_SID, env.TWILIO_TOKEN), 'content-type': 'application/x-www-form-urlencoded' }, body: f, json: false });
      return 'sent';
    }
    if (env.SMS_WEBHOOK_URL) { // any local SMS gateway: we POST {to,text}
      await post(env.SMS_WEBHOOK_URL, { headers: env.SMS_WEBHOOK_TOKEN ? { authorization: 'Bearer ' + env.SMS_WEBHOOK_TOKEN } : {}, body: JSON.stringify({ to: n.to_addr, text: n.body }) });
      return 'sent';
    }
    return 'simulated';
  },
  async whatsapp(n) {
    if (env.TWILIO_SID && env.TWILIO_TOKEN && env.TWILIO_WHATSAPP_FROM) {
      const f = new URLSearchParams({ To: 'whatsapp:' + n.to_addr, From: 'whatsapp:' + env.TWILIO_WHATSAPP_FROM, Body: n.body });
      await post(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_SID}/Messages.json`, { headers: { authorization: basic(env.TWILIO_SID, env.TWILIO_TOKEN), 'content-type': 'application/x-www-form-urlencoded' }, body: f, json: false });
      return 'sent';
    }
    if (env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID) { // Meta WhatsApp Cloud API
      await post(`https://graph.facebook.com/v20.0/${env.WHATSAPP_PHONE_ID}/messages`, { headers: { authorization: 'Bearer ' + env.WHATSAPP_TOKEN },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: n.to_addr.replace('+', ''), type: 'text', text: { body: n.body } }) });
      return 'sent';
    }
    return 'simulated';
  },
  async email(n) {
    if (env.RESEND_API_KEY && env.MAIL_FROM) {
      await post('https://api.resend.com/emails', { headers: { authorization: 'Bearer ' + env.RESEND_API_KEY }, body: JSON.stringify({ from: env.MAIL_FROM, to: n.to_addr, subject: n.title, text: n.body }) });
      return 'sent';
    }
    return 'simulated';
  },
};

let busy = false;
export async function deliverPending(db, now = Date.now()) {
  if (busy) return 0;
  busy = true;
  let n = 0;
  try {
    const rows = db.all("SELECT * FROM notifications WHERE status='pending' AND channel<>'inapp' ORDER BY id LIMIT 25");
    for (const r of rows) {
      try {
        const st = await senders[r.channel](r);
        db.run('UPDATE notifications SET status=?, attempts=attempts+1, sent_at=? WHERE id=?', st, now, r.id);
      } catch (e) {
        const failed = r.attempts + 1 >= 3;
        db.run('UPDATE notifications SET status=?, attempts=attempts+1, error=? WHERE id=?', failed ? 'failed' : 'pending', String(e.message).slice(0, 300), r.id);
      }
      n++;
    }
  } finally { busy = false; }
  return n;
}
export const providersConfigured = () => ({
  sms: !!((env.TWILIO_SID && env.TWILIO_TOKEN && (env.TWILIO_FROM || env.TWILIO_MESSAGING_SERVICE)) || env.SMS_WEBHOOK_URL),
  whatsapp: !!((env.TWILIO_SID && env.TWILIO_TOKEN && env.TWILIO_WHATSAPP_FROM) || (env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID)),
  email: !!(env.RESEND_API_KEY && env.MAIL_FROM),
});
