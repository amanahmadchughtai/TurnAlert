import { TZ_MIN, MIN } from './engine.js';

const avg = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);

export function report(db, from, to) {
  const rows = db.all(`SELECT a.*, s.date, s.doctor_id, d.name doctor FROM appointments a
      JOIN sessions s ON s.id=a.session_id JOIN doctors d ON d.id=s.doctor_id WHERE s.date BETWEEN ? AND ?`, from, to);
  const done = rows.filter(r => r.status === 'completed');
  const waits = done.filter(r => r.checked_in_at && r.called_at).map(r => Math.max(0, (r.called_at - r.checked_in_at) / MIN));
  const consults = done.filter(r => r.called_at && r.completed_at).map(r => (r.completed_at - r.called_at) / MIN);
  const online = rows.filter(r => r.source === 'online' && r.status !== 'cancelled');
  const neverCame = online.filter(r => r.status === 'expired' && !r.checked_in_at).length;
  const byDay = {}, byHour = Array.from({ length: 24 }, () => 0), byDoc = {};
  for (const r of rows) {
    const d = (byDay[r.date] ||= { date: r.date, completed: 0, cancelled: 0, expired: 0, total: 0 });
    d.total++; if (d[r.status] !== undefined) d[r.status]++;
    if (r.status === 'completed') byHour[new Date(r.slot_original + TZ_MIN * MIN).getUTCHours()]++;
    const x = (byDoc[r.doctor_id] ||= { doctor: r.doctor, completed: 0, total: 0, waits: [], consults: [] });
    x.total++;
    if (r.status === 'completed') {
      x.completed++;
      if (r.checked_in_at && r.called_at) x.waits.push((r.called_at - r.checked_in_at) / MIN);
      if (r.called_at && r.completed_at) x.consults.push((r.completed_at - r.called_at) / MIN);
    }
  }
  const notif = db.all(`SELECT channel, status, COUNT(*) n FROM notifications WHERE created_at BETWEEN ? AND ? GROUP BY channel, status`,
    Date.parse(from + 'T00:00:00Z') - TZ_MIN * MIN, Date.parse(to + 'T23:59:59Z') - TZ_MIN * MIN);
  return {
    from, to,
    totals: {
      tokens: rows.length, completed: done.length, cancelled: rows.filter(r => r.status === 'cancelled').length,
      expired: rows.filter(r => r.status === 'expired').length, walkin: rows.filter(r => r.source === 'walkin').length,
      online: rows.filter(r => r.source === 'online').length, pushed_back: rows.filter(r => r.push_count > 0).length,
      saved_by_pushback: done.filter(r => r.push_count > 0).length,
      avg_wait_min: avg(waits), avg_consult_min: avg(consults),
      no_show_rate: online.length ? Math.round((neverCame / online.length) * 1000) / 10 : null,
    },
    by_day: Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)),
    by_hour: byHour.map((n, h) => ({ hour: h, completed: n })).filter(x => x.hour >= 6 && x.hour <= 23),
    by_doctor: Object.values(byDoc).map(x => ({ doctor: x.doctor, total: x.total, completed: x.completed, avg_wait_min: avg(x.waits), avg_consult_min: avg(x.consults) })),
    notifications: notif,
  };
}
