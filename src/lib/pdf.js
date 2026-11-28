// Builds the signed-waiver PDF: who signed, for which game, every answer, the exact waiver text,
// the signature image and an audit block (time, IP, device, waiver version + hash).

import fs from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const PAGE_W = 612, PAGE_H = 792, MARGIN = 54;
const GREY = rgb(0.4, 0.4, 0.4), BLACK = rgb(0.1, 0.1, 0.1), LINE = rgb(0.8, 0.8, 0.8);

class Writer {
  constructor(doc, regular, bold) {
    this.doc = doc;
    this.regular = regular;
    this.bold = bold;
    this.safeCache = new Map();
    this.newPage();
  }

  newPage() {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.y = PAGE_H - MARGIN;
  }

  ensure(h) {
    if (this.y - h < MARGIN + 14) this.newPage();
  }

  // Standard PDF fonts only cover Windows-1252; swap anything else (emoji etc.) for "?".
  safe(font, s) {
    let out = '';
    for (const ch of String(s ?? '').replace(/\t/g, ' ')) {
      const key = ch;
      if (!this.safeCache.has(key)) {
        let ok = true;
        try { font.encodeText(ch); } catch { ok = false; }
        this.safeCache.set(key, ok);
      }
      out += this.safeCache.get(key) ? ch : '?';
    }
    return out;
  }

  wrap(text, font, size, width) {
    const lines = [];
    for (const para of String(text).split('\n')) {
      let line = '';
      for (const word of para.split(/ +/)) {
        const tryLine = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(tryLine, size) <= width) { line = tryLine; continue; }
        if (line) lines.push(line);
        // Break words longer than a line.
        let w = word;
        while (font.widthOfTextAtSize(w, size) > width) {
          let i = w.length - 1;
          while (i > 1 && font.widthOfTextAtSize(w.slice(0, i), size) > width) i--;
          lines.push(w.slice(0, i));
          w = w.slice(i);
        }
        line = w;
      }
      lines.push(line);
    }
    return lines;
  }

  text(str, { size = 10, bold = false, color = BLACK, indent = 0, after = 4 } = {}) {
    const font = bold ? this.bold : this.regular;
    const lh = size * 1.35;
    for (const line of this.wrap(this.safe(font, str), font, size, PAGE_W - MARGIN * 2 - indent)) {
      this.ensure(lh);
      this.page.drawText(line, { x: MARGIN + indent, y: this.y - size, size, font, color });
      this.y -= lh;
    }
    this.y -= after;
  }

  kv(label, value, { size = 10 } = {}) {
    const lbl = this.safe(this.bold, `${label}: `);
    const lw = this.bold.widthOfTextAtSize(lbl, size);
    // Long labels (full questions): label on its own line, answer underneath.
    if (lw > (PAGE_W - MARGIN * 2) * 0.45) {
      this.text(`${label}`, { size, bold: true, after: 0 });
      this.text(value || '-', { size, indent: 12, after: 2 });
      return;
    }
    const lines = this.wrap(this.safe(this.regular, value || '-'), this.regular, size, PAGE_W - MARGIN * 2 - lw);
    const lh = size * 1.35;
    lines.forEach((line, i) => {
      this.ensure(lh);
      if (i === 0) this.page.drawText(lbl, { x: MARGIN, y: this.y - size, size, font: this.bold, color: BLACK });
      this.page.drawText(line, { x: MARGIN + lw, y: this.y - size, size, font: this.regular, color: BLACK });
      this.y -= lh;
    });
    this.y -= 2;
  }

  heading(str) {
    this.ensure(40);
    this.y -= 8;
    this.text(str, { size: 12, bold: true, after: 2 });
    this.hr();
  }

  hr() {
    this.page.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: PAGE_W - MARGIN, y: this.y }, thickness: 0.75, color: LINE });
    this.y -= 8;
  }
}

async function embedImage(doc, buf) {
  if (!buf) return null;
  try {
    if (buf[0] === 0x89 && buf[1] === 0x50) return await doc.embedPng(buf);
    if (buf[0] === 0xff && buf[1] === 0xd8) return await doc.embedJpg(buf);
  } catch { /* unsupported image: skip it */ }
  return null;
}

export async function buildWaiverPdf(r) {
  const doc = await PDFDocument.create();
  doc.setTitle(`${r.businessName} waiver - ${r.signer.first_name} ${r.signer.last_name}`);
  doc.setAuthor(r.businessName);
  doc.setCreationDate(new Date(r.signedAtIso));
  const w = new Writer(doc, await doc.embedFont(StandardFonts.Helvetica), await doc.embedFont(StandardFonts.HelveticaBold));

  // Header
  const logo = r.logoPath && fs.existsSync(r.logoPath) ? await embedImage(doc, fs.readFileSync(r.logoPath)) : null;
  if (logo) {
    const s = logo.scaleToFit(160, 50);
    w.page.drawImage(logo, { x: MARGIN, y: w.y - s.height, width: s.width, height: s.height });
    w.y -= s.height + 8;
  }
  w.text(r.businessName, { size: 16, bold: true, after: 0 });
  w.text('Waiver and Release of Liability', { size: 12, after: 2 });
  w.text(`Signed ${r.signedAtLocal}   |   Record ${r.uid}`, { size: 9, color: GREY, after: 6 });
  w.hr();

  // Visit
  w.heading('Visit');
  if (r.game) {
    w.kv('Room', r.game.room);
    w.kv('Date', r.game.date);
    w.kv('Time', r.game.time);
  } else {
    w.kv('Game', 'Not chosen when signing (assigned by staff)');
  }

  // Signer and answers
  w.heading(r.minors.length ? 'Parent / guardian' : 'Participant');
  w.kv('Name', `${r.signer.first_name} ${r.signer.last_name}`);
  if (r.signer.email) w.kv('Email', r.signer.email);
  for (const a of r.answers) w.kv(a.label, a.value);

  if (r.minors.length) {
    w.heading(`Minors (${r.minors.length})`);
    r.minors.forEach((m, i) => w.kv(`Minor ${i + 1}`, `${m.first_name} ${m.last_name}${m.birthdate ? ` (born ${m.birthdate})` : ''}`));
    w.kv('Parent/guardian playing in this game', r.guardianPresent ? 'Yes' : 'No');
  }

  // Waiver text
  w.heading('Waiver');
  for (const para of r.version.body.split(/\n\s*\n/)) w.text(para.trim(), { size: 9, after: 6 });

  if (r.minors.length && r.version.guardian_text) {
    w.heading('Parent or guardian agreement');
    w.text(r.version.guardian_text, { size: 9, after: 6 });
  }

  w.heading('Electronic signature consent');
  if (r.version.esign_text) w.text(r.version.esign_text, { size: 9, after: 6 });
  w.text('[X] I AGREE TO THE TERMS PROVIDED AND CONSENT TO THE USE OF MY ELECTRONIC SIGNATURE', { size: 9, bold: true, after: 2 });
  if (r.emailCopy) w.text('[X] Send me a copy of this waiver by email', { size: 9, after: 2 });

  // Signature
  w.heading('Signature');
  const sig = await embedImage(doc, r.signaturePng);
  if (sig) {
    const s = sig.scaleToFit(260, 100);
    w.ensure(s.height + 40);
    w.page.drawImage(sig, { x: MARGIN, y: w.y - s.height, width: s.width, height: s.height });
    w.y -= s.height + 4;
    w.page.drawLine({ start: { x: MARGIN, y: w.y }, end: { x: MARGIN + 280, y: w.y }, thickness: 0.75, color: BLACK });
    w.y -= 6;
  }
  w.text(`Signed electronically by ${r.signer.first_name} ${r.signer.last_name} on ${r.signedAtLocal}`, { size: 9, after: 10 });

  // Audit
  w.heading('Record details');
  w.kv('Record ID', r.uid, { size: 8 });
  w.kv('Signed at (UTC)', r.signedAtIso, { size: 8 });
  w.kv('Waiver version', `#${r.version.id} (SHA-256 ${r.version.sha256})`, { size: 8 });
  w.kv('IP address', r.ip || '-', { size: 8 });
  w.kv('Device', (r.userAgent || '-').slice(0, 300), { size: 8 });
  if (r.returning) w.kv('Check-in', 'Returning customer (found by email + last name)', { size: 8 });

  // Footer on every page
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const t = w.safe(w.regular, `${r.businessName} waiver ${r.uid} - page ${i + 1} of ${pages.length}`);
    p.drawText(t, { x: MARGIN, y: MARGIN - 20, size: 7, font: w.regular, color: GREY });
  });

  return doc.save();
}
