// Creates tables (safe to run repeatedly) and the first control room login from ADMIN_* settings.
import { pathToFileURL } from 'node:url';
import { connect, db, insert } from './db.js';
import { config } from './config.js';
import { schemaStatements } from './schema.js';
import { hashPassword } from './auth.js';

async function addColumnIfMissing(table, column, type) {
  try { await db.get(`SELECT ${column} FROM ${table} LIMIT 1`); }
  catch { await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`); }
}

export async function migrate({ quiet = false } = {}) {
  for (const sql of schemaStatements(db.dialect)) await db.exec(sql);
  await addColumnIfMissing('users', 'email', 'VARCHAR(160) NULL');
  await addColumnIfMissing('companies', 'address', 'VARCHAR(255) NULL');
  await addColumnIfMissing('companies', 'vat_number', 'VARCHAR(40) NULL');
  await addColumnIfMissing('companies', 'pay_link', 'VARCHAR(500) NULL');
  await addColumnIfMissing('users', 'is_platform', 'INT NOT NULL DEFAULT 0');
  await addColumnIfMissing('companies', 'pay_link_disabled', 'INT NOT NULL DEFAULT 0');
  for (const [c, t] of [['pay_collector', 'VARCHAR(20) NULL'], ['pay_amount', 'DECIMAL(10,2) NULL'], ['pay_link', 'VARCHAR(500) NULL'],
    ['pay_link_sent_at', 'BIGINT NULL'], ['pay_status', 'VARCHAR(20) NULL'], ['pay_ref', 'VARCHAR(120) NULL'], ['pay_paid_at', 'BIGINT NULL'], ['pay_marked_by', 'VARCHAR(160) NULL']]) {
    await addColumnIfMissing('incidents', c, t);
  }
  try { await db.exec('CREATE UNIQUE INDEX idx_users_email ON users (email)'); } catch { /* index already exists */ }
  const admins = await db.get("SELECT COUNT(*) AS n FROM users WHERE role = 'control'");
  if (!Number(admins.n)) {
    if (!config.admin.password || config.admin.password.length < 10) {
      throw new Error('Set ADMIN_PASSWORD (at least 10 characters) to create the first control room login');
    }
    await insert('users', {
      role: 'control', name: config.admin.name, username: config.admin.username.toLowerCase(),
      password_hash: await hashPassword(config.admin.password), must_change_password: 0, created_at: Date.now(),
    });
    if (!quiet) console.log(`Created control room login "${config.admin.username}"`);
  }
  const platform = await db.get('SELECT COUNT(*) AS n FROM users WHERE is_platform = 1');
  if (!Number(platform.n)) {
    await db.run("UPDATE users SET is_platform = 1 WHERE role = 'control' AND username = ?", [config.admin.username.toLowerCase()]);
  }
  if (!quiet) console.log('Database is up to date');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  (async () => {
    await connect();
    try { await migrate(); } catch (e) { console.error(e.message); process.exitCode = 1; }
    await db.close();
  })();
}
