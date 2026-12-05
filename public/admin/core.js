// Shared helpers for the admin pages.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const fmtTime = (hm) => {
  if (!hm) return '';
  const [h, m] = hm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};
const parseYmd = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
export const fmtDate = (ymd, opts = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) =>
  (ymd ? parseYmd(ymd).toLocaleDateString('en-US', { timeZone: 'UTC', ...opts }) : '');
export const addDays = (ymd, n) => { const d = parseYmd(ymd); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const fmtStamp = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
export const fmtDuration = (s) => (s === null || s === undefined ? '' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export class ApiError extends Error {}

export async function api(method, path, body) {
  const res = await fetch(`/api/admin${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') {
    window.dispatchEvent(new Event('admin:logout'));
    throw new ApiError('Please log in.');
  }
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`);
  return data;
}
export const GET = (p) => api('GET', p);
export const POST = (p, b = {}) => api('POST', p, b);
export const PUT = (p, b = {}) => api('PUT', p, b);
export const DEL = (p) => api('DELETE', p);

let toastTimer;
export function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = isError ? 'err' : '';
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 5000 : 2500);
}

// Open a modal. `actions` handle clicks on [data-mact] inside it; returns a close function.
export function modal(html, actions = {}) {
  const dlg = document.getElementById('modal');
  const body = document.getElementById('modal-body');
  body.innerHTML = html;
  const close = () => dlg.close();
  body.onclick = (e) => {
    const el = e.target.closest('[data-mact]');
    if (!el) return;
    e.preventDefault();
    if (el.dataset.mact === 'close') return close();
    Promise.resolve(actions[el.dataset.mact]?.(el.dataset, el, close)).catch((err) => toast(err.message, true));
  };
  body.onsubmit = (e) => {
    e.preventDefault();
    Promise.resolve(actions.submit?.(e.target, close)).catch((err) => toast(err.message, true));
  };
  if (!dlg.open) dlg.showModal(); // already open: just swap what's in it (one pop-up leading to another)
  body.querySelector('input:not([type=hidden]), select, textarea')?.focus();
  return close;
}

export function confirmBox(message, okLabel = 'Yes') {
  return new Promise((resolve) => {
    const dlg = document.getElementById('modal');
    modal(`<p>${esc(message)}</p><div class="modal-actions"><button class="btn-light" data-mact="no">Cancel</button><button data-mact="yes">${esc(okLabel)}</button></div>`, {
      yes: (_, __, close) => { close(); resolve(true); },
      no: (_, __, close) => { close(); resolve(false); },
    });
    dlg.addEventListener('close', () => resolve(false), { once: true });
  });
}

// Read a form into a plain object. Checkboxes -> booleans.
export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
    else out[el.name] = el.value;
  }
  return out;
}

export function readImage(file, maxSize = 1600, forceJpeg = false) {
  // Downscale big photos in the browser before upload.
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(file.type === 'image/png' && !forceJpeg ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.88));
    };
    img.onerror = () => reject(new Error(/hei[cf]$/i.test(file.name) ? `${file.name}: iPhone HEIC photos can't be read here. Export them as JPG, or add them from Google Photos.` : `${file.name} is not a photo this browser can read.`));
    img.src = URL.createObjectURL(file);
  });
}

export function pickFiles(accept = 'image/*') {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = true;
    input.onchange = () => resolve([...input.files]);
    input.click();
  });
}

export function pickFile(accept = 'image/*') {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files[0] || null);
    input.click();
  });
}

export const opt = (value, label, selected) => `<option value="${esc(value)}" ${String(value) === String(selected ?? '') ? 'selected' : ''}>${esc(label)}</option>`;

export function statusTag(g) {
  if (g.cancelled_at) return '<span class="tag">Cancelled</span>';
  if (g.status === 'completed') return g.escaped === 1 ? '<span class="tag ok">Escaped</span>' : g.escaped === 0 ? '<span class="tag danger">Didn\'t escape</span>' : '<span class="tag ok">Completed</span>';
  return '<span class="tag warn">Open</span>';
}
