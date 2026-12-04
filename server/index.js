// Entry point: checks config, connects to the database, runs migrations and starts the server.
import fs from 'node:fs';
import { config, assertProductionConfig } from './config.js';
import { connect } from './db.js';
import { migrate } from './migrate.js';
import { createServer } from './app.js';
import { uploadRoot } from './services/files.js';

assertProductionConfig();
fs.mkdirSync(uploadRoot(), { recursive: true });
await connect();
await migrate();
createServer().listen(config.port, () => {
  console.log(`${config.appName} running on port ${config.port} (${config.appUrl})`);
});
