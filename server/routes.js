// All API routes. Each handler receives ctx { req, params, body, user } and returns JSON.
import { db, insert, update } from './db.js';
import { config } from './config.js';
import { Router, fail, rateLimiter, clientIp } from './http.js';
import { checkPassword, hashPassword, signToken, verifyToken, tempPassword, otpCode, sha256 } from './auth.js';
import { send } from './services/notify.js';
import { geocode, milesBetween } from './services/maps.js';
import { lookupVehicle, VEHICLE_TYPES, truckCapacity } from './services/vehicle.js';
import { getTaxiQuotes, bookTaxi } from './services/taxi.js';
import { saveDataUrl } from './services/files.js';
import {
  now, OPEN, ZONES, DAMAGE_TYPES, audit, getIncident, getCompany, detail, createIncident, submitQuote, award, handBack,
  updateEta, addPhoto, link, paxGo, clean, signatureState,
} from './core.js';
import { changeStatus, saveDamage, confirmPassengers, addNote, sign, flag } from './jobflow.js';

export const router = new Router();
const loginLimit = rateLimiter(10, 15 * 60 * 1000);
const otpLimit = rateLimiter(5, 15 * 60 * 1000);
const linkLimit = rateLimiter(120, 60 * 1000);

// ---------- auth helpers ----------
async function loadUser(ctx) {
  const h = String(ctx.req.headers.authorization || '');
  const p = verifyToken(h.startsWith('Bearer ') ? h.slice(7) : '');
  if (!p) fail(401, 'Please log in');
  const u = await db.get('SELECT * FROM users WHERE id = ? AND active = 1', [p.uid]);
  if (!u) fail(401, 'Please log in');
  return { id: u.id, role: u.role, companyId: u.company_id, name: u.name, phone: u.phone, email: u.email, isPlatform: !!u.is_platform, mustChange: !!u.must_change_password };
}
export const as = (roles, fn) => async ctx => {
  ctx.user = await loadUser(ctx);
  if (!roles.includes(ctx.user.role)) fail(403, 'You don’t have access to this');
  return fn(ctx);
};
export const control = fn => as(['control'], fn);
export const company = fn => as(['company'], fn);
// DBS platform admins: control room users with the platform flag. Only they see payment settings.
export const platform = fn => as(['control'], ctx => { if (!ctx.user.isPlatform) fail(403, 'Only the platform admin can do this'); return fn(ctx); });
const driver = fn => as(['driver'], fn);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
async function cleanEmail(v, required) {
  const e = String(v || '').trim().toLowerCase();
  if (!e) { if (required) fail(400, 'Email is required'); return null; }
  if (!EMAIL_RE.test(e) || e.length > 160) fail(400, 'Enter a valid email address');
  if (await db.get('SELECT id FROM users WHERE email = ?', [e])) fail(409, 'That email is already used by another login');
  return e;
}

async function uniqueUsername(base) {
  const root = String(base).toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '').slice(0, 30) || 'user';
  for (let i = 0; i < 50; i++) {
    const u = i ? `${root}${i + 1}` : root;
    if (!(await db.get('SELECT id FROM users WHERE username = ?', [u]))) return u;
  }
  return `${root}.${Date.now()}`;
}

// ---------- public ----------
router.get('/api/config', async () => ({
  appName: config.appName, vehicleTypes: VEHICLE_TYPES, zones: ZONES, damageTypes: DAMAGE_TYPES,
  taxiProvider: config.taxi.provider, vehicleLookup: Boolean(config.dvlaKey || config.spec.url),
  messaging: Boolean(config.twilio.sid && config.twilio.token),
}));

router.post('/api/login', async ({ req, body }) => {
  const username = String(body.username || '').trim().toLowerCase();
  if (!loginLimit(`${clientIp(req)}|${username}`)) fail(429, 'Too many attempts. Try again in 15 minutes.');
  const u = username ? await db.get('SELECT * FROM users WHERE (username = ? OR email = ?) AND active = 1', [username, username]) : null;
  if (!u || !(await checkPassword(String(body.password || ''), u.password_hash))) fail(401, 'Wrong email, username or password');
  const co = await getCompany(u.company_id);
  return {
    token: signToken({ uid: u.id }),
    user: { id: u.id, name: u.name, role: u.role, companyId: u.company_id, companyName: co?.name || null, isPlatform: !!u.is_platform, mustChangePassword: !!u.must_change_password },
  };
});

router.get('/api/me', as(['control', 'company', 'driver'], async ({ user }) => {
  const co = await getCompany(user.companyId);
  return { ...user, companyName: co?.name || null };
}));

router.post('/api/me/password', as(['control', 'company', 'driver'], async ({ user, body }) => {
  const u = await db.get('SELECT password_hash FROM users WHERE id = ?', [user.id]);
  if (!(await checkPassword(String(body.current || ''), u.password_hash))) fail(400, 'Your current password is wrong');
  if (String(body.next || '').length < 10) fail(400, 'Use at least 10 characters for the new password');
  await update('users', user.id, { password_hash: await hashPassword(String(body.next)), must_change_password: 0 });
  return { ok: true };
}));

// ---------- control room ----------
router.get('/api/incidents', control(async () => {
  const rows = await db.all(
    `SELECT i.id, i.ref, i.type, i.status, i.reg, i.make, i.pickup_addr, i.await_site, i.created_at, c.name AS company,
       (SELECT COUNT(*) FROM quotes q WHERE q.incident_id = i.id AND q.withdrawn = 0) AS quotes
     FROM incidents i LEFT JOIN companies c ON c.id = i.company_id ORDER BY i.id DESC LIMIT 300`);
  const stats = await db.get(
    `SELECT SUM(CASE WHEN status IN ('quoting','awarded','enroute','onscene','loaded') THEN 1 ELSE 0 END) AS active,
            SUM(CASE WHEN status = 'quoting' THEN 1 ELSE 0 END) AS quoting,
            SUM(CASE WHEN status IN ('enroute','onscene','loaded') THEN 1 ELSE 0 END) AS road,
            SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered FROM incidents`);
  return {
    incidents: rows.map(r => ({ ...r, await_site: !!r.await_site, quotes: Number(r.quotes) })),
    stats: Object.fromEntries(Object.entries(stats || {}).map(([k, v]) => [k, Number(v) || 0])),
  };
}));

router.post('/api/incidents', control(async ({ user, body }) => {
  const inc = await createIncident(body, user);
  return { id: inc.id, ref: inc.ref };
}));

router.get('/api/incidents/:id', control(async ({ params }) => detail(await getIncident(params.id), { kind: 'control' })));

router.post('/api/incidents/:id/award', control(async ({ params, body, user }) => award(await getIncident(params.id), body.quoteId, user)));

router.post('/api/incidents/:id/cancel', control(async ({ params, body, user }) => {
  const inc = await getIncident(params.id);
  if (!OPEN.includes(inc.status)) fail(409, 'This job is already closed');
  const reason = clean.str(body.reason);
  if (!reason) fail(400, 'Give a reason');
  await update('incidents', inc.id, { status: 'cancelled', cancel_reason: reason, updated_at: now() });
  await audit(inc.id, user.name, `Cancelled: ${reason}`);
  if (inc.company_id) {
    const co = await getCompany(inc.company_id);
    await send({ incidentId: inc.id, toName: co.name, toPhone: co.phone, channel: co.alert_channel, body: `${inc.ref} has been cancelled by the control room.` });
  }
  return { ok: true };
}));

router.post('/api/incidents/:id/resend-customer', control(async ({ params, user }) => {
  const inc = await getIncident(params.id);
  await send({ incidentId: inc.id, toName: inc.cust_name, toPhone: inc.cust_phone, body: `Your ${config.appName} recovery link (${inc.ref}):`, link: link.customer(inc.customer_token) });
  await audit(inc.id, user.name, 'Resent customer link');
  return { ok: true };
}));

router.post('/api/incidents/:id/resend-site', as(['control', 'company'], async ({ params, user, body }) => {
  const inc = await getIncident(params.id);
  if (user.role === 'company' && inc.company_id !== user.companyId) fail(403, 'Not your job');
  if (!inc.await_site) fail(409, 'This delivery doesn’t need a site signature');
  const phone = clean.str(body.phone, 40) || inc.drop_phone;
  if (body.phone) await update('incidents', inc.id, { drop_phone: phone });
  await send({ incidentId: inc.id, toName: inc.drop_addr, toPhone: phone, body: `Please confirm receipt of ${inc.reg}:`, link: link.site(inc.site_token) });
  await audit(inc.id, user.name, 'Sent confirmation link to the drop-off site');
  return { ok: true };
}));

router.post('/api/incidents/:id/paid', control(async ({ params, user }) => {
  const inc = await getIncident(params.id);
  if (!inc.company_id) fail(409, 'This job hasn’t been awarded');
  if (inc.paid_at) fail(409, 'Already marked as paid');
  const t = now();
  await update('incidents', inc.id, { paid_at: t });
  await db.run("UPDATE invoices SET status = 'paid', paid_at = ? WHERE incident_id = ? AND status = 'issued'", [t, inc.id]);
  await audit(inc.id, user.name, 'Marked as paid');
  return { ok: true };
}));

router.post('/api/incidents/:id/authorise', control(async ({ params, body, user }) => {
  await sign(await getIncident(params.id), 'collect', { ...body, role: 'Control room for the customer' }, 'client', user.name);
  return { ok: true };
}));

router.post('/api/incidents/:id/photos', control(async ({ params, body, user }) => {
  const inc = await getIncident(params.id);
  await addPhoto(inc, saveDataUrl(body.img), body.label, user.name, 'control');
  return { ok: true };
}));

router.post('/api/incidents/:id/taxi-quotes', control(async ({ params, body }) => {
  const inc = await getIncident(params.id);
  const pax = Math.max(1, Math.min(8, Number(body.pax) || 1));
  const to = clean.str(body.to) || inc.drop_addr;
  const dest = to === inc.drop_addr ? { lat: inc.drop_lat, lng: inc.drop_lng } : await geocode(to);
  const miles = milesBetween({ lat: inc.pickup_lat, lng: inc.pickup_lng }, dest) || inc.miles;
  return getTaxiQuotes({ from: clean.str(body.from) || inc.pickup_addr, to, pax, miles, when: body.when });
}));

router.post('/api/incidents/:id/taxi-book', control(async ({ params, body, user }) => {
  const inc = await getIncident(params.id);
  const q = body.quote || {};
  const booking = await bookTaxi(q);
  const row = {
    incident_id: inc.id, provider: booking.provider, ref: booking.ref, operator: clean.str(q.operator, 160), vehicle: clean.str(q.vehicle, 60),
    seats: Number(q.seats) || null, price: Number(q.price) || null, eta_min: Number(q.etaMin) || null,
    from_addr: clean.str(body.from), to_addr: clean.str(body.to), pax: Number(body.pax) || null, simulated: booking.simulated ? 1 : 0, created_at: now(),
  };
  await insert('taxi_bookings', row);
  await audit(inc.id, user.name, `Booked taxi${booking.simulated ? ' (demo)' : ''}: ${row.operator}, ${row.vehicle}, £${row.price}, ${row.pax} passenger(s) to ${row.to_addr}`);
  await send({ incidentId: inc.id, toName: inc.cust_name, toPhone: inc.cust_phone,
    body: `A ${String(row.vehicle).toLowerCase()} taxi is booked for your passengers from ${row.from_addr} to ${row.to_addr}, arriving in about ${row.eta_min} minutes. Ref ${booking.ref}.` });
  return { ok: true, ref: booking.ref };
}));

router.post('/api/changes/:id/decide', control(async ({ params, body, user }) => {
  const c = await db.get('SELECT * FROM changes WHERE id = ?', [Number(params.id)]);
  if (!c) fail(404, 'Request not found');
  if (c.status !== 'pending') fail(409, 'Already decided');
  if (!['approved', 'rejected'].includes(body.status)) fail(400, 'Approve or reject');
  await update('changes', c.id, { status: body.status, decided_by: user.name, decided_at: now() });
  await audit(c.incident_id, user.name, `${body.status === 'approved' ? 'Approved' : 'Rejected'} change: ${c.type}${c.amount ? ` (+£${Number(c.amount)})` : ''}`);
  const co = await getCompany(c.company_id);
  const inc = await getIncident(c.incident_id);
  await send({ incidentId: inc.id, toName: co.name, toPhone: co.phone, channel: co.alert_channel, body: `Your change request on ${inc.ref} (${c.type}) was ${body.status}.` });
  return { ok: true };
}));

router.get('/api/vehicle/:reg', control(async ({ params }) => lookupVehicle(params.reg)));

router.get('/api/companies', control(async ({ user }) => {
  const rows = await db.all(`SELECT c.*,
      (SELECT COUNT(*) FROM trucks t WHERE t.company_id = c.id AND t.active = 1) AS trucks,
      (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.role = 'driver' AND u.active = 1) AS drivers,
      (SELECT username FROM users u WHERE u.company_id = c.id AND u.role = 'company' ORDER BY u.id LIMIT 1) AS login,
      (SELECT email FROM users u WHERE u.company_id = c.id AND u.role = 'company' ORDER BY u.id LIMIT 1) AS login_email
    FROM companies c ORDER BY c.name`);
  return rows.map(c => ({
    id: c.id, name: c.name, area: c.area, phone: c.phone, alertChannel: c.alert_channel, docsValid: !!c.docs_valid,
    docsExpiry: c.docs_expiry, address: c.address, vatNumber: c.vat_number, ...(user.isPlatform ? { payLink: c.pay_link, payLinkDisabled: !!c.pay_link_disabled } : {}), rating: c.rating, active: !!c.active, trucks: Number(c.trucks), drivers: Number(c.drivers), login: c.login, loginEmail: c.login_email,
  }));
}));

router.post('/api/companies', control(async ({ body, user }) => {
  const name = clean.str(body.name, 160);
  const phone = clean.str(body.phone, 40);
  if (!name || !phone) fail(400, 'Company name and mobile are required');
  const email = await cleanEmail(body.email, true);
  const base = await geocode(body.baseAddress || body.area);
  const id = await insert('companies', {
    name, area: clean.str(body.area, 200), phone, alert_channel: body.alertChannel === 'whatsapp' ? 'whatsapp' : 'sms',
    docs_valid: 1, docs_expiry: clean.str(body.docsExpiry, 20), address: clean.str(body.address), vat_number: clean.str(body.vatNumber, 40), base_address: clean.str(body.baseAddress), base_lat: base?.lat ?? null, base_lng: base?.lng ?? null,
    created_at: now(),
  });
  const username = await uniqueUsername(name.replace(/\b(ltd|limited|recovery)\b/gi, '') + ' admin');
  const pw = tempPassword();
  await insert('users', { role: 'company', company_id: id, name: `${name} admin`, username, email, phone, password_hash: await hashPassword(pw), must_change_password: 1, created_at: now() });
  await send({ toName: name, toPhone: phone, channel: body.alertChannel === 'whatsapp' ? 'whatsapp' : 'sms',
    body: `You've been added to ${config.appName}. Log in with your email ${email}. Your temporary password is ${pw}`, link: link.app() });
  await audit(null, user.name, `Added recovery company ${name}`);
  return { id, username, email, tempPassword: pw };
}));

router.post('/api/companies/:id/docs', control(async ({ params, body, user }) => {
  const co = await getCompany(Number(params.id));
  if (!co) fail(404, 'Company not found');
  await update('companies', co.id, { docs_valid: body.valid ? 1 : 0, docs_expiry: clean.str(body.expiry, 20) ?? co.docs_expiry });
  await audit(null, user.name, `${co.name}: documents marked ${body.valid ? 'valid' : 'expired'}`);
  return { ok: true };
}));

router.get('/api/messages', control(async () =>
  (await db.all('SELECT m.*, i.ref FROM messages m LEFT JOIN incidents i ON i.id = m.incident_id ORDER BY m.id DESC LIMIT 300'))
    .map(m => ({ id: m.id, ref: m.ref, to: m.to_name, phone: m.to_phone, channel: m.channel, body: m.body, link: m.link, status: m.status, error: m.error, at: m.created_at }))));

router.get('/api/users', control(async () =>
  (await db.all("SELECT id, name, username, email, phone, active, is_platform FROM users WHERE role = 'control' ORDER BY name")).map(u => ({ ...u, active: !!u.active, isPlatform: !!u.is_platform }))));

router.post('/api/users', control(async ({ body, user }) => {
  const name = clean.str(body.name, 120);
  if (!name) fail(400, 'Name is required');
  const email = await cleanEmail(body.email, false);
  const username = await uniqueUsername(body.username || name);
  const pw = tempPassword();
  if (body.isPlatform && !user.isPlatform) fail(403, 'Only the platform admin can create platform admins');
  await insert('users', { role: 'control', is_platform: body.isPlatform && user.isPlatform ? 1 : 0, name, username, email, phone: clean.str(body.phone, 40), password_hash: await hashPassword(pw), must_change_password: 1, created_at: now() });
  await audit(null, user.name, `Added control room user ${name}`);
  return { username, email, tempPassword: pw };
}));

// ---------- recovery company portal ----------
async function companyOf(user) {
  const co = await getCompany(user.companyId);
  if (!co) fail(403, 'Company not found');
  return co;
}
async function ownJob(user, id) {
  const inc = await getIncident(id);
  if (inc.company_id !== user.companyId) fail(403, 'This job isn’t assigned to your company');
  return inc;
}

router.get('/api/portal/alerts', company(async ({ user }) => {
  const co = await companyOf(user);
  const open = await db.all(
    `SELECT i.* FROM incidents i JOIN alerts a ON a.incident_id = i.id WHERE a.company_id = ? AND i.status = 'quoting' ORDER BY i.id DESC`, [co.id]);
  const taken = await db.all(
    `SELECT i.ref, i.pickup_addr FROM incidents i JOIN alerts a ON a.incident_id = i.id
     WHERE a.company_id = ? AND i.company_id IS NOT NULL AND i.company_id <> ? ORDER BY i.id DESC LIMIT 10`, [co.id, co.id]);
  const trucks = await db.all('SELECT id, reg, type, seats, capacity_kg FROM trucks WHERE company_id = ? AND active = 1', [co.id]);
  return {
    company: { id: co.id, name: co.name, docsValid: !!co.docs_valid },
    trucks, alerts: await Promise.all(open.map(i => detail(i, { kind: 'alert', companyId: co.id }))), taken,
  };
}));

router.get('/api/portal/jobs', company(async ({ user }) => {
  const co = await companyOf(user);
  const rows = await db.all('SELECT * FROM incidents WHERE company_id = ? ORDER BY id DESC LIMIT 50', [co.id]);
  const drivers = await db.all("SELECT id, name, phone FROM users WHERE company_id = ? AND role = 'driver' AND active = 1", [co.id]);
  const trucks = await db.all('SELECT id, reg, type, seats, capacity_kg FROM trucks WHERE company_id = ? AND active = 1', [co.id]);
  return { jobs: await Promise.all(rows.map(i => detail(i, { kind: 'company', companyId: co.id }))), drivers, trucks };
}));

router.post('/api/portal/incidents/:id/quote', company(async ({ params, body, user }) => {
  await submitQuote(await getIncident(params.id), await companyOf(user), body, user.name);
  return { ok: true };
}));

router.post('/api/portal/incidents/:id/withdraw', company(async ({ params, body, user }) => {
  const inc = await getIncident(params.id);
  if (inc.status !== 'quoting') fail(409, 'Quotes can only be withdrawn before the job is awarded');
  const r = await db.run('UPDATE quotes SET withdrawn = 1, withdraw_reason = ? WHERE incident_id = ? AND company_id = ? AND withdrawn = 0',
    [clean.str(body.reason) || 'Withdrawn', inc.id, user.companyId]);
  if (!r.changes) fail(404, 'No quote to withdraw');
  await audit(inc.id, user.name, `Withdrew quote: ${clean.str(body.reason) || 'no reason given'}`);
  return { ok: true };
}));

router.post('/api/portal/jobs/:id/assign', company(async ({ params, body, user }) => {
  const inc = await ownJob(user, params.id);
  if (!['awarded', 'enroute'].includes(inc.status)) fail(409, 'Drivers can only be changed before arriving on scene');
  const changes = {};
  if (body.driverId !== undefined) {
    const d = body.driverId ? await db.get("SELECT * FROM users WHERE id = ? AND company_id = ? AND role = 'driver' AND active = 1", [Number(body.driverId), user.companyId]) : null;
    if (body.driverId && !d) fail(400, 'Driver not found');
    changes.driver_id = d ? d.id : null;
    if (d) {
      await audit(inc.id, user.name, `Assigned driver ${d.name}`);
      await send({ incidentId: inc.id, toName: d.name, toPhone: d.phone, body: `New job ${inc.ref} assigned to you. Open the driver app:`, link: link.app() });
    }
  }
  if (body.truckId !== undefined) {
    const t = await db.get('SELECT * FROM trucks WHERE id = ? AND company_id = ? AND active = 1', [Number(body.truckId), user.companyId]);
    if (!t) fail(400, 'Truck not found');
    changes.truck_id = t.id;
    await audit(inc.id, user.name, `Assigned truck ${t.reg}`);
  }
  await update('incidents', inc.id, { ...changes, updated_at: now() });
  return { ok: true };
}));

router.post('/api/portal/jobs/:id/change', company(async ({ params, body, user }) => {
  const inc = await ownJob(user, params.id);
  if (inc.status === 'cancelled') fail(409, 'This job is cancelled');
  const type = clean.str(body.type, 60);
  const text = clean.str(body.text);
  if (!type || !text) fail(400, 'Say what has changed');
  const amount = body.amount === '' || body.amount == null ? null : Math.max(0, Number(body.amount) || 0);
  await insert('changes', { incident_id: inc.id, company_id: user.companyId, type, text, amount, by_name: user.name, created_at: now() });
  await audit(inc.id, user.name, `Requested change: ${type}${amount ? ` (+£${amount})` : ''}`);
  await insert('messages', { incident_id: inc.id, to_name: 'Control room', channel: 'app', body: `${inc.ref}: change requested (${type})`, status: 'logged', created_at: now() });
  return { ok: true };
}));

router.post('/api/portal/jobs/:id/handback', company(async ({ params, body, user }) => {
  const reason = clean.str(body.reason);
  if (!reason) fail(400, 'Give a reason');
  await handBack(await ownJob(user, params.id), await companyOf(user), reason, user.name);
  return { ok: true };
}));

router.post('/api/portal/jobs/:id/notes', company(async ({ params, body, user }) => {
  const inc = await ownJob(user, params.id);
  if (inc.status === 'delivered' && !inc.await_site) fail(409, 'This job is closed');
  await addNote(inc, body.text, user.name);
  return { ok: true };
}));

router.post('/api/portal/jobs/:id/photos', company(async ({ params, body, user }) => {
  const inc = await ownJob(user, params.id);
  if (!OPEN.includes(inc.status)) fail(409, 'This job is closed');
  await addPhoto(inc, saveDataUrl(body.img), body.label, user.name, 'company');
  return { ok: true };
}));

router.get('/api/portal/fleet', company(async ({ user }) => ({
  trucks: await db.all('SELECT id, reg, type, seats, capacity_kg FROM trucks WHERE company_id = ? AND active = 1 ORDER BY reg', [user.companyId]),
  drivers: await db.all("SELECT id, name, phone, username, email FROM users WHERE company_id = ? AND role = 'driver' AND active = 1 ORDER BY name", [user.companyId]),
})));

router.post('/api/portal/trucks', company(async ({ body, user }) => {
  const reg = String(body.reg || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim().slice(0, 20);
  const type = clean.str(body.type, 60);
  if (!reg || !type) fail(400, 'Registration and type are required');
  const seats = Math.max(0, Math.min(8, Number(body.seats) || 0));
  const cap = Number(body.capacityKg) || truckCapacity(type);
  await insert('trucks', { company_id: user.companyId, reg, type, seats, capacity_kg: cap, created_at: now() });
  return { ok: true };
}));

router.post('/api/portal/drivers', company(async ({ body, user }) => {
  const name = clean.str(body.name, 120);
  const phone = clean.str(body.phone, 40);
  if (!name || !phone) fail(400, 'Name and mobile are required');
  const email = await cleanEmail(body.email, false);
  const username = await uniqueUsername(name);
  const pw = tempPassword();
  await insert('users', { role: 'driver', company_id: user.companyId, name, username, email, phone, password_hash: await hashPassword(pw), must_change_password: 1, created_at: now() });
  await send({ toName: name, toPhone: phone, body: `You've been added as a driver on ${config.appName}. Log in with ${email || `username ${username}`}, temporary password ${pw}. Open the app:`, link: link.app() });
  return { username, email, tempPassword: pw };
}));

// ---------- driver app ----------
async function driverJob(user, id) {
  const inc = await getIncident(id);
  if (inc.driver_id !== user.id) fail(403, 'This job isn’t assigned to you');
  return inc;
}

router.get('/api/driver/job', driver(async ({ user }) => {
  const inc = await db.get("SELECT * FROM incidents WHERE driver_id = ? AND status IN ('awarded','enroute','onscene','loaded') ORDER BY id DESC LIMIT 1", [user.id]);
  return { job: inc ? await detail(inc, { kind: 'driver', companyId: user.companyId }) : null };
}));

router.post('/api/driver/jobs/:id/status', driver(async ({ params, body, user }) => {
  await changeStatus(await driverJob(user, params.id), body.status, user, { lat: body.lat, lng: body.lng });
  return { ok: true };
}));

router.post('/api/driver/location', driver(async ({ body, user }) => {
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) fail(400, 'Invalid position');
  const inc = await db.get("SELECT * FROM incidents WHERE driver_id = ? AND status IN ('enroute','loaded') ORDER BY id DESC LIMIT 1", [user.id]);
  if (!inc) return { ok: true, tracking: false };
  await update('incidents', inc.id, { truck_lat: lat, truck_lng: lng, truck_at: now() });
  await updateEta(await getIncident(inc.id));
  return { ok: true, tracking: true };
}));

router.post('/api/driver/jobs/:id/damage', driver(async ({ params, body, user }) => {
  await saveDamage(await driverJob(user, params.id), body, user);
  return { ok: true };
}));

router.post('/api/driver/jobs/:id/passengers', driver(async ({ params, body, user }) =>
  confirmPassengers(await driverJob(user, params.id), body.n, user)));

router.post('/api/driver/jobs/:id/sign', driver(async ({ params, body, user }) => {
  await sign(await driverJob(user, params.id), body.stage, body, 'driver', user.name);
  return { ok: true };
}));

router.post('/api/driver/jobs/:id/flag', driver(async ({ params, body, user }) => {
  await flag(await driverJob(user, params.id), body.stage, body.reason, user);
  return { ok: true };
}));

router.post('/api/driver/jobs/:id/notes', driver(async ({ params, body, user }) => {
  await addNote(await driverJob(user, params.id), body.text, user.name);
  return { ok: true };
}));

router.post('/api/driver/jobs/:id/photos', driver(async ({ params, body, user }) => {
  const inc = await driverJob(user, params.id);
  if (!OPEN.includes(inc.status)) fail(409, 'This job is closed');
  await addPhoto(inc, saveDataUrl(body.img), body.label, user.name, 'driver');
  return { ok: true };
}));

// ---------- token links: quote alert, customer, drop-off site ----------
async function resolveLink(req, token) {
  if (!linkLimit(clientIp(req))) fail(429, 'Too many requests');
  const t = String(token || '');
  if (t.length < 20) fail(404, 'Link not found');
  const alert = await db.get('SELECT * FROM alerts WHERE token = ?', [t]);
  if (alert) return { kind: 'alert', alert, inc: await getIncident(alert.incident_id), company: await getCompany(alert.company_id) };
  let inc = await db.get('SELECT * FROM incidents WHERE customer_token = ?', [t]);
  if (inc) return { kind: 'customer', inc };
  inc = await db.get('SELECT * FROM incidents WHERE site_token = ?', [t]);
  if (inc) return { kind: 'site', inc };
  fail(404, 'Link not found');
}

router.get('/api/link/:token', async ({ req, params }) => {
  const L = await resolveLink(req, params.token);
  if (L.kind === 'alert') {
    if (!L.alert.opened_at) await update('alerts', L.alert.id, { opened_at: now() });
    const trucks = await db.all('SELECT id, reg, type, seats, capacity_kg FROM trucks WHERE company_id = ? AND active = 1', [L.company.id]);
    const job = await detail(L.inc, { kind: 'alert', companyId: L.company.id });
    const taken = L.inc.company_id && L.inc.company_id !== L.company.id;
    return { kind: 'alert', company: { name: L.company.name, docsValid: !!L.company.docs_valid }, trucks, job: taken ? { ref: job.ref, status: 'taken' } : job };
  }
  return { kind: L.kind, job: await detail(L.inc, { kind: L.kind }) };
});

router.post('/api/link/:token/quote', async ({ req, params, body }) => {
  const L = await resolveLink(req, params.token);
  if (L.kind !== 'alert') fail(404, 'Link not found');
  await submitQuote(L.inc, L.company, body, `${L.company.name} (quote link)`);
  return { ok: true };
});

router.post('/api/link/:token/withdraw', async ({ req, params, body }) => {
  const L = await resolveLink(req, params.token);
  if (L.kind !== 'alert' || L.inc.status !== 'quoting') fail(409, 'This quote can’t be withdrawn now');
  await db.run('UPDATE quotes SET withdrawn = 1, withdraw_reason = ? WHERE incident_id = ? AND company_id = ? AND withdrawn = 0',
    [clean.str(body.reason) || 'Withdrawn', L.inc.id, L.company.id]);
  await audit(L.inc.id, L.company.name, `Withdrew quote: ${clean.str(body.reason) || 'no reason given'}`);
  return { ok: true };
});

router.post('/api/link/:token/details', async ({ req, params, body }) => {
  const L = await resolveLink(req, params.token);
  if (L.kind !== 'customer') fail(404, 'Link not found');
  const inc = L.inc;
  if (!OPEN.includes(inc.status)) fail(409, 'This recovery is closed');
  const ch = { updated_at: now() };
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (body.lat != null && Number.isFinite(lat) && Number.isFinite(lng)) {
    if (!['quoting', 'awarded'].includes(inc.status)) fail(409, 'The pickup point can’t be moved once the truck is on its way');
    if (lat < 49 || lat > 61 || lng < -9 || lng > 2.5) fail(400, 'That location is outside the UK');
    Object.assign(ch, { pickup_lat: lat, pickup_lng: lng, miles: milesBetween({ lat, lng }, { lat: inc.drop_lat, lng: inc.drop_lng }) });
    await audit(inc.id, 'Customer', `Set pickup location (${lat.toFixed(5)}, ${lng.toFixed(5)})${body.accuracy ? `, accurate to ${Math.round(body.accuracy)} m` : ''}`);
  }
  if (body.locationNote !== undefined) ch.cust_location_note = clean.str(body.locationNote);
  if (body.notes !== undefined) ch.cust_notes = clean.text(body.notes);
  if (body.pax !== undefined && inc.status === 'quoting') {
    ch.pax = Math.max(0, Math.min(8, Number(body.pax) || 0));
    ch.pax_need = ch.pax && ['with_vehicle', 'other_address'].includes(body.paxNeed) ? body.paxNeed : 'none';
    ch.pax_dest = clean.str(body.paxDest);
  }
  await update('incidents', inc.id, ch);
  if (body.lat == null) await audit(inc.id, 'Customer', 'Updated their details');
  return { ok: true };
});

router.post('/api/link/:token/photos', async ({ req, params, body }) => {
  const L = await resolveLink(req, params.token);
  if (L.kind !== 'customer' || !OPEN.includes(L.inc.status)) fail(409, 'Photos can’t be added now');
  await addPhoto(L.inc, saveDataUrl(body.img), body.label, 'Customer', 'customer');
  return { ok: true };
});

router.post('/api/link/:token/otp', async ({ req, params }) => {
  const L = await resolveLink(req, params.token);
  if (L.kind !== 'customer') fail(404, 'Link not found');
  if (!otpLimit(`otp|${L.inc.id}`)) fail(429, 'Too many codes requested. Try again later.');
  const sigs = await signatureState(L.inc.id);
  if (!sigs.collect?.flagged_reason || sigs.collect.img_path) fail(409, 'No signature is needed');
  const code = otpCode();
  await insert('otps', { incident_id: L.inc.id, purpose: 'collect', code_hash: sha256(code), expires_at: now() + 10 * 60000, created_at: now() });
  const r = await send({ incidentId: L.inc.id, toName: L.inc.cust_name, toPhone: L.inc.cust_phone, body: `Your ${config.appName} code is ${code}. It expires in 10 minutes.` });
  const dev = r.status === 'logged' && config.nodeEnv !== 'production';
  return { ok: true, devCode: dev ? code : undefined };
});

router.post('/api/link/:token/sign', async ({ req, params, body }) => {
  const L = await resolveLink(req, params.token);
  if (L.kind === 'site') {
    await sign(L.inc, 'deliver', body, 'site', `Drop-off site: ${clean.str(body.name, 160) || 'unknown'}`);
    return { ok: true };
  }
  if (L.kind !== 'customer') fail(404, 'Link not found');
  const otp = await db.get("SELECT * FROM otps WHERE incident_id = ? AND purpose = 'collect' ORDER BY id DESC LIMIT 1", [L.inc.id]);
  if (!otp || otp.expires_at < now()) fail(400, 'Request a new code');
  if (otp.attempts >= 5) fail(429, 'Too many wrong codes. Request a new code.');
  if (sha256(String(body.code || '').trim()) !== otp.code_hash) {
    await update('otps', otp.id, { attempts: otp.attempts + 1 });
    fail(400, 'That code doesn’t match');
  }
  await update('otps', otp.id, { expires_at: 0 });
  await sign(L.inc, 'collect', body, 'customer', 'Customer (remote, code checked)');
  return { ok: true };
});
