// Dates are stored as local business dates ("2026-11-25") and times as "15:30", in the
// business time zone (config.tz). Timestamps (signed_at etc.) are stored as UTC ISO strings.

import { config } from '../config.js';

const ymdFmt = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
const hmFmt = (tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function todayYmd(tz = config.tz, now = new Date()) {
  return ymdFmt(tz).format(now);
}

export function nowHm(tz = config.tz, now = new Date()) {
  return hmFmt(tz).format(now);
}

export function isYmd(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

export function isHm(s) {
  return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

export function weekdayOf(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

// "15:30" -> "3:30 pm"
export function fmtTime(hm) {
  if (!hm) return '';
  const [h, m] = hm.split(':').map(Number);
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

// "2026-11-25" -> "Wed, Nov 25, 2026"
export function fmtDate(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  });
}

// UTC ISO -> "Nov 25, 2026, 3:31 PM CST" in the business time zone
export function fmtStamp(iso, tz = config.tz) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-US', {
    timeZone: tz, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
}

// Whole years between a birthdate and a date (both YYYY-MM-DD).
export function ageOn(birthYmd, onYmd) {
  const [by, bm, bd] = birthYmd.split('-').map(Number);
  const [y, m, d] = onYmd.split('-').map(Number);
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age--;
  return age;
}
