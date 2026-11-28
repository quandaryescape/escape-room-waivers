// Browser-tab and home-screen icons + the web app manifest (Setup → Personalization).
import { Router } from 'express';
import { iconPng, webManifest } from '../lib/icons.js';

export const brandPublic = Router();

const send = (size, opts) => async (req, res) => {
  try {
    const png = await iconPng(size, opts);
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=300' });
    res.send(png);
  } catch (err) {
    console.error('icon:', err.message);
    res.status(404).end();
  }
};

brandPublic.get(['/favicon.ico', '/favicon.png'], send(64));
brandPublic.get('/apple-touch-icon.png', send(180, { solid: true }));
brandPublic.get('/icon-192.png', send(192, { solid: true }));
brandPublic.get('/icon-512.png', send(512, { solid: true }));
brandPublic.get('/manifest.webmanifest', (req, res) => {
  res.set({ 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=300' });
  res.send(JSON.stringify(webManifest()));
});
