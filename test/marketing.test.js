// Email marketing: audiences, rendering, paced sending, automations, tracking and unsubscribes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-mkt-'));
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';
process.env.TZ = 'America/New_York';

const express = (await import('express')).default;
const { seed } = await import('../src/seed.js');
const { saveSettings } = await import('../src/settings.js');
const { get, run, all } = await import('../src/db.js');
const M = await import('../src/services/marketing.js');
const { marketingPublic } = await import('../src/routes/marketing.js');
const { upsertAdult } = await import('../src/services/customers.js');
const { todayYmd, addDays } = await import('../src/lib/time.js');

// Fake SMTP server. Addresses containing "bounce" are refused at RCPT.
const received = [];
let smtp, web, base;
before(async () => {
  seed();
  smtp = net.createServer((sock) => {
    let data = false, buf = '';
    const say = (s) => sock.write(`${s}\r\n`);
    say('220 test ESMTP');
    sock.on('data', (chunk) => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (line === '.') { data = false; say('250 queued'); } else received.at(-1).body += `${line}\n`; continue; }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') say('250 test');
        else if (cmd === 'MAIL') { received.push({ body: '' }); say('250 ok'); }
        else if (cmd === 'RCPT') { if (/bounce/.test(line)) { received.pop(); say('550 5.1.1 Recipient address rejected: user unknown'); } else { received.at(-1).to = line; say('250 ok'); } }
        else if (cmd === 'DATA') { data = true; say('354 go'); }
        else if (cmd === 'QUIT') { say('221 bye'); sock.end(); }
        else say('250 ok');
      }
    });
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  saveSettings({
    email: { smtpHost: '127.0.0.1', smtpPort: smtp.address().port, smtpSecure: false, smtpUser: '', smtpPassEnc: '', fromAddress: 'hello@example.com' },
    business: { address: '123 Main St, Springfield, ST 12345' },
    marketing: { startHour: 0, endHour: 24, perMinute: 50, dailyLimit: 300, reserve: 60 },
  });
  const app = express();
  app.use(marketingPublic);
  web = app.listen(0, '127.0.0.1');
  await new Promise((r) => web.once('listening', r));
  base = `http://127.0.0.1:${web.address().port}`;
});
after(() => { smtp.close(); web.close(); });

const today = todayYmd();
function person(first, email, extra = {}) {
  const id = upsertAdult({ first_name: first, last_name: 'Test', email, marketing_opt_in: 1, ...extra });
  return id;
}

test('audience: only opted-in adults, deduped by email, with filters', () => {
  const ann = person('Ann', 'ann@example.com', { birthdate: '1990-03-04' });
  person('Ann2', 'ANN@example.com');                                   // same address: counted once
  person('Ben', 'ben@example.com', { birthdate: '2001-06-01' });
  person('Cy', 'cy@example.com', { marketing_opt_in: 0 });             // didn't opt in
  run(`INSERT INTO customers (first_name, last_name, email, is_minor, marketing_opt_in) VALUES ('Kid', 'Test', 'kid@example.com', 1, 1)`);
  const old = person('Old', 'old@example.com');
  run('UPDATE customers SET prior_games = 3, prior_last_game = ?, created_at = ? WHERE id = ?', addDays(today, -400), '2020-01-01T00:00:00Z', old);
  run(`INSERT INTO past_rooms (customer_id, room_id, result) VALUES (?, 1, 'escaped')`, old);

  assert.equal(M.audienceSummary({}).count, 3); // Ann (once, though two records share the address), Ben, Old; not Cy or Kid
  assert.equal(M.audienceList({}).filter((p) => p.email.toLowerCase() === 'ann@example.com').length, 1);
  assert.equal(M.audienceList({}).find((p) => p.email.toLowerCase() === 'ann@example.com').id, ann); // oldest record wins
  assert.deepEqual(M.audienceList({ lastVisit: 'notWithin', months: 6 }).map((p) => p.first_name), ['Old']);
  assert.ok(!M.audienceList({ lastVisit: 'within', months: 6 }).some((p) => p.first_name === 'Old'));
  assert.deepEqual(M.audienceList({ played: [1] }).map((p) => p.first_name), ['Old']);
  assert.ok(!M.audienceList({ notPlayed: [1] }).some((p) => p.first_name === 'Old'));
  assert.deepEqual(M.audienceList({ visits: 'repeat' }).map((p) => p.first_name), ['Old']);
  assert.deepEqual(M.audienceList({ ageMin: 30 }).map((p) => p.first_name), ['Ann']);
  assert.deepEqual(M.audienceList({ ageMax: 29 }).map((p) => p.first_name), ['Ben']);
  assert.deepEqual(M.audienceList({ birthdayMonth: 3 }).map((p) => p.first_name), ['Ann']);
  assert.deepEqual(M.audienceList({ source: 'imported' }).map((p) => p.first_name), ['Old']);
  // Junk filters are ignored rather than breaking the query.
  assert.equal(M.normalizeAudience({ months: 'DROP TABLE', played: ['1; --', 2] }).months, 6);
  assert.deepEqual(M.normalizeAudience({ played: ['x', 2, 2] }).played, [2]);
});

test('rendering: merge tags, formatting, escaping, footer and unsubscribe headers', () => {
  assert.equal(M.merge('Hi {{first_name|there}}!', { first_name: '' }), 'Hi there!');
  assert.equal(M.merge('Hi {{first_name}} {{nope}}', { first_name: 'Pat' }), 'Hi Pat {{nope}}');
  const html = M.formatBody('**Big** news <script>\n\n- a\n- b\n\n[button: Book](https://book.example.com/x?a=1&b=2)\n\n[site](javascript:alert(1))');
  assert.match(html, /<strong>Big<\/strong> news &lt;script&gt;/);
  assert.match(html, /<ul[^>]*><li[^>]*>a<\/li><li[^>]*>b<\/li><\/ul>/);
  assert.match(html, /href="https:\/\/book\.example\.com\/x\?a=1&amp;b=2"/);
  assert.ok(!html.includes('href="javascript'));

  const id = M.createCampaign('campaign');
  const c = M.readCampaign(id);
  const r = M.renderEmail({ ...c, subject: 'Hey {{first_name}}', blocks: [{ type: 'heading', text: 'Hi {{first_name}}' }, { type: 'text', text: 'See [our rooms](https://rooms.example.com)' }] }, { recipient: { first_name: '<Pat>' }, token: 'tok_abcdefghijkl' });
  assert.equal(r.subject, 'Hey <Pat>');
  assert.match(r.html, /&lt;Pat&gt;/);
  assert.match(r.html, /123 Main St, Springfield/);
  assert.match(r.html, /https:\/\/waiver\.example\.com\/u\/tok_abcdefghijkl/);
  assert.match(r.html, /\/m\/c\/tok_abcdefghijkl\?u=https%3A%2F%2Frooms\.example\.com&amp;s=/); // tracked link
  assert.match(r.html, /\/m\/o\/tok_abcdefghijkl\.gif/);
  assert.equal(r.headers['List-Unsubscribe'], '<https://waiver.example.com/u/tok_abcdefghijkl>');
  assert.equal(r.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.match(r.text, /Unsubscribe: https:\/\/waiver\.example\.com\/u\/tok_abcdefghijkl/);
  // Previews and tests have no tracking.
  assert.ok(!M.renderEmail(c, { preview: true }).html.includes('/m/o/'));
});

test('campaign: queue, paced sending, bounces, finishing', async () => {
  person('Bounce', 'bounce@example.com');
  const id = M.createCampaign('campaign');
  run(`UPDATE campaigns SET subject = 'Hello {{first_name}}' WHERE id = ?`, id);
  const queued = M.queueCampaign(id);
  assert.equal(queued, 4);
  assert.equal(M.queueCampaign(id), 4); // queuing again adds no duplicates
  assert.equal(get('SELECT COUNT(*) AS n FROM campaign_sends WHERE campaign_id = ?', id).n, 4);

  // Pacing: 2 a minute.
  saveSettings({ marketing: { perMinute: 2 } });
  received.length = 0;
  assert.equal(await M.sendBatch(), 2);
  assert.equal(received.length, 2);
  assert.match(received[0].body, /Subject: Hello Ann/);
  assert.match(received[0].body, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);

  // Outside the sending window nothing goes.
  saveSettings({ marketing: { startHour: 0, endHour: 1, perMinute: 50 } });
  const late = new Date(); late.setUTCHours(18); // midday local time, outside 0-1
  assert.equal(await M.sendBatch(late), 0);
  saveSettings({ marketing: { startHour: 0, endHour: 24 } });

  await M.sendBatch();
  const st = M.campaignStats(id);
  assert.equal(st.sent, 3);
  assert.equal(st.failed, 1); // bounce@ refused
  assert.ok(get(`SELECT email_bounced_at FROM customers WHERE email = 'bounce@example.com'`).email_bounced_at);
  assert.equal(get('SELECT status FROM campaigns WHERE id = ?', id).status, 'sent');
  assert.equal(M.audienceSummary({}).count, 3); // bounced address left out from now on
});

test('daily limit: marketing stops at the limit minus what is kept back', async () => {
  saveSettings({ marketing: { dailyLimit: 9, reserve: 4 } }); // 3 sent already (the bounce wasn't "sent")
  const id = M.createCampaign('campaign');
  assert.equal(M.queueCampaign(id), 3);
  assert.equal(await M.sendBatch(), 2);
  assert.equal(M.sentLast24h(), 5); // 9 - 4 kept back
  assert.equal(M.sendingState().marketingBudget, 0);
  assert.equal(await M.sendBatch(), 0);
  assert.equal(get('SELECT status FROM campaigns WHERE id = ?', id).status, 'sending'); // carries on later
  saveSettings({ marketing: { dailyLimit: 300, reserve: 60 } });
  await M.sendBatch();
  assert.equal(get('SELECT status FROM campaigns WHERE id = ?', id).status, 'sent');
});

test('tracking: opens, signed click redirects, no open redirect', async () => {
  const s = get(`SELECT * FROM campaign_sends WHERE status = 'sent' ORDER BY id LIMIT 1`);
  const gif = await fetch(`${base}/m/o/${s.token}.gif`);
  assert.equal(gif.headers.get('content-type'), 'image/gif');
  assert.ok(get('SELECT opened_at FROM campaign_sends WHERE id = ?', s.id).opened_at);

  const url = 'https://rooms.example.com/book';
  const good = await fetch(M.clickUrl(s.token, url).replace('https://waiver.example.com', base), { redirect: 'manual' });
  assert.equal(good.status, 302);
  assert.equal(good.headers.get('location'), url);
  assert.equal(get('SELECT clicks FROM campaign_sends WHERE id = ?', s.id).clicks, 1);

  const evil = await fetch(`${base}/m/c/${s.token}?u=${encodeURIComponent('https://evil.example.com')}&s=forged`, { redirect: 'manual' });
  assert.equal(evil.status, 302);
  assert.notEqual(evil.headers.get('location'), 'https://evil.example.com');
  assert.equal(get('SELECT clicks FROM campaign_sends WHERE id = ?', s.id).clicks, 1);
});

test('unsubscribe: page, button, one-click, resubscribe, and queued emails are dropped', async () => {
  const s = get(`SELECT * FROM campaign_sends WHERE email = 'ben@example.com' AND status = 'sent' LIMIT 1`);
  const pageRes = await fetch(`${base}/u/${s.token}`);
  const page = await pageRes.text();
  assert.match(page, /Unsubscribe\?/);
  assert.ok(!page.includes('ben@example.com')); // address is masked
  assert.equal(get(`SELECT marketing_opt_in FROM customers WHERE email = 'ben@example.com'`).marketing_opt_in, 1); // just viewing doesn't unsubscribe

  // Something queued for Ben is dropped when he unsubscribes.
  const id = M.createCampaign('campaign');
  M.queueCampaign(id);
  run(`UPDATE campaigns SET status = 'paused' WHERE id = ?`, id);

  const one = await fetch(`${base}/u/${s.token}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
  assert.equal(one.status, 200);
  const ben = get(`SELECT * FROM customers WHERE email = 'ben@example.com'`);
  assert.equal(ben.marketing_opt_in, 0);
  assert.ok(ben.unsubscribed_at);
  assert.equal(get(`SELECT status FROM campaign_sends WHERE campaign_id = ? AND email = 'ben@example.com'`, id).status, 'skipped');
  assert.equal(M.campaignStats(get('SELECT campaign_id FROM campaign_sends WHERE id = ?', s.id).campaign_id).unsubscribed, 1);
  assert.match(await (await fetch(`${base}/u/${s.token}`)).text(), /You're unsubscribed/);

  // Ticking "send me emails" again on a waiver is fresh consent.
  upsertAdult({ first_name: 'Ben', last_name: 'Test', email: 'ben@example.com', marketing_opt_in: 1 });
  assert.equal(get(`SELECT unsubscribed_at FROM customers WHERE email = 'ben@example.com'`).unsubscribed_at, null);

  await fetch(`${base}/u/${s.token}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: '' });
  assert.ok(get(`SELECT unsubscribed_at FROM customers WHERE email = 'ben@example.com'`).unsubscribed_at);
  const re = await fetch(`${base}/u/${s.token}/resubscribe`, { method: 'POST' });
  assert.match(await re.text(), /back on the list/);
  assert.equal(get(`SELECT marketing_opt_in FROM customers WHERE email = 'ben@example.com'`).marketing_opt_in, 1);

  assert.equal((await fetch(`${base}/u/not-a-real-token-123`)).status, 404);
});

test('automations: birthday (days before, once a year) and win-back (once per lapse)', async () => {
  M.ensureAutomations();
  const bday = get(`SELECT id FROM campaigns WHERE kind = 'birthday'`).id;
  const wb = get(`SELECT id FROM campaigns WHERE kind = 'winback'`).id;
  run(`UPDATE campaigns SET status = 'active', options = '{"daysBefore":3}' WHERE id = ?`, bday);
  run(`UPDATE campaigns SET status = 'active', options = '{"months":6}' WHERE id = ?`, wb);
  const in3 = addDays(today, 3);
  person('Bday', 'bday@example.com', { birthdate: `1985${in3.slice(4)}` });
  const lapsed = person('Lapsed', 'lapsed@example.com');
  run('UPDATE customers SET prior_games = 1, prior_last_game = ? WHERE id = ?', addDays(M.addMonths(today, -6), -2), lapsed);

  const n = M.runAutomations(new Date(), { force: true });
  assert.ok(n >= 2);
  assert.equal(get(`SELECT COUNT(*) AS n FROM campaign_sends WHERE campaign_id = ? AND email = 'bday@example.com'`, bday).n, 1);
  assert.equal(get(`SELECT COUNT(*) AS n FROM campaign_sends WHERE campaign_id = ? AND email = 'lapsed@example.com'`, wb).n, 1);
  assert.equal(get(`SELECT COUNT(*) AS n FROM campaign_sends WHERE campaign_id = ? AND email = 'old@example.com'`, wb).n, 0); // lapsed long ago: a campaign's job
  assert.equal(M.runAutomations(new Date(), { force: true }), 0); // no duplicates

  received.length = 0;
  await M.sendBatch();
  assert.ok(received.some((r) => /bday@example\.com/.test(r.to)));
  assert.equal(get(`SELECT status FROM campaigns WHERE id = ?`, bday).status, 'active'); // automations keep going

  // Once a day only (without force), and not before the sending window opens.
  saveSettings({ marketing: { startHour: 0 } });
  run(`DELETE FROM settings WHERE key = 'marketing_auto_day'`);
  M.runAutomations(new Date());
  assert.equal(get(`SELECT value FROM settings WHERE key = 'marketing_auto_day'`).value, JSON.stringify(today));
});

test('scheduled campaigns start on time', async () => {
  const id = M.createCampaign('campaign');
  run(`UPDATE campaigns SET status = 'scheduled', scheduled_at = ? WHERE id = ?`, new Date(Date.now() + 3600e3).toISOString(), id);
  await M.marketingTick();
  assert.equal(get('SELECT status FROM campaigns WHERE id = ?', id).status, 'scheduled');
  await M.marketingTick(new Date(Date.now() + 2 * 3600e3));
  assert.notEqual(get('SELECT status FROM campaigns WHERE id = ?', id).status, 'scheduled');
});
