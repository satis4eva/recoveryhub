# RecoveryHub

Vehicle recovery dispatch platform. A control room logs breakdowns and accidents, private recovery companies quote by SMS or WhatsApp link, the control room compares quotes and awards the job, drivers work the job from their phone, and customers follow the truck live.

## What's in it

| Who | Where | What they can do |
|---|---|---|
| Control room (your client) | Log in at `/` | Log incidents with registration lookup and gross vehicle weight, compare quotes (price, ETA, distance, passengers, truck capacity), award, track live, approve change requests, authorise collection for the customer, book taxis for passengers, mark paid, cancel, see the full audit log and every message sent. Add recovery companies (creates their login) and control room users. |
| Recovery company | Log in at `/` with their email, or the quote link in each alert (`/q/…`) | Quote (price, ETA, truck, passengers they'll take), withdraw before award, assign driver and truck, request changes, hand a job back, add delivery notes and photos, manage vehicles (seats, max load) and drivers. Can't edit or delete jobs. |
| Driver | Log in at `/` on their phone with their email or username | Start journey (shares GPS for the live ETA), arrive, damage sheet (works at night with no photos), confirm passengers, customer signs on the phone or flag why not, load, arrive at drop-off, delivery notes, garage or storage signs, or flag an unattended drop. |
| Customer | SMS link `/c/…` | Share exact location or drop a pin, add photos, passengers and notes, track the truck and ETA, sign remotely after a text code if they couldn't at the roadside, view and print the job sheet. |
| Drop-off site | SMS link `/s/…` | After an unattended drop-off, check the delivery notes and damage sheet and sign to confirm receipt. |

**Invoicing and reports**

- Self-billed invoices from each recovery company to the client, created per delivered job or in bulk from the agreed price plus approved extras. VAT is added at the rate in Settings only when the recovery company has a VAT number. Invoices are numbered `SB-000001` onwards and can be marked paid or voided, never edited. A voided job can be invoiced again.
- Printable invoices and monthly statements for the control room and each recovery company (Print or save as PDF).
- Jobs and spend report: filter by date, company and status; totals, breakdowns by company, month and type; CSV download.
- Billing details (client name, address, VAT number, payment terms, VAT rate, self-billing wording) under Settings. Self-billing needs a written agreement with each recovery company; check the invoice wording with an accountant.
- Quote prices exclude VAT.

**Customer payments (payment links)**

- On each job the control room chooses who collects from the customer: the control room, the recovery company, or no charge.
- The control room saves its own payment link under Settings; each recovery company saves its own in its portal (Stripe, SumUp, Square, DPayments or any https link). The collector sends the link with the amount, or pastes a link made for that job. Money goes straight to the collector and never through RecoveryHub.
- The customer gets a text and a Pay now button on their tracking page showing the amount, the payee and the payment site. Only https links are accepted, and the control room can switch off a company's link.
- The collector marks the payment received with the provider's reference. Jobs paid to the recovery company by the customer are left out of the self-billed invoices, and the report shows who collected what.
- Payment settings are managed only by DBS platform admins, in the control room's Platform tab: the payment link and gateways for the control room and for each recovery company, and switching a company's link off. The first `ADMIN_USERNAME` login becomes the platform admin; platform admins can mark new control room users as platform admins. Other control room users and recovery companies use the links on jobs but can't see or change them.
- Payment gateways (DPayments, Stripe, SumUp, Square, PayPal): keys can be saved now for each account (encrypted with AES-256-GCM from `APP_SECRET`; changing `APP_SECRET` means keys must be entered again). Jobs show a Create link with … button for each connected gateway. Automatic links are switched on per provider by adding its adapter in `server/gateways.js` (`create-link`), which currently replies that the API isn't connected yet.

Rules enforced on the server: the vehicle can't be loaded without a damage sheet, a collection signature (or flagged reason) and confirmed passengers; the damage sheet locks once collection is signed or flagged; delivery needs a note first; photos, notes, signatures and the audit log can be added to but never edited or deleted; companies with expired documents can quote but can't be awarded; customer details are hidden from companies until they're awarded.

## Stack

Node.js 20.12 or newer, no framework. One runtime dependency (`mysql2`). MySQL 8 or MariaDB in production. Plain HTML, CSS and JavaScript frontend with Leaflet and OpenStreetMap maps. Tests run on Node's built-in SQLite, so they need no database server.

```
server/        API, database, workflow rules, integrations
  core.js        job views per role, awarding, quotes, ETA
  jobflow.js     roadside rules: status, damage, passengers, signatures, notes
  routes.js      all API endpoints and permissions
  services/      notify (Twilio), maps, vehicle lookup, taxi, files
public/        frontend (index.html, app.js, ui.js, styles.css)
tests/         end-to-end API tests (npm test)
```

## Run locally

```bash
npm install
cp .env.example .env      # set APP_SECRET, ADMIN_PASSWORD and database details
npm run migrate
npm run seed:demo         # optional: three demo recovery companies with logins
npm start                 # http://localhost:3000
```

To try it with no MySQL, set `DB_CLIENT=sqlite` and `SQLITE_FILE=./local.db` in `.env` (Node 22.5 or newer).

Run the tests with `npm test`.

## Deploy on Hostinger

1. Push this folder to a GitHub repository.
2. In hPanel, create a MySQL database and user. Note the database name, user and password.
3. Create a Node.js web app for `recovery.dbsgroup.io` (or your chosen domain), connected to the GitHub repository. Entry file `server/index.js`, start command `npm start`, Node 20 or newer.
4. Add the environment variables from `.env.example`. At minimum: `APP_URL`, `APP_SECRET`, `ADMIN_PASSWORD`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (`DB_HOST=127.0.0.1`), and `UPLOAD_DIR` pointing to a folder outside the app folder so redeploys don't remove photos and signatures.
5. Deploy. Tables and the first control room login are created on first start.
6. Log in as `ADMIN_USERNAME` and add your recovery companies under Recovery companies. Each gets a login, sent to their phone.

## Integrations

| Service | Setting | Without it |
|---|---|---|
| Twilio SMS and WhatsApp | `TWILIO_*` | Messages are only logged, and shown in the control room's Messages tab. |
| WhatsApp templates | `TWILIO_WHATSAPP_TEMPLATE_SID` | Business-started WhatsApp messages need a Meta-approved template. Create one in Twilio with a single `{{1}}` variable for the message text. Without it, WhatsApp only works inside a 24-hour reply window, so use SMS for alerts until it's approved. |
| Google Maps | `GOOGLE_MAPS_KEY` (Geocoding and Distance Matrix APIs) | UK postcodes are placed with postcodes.io, and drive times are estimated from distance. |
| DVLA Vehicle Enquiry Service | `DVLA_API_KEY` (apply on the DVLA developer portal) | The control room picks the vehicle type for a typical weight. |
| Vehicle-spec provider (model, kerb and gross weight) | `VEHICLE_SPEC_*` | DVLA data, with typical weights from the vehicle type when DVLA has none. Map the provider's reply fields with `VEHICLE_SPEC_MAP`. |
| Minicabit taxi quotes | `TAXI_PROVIDER=minicabit`, `MINICABIT_*` | Demo quotes, marked as such. Once minicabit (CMAC Group) sends their partner API documentation, fill in `quoteMinicabit` and `bookMinicabit` in `server/services/taxi.js`. |

## Security notes

- Passwords are hashed with scrypt. New company, driver and control room logins get a temporary password and must set their own on first login.
- Login and code requests are rate limited. Sessions last 12 hours.
- Links in messages use long random tokens. The customer's remote signature also needs a 6-digit code sent to their phone.
- Photos and signatures are stored under `UPLOAD_DIR` with unguessable names. Back up that folder with the database.
- Hostinger provides HTTPS. Keep `APP_SECRET` private; changing it logs everyone out.

## Not built yet

- Emailing the job sheet as a PDF (customers and the control room open and print it from the link today)
- More than one client company on the same installation (each client gets its own installation for now)
- Automatic reminders to recovery companies before their documents expire
