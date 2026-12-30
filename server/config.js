import path from 'node:path';
const env = process.env, int = (v, d) => (v ? Number.parseInt(v, 10) : d);
export const loadConfig = (over = {}) => ({
  dataDir: path.resolve(env.DATA_DIR || 'data'),
  webDir: path.resolve('dist'),
  host: env.HOST || '0.0.0.0',
  // 8080 est souvent pris par d'autres projets ; sans PORT imposé, le premier port libre à partir de 8420 est utilisé.
  port: int(env.PORT, 8420),
  fixedPort: !!env.PORT,
  httpsPort: int(env.HTTPS_PORT, 8443), // HTTPS auto-signé, uniquement hors production
  production: env.NODE_ENV === 'production',
  // En production : origine publique exacte, ex. https://visite.exemple.fr
  publicOrigin: (env.PUBLIC_ORIGIN || '').replace(/\/$/, ''),
  trustProxy: env.TRUST_PROXY === '1',
  allowSignup: env.ALLOW_SIGNUP !== '0',
  signupCode: env.SIGNUP_CODE || '',
  quotaBytes: int(env.QUOTA_MB, 2048) * 1024 * 1024,
  maxFileBytes: int(env.MAX_FILE_MB, 12) * 1024 * 1024,
  sessionDays: 30,
  legal: {
    publisher: env.LEGAL_PUBLISHER || '', address: env.LEGAL_ADDRESS || '',
    contact: env.LEGAL_CONTACT || '', host: env.LEGAL_HOST || '',
  },
  ...over,
});
