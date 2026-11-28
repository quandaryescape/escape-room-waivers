// A game master's public tip page (/tip/<token>) and QR codes for it (emails use the PNG,
// the printable sign uses the SVG). ?app=venmo|cashapp|paypal makes a QR straight to that app.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import QRCode from 'qrcode';
import { gmByTipToken, tipLinks, tipPageUrl } from '../services/gamemasters.js';

const pub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
export const tipPublic = Router();

function target(req) {
  const gm = gmByTipToken(req.params.token);
  const links = tipLinks(gm);
  if (!gm || !links.length) return null;
  if (req.query.app) return links.find((l) => l.app === req.query.app)?.url || null;
  return tipPageUrl(gm.tip_token);
}

tipPublic.get('/tip/:token', (req, res) => res.sendFile(path.join(pub, 'tip.html')));
tipPublic.get('/tip/:token/qr.png', async (req, res) => {
  const url = target(req);
  if (!url) return res.status(404).end();
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
  res.send(await QRCode.toBuffer(url, { type: 'png', width: 360, margin: 1, errorCorrectionLevel: 'M' }));
});
tipPublic.get('/tip/:token/qr.svg', async (req, res) => {
  const url = target(req);
  if (!url) return res.status(404).end();
  res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' });
  res.send(await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }));
});
