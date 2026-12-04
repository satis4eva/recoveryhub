// Stores photos and signatures sent as data URLs. Files get long random names under UPLOAD_DIR.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { fail } from '../http.js';

const MAX_BYTES = 6 * 1024 * 1024;

export function uploadRoot() {
  return path.resolve(config.uploadDir);
}

export function saveDataUrl(dataUrl, kind = 'photo') {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) fail(400, 'Image must be a JPEG, PNG or WebP data URL');
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > MAX_BYTES) fail(413, 'Image is too large (6 MB maximum)');
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const d = new Date();
  const dir = path.join(String(d.getUTCFullYear()), String(d.getUTCMonth() + 1).padStart(2, '0'));
  fs.mkdirSync(path.join(uploadRoot(), dir), { recursive: true });
  const name = `${kind}-${crypto.randomBytes(16).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(uploadRoot(), dir, name), buf);
  return path.posix.join(dir.split(path.sep).join('/'), name); // stored relative path, served at /uploads/<path>
}

export const fileUrl = p => (p ? `/uploads/${p}` : null);
