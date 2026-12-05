// Wrong passwords are limited per computer + username, per computer, and per username, and
// right passwords never count against anyone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-login-'));
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';

const express = (await import('express')).default;
const { seed } = await import('../src/seed.js');
const { createAdmin } = await import('../src/auth.js');
const { adminApi } = await import('../src/routes/admin.js');

let server, base;
before(async () => {
  seed();
  for (const username of ['ann', 'ben', 'cy', 'dee']) createAdmin({ username, password: `${username}-password-1`, role: 'staff' });
  const app = express();
  app.set('trust proxy', true); // lets each test pretend to be a different computer
  app.use(express.json());
  app.use('/api/admin', adminApi);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/admin`;
});
after(() => server.close());

const login = async (username, password, ip) => {
  const r = await fetch(`${base}/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ username, password }),
  });
  return { status: r.status, error: (await r.json()).error };
};
const right = (u) => `${u}-password-1`;

test('5 wrong passwords pause that login on that computer only', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('ann', 'nope', '10.0.0.1')).status, 401);
  const r = await login('ann', right('ann'), '10.0.0.1');
  assert.equal(r.status, 429);
  assert.match(r.error, /Too many wrong passwords\. Wait 15 minutes/);
  assert.equal((await login('ann', right('ann'), '10.0.0.2')).status, 200);
});

test('logging in correctly clears that computer\'s wrong tries', async () => {
  for (let i = 0; i < 4; i++) await login('ben', 'nope', '10.0.0.3');
  assert.equal((await login('ben', right('ben'), '10.0.0.3')).status, 200);
  for (let i = 0; i < 4; i++) await login('ben', 'nope', '10.0.0.3');
  assert.equal((await login('ben', right('ben'), '10.0.0.3')).status, 200);
});

test('one computer trying many usernames is paused', async () => {
  for (let i = 0; i < 20; i++) assert.equal((await login(`guess${i}`, 'nope', '10.0.0.4')).status, 401);
  const r = await login('dee', right('dee'), '10.0.0.4');
  assert.equal(r.status, 429);
  assert.match(r.error, /wrong passwords/);
  assert.equal((await login('dee', right('dee'), '10.0.0.5')).status, 200);
});

test('many computers guessing one username pause it everywhere', async () => {
  for (let i = 1; i <= 30; i++) assert.equal((await login('cy', 'nope', `10.0.1.${i}`)).status, 401);
  const r = await login('cy', right('cy'), '10.0.2.1');
  assert.equal(r.status, 429);
  assert.match(r.error, /paused for up to an hour/);
  assert.equal((await login('owner', 'test-password-123', '10.0.2.1')).status, 200);
});
