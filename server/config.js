// Loads settings from environment variables (and a local .env file if present).
try { process.loadEnvFile(); } catch { /* no .env file: rely on real environment variables */ }

const env = process.env;

export const config = {
  port: Number(env.PORT || 3000),
  appUrl: (env.APP_URL || 'http://localhost:3000').replace(/\/$/, ''),
  appName: env.APP_NAME || 'RecoveryHub',
  secret: env.APP_SECRET || '',
  nodeEnv: env.NODE_ENV || 'development',

  db: {
    client: env.DB_CLIENT || 'mysql', // 'mysql' in production, 'sqlite' for local tests
    // "localhost" can resolve to IPv6 (::1), which hosting MySQL users often aren't granted; use IPv4.
    host: !env.DB_HOST || env.DB_HOST === 'localhost' ? '127.0.0.1' : env.DB_HOST,
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || '',
    password: env.DB_PASSWORD || '',
    name: env.DB_NAME || '',
    sqliteFile: env.SQLITE_FILE || ':memory:',
  },

  uploadDir: env.UPLOAD_DIR || 'uploads',
  quoteWindowMinutes: Number(env.QUOTE_WINDOW_MINUTES || 10),

  twilio: {
    sid: env.TWILIO_ACCOUNT_SID || '',
    token: env.TWILIO_AUTH_TOKEN || '',
    smsFrom: env.TWILIO_SMS_FROM || '',
    whatsappFrom: env.TWILIO_WHATSAPP_FROM || '',
    whatsappTemplateSid: env.TWILIO_WHATSAPP_TEMPLATE_SID || '',
  },

  googleMapsKey: env.GOOGLE_MAPS_KEY || '',

  dvlaKey: env.DVLA_API_KEY || '',
  spec: {
    url: env.VEHICLE_SPEC_URL || '',            // e.g. https://provider.example/lookup?vrm={reg}
    keyHeader: env.VEHICLE_SPEC_KEY_HEADER || '',
    key: env.VEHICLE_SPEC_KEY || '',
    map: env.VEHICLE_SPEC_MAP || '',            // e.g. kerb=Data.KerbWeight,gvw=Data.GrossWeight,make=Data.Make
  },

  taxi: {
    provider: env.TAXI_PROVIDER || 'demo',      // 'demo' or 'minicabit'
    url: env.MINICABIT_API_URL || '',
    key: env.MINICABIT_API_KEY || '',
  },

  admin: {
    username: env.ADMIN_USERNAME || 'admin',
    password: env.ADMIN_PASSWORD || '',
    name: env.ADMIN_NAME || 'Control room',
  },
};

export function assertProductionConfig() {
  const problems = [];
  if (!config.secret || config.secret.length < 32) problems.push('APP_SECRET must be set to a random string of at least 32 characters');
  if (config.db.client === 'mysql' && (!config.db.user || !config.db.name)) problems.push('DB_USER and DB_NAME must be set for MySQL');
  if (problems.length) {
    console.error('Configuration problems:\n- ' + problems.join('\n- '));
    process.exit(1);
  }
}
