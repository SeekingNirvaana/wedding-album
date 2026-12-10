// Progressive photo loading, the way Instagram and Facebook do it: a tiny blurred preview straight away,
// then a sharper version for photos on or near the screen, and the sharpest one once someone stays on a photo.
// How far ahead to load, how many at once and when to go sharper all follow the measured download speed.
import { down, device } from './core.js';

// margin: how far beyond the screen (px) thumbnails start loading
// conc: downloads at once
// tileDwell: ms a grid photo must stay on screen before a sharper copy is fetched (0 = never)
// viewDwell: ms to wait on a photo in the viewer before fetching the 1280px copy (lets fast swipes skip it)
// fullDwell: ms on a photo in the viewer before the full-size copy is fetched (0 = only when zooming)
// ahead: neighbouring photos to fetch in the viewer, and at which size
const PLANS = {
  fast: { margin: 2200, conc: 6, tileDwell: 500, viewDwell: 0, fullDwell: 600, ahead: 2, aheadSize: 'view' },
  good: { margin: 1100, conc: 4, tileDwell: 1500, viewDwell: 0, fullDwell: 2000, ahead: 1, aheadSize: 'view' },
  slow: { margin: 450, conc: 2, tileDwell: 0, viewDwell: 250, fullDwell: 5000, ahead: 1, aheadSize: 'thumb' },
  poor: { margin: 120, conc: 1, tileDwell: 0, viewDwell: 700, fullDwell: 0, ahead: 1, aheadSize: 'thumb' },
};
export const plan = () => PLANS[device.saveData && down.tier() !== 'poor' ? 'slow' : down.tier()];

export const LEVEL = { lq: 0, thumb: 1, view: 2, full: 3 };
export const urlFor = (id, size) => `/img/${size}/${id}.jpg`;

// The sharpest copy of each photo already downloaded in this visit, so going back to a photo shows it at once
const best = new Map();
export const bestOf = (id) => best.get(id) || null;
export function noteLoaded(id, size) {
  const b = best.get(id);
  if (!b || b.level < LEVEL[size]) best.set(id, { level: LEVEL[size], size, src: urlFor(id, size) });
}

/** Downloads and decodes one image before it is shown, so a swap never flashes. Retries once on a dropped connection. */
export function fetchImage(src, { priority } = {}) {
  const img = new Image();
  img.decoding = 'async';
  if (priority) try { img.fetchPriority = priority; } catch { /* older browsers */ }
  let stop = null, tries = 0, timer = 0;
  const promise = new Promise((resolve, reject) => {
    stop = () => { clearTimeout(timer); img.onload = img.onerror = null; img.removeAttribute('src'); reject(new Error('cancelled')); };
    img.onload = () => (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(() => resolve(img));
    img.onerror = () => {
      if (++tries > 1) { reject(new Error('failed')); return; }
      timer = setTimeout(() => { img.src = src + (src.includes('?') ? '&' : '?') + 'r=1'; }, 1500);
    };
    img.src = src;
  });
  promise.catch(() => {});
  return { promise, cancel: () => stop?.() };
}

// ---------------- scrolling ----------------
// Fast flicks on a slow connection should not start downloads for photos that fly past.
let lastY = 0, lastT = 0, speed = 0, lastScroll = 0;
const onScrollFns = new Set();
document.addEventListener('scroll', () => {
  const t = performance.now(), y = window.scrollY;
  if (t - lastT > 0) speed = Math.abs(y - lastY) / (t - lastT) * 1000; // px per second
  lastY = y; lastT = t; lastScroll = t;
  onScrollFns.forEach((f) => f());
}, { passive: true, capture: true });
export const scrolling = () => performance.now() - lastScroll < 140;
export const flinging = () => scrolling() && speed > 2500;
export const onScroll = (f) => { onScrollFns.add(f); return () => onScrollFns.delete(f); };

/**
 * Priority download queue. Each job has prio() (lower first; Infinity = not now) and run() → Promise.
 * Jobs are re-ranked every time a slot frees up or the page scrolls, so the photos nearest the screen always go first.
 */
export function createQueue() {
  const jobs = new Set();
  let active = 0, raf = 0, later = 0;
  function pump() {
    raf = 0;
    const p = plan();
    if (flinging() && p.conc <= 2) { clearTimeout(later); later = setTimeout(schedule, 160); return; }
    while (active < p.conc && jobs.size) {
      let pick = null, pv = Infinity;
      for (const j of jobs) {
        if (j.dead?.()) { jobs.delete(j); continue; }
        const v = j.prio();
        if (v < pv) { pv = v; pick = j; }
      }
      if (!pick) break;
      jobs.delete(pick);
      active++;
      Promise.resolve().then(pick.run).catch(() => {}).finally(() => { active--; schedule(); });
    }
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(pump); }
  down.on(schedule);
  return {
    add(job) { jobs.add(job); schedule(); },
    remove(job) { jobs.delete(job); },
    has: (job) => jobs.has(job),
    schedule,
  };
}

/** Distance in px from an element to the visible screen (0 when on screen). */
export function distanceToScreen(el) {
  const r = el.getBoundingClientRect();
  const vh = window.innerHeight;
  if (r.bottom < 0) return -r.bottom;
  if (r.top > vh) return r.top - vh;
  return 0;
}
