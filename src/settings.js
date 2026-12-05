// Business settings edited from the admin panel. Stored as one JSON blob and merged over
// DEFAULTS section by section, so new settings added in code get their default automatically.

import { get, run } from './db.js';
import { config } from './config.js';

export const ROOMS_PLAYED_OPTIONS = ['This is my first time', '1 room', '2 - 5 rooms', '6 - 10 rooms', '11 - 25 rooms', '26+ rooms'];

// type: text | textarea | tel | select | yesno | checkbox | attest | birthday | gender | referral | marketing
// builtin questions save into customer columns (and pre-fill for returning guests), except gm_note,
// which is for this visit's game master; custom ones are kept with the signature only, so they're
// asked on every visit.
// Optional per question: help (small text under it), default (checkbox starts ticked).
export const CUSTOM_TYPES = ['text', 'textarea', 'yesno', 'select', 'checkbox', 'attest'];
export const DEFAULT_QUESTIONS = [
  { key: 'birthday', type: 'birthday', label: 'Birthday', mode: 'age_check', active: true, required: true, builtin: true },
  { key: 'gender', type: 'gender', label: 'Gender', active: true, required: true, builtin: true },
  { key: 'phone', type: 'tel', label: 'Phone', active: true, required: false, builtin: true },
  { key: 'emergency_phone', type: 'tel', label: 'Emergency contact phone', active: false, required: false, builtin: true },
  { key: 'postal_code', type: 'text', label: 'ZIP / postal code', active: false, required: false, builtin: true },
  { key: 'country', type: 'text', label: 'Country', active: false, required: false, builtin: true },
  { key: 'state', type: 'text', label: 'State', active: false, required: false, builtin: true },
  { key: 'referral', type: 'referral', label: 'How did you hear about us?', active: true, required: false, builtin: true },
  { key: 'reason', type: 'select', label: 'Reason for visit', options: ['Just for fun', 'Birthday', 'Date night', 'Team building', 'Family outing', 'Visiting the area', 'Other'], active: false, required: false, builtin: true },
  { key: 'rooms_played', type: 'select', label: 'Escape rooms played', options: ROOMS_PLAYED_OPTIONS, active: true, required: false, builtin: true },
  { key: 'organizer', type: 'yesno', label: 'Did you organize this group?', active: false, required: false, builtin: true },
  { key: 'instagram', type: 'text', label: 'Instagram handle', help: "Optional. We'll tag you when we post your team photo.", active: true, required: false, builtin: true },
  { key: 'gm_note', type: 'textarea', label: "Is there anything you'd like us to know?", help: 'Celebrating something? Not a fan of jump scares? Sensitive to flashing lights? Or something fun about you for your game master.', active: true, required: false, builtin: true },
  { key: 'team_photo', type: 'checkbox', label: 'Email me our team photo after the game', default: true, active: true, required: false, builtin: true },
  { key: 'marketing', type: 'marketing', label: 'Send me exclusive news, deals and promotions', active: true, required: false, builtin: true },
  { key: 'social_opt_out', type: 'checkbox', label: "Please don't post photos of me on social media", active: true, required: false, builtin: true },
];

export const DEFAULT_GUARDIAN_TEXT =
  'I am the parent or legal guardian of each minor listed above and have the legal authority to sign for them. ' +
  'I have read and understood this Waiver and Release of Liability, I have explained its rules to each minor, and I agree to its terms ' +
  'on my own behalf and on behalf of each minor, to the fullest extent permitted by law. I understand that giving false information ' +
  'so that a minor can participate makes me responsible for any resulting loss, claim, or damage.';

export const DEFAULT_ESIGN_TEXT =
  'By checking the box below, you agree to sign this waiver electronically, and your electronic signature has the same legal effect ' +
  'as a handwritten signature. You may ask to sign on paper instead, and you may ask us in writing for a paper copy of this signed ' +
  'record at no charge; viewing it needs only a web browser or PDF viewer. You may withdraw your consent to electronic signatures at ' +
  'any time by telling us in writing; this does not affect waivers already signed. Please keep your email address current with us.';

export const DEFAULTS = {
  business: {
    name: config.businessName,
    website: '',
    logo: null,
    address: '',            // postal address, shown at the bottom of marketing emails (required by CAN-SPAM)
  },
  waiver: {
    minorsEnabled: true,
    adultAge: 18,
    maxMinors: 19,
    requireMinorBirthdate: false,
    returningCheckin: true,
    askTeamName: true,
    genderOptions: 'full', // full | simple
    emailRequired: true,
    advanceDays: 90,
    kioskResetSeconds: 45,
    doneMessage: "Let a game master know you're here. Good luck!",
  },
  colors: {
    background: '#ffffff',
    text: '#1d1d1f',
    button: '#6a3dc8',
    buttonText: '#ffffff',
    bar: '#1f1f1f',
    reset: '#1f1f1f',
    resetText: '#ffffff',
  },
  email: {
    fromName: config.businessName,
    replyTo: '',
    copySubject: 'Your signed waiver from {business}',
    // Sending service (set in Setup → Email). When smtpHost is empty, the SMTP_* server settings are used.
    smtpHost: '',
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: '',
    smtpPassEnc: '', // encrypted; never sent to the browser
    fromAddress: '',
  },
  bookings: {
    icalUrl: '',            // secret iCal address of the calendar Resova writes bookings to
    syncMinutes: 10,
    daysAhead: 60,
    onlyBookedTimes: false, // waiver page shows only booked times (when the day has bookings)
    autoInvite: false,      // email the booker their waiver links when a booking arrives (needs the booker's email: webhooks)
    inviteSubject: 'Sign your waivers for {room} on {date}',
    inviteMessage:
      'Hi {name},\n\nThanks for booking {room} on {date} at {time}! To save time when you arrive, please sign your waiver before your game:\n\n{myLink}\n\n' +
      'Please forward this link to everyone in your group so they can sign too:\n\n{groupLink}\n\nSee you soon!\n{business}',
  },
  // Border/banner drawn on team photos (lib/photos.js).
  overlay: {
    style: 'banner',        // banner | frame | none
    barColor: '#1f1f1f',
    textColor: '#ffffff',
    accentColor: '#6a3dc8',
    borderWidth: 2,         // % of photo width
    barHeight: 15,          // % of photo height
    showLogo: true,
    showTeam: true,
    showRoom: true,
    showDate: true,
    showResult: true,
    escapedText: 'ESCAPED {time}',
    failedText: 'SO CLOSE!',
    frameImage: null,       // uploads/... PNG with a see-through middle (style "frame")
    frameText: false,       // also write the team/room text on a custom frame
    defaultBorder: true,    // new photos start with the border on
    fit: 'crop',            // a photo that isn't the frame's shape: crop (to its best part) | pad (whole photo, space around it)
    fill: 'blur',           // added space: blur (a soft, blurred copy of the photo) | white | black
  },
  // The email each team gets after their game, with their photos.
  results: {
    autoSendOnComplete: true, // when a game is completed and it has photos
    subject: 'Your team photo from {room}!',
    escapedMessage: 'Congratulations, {team}! You escaped {room} in {time}.',
    failedMessage: "Great effort, {team}! {room} got the better of you this time. Come back for a rematch!",
    closing: 'Thanks for playing at {business}!',
    reviewAsk: 'Had fun? A quick review helps us more than you know:',
    reviewMode: 'rating',   // rating (stars first) | links (review buttons straight away) | off
    reviewOnComplete: true, // the Queue's "Send review request" box starts ticked
    ratingQuestion: 'How was your game?',
    reviewThreshold: 5,     // ask for a public review at this many stars or more
    belowThreshold: 'feedback_link', // feedback_link | feedback | thanks
    reviewPrompt: 'Thank you! Would you mind sharing that online? It helps a small business more than you know.',
    feedbackPrompt: "Sorry it wasn't perfect. What could we have done better?",
    feedbackNotifyTo: '',   // email low-rating feedback here (blank = the end-of-day report address)
    reviewLinks: { google: '', tripadvisor: '', yelp: '', facebook: '' },
    bookUrl: '',
    showGmTips: true,
    showGmCard: true,       // "Your game master" card: photo, bio etc. (results email, game page)
    gmCardHeading: 'Your game master',
    showTipLinks: true,     // game masters' Venmo / Cash App / PayPal buttons + QR code
    tipHeading: 'Had fun? Leave {gm} a tip',
    gmTipsHeading: 'A note from your game master, {gm}',
    defaultTipsHeading: 'Tips for your next escape',
    // Used when the game had no game master, or theirs hasn't written tips yet.
    defaultTips: 'Split up early and search everything. Say what you find out loud. Ask for a clue before you get stuck for too long!',
  },
  // Google Photos Picker (Setup → Photos). Secrets are stored encrypted and never sent to the browser.
  google: {
    clientId: '',
    clientSecretEnc: '',
    refreshTokenEnc: '',
    accountEmail: '',
    connectedAt: null,
  },
  // The queue: when a game counts as over (start + gameMinutes), how long before it's "overdue",
  // and the optional end-of-day email listing games nobody completed.
  queue: {
    gameMinutes: 60,
    graceMinutes: 15,
    reportEnabled: false,
    reportTo: '',
    reportHour: 22,
  },
  // Setup → Personalization: tab/app icon and how the emails look (the waiver colours are in `colors`).
  branding: {
    iconMode: 'letter',     // letter | logo | upload
    iconLetter: '',         // blank = first letter of the business name
    iconBg: null,           // blank = the button colour
    iconFile: null,
    emailHeader: null,      // blank = the older photo-banner / top-bar colour
    emailHeaderText: null,  // blank = readable on the header colour
    emailAccent: null,      // buttons and links; blank = the button colour
    emailBackground: '#f5f5f7',
    emailFont: 'modern',    // modern | classic | friendly | mono
    emailLogo: true,
    emailRounded: true,
    emailFooter: '{business} · {website}',
  },
  // Discord bot for staff (services/discord.js, Setup → Discord). The bot token is encrypted.
  discord: {
    appId: '',
    publicKey: '',
    botTokenEnc: '',
    roleId: '',             // optional: only members with this role can use the commands
    guildId: '',            // the approved Discord server
    guildName: '',
    pendingGuildId: '',     // a server that tried to use it and is waiting for approval
    pendingGuildName: '',
    commandsRegisteredAt: null,
    lastSeenAt: null,       // the last time a signed request from Discord arrived
  },
  // Instagram + Facebook Page posting (services/social.js, Setup → Social). Tokens are encrypted.
  social: {
    appId: '',
    appSecretEnc: '',
    configId: '',           // optional "Facebook Login for Business" configuration ID
    pageId: '',
    pageName: '',
    pageTokenEnc: '',
    igUserId: '',
    igUsername: '',
    connectedAt: null,
    autoPost: false,        // post a game's photos when it's completed (if it has photos)
    postInstagram: true,
    postFacebook: true,
    onlyEscaped: false,
    tagPlayers: true,
    maxPhotos: 4,
    captionEscaped: '🎉 {team} escaped {room} in {time}!\n\n{tags}\n\n#escaperoom #{roomtag}',
    captionFailed: '🔐 {team} took on {room} and almost made it. Next time!\n\n{tags}\n\n#escaperoom #{roomtag}',
  },
  // Public leaderboard (/leaderboard), game pages (/g/<token>) and achievements.
  leaderboard: {
    enabled: true,
    title: 'Leaderboard',
    defaultPeriod: 'year',   // week | month | year | all
    topCount: 10,
    cluePenaltySeconds: 0,   // added per clue when ranking (0 = rank by time only)
    showPhotos: true,        // team photos on public pages (never for teams with a social-media opt-out)
    showRecent: true,        // "recent escapes" strip
    achievements: true,
    speedSeconds: 45 * 60,   // "Speed Demon" achievement threshold
    tvSeconds: 15,           // TV mode: seconds per room
  },
  // Email marketing (services/marketing.js). Brevo's free plan sends 300 emails a day in total.
  marketing: {
    dailyLimit: 300,        // the sending service's limit for all emails in 24 hours
    reserve: 60,            // kept back for waiver copies, booking invites and results emails
    perMinute: 20,
    startHour: 9,           // only send marketing between these hours (local time)
    endHour: 20,
    footer: "You're getting this because you said yes to emails from {business} when you signed a waiver.",
  },
  // The printable QR flyer (Setup → QR flyer). Blank colours follow the page colours.
  flyer: {
    link: 'kiosk',          // kiosk (/: room and time for today) | live (/live: today's games around now) | ahead (/date: guests pick the date)
    headline: 'Skip the line!',
    lead: 'Scan with your phone camera to sign your waiver.',
    showSteps: true,
    step1: 'Scan the code',
    step2: 'Pick your room & time',
    step3: 'Sign & play!',
    footer: '',             // a small line at the bottom, e.g. "Questions? Ask a game master."
    showHeader: true,       // the top band with the logo or business name
    showUrl: true,
    background: '#ffffff',
    text: '#1d1d1f',
    accent: null,           // headline highlight and step numbers; blank = the button colour
    headerBg: null,         // blank = the top-bar colour
    headerText: null,       // blank = readable on the header
    qrDark: '#111111',
    qrLight: '#ffffff',
    font: 'modern',         // modern | classic | friendly | mono
    paper: 'letter',        // letter | a4
  },
  // Setup → Wording: changed guest-facing lines, { 'waiver.roomHeading': '...' } (src/wording.js).
  text: {},
  questions: DEFAULT_QUESTIONS,
};

const SECTIONS = ['business', 'waiver', 'colors', 'email', 'bookings', 'overlay', 'results', 'google', 'leaderboard', 'marketing', 'social', 'queue', 'discord', 'branding', 'flyer', 'text'];

let cache = null;

export function getSettings() {
  if (cache) return cache;
  const row = get(`SELECT value FROM settings WHERE key = 'app'`);
  const saved = row ? JSON.parse(row.value) : {};
  const out = {};
  for (const s of SECTIONS) out[s] = { ...DEFAULTS[s], ...(saved[s] || {}) };
  out.questions = mergeQuestions(saved.questions);
  cache = out;
  return out;
}

// Saved questions keep their order and edits. Builtin questions added in code later are slotted in
// next to their neighbours from DEFAULT_QUESTIONS, with their default on/off setting.
function mergeQuestions(saved) {
  if (!Array.isArray(saved) || !saved.length) return structuredClone(DEFAULT_QUESTIONS);
  const out = saved.map((q) => {
    const def = DEFAULT_QUESTIONS.find((d) => d.key === q.key);
    return def ? { ...def, ...q, type: def.type, default: q.default ?? def.default, builtin: true } : { ...q, builtin: false };
  });
  DEFAULT_QUESTIONS.forEach((d, i) => {
    if (out.some((q) => q.key === d.key)) return;
    const nextKey = DEFAULT_QUESTIONS.slice(i + 1).find((n) => out.some((q) => q.key === n.key))?.key;
    out.splice(nextKey ? out.findIndex((q) => q.key === nextKey) : out.length, 0, structuredClone(d));
  });
  return out;
}

export function saveSettings(patch) {
  const current = getSettings();
  const next = { ...current };
  for (const s of SECTIONS) if (patch[s] && typeof patch[s] === 'object') next[s] = { ...current[s], ...patch[s] };
  if (Array.isArray(patch.questions)) next.questions = patch.questions;
  run(`INSERT INTO settings (key, value) VALUES ('app', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, JSON.stringify(next));
  cache = null;
  return getSettings();
}

export function getValue(key) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  return row ? JSON.parse(row.value) : undefined;
}

export function setValue(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}
