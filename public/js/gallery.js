// Photo grid with endless scroll, and a full-screen viewer with swipe, pinch-zoom, download and share.
import { h, thumbUrl, dlUrl, toast, api, device, sound, haptic } from './core.js';
import { plan, LEVEL, urlFor, bestOf, noteLoaded, fetchImage, createQueue, distanceToScreen, scrolling, onScroll } from './progressive.js';
import { fill } from './core.js';
import { t } from './i18n.js';

// Tells the server a guest looked at / saved / shared a photo (unique per guest; used for Highlights suggestions)
const sent = new Set();
function track(id, kind) {
  const k = id + kind;
  if (sent.has(k)) return;
  sent.add(k);
  fetch(`/api/photos/${id}/engage`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind }), keepalive: true }).catch(() => {});
}

export function createGallery({ mount, fetchPage, empty, canDelete, onDeleted, extraActions, mod = false }) {
  const grid = h('div', { class: 'grid' });
  const sentinel = h('div', { class: 'sentinel' });
  const photos = [];
  let next = undefined, loading = false, done = false;

  // ---- multi-select: long-press a photo or tap "Select" ----
  const selected = new Set();
  let selecting = false;
  const selBtn = h('button', { class: 'select-btn', hidden: true, onclick: () => (selecting ? exitSelect() : enterSelect()) }, h('i', { class: 'sel-ico', 'aria-hidden': 'true' }), h('span', {}, t('select')));
  const tools = h('div', { class: 'grid-tools' }, selBtn);
  const bar = h('div', { class: 'sel-bar', role: 'toolbar' });
  fill(mount, tools, grid, sentinel);

  function enterSelect(first) {
    selecting = true; grid.classList.add('selecting'); selBtn.lastChild.textContent = t('cancel'); haptic(15);
    hintDone();
    document.body.append(bar); requestAnimationFrame(() => bar.classList.add('show'));
    if (first) toggle(first);
    renderBar();
  }
  function exitSelect() {
    selecting = false; selected.clear(); grid.classList.remove('selecting'); selBtn.lastChild.textContent = t('select');
    grid.querySelectorAll('.tile.picked').forEach((el) => el.classList.remove('picked'));
    bar.classList.remove('show'); setTimeout(() => bar.remove(), 250);
  }
  function toggle(el) {
    const p = el._p;
    if (selected.has(p)) { selected.delete(p); el.classList.remove('picked'); } else { selected.add(p); el.classList.add('picked'); }
    haptic(6); renderBar();
  }
  function renderBar() {
    const list = [...selected];
    const n = list.length;
    const deletable = n && canDelete && list.every((p) => canDelete(p));
    const ready = list.filter((p) => p.status === 'ready');
    fill(bar,
      h('button', { class: 'sel-x', 'aria-label': t('cancel'), onclick: exitSelect }, '✕'),
      h('b', { class: 'sel-n' }, n ? `${n} ${t('selected')}` : t('tap_to_select')),
      h('button', { class: 'sel-act', onclick: selectAll }, t('select_all')),
      h('div', { class: 'sel-row' },
        h('button', { class: 'sel-act primary', disabled: !ready.length, onclick: () => (saveViaShare(ready.length) ? shareMany(ready) : download(ready)) }, '⤓ ' + t('download')),
        mod && n ? h('button', { class: 'sel-act', onclick: () => bulkAct('highlight', list) }, '★') : null,
        mod && n ? h('button', { class: 'sel-act', onclick: () => bulkAct('hide', list) }, t('hide')) : null,
        deletable ? h('button', { class: 'sel-act danger', onclick: () => bulkAct('delete', list) }, t('delete')) : null));
  }
  async function selectAll() {
    // load everything (up to 500) so "all" really means all
    while (!done && photos.length < 500) await load();
    grid.querySelectorAll('.tile').forEach((el) => { selected.add(el._p); el.classList.add('picked'); });
    renderBar();
  }
  // Phones: up to 20 photos go through the share sheet ("Save images" lands them in the gallery). Otherwise one zip.
  function saveViaShare(n) {
    const phone = /Android|iPhone|iPad/.test(navigator.userAgent);
    try { return phone && n <= 20 && navigator.canShare?.({ files: [new File([''], 'x.jpg', { type: 'image/jpeg' })] }); } catch { return false; }
  }
  async function download(list) {
    if (list.length === 1) { location.href = dlUrl(list[0].id); return; }
    // One zip per 100 photos, fetched one after another
    for (let k = 0; k < list.length; k += 100) {
      const ids = list.slice(k, k + 100).map((p) => p.id).join(',');
      const a = h('a', { href: `/api/photos/zip?ids=${ids}`, download: '' });
      document.body.append(a); a.click(); a.remove();
      if (k + 100 < list.length) await new Promise((r) => setTimeout(r, 2500));
    }
    list.forEach((p) => track(p.id, 'download'));
    toast(list.length > 100 ? t('zips_coming', { n: Math.ceil(list.length / 100) }) : t('zip_coming'));
  }
  async function shareMany(list) {
    let files;
    try {
      toast(t('preparing'));
      files = await Promise.all(list.map(async (p, k) => new File([await (await fetch(`/img/full/${p.id}.jpg`)).blob()], `anoop-sanghmitra-${k + 1}.jpg`, { type: 'image/jpeg' })));
    } catch { toast(t('offline')); return; }
    if (!navigator.canShare({ files })) return download(list);
    try { await navigator.share({ files }); list.forEach((p) => track(p.id, 'download')); exitSelect(); } catch { /* cancelled */ }
  }
  async function bulkAct(action, list) {
    if (action === 'delete' && !confirm(t('delete_many_q', { n: list.length }))) return;
    if (action === 'hide' && !confirm(t('hide_many_q', { n: list.length }))) return;
    try {
      await api('/api/photos/bulk', { method: 'POST', body: { action, ids: list.map((p) => p.id) } });
    } catch (e) { toast(e.message); return; }
    if (action === 'delete' || action === 'hide') {
      for (const p of list) { const k = photos.indexOf(p); if (k >= 0) photos.splice(k, 1); p._el?.remove(); }
      if (action === 'delete') list.forEach((p) => onDeleted?.(p));
      if (!photos.length && empty) fill(mount, empty());
    } else {
      list.forEach((p) => { p.highlight = true; if (!p._el.querySelector('.badge-star')) p._el.append(h('span', { class: 'badge-star', 'aria-hidden': 'true' })); });
    }
    sound.play(action === 'delete' ? 'tap' : 'bell');
    toast(t('done_n', { n: list.length }));
    exitSelect();
  }

  // One-time tip so people discover multi-select; disappears once they have used it (or after a few showings)
  let hintEl = null;
  function showHint() {
    let n = 0; try { if (localStorage.getItem('wa_sel_hint') === 'done') return; n = Number(localStorage.getItem('wa_sel_hint') || 0); } catch { return; }
    if (hintEl || n >= 3) return;
    try { localStorage.setItem('wa_sel_hint', String(n + 1)); } catch { /* */ }
    hintEl = h('button', { class: 'sel-hint', onclick: () => { hintDone(); enterSelect(); } },
      h('i', { class: 'hand', 'aria-hidden': 'true' }), h('span', {}, t('select_hint')), h('b', { 'aria-hidden': 'true' }, '✕'));
    hintEl.querySelector('b').addEventListener('click', (e) => { e.stopPropagation(); hintDone(); });
    tools.prepend(hintEl);
  }
  function hintDone() {
    try { localStorage.setItem('wa_sel_hint', 'done'); } catch { /* */ }
    if (hintEl) { hintEl.classList.add('gone'); const el = hintEl; setTimeout(() => el.remove(), 300); hintEl = null; }
  }

  // ---- progressive loading of grid photos ----
  // Every tile shows its tiny blurred preview (sent with the list, no extra download) at once.
  // Thumbnails load nearest-to-the-screen first, as far ahead as the connection allows.
  // On big or sharp screens, a photo that stays in view is swapped for a sharper copy.
  const queue = createQueue();
  const offScroll = onScroll(queue.schedule);
  const near = new IntersectionObserver((es) => {
    for (const e of es) {
      const p = e.target._p;
      if (!p || p._lvl >= LEVEL.thumb) continue;
      if (e.isIntersecting) queue.add(p._job); else queue.remove(p._job);
    }
  }, { rootMargin: '2400px 0px' });
  const seen = new IntersectionObserver((es) => {
    for (const e of es) {
      const p = e.target._p;
      if (!p) continue;
      p._visible = e.isIntersecting;
      if (e.isIntersecting) maybeSharpen(p); else { clearTimeout(p._dwell); if (p._sharp) queue.remove(p._sharp); }
    }
  }, { threshold: 0.6 });

  function thumbJob(p) {
    return {
      dead: () => !p._el?.isConnected,
      prio: () => {
        const d = distanceToScreen(p._el);
        return d > plan().margin ? Infinity : d;
      },
      run: () => new Promise((resolve) => {
        const img = p._img;
        const done = () => { img.onload = img.onerror = null; resolve(); };
        img.onload = () => {
          img.classList.add('in');
          if (p._lvl < LEVEL.thumb) p._lvl = LEVEL.thumb;
          noteLoaded(p.id, 'thumb');
          near.unobserve(p._el);
          done();
          if (p._visible) maybeSharpen(p);
        };
        // A failed thumbnail goes back in the queue for a later try
        img.onerror = () => { done(); setTimeout(() => queue.add(p._job), 4000); };
        img.src = thumbUrl(p.id);
      }),
    };
  }
  // Thumbnails are 480px on the long side. A tile wider than the thumbnail's short side (in screen pixels) looks soft.
  function needsSharper(p) {
    const short = p.w && p.h ? 480 * Math.min(p.w, p.h) / Math.max(p.w, p.h) : 360;
    return p._el.clientWidth * (window.devicePixelRatio || 1) > short * 1.15;
  }
  function maybeSharpen(p) {
    const pl = plan();
    if (!pl.tileDwell || p._lvl !== LEVEL.thumb || p.status !== 'ready' || !needsSharper(p)) return;
    clearTimeout(p._dwell);
    p._dwell = setTimeout(() => {
      if (!p._visible || p._lvl !== LEVEL.thumb) return;
      if (scrolling()) { maybeSharpen(p); return; }
      p._sharp = {
        dead: () => !p._el?.isConnected,
        prio: () => (p._visible ? 1e6 + distanceToScreen(p._el) : Infinity),
        run: async () => {
          const job = fetchImage(urlFor(p.id, 'view'), { priority: 'low' });
          await job.promise;
          noteLoaded(p.id, 'view');
          p._lvl = LEVEL.view;
          p._img.src = urlFor(p.id, 'view');
        },
      };
      queue.add(p._sharp);
    }, pl.tileDwell);
  }

  function tile(p, i) {
    const img = h('img', { alt: '', decoding: 'async' });
    const lq = p.lq ? h('i', { class: 'lq', 'aria-hidden': 'true', style: { backgroundImage: `url("${p.lq}")` } }) : null;
    p._img = img; p._lvl = p.lq ? LEVEL.lq : -1; p._job = thumbJob(p);
    const b = bestOf(p.id);
    if (b && b.level >= LEVEL.thumb) { img.src = b.src; img.classList.add('in'); p._lvl = b.level; }
    let pressTimer = null, longPressed = false;
    const el = h('button', { class: 'tile' + (p.status !== 'ready' ? ' pending' : '') + (lq ? ' has-lq' : ''), 'aria-label': 'Open photo', style: { '--d': `${(i % 15) * 35}ms` },
      onclick: (e) => {
        if (longPressed) { longPressed = false; return; }
        if (selecting) toggle(e.currentTarget); else openViewer(photos.indexOf(p), e.currentTarget);
      },
      onpointerdown: (e) => {
        longPressed = false; const target = e.currentTarget;
        pressTimer = setTimeout(() => { longPressed = true; if (selecting) toggle(target); else enterSelect(target); }, 450);
      },
      onpointerup: () => clearTimeout(pressTimer), onpointerleave: () => clearTimeout(pressTimer), onpointercancel: () => clearTimeout(pressTimer),
      oncontextmenu: (e) => e.preventDefault(),
    }, lq, img, h('i', { class: 'pick', 'aria-hidden': 'true' }));
    el._p = p; p._el = el;
    if (p._lvl < LEVEL.thumb) near.observe(el);
    seen.observe(el);
    if (p.highlight) el.append(h('span', { class: 'badge-star', 'aria-hidden': 'true' }));
    return el;
  }

  async function load() {
    if (loading || done) return;
    loading = true;
    grid.classList.add('loading');
    try {
      const res = await fetchPage(next);
      const start = photos.length;
      photos.push(...res.photos);
      grid.append(...res.photos.map((p, k) => tile(p, start + k)));
      next = res.next;
      if (!next) done = true;
      selBtn.hidden = !photos.length;
      if (photos.length >= 2) showHint();
      if (!photos.length && empty) fill(mount, empty());
    } catch (e) {
      if (!photos.length) fill(mount, h('p', { class: 'muted center pad' }, e.message));
      done = true;
    } finally {
      loading = false;
      grid.classList.remove('loading');
    }
  }

  const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && load(), { rootMargin: '800px' });
  io.observe(sentinel);
  load();

  function openViewer(startIndex, fromEl) {
    let i = startIndex;
    sound.play('tap'); haptic(6);
    const img = h('img', { class: 'v-img', alt: '' });
    const counter = h('span', { class: 'v-count' });
    const zoomBtn = h('button', { class: 'icon-btn v-zoom', 'aria-label': 'Zoom in' }, '+');
    const stage = h('div', { class: 'v-stage' }, img);
    const actions = h('div', { class: 'v-actions' });
    const wrap = h('div', { class: 'viewer', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'v-top' }, h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, '✕'), h('div', { class: 'v-right' }, zoomBtn, counter)),
      stage, actions);
    document.body.append(wrap);
    document.body.classList.add('noscroll');
    history.pushState({ viewer: true }, '');
    const onPop = () => close(true);
    window.addEventListener('popstate', onPop);

    let first = true;
    function render() {
      const p = photos[i];
      zoom = 1; tx = ty = 0; apply();
      // Show the sharpest copy already on the phone (or the blurred preview) at once, then keep improving it
      img.classList.add('in');
      const my = ++token;
      stopLoads();
      const b = bestOf(p.id);
      if (b) show(p, b.src, b.level);
      else if (p.lq) show(p, p.lq, LEVEL.lq);
      else show(p, thumbUrl(p.id), LEVEL.thumb);
      climb(p, my);
      if (first && fromEl && !device.lite) {
        first = false;
        const r = fromEl.getBoundingClientRect();
        requestAnimationFrame(() => {
          const s = stage.getBoundingClientRect();
          const size = Math.min(s.width, s.height);
          const k = r.width / size;
          img.animate([
            { transform: `translate(${r.left + r.width / 2 - (s.left + s.width / 2)}px, ${r.top + r.height / 2 - (s.top + s.height / 2)}px) scale(${k})`, borderRadius: '12px' },
            { transform: 'translate(0,0) scale(1)', borderRadius: '0px' },
          ], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
        });
      } else if (!first) {
        img.animate([{ opacity: 0.4, transform: 'scale(.97)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 220, easing: 'ease-out' });
      }
      first = false;
      counter.textContent = `${i + 1} / ${photos.length}${next ? '+' : ''}`;
      if (p.status === 'ready') track(p.id, 'view');
      fill(actions, 
        h('a', { class: 'pill-btn', href: dlUrl(p.id), download: '', onclick: () => track(p.id, 'download') }, t('download')),
        navigator.canShare ? h('button', { class: 'pill-btn', onclick: () => share(p) }, t('share')) : null,
        ...(extraActions ? extraActions(p, refreshTile) : []),
        canDelete && canDelete(p) ? h('button', { class: 'pill-btn danger', onclick: () => remove(p) }, t('delete')) : null,
      );
      if (i > photos.length - 6 && !done) load();
    }
    // ---- progressive quality in the viewer ----
    let token = 0, shown = -1, loads = [];
    const ahead = new Map(); // prefetches of neighbouring photos, kept while they stay neighbours
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    function show(p, src, level) {
      if (photos[i] !== p) return;
      img.src = src; shown = level;
      img.classList.toggle('lq', level === LEVEL.lq);
    }
    function stopLoads() { loads.forEach((l) => l.cancel()); loads = []; }
    async function get(p, size, my, priority) {
      if ((bestOf(p.id)?.level ?? -1) >= LEVEL[size]) { const b = bestOf(p.id); if (my === token && shown < b.level) show(p, b.src, b.level); return; }
      const job = fetchImage(urlFor(p.id, size), { priority });
      loads.push(job);
      await job.promise;
      noteLoaded(p.id, size);
      if (my === token && shown < LEVEL[size]) show(p, urlFor(p.id, size), LEVEL[size]);
    }
    // Does this screen show more detail than the 1280px copy has?
    const screenNeedsFull = () => { const s = stage.getBoundingClientRect(); return Math.max(s.width, s.height) * (window.devicePixelRatio || 1) > 1400; };
    async function climb(p, my) {
      if (p.status !== 'ready') return;
      const pl = plan();
      try {
        if ((bestOf(p.id)?.level ?? -1) < LEVEL.thumb) await get(p, 'thumb', my, 'high');
        if (pl.viewDwell) { await wait(pl.viewDwell); if (my !== token) return; }
        await get(p, 'view', my, 'high');
        if (my !== token) return;
        prefetchAround(my);
        if (pl.fullDwell && screenNeedsFull()) {
          await wait(pl.fullDwell);
          if (my === token) await get(p, 'full', my, 'low');
        }
      } catch { /* cancelled by a swipe, or the network dropped: what is on screen stays */ }
    }
    function wantFull() {
      const p = photos[i];
      if (p?.status === 'ready' && shown < LEVEL.full) get(p, 'full', token, 'high').catch(() => {});
    }
    let lastDir = 1;
    function prefetchAround(my) {
      const pl = plan();
      const want = new Map();
      for (let k = 1; k <= pl.ahead; k++) {
        for (const d of [lastDir * k, -lastDir * k]) {
          const q = photos[i + d];
          // behind the direction of travel only the nearest one, and only as a thumbnail
          const size = d === lastDir * k ? pl.aheadSize : 'thumb';
          if (q && q.status === 'ready' && (d === lastDir * k || k === 1)) want.set(q.id + size, { q, size });
        }
      }
      for (const [k, l] of ahead) if (!want.has(k)) { l.cancel(); ahead.delete(k); }
      for (const [k, { q, size }] of want) {
        if (ahead.has(k) || (bestOf(q.id)?.level ?? -1) >= LEVEL[size]) continue;
        const l = fetchImage(urlFor(q.id, size), { priority: 'low' });
        ahead.set(k, l);
        l.promise.then(() => noteLoaded(q.id, size), () => {}).finally(() => { if (my === token) ahead.delete(k); });
      }
    }
    function refreshTile() { render(); }
    function go(d) { const j = i + d; if (j >= 0 && j < photos.length) { i = j; lastDir = d > 0 ? 1 : -1; render(); } }
    function close(fromPop) {
      token++; stopLoads(); ahead.forEach((l) => l.cancel()); ahead.clear();
      window.removeEventListener('popstate', onPop);
      wrap.remove(); document.body.classList.remove('noscroll');
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('resize', onResize);
      if (!fromPop) history.back();
    }
    async function share(p) {
      try {
        const blob = await (await fetch(`/img/full/${p.id}.jpg`)).blob();
        const file = new File([blob], `anoop-sanghmitra-${p.id.slice(0, 8)}.jpg`, { type: 'image/jpeg' });
        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); track(p.id, 'share'); }
      } catch { /* cancelled */ }
    }
    async function remove(p) {
      if (!confirm(t('delete_q'))) return;
      try {
        await api(`/api/photos/${p.id}`, { method: 'DELETE' });
        const k = photos.indexOf(p); photos.splice(k, 1); p._el?.remove();
        onDeleted?.(p);
        if (!photos.length) return close();
        i = Math.min(i, photos.length - 1); render();
      } catch (e) { toast(e.message); }
    }

    // gestures: swipe to navigate, pinch / double-tap to zoom, drag when zoomed.
    // On a computer: scroll wheel or click to zoom at the pointer, drag to move around, + / - / 0 keys.
    let zoom = 1, tx = 0, ty = 0, start = null, pinch = null, lastTap = 0;
    const MAXZ = 5;
    // the photo's on-screen size at zoom 1 (object-fit: contain inside the stage)
    function fitted() {
      const s = stage.getBoundingClientRect();
      const nw = img.naturalWidth, nh = img.naturalHeight;
      if (!nw || !nh) return { s, w: s.width, h: s.height };
      const k = Math.min(s.width / nw, s.height / nh);
      return { s, w: nw * k, h: nh * k };
    }
    // keep the photo covering the screen while zoomed: no panning off into empty space
    function clamp() {
      const { s, w, h } = fitted();
      const mx = Math.max(0, (w * zoom - s.width) / 2), my = Math.max(0, (h * zoom - s.height) / 2);
      tx = Math.max(-mx, Math.min(mx, tx)); ty = Math.max(-my, Math.min(my, ty));
    }
    const apply = () => {
      clamp();
      img.style.transform = `translate(${tx}px, ${ty}px) scale(${zoom})`;
      stage.classList.toggle('zoomed', zoom > 1);
      zoomBtn.textContent = zoom > 1 ? '−' : '+';
      zoomBtn.setAttribute('aria-label', zoom > 1 ? 'Zoom out' : 'Zoom in');
    };
    // zoom to z keeping the point under (cx, cy) (screen coordinates) in place
    function zoomAt(z, cx, cy) {
      z = Math.max(1, Math.min(MAXZ, z));
      const s = stage.getBoundingClientRect();
      const px = cx - (s.left + s.width / 2), py = cy - (s.top + s.height / 2);
      tx = px - (z * (px - tx)) / zoom; ty = py - (z * (py - ty)) / zoom;
      zoom = z; if (zoom === 1) tx = ty = 0;
      apply();
      if (zoom > 1.3) wantFull();
    }
    function zoomCentre(z) { const s = stage.getBoundingClientRect(); zoomAt(z, s.left + s.width / 2, s.top + s.height / 2); }
    zoomBtn.onclick = () => zoomCentre(zoom > 1 ? 1 : 2.5);
    stage.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        const [a, b] = e.touches;
        pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: zoom, x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, tx, ty };
        start = null;
      } else {
        const tt = e.touches[0]; start = { x: tt.clientX, y: tt.clientY, tx, ty, time: Date.now() };
        if (Date.now() - lastTap < 280) { zoomAt(zoom > 1 ? 1 : 2.5, tt.clientX, tt.clientY); lastTap = 0; start = null; return; }
        lastTap = Date.now();
      }
    }, { passive: true });
    stage.addEventListener('touchmove', (e) => {
      if (pinch && e.touches.length === 2) {
        const [a, b] = e.touches;
        const z = pinch.z * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.d;
        // zoom around where the fingers started, and follow the fingers as they move
        zoom = pinch.z; tx = pinch.tx + (a.clientX + b.clientX) / 2 - pinch.x; ty = pinch.ty + (a.clientY + b.clientY) / 2 - pinch.y;
        zoomAt(z, pinch.x, pinch.y);
      } else if (start && zoom > 1) {
        const tt = e.touches[0]; tx = start.tx + tt.clientX - start.x; ty = start.ty + tt.clientY - start.y; apply();
      }
    }, { passive: true });
    stage.addEventListener('touchend', (e) => {
      if (pinch) { if (e.touches.length) return; pinch = null; if (zoom < 1.05) { zoom = 1; tx = ty = 0; apply(); } return; }
      if (!start || zoom > 1) { start = null; return; }
      const tt = e.changedTouches[0]; const dx = tt.clientX - start.x, dy = tt.clientY - start.y;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) go(dx < 0 ? 1 : -1);
      else if (dy > 110 && Math.abs(dy) > Math.abs(dx) * 1.4) close();
      start = null;
    });
    // mouse / trackpad
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      // wheel / trackpad pinch zooms at the pointer; once zoomed, a two-finger trackpad swipe sideways pans
      if (zoom > 1 && !e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) { tx -= e.deltaX; apply(); return; }
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      zoomAt(zoom * Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0025)), e.clientX, e.clientY);
    }, { passive: false });
    let drag = null;
    stage.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      e.preventDefault();
      drag = { x: e.clientX, y: e.clientY, tx, ty, moved: false };
    });
    const onMove = (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (zoom > 1 && drag.moved) { tx = drag.tx + dx; ty = drag.ty + dy; stage.classList.add('dragging'); apply(); }
    };
    const onUp = (e) => {
      if (!drag) return;
      const d = drag; drag = null; stage.classList.remove('dragging');
      if (d.moved) {
        // not zoomed: a sideways drag flips photos, like a swipe on a phone
        const dx = e.clientX - d.x, dy = e.clientY - d.y;
        if (zoom === 1 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) go(dx < 0 ? 1 : -1);
        return;
      }
      zoomAt(zoom > 1 ? 1 : 2.5, e.clientX, e.clientY);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    const onResize = () => apply();
    window.addEventListener('resize', onResize);
    const onKey = (e) => {
      if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'Escape') close();
      else if (e.key === '+' || e.key === '=') zoomCentre(zoom * 1.5);
      else if (e.key === '-' || e.key === '_') zoomCentre(zoom / 1.5);
      else if (e.key === '0') zoomCentre(1);
    };
    document.addEventListener('keydown', onKey);
    render();
  }

  return { reload() { if (selecting) exitSelect(); photos.length = 0; next = undefined; done = false; grid.replaceChildren(); fill(mount, tools, grid, sentinel); load(); }, photos, exitSelect };
}
