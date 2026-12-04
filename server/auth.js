// Password hashing (scrypt), signed session tokens (HMAC-SHA256) and random link tokens.
import crypto from 'node:crypto';
import { config } from './config.js';

export function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(password, salt, 64, (err, key) =>
      err ? reject(err) : resolve(`s1$${salt.toString('hex')}$${key.toString('hex')}`));
  });
}

export function checkPassword(password, stored) {
  return new Promise(resolve => {
    const [v, saltHex, keyHex] = String(stored || '').split('$');
    if (v !== 's1' || !saltHex || !keyHex) return resolve(false);
    crypto.scrypt(String(password), Buffer.from(saltHex, 'hex'), 64, (err, derived) => {
      if (err) return resolve(false);
      const expected = Buffer.from(keyHex, 'hex');
      resolve(expected.length === derived.length && crypto.timingSafeEqual(expected, derived));
    });
  });
}

const b64 = s => Buffer.from(s).toString('base64url');
const mac = data => crypto.createHmac('sha256', config.secret).update(data).digest('base64url');

export function signToken(payload, ttlSeconds = 60 * 60 * 12) {
  const body = b64(JSON.stringify({ ...payload, exp: Date.now() + ttlSeconds * 1000 }));
  return `${body}.${mac(body)}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const good = mac(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}

export const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
export const tempPassword = () => crypto.randomBytes(7).toString('base64url');
export const otpCode = () => String(crypto.randomInt(100000, 1000000));
export const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
