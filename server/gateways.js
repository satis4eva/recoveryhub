// Payment gateway connections for the control room (client) and each recovery company.
// Keys are stored encrypted (AES-256-GCM, key derived from APP_SECRET) and never returned in full.
// Automatic payment links are not switched on yet: each provider's adapter is added when its API is ready.
import crypto from 'node:crypto';
import { db, insert, update } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import { router, as } from './routes.js';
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

const owner = user => (user.role === 'company' ? { type: 'company', id: user.companyId } : { type: 'client', id: 0 });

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

router.get('/api/gateways', as(['control', 'company'], async ({ user }) => {
  const o = owner(user);
  return { gateways: await listGateways(o.type, o.id) };
}));

router.post('/api/gateways/:provider', as(['control', 'company'], async ({ params, body, user }) => {
  const p = PROVIDERS[params.provider];
  if (!p) fail(404, 'Unknown payment provider');
  const o = owner(user);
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
  await audit(null, user.name, `${existing ? 'Updated' : 'Connected'} ${p.name} payment gateway (${mode} mode)`);
  return { ok: true };
}));

router.post('/api/gateways/:provider/disconnect', as(['control', 'company'], async ({ params, user }) => {
  const p = PROVIDERS[params.provider];
  if (!p) fail(404, 'Unknown payment provider');
  const o = owner(user);
  const r = await db.run('DELETE FROM gateways WHERE owner_type = ? AND owner_id = ? AND provider = ?', [o.type, o.id, params.provider]);
  if (!r.changes) fail(404, 'Not connected');
  await audit(null, user.name, `Disconnected ${p.name} payment gateway`);
  return { ok: true };
}));

// Placeholder for automatic links: confirms the gateway is connected, then explains the adapter isn't switched on yet.
router.post('/api/gateways/:provider/create-link', as(['control', 'company'], async ({ params, user }) => {
  const p = PROVIDERS[params.provider];
  if (!p) fail(404, 'Unknown payment provider');
  const o = owner(user);
  const r = await db.get('SELECT id FROM gateways WHERE owner_type = ? AND owner_id = ? AND provider = ?', [o.type, o.id, params.provider]);
  if (!r) fail(409, `Connect ${p.name} first`);
  fail(501, `Your ${p.name} keys are saved. Automatic ${p.name} links start working once its API connection is switched on. For now, send your saved link or paste one.`);
}));
