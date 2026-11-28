// Discord bot for staff: slash commands that arrive at /hooks/discord over HTTPS (Discord's
// "Interactions Endpoint"), so there's no extra program to keep running.
//
//   /photo game:<pick> photo:<image> [photo2..4]   add team photos to a game
//   /complete game:<pick> escaped:<yes/no> [time] [clues] [gm] [photo]   record the result (sends results)
//   /queue                                          today's games still to complete
//
// Security: every request is signed by Discord (Ed25519, checked against the app's public key);
// only an approved Discord server can use it, optionally only people with one role.

import crypto from 'node:crypto';
import { all, get, run, nowIso } from '../db.js';
import { config } from '../config.js';
import { getSettings, saveSettings } from '../settings.js';
import { encryptSecret, decryptSecret } from '../lib/security.js';
import { todayYmd, addDays, fmtTime, nowHm } from '../lib/time.js';
import { GAME_LIST_SQL, addGamePhoto } from './games.js';
import { completeGame, phaseOf, OPEN } from './queue.js';

const API = 'https://discord.com/api/v10';
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const EPHEMERAL = 64;
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

// ---------- setup ----------

export function discordStatus(s = getSettings().discord) {
  return {
    appId: s.appId, publicKeySet: Boolean(s.publicKey), botTokenSet: Boolean(s.botTokenEnc), roleId: s.roleId || '',
    guildId: s.guildId, guildName: s.guildName, pendingGuildId: s.pendingGuildId, pendingGuildName: s.pendingGuildName,
    commandsRegisteredAt: s.commandsRegisteredAt, endpoint: `${config.baseUrl.replace(/\/$/, '')}/hooks/discord`,
    inviteUrl: s.appId ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(s.appId)}&scope=applications.commands%20bot&permissions=0` : null,
    ready: Boolean(s.appId && s.publicKey),
  };
}

export function saveDiscordCredentials({ appId, publicKey, botToken, roleId }) {
  const patch = {};
  if (appId !== undefined) {
    if (appId && !/^\d{15,25}$/.test(String(appId).trim())) throw bad('The Application ID is the long number on the app\'s General Information page.');
    patch.appId = String(appId).trim();
  }
  if (publicKey !== undefined) {
    if (publicKey && !/^[0-9a-f]{64}$/i.test(String(publicKey).trim())) throw bad('The Public Key is a 64-character code on the General Information page.');
    patch.publicKey = String(publicKey).trim().toLowerCase();
  }
  if (botToken) {
    if (!/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(String(botToken).trim())) throw bad('That doesn\'t look like a bot token (Bot page → Reset Token → Copy).');
    patch.botTokenEnc = encryptSecret(String(botToken).trim());
  }
  if (roleId !== undefined) {
    if (roleId && !/^\d{15,25}$/.test(String(roleId).trim())) throw bad('A role ID is a long number (in Discord, right-click the role → Copy Role ID).');
    patch.roleId = String(roleId).trim();
  }
  saveSettings({ discord: patch });
}

export const COMMANDS = [
  {
    name: 'photo', description: 'Add team photos to a game', dm_permission: false,
    options: [
      { type: 3, name: 'game', description: 'Room and time: start typing, e.g. "left 3:30"', required: true, autocomplete: true },
      { type: 11, name: 'photo', description: 'Team photo', required: true },
      { type: 11, name: 'photo2', description: 'Another photo', required: false },
      { type: 11, name: 'photo3', description: 'Another photo', required: false },
      { type: 11, name: 'photo4', description: 'Another photo', required: false },
    ],
  },
  {
    name: 'complete', description: 'Record how a game went (sends the team their results)', dm_permission: false,
    options: [
      { type: 3, name: 'game', description: 'Room and time: start typing, e.g. "lab 7pm"', required: true, autocomplete: true },
      { type: 5, name: 'escaped', description: 'Did they escape?', required: true },
      { type: 3, name: 'time', description: 'Escape time, like 48:12', required: false },
      { type: 4, name: 'clues', description: 'Clues used', required: false, min_value: 0, max_value: 30 },
      { type: 3, name: 'gm', description: 'Game master', required: false, autocomplete: true },
      { type: 11, name: 'photo', description: 'Team photo (optional)', required: false },
    ],
  },
  { name: 'queue', description: 'Today\'s games that still need completing', dm_permission: false },
];

export async function registerCommands() {
  const s = getSettings().discord;
  if (!s.appId || !s.botTokenEnc) throw bad('Save the Application ID and bot token first.');
  const res = await fetch(`${API}/applications/${s.appId}/commands`, {
    method: 'PUT',
    headers: { Authorization: `Bot ${decryptSecret(s.botTokenEnc)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(COMMANDS),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw bad(res.status === 401 ? 'Discord rejected the bot token. Copy a fresh one from the Bot page.' : `Discord said ${res.status}: ${t.slice(0, 200)}`);
  }
  saveSettings({ discord: { commandsRegisteredAt: nowIso() } });
  return { commands: COMMANDS.map((c) => `/${c.name}`) };
}

export function approvePendingGuild() {
  const s = getSettings().discord;
  if (!s.pendingGuildId) throw bad('No server is waiting. Use a command in your Discord server first.');
  saveSettings({ discord: { guildId: s.pendingGuildId, guildName: s.pendingGuildName, pendingGuildId: '', pendingGuildName: '' } });
}

export function disconnectDiscord() {
  saveSettings({ discord: { guildId: '', guildName: '', pendingGuildId: '', pendingGuildName: '' } });
}

// ---------- signature check ----------

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex'); // Ed25519 public key header

export function verifySignature(rawBody, signatureHex, timestamp, publicKeyHex = getSettings().discord.publicKey) {
  if (!publicKeyHex || !/^[0-9a-f]{128}$/i.test(String(signatureHex || '')) || !timestamp) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 600) return false; // stale or replayed
  try {
    const key = crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(publicKeyHex, 'hex')]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.concat([Buffer.from(String(timestamp)), Buffer.from(rawBody)]), key, Buffer.from(signatureHex, 'hex'));
  } catch {
    return false;
  }
}

// ---------- finding games ----------

const toMin = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };

// Games staff might mean: today's (open or completed, for photos) plus earlier ones still open.
function candidateGames({ openOnly = false } = {}) {
  const today = todayYmd();
  const rows = all(`${GAME_LIST_SQL} WHERE g.cancelled_at IS NULL AND (
      (g.date = ? ${openOnly ? "AND g.status = 'open'" : ''}) OR (g.status = 'open' AND g.date BETWEEN ? AND ?))
    ORDER BY g.date DESC, g.time`, today, addDays(today, -3), addDays(today, -1));
  const nowMin = toMin(nowHm());
  // Today's games nearest to now first (the one that just finished is the likely one).
  return rows.sort((a, b) => (a.date === b.date ? Math.abs(toMin(a.time) + 60 - nowMin) - Math.abs(toMin(b.time) + 60 - nowMin) : a.date < b.date ? 1 : -1));
}

function label(g) {
  const today = todayYmd();
  const day = g.date === today ? '' : ` (${g.date === addDays(today, -1) ? 'yesterday' : g.date.slice(5).replace('-', '/')})`;
  const who = g.team_name ? ` · ${g.team_name}` : g.booked_by ? ` · ${g.booked_by}` : '';
  const state = g.status === 'completed' ? ' · done' : ` · ${g.players} signed`;
  return `${g.room_name} ${fmtTime(g.time)}${day}${who}${state}`.slice(0, 100);
}

// Parses what someone typed ("left 3:30", "lab 7pm", "btd 1945") into a game.
export function matchGames(text, { openOnly = false } = {}) {
  const games = candidateGames({ openOnly });
  const q = String(text || '').toLowerCase().trim();
  if (!q) return games;
  const words = q.replace(/[^a-z0-9: ]/g, ' ').split(/\s+/).filter(Boolean);
  // A time in what they typed: 3:30, 330, 3pm, 15:30, 1945.
  let mins = null;
  const tm = /(\d{1,2})(?::?(\d{2}))?\s*(am|pm)?/.exec(q.replace(/(\d)\s+(am|pm)/, '$1$2'));
  if (tm && (tm[2] || tm[3] || Number(tm[1]) <= 12)) {
    let h = Number(tm[1]); const m = Number(tm[2] || 0);
    if (tm[3] === 'pm' && h < 12) h += 12;
    if (tm[3] === 'am' && h === 12) h = 0;
    if (h < 24 && m < 60) mins = h * 60 + m;
  }
  const roomWords = words.filter((w) => !/^\d|^(am|pm)$/.test(w));
  const initials = (name) => name.toLowerCase().split(/\s+/).map((x) => x[0]).join('');
  return games.filter((g) => {
    const name = String(g.room_name || '').toLowerCase();
    const team = String(g.team_name || g.booked_by || '').toLowerCase();
    const roomOk = roomWords.every((w) => name.includes(w) || initials(name).startsWith(w) || team.includes(w));
    if (!roomOk) return false;
    if (mins === null) return true;
    const t = toMin(g.time);
    return t === mins || (mins < 12 * 60 && t === mins + 12 * 60); // "3:30" means 3:30 pm too
  });
}

export function resolveGame(value, opts) {
  if (/^\d+$/.test(String(value)) && get('SELECT 1 FROM games WHERE id = ?', Number(value))) {
    return get(`${GAME_LIST_SQL} WHERE g.id = ?`, Number(value));
  }
  const m = matchGames(value, opts);
  return m.length === 1 ? m[0] : m.length ? { ambiguous: m.slice(0, 5) } : null;
}

// ---------- handling interactions ----------

const reply = (content, ephemeral = true) => ({ type: 4, data: { content, flags: ephemeral ? EPHEMERAL : 0, allowed_mentions: { parse: [] } } });
const opt = (data, name) => data.options?.find((o) => o.name === name)?.value;
const gameLink = (g) => `${config.baseUrl.replace(/\/$/, '')}/admin#/games/${g.id}`;
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function allowed(body) {
  const s = getSettings().discord;
  if (!body.guild_id) return { ok: false, msg: 'Use this in your staff Discord server.' };
  if (!s.guildId || s.guildId !== body.guild_id) {
    if (!s.guildId && s.pendingGuildId !== body.guild_id) saveSettings({ discord: { pendingGuildId: body.guild_id, pendingGuildName: String(body.guild?.name || body.guild_id).slice(0, 80) } });
    return { ok: false, msg: s.guildId ? 'This bot only works in its own Discord server.' : 'This server isn\'t approved yet. An admin can approve it in the waiver admin: Setup → Discord.' };
  }
  if (s.roleId && !(body.member?.roles || []).includes(s.roleId)) return { ok: false, msg: 'You need the staff role to use this.' };
  return { ok: true };
}

const who = (body) => String(body.member?.nick || body.member?.user?.global_name || body.member?.user?.username || 'Discord').slice(0, 40);

// Returns { response, later } — the immediate answer for Discord, and (optionally) work to do
// afterwards whose result replaces the "thinking..." message.
export function handleInteraction(body) {
  if (body.type === 1) return { response: { type: 1 } }; // Discord checking the endpoint

  if (body.type === 4) { // autocomplete
    if (!allowed(body).ok) return { response: { type: 8, data: { choices: [] } } };
    const focused = body.data.options?.find((o) => o.focused);
    if (focused?.name === 'gm') {
      const q = String(focused.value || '').toLowerCase();
      const gms = all('SELECT id, name FROM gamemasters WHERE active = 1 ORDER BY name').filter((g) => g.name.toLowerCase().includes(q));
      return { response: { type: 8, data: { choices: gms.slice(0, 25).map((g) => ({ name: g.name, value: String(g.id) })) } } };
    }
    const games = matchGames(focused?.value, { openOnly: body.data.name === 'complete' });
    return { response: { type: 8, data: { choices: games.slice(0, 25).map((g) => ({ name: label(g), value: String(g.id) })) } } };
  }

  if (body.type !== 2) return { response: reply('Sorry, I don\'t know that one.') };
  const gate = allowed(body);
  if (!gate.ok) return { response: reply(gate.msg) };
  const data = body.data;

  if (data.name === 'queue') {
    const today = todayYmd(), nowMin = toMin(nowHm());
    const games = all(`${GAME_LIST_SQL} WHERE ${OPEN} AND g.date <= ? ORDER BY g.date, g.time`, today);
    if (!games.length) return { response: reply('Nothing left to complete. 🎉') };
    const lines = games.slice(0, 20).map((g) => {
      const p = phaseOf(g, today, nowMin);
      const flag = p.phase === 'overdue' ? '🔴' : p.phase === 'ready' ? '🟡' : p.phase === 'playing' ? '🟣' : '⚪';
      return `${flag} ${label(g)}`;
    });
    return { response: reply(`**Still to complete (${games.length})**\n${lines.join('\n')}${games.length > 20 ? `\n...and ${games.length - 20} more` : ''}`) };
  }

  if (data.name === 'photo' || data.name === 'complete') {
    const g = resolveGame(opt(data, 'game'), { openOnly: data.name === 'complete' });
    if (!g) return { response: reply(`I couldn't find that game. Start typing the room or time and pick it from the list.`) };
    if (g.ambiguous) return { response: reply(`Which one?\n${g.ambiguous.map((x) => `• ${label(x)}`).join('\n')}\nPick it from the list as you type.`) };
    const photos = ['photo', 'photo2', 'photo3', 'photo4'].map((n) => opt(data, n)).filter(Boolean)
      .map((id) => data.resolved?.attachments?.[id]).filter(Boolean);
    for (const a of photos) {
      if (!/^image\//.test(a.content_type || '') && !/\.(jpe?g|png|webp|heic)$/i.test(a.filename || '')) return { response: reply(`"${a.filename}" isn't a photo.`) };
      if (a.size > MAX_PHOTO_BYTES) return { response: reply(`"${a.filename}" is too big (15 MB max).`) };
    }
    let seconds = null;
    if (data.name === 'complete') {
      const t = opt(data, 'time');
      if (t) {
        const m = /^(\d{1,3})(?::(\d{1,2}))?$/.exec(String(t).trim());
        if (!m || Number(m[2] || 0) > 59) return { response: reply('Write the time like 48:12 (minutes:seconds).') };
        seconds = Number(m[1]) * 60 + Number(m[2] || 0);
      }
      if (g.status === 'completed') return { response: reply(`${label(g)} is already completed. Use /photo to add photos to it.`) };
    }
    const by = who(body);
    const later = async () => {
      let added = 0;
      const failed = [];
      for (const a of photos) {
        try {
          const res = await fetch(a.url, { signal: AbortSignal.timeout(30_000) });
          if (!res.ok) throw new Error(`download failed (${res.status})`);
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > MAX_PHOTO_BYTES) throw new Error('too big');
          await addGamePhoto(g.id, buf, 'discord', String(a.id));
          added++;
        } catch (err) {
          failed.push(`${a.filename}: ${err.status === 400 ? err.message : err.message.slice(0, 80)}`);
        }
      }
      const photoLine = photos.length ? `📸 ${added} photo${added === 1 ? '' : 's'} added${failed.length ? ` (couldn't add ${failed.join('; ')})` : ''}. ` : '';
      if (data.name === 'photo') return `${photoLine}**${label(g)}** · [open game](<${gameLink(g)}>)`;
      // Game master: the one picked, or else whoever is using the command if their name matches one.
      const gmPick = opt(data, 'gm');
      const gmId = gmPick && /^\d+$/.test(gmPick) ? Number(gmPick)
        : get('SELECT id FROM gamemasters WHERE active = 1 AND (lower(name) = lower(?) OR lower(name) = lower(?))', by, by.split(/\s+/)[0])?.id;
      const r = completeGame(g.id, {
        escaped: Boolean(opt(data, 'escaped')), seconds, clues: opt(data, 'clues') ?? null,
        gamemasterId: gmId ?? undefined, byName: `${by} (Discord)`,
      });
      const result = opt(data, 'escaped') ? `escaped${seconds !== null ? ` in ${mmss(seconds)}` : ''}` : "didn't escape";
      const sending = [r.autoSent && 'results email', r.autoPosted && 'social post'].filter(Boolean);
      return `✅ **${g.room_name} ${fmtTime(g.time)}**${g.team_name ? ` (${g.team_name})` : ''} ${result}. ${photoLine}${sending.length ? `Sending the ${sending.join(' and ')}.` : r.hasPhotos ? '' : 'No photos yet: add them with /photo and send the results from the game page.'}`;
    };
    // Photos take a few seconds: answer "thinking..." now, the real message follows.
    return { response: { type: 5, data: { flags: 0 } }, later };
  }
  return { response: reply('Sorry, I don\'t know that one.') };
}

export async function followUp(body, content) {
  const appId = getSettings().discord.appId || body.application_id;
  await fetch(`${API}/webhooks/${appId}/${body.token}/messages/@original`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: String(content).slice(0, 1900), allowed_mentions: { parse: [] } }),
    signal: AbortSignal.timeout(15_000),
  }).catch((err) => console.error('discord follow-up:', err.message));
}
