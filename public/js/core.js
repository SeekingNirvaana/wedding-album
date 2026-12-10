// API client, network-quality estimate, device capability, small DOM helpers, sounds.

export class ApiError extends Error {
  constructor(status, data) { super(data?.error || `Request failed (${status})`); this.status = status; this.data = data || {}; }
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const init = { method, credentials: 'same-origin', signal, headers: {} };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  let res;
  // Reads are retried on a dropped or failed connection (common on patchy networks), so one hiccup is not shown as offline
  const tries = method === 'GET' && !signal ? 3 : 1;
  for (let i = 0; i < tries; i++) {
    try { res = await fetch(path, init); break; } catch (e) {
      if (signal?.aborted || i === tries - 1) throw new ApiError(0, { error: 'offline' });
      await new Promise((r) => setTimeout(r, 800 * 3 ** i));
    }
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export const thumbUrl = (id) => `/img/thumb/${id}.jpg`;
export const viewUrl = (id) => `/img/view/${id}.jpg`;
export const fullUrl = (id) => `/img/full/${id}.jpg`;
export const dlUrl = (id) => `/img/full/${id}.jpg?dl=1`;
export const cropUrl = (faceId) => `/img/crop/${faceId}.jpg`;

// ---------------- device ----------------
export const device = (() => {
  const mem = navigator.deviceMemory || 4;
  const cores = navigator.hardwareConcurrency || 4;
  const saveData = !!navigator.connection?.saveData;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lite = mem <= 2 || cores <= 4 && mem <= 3 || saveData || reduced;
  return { mem, cores, saveData, lite, ios: /iP(hone|ad|od)/.test(navigator.userAgent) };
})();

// ---------------- network quality (adaptive upload/view) ----------------
// Tiers: fast >3 Mbps, good 1-3, slow 0.3-1, poor <0.3
export const TIERS = {
  fast: { edge: 2560, q: 0.88, conc: 3 },
  good: { edge: 2048, q: 0.85, conc: 2 },
  slow: { edge: 1600, q: 0.8, conc: 1 },
  poor: { edge: 1280, q: 0.75, conc: 1 },
};
const ORDER = ['poor', 'slow', 'good', 'fast'];

export const net = (() => {
  let mbps = null;
  let current = null;
  let upStreak = 0;
  const listeners = new Set();

  function fromHints() {
    const c = navigator.connection;
    if (!c) return 'good';
    if (c.saveData) return 'slow';
    const et = c.effectiveType;
    if (et === 'slow-2g' || et === '2g') return 'poor';
    if (et === '3g') return 'slow';
    if (typeof c.downlink === 'number' && c.downlink >= 5) return 'fast';
    return 'good';
  }
  const tierOf = (m) => (m > 3 ? 'fast' : m > 1 ? 'good' : m > 0.3 ? 'slow' : 'poor');

  return {
    tier() { return current || fromHints(); },
    settings() { return TIERS[this.tier()]; },
    online: () => navigator.onLine !== false,
    onWifi() { const c = navigator.connection; return c && c.type ? c.type === 'wifi' || c.type === 'ethernet' : null; },
    /** Record an upload: bytes sent, milliseconds taken. Step down fast, step up slowly. */
    record(bytes, ms) {
      if (ms < 50 || bytes < 20_000) return;
      const sample = (bytes * 8) / (ms / 1000) / 1e6;
      mbps = mbps == null ? sample : mbps * 0.6 + sample * 0.4;
      const target = tierOf(mbps);
      const cur = this.tier();
      if (ORDER.indexOf(target) < ORDER.indexOf(cur)) { current = target; upStreak = 0; }
      else if (ORDER.indexOf(target) > ORDER.indexOf(cur)) {
        if (++upStreak >= 3) { current = ORDER[ORDER.indexOf(cur) + 1]; upStreak = 0; }
      } else upStreak = 0;
      if (current !== cur) listeners.forEach((f) => f(current));
    },
    mbps: () => mbps,
    on(f) { listeners.add(f); },
  };
})();

// ---------------- download speed (adaptive photo loading) ----------------
// Measured from the photos this phone actually downloads, so it reflects the real path to the site,
// not just what the phone reports. Overlapping downloads are counted once, so parallel loads do not look slow.
export const down = (() => {
  const W = 10_000; // look at the last 10 s of downloads
  let samples = [];
  let mbps = null, current = null, upStreak = 0;
  const listeners = new Set();
  const tierOf = (m) => (m > 4 ? 'fast' : m > 1.2 ? 'good' : m > 0.35 ? 'slow' : 'poor');
  function hint() {
    const c = navigator.connection;
    if (!c) return 'good';
    if (c.saveData) return 'slow';
    const et = c.effectiveType;
    if (et === 'slow-2g' || et === '2g') return 'poor';
    if (et === '3g') return 'slow';
    if (typeof c.rtt === 'number' && c.rtt > 600) return 'slow';
    if (typeof c.downlink === 'number' && c.downlink >= 5) return 'fast';
    return 'good';
  }
  function measure() {
    const now = performance.now();
    samples = samples.filter((x) => now - x.end < W);
    if (samples.length < 2) return;
    let bytes = 0, busy = 0, until = 0;
    for (const x of [...samples].sort((a, b) => a.start - b.start)) {
      bytes += x.bytes;
      const s = Math.max(x.start, until);
      if (x.end > s) { busy += x.end - s; until = x.end; }
    }
    if (busy < 150 || bytes < 40_000) return;
    const m = (bytes * 8) / (busy / 1000) / 1e6;
    mbps = mbps == null ? m : mbps * 0.5 + m * 0.5;
    const target = tierOf(mbps);
    const cur = current || hint();
    const order = ['poor', 'slow', 'good', 'fast'];
    let next = cur;
    // First real measurement wins; after that step down at once, step up only after a steady run
    if (!current) next = target;
    else if (order.indexOf(target) < order.indexOf(cur)) { next = target; upStreak = 0; }
    else if (order.indexOf(target) > order.indexOf(cur)) { if (++upStreak >= 3) { next = order[order.indexOf(cur) + 1]; upStreak = 0; } }
    else upStreak = 0;
    if (navigator.connection?.saveData && order.indexOf(next) > 1) next = 'slow';
    current = next;
    if (next !== cur) listeners.forEach((f) => f(next));
  }
  try {
    new PerformanceObserver((list) => {
      let added = false;
      for (const e of list.getEntries()) {
        if (!e.name.includes('/img/') && !e.name.includes('/api/photos')) continue;
        const bytes = e.encodedBodySize || e.transferSize || 0;
        const start = e.requestStart || e.startTime;
        // Very quick answers come from the phone's own cache and say nothing about the network
        if (bytes < 8_000 || e.responseEnd - start < 40) continue;
        samples.push({ start, end: e.responseEnd, bytes });
        added = true;
      }
      if (added) measure();
    }).observe({ type: 'resource', buffered: true });
  } catch { /* older browsers: phone hints only */ }
  navigator.connection?.addEventListener?.('change', () => { if (!current) listeners.forEach((f) => f(hint())); });
  return {
    tier: () => current || hint(),
    mbps: () => mbps,
    on(f) { listeners.add(f); },
  };
})();

// ---------------- DOM ----------------
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only ever used with static strings
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

/** replaceChildren that skips null/false children (conditional UI) */
export function fill(el, ...kids) { el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false)); return el; }

export function toast(msg, ms = 3200) {
  const el = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 400); }, ms);
}

export function sheet(content, { onClose } = {}) {
  const wrap = h('div', { class: 'sheet-wrap' });
  const panel = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'grab' }), content);
  const close = () => { wrap.classList.remove('open'); setTimeout(() => { wrap.remove(); if (!document.querySelector('.sheet-wrap')) document.body.classList.remove('sheet-open'); }, 300); onClose?.(); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.append(panel);
  document.body.append(wrap);
  document.body.classList.add('sheet-open');
  sound.play('whoosh');
  requestAnimationFrame(() => wrap.classList.add('open'));
  return { close, panel };
}

export function petals(n = 18) {
  if (device.lite) return;
  const box = h('div', { class: 'petals', 'aria-hidden': 'true' });
  const kinds = ['', 'rose', 'jasmine'];
  for (let i = 0; i < n; i++) {
    const p = h('i', { class: kinds[i % 3] });
    p.style.left = Math.random() * 100 + '%';
    p.style.animationDelay = Math.random() * 1.2 + 's';
    p.style.animationDuration = 2.6 + Math.random() * 2 + 's';
    p.style.transform = `scale(${0.6 + Math.random() * 0.8})`;
    box.append(p);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 5200);
}

// ---------------- sounds (synthesised by scripts/make-sounds.py) ----------------
// On by default; the Profile switch turns them off. Browsers only allow sound after the first tap.
const sounds = {};
const VOL = { welcome: 0.75, found: 0.8, bell: 0.6, tap: 0.35, shutter: 0.6, whoosh: 0.35 };
export const sound = {
  enabled() { try { return localStorage.getItem('wa_sound') !== '0'; } catch { return true; } },
  set(on) { try { localStorage.setItem('wa_sound', on ? '1' : '0'); } catch { /* ignore */ } },
  preload() { if (device.saveData) return; for (const n of Object.keys(VOL)) { sounds[n] ||= Object.assign(new Audio(`/audio/${n}.mp3`), { preload: 'auto', volume: VOL[n] }); } },
  play(name) {
    if (!this.enabled()) return;
    try {
      const base = sounds[name] ||= Object.assign(new Audio(`/audio/${name}.mp3`), { volume: VOL[name] ?? 0.6 });
      // short sounds can overlap (fast taps), long ones restart
      const a = name === 'tap' || name === 'shutter' ? base.cloneNode() : base;
      a.volume = VOL[name] ?? 0.6;
      a.currentTime = 0;
      a.play().catch(() => {});
    } catch { /* missing file or blocked */ }
  },
};

export function haptic(pattern = 12) { try { navigator.vibrate?.(pattern); } catch { /* */ } }

export function fmtCount(n) { return n > 999 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n); }

