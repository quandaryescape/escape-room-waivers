// All settings that come from the environment (.env locally, the host's env vars in production).
// Everything the business edits day to day (waiver text, questions, colours, rooms) lives in
// the database instead and is changed from the admin panel.

import path from 'node:path';

const env = process.env;
const port = Number(env.PORT || 3000);

export const config = {
  port,
  baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  tz: env.TZ || 'America/New_York',
  dataDir: path.resolve(env.DATA_DIR || './data'),
  businessName: env.BUSINESS_NAME || 'My Escape Room',
  // First admin login, created on first start if there are no admins yet.
  admin: {
    username: env.ADMIN_USERNAME || 'admin',
    password: env.ADMIN_PASSWORD || '',
  },
  // Secret used to sign short-lived tokens (check-in lookups, team-name edits).
  // If unset, one is generated and kept in the database.
  secret: env.APP_SECRET || '',
  trustProxy: env.TRUST_PROXY ?? 'loopback, linklocal, uniquelocal',
  // TEST_MODE=1: a practice/staging copy. Emails are logged but never sent, nothing is posted to
  // Instagram/Facebook, the booking calendar isn't synced, and pages show a "test system" banner.
  testMode: env.TEST_MODE === '1' || env.TEST_MODE === 'true',
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    secure: env.SMTP_SECURE === 'true' || Number(env.SMTP_PORT) === 465,
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || '',
  },
};

export const isHttps = config.baseUrl.startsWith('https://');
