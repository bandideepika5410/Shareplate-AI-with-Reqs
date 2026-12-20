# Phase-2 demo: OTP pickup + photo delivery, live (about 4 minutes)
Open **four browser windows** (use a private/incognito window for each so logins don't overwrite each other): http://localhost:3000. Password `demo123`. Each window shows **● live** next to the user name when its real-time connection is up.
1. **Window A - donor `canteen`:** List Food -> *Post surplus food* -> click **Track it**. Leave this window open on the donation page.
2. **Window B - NGO `asha`:** the bell shows a live alert ("New 40 meals ... away"). Open the donation -> **Claim this donation**. A large **Pickup OTP** appears (stored only as a hash; use *Generate new OTP* if lost). Watch window A move to **CLAIMED** by itself.
3. **Window B:** choose **Ravi (Volunteer)** -> **Assign**. Window A now shows the volunteer.
4. **Window C - volunteer `vol1`:** the dashboard lists the pickup under *Enter pickup OTP*. Open it, type a **wrong OTP** -> "Incorrect OTP. 4 attempts left". Type the OTP from window B -> **Confirm pickup**. Windows A and B update to **PICKED UP** with the pickup time, and the donor/NGO get a notification.
5. **Window C:** try a `.txt` file or a >2 MB image (blocked with a clear message); choose a JPEG/PNG -> preview -> **Upload & confirm delivery**. Windows A and B update to **DELIVERED** and show the photo and delivery time.
6. **Window A:** the donor sees status, volunteer, pickup/delivery times and the photo; Receipts -> download the PDF.
7. **Window D - admin:** open the donation (full history) and **Audit Log** (claim, assign, pickup attempts, pickup, deliver).
8. **Show security:** as `bright` (another NGO) or `vol2` open `/api/donations/<id>/photo` -> 403; without login -> 401. Enter 5 wrong OTPs -> "OTP locked"; the NGO regenerates a new OTP to unlock.
Persistence: stop the server (Ctrl+C), `npm start` again - the donation, status, times and photo are still there.

# Other requirement demos (R1-R4)
**R1** Use two browser windows. 1) `canteen` -> List Food -> Post (defaults ready) - note "N NGOs notified". 2) `asha` (other window): toast + bell show the alert instantly; open the donation -> Claim -> an OTP pops up. A second NGO (`bright`) claiming afterwards gets 409. 3) As `asha`: assign `Ravi`. 4) `vol1` -> My Pickups -> open -> enter OTP -> Confirm pickup. 5) Upload a JPEG/PNG -> Confirm delivery (status history shows each step). 6) `canteen` -> Receipts -> Download PDF.
**R2** `canteen` -> Prediction: 90-day chart, actual vs predicted, MAE per model, tomorrow's forecast. Register a new donor -> Prediction shows the "Insufficient history" message. Simulation: 30 donations, FCFS vs intelligent waste and the measured % (plus assumptions). Open any listed donation as donor/admin -> NGO matching table with scores and exclusion reasons. Try listing food with a past safe-until time -> rejected.
**R3** As `asha` claim 3+ donations (post several as `canteen`, using different lat/lng, e.g. 17.43/78.335 and 17.46/78.37) -> Routes -> select -> Optimise: Leaflet map, optimised vs posting-order km, 15% verdict, ETAs. Impact: live figures (they change after a delivery). Need Board: as `asha` publish a need; `canteen` sees it; matching scores for that food type rise.
**R4** Login as `canteen` (donor menu), then `asha` (NGO menu). Unauthorised: in the browser console as asha run `fetch('/api/admin/audit',{headers:{Authorization:'Bearer '+sessionStorage.sp_token}}).then(r=>r.status)` -> 403; without a header -> 401. Rate limit: run `for(let i=0;i<150;i++)fetch('/api/health')` then check a request -> 429 (limit set by `RATE_MAX`). Login as `admin` -> Audit Log (login, listing, claim, pickup, delivery, role changes) and Users & Roles.

## v2.2 demo: distance in KM and all food types visible
1. Sign in as `annapurna` (vegetarian-only NGO). Open **Profile**: there are no Latitude/Longitude fields, only the address and the *Use my current location* / *Search address* buttons.
2. In another browser (or computer) sign in as `canteen` -> **List Food** -> the *Nearby NGOs (within 5 KM)* table shows each NGO with its distance. Post `Chicken Biryani`, Dietary type `nonveg`.
3. As `annapurna` the donation appears within seconds (live) with a **diet warning** badge and a distance such as `4.3 KM`. Open it: Donor Location / NGO Location / Distance, the dietary warning, and *Claim anyway* asks for confirmation. `asha` (any food) sees it with no warning.
4. Post a `produce`, `bakery` and `packaged` item as `canteen`: all three NGOs see all of them.
5. Deny the browser's location permission on the Profile page: a clear message is shown and address search still works.
