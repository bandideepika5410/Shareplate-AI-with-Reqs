# Architecture
Browser SPA (`public/index.html`) -> REST + SSE -> `server.js` (Node) -> SQLite (`db.js`) ; ML/routing: `server.js` spawns `python ml/ml.py` (JSON in/out).
Files: `lib/util.js` (hash, JWT, validation, rate limit), `lib/match.js` (scoring), `lib/pdf.js` (PDF writer), `ml/ml.py` (prediction, simulation, routing), `tests/`, `ml/test_ml.py`.

## Database schema (SQLite)
users(id, username UNIQUE, pw[scrypt], role, name, phone, lat, lng, diet, capacity, active, created_at) |
donations(id, donor_id, name, qty, kind, diet, address, lat, lng, description, expires_at, status, ngo_id, volunteer_id, otp_hash, otp_salt, otp_tries, photo, created_at, claimed_at, picked_at, delivered_at, seeded) |
status_history(id, donation_id, status, at, user_id, note) | needs(id, ngo_id, category, qty, diet, urgency, needed_by, active, created_at) |
audit_log(id, user_id, role, action, record_id, at) | notifications(id, user_id, donation_id, msg, at, read).
Status flow: listed -> claimed -> picked_up -> delivered; any open state -> expired (automatic) ; listed -> cancelled.

## Key mechanisms
* **Atomic claim:** `UPDATE donations SET status='claimed',... WHERE id=? AND status='listed' AND expires_at>?`; only the call with `changes===1` wins, others get 409 (tested with 5 concurrent claims).
* **OTP:** 6 digits from `crypto.randomInt`; stored only as HMAC-SHA256(salt+otp) (`otp_hash`, cleared after successful pickup); shown to the claiming NGO at claim time; 5 wrong tries lock it (423); the NGO can generate a new one (`/otp`). Never logged, audited, notified or sent over SSE (tested).
* **Pickup / delivery actors:** only the volunteer assigned to the donation. Pickup and delivery `UPDATE`s are conditional on the previous status, so a repeat or race cannot double-process.
* **Delivery photo:** raw upload, signature check (JPEG `FF D8 FF` / PNG header), <= 2 MB, saved as `uploads/<random>.jpg|png` (mode 0600) with `photo`, `photo_sha256`, `photo_size` in the database; served only through an authenticated endpoint to the donor, NGO, volunteer and admins.
* **Real-time sync:** `statusEv()` runs after every status change: live `donation-status` to the donation's parties + admins, and a stored + live notification to the other parties. Stored notifications are re-fetched when the browser reconnects.
* **Restart safety:** SQLite file + `uploads/` hold all state. If `JWT_SECRET` is not set, one secret is generated once and kept in `data/.jwt_secret`, so tokens and OTP hashes stay valid across restarts.
* **Contact protection:** donor phone/exact address are returned only to the donation's donor, claiming NGO, assigned volunteer and admin.
* **Expiry:** checked on every request and every 30 s; open donations past `expires_at` become `expired` and cannot be claimed, picked up or delivered.

## Matching score (max 100) - lib/match.js
distance 30*(1-km/5) + capacity 20*min(1, remaining/qty) + dietary 20 + safe-time 15*min(1,(minutes_left-ETA)/60) + NGO need 15*urgency*min(1,need_qty/qty).
Hard exclusions: >5 km, veg-only NGO vs non-veg food, minutes_left <= ETA (30 km/h + 5 min), no remaining daily capacity.

## Surplus prediction (ml.py)
Daily totals for the last 90 days (missing days = 0). Features: lag1, lag2, lag7, 7-day mean, day of week. Chronological 80/20 split (no shuffling). Models: 7-day-mean baseline, Ridge, RandomForest; the lowest-MAE model is refit on all data and predicts tomorrow. <28 days or <10 donation days -> explicit "Insufficient history" message.

## Waste simulation (ml.py)
Seeded scenario: 5 NGOs, 30 donations. FCFS = nearest NGO claims first, no checks. Intelligent = hard filters + weighted score + splitting across NGOs. Waste = meals not delivered. Assumptions are returned by the API and shown in the UI. The result is a property of this synthetic scenario, not a field measurement; robustness over 20 other seeds is reported alongside.

## Route optimisation
OR-Tools (time-window + capacity dimensions) when installed, else exact permutation search (<=8 stops) or 2-opt. Compares the closed tour depot -> stops -> depot in optimised order vs posting (created_at) order. Stops beyond vehicle capacity are dropped (most urgent kept).

## Impact formulas
meals = sum(qty) of delivered donations; kg = meals x 0.4 (assumed kg per meal); CO2e = kg x 2.5 (assumed kg CO2e avoided per kg of food waste). Both constants are assumptions in `server.js`. Seeded demo history is included unless `?exclude_seed=1`.

## What was and was not verified
Verified in the build sandbox (Linux, Node 22.23, Python 3.12, pandas/scikit-learn): `npm test` 35/35 pass (includes `tests/otp-photo.test.js`: the 10 OTP/photo scenarios, live SSE sync, restart persistence, log/OTP leakage), `python -m unittest` 11/11 pass, and a headless-browser run of the full donor -> NGO -> volunteer -> donor workflow with four simultaneously logged-in users (no page refreshes, no JS errors), plus a real server restart.
NOT verified: running on Windows; Google OR-Tools path (not installable there); browser rendering of Chart.js/Leaflet pages (CDN blocked in the sandbox; the API data behind them is tested); behaviour at scale.
Not implemented as requested: React/Tailwind, Express, Firebase, bcrypt/Argon2, validation/rate-limit libraries (see README table). Not built: separate pages for landing/login are combined in one screen; "Donation Details", "NGO Matching" and "Profile" are views inside the SPA.

## v2.2 changes
* **Visibility vs claimability** (`lib/match.js`): `visible` = within 5 km (and the donation is listed/unexpired). `ok` = claimable = visible AND enough safe time AND remaining capacity. Dietary type affects only `diet.compatible` (warning) and the 20-point diet part of the score (0 on a mismatch).
* **Distance**: `km()` Haversine, R = 6371 km, on stored coordinates; displayed to 0.1 km. `users.address` holds the human-readable location; `lat/lng` stay internal.
* **Notifications**: on POST /api/donations every active NGO with `ok` (within 5 km, time and capacity available) is notified, vegetarian-only NGOs included.
