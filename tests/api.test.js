import './env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { connect, db } from '../server/db.js';
import { migrate } from '../server/migrate.js';
import { createServer } from '../server/app.js';
import { uploadRoot } from '../server/services/files.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
let server;
let base;

async function api(method, path, body, token) {
  const r = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  return { ...j, status: r.status, _: j };
}
const ok = async p => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r._)); return r._; };
const login = async (u, p) => (await ok(api('POST', '/api/login', { username: u, password: p }))).token;
const lastLink = async (part) => (await db.all('SELECT link FROM messages WHERE link LIKE ? ORDER BY id DESC', [`%/${part}/%`]))[0].link.split('/').pop();

before(async () => {
  fs.mkdirSync(uploadRoot(), { recursive: true });
  await connect();
  await migrate({ quiet: true });
  server = createServer();
  await new Promise(r => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await db.close(); });

const S = {};

test('logins, companies, fleet', async () => {
  assert.equal((await api('GET', '/api/incidents')).status, 401);
  assert.equal((await api('POST', '/api/login', { username: 'admin', password: 'nope' })).status, 401);
  S.admin = await login('admin', 'admin-password-123');
  assert.equal((await api('POST', '/api/companies', { name: 'No Email Ltd', phone: '07700900999' }, S.admin)).status, 400, 'email required');
  const co = await ok(api('POST', '/api/companies', { name: 'Swift Recovery Ltd', area: 'Surrey', phone: '07700900100', alertChannel: 'whatsapp', email: 'Office@Swift.example' }, S.admin));
  assert.equal(co.email, 'office@swift.example');
  assert.equal((await api('POST', '/api/companies', { name: 'Copycat', phone: '07700900998', email: 'office@swift.example' }, S.admin)).status, 409, 'duplicate email');
  const co2 = await ok(api('POST', '/api/companies', { name: 'Metro Breakdown', area: 'Croydon', phone: '07700900400', email: 'ops@metro.example' }, S.admin));
  S.coId = co.id; S.co2Id = co2.id;
  S.company = await login('OFFICE@swift.example', co.tempPassword);
  assert.ok(await login(co.username, co.tempPassword), 'username still works');
  S.company2 = await login(co2.username, co2.tempPassword);
  await ok(api('POST', '/api/portal/trucks', { reg: 'wx21 klp', type: 'Flatbed 7.5t', seats: 2 }, S.company));
  await ok(api('POST', '/api/portal/trucks', { reg: 'CR18 MTB', type: 'Spectacle lift', seats: 1 }, S.company2));
  const d = await ok(api('POST', '/api/portal/drivers', { name: 'Dan Mitchell', phone: '07700900111' }, S.company));
  S.driver = await login(d.username, d.tempPassword);
  const d2 = await ok(api('POST', '/api/portal/drivers', { name: 'Leon Hart', phone: '07700900411' }, S.company2));
  S.driver2 = await login(d2.username, d2.tempPassword);
  const fleet = await ok(api('GET', '/api/portal/fleet', null, S.company));
  S.truckId = fleet.trucks[0].id; S.driverId = fleet.drivers[0].id;
  assert.equal(fleet.trucks[0].reg, 'WX21 KLP');
  assert.equal(fleet.trucks[0].capacity_kg, 3000);
  assert.equal((await api('GET', '/api/incidents', null, S.company)).status, 403);
});

test('full job: quote by link, award, roadside, unattended drop-off, site sign-off', async () => {
  const inc = await ok(api('POST', '/api/incidents', {
    type: 'breakdown', reg: 'WX19 ABC', make: 'Ford Transit', gvwKg: 3500, kerbKg: 2040, body: 'Large van (3.5t)',
    pickup: 'M25 J10 hard shoulder', drop: 'Croydon Auto Centre', custName: 'Sarah Collins', custPhone: '07700900222',
    pax: 2, paxNeed: 'with_vehicle', cond: ['Non-runner'], dropPhone: '02000000000',
  }, S.admin));
  S.inc = inc.id;
  assert.match(inc.ref, /^INC-\d+$/);
  const alertToken = (await db.get('SELECT token FROM alerts WHERE incident_id = ? AND company_id = ?', [inc.id, S.coId])).token;

  const view = await ok(api('GET', `/api/link/${alertToken}`));
  assert.equal(view.kind, 'alert');
  assert.equal(view.job.customer, undefined, 'customer details hidden before award');
  assert.equal((await api('POST', `/api/link/${alertToken}/quote`, { price: 150, etaMin: 20, truckId: view.trucks[0].id })).status, 400, 'passenger answer required');
  await ok(api('POST', `/api/link/${alertToken}/quote`, { price: 150, etaMin: 20, truckId: view.trucks[0].id, paxYes: 'yes', paxN: 1 }));
  assert.equal((await api('POST', `/api/link/${alertToken}/quote`, { price: 140, etaMin: 20, truckId: view.trucks[0].id, paxYes: 'no' })).status, 409);
  const t2 = (await db.get('SELECT id FROM trucks WHERE company_id = ?', [S.co2Id])).id;
  await ok(api('POST', `/api/portal/incidents/${inc.id}/quote`, { price: 120, etaMin: 50, truckId: t2, paxYes: 'no' }, S.company2));

  const det = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  assert.equal(det.quotes.length, 2);
  assert.equal(det.quotes[0].price, 120);
  const mine = det.quotes.find(q => q.companyId === S.coId);
  assert.equal(mine.seats, 1);
  await ok(api('POST', `/api/companies/${S.co2Id}/docs`, { valid: false }, S.admin));
  const metro = det.quotes.find(q => q.companyId === S.co2Id);
  assert.equal((await api('POST', `/api/incidents/${inc.id}/award`, { quoteId: metro.id }, S.admin)).status, 409, 'expired docs block award');
  assert.equal((await api('POST', `/api/incidents/${inc.id}/award`, { quoteId: mine.id }, S.company)).status, 403);
  await ok(api('POST', `/api/incidents/${inc.id}/award`, { quoteId: mine.id }, S.admin));

  assert.equal((await api('POST', `/api/portal/jobs/${inc.id}/assign`, { driverId: S.driverId }, S.company2)).status, 403);
  await ok(api('POST', `/api/portal/jobs/${inc.id}/assign`, { driverId: S.driverId, truckId: S.truckId }, S.company));
  const jobs = await ok(api('GET', '/api/portal/jobs', null, S.company));
  assert.equal(jobs.jobs[0].customer.name, 'Sarah Collins');

  const dj = await ok(api('GET', '/api/driver/job', null, S.driver));
  assert.equal(dj.job.id, inc.id);
  assert.equal((await api('GET', '/api/driver/job', null, S.driver2)).job, null);
  assert.equal((await api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'enroute' }, S.driver2)).status, 403);
  assert.equal((await api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'onscene' }, S.driver)).status, 409);
  await ok(api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'enroute', lat: 51.3, lng: -0.4 }, S.driver));
  const loc = await ok(api('POST', '/api/driver/location', { lat: 51.31, lng: -0.41 }, S.driver));
  assert.equal(loc.tracking, true);
  await ok(api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'onscene' }, S.driver));

  assert.equal((await api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'loaded' }, S.driver)).status, 409, 'needs damage sheet');
  assert.equal((await api('POST', `/api/driver/jobs/${inc.id}/sign`, { stage: 'collect', name: 'Sarah', img: PNG }, S.driver)).status, 409, 'sign needs damage sheet');
  assert.equal((await api('POST', `/api/driver/jobs/${inc.id}/damage`, { zones: { osr: 'Dent' }, light: 'Daylight' }, S.driver)).status, 409, 'photo or no-photos tick');
  await ok(api('POST', `/api/driver/jobs/${inc.id}/damage`, { zones: { osr: 'Dent', fb: 'Banana' }, light: 'Night or poor light', noPhotos: true, keys: '1 key' }, S.driver));
  await ok(api('POST', `/api/driver/jobs/${inc.id}/sign`, { stage: 'collect', name: 'Sarah Collins', role: 'Vehicle driver', img: PNG, lat: 51.3, lng: -0.4 }, S.driver));
  assert.equal((await api('POST', `/api/driver/jobs/${inc.id}/damage`, { zones: {}, light: 'Daylight', noPhotos: true }, S.driver)).status, 409, 'locked after signing');
  assert.equal((await api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'loaded' }, S.driver)).status, 409, 'needs passengers');
  const pax = await ok(api('POST', `/api/driver/jobs/${inc.id}/passengers`, { n: 1 }, S.driver));
  assert.equal(pax.left, 1);
  await ok(api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'loaded' }, S.driver));
  await ok(api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'atdrop' }, S.driver));
  assert.equal((await api('POST', `/api/driver/jobs/${inc.id}/flag`, { stage: 'deliver', reason: 'Out-of-hours key drop' }, S.driver)).status, 409, 'note first');
  await ok(api('POST', `/api/driver/jobs/${inc.id}/notes`, { text: 'Bay 4, keys through letterbox' }, S.driver));
  await ok(api('POST', `/api/portal/jobs/${inc.id}/notes`, { text: 'Office informed' }, S.company));
  await ok(api('POST', `/api/driver/jobs/${inc.id}/flag`, { stage: 'deliver', reason: 'Out-of-hours key drop' }, S.driver));

  let d2 = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  assert.equal(d2.status, 'delivered');
  assert.equal(d2.awaitSite, true);
  assert.equal(d2.damage.zones.osr, 'Dent');
  assert.equal(d2.damage.zones.fb, 'No damage', 'unknown damage values are rejected');
  assert.equal(d2.deliveryNotes.length, 2);
  assert.ok(d2.signatures.collect.img.startsWith('/uploads/'));
  const img = await fetch(base + d2.signatures.collect.img);
  assert.equal(img.status, 200);

  const siteToken = await lastLink('s');
  const site = await ok(api('GET', `/api/link/${siteToken}`));
  assert.equal(site.kind, 'site');
  assert.equal(site.job.customer, undefined);
  await ok(api('POST', `/api/link/${siteToken}/sign`, { name: 'Night Manager', role: 'Garage staff', site: 'Croydon Auto Centre', img: PNG }));
  assert.equal((await api('POST', `/api/link/${siteToken}/sign`, { name: 'x', img: PNG })).status, 409);

  await ok(api('POST', `/api/portal/jobs/${inc.id}/change`, { type: 'Waiting time', text: 'Waited 30 min', amount: 25 }, S.company));
  d2 = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  await ok(api('POST', `/api/changes/${d2.changes[0].id}/decide`, { status: 'approved' }, S.admin));
  await ok(api('POST', `/api/incidents/${inc.id}/paid`, {}, S.admin));
  d2 = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  assert.equal(d2.awaitSite, false);
  assert.equal(d2.extras, 25);
  assert.ok(d2.paidAt);
  assert.ok(d2.audit.length > 15);

  const tq = await ok(api('POST', `/api/incidents/${inc.id}/taxi-quotes`, { pax: 1 }, S.admin));
  assert.equal(tq.simulated, true);
  await ok(api('POST', `/api/incidents/${inc.id}/taxi-book`, { quote: tq.quotes[0], from: 'M25', to: 'Croydon', pax: 1 }, S.admin));
});

test('customer link: pin, photos, remote collection signature with code', async () => {
  const inc = await ok(api('POST', '/api/incidents', {
    type: 'accident', reg: 'LR68 XYZ', pickup: 'A3 near Ripley', drop: 'Woking Bodyshop', custName: 'Mark Bennett', custPhone: '07700900333', pax: 0,
  }, S.admin));
  const custToken = await lastLink('c');
  await ok(api('POST', `/api/link/${custToken}/details`, { lat: 51.29, lng: -0.49, accuracy: 8, notes: 'Keys in car' }));
  assert.equal((await api('POST', `/api/link/${custToken}/details`, { lat: 40, lng: 2 })).status, 400);
  await ok(api('POST', `/api/link/${custToken}/photos`, { img: PNG, label: 'Front' }));
  const view = await ok(api('GET', `/api/link/${custToken}`));
  assert.equal(view.kind, 'customer');
  assert.equal(view.job.pickup.lat, 51.29);
  assert.equal(view.job.photos.length, 1);
  assert.equal(view.job.customer.phone, undefined);

  await ok(api('POST', `/api/portal/incidents/${inc.id}/quote`, { price: 99, etaMin: 15, truckId: S.truckId }, S.company));
  const det = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  await ok(api('POST', `/api/incidents/${inc.id}/award`, { quoteId: det.quotes[0].id }, S.admin));
  await ok(api('POST', `/api/portal/jobs/${inc.id}/assign`, { driverId: S.driverId }, S.company));
  await ok(api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'enroute' }, S.driver));
  await ok(api('POST', `/api/driver/jobs/${inc.id}/status`, { status: 'onscene' }, S.driver));
  await ok(api('POST', `/api/driver/jobs/${inc.id}/photos`, { img: PNG, label: 'Damage' }, S.driver));
  await ok(api('POST', `/api/driver/jobs/${inc.id}/damage`, { zones: {}, light: 'Daylight' }, S.driver));
  await ok(api('POST', `/api/driver/jobs/${inc.id}/flag`, { stage: 'collect', reason: 'Customer taken to hospital' }, S.driver));
  assert.equal((await api('POST', `/api/driver/jobs/${inc.id}/sign`, { stage: 'collect', name: 'X', img: PNG }, S.driver)).status, 409);

  const otp = await ok(api('POST', `/api/link/${custToken}/otp`));
  assert.match(otp.devCode, /^\d{6}$/);
  assert.equal((await api('POST', `/api/link/${custToken}/sign`, { code: '000000', name: 'Mark Bennett', img: PNG })).status, 400);
  await ok(api('POST', `/api/link/${custToken}/sign`, { code: otp.devCode, name: 'Mark Bennett', role: 'Vehicle owner', img: PNG }));
  const after = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  assert.equal(after.signatures.collect.signed, true);
  assert.equal(after.signatures.collect.remote, true);
  assert.equal(after.signatures.collect.flagged, 'Customer taken to hospital');
});

test('hand back reopens quoting; cancel closes', async () => {
  const inc = await ok(api('POST', '/api/incidents', {
    type: 'breakdown', reg: 'AB12 CDE', pickup: 'A31 Farnham', drop: 'Home', custName: 'Jo', custPhone: '07700900555',
  }, S.admin));
  await ok(api('POST', `/api/portal/incidents/${inc.id}/quote`, { price: 80, etaMin: 25, truckId: S.truckId }, S.company));
  const det = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  await ok(api('POST', `/api/incidents/${inc.id}/award`, { quoteId: det.quotes[0].id }, S.admin));
  await ok(api('POST', `/api/portal/jobs/${inc.id}/handback`, { reason: 'Truck broken down' }, S.company));
  let d = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  assert.equal(d.status, 'quoting');
  assert.equal(d.quotes.length, 0);
  await ok(api('POST', `/api/incidents/${inc.id}/cancel`, { reason: 'Customer fixed it' }, S.admin));
  d = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  assert.equal(d.status, 'cancelled');
  assert.equal((await api('POST', `/api/incidents/${inc.id}/cancel`, { reason: 'again' }, S.admin)).status, 409);
});

test('change password and vehicle lookup fallback', async () => {
  assert.equal((await api('POST', '/api/me/password', { current: 'wrong', next: 'new-password-123' }, S.admin)).status, 400);
  await ok(api('POST', '/api/me/password', { current: 'admin-password-123', next: 'new-password-123' }, S.admin));
  assert.ok(await login('admin', 'new-password-123'));
  const v = await ok(api('GET', '/api/vehicle/AB12CDE', null, S.admin));
  assert.equal(v.found, false);
  assert.equal(v.configured, false);
  const cfg = await ok(api('GET', '/api/config'));
  assert.equal(cfg.vehicleTypes.length, 8);
});

test('self-billed invoices, statements and the jobs and spend report', async () => {
  assert.equal((await api('POST', `/api/incidents/${S.inc}/invoice`, {}, S.admin)).status, 409, 'needs billing settings');
  await ok(api('POST', '/api/settings', { billName: 'Acme Assist Ltd', billAddress: '1 High St, London', billVat: 'GB123456789', paymentTermsDays: 30, vatRate: 20 }, S.admin));
  const inv = await ok(api('POST', `/api/incidents/${S.inc}/invoice`, {}, S.admin));
  assert.match(inv.number, /^SB-\d{6}$/);
  assert.equal((await api('POST', `/api/incidents/${S.inc}/invoice`, {}, S.admin)).status, 409, 'one live invoice per job');
  let v = await ok(api('GET', `/api/invoices/${inv.id}`, null, S.admin));
  assert.equal(v.net, 175, 'agreed price 150 + approved extra 25');
  assert.equal(v.vat, 0, 'no VAT without a VAT number');
  assert.equal(v.status, 'paid', 'job was already paid');
  assert.equal(v.lines.length, 2);
  assert.equal(v.customer.name, 'Acme Assist Ltd');

  await ok(api('POST', `/api/invoices/${inv.id}/void`, { reason: 'Wrong VAT' }, S.admin));
  await ok(api('POST', '/api/portal/company', { address: '2 Depot Rd, Surrey', vatNumber: 'GB987654321' }, S.company));
  const inv2 = await ok(api('POST', `/api/incidents/${S.inc}/invoice`, {}, S.admin));
  v = await ok(api('GET', `/api/invoices/${inv2.id}`, null, S.company));
  assert.equal(v.vat, 35);
  assert.equal(v.total, 210);
  assert.equal(v.supplier.vatNumber, 'GB987654321');
  assert.equal((await api('GET', `/api/invoices/${inv2.id}`, null, S.company2)).status, 403);
  assert.equal((await api('POST', `/api/invoices/${inv2.id}/paid`, {}, S.company)).status, 403);

  const mine = await ok(api('GET', '/api/portal/invoices', null, S.company));
  assert.equal(mine.invoices.length, 2);
  const list = await ok(api('GET', '/api/invoices?status=void', null, S.admin));
  assert.equal(list.invoices.length, 1);
  const bulk = await ok(api('POST', '/api/invoices/bulk', {}, S.admin));
  assert.deepEqual(bulk.created, []);

  const from = Date.now() - 86400000;
  const to = Date.now() + 86400000;
  const st = await ok(api('GET', `/api/statement?from=${from}&to=${to}`, null, S.company));
  assert.equal(st.invoices.length, 2);
  assert.equal(st.totals.total, 210, 'void invoice excluded from totals');
  assert.equal(st.totals.paid, 210);

  const rep = await ok(api('GET', `/api/reports?from=${from}&to=${to}`, null, S.admin));
  assert.equal(rep.summary.jobs, 3);
  assert.equal(rep.summary.delivered, 1);
  assert.equal(rep.summary.spend, 175);
  assert.equal(rep.summary.cancelled, 1);
  assert.equal(rep.byCompany.find(c => c.name === 'Swift Recovery Ltd').spend, 175);
  assert.equal(rep.jobs.find(j => j.id === S.inc).invoice, inv2.number);
  assert.equal((await api('GET', '/api/reports', null, S.company)).status, 403);
});

test('customer payment links: collector per job, own links, received with reference', async () => {
  const inc = await ok(api('POST', '/api/incidents', {
    type: 'breakdown', reg: 'PY12 PAY', pickup: 'A24 Dorking', drop: 'Home', custName: 'Pat Payer', custPhone: '07700900777',
  }, S.admin));
  await ok(api('POST', `/api/portal/incidents/${inc.id}/quote`, { price: 90, etaMin: 20, truckId: S.truckId }, S.company));
  const det = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  await ok(api('POST', `/api/incidents/${inc.id}/award`, { quoteId: det.quotes[0].id }, S.admin));

  assert.equal((await api('POST', `/api/portal/jobs/${inc.id}/paylink`, { amount: 90 }, S.company)).status, 409, 'collector not chosen yet');
  await ok(api('POST', `/api/incidents/${inc.id}/collector`, { collector: 'company', amount: 108 }, S.admin));
  assert.equal((await api('POST', `/api/portal/jobs/${inc.id}/paylink`, { link: 'https://evil.example/pay' }, S.company)).status, 409, 'no saved link, pasted link not accepted');
  assert.equal((await api('POST', '/api/platform/paylink', { owner: `company:${S.coId}`, link: 'http://pay.example/swift' }, S.admin)).status, 400, 'https only');
  assert.equal((await api('POST', '/api/platform/paylink', { owner: `company:${S.coId}`, link: 'https://pay.example/swift' }, S.company)).status, 403, 'companies cannot set links');
  await ok(api('POST', '/api/platform/paylink', { owner: `company:${S.coId}`, link: 'https://pay.example/swift' }, S.admin));
  assert.equal((await api('POST', `/api/incidents/${inc.id}/paylink`, { amount: 108 }, S.admin)).status, 409, 'control room is not the collector');
  await ok(api('POST', `/api/portal/jobs/${inc.id}/paylink`, { link: 'https://evil.example/pay' }, S.company));

  const custToken = (await db.get('SELECT customer_token FROM incidents WHERE id = ?', [inc.id])).customer_token;
  const view = await ok(api('GET', `/api/link/${custToken}`));
  assert.equal(view.job.payment.link, 'https://pay.example/swift');
  assert.equal(view.job.payment.linkHost, 'pay.example');
  assert.equal(view.job.payment.amount, 108);
  assert.equal(view.job.payment.payee, 'Swift Recovery Ltd');
  assert.equal(view.job.payment.ref, undefined);

  await ok(api('POST', `/api/companies/${S.coId}/paylink-disabled`, { disabled: true }, S.admin));
  assert.equal((await api('POST', `/api/portal/jobs/${inc.id}/paylink`, {}, S.company)).status, 403, 'switched off by control room');
  await ok(api('POST', `/api/companies/${S.coId}/paylink-disabled`, { disabled: false }, S.admin));

  assert.equal((await api('POST', `/api/incidents/${inc.id}/payment-received`, { ref: 'x' }, S.admin)).status, 403);
  assert.equal((await api('POST', `/api/portal/jobs/${inc.id}/payment-received`, {}, S.company)).status, 400, 'reference required');
  await ok(api('POST', `/api/portal/jobs/${inc.id}/payment-received`, { ref: 'ch_123' }, S.company));
  const after = await ok(api('GET', `/api/incidents/${inc.id}`, null, S.admin));
  assert.equal(after.payment.status, 'paid');
  assert.equal(after.payment.ref, 'ch_123');
  assert.equal((await api('POST', `/api/incidents/${inc.id}/collector`, { collector: 'client' }, S.admin)).status, 409, 'already paid');

  // control room collects on the delivered, invoiced job
  assert.equal((await api('POST', `/api/incidents/${S.inc}/collector`, { collector: 'company' }, S.admin)).status, 409, 'void the invoice first');
  await ok(api('POST', `/api/incidents/${S.inc}/collector`, { collector: 'client', amount: 210 }, S.admin));
  assert.equal((await api('POST', '/api/platform/paylink', { owner: 'client', link: 'javascript:alert(1)' }, S.admin)).status, 400);
  await ok(api('POST', '/api/platform/paylink', { owner: 'client', link: 'https://pay.example/acme' }, S.admin));
  await ok(api('POST', `/api/incidents/${S.inc}/paylink`, {}, S.admin));
  await ok(api('POST', `/api/incidents/${S.inc}/payment-received`, { ref: 'ACME-1' }, S.admin));

  const rep = await ok(api('GET', '/api/reports', null, S.admin));
  assert.equal(rep.summary.customerCollectedByClient, 210);
  assert.equal(rep.summary.customerCollectedByCompanies, 108);
  assert.equal(rep.jobs.find(j => j.id === inc.id).collector, 'company');
});

test('payment settings are for the platform admin only', async () => {
  const u = await ok(api('POST', '/api/users', { name: 'Archer Agent', email: 'agent@archer.example' }, S.admin));
  const archer = await login('agent@archer.example', u.tempPassword);
  assert.equal((await api('POST', '/api/users', { name: 'Sneaky', isPlatform: true }, archer)).status, 403);
  const me = await ok(api('GET', '/api/me', null, archer));
  assert.equal(me.isPlatform, false);
  assert.equal((await ok(api('GET', '/api/me', null, S.admin))).isPlatform, true);
  for (const [m, path] of [['GET', '/api/platform/payments'], ['GET', '/api/platform/gateways?owner=client'], ['POST', '/api/platform/paylink'], ['POST', '/api/platform/gateways/stripe'], ['POST', `/api/companies/${S.coId}/paylink-disabled`]]) {
    assert.equal((await api(m, path, m === 'POST' ? {} : null, archer)).status, 403, path);
  }
  assert.equal((await ok(api('GET', '/api/settings', null, archer))).clientPayLink, undefined, 'link hidden from Archer');
  assert.equal((await ok(api('GET', '/api/settings', null, S.admin))).clientPayLink, 'https://pay.example/acme');
  const cos = await ok(api('GET', '/api/companies', null, archer));
  assert.equal(cos[0].payLink, undefined);
  assert.equal((await api('GET', '/api/platform/payments', null, S.company)).status, 403);
  const plat = await ok(api('GET', '/api/platform/payments', null, S.admin));
  assert.equal(plat.clientPayLink, 'https://pay.example/acme');
  assert.equal(plat.companies.find(c => c.id === S.coId).payLink, 'https://pay.example/swift');
});

test('payment gateways: managed by the platform admin, encrypted, masked, per account', async () => {
  const g0 = await ok(api('GET', '/api/platform/gateways?owner=client', null, S.admin));
  assert.deepEqual(g0.gateways.map(g => g.id), ['dpayments', 'stripe', 'sumup', 'square', 'paypal']);
  assert.equal((await api('POST', '/api/platform/gateways/stripe', { owner: 'client', fields: { secretKey: 'sk_test_123456' } }, S.admin)).status, 400, 'all fields needed');
  await ok(api('POST', '/api/platform/gateways/stripe', { owner: 'client', mode: 'test', fields: { secretKey: 'sk_test_123456', webhookSecret: 'whsec_abcdef' } }, S.admin));
  await ok(api('POST', '/api/platform/gateways/dpayments', { owner: `company:${S.coId}`, mode: 'live', fields: { merchantId: 'M-42', apiKey: 'key-9999', apiSecret: 'sec-8888' } }, S.admin));
  const g1 = await ok(api('GET', '/api/platform/gateways?owner=client', null, S.admin));
  const stripe = g1.gateways.find(g => g.id === 'stripe');
  assert.equal(stripe.connected, true);
  assert.equal(stripe.fields[0].saved, '••••3456', 'secret masked');
  assert.equal(g1.gateways.find(g => g.id === 'dpayments').connected, false, 'company gateway kept separate');
  const raw = await db.get("SELECT secret_enc FROM gateways WHERE provider = 'stripe'");
  assert.ok(!raw.secret_enc.includes('sk_test'), 'stored encrypted');
  const gc = await ok(api('GET', `/api/platform/gateways?owner=company:${S.coId}`, null, S.admin));
  assert.equal(gc.gateways.find(g => g.id === 'dpayments').fields[0].saved, 'M-42');
  assert.deepEqual((await ok(api('GET', '/api/gateways/available', null, S.company))).gateways, [{ id: 'dpayments', name: 'DPayments' }]);
  assert.deepEqual((await ok(api('GET', '/api/gateways/available', null, S.admin))).gateways, [{ id: 'stripe', name: 'Stripe' }]);
  await ok(api('POST', '/api/platform/gateways/stripe', { owner: 'client', mode: 'live', fields: {} }, S.admin));
  assert.equal((await api('POST', '/api/gateways/stripe/create-link', {}, S.admin)).status, 501);
  assert.equal((await api('POST', '/api/gateways/dpayments/create-link', {}, S.company)).status, 501);
  assert.equal((await api('POST', '/api/gateways/sumup/create-link', {}, S.admin)).status, 409);
  await ok(api('POST', '/api/platform/gateways/stripe/disconnect', { owner: 'client' }, S.admin));
  assert.equal((await ok(api('GET', '/api/platform/gateways?owner=client', null, S.admin))).gateways.find(g => g.id === 'stripe').connected, false);
  assert.equal((await api('GET', '/api/gateways/available', null, S.driver)).status, 403);
});
