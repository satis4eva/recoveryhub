// Payment gateway connections for the control room (client) and each recovery company.
// Keys are stored encrypted (AES-256-GCM, key derived from APP_SECRET) and never returned in full.
// Automatic payment links are not switched on yet: each provider's adapter is added when its API is ready.
import crypto from 'node:crypto';
import { db, insert, update } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import { router, as, platform } from './routes.js';
import { getSettings, setSetting, checkPayLink } from './billing.js';
import { now, audit, clean } from './core.js';

export const PROVIDERS = {
  dpayments: { name: 'DPayments', fields: [['merchantId', 'Merchant ID', false], ['apiKey', 'API key', true], ['apiSecret', 'API secret', true]] },
  stripe: { name: 'Stripe', fields: [['secretKey', 'Secret key (sk_…)', true], ['webhookSecret', 'Webhook signing secret (whsec_…)', true]] },
  sumup: { name: 'SumUp', fields: [['merchantCode', 'Merchant code', false], ['apiKey', 'API key', true]] },
  square: { name: 'Square', fields: [['locationId', 'Location ID', false], ['accessToken', 'Access token', true]] },
  paypal: { name: 'PayPal', fields: [['clientId', 'Client ID', false], ['clientSecret', 'Client secret', true]] },
};

const key = () => crypto.createHash('sha256').update(`gateways:${config.secret}`).digest();
function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map(b => b.toString('base64')).join('.');
}
export function decrypt(s) {
  const [iv, tag, data] = String(s).split('.').map(x => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString('utf8'));
}
const mask = v => (v ? `••••${String(v).slice(-4)}` : '');

// Which account a request is about. Platform admins pass owner=client or owner=company:<id>.
// Control room and company users only ever act for themselves (client, or their own company).
async function ownerFrom(req) {
  const o = String(req || 'client');
  if (o === 'client') return { type: 'client', id: 0, name: 'Control room' };
  const m = /^company:(\d+)$/.exec(o);
  if (!m) fail(400, 'Unknown account');
  const co = await db.get('SELECT id, name FROM companies WHERE id = ?', [Number(m[1])]);
  if (!co) fail(404, 'Company not found');
  return { type: 'company', id: co.id, name: co.name };
}
const self = user => (user.role === 'company' ? { type: 'company', id: user.companyId } : { type: 'client', id: 0 });

export async function listGateways(ownerType, ownerId) {
  const rows = await db.all('SELECT * FROM gateways WHERE owner_type = ? AND owner_id = ?', [ownerType, ownerId]);
  return Object.entries(PROVIDERS).map(([id, p]) => {
    const r = rows.find(x => x.provider === id);
    return {
      id, name: p.name, connected: !!r, mode: r?.mode || null, updatedAt: r?.updated_at || null,
      fields: p.fields.map(([k, label, secret]) => ({ key: k, label, secret, saved: r ? JSON.parse(r.public_info)[k] || '' : '' })),
      autoLinks: false, // switched on per provider once its adapter is built
    };
  });
}

// ---------- platform admin: manage gateways and payment links for any account ----------
router.get('/api/platform/gateways', platform(async ({ query }) => {
  const o = await ownerFrom(query.owner);
  return { owner: o, gateways: await listGateways(o.type, o.id) };
}));

router.post('/api/platform/gateways/:provider', platform(async ({ params, body, user }) => {
  const p = PROVIDERS[params.provider];
  if (!p) fail(404, 'Unknown payment provider');
  const o = await ownerFrom(body.owner);
  const existing = await db.get('SELECT * FROM gateways WHERE owner_type = ? AND owner_id = ? AND provider = ?', [o.type, o.id, params.provider]);
  const old = existing ? decrypt(existing.secret_enc) : {};
  const values = {};
  for (const [k, label] of p.fields) {
    const v = clean.str(body.fields?.[k], 500);
    values[k] = v || old[k] || '';
    if (!values[k]) fail(400, `Enter the ${label}`);
  }
  const mode = body.mode === 'live' ? 'live' : 'test';
  const pub = Object.fromEntries(p.fields.map(([k, , secret]) => [k, secret ? mask(values[k]) : values[k]]));
  const row = { mode, secret_enc: encrypt(values), public_info: JSON.stringify(pub), updated_at: now() };
  if (existing) await update('gateways', existing.id, row);
  else await insert('gateways', { owner_type: o.type, owner_id: o.id, provider: params.provider, created_at: now(), ...row });
  await audit(null, user.name, `${existing ? 'Updated' : 'Connected'} ${p.name} payment gateway for ${o.name} (${mode} mode)`);
  return { ok: true };
}));

router.post('/api/platform/gateways/:provider/disconnect', platform(async ({ params, body, user }) => {
  const p = PROVIDERS[params.provider];
  if (!p) fail(404, 'Unknown payment provider');
  const o = await ownerFrom(body.owner);
  const r = await db.run('DELETE FROM gateways WHERE owner_type = ? AND owner_id = ? AND provider = ?', [o.type, o.id, params.provider]);
  if (!r.changes) fail(404, 'Not connected');
  await audit(null, user.name, `Disconnected ${p.name} payment gateway for ${o.name}`);
  return { ok: true };
}));

router.get('/api/platform/payments', platform(async () => {
  const st = await getSettings();
  const cos = await db.all('SELECT id, name, pay_link, pay_link_disabled FROM companies ORDER BY name');
  return {
    clientName: st.billName || 'Control room', clientPayLink: st.clientPayLink || '',
    companies: cos.map(c => ({ id: c.id, name: c.name, payLink: c.pay_link || '', payLinkDisabled: !!c.pay_link_disabled })),
  };
}));

router.post('/api/platform/paylink', platform(async ({ body, user }) => {
  const o = await ownerFrom(body.owner);
  const link = checkPayLink(body.link);
  if (o.type === 'client') await setSetting('clientPayLink', link || '');
  else await update('companies', o.id, { pay_link: link });
  await audit(null, user.name, `${link ? 'Set' : 'Removed'} the payment link for ${o.name}`);
  return { ok: true };
}));

// ---------- control room and companies: which gateways they can use on jobs (names only) ----------
router.get('/api/gateways/available', as(['control', 'company'], async ({ user }) => {
  const o = self(user);
  return { gateways: (await listGateways(o.type, o.id)).filter(g => g.connected).map(g => ({ id: g.id, name: g.name })) };
}));

// Placeholder for automatic links: confirms the gateway is connected, then explains the adapter isn't switched on yet.
router.post('/api/gateways/:provider/create-link', as(['control', 'company'], async ({ params, user }) => {
  const p = PROVIDERS[params.provider];
  if (!p) fail(404, 'Unknown payment provider');
  const o = self(user);
  const r = await db.get('SELECT id FROM gateways WHERE owner_type = ? AND owner_id = ? AND provider = ?', [o.type, o.id, params.provider]);
  if (!r) fail(409, `${p.name} isn’t connected`);
  fail(501, `Automatic ${p.name} links start working once its API connection is switched on. For now, send the saved link or paste one.`);
}));
