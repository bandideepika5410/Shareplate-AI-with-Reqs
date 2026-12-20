# SharePlate AI (v2.2)

Real-time food-rescue platform: donors list surplus food, NGOs within 5 km are alerted live, the first claim locks the donation, a volunteer verifies pickup with an OTP and delivery with a photo, and donors get monthly PDF receipts. Includes ML surplus prediction, weighted NGO matching, a waste-reduction simulation, route optimisation, a live impact dashboard, an NGO need board, role-based security and an audit trail.

Upgraded from your original `shareplate-ai` project: the matching weights, PDF writer, SSE live updates, demo accounts and the first-claim/OTP/photo flow were kept; persistence, roles, ML, routing, security and the full UI were added.

## Stack (and honest deviations from the brief)
| Brief | What is actually used | Why |
|---|---|---|
| Express | Node `http` + small router (server.js) | Built without network access, so only what could be run and tested here |
| Firestore | **SQLite** (`node:sqlite`, built into Node 22), file `data/shareplate.db` | You chose SQLite. Claims are atomic via a conditional `UPDATE ... WHERE status='listed'` |
| bcrypt / Argon2 | **scrypt** with per-user salt (Node `crypto`) | Same class of memory-hard hash, zero install. Swap for bcrypt/argon2 if your assessors insist |
| Validation library | Small schema validator `lib/util.js` | Same reason |
| helmet / rate-limit | Own security headers + sliding-window limiter (429) | Same reason |
| React + Tailwind | **Vanilla JS single-page app** (`public/index.html`), Leaflet + Chart.js from CDN | A React/Vite build could not be run or tested here |
| Google OR-Tools | OR-Tools is used **if installed** (`requirements.txt`); otherwise a built-in exact search (<=8 stops) / 2-opt solver | OR-Tools could not be installed here, so that code path is **untested** |
| Firebase real-time | Server-Sent Events (SSE) | Equivalent technology, no credentials needed |

## Windows setup (VS Code terminal, PowerShell)
Prerequisites: **Node.js 22.13 or newer** (`node -v`) and **Python 3.10+** (`python --version`).
```powershell
cd shareplate-ai
py -m venv .venv
.\.venv\Scripts\Activate.ps1          # if blocked: Set-ExecutionPolicy -Scope Process Bypass
pip install -r requirements.txt       # pandas, numpy, scikit-learn, ortools
copy .env.example .env                # then edit JWT_SECRET to a long random string
npm install                           # no runtime dependencies; harmless
npm start                             # http://localhost:3000   (or: npm run dev for auto-restart)
```
One terminal is enough: the Python ML/route service is started by the server on demand (it uses `PYTHON` from `.env`; keep the venv activated in that terminal, or set `PYTHON=.venv\Scripts\python.exe`).
If `ortools` fails to install on your Python version, delete that line; routing then uses the built-in solver.

### Tests
```powershell
npm test            # 46 Node tests: R1-R4 incl. OTP pickup + photo delivery, live SSE sync, restart persistence
npm run test:py     # 11 Python tests: prediction, MAE, simulation, matching, routing
```
Node tests that need Python are skipped (not failed) if pandas/scikit-learn are missing.
Reset demo data: stop the server, `npm run seed:reset`, start again.

### Demo accounts (password `demo123`)
donor: `canteen`, `hostel` | NGO: `asha`, `annapurna` (veg only), `bright` | volunteer: `vol1`, `vol2` | admin: `admin`.
The canteen has 90 days of seeded history (flagged `seeded=1`) so prediction and impact work immediately. Change or remove demo accounts before any real use.

## What is new in 2.1: OTP pickup and photo delivery, live
* Claim -> 6-digit OTP (hash only in the DB, 5-attempt lock, NGO can regenerate) -> NGO assigns a volunteer -> **only that volunteer** verifies the OTP (PICKED UP) and uploads a JPEG/PNG <= 2 MB (DELIVERED).
* A step tracker (LISTED -> CLAIMED -> VOLUNTEER ASSIGNED -> PICKED UP -> DELIVERED) with donor/NGO/volunteer details, OTP status, pickup and delivery times and the photo.
* Every status change is saved, audited, and pushed live (SSE) to the donor, NGO, volunteer and admins; donor and NGO also get stored notifications. Data and photos survive restarts (`data/shareplate.db`, `uploads/`, `data/.jwt_secret`).
* Step-by-step demo script: `docs/DEMO.md`.

## What is new in 2.2: distance in KM, and every food type visible to every nearby NGO
* **No Latitude/Longitude in the UI.** Registration, Profile and List Food use an *address / location name* plus two buttons: **Search address** and **Use my current location** (browser Geolocation API). Coordinates are kept in the database and sent by the page, but nobody types or sees them.
* **Distance in KM** is computed from the real stored coordinates with the Haversine formula (`lib/util.js`) and shown as e.g. `Donor Location: Main Canteen / NGO Location: Asha Seva Trust / Distance: 2.4 KM` in donation lists, donation details and the matching table.
* **Nearby NGOs within 5 KM** (name, location, distance, dietary preference) are listed on *List Food* and the donor dashboard (`GET /api/nearby-ngos`).
* **Dietary type no longer hides donations.** All food types (cooked, bakery, produce = vegetables/fruits, packaged) of any dietary type appear for every NGO within 5 KM. A mismatch (non-veg food, vegetarian-only NGO) is shown as a warning, lowers the match score, and the NGO must confirm it before claiming (`confirm_diet`). Expiry, capacity, the 5 KM radius and the atomic first-claim lock are unchanged. All eligible nearby NGOs are notified (SSE + stored), with the warning in the message where relevant.
* Permission denied / location unavailable / timeout / unsupported browser show a clear message and the address search remains available. Geolocation needs `https://` or `localhost`.
* Address search: registered places (signed-in users) first, then OpenStreetMap Nominatim queried **by the server**. If the server is offline the UI says so and "current location" still works. Optional env `GEOCODER_URL`.
* Existing databases are migrated automatically (`users.address`).

### 2.2.1: volunteer assignment
* The NGO's volunteer picker now shows `name (@username) · active pickups · KM from the pickup`, starts on "Select a volunteer…" (no accidental default) and refuses to assign without a choice. This avoids picking the wrong account when two volunteers have similar names (e.g. seeded "Ravi (Volunteer)" `vol1` vs your own registered "Ravi").
* The assigned volunteer's dashboard shows each pickup's food, quantity, category, diet, time left, pickup address, donor and NGO contacts, donor-to-NGO distance and distance from the volunteer, updates live, and receives a personal notification ("You have been assigned to pick up ..."). If the NGO re-assigns, the previous volunteer is told and the pickup disappears from their list.
* The volunteer dashboard now states the username you are logged in as, and the NGO sees "Assigned volunteer: name (@username)".
* The seeded demo history (90 delivered donations) is attached to `vol1`; a newly registered volunteer starts with zero.

## Documentation
`docs/API.md` (endpoints) | `docs/ARCHITECTURE.md` (schema, formulas, algorithms) | `docs/DEMO.md` (step-by-step demo per requirement).

## Verification status
See the bottom of `docs/ARCHITECTURE.md` ("What was and was not verified"). Nothing was run on Windows; the OR-Tools path, the browser rendering of charts/maps (CDN) and Firebase (not used) are unverified.

## Multilingual UI (English, Telugu and Hindi)

The existing Vanilla JavaScript UI now includes language selection in the sign-in screen and the signed-in navigation area. English remains the default. Choose **English**, **తెలుగు**, or **हिन्दी**; the selection is saved in browser `localStorage` (`sp_language`) and is restored after refresh and login. Language changes are applied immediately without a page reload.

Translation dictionaries are in `public/i18n/en.json`, `public/i18n/te.json`, and `public/i18n/hi.json`. The shared DOM translation layer is `public/i18n.js`; it translates rendered labels, text, placeholders, accessible labels, and chart labels without duplicating dashboards or changing API/database workflows. The backend serves JSON translation files with the correct content type.

### Run the multilingual version on Windows (VS Code)

1. Extract `SharePlate_AI_Multilingual.zip`.
2. Open the extracted `shareplate-ai` folder in VS Code.
3. Install Node.js 22.13+ and Python 3.10+ if they are not already installed.
4. Open **Terminal → New Terminal** and run:

   ```powershell
   copy .env.example .env
   npm install
   npm start
   ```

5. Open `http://localhost:3000` in your browser. Sign in with one of the demo accounts listed above (password `demo123`).
6. Use the language dropdown to choose English, తెలుగు, or हिन्दी. The choice is remembered in that browser.

To run the Python tests, activate your Python environment and run `npm run test:py`. To run the Node.js tests, run `npm test`.
