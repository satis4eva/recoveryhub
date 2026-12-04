// Self-billed invoices (recovery company -> client), monthly statements, billing settings and the
// Jobs and spend report. Payment itself happens outside the app; invoices are marked paid or voided.
import { db, insert, update } from './db.js';
import { fail } from './http.js';
import { router, as, control, company, platform } from './routes.js';
import { now, audit, getIncident, getCompany, num, clean } from './core.js';

const DEFAULTS = {
  billName: '', billAddress: '', billVat: '', paymentTermsDays: '30', vatRate: '20',
  clientPayLink: '',
  invoiceNote: 'This is a self-billed invoice issued under the self-billing agreement between the parties. The VAT shown is your output tax due to HMRC.',
};
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const DAY = 86400000;

export async function getSettings() {
  const rows = await db.all('SELECT name, value FROM settings');
  const out = { ...DEFAULTS };
  for (const r of rows) if (r.name in DEFAULTS) out[r.name] = r.value ?? '';
  return out;
}

export async function setSetting(name, value) {
  const ex = await db.get('SELECT id FROM settings WHERE name = ?', [name]);
  if (ex) await update('settings', ex.id, { value });
  else await insert('settings', { name, value });
}

function invoiceOut(r) {
  return {
    id: r.id, number: r.number, incidentId: r.incident_id, ref: r.ref, companyId: r.company_id, company: r.company_name,
    status: r.status, issueDate: r.issue_date, dueDate: r.due_date, net: num(r.net), vatRate: num(r.vat_rate), vat: num(r.vat),
    total: num(r.total), lines: JSON.parse(r.line_items), supplier: JSON.parse(r.supplier), customer: JSON.parse(r.customer),
    note: r.note, paidAt: r.paid_at, voidReason: r.void_reason, createdBy: r.created_by, createdAt: r.created_at,
    overdue: r.status === 'issued' && r.due_date < now(),
  };
}

const INV_SELECT = `SELECT v.*, i.ref, c.name AS company_name FROM invoices v
  JOIN incidents i ON i.id = v.incident_id JOIN companies c ON c.id = v.company_id`;

async function whyNotInvoiceable(inc) {
  if (inc.status !== 'delivered') return 'Only delivered jobs can be invoiced';
  if (!inc.company_id) return 'No recovery company on this job';
  if (inc.pay_collector === 'company') return 'The recovery company collects payment from the customer, so no self-billed invoice is needed';
  if (await db.get("SELECT id FROM invoices WHERE incident_id = ? AND status <> 'void'", [inc.id])) return 'This job already has an invoice';
  if (await db.get("SELECT id FROM changes WHERE incident_id = ? AND status = 'pending'", [inc.id])) return 'Approve or reject the pending change requests first';
  return null;
}

async function createInvoice(inc, by) {
  const st = await getSettings();
  if (!st.billName || !st.billAddress) fail(409, 'Add your billing details under Settings first');
  const why = await whyNotInvoiceable(inc);
  if (why) fail(409, why);
  const co = await getCompany(inc.company_id);
  const extras = await db.all("SELECT * FROM changes WHERE incident_id = ? AND status = 'approved' ORDER BY id", [inc.id]);
  const lines = [
    { desc: `Vehicle recovery ${inc.ref}: ${[inc.make, inc.reg].filter(Boolean).join(' ')}, ${inc.pickup_addr} to ${inc.drop_addr}`, amount: r2(inc.price) },
    ...extras.filter(c => Number(c.amount) > 0).map(c => ({ desc: `${c.type}: ${c.text}`, amount: r2(c.amount) })),
  ];
  const net = r2(lines.reduce((a, l) => a + l.amount, 0));
  const vatRate = co.vat_number ? Number(st.vatRate) || 0 : 0;
  const vat = r2((net * vatRate) / 100);
  const t = now();
  const id = await insert('invoices', {
    number: `TMP-${t}-${inc.id}`, incident_id: inc.id, company_id: co.id, status: inc.paid_at ? 'paid' : 'issued',
    issue_date: t, due_date: t + (Number(st.paymentTermsDays) || 30) * DAY, net, vat_rate: vatRate, vat, total: r2(net + vat),
    line_items: JSON.stringify(lines),
    supplier: JSON.stringify({ name: co.name, address: co.address, vatNumber: co.vat_number, phone: co.phone }),
    customer: JSON.stringify({ name: st.billName, address: st.billAddress, vatNumber: st.billVat }),
    note: st.invoiceNote, paid_at: inc.paid_at || null, created_by: by.name, created_at: t,
  });
  const number = `SB-${String(id).padStart(6, '0')}`;
  await update('invoices', id, { number });
  await audit(inc.id, by.name, `Self-billed invoice ${number} issued: £${r2(net + vat)}`);
  return { id, number };
}

async function loadInvoice(id, user) {
  const r = await db.get(`${INV_SELECT} WHERE v.id = ?`, [Number(id)]);
  if (!r) fail(404, 'Invoice not found');
  if (user.role === 'company' && r.company_id !== user.companyId) fail(403, 'Not your invoice');
  return r;
}

// ---------- settings ----------
router.get('/api/settings', control(async ({ user }) => {
  const st = await getSettings();
  if (!user.isPlatform) delete st.clientPayLink;
  return st;
}));

router.post('/api/settings', control(async ({ body, user }) => {
  const terms = Math.round(Number(body.paymentTermsDays));
  const rate = Number(body.vatRate);
  if (!(terms >= 0 && terms <= 365)) fail(400, 'Payment terms must be 0 to 365 days');
  if (!(rate >= 0 && rate <= 100)) fail(400, 'VAT rate must be between 0 and 100');
  await setSetting('billName', clean.str(body.billName, 160) || '');
  await setSetting('billAddress', clean.text(body.billAddress) || '');
  await setSetting('billVat', clean.str(body.billVat, 40) || '');
  await setSetting('paymentTermsDays', String(terms));
  await setSetting('vatRate', String(rate));
  await setSetting('invoiceNote', clean.text(body.invoiceNote) || DEFAULTS.invoiceNote);
  await audit(null, user.name, 'Updated billing settings');
  const st = await getSettings();
  if (!user.isPlatform) delete st.clientPayLink;
  return st;
}));

router.post('/api/companies/:id/details', control(async ({ params, body, user }) => {
  const co = await getCompany(Number(params.id));
  if (!co) fail(404, 'Company not found');
  await update('companies', co.id, { address: clean.str(body.address), vat_number: clean.str(body.vatNumber, 40) });
  await audit(null, user.name, `Updated invoice details for ${co.name}`);
  return { ok: true };
}));

router.get('/api/portal/company', company(async ({ user }) => {
  const co = await getCompany(user.companyId);
  return { name: co.name, address: co.address, vatNumber: co.vat_number, phone: co.phone };
}));

router.post('/api/portal/company', company(async ({ body, user }) => {
  const row = { address: clean.str(body.address), vat_number: clean.str(body.vatNumber, 40) };
  await update('companies', user.companyId, row);
  await audit(null, user.name, 'Updated company details');
  return { ok: true };
}));

// ---------- invoices ----------
router.post('/api/incidents/:id/invoice', control(async ({ params, user }) => createInvoice(await getIncident(params.id), user)));

router.post('/api/invoices/bulk', control(async ({ user }) => {
  const st = await getSettings();
  if (!st.billName || !st.billAddress) fail(409, 'Add your billing details under Settings first');
  const rows = await db.all(
    `SELECT i.* FROM incidents i WHERE i.status = 'delivered' AND i.company_id IS NOT NULL AND (i.pay_collector IS NULL OR i.pay_collector <> 'company')
     AND NOT EXISTS (SELECT 1 FROM invoices v WHERE v.incident_id = i.id AND v.status <> 'void') ORDER BY i.id`);
  const created = [];
  const skipped = [];
  for (const inc of rows) {
    const why = await whyNotInvoiceable(inc);
    if (why) { skipped.push({ ref: inc.ref, reason: why }); continue; }
    created.push((await createInvoice(inc, user)).number);
  }
  return { created, skipped };
}));

router.get('/api/invoices', control(async ({ query }) => {
  const where = [];
  const p = [];
  if (query.companyId) { where.push('v.company_id = ?'); p.push(Number(query.companyId)); }
  if (query.status === 'overdue') { where.push("v.status = 'issued' AND v.due_date < ?"); p.push(now()); }
  else if (query.status) { where.push('v.status = ?'); p.push(String(query.status)); }
  if (query.from) { where.push('v.issue_date >= ?'); p.push(Number(query.from)); }
  if (query.to) { where.push('v.issue_date < ?'); p.push(Number(query.to)); }
  const rows = await db.all(`${INV_SELECT}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY v.id DESC LIMIT 500`, p);
  const ready = await db.get(
    `SELECT COUNT(*) AS n FROM incidents i WHERE i.status = 'delivered' AND i.company_id IS NOT NULL AND (i.pay_collector IS NULL OR i.pay_collector <> 'company')
     AND NOT EXISTS (SELECT 1 FROM invoices v WHERE v.incident_id = i.id AND v.status <> 'void')`);
  return { invoices: rows.map(invoiceOut), readyToInvoice: Number(ready.n) };
}));

router.get('/api/portal/invoices', company(async ({ user }) => {
  const rows = await db.all(`${INV_SELECT} WHERE v.company_id = ? ORDER BY v.id DESC LIMIT 500`, [user.companyId]);
  return { invoices: rows.map(invoiceOut) };
}));

router.get('/api/invoices/:id', as(['control', 'company'], async ({ params, user }) => invoiceOut(await loadInvoice(params.id, user))));

router.post('/api/invoices/:id/paid', control(async ({ params, user }) => {
  const r = await loadInvoice(params.id, user);
  if (r.status !== 'issued') fail(409, `This invoice is ${r.status}`);
  const t = now();
  await update('invoices', r.id, { status: 'paid', paid_at: t });
  await db.run('UPDATE incidents SET paid_at = ? WHERE id = ? AND paid_at IS NULL', [t, r.incident_id]);
  await audit(r.incident_id, user.name, `Invoice ${r.number} marked as paid`);
  return { ok: true };
}));

router.post('/api/invoices/:id/void', control(async ({ params, body, user }) => {
  const r = await loadInvoice(params.id, user);
  if (r.status === 'void') fail(409, 'Already void');
  const reason = clean.str(body.reason);
  if (!reason) fail(400, 'Give a reason');
  await update('invoices', r.id, { status: 'void', void_reason: reason });
  await audit(r.incident_id, user.name, `Invoice ${r.number} voided: ${reason}`);
  return { ok: true };
}));

// Monthly statement for one company. from/to are epoch ms for the month, worked out in the browser's time zone.
router.get('/api/statement', as(['control', 'company'], async ({ query, user }) => {
  const companyId = user.role === 'company' ? user.companyId : Number(query.companyId);
  const co = await getCompany(companyId);
  if (!co) fail(400, 'Choose a recovery company');
  const from = Number(query.from);
  const to = Number(query.to);
  if (!(from > 0 && to > from)) fail(400, 'Choose a month');
  const rows = (await db.all(`${INV_SELECT} WHERE v.company_id = ? AND v.issue_date >= ? AND v.issue_date < ? ORDER BY v.issue_date`, [companyId, from, to])).map(invoiceOut);
  const live = rows.filter(r => r.status !== 'void');
  const sum = (list, k) => r2(list.reduce((a, r) => a + r[k], 0));
  return {
    company: { name: co.name, address: co.address, vatNumber: co.vat_number },
    customer: await getSettings().then(s => ({ name: s.billName, address: s.billAddress, vatNumber: s.billVat })),
    from, to, invoices: rows,
    totals: { net: sum(live, 'net'), vat: sum(live, 'vat'), total: sum(live, 'total'), paid: sum(live.filter(r => r.status === 'paid'), 'total'), unpaid: sum(live.filter(r => r.status === 'issued'), 'total') },
  };
}));

// ---------- Jobs and spend report ----------
const monthKey = t => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit' }).format(new Date(t)).split('/').reverse().join('-');

router.get('/api/reports', control(async ({ query }) => {
  const where = [];
  const p = [];
  if (query.from) { where.push('i.created_at >= ?'); p.push(Number(query.from)); }
  if (query.to) { where.push('i.created_at < ?'); p.push(Number(query.to)); }
  if (query.companyId) { where.push('i.company_id = ?'); p.push(Number(query.companyId)); }
  if (query.status) { where.push('i.status = ?'); p.push(String(query.status)); }
  const rows = await db.all(
    `SELECT i.id, i.ref, i.type, i.status, i.reg, i.make, i.pickup_addr, i.drop_addr, i.price, i.paid_at, i.created_at, i.company_id, i.pay_collector, i.pay_amount, i.pay_status, i.pay_ref,
       c.name AS company,
       (SELECT COALESCE(SUM(ch.amount), 0) FROM changes ch WHERE ch.incident_id = i.id AND ch.status = 'approved') AS extras,
       (SELECT v.number FROM invoices v WHERE v.incident_id = i.id AND v.status <> 'void' ORDER BY v.id DESC LIMIT 1) AS invoice_number,
       (SELECT v.status FROM invoices v WHERE v.incident_id = i.id AND v.status <> 'void' ORDER BY v.id DESC LIMIT 1) AS invoice_status,
       (SELECT v.vat FROM invoices v WHERE v.incident_id = i.id AND v.status <> 'void' ORDER BY v.id DESC LIMIT 1) AS invoice_vat
     FROM incidents i LEFT JOIN companies c ON c.id = i.company_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.id DESC`, p);

  const jobs = rows.map(r => {
    const price = r2(r.price);
    const extras = r2(r.extras);
    const delivered = r.status === 'delivered';
    return {
      id: r.id, ref: r.ref, createdAt: r.created_at, month: monthKey(r.created_at), type: r.type, status: r.status, reg: r.reg, make: r.make,
      pickup: r.pickup_addr, drop: r.drop_addr, company: r.company || null, companyId: r.company_id,
      price: r.price == null ? null : price, extras, total: delivered && r.pay_collector !== 'company' ? r2(price + extras) : delivered ? 0 : null, vat: r2(r.invoice_vat),
      invoice: r.invoice_number, invoiceStatus: r.invoice_status, paid: !!r.paid_at || (r.pay_collector === 'company' && r.pay_status === 'paid'),
      collector: r.pay_collector, customerAmount: r.pay_amount == null ? null : r2(r.pay_amount), customerPaid: r.pay_status === 'paid', customerRef: r.pay_ref,
    };
  });
  const delivered = jobs.filter(j => j.status === 'delivered');
  const sum = (list, k) => r2(list.reduce((a, j) => a + (j[k] || 0), 0));
  const group = key => {
    const m = new Map();
    for (const j of jobs) {
      const k = key(j) ?? 'Not awarded';
      const g = m.get(k) || { name: k, jobs: 0, delivered: 0, cancelled: 0, spend: 0, extras: 0, unpaid: 0 };
      g.jobs += 1;
      if (j.status === 'cancelled') g.cancelled += 1;
      if (j.status === 'delivered') {
        g.delivered += 1; g.spend = r2(g.spend + j.total); g.extras = r2(g.extras + j.extras);
        if (!j.paid) g.unpaid = r2(g.unpaid + j.total);
      }
      m.set(k, g);
    }
    return [...m.values()];
  };
  return {
    summary: {
      jobs: jobs.length, delivered: delivered.length, cancelled: jobs.filter(j => j.status === 'cancelled').length,
      open: jobs.filter(j => !['delivered', 'cancelled'].includes(j.status)).length,
      spend: sum(delivered, 'total'), extras: sum(delivered, 'extras'), vatInvoiced: sum(delivered, 'vat'),
      paid: sum(delivered.filter(j => j.paid), 'total'), unpaid: sum(delivered.filter(j => !j.paid), 'total'),
      notInvoiced: delivered.filter(j => !j.invoice && j.collector !== 'company').length,
      customerCollectedByClient: r2(jobs.filter(j => j.collector === 'client' && j.customerPaid).reduce((a, j) => a + j.customerAmount, 0)),
      customerCollectedByCompanies: r2(jobs.filter(j => j.collector === 'company' && j.customerPaid).reduce((a, j) => a + j.customerAmount, 0)),
      customerOutstanding: r2(jobs.filter(j => ['client', 'company'].includes(j.collector) && !j.customerPaid && j.status !== 'cancelled').reduce((a, j) => a + (j.customerAmount || 0), 0)),
      averageJob: (n => (n.length ? r2(sum(n, 'total') / n.length) : 0))(delivered.filter(j => j.collector !== 'company')),
    },
    byCompany: group(j => j.company).sort((a, b) => b.spend - a.spend),
    byType: group(j => (j.type === 'accident' ? 'Accident' : 'Breakdown')),
    byMonth: group(j => j.month).sort((a, b) => (a.name < b.name ? 1 : -1)),
    jobs,
  };
}));

// ---------- customer payment links ----------
// The control room chooses who collects payment from the customer on each job: the client (control room),
// the recovery company, or nobody. The collector sends its own payment link; money never passes through the platform.
import { send } from './services/notify.js';
import { link as links } from './core.js';

export function checkPayLink(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch { fail(400, 'Enter a full payment link starting with https://'); }
  if (u.protocol !== 'https:') fail(400, 'Payment links must start with https://');
  if (s.length > 500) fail(400, 'That payment link is too long');
  if (u.username || u.password) fail(400, 'Payment links can’t contain a username or password');
  return u.toString();
}

const COLLECTORS = ['client', 'company', 'none'];

router.post('/api/incidents/:id/collector', control(async ({ params, body, user }) => {
  const inc = await getIncident(params.id);
  if (!COLLECTORS.includes(body.collector)) fail(400, 'Choose who collects payment');
  if (inc.status === 'cancelled') fail(409, 'This job is cancelled');
  if (inc.pay_status === 'paid') fail(409, 'The customer has already paid');
  if (body.collector === 'company' && !inc.company_id) fail(409, 'Award the job to a recovery company first');
  if (body.collector === 'company' && await db.get("SELECT id FROM invoices WHERE incident_id = ? AND status <> 'void'", [inc.id])) {
    fail(409, 'Void the self-billed invoice for this job first, as the recovery company will be paid by the customer');
  }
  const amount = body.amount === '' || body.amount == null ? null : Number(body.amount);
  if (amount != null && !(amount > 0 && amount < 100000)) fail(400, 'Enter a valid amount');
  await update('incidents', inc.id, {
    pay_collector: body.collector, pay_amount: body.collector === 'none' ? null : amount, pay_link: null, pay_link_sent_at: null,
    pay_status: body.collector === 'none' ? null : 'unpaid', pay_ref: null, pay_paid_at: null, pay_marked_by: null, updated_at: now(),
  });
  const who = { client: 'the control room', company: 'the recovery company', none: 'no one (no charge to the customer)' }[body.collector];
  await audit(inc.id, user.name, `Customer payment: collected by ${who}${amount ? `, £${r2(amount)}` : ''}`);
  if (body.collector === 'company') {
    const co = await getCompany(inc.company_id);
    await send({ incidentId: inc.id, toName: co.name, toPhone: co.phone, channel: co.alert_channel, body: `${inc.ref}: please collect payment from the customer${amount ? ` (£${r2(amount)})` : ''} using your payment link in the portal.`, link: links.app() });
  }
  return { ok: true };
}));

// Only the link set by the platform admin is sent; a link in the request is ignored.
async function sendPayLink(inc, { amount }, savedLink, payee, byName) {
  if (inc.status === 'cancelled') fail(409, 'This job is cancelled');
  if (inc.pay_status === 'paid') fail(409, 'The customer has already paid');
  const amt = Number(amount ?? inc.pay_amount);
  if (!(amt > 0 && amt < 100000)) fail(400, 'Enter the amount the customer should pay');
  const url = savedLink;
  if (!url) fail(409, 'No payment link is set up for this account yet. Ask the platform admin to add one.');
  await update('incidents', inc.id, { pay_amount: amt, pay_link: url, pay_link_sent_at: now(), pay_status: 'unpaid', updated_at: now() });
  await audit(inc.id, byName, `Payment link sent to the customer: £${r2(amt)} to ${payee} (${new URL(url).host})`);
  await send({ incidentId: inc.id, toName: inc.cust_name, toPhone: inc.cust_phone,
    body: `${payee}: please pay £${r2(amt).toFixed(2)} for your vehicle recovery (${inc.ref}). Pay securely here:`, link: links.customer(inc.customer_token) });
}

async function markReceived(inc, ref, byName) {
  if (!inc.pay_collector || inc.pay_collector === 'none') fail(409, 'No customer payment is due on this job');
  if (inc.pay_status === 'paid') fail(409, 'Already marked as paid');
  const r = clean.str(ref, 120);
  if (!r) fail(400, 'Enter the payment reference');
  await update('incidents', inc.id, { pay_status: 'paid', pay_ref: r, pay_paid_at: now(), pay_marked_by: byName, updated_at: now() });
  await audit(inc.id, byName, `Customer payment received: £${r2(inc.pay_amount)}, reference ${r}`);
}

router.post('/api/incidents/:id/paylink', control(async ({ params, body, user }) => {
  const inc = await getIncident(params.id);
  if (inc.pay_collector !== 'client') fail(409, 'Set the control room as the collector first');
  const st = await getSettings();
  await sendPayLink(inc, body, st.clientPayLink || null, st.billName || 'RecoveryHub', user.name);
  return { ok: true };
}));

router.post('/api/incidents/:id/payment-received', control(async ({ params, body, user }) => {
  const inc = await getIncident(params.id);
  if (inc.pay_collector !== 'client') fail(403, 'The recovery company records this payment');
  await markReceived(inc, body.ref, user.name);
  return { ok: true };
}));

async function companyPayJob(user, id) {
  const inc = await getIncident(id);
  if (inc.company_id !== user.companyId) fail(403, 'This job isn’t assigned to your company');
  if (inc.pay_collector !== 'company') fail(409, 'The control room hasn’t asked you to collect payment on this job');
  return inc;
}

router.post('/api/portal/jobs/:id/paylink', company(async ({ params, body, user }) => {
  const inc = await companyPayJob(user, params.id);
  const co = await getCompany(user.companyId);
  if (co.pay_link_disabled) fail(403, 'Payment links are switched off for your company. Contact the platform admin.');
  await sendPayLink(inc, body, co.pay_link || null, co.name, user.name);
  return { ok: true };
}));

router.post('/api/portal/jobs/:id/payment-received', company(async ({ params, body, user }) => {
  await markReceived(await companyPayJob(user, params.id), body.ref, user.name);
  return { ok: true };
}));

router.post('/api/companies/:id/paylink-disabled', platform(async ({ params, body, user }) => {
  const co = await getCompany(Number(params.id));
  if (!co) fail(404, 'Company not found');
  await update('companies', co.id, { pay_link_disabled: body.disabled ? 1 : 0 });
  await audit(null, user.name, `${body.disabled ? 'Switched off' : 'Switched on'} payment links for ${co.name}`);
  return { ok: true };
}));
