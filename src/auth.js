// Logins: username + password, session cookie. Two roles:
//   admin – everything
//   staff – runs games (today, queue, games, photos, results, customers, signed waivers)

import { all, get, run, nowIso } from './db.js';
import { isHttps } from './config.js';
import { hashPassword, hashPasswordAsync, verifyPasswordAsync, randomToken } from './lib/security.js';

const COOKIE = 'qw_session';
const SESSION_DAYS = 14;
export const ROLES = ['admin', 'staff'];

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const publicAdmin = (a) => ({
  id: a.id, username: a.username, name: a.name, role: a.role || 'admin', gamemaster_id: a.gamemaster_id ?? null,
});

let dummyHash = null;

export async function login(res, username, password) {
  const admin = get('SELECT * FROM admins WHERE username = ?', String(username || '').trim());
  // Check a password anyway when the user doesn't exist, so timing doesn't reveal valid usernames.
  dummyHash ||= await hashPasswordAsync('not-a-real-password');
  const ok = admin ? await verifyPasswordAsync(password, admin.password_hash) : (await verifyPasswordAsync(password, dummyHash), false);
  if (!ok) return null;
  const token = randomToken();
  const expires = Date.now() + SESSION_DAYS * 864e5;
  run('INSERT INTO sessions (token, admin_id, expires_at) VALUES (?, ?, ?)', token, admin.id, expires);
  run('UPDATE admins SET last_login_at = ? WHERE id = ?', nowIso(), admin.id);
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps ? '; Secure' : ''}`);
  return publicAdmin(admin);
}

export function logout(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) run('DELETE FROM sessions WHERE token = ?', token);
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? '; Secure' : ''}`);
}

export function currentAdmin(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  const row = get(
    `SELECT a.id, a.username, a.name, a.role, a.gamemaster_id, s.expires_at
       FROM sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token = ?`,
    token,
  );
  if (!row || row.expires_at < Date.now()) return null;
  return publicAdmin(row);
}

// Admin API guard. Mutating requests must be JSON: a cross-site form can't send that
// without a CORS preflight, which this server never approves, so this also blocks CSRF.
// DELETE has no body (so no JSON type), and needs no check: forms can't send it, and another
// site's script can't either without that same preflight.
export function requireAdmin(req, res, next) {
  const admin = currentAdmin(req);
  if (!admin) return res.status(401).json({ error: 'Please log in.' });
  if (!['GET', 'HEAD', 'DELETE'].includes(req.method) && !req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must be JSON.' });
  }
  req.admin = admin;
  next();
}

export function pruneSessions() {
  run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
}

export function listAdmins() {
  return all(
    `SELECT a.id, a.username, a.name, a.role, a.gamemaster_id, a.created_at, a.last_login_at, g.name AS gamemaster_name
       FROM admins a LEFT JOIN gamemasters g ON g.id = a.gamemaster_id
      ORDER BY a.role, a.username`,
  );
}

export function createAdmin({ username, name = '', password, role = 'admin', gamemaster_id = null }) {
  const info = run(
    'INSERT INTO admins (username, name, password_hash, role, gamemaster_id) VALUES (?, ?, ?, ?, ?)',
    username.trim(), name.trim(), hashPassword(password), ROLES.includes(role) ? role : 'staff', gamemaster_id,
  );
  return Number(info.lastInsertRowid);
}

export function updateAdmin(id, { name, role, gamemaster_id }) {
  const a = get('SELECT * FROM admins WHERE id = ?', id);
  if (!a) return null;
  const nextRole = ROLES.includes(role) ? role : a.role;
  run(
    'UPDATE admins SET name = ?, role = ?, gamemaster_id = ? WHERE id = ?',
    name === undefined ? a.name : String(name).trim().slice(0, 80), nextRole,
    gamemaster_id === undefined ? a.gamemaster_id : gamemaster_id, id,
  );
  return get('SELECT * FROM admins WHERE id = ?', id);
}

export function adminCount() {
  return get("SELECT COUNT(*) AS n FROM admins WHERE role = 'admin'").n;
}

export async function checkPassword(id, password) {
  const a = get('SELECT password_hash FROM admins WHERE id = ?', id);
  return !!a && verifyPasswordAsync(password, a.password_hash);
}

// Changes the password and signs that login out everywhere, except the session given in keepToken.
export async function setAdminPassword(id, password, keepReq = null) {
  run('UPDATE admins SET password_hash = ? WHERE id = ?', await hashPasswordAsync(password), id);
  const keep = keepReq ? parseCookies(keepReq.headers.cookie)[COOKIE] : null;
  if (keep) run('DELETE FROM sessions WHERE admin_id = ? AND token <> ?', id, keep);
  else run('DELETE FROM sessions WHERE admin_id = ?', id);
}

export function signOutEverywhere(id) {
  run('DELETE FROM sessions WHERE admin_id = ?', id);
}
