// First-start setup: a default waiver, the four rooms with their usual time slots,
// a few referral sources, and the first admin login.

import fs from 'node:fs';
import { config } from './config.js';
import { get, run, tx } from './db.js';
import { DEFAULT_GUARDIAN_TEXT, DEFAULT_ESIGN_TEXT, getValue, setValue, saveSettings } from './settings.js';
import { createWaiver } from './services/waivers.js';
import { createAdmin } from './auth.js';
import { randomToken } from './lib/security.js';

// Sample rooms for a fresh install: rename them (and set their times) in Setup → Rooms & times.
const ROOMS = ['The Vault', 'Haunted Mansion', 'Time Warp', 'Mad Lab'];
const TIMES = ['10:15', '12:00', '13:45', '15:30', '17:15', '19:00', '20:45'];
const REFERRALS = ['Google', 'Friend or family', 'Been here before', 'Yelp', 'TripAdvisor', 'Instagram', 'Facebook', 'TikTok', 'Walked by', 'Gift card', 'Other'];

export function seed() {
  if (!get('SELECT 1 FROM waivers LIMIT 1')) {
    const body = fs.readFileSync(new URL('./seed/waiver.txt', import.meta.url), 'utf8');
    createWaiver({ name: 'Default', body, guardian_text: DEFAULT_GUARDIAN_TEXT, esign_text: DEFAULT_ESIGN_TEXT, is_default: true }, 'setup');
  }

  if (!get('SELECT 1 FROM rooms LIMIT 1')) {
    tx(() => {
      ROOMS.forEach((name, i) => {
        const id = Number(run('INSERT INTO rooms (name, capacity, sort) VALUES (?, 10, ?)', name, i).lastInsertRowid);
        for (let wd = 0; wd < 7; wd++) for (const t of TIMES) run('INSERT INTO time_slots (room_id, weekday, time) VALUES (?, ?, ?)', id, wd, t);
      });
    });
  }

  if (!get('SELECT 1 FROM referral_sources LIMIT 1')) {
    REFERRALS.forEach((name, i) => run('INSERT INTO referral_sources (name, sort) VALUES (?, ?)', name, i));
  }

  if (!get('SELECT 1 FROM admins LIMIT 1')) {
    const password = config.admin.password || randomToken(12);
    createAdmin({ username: config.admin.username, name: 'Owner', password });
    if (!config.admin.password) {
      console.log('\n================================================================');
      console.log(` First admin login created.  Username: ${config.admin.username}`);
      console.log(` Password: ${password}`);
      console.log(' Log in at /admin and change it under Settings > Admin logins.');
      console.log('================================================================\n');
    }
  }

  migrateInstagramQuestion();
}

// 2026-11-27: ask for Instagram handles (to tag people in social posts). Turns the question on once,
// only if it still has its original wording (i.e. nobody chose to keep it off).
function migrateInstagramQuestion() {
  if (getValue('mig_instagram_question')) return;
  const row = get(`SELECT value FROM settings WHERE key = 'app'`);
  const saved = row ? JSON.parse(row.value) : null;
  const q = saved?.questions?.find?.((x) => x.key === 'instagram');
  if (q && !q.active && (!q.label || q.label === 'Instagram username')) {
    q.active = true;
    q.label = 'Instagram handle';
    q.help = q.help || "Optional. We'll tag you when we post your team photo.";
    saveSettings({ questions: saved.questions });
  }
  setValue('mig_instagram_question', true);
}
