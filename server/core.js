// Shared domain logic: loading jobs, what each viewer may see, awarding, signatures and audit.
import { db, insert, update } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import { randomToken } from './auth.js';
import { send, sendMany } from './services/notify.js';
import { geocode, milesBetween, drive } from './services/maps.js';
import { truckCapacity } from './services/vehicle.js';
import { fileUrl } from './services/files.js';

export const now = () => Date.now();
export const OPEN = ['quoting', 'awarded', 'enroute', 'onscene', 'loaded'];
export const PAX_NEED = ['none', 'with_vehicle', 'other_address'];
export const ZONES = ['fb', 'bn', 'ws', 'rf', 'rw', 'bt', 'rb', 'nsf', 'nsr', 'osf', 'osr', 'wh', 'lm', 'in'];
export const DAMAGE_TYPES = ['No damage', 'Scratch', 'Scuff', 'Dent', 'Crack', 'Broken', 'Missing', 'Several, see notes'];

export const link = {
  quote: t => `${config.appUrl}/q/${t}`,
  customer: t => `${config.appUrl}/c/${t}`,
  site: t => `${config.appUrl}/s/${t}`,
  app: () => `${config.appUrl}/`,
};

export const paxGo = inc => (inc.pax_need && inc.pax_need !== 'none' ? Number(inc.pax) || 0 : 0);
export const num = v => (v == null ? null : Number(v));
const str = (v, max = 255) => (v == null ? null : String(v).trim().slice(0, max) || null);
export const clean = { str, text: v => str(v, 4000) };

export async function audit(incidentId, who, what) {
  await insert('audit', { incident_id: incidentId, who: String(who).slice(0, 160), what: String(what), created_at: now() });
}

export async function getIncident(id) {
  const inc = await db.get('SELECT * FROM incidents WHERE id = ?', [Number(id)]);
  if (!inc) fail(404, 'Job not found');
  return inc;
}

export async function getCompany(id) {
  return id ? db.get('SELECT * FROM companies WHERE id = ?', [id]) : null;
}

async function latestSignature(incidentId, stage) {
  return db.get('SELECT * FROM signatures WHERE incident_id = ? AND stage = ? ORDER BY id DESC LIMIT 1', [incidentId, stage]);
}

const sigOut = s => (s ? {
  name: s.name, role: s.role, site: s.site, img: fileUrl(s.img_path), lat: s.lat, lng: s.lng, remote: !!s.remote,
  flagged: s.flagged_reason, newDamage: s.new_damage, signed: !!s.img_path, at: s.created_at,
} : null);

export async function signatureState(incidentId) {
  const [c, d] = await Promise.all([latestSignature(incidentId, 'collect'), latestSignature(incidentId, 'deliver')]);
  return { collect: c, deliver: d };
}

// Builds the job view for a viewer. viewer.kind: control | company | driver | alert | customer | site
export async function detail(inc, viewer) {
  const id = inc.id;
  const isControl = viewer.kind === 'control';
  const ownJob = ['company', 'driver'].includes(viewer.kind) && inc.company_id === viewer.companyId;
  const seesCustomer = isControl || ownJob;

  const out = {
    id, ref: inc.ref, type: inc.type, priority: inc.priority, status: inc.status,
    reg: inc.reg, make: inc.make, body: inc.body, fuel: inc.fuel, colour: inc.colour,
    kerbKg: inc.kerb_kg, gvwKg: inc.gvw_kg, vehicleSource: inc.vehicle_source,
    cond: JSON.parse(inc.cond || '[]'),
    pickup: { addr: inc.pickup_addr, lat: inc.pickup_lat, lng: inc.pickup_lng },
    drop: { addr: inc.drop_addr, lat: inc.drop_lat, lng: inc.drop_lng },
    miles: inc.miles, notes: inc.notes, custNotes: inc.cust_notes, custLocationNote: inc.cust_location_note,
    pax: inc.pax, paxNeed: inc.pax_need, paxDest: inc.pax_dest, paxNotes: inc.pax_notes, paxGo: paxGo(inc),
    paxPromised: inc.pax_promised, paxPicked: inc.pax_picked,
    price: num(inc.price), quoteClosesAt: inc.quote_closes_at, atDrop: !!inc.at_drop, awaitSite: !!inc.await_site,
    paidAt: inc.paid_at, cancelReason: inc.cancel_reason, createdAt: inc.created_at,
    truckPos: inc.truck_lat != null ? { lat: inc.truck_lat, lng: inc.truck_lng, at: inc.truck_at } : null,
    etaMin: inc.eta_min, etaAt: inc.eta_at,
  };
  if (seesCustomer) out.customer = { name: inc.cust_name, phone: inc.cust_phone };
  if (inc.pay_collector) {
    const linkHost = inc.pay_link ? (() => { try { return new URL(inc.pay_link).host; } catch { return null; } })() : null;
    out.payment = {
      collector: inc.pay_collector, amount: num(inc.pay_amount), status: inc.pay_status || 'unpaid', sentAt: inc.pay_link_sent_at,
      link: inc.pay_link_sent_at ? inc.pay_link : null, linkHost, paidAt: inc.pay_paid_at,
      ref: viewer.kind === 'customer' ? undefined : inc.pay_ref, markedBy: viewer.kind === 'customer' ? undefined : inc.pay_marked_by,
    };
  }
  if (viewer.kind === 'customer') out.customer = { name: inc.cust_name };

  const photos = await db.all('SELECT * FROM photos WHERE incident_id = ? ORDER BY id', [id]);
  out.photos = photos.map(p => ({ url: fileUrl(p.path), label: p.label, by: p.by_name, role: p.by_role, at: p.created_at }));

  if (inc.company_id) {
    const [co, drv, trk] = await Promise.all([
      getCompany(inc.company_id),
      inc.driver_id ? db.get('SELECT id, name, phone FROM users WHERE id = ?', [inc.driver_id]) : null,
      inc.truck_id ? db.get('SELECT id, reg, type, seats, capacity_kg FROM trucks WHERE id = ?', [inc.truck_id]) : null,
    ]);
    out.company = co ? { id: co.id, name: co.name, phone: seesCustomer || viewer.kind === 'customer' ? co.phone : undefined } : null;
    out.driver = drv ? { id: drv.id, name: drv.name, phone: drv.phone } : null;
    out.truck = trk ? { id: trk.id, reg: trk.reg, type: trk.type, seats: trk.seats, capacityKg: trk.capacity_kg } : null;
  }

  if (isControl || ownJob || viewer.kind === 'site' || viewer.kind === 'customer') {
    const dmg = await db.get('SELECT * FROM damage WHERE incident_id = ?', [id]);
    out.damage = dmg ? {
      zones: JSON.parse(dmg.zones), light: dmg.light, fuel: dmg.fuel, mileage: dmg.mileage, keys: dmg.keys_info,
      noPhotos: !!dmg.no_photos, dirty: !!dmg.dirty, items: dmg.items, notes: dmg.notes, by: dmg.by_name, at: dmg.updated_at,
    } : null;
    const sigs = await signatureState(id);
    out.signatures = { collect: sigOut(sigs.collect), deliver: sigOut(sigs.deliver) };
    const notes = await db.all('SELECT by_name, text, created_at FROM notes WHERE incident_id = ? ORDER BY id', [id]);
    out.deliveryNotes = notes.map(n => ({ by: n.by_name, text: n.text, at: n.created_at }));
  }

  if (isControl || ownJob) {
    const ch = await db.all('SELECT * FROM changes WHERE incident_id = ? ORDER BY id', [id]);
    out.changes = ch.map(c => ({
      id: c.id, type: c.type, text: c.text, amount: num(c.amount), status: c.status, by: c.by_name,
      decidedBy: c.decided_by, at: c.created_at,
    }));
    out.extras = out.changes.filter(c => c.status === 'approved').reduce((a, c) => a + (c.amount || 0), 0);
    out.pendingChanges = out.changes.some(c => c.status === 'pending');
    const inv = await db.get("SELECT id, number, status, total FROM invoices WHERE incident_id = ? AND status <> 'void' ORDER BY id DESC LIMIT 1", [id]);
    out.invoice = inv ? { id: inv.id, number: inv.number, status: inv.status, total: num(inv.total) } : null;
  }

  if (isControl) {
    const quotes = await db.all(
      `SELECT q.*, c.name AS company_name, c.docs_valid, c.rating FROM quotes q JOIN companies c ON c.id = q.company_id
       WHERE q.incident_id = ? ORDER BY q.price`, [id]);
    out.quotes = quotes.filter(q => !q.withdrawn).map(q => ({
      id: q.id, companyId: q.company_id, company: q.company_name, docsValid: !!q.docs_valid, rating: q.rating,
      price: num(q.price), etaMin: q.eta_min, seats: q.seats, paxAsked: !!q.pax_asked, note: q.note,
      truck: q.truck_label, capacityKg: q.capacity_kg, distMiles: q.dist_miles, at: q.created_at,
    }));
    const al = await db.get('SELECT COUNT(*) AS n FROM alerts WHERE incident_id = ?', [id]);
    out.alertsSent = Number(al.n);
    out.audit = (await db.all('SELECT who, what, created_at FROM audit WHERE incident_id = ? ORDER BY id', [id]))
      .map(a => ({ who: a.who, what: a.what, at: a.created_at }));
    out.taxi = (await db.all('SELECT * FROM taxi_bookings WHERE incident_id = ? ORDER BY id', [id])).map(t => ({
      ref: t.ref, operator: t.operator, vehicle: t.vehicle, seats: t.seats, price: num(t.price), etaMin: t.eta_min,
      from: t.from_addr, to: t.to_addr, pax: t.pax, simulated: !!t.simulated, at: t.created_at,
    }));
    out.links = { customer: link.customer(inc.customer_token), site: link.site(inc.site_token) };
    out.dropPhone = inc.drop_phone;
  }

  if (out.payment) {
    if (out.payment.collector === 'company') out.payment.payee = out.company?.name || 'the recovery company';
    else if (out.payment.collector === 'client') out.payment.payee = (await db.get("SELECT value FROM settings WHERE name = 'billName'"))?.value || config.appName;
  }

  if (viewer.kind === 'company' || viewer.kind === 'alert') {
    const q = await db.get('SELECT * FROM quotes WHERE incident_id = ? AND company_id = ? AND withdrawn = 0 ORDER BY id DESC LIMIT 1',
      [id, viewer.companyId]);
    out.myQuote = q ? { id: q.id, price: num(q.price), etaMin: q.eta_min, seats: q.seats, paxAsked: !!q.pax_asked, truck: q.truck_label, note: q.note } : null;
  }
  return out;
}

export async function createIncident(b, user) {
  const required = ['type', 'reg', 'pickup', 'drop', 'custName', 'custPhone'];
  for (const k of required) if (!str(b[k])) fail(400, `Missing ${k}`);
  const pax = Math.max(0, Math.min(8, Number(b.pax) || 0));
  const paxNeed = pax && PAX_NEED.includes(b.paxNeed) ? b.paxNeed : 'none';
  const [p, d] = await Promise.all([geocode(b.pickup), geocode(b.drop)]);
  const t = now();
  const id = await insert('incidents', {
    ref: 'TMP-' + randomToken(6), type: b.type === 'accident' ? 'accident' : 'breakdown', priority: b.priority === 'urgent' ? 'urgent' : 'normal',
    reg: String(b.reg).toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim().slice(0, 20), make: str(b.make, 120), body: str(b.body, 60),
    fuel: str(b.fuel, 40), colour: str(b.colour, 40), kerb_kg: Number(b.kerbKg) || null, gvw_kg: Number(b.gvwKg) || null,
    vehicle_source: str(b.vehicleSource, 60) || 'entered by control room',
    cond: JSON.stringify(Array.isArray(b.cond) ? b.cond.map(c => str(c, 40)).filter(Boolean).slice(0, 10) : []),
    pickup_addr: str(b.pickup), pickup_lat: p?.lat ?? null, pickup_lng: p?.lng ?? null,
    drop_addr: str(b.drop), drop_lat: d?.lat ?? null, drop_lng: d?.lng ?? null, drop_phone: str(b.dropPhone, 40),
    miles: p && d ? milesBetween(p, d) : null,
    cust_name: str(b.custName, 120), cust_phone: str(b.custPhone, 40), notes: clean.text(b.notes),
    pax, pax_need: paxNeed, pax_dest: str(b.paxDest), pax_notes: str(b.paxNotes),
    status: 'quoting', quote_closes_at: t + config.quoteWindowMinutes * 60000,
    customer_token: randomToken(), site_token: randomToken(), created_by: user.id, created_at: t, updated_at: t,
  });
  const ref = `INC-${10000 + id}`;
  await update('incidents', id, { ref });
  await audit(id, user.name, 'Incident logged');
  const inc = await getIncident(id);
  await alertCompanies(inc);
  await send({ incidentId: id, toName: inc.cust_name, toPhone: inc.cust_phone, channel: 'sms',
    body: `${config.appName}: we're arranging your recovery (${ref}). Share your exact location and photos here:`, link: link.customer(inc.customer_token) });
  return inc;
}

export async function alertCompanies(inc, excludeCompanyId = null) {
  const companies = await db.all('SELECT * FROM companies WHERE active = 1');
  const list = companies.filter(c => c.id !== excludeCompanyId);
  const msgs = [];
  for (const c of list) {
    let a = await db.get('SELECT * FROM alerts WHERE incident_id = ? AND company_id = ?', [inc.id, c.id]);
    if (!a) {
      const token = randomToken();
      await insert('alerts', { incident_id: inc.id, company_id: c.id, token, created_at: now() });
      a = { token };
    }
    msgs.push({ incidentId: inc.id, toName: c.name, toPhone: c.phone, channel: c.alert_channel,
      body: `New recovery job ${inc.ref}: ${inc.type}, ${inc.make || inc.reg}, near ${inc.pickup_addr}. View and quote:`, link: link.quote(a.token) });
  }
  await sendMany(msgs);
  await audit(inc.id, 'System', `Alerts sent to ${list.length} recovery ${list.length === 1 ? 'company' : 'companies'}`);
}

export async function submitQuote(inc, company, b, byName) {
  if (inc.status !== 'quoting') fail(409, 'This job is no longer open for quotes');
  const alerted = await db.get('SELECT id FROM alerts WHERE incident_id = ? AND company_id = ?', [inc.id, company.id]);
  if (!alerted) fail(403, 'Your company was not alerted for this job');
  const existing = await db.get('SELECT id FROM quotes WHERE incident_id = ? AND company_id = ? AND withdrawn = 0', [inc.id, company.id]);
  if (existing) fail(409, 'You have already quoted. A sent quote can’t be changed, but you can withdraw it.');
  const price = Number(b.price);
  const eta = Math.round(Number(b.etaMin));
  if (!(price > 0 && price < 100000)) fail(400, 'Enter a valid price');
  if (!(eta > 0 && eta < 1440)) fail(400, 'Enter a valid ETA in minutes');
  const truck = await db.get('SELECT * FROM trucks WHERE id = ? AND company_id = ? AND active = 1', [Number(b.truckId), company.id]);
  if (!truck) fail(400, 'Choose one of your trucks');
  const need = paxGo(inc);
  let seats = 0;
  if (need) {
    if (!['yes', 'no'].includes(b.paxYes)) fail(400, 'Say whether you will take the passengers');
    seats = b.paxYes === 'yes' ? Math.max(1, Math.min(need, Math.round(Number(b.paxN) || 1), truck.seats || need)) : 0;
  }
  const dist = company.base_lat != null ? milesBetween({ lat: company.base_lat, lng: company.base_lng }, { lat: inc.pickup_lat, lng: inc.pickup_lng }) : null;
  await insert('quotes', {
    incident_id: inc.id, company_id: company.id, truck_id: truck.id, truck_label: `${truck.reg} · ${truck.type}`,
    capacity_kg: truck.capacity_kg, price, eta_min: eta, seats, pax_asked: need ? 1 : 0, note: str(b.note),
    dist_miles: dist, created_at: now(),
  });
  await audit(inc.id, byName, `Quote from ${company.name}: £${price}, ETA ${eta} min${need ? `, takes ${seats} of ${need} passengers` : ''}`);
}

export async function award(inc, quoteId, by) {
  if (inc.status !== 'quoting') fail(409, 'This job has already been awarded or closed');
  const q = await db.get('SELECT * FROM quotes WHERE id = ? AND incident_id = ? AND withdrawn = 0', [Number(quoteId), inc.id]);
  if (!q) fail(404, 'Quote not found');
  const co = await getCompany(q.company_id);
  if (!co.docs_valid) fail(409, `${co.name} can’t be awarded until their documents are valid`);
  await update('incidents', inc.id, {
    status: 'awarded', company_id: co.id, truck_id: q.truck_id, quote_id: q.id, price: q.price,
    pax_promised: q.seats, driver_id: null, updated_at: now(),
  });
  await audit(inc.id, by.name, `Awarded to ${co.name} at £${Number(q.price)}`);
  const others = await db.all(
    `SELECT DISTINCT c.* FROM alerts a JOIN companies c ON c.id = a.company_id WHERE a.incident_id = ? AND c.id <> ?`, [inc.id, co.id]);
  await sendMany([
    { incidentId: inc.id, toName: co.name, toPhone: co.phone, channel: co.alert_channel,
      body: `You've been awarded ${inc.ref} at £${Number(q.price)}. Customer ${inc.cust_name}, ${inc.cust_phone}. Assign a driver:`, link: link.app() },
    ...others.map(o => ({ incidentId: inc.id, toName: o.name, toPhone: o.phone, channel: o.alert_channel,
      body: `${inc.ref} has been given to another company. Thanks for quoting.` })),
    { incidentId: inc.id, toName: inc.cust_name, toPhone: inc.cust_phone, channel: 'sms',
      body: `${co.name} is handling your recovery. Track it here:`, link: link.customer(inc.customer_token) },
  ]);
  return { overweight: (inc.gvw_kg || inc.kerb_kg || 0) > (q.capacity_kg || truckCapacity(q.truck_label)), seatsShort: q.seats < paxGo(inc) };
}

export async function handBack(inc, company, reason, byName) {
  if (!['awarded', 'enroute'].includes(inc.status) || inc.company_id !== company.id) fail(409, 'This job can’t be handed back now');
  await db.run('UPDATE quotes SET withdrawn = 1, withdraw_reason = ? WHERE incident_id = ? AND company_id = ?', [reason, inc.id, company.id]);
  await update('incidents', inc.id, {
    status: 'quoting', company_id: null, driver_id: null, truck_id: null, quote_id: null, price: null, pax_promised: null,
    truck_lat: null, truck_lng: null, truck_at: null, eta_min: null, near_sent: 0,
    quote_closes_at: now() + config.quoteWindowMinutes * 60000, updated_at: now(),
  });
  await audit(inc.id, byName, `Handed the job back: ${reason}`);
  await alertCompanies(await getIncident(inc.id), company.id);
}

// Recalculates ETA from the truck's position (throttled to once every 45 seconds per job).
export async function updateEta(inc, force = false) {
  if (!['enroute', 'loaded'].includes(inc.status) || inc.truck_lat == null) return;
  if (!force && inc.eta_at && now() - inc.eta_at < 45000) return;
  const target = inc.status === 'enroute' ? { lat: inc.pickup_lat, lng: inc.pickup_lng } : { lat: inc.drop_lat, lng: inc.drop_lng };
  const r = await drive({ lat: inc.truck_lat, lng: inc.truck_lng }, target);
  if (!r) return;
  await update('incidents', inc.id, { eta_min: r.minutes, eta_at: now() });
  if (inc.status === 'enroute' && !inc.near_sent && r.minutes <= 10) {
    await update('incidents', inc.id, { near_sent: 1 });
    await send({ incidentId: inc.id, toName: inc.cust_name, toPhone: inc.cust_phone, body: 'Your recovery truck is about 10 minutes away. Track it:', link: link.customer(inc.customer_token) });
  }
}

export async function addPhoto(inc, dataUrlPath, label, byName, byRole) {
  await insert('photos', { incident_id: inc.id, path: dataUrlPath, label: str(label, 120) || 'Photo', by_name: byName, by_role: byRole, created_at: now() });
  await audit(inc.id, byName, 'Added a photo');
}
