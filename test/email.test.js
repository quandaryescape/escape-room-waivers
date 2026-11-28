import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-email-'));
process.env.ADMIN_PASSWORD = 'test-password-123';

const { seed } = await import('../src/seed.js');
const { getSettings, saveSettings } = await import('../src/settings.js');
const { encryptSecret, decryptSecret } = await import('../src/lib/security.js');
const { smtpConfig, mailConfigured, sendTestEmail } = await import('../src/lib/mail.js');
const { get } = await import('../src/db.js');

// A tiny SMTP server that accepts one message and remembers it.
const received = [];
let server, port;
before(async () => {
  seed();
  server = net.createServer((sock) => {
    let data = false, buf = '';
    const say = (s) => sock.write(`${s}\r\n`);
    say('220 test ESMTP');
    sock.on('data', (chunk) => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) {
          if (line === '.') { data = false; say('250 queued'); } else received.at(-1).body += `${line}\n`;
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') say('250 test');
        else if (cmd === 'MAIL') { received.push({ from: line, body: '' }); say('250 ok'); }
        else if (cmd === 'RCPT') { received.at(-1).to = line; say('250 ok'); }
        else if (cmd === 'DATA') { data = true; say('354 go'); }
        else if (cmd === 'QUIT') { say('221 bye'); sock.end(); }
        else if (cmd === 'RSET' || cmd === 'NOOP') say('250 ok');
        else say('502 no');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(() => server.close());

test('stored secrets are encrypted and come back intact', () => {
  const enc = encryptSecret('xkeysib-very-secret');
  assert.ok(enc.startsWith('v1:'));
  assert.ok(!enc.includes('very-secret'));
  assert.equal(decryptSecret(enc), 'xkeysib-very-secret');
  assert.equal(decryptSecret('v1:garbage:x:y'), '');
  assert.equal(decryptSecret(''), '');
});

test('email is off until a server and From address are set', () => {
  assert.equal(mailConfigured(), false);
  saveSettings({ email: { smtpHost: 'smtp-relay.brevo.com', smtpUser: 'u', smtpPassEnc: encryptSecret('p') } });
  assert.equal(mailConfigured(), false); // no From yet
  saveSettings({ email: { fromAddress: 'waivers@example.com' } });
  assert.equal(mailConfigured(), true);
  const c = smtpConfig();
  assert.equal(c.source, 'admin');
  assert.equal(c.pass, 'p');
  assert.ok(!JSON.stringify(getSettings()).includes('"p"'));
});

test('test email goes out through the configured server and is logged', async () => {
  saveSettings({ email: { smtpHost: '127.0.0.1', smtpPort: port, smtpSecure: false, smtpUser: '', smtpPassEnc: '', fromAddress: 'waivers@example.com', fromName: 'Example Test' } });
  const r = await sendTestEmail('owner@example.com');
  assert.equal(r.ok, true, r.error);
  assert.equal(received.length, 1);
  assert.match(received[0].from, /waivers@example\.com/);
  assert.match(received[0].to, /owner@example\.com/);
  assert.match(received[0].body, /sending works/);
  assert.match(received[0].body, /Subject: Waiver system test email/);
  assert.equal(get(`SELECT status FROM email_log WHERE kind = 'test' ORDER BY id DESC`).status, 'sent');
});

test('a wrong server gives a helpful message', async () => {
  saveSettings({ email: { smtpHost: '127.0.0.1', smtpPort: 1 } });
  const r = await sendTestEmail('owner@example.com');
  assert.equal(r.ok, false);
  assert.match(r.error, /connect|port/i);
});
