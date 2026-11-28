// Incoming booking webhooks. The secret token is part of the URL because Resova's webhook
// settings only take a URL.
//   POST /hooks/resova/<token>    Resova webhook (transaction.created, booking.update, booking.cancelled...)
//   POST /hooks/bookings/<token>  any other booking system or Make.com. Flat JSON works, e.g.
//     { "room": "Haunted Mansion", "date": "2026-12-05", "time": "15:30", "name": "Pat Smith",
//       "email": "pat@example.com", "phone": "...", "players": 6, "ref": "A123", "status": "confirmed" }

import crypto from 'node:crypto';
import express, { Router } from 'express';
import { rateLimit } from '../lib/security.js';
import { ingestWebhook, webhookToken } from '../services/bookings.js';

export const hooks = Router();

hooks.use(express.urlencoded({ extended: true, limit: '1mb' }));

function guard(req, res, next) {
  const a = Buffer.from(String(req.params.token || '')), b = Buffer.from(webhookToken());
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(404).json({ error: 'Not found.' });
  next();
}

const limit = rateLimit({ windowMs: 60_000, max: 120 });

for (const [path, source] of [['/hooks/resova/:token', 'resova'], ['/hooks/bookings/:token', 'webhook']]) {
  hooks.post(path, limit, guard, (req, res) => {
    let body = req.body;
    // Some systems send JSON as a form field.
    if (body && typeof body.payload === 'string') { try { body = JSON.parse(body.payload); } catch { /* keep as is */ } }
    const result = ingestWebhook(body || {}, source);
    res.json({ ok: true, ...result });
  });
}
