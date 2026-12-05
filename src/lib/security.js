import crypto from 'node:crypto';
import { config } from '../config.js';
import { getValue, setValue } from '../settings.js';

// ---- passwords (scrypt) ----

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

// Async versions run in Node's thread pool, so checking a password (slow on purpose) doesn't
// hold up everyone else's requests.
const scryptAsync = (pw, salt, len) => new Promise((resolve, reject) => crypto.scrypt(pw, salt, len, (e, k) => (e ? reject(e) : resolve(k))));

export async function hashPasswordAsync(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scryptAsync(String(password), salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPasswordAsync(password, stored) {
  const [scheme, saltB64, hashB64] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptAsync(String(password), Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

export function verifyPassword(password, stored) {
  const [scheme, saltB64, hashB64] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- signed tokens: "<payload b64url>.<hmac>" with an expiry ----

let secret = null;
function appSecret() {
  if (secret) return secret;
  secret = config.secret || getValue('app_secret');
  if (!secret) {
    secret = randomToken(32);
    setValue('app_secret', secret);
  }
  return secret;
}

export function signToken(data, ttlSeconds) {
  const payload = Buffer.from(JSON.stringify({ ...data, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url');
  const mac = crypto.createHmac('sha256', appSecret()).update(payload).digest('base64url');
  return `${payload}.${mac}`;
}

// Short HMAC of some text, e.g. so tracked links can't be used to redirect anywhere.
export function macFor(text, length = 22) {
  return crypto.createHmac('sha256', appSecret()).update(String(text)).digest('base64url').slice(0, length);
}

export function verifyToken(token) {
  const [payload, mac] = String(token || '').split('.');
  if (!payload || !mac) return null;
  const expected = crypto.createHmac('sha256', appSecret()).update(payload).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.exp || data.exp < Date.now() / 1000) return null;
    return data;
  } catch {
    return null;
  }
}

// ---- secrets stored in the database (e.g. the SMTP password), encrypted with the app secret ----

const secretKey = () => crypto.createHash('sha256').update(`stored-secret:${appSecret()}`).digest();

export function encryptSecret(plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

// Returns '' if missing or if it can't be decrypted (e.g. APP_SECRET changed).
export function decryptSecret(stored) {
  const [v, iv, tag, enc] = String(stored || '').split(':');
  if (v !== 'v1' || !enc) return '';
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
  } catch {
    return '';
  }
}

// ---- failure counter (e.g. wrong passwords): only failures count, so getting it right is never slowed ----

export function failureLimiter({ windowMs, max }) {
  const hits = new Map();
  const recent = (key) => {
    const cutoff = Date.now() - windowMs;
    const arr = (hits.get(key) || []).filter((t) => t > cutoff);
    if (arr.length) hits.set(key, arr); else hits.delete(key);
    return arr;
  };
  setInterval(() => { for (const k of [...hits.keys()]) recent(k); }, windowMs).unref();
  return {
    blocked: (key) => recent(key).length >= max,
    fail: (key) => { hits.set(key, [...recent(key), Date.now()]); },
    clear: (key) => { hits.delete(key); },
  };
}

// ---- simple in-memory rate limiter ----

// key: what to count by (default the internet address). Everyone on the venue Wi-Fi shares one
// address, so busy public routes also count per email and keep the per-address limit high.
export function rateLimit({ windowMs, max, message = 'Too many attempts. Please wait a minute and try again.', key: keyFn = (req) => req.ip || 'unknown' }) {
  const hits = new Map();
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [k, arr] of hits) {
      const kept = arr.filter((t) => t > cutoff);
      if (kept.length) hits.set(k, kept); else hits.delete(k);
    }
  }, windowMs).unref();
  return (req, res, next) => {
    const key = keyFn(req);
    const cutoff = Date.now() - windowMs;
    const arr = (hits.get(key) || []).filter((t) => t > cutoff);
    if (arr.length >= max) return res.status(429).json({ error: message });
    arr.push(Date.now());
    hits.set(key, arr);
    next();
  };
}
