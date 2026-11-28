// Staff logins: what staff can and can't do, enforced by the server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-staff-'));
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';

const express = (await import('express')).default;
const { seed } = await import('../src/seed.js');
const { get, run } = await import('../src/db.js');
const { adminApi, staffAllowed } = await import('../src/routes/admin.js');

let server, base;
before(async () => {
  seed();
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminApi);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/admin`;
});
after(() => server.close());

// A tiny cookie-keeping client.
function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const r = await fetch(base + url, {
      method,
      headers: { ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: method !== 'GET' ? JSON.stringify(body || {}) : undefined,
    });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
    return { status: r.status, data };
  };
  return {
    get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b), put: (u, b = {}) => call('PUT', u, b), del: (u) => call('DELETE', u),
    login: (username, password) => call('POST', '/login', { username, password }),
  };
}

test('route rules: staff get game and customer work, not setup or exports', () => {
  assert.ok(staffAllowed('GET', '/queue'));
  assert.ok(staffAllowed('PUT', '/games/12'));
  assert.ok(staffAllowed('POST', '/games/12/photos'));
  assert.ok(staffAllowed('POST', '/games/12/results'));
  assert.ok(staffAllowed('GET', '/customers/5'));
  assert.ok(staffAllowed('HEAD', '/customers'));
  assert.ok(staffAllowed('POST', '/signatures/ab12-cd/assign'));
  assert.ok(staffAllowed('PUT', '/account/password'));
  assert.ok(!staffAllowed('GET', '/customers/export.csv'));
  assert.ok(!staffAllowed('GET', '/stats'));
  assert.ok(!staffAllowed('PUT', '/settings'));
  assert.ok(!staffAllowed('GET', '/admins'));
  assert.ok(!staffAllowed('POST', '/import/run'));
  assert.ok(!staffAllowed('PUT', '/rooms/1'));
  assert.ok(!staffAllowed('POST', '/bookings/sync'));
  assert.ok(!staffAllowed('GET', '/marketing/campaigns'));
  assert.ok(!staffAllowed('GET', '/games/12/../../admins'));
});

test('admin creates a staff login linked to a game master; staff is limited', async () => {
  const owner = client();
  assert.equal((await owner.login('owner', 'test-password-123')).status, 200);
  const me = (await owner.get('/me')).data.admin;
  assert.equal(me.role, 'admin'); // the first login is an admin

  const gm = Number(run("INSERT INTO gamemasters (name) VALUES ('Sam')").lastInsertRowid);
  const made = await owner.post('/admins', { username: 'sam', name: 'Sam', password: 'staff-password-1', role: 'staff', gamemaster_id: gm });
  assert.equal(made.status, 200);
  assert.equal((await owner.post('/admins', { username: 'x1', password: 'staff-password-1', gamemaster_id: 99999 })).status, 400);

  const sam = client();
  const login = await sam.login('sam', 'staff-password-1');
  assert.equal(login.data.admin.role, 'staff');
  assert.equal(login.data.admin.gamemaster_id, gm);

  // Allowed
  for (const u of ['/me', '/today', '/queue', '/games', '/customers', '/signatures', '/rooms', '/gamemasters', '/settings']) {
    assert.equal((await sam.get(u)).status, 200, u);
  }
  // Not allowed
  for (const u of ['/stats', '/admins', '/customers/export.csv', '/import', '/bookings', '/waivers', '/settings/email', '/google/status']) {
    const r = await sam.get(u);
    assert.equal(r.status, 403, u);
    assert.match(r.data.error, /admins/);
  }
  assert.equal((await sam.put('/settings', { business: { name: 'Hacked' } })).status, 403);
  assert.equal((await sam.post('/admins', { username: 'evil', password: 'evil-password-1', role: 'admin' })).status, 403);
  assert.equal((await sam.put(`/admins/${login.data.admin.id}`, { role: 'admin' })).status, 403);
  assert.equal(get('SELECT role FROM admins WHERE username = ?', 'sam').role, 'staff');
});

test('everyone can change their own password; other sessions are signed out', async () => {
  const a = client(), b = client();
  await a.login('sam', 'staff-password-1');
  await b.login('sam', 'staff-password-1');
  assert.equal((await a.put('/account/password', { current: 'wrong-one', password: 'new-password-22' })).status, 400);
  assert.equal((await a.put('/account/password', { current: 'staff-password-1', password: 'short' })).status, 400);
  assert.equal((await a.put('/account/password', { current: 'staff-password-1', password: 'new-password-22' })).status, 200);
  assert.equal((await a.get('/me')).status, 200);  // this device stays logged in
  assert.equal((await b.get('/me')).status, 401);  // the other one is logged out
  assert.equal((await client().login('sam', 'staff-password-1')).status, 401);
  assert.equal((await client().login('sam', 'new-password-22')).status, 200);
});

test('role changes: last admin is protected, and the person is logged out', async () => {
  const owner = client();
  await owner.login('owner', 'test-password-123');
  const ownerId = (await owner.get('/me')).data.admin.id;
  const samId = get('SELECT id FROM admins WHERE username = ?', 'sam').id;

  // Can't demote yourself or delete the last admin.
  assert.equal((await owner.put(`/admins/${ownerId}`, { role: 'staff' })).status, 400);
  assert.equal((await owner.del(`/admins/${ownerId}`)).status, 400);

  // Promote Sam: Sam's session ends, and a fresh login is an admin.
  const sam = client();
  await sam.login('sam', 'new-password-22');
  assert.equal((await owner.put(`/admins/${samId}`, { role: 'admin', name: 'Sam P' })).status, 200);
  assert.equal((await sam.get('/me')).status, 401);
  await sam.login('sam', 'new-password-22');
  assert.equal((await sam.get('/stats')).status, 200);

  // Now there are two admins, so the owner could be demoted by Sam, but not the last one after that.
  assert.equal((await sam.put(`/admins/${ownerId}`, { role: 'staff' })).status, 200);
  assert.equal((await sam.put(`/admins/${samId}`, { role: 'staff' })).status, 400); // own access
  const list = (await sam.get('/admins')).data;
  assert.equal(list.find((x) => x.username === 'sam').gamemaster_name, 'Sam');
  assert.ok(list.find((x) => x.username === 'sam').last_login_at);
});
