// One small database interface over MySQL (production) and node:sqlite (local tests).
// All queries use "?" placeholders and portable SQL. Times are stored as epoch milliseconds.
import { config } from './config.js';

let impl = null;

const clean = (params = []) =>
  params.map(v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));

export async function connect(dbConfig = config.db) {
  if (dbConfig.client === 'sqlite') {
    const { DatabaseSync } = await import('node:sqlite');
    const d = new DatabaseSync(dbConfig.sqliteFile || ':memory:');
    d.exec('PRAGMA foreign_keys = ON');
    impl = {
      dialect: 'sqlite',
      async all(sql, p) { return d.prepare(sql).all(...clean(p)).map(r => ({ ...r })); },
      async get(sql, p) { const r = d.prepare(sql).get(...clean(p)); return r ? { ...r } : undefined; },
      async run(sql, p) { const r = d.prepare(sql).run(...clean(p)); return { id: Number(r.lastInsertRowid), changes: Number(r.changes) }; },
      async exec(sql) { d.exec(sql); },
      async close() { d.close(); },
    };
  } else {
    const mysql = (await import('mysql2/promise')).default;
    const pool = mysql.createPool({
      host: dbConfig.host, port: dbConfig.port, user: dbConfig.user, password: dbConfig.password,
      database: dbConfig.name, connectionLimit: 10, charset: 'utf8mb4', supportBigNumbers: true, bigNumberStrings: false,
    });
    impl = {
      dialect: 'mysql',
      async all(sql, p) { const [r] = await pool.query(sql, clean(p)); return r; },
      async get(sql, p) { const [r] = await pool.query(sql, clean(p)); return r[0]; },
      async run(sql, p) { const [r] = await pool.query(sql, clean(p)); return { id: r.insertId, changes: r.affectedRows }; },
      async exec(sql) { await pool.query(sql); },
      async close() { await pool.end(); },
    };
  }
  return impl;
}

export const db = {
  all: (sql, p) => impl.all(sql, p),
  get: (sql, p) => impl.get(sql, p),
  run: (sql, p) => impl.run(sql, p),
  exec: sql => impl.exec(sql),
  close: () => impl && impl.close(),
  get dialect() { return impl.dialect; },
};

// Insert a row from an object; returns the new id.
export async function insert(table, row) {
  const keys = Object.keys(row);
  const r = await db.run(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
    keys.map(k => row[k]),
  );
  return r.id;
}

// Update columns by id from an object.
export async function update(table, id, row, idCol = 'id') {
  const keys = Object.keys(row);
  if (!keys.length) return;
  await db.run(`UPDATE ${table} SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE ${idCol} = ?`, [...keys.map(k => row[k]), id]);
}
