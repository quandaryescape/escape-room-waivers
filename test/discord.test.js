// Discord bot: signed requests, approving the server, autocomplete, /photo, /complete, /queue.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-discord-'));
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';

const express = (await import('express')).default;
const sharp = (await import('sharp')).default;
const { seed } = await import('../src/seed.js');
const { get, run, all } = await import('../src/db.js');
const { saveSettings, getSettings } = await import('../src/settings.js');
const { encryptSecret } = await import('../src/lib/security.js');
const { discordHook } = await import('../src/routes/discord.js');
const D = await import('../src/services/discord.js');
const { todayYmd } = await import('../src/lib/time.js');

// A Discord app key pair: Discord signs with the private key, we check with the public one.
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const publicHex = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const GUILD = '111111111111111111';

let server, base, lah, btd, game, jpeg;
const calls = [];
const realFetch = globalThis.fetch;

before(async () => {
  seed();
  saveSettings({ discord: { appId: '222222222222222222', publicKey: publicHex, botTokenEnc: encryptSecret('MTIz.Abcd.efghijklmnopqrstuvwxyz0123456789') } });
  lah = get(`SELECT * FROM rooms WHERE name = 'Haunted Mansion'`);
  btd = get(`SELECT * FROM rooms WHERE name = 'The Vault'`);
  const today = todayYmd();
  game = Number(run(`INSERT INTO games (room_id, date, time, team_name) VALUES (?, ?, '15:30', 'The Lockpicks')`, lah.id, today).lastInsertRowid);
  run(`INSERT INTO games (room_id, date, time) VALUES (?, ?, '19:00')`, btd.id, today);
  run(`INSERT INTO gamemasters (name) VALUES ('Sam'), ('Riley')`);
  jpeg = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#335577' } }).jpeg().toBuffer();
  // Discord's API and CDN, simulated.
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('https://cdn.discordapp.com/')) return new Response(jpeg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    if (u.startsWith('https://discord.com/api/')) { calls.push({ url: u, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null }); return new Response('{}', { status: 200 }); }
    return realFetch(url, opts);
  };
  const app = express();
  app.post('/hooks/discord', express.raw({ type: '*/*' }), discordHook);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { globalThis.fetch = realFetch; server.close(); });

async function send(body, { sign = true, ts = Math.floor(Date.now() / 1000) } = {}) {
  const raw = JSON.stringify(body);
  const sig = crypto.sign(null, Buffer.from(`${ts}${raw}`), privateKey).toString('hex');
  const r = await realFetch(`${base}/hooks/discord`, {
    method: 'POST', body: raw,
    headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': sign ? sig : '0'.repeat(128), 'X-Signature-Timestamp': String(ts) },
  });
  return { status: r.status, data: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() };
}
const member = (name = 'Sam', roles = []) => ({ nick: null, roles, user: { id: '9', username: name.toLowerCase(), global_name: name } });
const command = (name, options = [], extra = {}) => ({ type: 2, token: 'tok', application_id: '222222222222222222', guild_id: GUILD, guild: { name: 'Example Staff' }, member: member(), data: { name, options, ...extra } });
const waitFor = async (fn) => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 30)); } };

test('only requests signed by Discord are accepted; the endpoint check works', async () => {
  assert.equal((await send({ type: 1 }, { sign: false })).status, 401);
  assert.equal((await send({ type: 1 }, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 401); // replayed
  assert.deepEqual((await send({ type: 1 })).data, { type: 1 });
});

test('a new server has to be approved first', async () => {
  const r = await send(command('queue'));
  assert.equal(r.data.type, 4);
  assert.equal(r.data.data.flags, 64); // only visible to them
  assert.match(r.data.data.content, /isn't approved yet/);
  assert.equal(getSettings().discord.pendingGuildId, GUILD);
  assert.equal(getSettings().discord.pendingGuildName, 'Example Staff');
  D.approvePendingGuild();
  assert.equal(getSettings().discord.guildId, GUILD);
  const q = await send(command('queue'));
  assert.match(q.data.data.content, /Haunted Mansion 3:30 pm · The Lockpicks/);
  // Another server is turned away.
  assert.match((await send({ ...command('queue'), guild_id: '333333333333333333' })).data.data.content, /only works in its own/);
});

test('typing a room and time finds the game (autocomplete and plain text)', async () => {
  for (const q of ['haunted 3:30', 'haunted 330', 'hm 3:30pm', 'lockpicks', 'Haunted mansion 15:30']) {
    const m = D.matchGames(q);
    assert.equal(m.length, 1, q);
    assert.equal(m[0].id, game, q);
  }
  assert.equal(D.matchGames('vault 7pm')[0].room_name, 'The Vault');
  assert.equal(D.matchGames('mad 3:30').length, 0);
  const ac = await send({ ...command('photo', [{ type: 3, name: 'game', value: 'haunted', focused: true }]), type: 4 });
  assert.equal(ac.data.type, 8);
  assert.equal(ac.data.data.choices[0].value, String(game));
  assert.match(ac.data.data.choices[0].name, /^Haunted Mansion 3:30 pm · The Lockpicks/);
  const gm = await send({ ...command('complete', [{ type: 3, name: 'gm', value: 'ri', focused: true }]), type: 4 });
  assert.deepEqual(gm.data.data.choices.map((c) => c.name), ['Riley']);
});

test('/photo downloads the attachments and adds them to the game', async () => {
  calls.length = 0;
  const r = await send(command('photo', [{ name: 'game', type: 3, value: String(game) }, { name: 'photo', type: 11, value: 'a1' }, { name: 'photo2', type: 11, value: 'a2' }], {
    resolved: { attachments: {
      a1: { id: 'a1', filename: 'IMG_1.jpg', content_type: 'image/jpeg', size: jpeg.length, url: 'https://cdn.discordapp.com/attachments/1/IMG_1.jpg' },
      a2: { id: 'a2', filename: 'IMG_2.jpg', content_type: 'image/jpeg', size: jpeg.length, url: 'https://cdn.discordapp.com/attachments/1/IMG_2.jpg' },
    } },
  }));
  assert.equal(r.data.type, 5); // "thinking...", the result follows
  await waitFor(() => calls.some((c) => c.method === 'PATCH'));
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.match(patch.url, /\/webhooks\/222222222222222222\/tok\/messages\/@original$/);
  assert.match(patch.body.content, /📸 2 photos added/);
  assert.match(patch.body.content, /waiver\.example\.com\/admin#\/games\//);
  assert.deepEqual(all('SELECT source, source_id FROM photos WHERE game_id = ? ORDER BY id', game).map((p) => [p.source, p.source_id]), [['discord', 'a1'], ['discord', 'a2']]);
  // Not a photo:
  const bad = await send(command('photo', [{ name: 'game', type: 3, value: String(game) }, { name: 'photo', type: 11, value: 'x' }], { resolved: { attachments: { x: { id: 'x', filename: 'notes.pdf', content_type: 'application/pdf', size: 10, url: 'https://cdn.discordapp.com/x.pdf' } } } }));
  assert.match(bad.data.data.content, /isn't a photo/);
});

test('/complete records the result, matches the game master, and can be refused by role', async () => {
  calls.length = 0;
  const r = await send(command('complete', [
    { name: 'game', type: 3, value: 'haunted 3:30' }, { name: 'escaped', type: 5, value: true },
    { name: 'time', type: 3, value: '48:12' }, { name: 'clues', type: 4, value: 2 },
  ]));
  assert.equal(r.data.type, 5);
  await waitFor(() => calls.some((c) => c.method === 'PATCH'));
  const g = get('SELECT * FROM games WHERE id = ?', game);
  assert.equal(g.status, 'completed');
  assert.equal(g.escaped, 1);
  assert.equal(g.escape_seconds, 2892);
  assert.equal(g.clues, 2);
  assert.equal(g.completed_by_name, 'Sam (Discord)');
  assert.equal(g.gamemaster_id, get(`SELECT id FROM gamemasters WHERE name = 'Sam'`).id); // matched by their Discord name
  assert.match(calls.find((c) => c.method === 'PATCH').body.content, /✅ \*\*Haunted Mansion 3:30 pm\*\* \(The Lockpicks\) escaped in 48:12/);
  // Already completed: refused.
  assert.match((await send(command('complete', [{ name: 'game', type: 3, value: String(game) }, { name: 'escaped', type: 5, value: false }]))).data.data.content, /already completed|couldn't find/);
  assert.match((await send(command('complete', [{ name: 'game', type: 3, value: 'vault 7pm' }, { name: 'escaped', type: 5, value: true }, { name: 'time', type: 3, value: 'soon' }]))).data.data.content, /48:12/);
  // Staff role only.
  saveSettings({ discord: { roleId: '444444444444444444' } });
  assert.match((await send(command('queue'))).data.data.content, /need the staff role/);
  assert.doesNotMatch((await send({ ...command('queue'), member: member('Sam', ['444444444444444444']) })).data.data.content, /staff role/);
  saveSettings({ discord: { roleId: '' } });
});

test('setup: adding the commands; bad credentials are refused', async () => {
  calls.length = 0;
  const r = await D.registerCommands();
  assert.deepEqual(r.commands, ['/photo', '/complete', '/queue']);
  const put = calls.find((c) => c.method === 'PUT');
  assert.match(put.url, /\/applications\/222222222222222222\/commands$/);
  assert.equal(put.headers.Authorization, 'Bot MTIz.Abcd.efghijklmnopqrstuvwxyz0123456789');
  assert.ok(put.body.find((c) => c.name === 'photo').options.some((o) => o.type === 11));
  assert.throws(() => D.saveDiscordCredentials({ publicKey: 'nope' }), /Public Key/);
  assert.throws(() => D.saveDiscordCredentials({ botToken: 'short' }), /bot token/);
  assert.ok(D.discordStatus().inviteUrl.includes('client_id=222222222222222222'));
});
