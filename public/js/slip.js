// Printable 80 mm token slip with a QR that opens the live status page.
import { api, setClock, fmtTime, fmtDay } from './lib.js';
const code = new URLSearchParams(location.search).get('code') || ''; const o = document.getElementById('o');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
try {
  setClock(await api('/api/config'));
  if (!/^[a-z0-9]{8}$/.test(code)) throw new Error('Open this page from the staff console after issuing a token.');
  const a = await api('/api/track/' + code);
  o.innerHTML = `<div class="slip"><h1>${esc(a.clinic)}</h1><div class="sub">${esc(a.doctor.name)}${a.doctor.room ? ' · ' + esc(a.doctor.room) : ''}</div><div class="no">${a.token_no}</div><div class="lbl">Your token</div><hr>
    <div class="t">${esc(fmtDay(a.slot_time, (k) => ({ today: 'Today', tomorrow: 'Tomorrow' }[k] || k)))} · ${esc(fmtTime(a.slot_time))}</div><p>${esc(a.first_name)}</p><hr>
    <img src="/api/track/${code}/qr.svg" alt="Scan to follow your token live"><p><b>Scan to watch your turn live on your phone.</b></p>
    <p>Missed your turn? Scan the clinic QR at the desk and you will be called after the next patients.</p></div>
    <div class="bar"><button id="pbtn">Print</button></div>`;
  document.getElementById('pbtn').addEventListener('click', () => print());
  const img = o.querySelector('img'); const go = () => setTimeout(() => print(), 250); img.complete ? go() : img.addEventListener('load', go);
} catch (e) { o.innerHTML = `<div class="slip"><h1>Cannot make slip</h1><p>${esc(e.message)}</p></div>`; }
