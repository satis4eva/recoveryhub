import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'recoveryhub-'));
Object.assign(process.env, {
  DB_CLIENT: 'sqlite',
  SQLITE_FILE: ':memory:',
  APP_SECRET: 'test-secret-test-secret-test-secret-123',
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD: 'admin-password-123',
  UPLOAD_DIR: path.join(tmp, 'uploads'),
  APP_URL: 'http://localhost',
  NODE_ENV: 'test',
  TWILIO_ACCOUNT_SID: '', DVLA_API_KEY: '', GOOGLE_MAPS_KEY: '', VEHICLE_SPEC_URL: '',
});
