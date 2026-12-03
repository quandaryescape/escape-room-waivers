import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { run } from '../db.js';
import { getSettings } from '../settings.js';
import { wordingFor, fill } from '../wording.js';
import { decryptSecret } from './security.js';
import { wrapEmail } from './email-layout.js';

// Where emails go out from: the settings saved in Setup → Email, or else the SMTP_* server settings.
export function smtpConfig() {
  const e = getSettings().email;
  if (e.smtpHost) {
    return {
      source: 'admin',
      host: e.smtpHost,
      port: Number(e.smtpPort) || 587,
      secure: Boolean(e.smtpSecure),
      user: e.smtpUser || '',
      pass: decryptSecret(e.smtpPassEnc),
      from: e.fromAddress || '',
    };
  }
  return { source: config.smtp.host ? 'server' : null, ...config.smtp };
}

export const friendlyError = (err) => friendlySmtpError(err);

export const mailConfigured = () => {
  if (config.testMode) return true;
  const c = smtpConfig();
  return Boolean(c.host && c.from);
};

let transport = null;
let transportKey = '';
function getTransport(c) {
  const key = JSON.stringify([c.host, c.port, c.secure, c.user, c.pass]);
  if (!transport || key !== transportKey) {
    transport = nodemailer.createTransport({
      host: c.host,
      port: c.port,
      secure: c.secure,
      auth: c.user ? { user: c.user, pass: c.pass } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
    });
    transportKey = key;
  }
  return transport;
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Sends (or logs as skipped) and records it in the customer's communication log.
export async function sendMail({ to, subject, text, html, attachments, headers, customerId = null, kind }) {
  const s = getSettings();
  if (config.testMode) {
    // Test system: do the work, skip the send (with a delay like a real mail server).
    await new Promise((r) => setTimeout(r, 120));
    run('INSERT INTO email_log (customer_id, kind, to_addr, subject, status, error) VALUES (?, ?, ?, ?, ?, ?)',
      customerId, kind, to, subject, 'skipped', 'Test mode: not sent');
    return { ok: true, testMode: true };
  }
  const c = smtpConfig();
  if (!c.host || !c.from) {
    run('INSERT INTO email_log (customer_id, kind, to_addr, subject, status, error) VALUES (?, ?, ?, ?, ?, ?)',
      customerId, kind, to, subject, 'skipped', 'Email sending is not set up (Setup → Email).');
    return { ok: false, skipped: true };
  }
  try {
    await getTransport(c).sendMail({
      from: { name: s.email.fromName || s.business.name, address: c.from },
      replyTo: s.email.replyTo || undefined,
      to, subject, text, html, attachments, headers,
    });
    run('INSERT INTO email_log (customer_id, kind, to_addr, subject, status) VALUES (?, ?, ?, ?, ?)', customerId, kind, to, subject, 'sent');
    return { ok: true };
  } catch (err) {
    run('INSERT INTO email_log (customer_id, kind, to_addr, subject, status, error) VALUES (?, ?, ?, ?, ?, ?)',
      customerId, kind, to, subject, 'failed', String(err.message).slice(0, 500));
    // recipient: the server refused this address (doesn't exist etc.), vs. a problem with the server/login.
    const recipient = err.command === 'RCPT TO' || (err.responseCode >= 550 && err.responseCode <= 553 && /recipient|mailbox|user unknown|does not exist|address rejected/i.test(err.message));
    return { ok: false, error: err.message, recipient };
  }
}

// For the "Send test email" button: checks the login first so the error is useful.
export async function sendTestEmail(to) {
  const c = smtpConfig();
  if (!c.host || !c.from) return { ok: false, error: 'Fill in the server and the From address first.' };
  try {
    await getTransport(c).verify();
  } catch (err) {
    return { ok: false, error: friendlySmtpError(err) };
  }
  const business = getSettings().business.name;
  const r = await sendMail({
    to,
    subject: `Waiver system test email (${business})`,
    text: `This is a test from your waiver system. If you're reading this, email sending works.\n\n${business}`,
    html: wrapEmail({ content: `<p style="margin:0 0 14px">This is a test from your waiver system. If you're reading this, email sending works.</p>` }),
    kind: 'test',
  });
  return r.ok ? r : { ok: false, error: friendlySmtpError({ message: r.error }) };
}

function friendlySmtpError(err) {
  const m = String(err?.message || err);
  if (/Invalid login|535|authentication failed|Username and Password not accepted/i.test(m)) {
    const brevo = /brevo|sendinblue/i.test(smtpConfig().host);
    return brevo
      ? 'Brevo rejected the login. Check: (1) Brevo blocks unknown servers, so add this server\'s IP address under Brevo → Settings → Security → Authorized IPs; '
        + '(2) the username is the "Login" from SMTP & API → SMTP (like 1a2b3c001@smtp-brevo.com); (3) the password is an SMTP key (xsmtpsib-…), not an API key.'
      : `The username or password was rejected. (${m.slice(0, 120)})`;
  }
  if (/unauthori[sz]ed ip|ip address.*(not|un)authori|not allowed.*ip/i.test(m)) {
    return 'The email service is blocking this server\'s IP address. In Brevo add it under Settings → Security → Authorized IPs.';
  }
  if (/not yet activated|account.*(suspended|blocked)/i.test(m)) return `The email service says the account isn't allowed to send yet: ${m.slice(0, 160)}`;
  if (/ENOTFOUND|EAI_AGAIN/i.test(m)) return 'That server name could not be found. Check the SMTP server.';
  if (/ETIMEDOUT|ECONNREFUSED|timeout/i.test(m)) return 'Could not connect to the server. Check the server name and port (587 is usual).';
  if (/wrong version number|SSL routines/i.test(m)) return 'Security setting mismatch: use port 587 with "STARTTLS", or port 465 with "SSL".';
  if (/sender|from address|not verified|not authorized/i.test(m)) return `The From address isn't allowed by the email service; add/verify it there first. (${m.slice(0, 120)})`;
  return m.slice(0, 300);
}

export function sendWaiverCopy({ to, customerId, firstName, pdf, uid }) {
  const { subject, text, html } = waiverCopyEmail(firstName);
  return sendMail({
    to, subject, text, html, customerId, kind: 'waiver_copy',
    attachments: [{ filename: `waiver-${uid}.pdf`, content: Buffer.from(pdf), contentType: 'application/pdf' }],
  });
}

// The signed-waiver email, worded in Setup → Wording.
export function waiverCopyEmail(firstName, s = getSettings()) {
  const business = s.business.name;
  const w = wordingFor('emails', s);
  const vars = { business, name: firstName };
  const subject = fill(w.copySubject, vars);
  const [greeting, message, signoff] = [w.copyGreeting, w.copyMessage, w.copySignoff].map((t) => fill(t, vars));
  const text = `${greeting}\n\n${message}\n\n${signoff}\n${business}\n${s.business.website || ''}`;
  const html = wrapEmail({ title: subject, content: `<p style="margin:0 0 14px">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px;white-space:pre-line">${escapeHtml(message)}</p>
    <p style="margin:0 0 6px">${escapeHtml(signoff)}<br>${escapeHtml(business)}</p>` });
  return { subject, text, html };
}
