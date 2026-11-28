// Privacy policy and terms (/privacy, /terms): HTML templates filled in with the business's own
// name, address and contact email from the settings. Have them reviewed for your business.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { getSettings } from '../settings.js';

const pub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const host = (u) => String(u || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');

export function renderLegal(file) {
  const s = getSettings();
  const address = String(s.business.address || '').replace(/\s*\n\s*/g, ', ').trim();
  const email = s.email.replyTo || s.email.fromAddress || config.smtp.from || '';
  const vars = {
    business: esc(s.business.name),
    siteUrl: esc(config.baseUrl),
    siteHost: esc(host(config.baseUrl)),
    website: esc(s.business.website || config.baseUrl),
    websiteHost: esc(host(s.business.website || config.baseUrl)),
    email: esc(email || '(contact email not set)'),
    addressSentence: address ? `Our business is located at ${esc(address)}.` : '',
    addressLine: address ? `, ${esc(address)}` : '',
  };
  return fs.readFileSync(path.join(pub, file), 'utf8').replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

export const legalPage = (file) => (req, res) => res.type('html').send(renderLegal(file));
