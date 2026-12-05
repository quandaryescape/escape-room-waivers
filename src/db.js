// SQLite through Node's built-in node:sqlite. One file in DATA_DIR, WAL mode.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });

export const db = new DatabaseSync(process.env.DB_FILE || path.join(config.dataDir, 'waiver.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS waivers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  current_version_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Every edit to a waiver's text makes a new version. Signatures point at the exact version signed.
CREATE TABLE IF NOT EXISTS waiver_versions (
  id INTEGER PRIMARY KEY,
  waiver_id INTEGER NOT NULL REFERENCES waivers(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  guardian_text TEXT NOT NULL DEFAULT '',
  esign_text TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  image TEXT,
  capacity INTEGER NOT NULL DEFAULT 10,
  waiver_id INTEGER REFERENCES waivers(id) ON DELETE SET NULL,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS time_slots (
  id INTEGER PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  time TEXT NOT NULL,
  UNIQUE (room_id, weekday, time)
);

CREATE TABLE IF NOT EXISTS gamemasters (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS referral_sources (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

-- Adults and minors. A minor has is_minor = 1 and guardian_id pointing at the adult who signed for them.
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  emergency_phone TEXT,
  birthdate TEXT,
  gender TEXT,
  postal_code TEXT,
  country TEXT,
  state TEXT,
  instagram TEXT,
  rooms_played TEXT,
  referral_source_id INTEGER REFERENCES referral_sources(id) ON DELETE SET NULL,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  photo_opt_in INTEGER NOT NULL DEFAULT 1,
  social_opt_out INTEGER NOT NULL DEFAULT 0,
  is_minor INTEGER NOT NULL DEFAULT 0,
  guardian_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'waiver',
  external_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS customers_email ON customers (email COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS customers_name ON customers (last_name COLLATE NOCASE, first_name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS customers_guardian ON customers (guardian_id);

-- A game is one room at one date/time (one private group).
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY,
  room_id INTEGER REFERENCES rooms(id) ON DELETE SET NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  team_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed')),
  escaped INTEGER,
  escape_seconds INTEGER,
  clues INTEGER,
  gamemaster_id INTEGER REFERENCES gamemasters(id) ON DELETE SET NULL,
  player_count_override INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  booking_ref TEXT,
  booking_source TEXT,
  booked_by TEXT,
  booked_players INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS games_slot ON games (room_id, date, time);
CREATE INDEX IF NOT EXISTS games_date ON games (date, time);

CREATE TABLE IF NOT EXISTS signatures (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  game_id INTEGER REFERENCES games(id) ON DELETE SET NULL,
  waiver_version_id INTEGER NOT NULL REFERENCES waiver_versions(id),
  signer TEXT NOT NULL,              -- JSON snapshot of the signer's details at signing time
  minors TEXT NOT NULL DEFAULT '[]', -- JSON [{id, first_name, last_name, birthdate}]
  answers TEXT NOT NULL DEFAULT '[]',-- JSON [{key, label, value}] exactly as shown
  guardian_present INTEGER,
  signature_png BLOB NOT NULL,
  pdf_path TEXT,
  email_copy INTEGER NOT NULL DEFAULT 0,
  returning_checkin INTEGER NOT NULL DEFAULT 0,
  ip TEXT,
  user_agent TEXT,
  signed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS signatures_customer ON signatures (customer_id);
CREATE INDEX IF NOT EXISTS signatures_game ON signatures (game_id);
CREATE INDEX IF NOT EXISTS signatures_signed ON signatures (signed_at);

CREATE TABLE IF NOT EXISTS game_players (
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  signature_id INTEGER REFERENCES signatures(id) ON DELETE SET NULL,
  added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (game_id, customer_id)
);
CREATE INDEX IF NOT EXISTS game_players_customer ON game_players (customer_id);

-- Bookings from Resova (calendar + webhooks) or another booking system. Rooms are private,
-- so a booking is one room at one date/time; ext_key is that slot (or the item name if the
-- room couldn't be matched). Each booking gets a game and a random token for its group link.
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY,
  ext_key TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  item_name TEXT NOT NULL DEFAULT '',
  room_id INTEGER REFERENCES rooms(id) ON DELETE SET NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_email TEXT,
  customer_phone TEXT,
  players INTEGER,
  ref TEXT,
  resova_id TEXT,
  calendar_uid TEXT,
  status TEXT NOT NULL DEFAULT '',
  cancelled INTEGER NOT NULL DEFAULT 0,
  game_id INTEGER REFERENCES games(id) ON DELETE SET NULL,
  token TEXT NOT NULL UNIQUE,
  invited_at TEXT,
  invite_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS bookings_date ON bookings (date, time);
CREATE INDEX IF NOT EXISTS bookings_resova ON bookings (resova_id);
CREATE INDEX IF NOT EXISTS bookings_game ON bookings (game_id);

-- Team photos. "file" is the original (resized to 2400px max); bordered versions and thumbnails
-- are rendered on demand next to it and cached by an overlay key (see lib/photos.js).
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  use_border INTEGER NOT NULL DEFAULT 1,
  selected INTEGER NOT NULL DEFAULT 1,   -- included in the results email
  sort INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'upload', -- upload | google
  source_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS photos_game ON photos (game_id, sort);

-- Rooms a customer played before this system (from an import). result: played | escaped | failed
CREATE TABLE IF NOT EXISTS past_rooms (
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  result TEXT NOT NULL DEFAULT 'played',
  source TEXT NOT NULL DEFAULT 'import',
  PRIMARY KEY (customer_id, room_id)
);

CREATE TABLE IF NOT EXISTS email_log (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`);

// Columns added after the first release (CREATE TABLE IF NOT EXISTS won't add them to old databases).
function addColumn(table, column, ddl) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
addColumn('customers', 'photo_opt_in', 'INTEGER NOT NULL DEFAULT 1');
addColumn('rooms', 'booking_names', "TEXT NOT NULL DEFAULT ''"); // other names the booking system uses for this room
addColumn('games', 'results_sent_at', 'TEXT'); // when the results/team photo email went out
addColumn('games', 'public_token', 'TEXT');    // random id for the public game page (/g/<token>)
addColumn('games', 'leaderboard_hidden', 'INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS games_public_token ON games (public_token)');
// Game history from before this system (imported totals; per-room results are in past_rooms).
addColumn('customers', 'prior_games', 'INTEGER NOT NULL DEFAULT 0');
addColumn('customers', 'prior_escapes', 'INTEGER NOT NULL DEFAULT 0');
addColumn('customers', 'prior_last_game', 'TEXT');
addColumn('gamemasters', 'tips', "TEXT NOT NULL DEFAULT ''");  // their own tips for teams (results email, game page)
addColumn('gamemasters', 'edit_token', 'TEXT');                // private link so they can edit their tips themselves
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS gamemasters_edit_token ON gamemasters (edit_token)');
// Staff logins: 'admin' can do everything, 'staff' runs games (see STAFF_ROUTES in routes/admin.js).
addColumn('admins', 'role', "TEXT NOT NULL DEFAULT 'admin'");
addColumn('admins', 'gamemaster_id', 'INTEGER');               // their game master name, preselected in the queue
addColumn('admins', 'last_login_at', 'TEXT');

export const all = (sql, ...params) => db.prepare(sql).all(...params);
export const get = (sql, ...params) => db.prepare(sql).get(...params);
export const run = (sql, ...params) => db.prepare(sql).run(...params);

let depth = 0;
export function tx(fn) {
  if (depth > 0) return fn();
  depth++;
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    depth--;
  }
}

export const nowIso = () => new Date().toISOString();

// ---------- email marketing ----------
// Campaigns are one-off emails to an audience; kind 'birthday' / 'winback' are automations that
// queue their own sends each day. Every email sent is a campaign_sends row with its own token
// (open/click tracking and the unsubscribe link).
db.exec(`
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'campaign',     -- campaign | birthday | winback
  name TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  preheader TEXT NOT NULL DEFAULT '',
  heading TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  button_text TEXT NOT NULL DEFAULT '',
  button_url TEXT NOT NULL DEFAULT '',
  image TEXT,
  audience TEXT NOT NULL DEFAULT '{}',       -- JSON filters (services/marketing.js normalizeAudience)
  options TEXT NOT NULL DEFAULT '{}',        -- automations: daysBefore, months
  status TEXT NOT NULL DEFAULT 'draft',      -- campaign: draft | scheduled | sending | paused | sent | cancelled; automation: active | off
  scheduled_at TEXT,
  started_at TEXT,
  finished_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS campaign_sends (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  email TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  period TEXT NOT NULL DEFAULT '',           -- automations: which birthday year / last visit this was for
  status TEXT NOT NULL DEFAULT 'queued',     -- queued | sent | failed | skipped
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  queued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT,
  opened_at TEXT,
  clicked_at TEXT,
  unsubscribed_at TEXT,
  opens INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  UNIQUE (campaign_id, customer_id, period)
);
CREATE INDEX IF NOT EXISTS campaign_sends_queue ON campaign_sends (status, campaign_id);
CREATE INDEX IF NOT EXISTS campaign_sends_email ON campaign_sends (email COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS email_log_created ON email_log (created_at);
`);
addColumn('customers', 'unsubscribed_at', 'TEXT');   // clicked unsubscribe (also sets marketing_opt_in = 0)
addColumn('customers', 'email_bounced_at', 'TEXT');  // the mail server said the address doesn't exist

// Instagram / Facebook posting of a game's photos (services/social.js).
addColumn('games', 'social_posted_at', 'TEXT');
// The photo editor: { box: {x, y, w, h} over the original (may reach past its edges), fill }.
addColumn('photos', 'edit', 'TEXT');
addColumn('games', 'social_post_info', 'TEXT');   // JSON: { instagram: {id, url} | {error}, facebook: ..., tagged: [...] }

// Games deleted from the queue that had waivers or a booking: kept, but out of the queue and stats.
// (A separate column because the original status CHECK only allows 'open' / 'completed'.)
addColumn('games', 'cancelled_at', 'TEXT');

// Who pressed Complete (accountability for getting games completed).
addColumn('games', 'completed_by', 'INTEGER');

// Completed from somewhere without a login (e.g. "Sam (Discord)").
addColumn('games', 'completed_by_name', 'TEXT');

// Game masters' tip links (Venmo / Cash App / PayPal) and their public tip page (/tip/<tip_token>).
addColumn('gamemasters', 'venmo', 'TEXT');
addColumn('gamemasters', 'cashapp', 'TEXT');
addColumn('gamemasters', 'paypal', 'TEXT');
addColumn('gamemasters', 'tip_token', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS gamemasters_tip_token ON gamemasters (tip_token)');

// Game master profile card ("Your game master"): filled in by them on their private page.
addColumn('gamemasters', 'photo', 'TEXT');
addColumn('gamemasters', 'tagline', 'TEXT');
addColumn('gamemasters', 'bio', 'TEXT');
addColumn('gamemasters', 'fun_fact', 'TEXT');
addColumn('gamemasters', 'favorite_room_id', 'INTEGER');
addColumn('gamemasters', 'instagram', 'TEXT');

// Email builder: a campaign's content as blocks (JSON). Empty = the older heading/body/button fields.
addColumn('campaigns', 'blocks', "TEXT NOT NULL DEFAULT ''");

// A room's own photo frame (JSON overrides of the photo border settings; empty = the default look).
addColumn('rooms', 'overlay', "TEXT NOT NULL DEFAULT ''");

// Guest ratings (services/reviews.js): one row per person asked, filled in when they tap a star.
db.exec(`
CREATE TABLE IF NOT EXISTS ratings (
  id INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  game_id INTEGER REFERENCES games(id) ON DELETE CASCADE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  email TEXT,
  gamemaster_id INTEGER,
  stars INTEGER,
  feedback TEXT,
  site_clicked TEXT,
  requested_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  rated_at TEXT,
  feedback_at TEXT
);
CREATE INDEX IF NOT EXISTS ratings_game ON ratings (game_id);
CREATE INDEX IF NOT EXISTS ratings_rated ON ratings (rated_at);
`);
addColumn('games', 'review_requested_at', 'TEXT');
