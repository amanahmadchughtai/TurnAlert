// Notification wording (English + Urdu). Every message is a small function of variables.
const sp = (s) => (s ? ' ' + s : '');

const EN = {
  booked: (v) => ({
    title: 'Token confirmed',
    body: `Token #${v.token} confirmed with ${v.doctor} on ${v.date} at ${v.time}. Scan the clinic QR when you arrive (check-in opens ${v.opens}).${sp(v.link && 'Live status: ' + v.link)}`,
  }),
  walkin: (v) => ({
    title: 'Token issued',
    body: `Token #${v.token} with ${v.doctor}, expected around ${v.time}. We will alert you before your turn.${sp(v.link && 'Live status: ' + v.link)}`,
  }),
  reminder: (v) => ({
    title: 'Appointment reminder',
    body: `Reminder: your visit with ${v.doctor} is today at ${v.time} (Token #${v.token}).`,
  }),
  alert: (v) => ({
    title: v.ahead <= 1 ? 'You are next' : 'Almost your turn',
    body: `${v.ahead === 0 ? 'You are next in line' : v.ahead + ' patient' + (v.ahead === 1 ? '' : 's') + ' ahead of you'} (Token #${v.token}). Please be ready at the clinic.${sp(v.link)}`,
  }),
  leave_now: (v) => ({
    title: 'Time to leave',
    body: `About ${v.mins} min until your turn (Token #${v.token}). Please set off now and scan the clinic QR when you arrive.`,
  }),
  your_turn: (v) => ({
    title: "It's your turn",
    body: `It's your turn! Token #${v.token}: please go to ${v.doctor}'s room${v.room}.`,
  }),
  moved_up: (v) => ({
    title: 'Your time moved up',
    body: `Good news: your time moved up to ${v.time} (Token #${v.token}). Please reach the clinic and scan the QR within ${v.grace} min, or your token will move back.`,
  }),
  shift: (v) => ({
    title: 'Queue updated',
    body: `Queue updated: your token is now #${v.token} (${v.time}).`,
  }),
  pushed_back: (v) => ({
    title: 'Token moved back',
    body: `You were not at the clinic at your time, so your token was moved back to #${v.token} (${v.time}), after ${v.n} patient${v.n === 1 ? '' : 's'}. Scan the QR on arrival to keep your place.`,
  }),
  pushed_end: (v) => ({
    title: 'Token moved to the end',
    body: `Your token is now last in line (#${v.token}, ${v.time}). It stays valid: scan the QR when you arrive and you will be seen when the doctor is free.`,
  }),
  priority: (v) => ({
    title: 'Priority care',
    body: `You have been moved to the front of the queue (Token #${v.token}).`,
  }),
  offer: (v) => ({
    title: 'Earlier slot available',
    body: `An earlier slot opened: ${v.time} (Token #${v.token}). Accept within ${v.ttl} min in the app.${sp(v.link)}`,
  }),
  offer_waitlist: (v) => ({
    title: 'A slot opened for you',
    body: `A slot opened with ${v.doctor} at ${v.time} (Token #${v.token}). Accept within ${v.ttl} min in the app.${sp(v.link)}`,
  }),
  moved_earlier: (v) => ({
    title: 'Moved to the earlier slot',
    body: `You are now booked for ${v.time} (Token #${v.token}) with ${v.doctor}.`,
  }),
  delay: (v) => ({
    title: 'Doctor is running late',
    body: `${v.doctor} is running about ${v.delay} min late. We will alert you before your turn.`,
  }),
  delay_clear: (v) => ({
    title: 'Back on schedule',
    body: `${v.doctor} is back on schedule.`,
  }),
  cancelled: (v) => ({
    title: 'Token cancelled',
    body: `Your token #${v.token} with ${v.doctor} at ${v.time} has been cancelled.`,
  }),
  expired: (v) => ({
    title: 'Token not used',
    body: `The session ended and token #${v.token} was not used. Please book again if you still need to see the doctor.`,
  }),
  paused: (v) => ({
    title: 'Short break',
    body: `${v.doctor} is on a short break. Your place in the queue is safe.`,
  }),
};

const UR = {
  booked: (v) => ({
    title: 'ٹوکن کنفرم',
    body: `ٹوکن ${v.token} ${v.doctor} کے ساتھ ${v.date} کو ${v.time} پر کنفرم ہو گیا۔ کلینک پہنچ کر QR اسکین کریں (چیک اِن ${v.opens} سے کھلے گا)۔${sp(v.link)}`,
  }),
  walkin: (v) => ({
    title: 'ٹوکن جاری',
    body: `آپ کا ٹوکن ${v.token} ${v.doctor} کے لیے، متوقع وقت ${v.time}۔ باری سے پہلے اطلاع دی جائے گی۔${sp(v.link)}`,
  }),
  reminder: (v) => ({
    title: 'یاد دہانی',
    body: `یاد دہانی: آج ${v.time} پر ${v.doctor} سے آپ کی ملاقات ہے (ٹوکن ${v.token})۔`,
  }),
  alert: (v) => ({
    title: v.ahead <= 1 ? 'اگلی باری آپ کی ہے' : 'باری قریب ہے',
    body: `${v.ahead === 0 ? 'اگلی باری آپ کی ہے' : 'آپ سے پہلے ' + v.ahead + ' مریض ہیں'} (ٹوکن ${v.token})۔ براہِ کرم کلینک پر تیار رہیں۔${sp(v.link)}`,
  }),
  leave_now: (v) => ({
    title: 'روانہ ہونے کا وقت',
    body: `باری میں تقریباً ${v.mins} منٹ باقی ہیں (ٹوکن ${v.token})۔ ابھی روانہ ہوں اور کلینک پہنچ کر QR اسکین کریں۔`,
  }),
  your_turn: (v) => ({
    title: 'آپ کی باری آ گئی',
    body: `آپ کی باری آ گئی! ٹوکن ${v.token}: براہِ کرم ${v.doctor} کے کمرے میں جائیں${v.room}۔`,
  }),
  moved_up: (v) => ({
    title: 'آپ کا وقت آگے آ گیا',
    body: `خوشخبری: آپ کا وقت آگے آ گیا ہے: ${v.time} (ٹوکن ${v.token})۔ ${v.grace} منٹ کے اندر کلینک پہنچ کر QR اسکین کریں ورنہ ٹوکن پیچھے ہو جائے گا۔`,
  }),
  shift: (v) => ({
    title: 'قطار تبدیل ہوئی',
    body: `قطار تبدیل ہوئی: آپ کا ٹوکن اب ${v.token} (${v.time}) ہے۔`,
  }),
  pushed_back: (v) => ({
    title: 'ٹوکن پیچھے کر دیا گیا',
    body: `آپ اپنے وقت پر کلینک میں موجود نہیں تھے، اس لیے ٹوکن ${v.n} مریضوں کے بعد، نمبر ${v.token} (${v.time}) پر کر دیا گیا۔ پہنچ کر QR اسکین کریں تاکہ جگہ برقرار رہے۔`,
  }),
  pushed_end: (v) => ({
    title: 'ٹوکن آخر میں',
    body: `آپ کا ٹوکن اب قطار میں سب سے آخر میں ہے (${v.token}، ${v.time})۔ یہ اب بھی درست ہے: پہنچ کر QR اسکین کریں، ڈاکٹر فارغ ہوتے ہی آپ کو دیکھیں گے۔`,
  }),
  priority: (v) => ({
    title: 'ترجیحی علاج',
    body: `آپ کو قطار میں سب سے آگے کر دیا گیا ہے (ٹوکن ${v.token})۔`,
  }),
  offer: (v) => ({
    title: 'پہلے کا وقت دستیاب',
    body: `پہلے کا وقت دستیاب ہے: ${v.time} (ٹوکن ${v.token})۔ ${v.ttl} منٹ کے اندر ایپ میں قبول کریں۔${sp(v.link)}`,
  }),
  offer_waitlist: (v) => ({
    title: 'آپ کے لیے وقت خالی ہوا',
    body: `${v.doctor} کے پاس ${v.time} کا وقت خالی ہوا ہے (ٹوکن ${v.token})۔ ${v.ttl} منٹ کے اندر ایپ میں قبول کریں۔${sp(v.link)}`,
  }),
  moved_earlier: (v) => ({
    title: 'پہلے وقت پر منتقل',
    body: `اب آپ ${v.doctor} کے ساتھ ${v.time} پر بُک ہیں (ٹوکن ${v.token})۔`,
  }),
  delay: (v) => ({
    title: 'ڈاکٹر تاخیر سے ہیں',
    body: `${v.doctor} تقریباً ${v.delay} منٹ تاخیر سے ہیں۔ باری سے پہلے آپ کو اطلاع دی جائے گی۔`,
  }),
  delay_clear: (v) => ({
    title: 'وقت پر واپس',
    body: `${v.doctor} اب مقررہ وقت پر چل رہے ہیں۔`,
  }),
  cancelled: (v) => ({
    title: 'ٹوکن منسوخ',
    body: `${v.doctor} کے ساتھ ${v.time} کا آپ کا ٹوکن ${v.token} منسوخ کر دیا گیا ہے۔`,
  }),
  expired: (v) => ({
    title: 'ٹوکن استعمال نہیں ہوا',
    body: `سیشن ختم ہو گیا اور ٹوکن ${v.token} استعمال نہیں ہوا۔ ڈاکٹر کو دکھانا ہو تو دوبارہ بُک کریں۔`,
  }),
  paused: (v) => ({
    title: 'مختصر وقفہ',
    body: `${v.doctor} مختصر وقفے پر ہیں۔ قطار میں آپ کی جگہ محفوظ ہے۔`,
  }),
};

export function render(kind, lang, vars) {
  const t = (lang === 'ur' ? UR : EN)[kind] || EN[kind];
  if (!t) return { title: kind, body: kind };
  return t(vars);
}
