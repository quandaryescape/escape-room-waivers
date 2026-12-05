// The photo editor: move and zoom a team photo inside its frame. Zooming out adds space around
// it (a soft, blurred copy of the photo, or white, or black); zooming in crops. The server keeps
// the original and draws the edit into every copy (results email, game page, social posts).
//
// The edit is a box over the original photo, in fractions of its width and height. The box can
// reach past the photo's edges: that's the added space. It always has the frame's shape.

import { esc, GET, PUT, toast, modal } from './core.js';

const STAGE_W = 960;                  // drawing size of the preview (shown scaled to fit)
const ZOOM_MIN = 0.25, ZOOM_MAX = 4;  // 1 = the photo just fills the frame
const FILL_NAMES = { blur: 'Blurred photo', white: 'White', black: 'Black' };

const loadImage = (src) => new Promise((ok, fail) => {
  const img = new Image();
  img.onload = () => ok(img);
  img.onerror = () => fail(new Error("The photo couldn't be loaded. Try again."));
  img.src = src;
});
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// onSaved: after a save (or going back to automatic). onBack: instead of closing (e.g. back to the
// photos pop-up it was opened from).
export async function openPhotoEditor(photoId, { onSaved, onBack } = {}) {
  const dlg = document.getElementById('modal');
  const nested = dlg.open;
  const info = await GET(`/photos/${photoId}/edit`);
  const W = info.width, H = info.height, A = info.aspect;

  // The whole picture (a banner's border and bar included) and the photo's window inside it.
  const CW = STAGE_W, CH = Math.round(CW / (info.kind === 'banner' ? W / H : A));
  let win = { x: 0, y: 0, w: CW, h: CH };
  if (info.kind === 'banner') {
    const b = (CW * info.banner.borderWidth) / 100, bar = (CH * info.banner.barHeight) / 100;
    win = { x: b, y: b, w: CW - 2 * b, h: CH - 2 * b - bar };
  }
  // The box when the photo exactly fills the window (zoom 1).
  const cover = W / H > A ? { w: (A * H) / W, h: 1 } : { w: 1, h: W / A / H };
  let box = { ...info.box };
  let fill = info.fill;
  let changed = false;

  const hint = {
    frame: 'Your frame is drawn on top, as guests will see it.',
    banner: 'The border and banner go around it.',
    none: '',
  }[info.kind];
  const close = modal(`
    <div class="pe">
      <div class="pe-head">
        <h2>Edit photo</h2>
        <p class="muted small">Drag to move it. Zoom out to add space around it, or in to crop. ${hint}</p>
      </div>
      <div class="pe-stage">
        <canvas width="${CW}" height="${CH}" tabindex="0" aria-label="The photo in its frame. Drag to move; use the zoom slider, mouse wheel or a pinch to zoom; arrow keys nudge it."></canvas>
        <div class="pe-loading">Loading photo...</div>
      </div>
      <div class="pe-bar">
        <div class="pe-zoom">
          <button type="button" class="btn-light btn-sm pe-icon" data-mact="zoomOut" aria-label="Zoom out" title="Zoom out (adds space)">&minus;</button>
          <input type="range" min="-200" max="200" step="1" value="0" aria-label="Zoom">
          <button type="button" class="btn-light btn-sm pe-icon" data-mact="zoomIn" aria-label="Zoom in" title="Zoom in (crops)">+</button>
          <span class="pe-zoom-val">100%</span>
        </div>
        <div class="pe-quick">
          <button type="button" class="btn-light btn-sm" data-mact="fillFrame" title="As big as it can be with no added space">${info.kind === 'frame' ? 'Fill the frame' : 'Fill'}</button>
          <button type="button" class="btn-light btn-sm" data-mact="wholePhoto" title="All of the photo, with space around it">Whole photo</button>
          <button type="button" class="btn-light btn-sm" data-mact="headroom" title="Moves the photo down a little, adding space above it">More space on top</button>
        </div>
      </div>
      <div class="pe-fill">
        <span class="f-label">Added space</span>
        <div class="seg" role="group" aria-label="Added space">${Object.entries(FILL_NAMES).map(([k, label]) => `<button type="button" data-mact="fill" data-fill="${k}" class="${k === fill ? 'on' : ''}" aria-pressed="${k === fill}">${esc(label)}</button>`).join('')}</div>
      </div>
      <div class="modal-actions pe-actions">
        <button type="button" class="link small" data-mact="reset" ${info.edited ? '' : 'hidden'} title="Forget this edit; the photo is fitted automatically again">Undo my edits</button>
        <span class="pe-grow"></span>
        <button type="button" class="btn-light" data-mact="cancel">Cancel</button>
        <button type="button" data-mact="save">Save</button>
      </div>
    </div>`, {
    zoomIn: () => { setZoom(zoom() * 1.15); },
    zoomOut: () => { setZoom(zoom() / 1.15); },
    fillFrame: () => {
      const c = centre();
      box = { x: clamp(c.x - cover.w / 2, 0, 1 - cover.w), y: clamp(c.y - cover.h / 2, 0, 1 - cover.h), w: cover.w, h: cover.h };
      touched();
    },
    wholePhoto: () => {
      const z = Math.min(cover.w, cover.h); // the zoom where the whole photo just fits
      box = { w: cover.w / z, h: cover.h / z, x: 0, y: 0 };
      box.x = (1 - box.w) / 2; box.y = (1 - box.h) / 2;
      touched();
    },
    headroom: () => { move(0, 0.06); },
    fill: (d, el) => {
      fill = d.fill;
      el.parentElement.querySelectorAll('button').forEach((b) => { b.classList.toggle('on', b === el); b.setAttribute('aria-pressed', String(b === el)); });
      touched();
    },
    cancel: () => finish(),
    async save(_, btn) {
      if (!changed && !info.edited) return finish(); // nothing to keep: it stays automatic
      btn.disabled = true;
      try {
        await PUT(`/photos/${photoId}/edit`, { box, fill });
        toast('Photo saved');
        onSaved?.();
        finish();
      } finally { btn.disabled = false; }
    },
    async reset(_, btn) {
      btn.disabled = true;
      try {
        await PUT(`/photos/${photoId}/edit`, { reset: true });
        toast('Back to the automatic fit');
        onSaved?.();
        finish();
      } finally { btn.disabled = false; }
    },
  });
  function finish() { if (onBack) onBack(); else close(); }
  if (!nested) {
    dlg.classList.add('wide');
    dlg.addEventListener('close', () => dlg.classList.remove('wide'), { once: true });
  }

  const body = document.getElementById('modal-body');
  const canvas = body.querySelector('.pe-stage canvas');
  const range = body.querySelector('.pe-zoom input');
  const zoomVal = body.querySelector('.pe-zoom-val');
  const ctx = canvas.getContext('2d');
  let img, frame = null;
  try {
    [img, frame] = await Promise.all([
      loadImage(`/api/admin/photos/${photoId}/image?original=1`),
      info.frame ? loadImage(info.frame).catch(() => null) : null,
    ]);
  } catch (err) {
    body.querySelector('.pe-loading').textContent = err.message;
    return;
  }
  if (!canvas.isConnected) return; // closed while loading
  body.querySelector('.pe-loading').remove();

  // The blurred backdrop for added space: the whole photo covering the window, shrunk a lot and
  // stretched back (the same way the server draws it).
  const soft = document.createElement('canvas');
  soft.width = Math.max(8, Math.round(win.w / 12));
  soft.height = Math.max(8, Math.round(win.h / 12));
  {
    const s = soft.getContext('2d');
    const k = Math.max(soft.width / W, soft.height / H);
    s.filter = 'blur(1px)';
    s.drawImage(img, (soft.width - W * k) / 2, (soft.height - H * k) / 2, W * k, H * k);
  }

  function draw() {
    ctx.clearRect(0, 0, CW, CH);
    if (info.banner) { ctx.fillStyle = info.banner.barColor; ctx.fillRect(0, 0, CW, CH); }
    ctx.save();
    ctx.beginPath();
    ctx.rect(win.x, win.y, win.w, win.h);
    ctx.clip();
    if (fill === 'blur') {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(soft, win.x, win.y, win.w, win.h);
      ctx.fillStyle = 'rgba(0,0,0,.18)';
    } else {
      ctx.fillStyle = fill === 'white' ? '#fff' : '#000';
    }
    ctx.fillRect(win.x, win.y, win.w, win.h);
    const s = win.w / (box.w * W);
    ctx.drawImage(img, win.x - box.x * W * s, win.y - box.y * H * s, W * s, H * s);
    ctx.restore();
    if (frame) ctx.drawImage(frame, 0, 0, CW, CH);
    const z = zoom();
    range.value = String(Math.round(Math.log2(z) * 100));
    zoomVal.textContent = `${Math.round(z * 100)}%`;
  }
  let queued = false;
  const redraw = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; draw(); }); } };

  function zoom() { return cover.w / box.w; }
  function centre() { return { x: box.x + box.w / 2, y: box.y + box.h / 2 }; }
  // Keep at least a little of the photo in the frame.
  function keepInView() {
    const mx = Math.max(0.03, Math.min(1, box.w) * 0.15), my = Math.max(0.03, Math.min(1, box.h) * 0.15);
    box.x = clamp(box.x, mx - box.w, 1 - mx);
    box.y = clamp(box.y, my - box.h, 1 - my);
  }
  function touched() { changed = true; keepInView(); redraw(); }
  function setZoom(z) {
    const c = centre();
    z = clamp(z, ZOOM_MIN, ZOOM_MAX);
    box = { w: cover.w / z, h: cover.h / z, x: 0, y: 0 };
    box.x = c.x - box.w / 2;
    box.y = c.y - box.h / 2;
    touched();
  }
  // dx, dy: how far the photo moves, as a share of the window (right/down positive).
  function move(dx, dy) { box.x -= dx * box.w; box.y -= dy * box.h; touched(); }

  range.addEventListener('input', () => setZoom(2 ** (Number(range.value) / 100)));

  // Drag to move; two fingers pinch to zoom; the wheel zooms; arrow keys nudge.
  const pointers = new Map();
  let pinch = null;
  const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) pinch = { d: spread(), z: zoom() };
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const k = CW / canvas.getBoundingClientRect().width; // stage pixels per screen pixel
    if (pointers.size === 1) move(((e.clientX - p.x) * k) / win.w, ((e.clientY - p.y) * k) / win.h);
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 2 && pinch) setZoom((pinch.z * spread()) / pinch.d);
  });
  const lift = (e) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); setZoom(zoom() * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const keys = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (keys[e.key]) { e.preventDefault(); move(...keys[e.key]); } else if (e.key === '+' || e.key === '=') setZoom(zoom() * 1.1);
    else if (e.key === '-') setZoom(zoom() / 1.1);
  });

  draw();
  canvas.focus({ preventScroll: true });
}
