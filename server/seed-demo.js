// Adds demo recovery companies, trucks and drivers so you can try the app. Prints the logins.
// Run once on a test database: npm run seed:demo
import { connect, db, insert } from './db.js';
import { migrate } from './migrate.js';
import { hashPassword } from './auth.js';

const COMPANIES = [
  ['Swift Recovery Ltd', 'Surrey and SW London', '07700900100', 'whatsapp', 51.33, -0.45, [['WX21 KLP', 'Flatbed 7.5t', 2, 3000]], 'Dan Mitchell', 'swift'],
  ['A1 Towing Surrey', 'Woking and Guildford', '07700900200', 'sms', 51.31, -0.56, [['GU70 MAN', 'Flatbed 12t', 2, 6000]], 'Priya Shah', 'a1towing'],
  ['Guildford Rescue', 'Guildford and Godalming', '07700900300', 'whatsapp', 51.24, -0.57, [['GF22 RSC', 'Flatbed 3.5t', 1, 1800]], 'Tom Evans', 'guildford'],
];

await connect();
await migrate({ quiet: true });
const pw = 'demo-password-123';
const hash = await hashPassword(pw);
for (const [name, area, phone, ch, lat, lng, trucks, driverName, slug] of COMPANIES) {
  if (await db.get('SELECT id FROM companies WHERE name = ?', [name])) continue;
  const t = Date.now();
  const id = await insert('companies', { name, area, phone, alert_channel: ch, docs_valid: 1, rating: 4.6, base_lat: lat, base_lng: lng, created_at: t });
  for (const [reg, type, seats, cap] of trucks) await insert('trucks', { company_id: id, reg, type, seats, capacity_kg: cap, created_at: t });
  await insert('users', { role: 'company', company_id: id, name: `${name} admin`, username: `${slug}.admin`, phone, password_hash: hash, created_at: t });
  await insert('users', { role: 'driver', company_id: id, name: driverName, username: `${slug}.driver`, phone, password_hash: hash, created_at: t });
  console.log(`${name}: company login ${slug}.admin, driver login ${slug}.driver`);
}
console.log(`Demo password for all of these: ${pw}`);
await db.close();
