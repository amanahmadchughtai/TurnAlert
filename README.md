# TurnAlert: clinic token and live-queue system

[![Tests](https://github.com/amanahmadchughtai/TurnAlert/actions/workflows/tests.yml/badge.svg)](https://github.com/amanahmadchughtai/TurnAlert/actions/workflows/tests.yml)
![Node.js](https://img.shields.io/badge/Node.js-22-339933)
![SQLite](https://img.shields.io/badge/SQLite-built--in-003B57)

Patients book a token from home, watch the live queue on their phone, get alerted before their turn (in-app, SMS, WhatsApp, email) and check in by scanning the clinic QR. Walk-ins taken at the desk join the same queue. A missed token is never wasted: it is moved back and its time goes to the next patient.

Software Engineering semester project. Zero-framework Node.js, SQLite, vanilla JavaScript.

| Patient app | Reception desk |
|---|---|
| <img src="docs/patient-app.png" alt="Patient app showing a live token" width="230"> | <img src="docs/staff-desk.png" alt="Reception desk with the token board" width="620"> |

*Screenshots show demo data.*

**Team:** [Aman Ahmad Chughtai](https://www.linkedin.com/in/aman-ahmad-chughtai-103a68417/) and [Alishba Abrar](https://www.linkedin.com/in/alishba-abrar-83879b32a/)

## Run it

Needs **Node.js 22.13 or newer** (uses the built-in `node:sqlite`).

```bash
npm install          # qrcode + jsqr only
npm run demo         # seeds demo data and starts on http://localhost:3000 with the time machine on
npm test             # 30 automated tests
```

| Screen | Address |
|---|---|
| Patient app (phone) | `http://localhost:3000/` |
| Staff console (reception, doctor, admin) | `http://localhost:3000/staff` |
| Waiting-room TV | printed in the console on start, and in Staff > Rules & settings |
| Live token page | `/t/<code>` (opened from the slip QR or an SMS link) |

Demo logins: patient `0300 1234567` / `demo1234`, reception `0300 2222222` / `Recep@123`, doctor `0300 3333331` / `Doctor@123`, admin `0300 1111111` / `Admin@123`.

### Production
```bash
ADMIN_PHONE=03001234567 ADMIN_PASSWORD='a-long-password' npm run init-admin
npm start      # (Windows: just `npm start`; to change port use `set PORT=8080` first) then set the public web address in Staff > Rules & settings
```
Put it behind HTTPS (Caddy, nginx or any host) and set the public web address in settings so SMS links and QR codes point to it. Phone camera scanning inside the app needs HTTPS; over plain HTTP patients can still scan with their phone's normal camera app.

## How the queue works

* A doctor's session is cut into equal slots. Token number = slot position. Every active booking owns exactly one slot (enforced by unique indexes in the database).
* **Check-in:** the clinic QR (on the TV and the staff desk) rotates every 30 s so a photo cannot be reused from home. Scanning opens 20 min before the slot.
* **Calling:** patients who are present are called first, in order. The doctor is never kept waiting for someone who is not there.
* **Missed turn:** when a slot is due, nobody is present and the doctor is free, the token waits a 5 min grace period, then moves behind the next 3 waiting patients and the next patient takes that time. If that patient also does not come, the same happens to them, and so on until someone is there. After 2 push-backs a token goes to the end of the queue. It is never cancelled automatically, and the patient can scan at any time to rejoin.
* **Cancellation:** the freed slot is offered to the session waiting list first, then to booked patients who asked for an earlier time. Offers expire after 4 min and pass to the next person. Accepting an upgrade frees that patient's old slot, so the gap moves down the line.
* **Walk-ins** get the next free slot (or an overflow slot after closing time) in the same queue and can get a printed slip with a QR.
* **Alerts:** patients choose 1, 2 or 3 patients ahead; plus a reminder 60 min before, a "leave now" alert based on travel time, and a "your turn" alert. Also on schedule changes, delays, push-backs and offers. Messages are in English or Urdu.
* **Strikes:** 3 unattended tokens block online booking (reception can still book that patient).
* Priority patients, pause/resume, delay announcements, phone booking by reception, reports and an activity log are in the staff console.

All settings above are editable in Staff > Rules & settings.

## SMS, WhatsApp, email

In-app alerts always work. Other channels are sent from an outbox, through the provider you connect with environment variables:

| Channel | Variables |
|---|---|
| SMS and WhatsApp (Twilio) | `TWILIO_SID`, `TWILIO_TOKEN`, then `TWILIO_FROM` (or `TWILIO_MESSAGING_SERVICE`) for SMS and `TWILIO_WHATSAPP_FROM` for WhatsApp |
| SMS through any HTTP gateway (e.g. a local Pakistani provider) | `SMS_WEBHOOK_URL` (+ optional `SMS_WEBHOOK_TOKEN`) |
| WhatsApp Cloud API (Meta) | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID` |
| Email (Resend) | `RESEND_API_KEY`, `MAIL_FROM` |

Without credentials, messages are recorded as **simulated** and shown in Staff > Message outbox, so the whole flow can be demonstrated. Failed sends are retried automatically.

## Demo script (about 5 minutes)

1. Patient app: log in, open the home ticket, book a token, change alert distance.
2. Staff console as reception: show the live queue, walk-in token, print slip.
3. Open the TV display next to it. Scan the QR with a phone (or press **Arrived** on the desk).
4. As admin use the **Demo time machine** (+5 / +10 min): a token whose patient is absent moves back after the grace period, and the next patient takes the time. Watch the patient phone update live.
5. Cancel a token and show the slot offer going out. Open Message outbox to see the SMS/WhatsApp text.

## Project layout

```
server.js        HTTP API, SSE live updates, static files
src/engine.js    queue rules (no clock inside: every function takes `now`, so it is fully testable)
src/db.js        SQLite schema and transaction helper
src/notify.js    SMS / WhatsApp / email senders     src/messages.js  EN + UR templates
src/auth.js      scrypt passwords, sessions         src/qr.js        rotating signed QR
src/reports.js   statistics
public/          patient app, staff console, TV display, track page, slip (no build step)
test/            engine, fuzz and API tests
docs: see the separate SRS document
```

## Security notes
Passwords hashed with scrypt; session tokens stored hashed in an HttpOnly SameSite cookie; Origin check and JSON-only writes against CSRF; strict Content-Security-Policy; login and registration rate limits; rotating check-in QR; secret key for the TV screen; all SQL parameterised; staff routes check role (a doctor sees only their own session).

## Known limitations
* SMS / WhatsApp / email delivery needs your own provider account; it was tested only in simulated mode.
* No OTP phone verification at sign-up yet (the natural next step, via the same SMS provider).
* Clinic time zone is fixed at UTC+5 (`TZ_OFFSET_MIN` to change).
* Single clinic per installation; SQLite is plenty for one clinic, a larger deployment would move to PostgreSQL.
