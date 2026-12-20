# API (JSON over HTTP; `Authorization: Bearer <token>`; 401 = no/invalid token, 403 = wrong role, 429 = rate limited)
Roles: D donor, N ngo, V volunteer, A admin, * any signed-in user.

| Method & path | Roles | Purpose |
|---|---|---|
| POST /api/register, /api/login | public | Register (donor/ngo/volunteer only) / sign in -> `{token,user}` |
| GET/PUT /api/me | * | Profile (name, phone, address, lat, lng, diet, capacity). The UI sends lat/lng from the location picker; users never type them |
| GET /api/health | public | Health check |
| GET /api/donations?status= | * | Role-scoped list (donor: own; NGO: ALL listed donations within 5 km (any food type / diet) + own claimed, with `match` incl. `match.diet {compatible,level,message}`; volunteer: assigned; admin: all) |
| POST /api/donations | D | List food: name, qty, kind(cooked/bakery/produce/packaged), diet(veg/nonveg/vegan), address, lat, lng, expires_at, description. Rejects expired / <30 min / unsafe window |
| GET /api/donations/:id | party/eligible NGO/A | Details + status history (contacts only for parties) |
| DELETE /api/donations/:id | D (owner) | Cancel an unclaimed listing |
| POST /api/donations/:id/claim | N | Body `{confirm_diet:true}` is required when `match.diet.compatible` is false (409 otherwise). Atomic first-claim lock; returns the 6-digit OTP (only now; only a salted HMAC is stored) |
| POST /api/donations/:id/otp | N (claimer) | Generate a NEW pickup OTP (lost OTP or locked after 5 wrong tries); old OTP dies, attempts reset; audited |
| POST /api/donations/:id/assign | N (claimer) | `{volunteerId}` |
| POST /api/donations/:id/pickup | V (the assigned volunteer only) | `{otp}`; wrong OTP -> 400 with attempts left; 5th wrong -> 423 locked; success -> `picked_up` + `picked_at` |
| POST /api/donations/:id/deliver | V (the assigned volunteer only) | Real file upload: raw bytes with `Content-Type: image/jpeg` or `image/png` (what the UI sends), or JSON `{photo: base64}`. <= 2 MB (413), signature checked (400), pickup must be verified first (409). Stores file + SHA-256, sets `delivered` + `delivered_at` |
| GET /api/donations/:id/photo | parties, A | Authenticated photo download |
| GET /api/nearby-ngos?lat=&lng= | D, A | NGOs within 5 km of a point (defaults to profile): name, location label, diet, `distance_km` (Haversine). No phones/coordinates |
| GET /api/geocode?q= | public (rate-limited) | Address search -> `{results:[{label,lat,lng,source}], online, note}`. Registered places only for signed-in callers; online lookup via Nominatim (server-side) |
| GET /api/matches/:id | D(owner), N, A | Weighted match scores per NGO (NGOs see only their own) |
| GET /api/receipts, GET /api/receipt?month=YYYY-MM | D | Months list / PDF receipt |
| GET /api/predict[?donorId] | D, A | Python regression on 90 days of history: models, MAE, actual vs predicted, next day |
| GET /api/simulate?seed=42 | * | 30-donation FCFS vs intelligent simulation |
| POST /api/route | N, V, A | `{donationIds,capacity}` -> optimised order, km, ETA, reduction vs posting order |
| GET /api/stats[?exclude_seed=1] | * | Impact from delivered records: meals, kg, CO2e, donations, NGOs, weekly, monthly |
| GET/POST /api/needs, PUT/DELETE /api/needs/:id | * read; N write (owner) | NGO need board |
| GET /api/notifications, POST /api/notifications/read | * | Stored notifications |
| GET /api/events?token= | * | SSE stream. Events: `ready`, `notification {donation_id,msg,at}` (donor/NGO/volunteer of a donation, also stored), `donation-status {id,status,event,at,msg}` (only the donation's donor, NGO, volunteer + admins; NGOs also get listed/claimed/expired/cancelled so their lists refresh). The OTP is never sent over SSE |
| GET /api/volunteers[?donationId=] | N, A | Volunteers to assign: id, name, username, location, active_pickups, distance_km (to that donation's pickup point) |
| GET /api/admin/users, PUT /api/admin/users/:id | A | List; change role/active (audited) |
| GET /api/admin/audit?limit=, GET /api/admin/overview | A | Audit log; platform monitor |


Donation objects expose `otp_status` (`not generated | pending | locked | verified`), `otp_attempts_left` (parties only) and never the OTP or its hash. Phone numbers/addresses are visible only to the donation's donor, NGO, volunteer and admins.

Donation objects also carry `donor_location` (donor's area label), `ngo_location` and `distance_km` (km between the NGO and the pickup point, rounded to 0.1). Non-party viewers never receive raw coordinates or the exact pickup address.
