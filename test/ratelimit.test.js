// Rate limits must not block a crowd on one Wi-Fi (everyone shares an internet address),
// but should still stop someone hammering one email.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-rl-'));
process.env.ADMIN_PASSWORD = 'test-password-123';

const express = (await import('express')).default;
const { seed } = await import('../src/seed.js');
const { publicApi } = await import('../src/routes/public.js');

let server, base;
before(async () => {
  seed();
  const app = express();
  app.use(express.json());
  app.use('/api/public', publicApi);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/public`;
});
after(() => server.close());

const lookup = (email) => fetch(`${base}/lookup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, lastName: 'Smith' }) }).then((r) => r.status);

test('40 different guests checking in from one address within a minute are all let through', async () => {
  const statuses = await Promise.all(Array.from({ length: 40 }, (_, i) => lookup(`guest${i}@example.com`)));
  assert.deepEqual([...new Set(statuses)], [200]);
});

test('one email tried over and over is stopped', async () => {
  const statuses = [];
  for (let i = 0; i < 9; i++) statuses.push(await lookup('target@example.com'));
  assert.deepEqual(statuses.slice(0, 6), [200, 200, 200, 200, 200, 200]);
  assert.equal(statuses[8], 429);
});
