import { all, get, run, tx } from '../db.js';
import { sha256 } from '../lib/security.js';

const norm = (s) => String(s ?? '').replace(/\r\n/g, '\n').trim();

export function createWaiver({ name, body, guardian_text = '', esign_text = '', is_default = false }, by = '') {
  return tx(() => {
    const id = Number(run('INSERT INTO waivers (name, is_default) VALUES (?, 0)', name.trim()).lastInsertRowid);
    saveVersion(id, { body, guardian_text, esign_text }, by);
    if (is_default || !get('SELECT 1 FROM waivers WHERE is_default = 1')) setDefault(id);
    return id;
  });
}

// Saves a new version only if the text actually changed. Returns the current version id.
export function saveVersion(waiverId, { body, guardian_text, esign_text }, by = '') {
  const cur = currentVersion(waiverId);
  const next = {
    body: norm(body ?? cur?.body),
    guardian_text: norm(guardian_text ?? cur?.guardian_text),
    esign_text: norm(esign_text ?? cur?.esign_text),
  };
  if (!next.body) throw Object.assign(new Error('The waiver text cannot be empty.'), { status: 400 });
  if (cur && cur.body === next.body && cur.guardian_text === next.guardian_text && cur.esign_text === next.esign_text) return cur.id;
  const hash = sha256(JSON.stringify(next));
  const vid = Number(run(
    'INSERT INTO waiver_versions (waiver_id, body, guardian_text, esign_text, sha256, created_by) VALUES (?, ?, ?, ?, ?, ?)',
    waiverId, next.body, next.guardian_text, next.esign_text, hash, by,
  ).lastInsertRowid);
  run('UPDATE waivers SET current_version_id = ? WHERE id = ?', vid, waiverId);
  return vid;
}

export function setDefault(waiverId) {
  tx(() => {
    run('UPDATE waivers SET is_default = 0');
    run('UPDATE waivers SET is_default = 1 WHERE id = ?', waiverId);
  });
}

export function currentVersion(waiverId) {
  return get('SELECT v.* FROM waivers w JOIN waiver_versions v ON v.id = w.current_version_id WHERE w.id = ?', waiverId);
}

// The waiver a room uses: its own, or the default.
export function waiverForRoom(roomId) {
  const room = roomId ? get('SELECT waiver_id FROM rooms WHERE id = ?', roomId) : null;
  const id = room?.waiver_id || get('SELECT id FROM waivers WHERE is_default = 1')?.id || get('SELECT id FROM waivers ORDER BY id LIMIT 1')?.id;
  return id ? currentVersion(id) : null;
}

export function listWaivers() {
  return all(`
    SELECT w.id, w.name, w.is_default, w.current_version_id,
      (SELECT COUNT(*) FROM signatures s JOIN waiver_versions v ON v.id = s.waiver_version_id WHERE v.waiver_id = w.id) AS signatures,
      (SELECT COUNT(*) FROM waiver_versions v WHERE v.waiver_id = w.id) AS versions,
      (SELECT group_concat(r.name, ', ') FROM rooms r WHERE r.waiver_id = w.id) AS rooms,
      (SELECT created_at FROM waiver_versions v WHERE v.id = w.current_version_id) AS updated_at
    FROM waivers w ORDER BY w.is_default DESC, w.name`);
}

export function getWaiver(id) {
  const w = get('SELECT * FROM waivers WHERE id = ?', id);
  if (!w) return null;
  return {
    ...w,
    current: currentVersion(id),
    history: all(`
      SELECT v.id, v.created_at, v.created_by, v.sha256,
        (SELECT COUNT(*) FROM signatures s WHERE s.waiver_version_id = v.id) AS signatures
      FROM waiver_versions v WHERE v.waiver_id = ? ORDER BY v.id DESC`, id),
  };
}

export function deleteWaiver(id) {
  const used = get('SELECT COUNT(*) AS n FROM signatures s JOIN waiver_versions v ON v.id = s.waiver_version_id WHERE v.waiver_id = ?', id).n;
  if (used) throw Object.assign(new Error('This waiver has signatures, so it cannot be deleted.'), { status: 400 });
  const w = get('SELECT is_default FROM waivers WHERE id = ?', id);
  if (w?.is_default) throw Object.assign(new Error('Make another waiver the default before deleting this one.'), { status: 400 });
  run('DELETE FROM waivers WHERE id = ?', id);
}
