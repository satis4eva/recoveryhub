// Entry point: checks config, connects to the database, runs migrations and starts the server.
// No top-level await: some hosts (Hostinger's LiteSpeed runner) load the entry file with require().
import fs from 'node:fs';
import { config, assertProductionConfig } from './config.js';
import { connect } from './db.js';
import { migrate } from './migrate.js';
import { createServer } from './app.js';
import { uploadRoot } from './services/files.js';

async function main() {
  assertProductionConfig();
  fs.mkdirSync(uploadRoot(), { recursive: true });
  await connect();
  await migrate();
  createServer().listen(config.port, () => {
    console.log(`${config.appName} running on port ${config.port} (${config.appUrl})`);
  });
}

main().catch(e => {
  console.error('Startup failed:', e);
  process.exit(1);
});
