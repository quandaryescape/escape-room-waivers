// Discord routes.
//   discordHook  – POST /hooks/discord: Discord's Interactions Endpoint (signed requests)
//   discordAdmin – Setup → Discord (mounted in the admin API; admin only)

import { Router } from 'express';
import {
  discordStatus, saveDiscordCredentials, registerCommands, approvePendingGuild, disconnectDiscord,
  verifySignature, handleInteraction, followUp, connectEndpoint, checkConnection, markSeen,
} from '../services/discord.js';

export function discordHook(req, res) {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!verifySignature(raw, req.get('X-Signature-Ed25519'), req.get('X-Signature-Timestamp'))) {
    return res.status(401).send('invalid request signature');
  }
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).send('bad json'); }
  try { markSeen(); } catch { /* never block a reply on this */ }
  let out;
  try {
    out = handleInteraction(body);
  } catch (err) {
    console.error('discord:', err.message);
    out = { response: { type: 4, data: { content: `Something went wrong: ${String(err.message).slice(0, 150)}`, flags: 64 } } };
  }
  res.json(out.response);
  if (out.later) {
    setImmediate(async () => {
      let content;
      try { content = await out.later(); } catch (err) { content = `⚠️ ${String(err.message || err).slice(0, 300)}`; }
      await followUp(body, content);
    });
  }
}

export const discordAdmin = Router();

discordAdmin.get('/', (req, res) => res.json(discordStatus()));

discordAdmin.put('/credentials', (req, res) => {
  const b = req.body || {};
  saveDiscordCredentials({ appId: b.appId, publicKey: b.publicKey, botToken: b.botToken, roleId: b.roleId });
  res.json({ ok: true });
});

discordAdmin.post('/register', async (req, res) => res.json(await registerCommands()));
discordAdmin.post('/connect', async (req, res) => res.json({ endpoint: await connectEndpoint() }));
discordAdmin.get('/check', async (req, res) => res.json(await checkConnection()));
discordAdmin.post('/approve', (req, res) => { approvePendingGuild(); res.json({ ok: true }); });
discordAdmin.post('/disconnect', (req, res) => { disconnectDiscord(); res.json({ ok: true }); });
