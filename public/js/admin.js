import { api, h, fill, toast, thumbUrl, cropUrl } from './core.js';
import * as uploader from './uploader.js';
import qrcode from '/vendor/qrcode.mjs';

const root = document.getElementById('admin');
let config = null;
const state = {};
const fmtDate = (t) => (t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–');
const fmtBytes = (b) => (b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(0) + ' MB');

function adminCannotReach() {
  // A slow or failed connection is not a sign-out: stay on admin and try again
  fill(root, h('div', { class: 'card center' }, h('h2', {}, 'Can’t reach the album'),
    h('p', { class: 'muted' }, 'The connection is slow or dropped. Trying again in 10 seconds.'),
    h('button', { class: 'btn primary wide', onclick: () => { clearTimeout(adminRetry); boot(); } }, 'Try again')));
  clearTimeout(adminRetry);
  adminRetry = setTimeout(boot, 10_000);
}
let adminRetry = null;

async function boot() {
  const meAsk = api('/api/me');
  meAsk.catch(() => {});
  try { config = await api('/api/config'); } catch { return adminCannotReach(); }
  uploader.setConfig(config);
  let me;
  try { me = await meAsk; } catch (e) {
    if (e.status === 401) { location.href = '/'; return; }
    return adminCannotReach();
  }
  if (me.user.role !== 'admin') {
    if (me.canModerate) return helperShell();
    fill(root, h('p', { class: 'pad center' }, 'Admins only.')); return;
  }
  if (!me.isAdmin) return unlock();
  shell();
}

function unlock() {
  const code = h('input', { class: 'field', type: 'password', autocomplete: 'current-password', placeholder: 'Admin passcode' });
  const err = h('p', { class: 'err' });
  fill(root, h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault();
    try { await api('/api/admin/unlock', { method: 'POST', body: { code: code.value } }); shell(); } catch (e2) { err.textContent = e2.message; }
  } }, h('h2', {}, 'Admin'), h('p', { class: 'muted' }, 'Enter the admin passcode. It stays unlocked on this phone for 12 hours.'), code, err, h('button', { class: 'btn primary wide' }, 'Unlock')));
}

const TABS = ['Overview', 'People', 'Sharing', 'Faces', 'Suggested', 'Photos', 'Family', 'Flags', 'Upload', 'Share', 'Log'];
let MOD = '/api/admin'; // helpers use /api/mod for the few things they may do
let body;
function shell() {
  body = h('div');
  const nav = h('div', { class: 'chips admin-tabs' }, TABS.map((t, i) => h('button', { class: 'chip' + (i ? '' : ' on'), onclick: (e) => {
    nav.querySelectorAll('.chip').forEach((c) => c.classList.remove('on')); e.currentTarget.classList.add('on'); show(t);
  } }, t)));
  fill(root, h('header', { class: 'top' }, h('div', {}, h('p', { class: 'dev-line small' }, '॥ शुभ विवाह ॥'), h('p', { class: 'top-names' }, 'Album admin')),
    h('a', { class: 'link-btn', href: '/' }, 'Album')), nav, body);
  show('Overview');
}

function show(tab) {
  document.querySelectorAll('.admin-tabs .chip').forEach((c, i) => c.classList.toggle('on', TABS[i] === tab));
  ({ Overview, People, Sharing, Faces, Suggested, Photos, Family, Flags, Upload, Share, Log })[tab]();
}

async function Overview() {
  const o = await api('/api/admin/overview');
  const s = o.settings;
  const stat = (label, val, sub) => h('div', { class: 'stat' }, h('b', {}, val ?? 0), h('span', {}, label), sub ? h('small', {}, sub) : null);
  const cap = Number(s.signup_cap);
  const field = (key, label, type = 'number', opts) => {
    const el = opts ? h('select', { class: 'field', 'data-k': key }, opts.map(([v, l]) => h('option', { value: v, selected: s[key] === v }, l)))
      : h('input', { class: 'field', type, 'data-k': key, value: s[key] });
    return h('label', {}, label, el);
  };
  const form = h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault();
    const patch = {};
    form.querySelectorAll('[data-k]').forEach((el) => { if (el.value !== s[el.dataset.k]) patch[el.dataset.k] = el.value; });
    if (!Object.keys(patch).length) return;
    try { await api('/api/admin/settings', { method: 'PUT', body: patch }); toast('Saved'); Overview(); } catch (e2) { toast(e2.message); }
  } },
    h('h3', {}, 'Settings'),
    field('uploads_open', 'Uploads', null, [['1', 'Open'], ['0', 'Closed']]),
    field('signup_cap', 'Maximum guests (up to 1000)'),
    field('family_max', 'Family faces per guest'),
    field('family_approval', 'Approve family faces manually', null, [['off', 'No, automatic'], ['on', 'Yes, I approve each']]),
    field('upload_daily_cap', 'Uploads per guest per day'),
    field('sms_daily_budget', 'SMS codes per day (budget)'),
    field('login_daily_cap', 'Sign-ins per number per day (admins unlimited)'),
    field('match_confident', 'Match: show automatically above', 'text'),
    field('match_possible', 'Match: ask "is this you?" above', 'text'),
    field('retention_date', 'Delete all face data on (YYYY-MM-DD)', 'text'),
    h('button', { class: 'btn primary wide' }, 'Save settings'));
  fill(body,
    h('div', { class: 'stats' },
      stat('Guests set up', o.users.enrolled, `of ${cap}${o.users.enrolled >= cap * 0.8 ? ' · nearly full!' : ''}`),
      stat('Signing up', o.users.pending, 'not finished'),
      stat('Photos', o.photos.total, `${o.photos.photographer || 0} photographer · ${fmtBytes(o.photos.bytes || 0)}`),
      stat('Processing', o.photos.processing, o.photos.failed ? `${o.photos.failed} failed` : 'face scan queue'),
      stat('Faces found', o.faces),
      stat('Family faces', o.groups.family, o.groups.family_pending ? `${o.groups.family_pending} waiting approval` : ''),
      stat('SMS today', o.smsToday, `budget ${s.sms_daily_budget}`),
      stat('Duplicates removed', o.duplicatesRemoved, 'automatic'),
      stat('Open flags', o.openFlags)),
    health(o.health),
    resortCard(),
    form);
}

// Re-sort Mehendi / Haldi by when each photo was taken, with each side's own times. Preview first, then apply.
function resortCard() {
  const name = (id) => (config.events.find((e) => e.id === id) || config.otherEvent || {}).name || id;
  const sideName = (s) => config.sides[s]?.label || s;
  const out = h('div');
  const run = async (apply) => {
    fill(out, h('p', { class: 'muted' }, apply ? 'Moving photos…' : 'Checking…'));
    let r;
    try { r = await api('/api/admin/resort', { method: 'POST', body: { apply } }); } catch (e) { fill(out, h('p', { class: 'err' }, e.message)); return; }
    const rows = r.summary.map((m) => h('div', { class: 'hrow' }, h('b', {}, String(m.n)), h('span', {}, `${sideName(m.side)}: ${name(m.from)} → ${name(m.to)}`)));
    const hours = h('details', {}, h('summary', {}, 'Photos per hour (India time)'),
      ...r.hours.map((x) => h('div', { class: 'small' }, `${sideName(x.side)} · ${x.hour} · ${name(x.event)} · ${x.n}`)));
    fill(out,
      h('p', {}, apply ? `Moved ${r.moved} photos.` : r.moved ? `${r.moved} of ${r.checked} photos would move:` : `All ${r.checked} photos are already in the right event.`),
      ...(apply ? [] : rows),
      !apply && r.moved ? h('button', { class: 'btn primary wide', onclick: () => run(true) }, `Move ${r.moved} photos`) : null,
      hours);
  };
  return h('div', { class: 'card' },
    h('h3', {}, 'Sort Mehendi and Haldi by time'),
    h('p', { class: 'muted small' }, 'Uses when each photo was taken and each side’s own event times. Shows what would move before anything changes.'),
    out,
    h('button', { class: 'btn small', onclick: () => run(false) }, 'Check'));
}

// Sign-in health: where people get stuck, in plain numbers
function health(hl) {
  if (!hl) return null;
  const c = hl.codes || {};
  const row = (label, n, note, warn) => h('div', { class: 'hrow' + (warn && n ? ' warn' : '') }, h('b', {}, String(n || 0)), h('span', {}, label, note ? h('small', {}, note) : null));
  return h('div', { class: 'card health' },
    h('h3', {}, 'Sign-in health'),
    row('accounts signed up', hl.signed_up, `${hl.with_face || 0} with face set up, ${hl.no_face || 0} without`),
    row('codes sent in the last 24 hours', c.sent, `${c.verified || 0} used to sign in, ${c.failed || 0} expired, ${c.unused || 0} never entered`),
    row('signed in but their browser didn’t keep them signed in', hl.lost_session, 'usually Instagram/Facebook in-app browsers or private mode — they now see how to fix it', true),
    row('signed in twice or more without finishing face setup', hl.repeat_no_face, 'People → “Stuck” lists them', true),
    row('locked out of face setup for an hour', hl.face_locked, 'People → open them → Unlock face setup', true),
    h('button', { class: 'btn small', onclick: () => { state.peopleFilter = 'stuck'; show('People'); } }, 'See who is stuck'));
}

// ---------------- Photos: combined filters, faces, bulk actions ----------------
const PHOTO_FILTERS = () => ({ view: '', event: '', side: '', source: '', uploader: '', faces: '', person: '', personName: '' });
async function Photos() {
  const f = Object.assign(PHOTO_FILTERS(), state.photoFilters || {});
  state.photoFilters = f;
  const grid = h('div', { class: 'grid' });
  const more = h('button', { class: 'btn wide' }, 'Load more');
  const summary = h('p', { class: 'muted small photo-sum' });
  const selected = new Map(); // id -> photo
  let shown = [];
  let selecting = false;
  let cursor = null;
  let loadSeq = 0;
  async function load(reset) {
    const seq = ++loadSeq;
    if (reset) { cursor = null; shown = []; selected.clear(); fill(grid); summary.textContent = 'Loading…'; }
    const q = new URLSearchParams({ scope: 'admin', limit: '60' });
    if (f.view === 'processing' || f.view === 'failed') q.set('status', f.view);
    if (f.view === 'hidden') q.set('hidden', '1');
    if (f.view === 'highlights') q.set('highlight', '1');
    for (const k of ['event', 'side', 'source', 'uploader', 'faces', 'person']) if (f[k]) q.set(k, f[k]);
    if (cursor) q.set('cursor', cursor); else q.set('count', '1');
    let r;
    try { r = await api('/api/photos?' + q); } catch (e) { summary.textContent = e.message; return; }
    if (seq !== loadSeq) return;
    shown.push(...r.photos);
    grid.append(...r.photos.map(tile));
    cursor = r.next; more.style.display = cursor ? '' : 'none';
    clear.style.display = active() ? '' : 'none';
    if (r.total !== undefined) summary.textContent = `${r.total} photo${r.total === 1 ? '' : 's'} match${active() ? '' : ' (everything)'}`;
    syncBar();
  }
  const active = () => Object.entries(f).some(([k, v]) => v && k !== 'personName');
  function tile(p) {
    const el = h('button', { class: 'tile admin-tile' + (p.hidden ? ' is-hidden' : '') + (selected.has(p.id) ? ' picked' : ''), 'data-id': p.id, onclick: () => {
      if (!selecting) return edit(p);
      if (selected.has(p.id)) selected.delete(p.id); else selected.set(p.id, p);
      el.classList.toggle('picked', selected.has(p.id)); syncBar();
    } },
      h('img', { src: thumbUrl(p.id), loading: 'lazy', alt: '', onload: (e) => e.target.classList.add('in') }),
      p.highlight ? h('span', { class: 'badge-star' }) : null,
      p.status !== 'ready' ? h('span', { class: 'badge-status' }, p.status) : null,
      h('span', { class: 'pick-mark' }, '✓'));
    return el;
  }
  function edit(p) {
    const ev = h('select', { class: 'field' }, config.events.map((e) => h('option', { value: e.id, selected: e.id === p.event }, e.name)));
    const sd = h('select', { class: 'field' }, ['groom', 'bride', 'joint'].map((s) => h('option', { value: s, selected: s === p.side }, config.sides[s].label)));
    const facesBox = h('div', { class: 'photo-faces' }, h('p', { class: 'muted small' }, 'Looking for faces…'));
    let close;
    const act = async (fn) => { try { await fn(); toast('Done'); close(); load(true); } catch (e) { toast(e.message); } };
    close = openPanel(
      h('img', { src: `/img/view/${p.id}.jpg`, class: 'admin-preview', alt: '' }),
      h('p', { class: 'muted small' }, `${p.source}${p.credit ? ' · ' + p.credit : ''} · ${p.faces} faces · ${fmtDate(p.t)}`),
      facesBox,
      h('div', { class: 'inline' }, ev, sd, h('button', { class: 'btn small', onclick: () => act(() => api(`/api/admin/photos/${p.id}`, { method: 'PATCH', body: { event: ev.value, side: sd.value } })) }, 'Move')),
      h('div', { class: 'admin-actions' },
        h('button', { class: 'btn', onclick: () => act(() => api(`/api/admin/photos/${p.id}`, { method: 'PATCH', body: { highlight: !p.highlight } })) }, p.highlight ? 'Remove from Highlights' : 'Add to Highlights'),
        h('button', { class: 'btn', onclick: () => act(() => api(`/api/admin/photos/${p.id}`, { method: 'PATCH', body: { hidden: !p.hidden } })) }, p.hidden ? 'Unhide' : 'Hide from everyone'),
        p.status === 'failed' ? h('button', { class: 'btn', onclick: () => act(() => api(`/api/admin/photos/${p.id}/reprocess`, { method: 'POST' })) }, 'Retry') : null,
        h('a', { class: 'btn', href: `/img/full/${p.id}.jpg?dl=1` }, 'Download'),
        h('button', { class: 'btn danger', onclick: () => confirm('Delete permanently?') && act(() => api(`/api/admin/photos/${p.id}`, { method: 'DELETE' })) }, 'Delete')));
    photoFaces(p, facesBox, () => { close(); });
  }
  // Who is in this photo; tap a face to name it
  async function photoFaces(p, box, closeSheet) {
    let r;
    try { r = await api(`/api/admin/people-faces/photo/${p.id}`); } catch (e) { fill(box, h('p', { class: 'err' }, e.message)); return; }
    if (!r.faces.length) { fill(box, h('p', { class: 'muted small' }, 'No faces found in this photo.')); return; }
    fill(box, h('p', { class: 'small' }, h('b', {}, 'Who is in this photo'), h('span', { class: 'muted' }, ' · tap a face to name it')),
      h('div', { class: 'face-row' }, r.faces.map((fc) => h('button', { class: 'face-chip' + (fc.display ? ' known' : '') + (fc.hidden ? ' ignored' : ''), onclick: () => nameFace(fc, () => photoFaces(p, box, closeSheet), closeSheet) },
        h('img', { src: cropUrl(fc.id), alt: '', loading: 'lazy', onerror: (e) => { e.target.replaceWith(h('span', { class: 'face-none' }, '?')); } }),
        h('small', {}, fc.display || (fc.person ? (fc.hidden ? 'Ignored' : 'Unknown') : 'Too small'))))));
  }

  // ----- filters -----
  const seg = (label, v) => h('button', { class: 'seg' + (f.view === v ? ' on' : ''), onclick: (e) => {
    f.view = v; e.currentTarget.parentElement.querySelectorAll('.seg').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); load(true);
  } }, label);
  const sel = (key, opts, label) => {
    const el = selectEl([['', label], ...opts], f[key], { onchange: (e) => { f[key] = e.target.value; if (key === 'person') f.personName = e.target.selectedOptions[0]?.textContent || ''; load(true); } });
    el.classList.add('filter');
    return el;
  };
  const sideOpts = ['groom', 'bride', 'joint'].map((s) => [s, config.sides[s].label]);
  const uploaderSel = sel('uploader', f.uploader ? [[f.uploader, 'Selected uploader']] : [], 'Anyone uploaded');
  const personSel = sel('person', f.person ? [[f.person, f.personName || 'Selected person']] : [], 'Any person');
  api('/api/admin/uploaders').then((r) => {
    fill(uploaderSel, h('option', { value: '' }, 'Anyone uploaded'), r.uploaders.map((u) => h('option', { value: u.id, selected: u.id === f.uploader }, `${u.name} ••${u.phone_last4} (${u.n})`)));
  }).catch(() => {});
  knownPeople().then((list) => {
    const opts = list.filter((x) => x.known);
    if (f.person && !opts.some((x) => x.id === f.person)) opts.unshift({ id: f.person, display: f.personName || 'Selected person', photos: '' });
    fill(personSel, h('option', { value: '' }, 'Any person'), opts.map((x) => h('option', { value: x.id, selected: x.id === f.person }, x.display + (x.photos ? ` (${x.photos})` : ''))));
  }).catch(() => {});
  const filters = h('div', { class: 'filter-grid' },
    sel('event', config.events.map((e) => [e.id, e.name]), 'All events'),
    sel('side', sideOpts, 'All sides'),
    sel('source', [['guest', 'Guests'], ['photographer', 'Photographer']], 'Guests and photographer'),
    sel('faces', [['known', 'Known people in it'], ['unknown', 'Unknown people in it'], ['none', 'No faces']], 'Any faces'),
    personSel, uploaderSel);
  const clear = h('button', { class: 'link-btn', onclick: () => { state.photoFilters = PHOTO_FILTERS(); Photos(); } }, 'Clear filters');

  // ----- select mode and bulk actions -----
  const bar = h('div', { class: 'bulk-bar', hidden: true });
  const selectBtn = h('button', { class: 'btn small', onclick: () => { selecting = !selecting; if (!selecting) clearSel(); syncBar(); } }, 'Select');
  function clearSel() { selected.clear(); grid.querySelectorAll('.picked').forEach((t) => t.classList.remove('picked')); }
  function syncBar() {
    selectBtn.textContent = selecting ? 'Done' : 'Select';
    grid.classList.toggle('selecting', selecting);
    bar.hidden = !selecting;
    if (!selecting) return;
    const n = selected.size;
    fill(bar,
      h('b', {}, `${n} selected`),
      h('button', { class: 'link-btn', onclick: () => { for (const p of shown) selected.set(p.id, p); grid.querySelectorAll('.tile').forEach((t) => t.classList.add('picked')); syncBar(); } }, `Select all ${shown.length} shown`),
      n ? h('button', { class: 'link-btn', onclick: () => { clearSel(); syncBar(); } }, 'Clear') : null,
      h('div', { class: 'bulk-btns' },
        h('button', { class: 'btn small', disabled: !n, onclick: bulkMove }, 'Move…'),
        h('button', { class: 'btn small', disabled: !n, onclick: () => shareSheet({ what: { kind: 'photo', targets: [...selected.keys()], label: `${n} photo${n === 1 ? '' : 's'}` }, done: () => { clearSel(); syncBar(); } }) }, 'Share…'),
        h('button', { class: 'btn small', disabled: !n, onclick: () => bulkDo('highlight', 'Added to Highlights') }, '★ Highlight'),
        h('button', { class: 'btn small', disabled: !n, onclick: () => bulkDo('unhighlight', 'Removed from Highlights') }, 'Un-highlight'),
        h('button', { class: 'btn small', disabled: !n, onclick: () => bulkDo('hide', 'Hidden') }, 'Hide'),
        h('button', { class: 'btn small', disabled: !n, onclick: () => bulkDo('unhide', 'Unhidden') }, 'Unhide'),
        h('button', { class: 'btn small danger', disabled: !n, onclick: () => confirm(`Delete ${n} photos permanently?`) && bulkDo('delete', 'Deleted') }, 'Delete')));
  }
  async function bulkSend(body) {
    const ids = [...selected.keys()];
    let done = 0;
    for (let i = 0; i < ids.length; i += 200) {
      const r = await api('/api/photos/bulk', { method: 'POST', body: { ...body, ids: ids.slice(i, i + 200) } });
      done += r.done || 0;
    }
    return done;
  }
  async function bulkDo(action, msg) {
    try { const n = await bulkSend({ action }); toast(`${msg}: ${n}`); clearSel(); load(true); } catch (e) { toast(e.message); }
  }
  function bulkMove() {
    const ev = selectEl([['', 'Keep each photo’s event'], ...config.events.map((e) => [e.id, e.name])], '');
    const sd = selectEl([['', 'Keep each photo’s side'], ...sideOpts], '');
    const err = h('p', { class: 'err' });
    ev.onchange = () => {
      const e = config.events.find((x) => x.id === ev.value);
      if (e && e.sides.length === 1) sd.value = e.sides[0];
    };
    const close = openPanel(h('h2', {}, `Move ${selected.size} photos`),
      h('label', { class: 'small muted' }, 'Event', ev), h('label', { class: 'small muted' }, 'Side', sd),
      h('p', { class: 'muted small' }, 'Mehendi and Haldi need Groom’s or Bride’s side; Shaadi and Vidai are joint.'), err,
      h('button', { class: 'btn primary wide', onclick: async () => {
        if (!ev.value && !sd.value) { err.textContent = 'Pick an event or a side'; return; }
        try { const n = await bulkSend({ action: 'move', event: ev.value || undefined, side: sd.value || undefined }); toast(`Moved ${n}`); close(); clearSel(); load(true); } catch (e) { err.textContent = e.message; }
      } }, 'Move'));
  }

  more.onclick = () => load(false);
  fill(body,
    h('div', { class: 'card photo-filters' },
      h('div', { class: 'side-toggle wrap' }, seg('All', ''), seg('Highlights', 'highlights'), seg('Hidden', 'hidden'), seg('Processing', 'processing'), seg('Failed', 'failed')),
      filters,
      h('div', { class: 'filter-foot' }, summary, clear, selectBtn)),
    bar, grid, more);
  load(true);
}

// ---------------- Faces: everyone found in the photos, known and unknown ----------------
let knownCache = null;
function facesData(fresh) {
  if (!knownCache || fresh) knownCache = api('/api/admin/people-faces').catch((e) => { knownCache = null; throw e; });
  return knownCache;
}
const knownPeople = (fresh) => facesData(fresh).then((r) => r.people);
let peopleListCache = null;
const peopleList = () => (peopleListCache ||= api('/api/admin/users').then((r) => r.users).catch((e) => { peopleListCache = null; throw e; }));

/** Same person: same face setup, same People entry, or same name */
const idKey = (p) => (p.identity ? 'g:' + p.identity : p.userId ? 'u:' + p.userId : p.display ? 'n:' + p.display.toLowerCase() : 'c:' + p.id);

function showPhotosOf(person) {
  state.photoFilters = { ...PHOTO_FILTERS(), person: person.id, personName: person.display || 'Unknown person' };
  show('Photos');
}

/** Name one face from a photo. Unknown group: the name goes to everyone in the group. Known: corrects just this face. */
async function nameFace(fc, done, closeOuter) {
  const list = await knownPeople().catch(() => []);
  const known = list.filter((x) => x.known && x.id !== fc.person);
  const input = h('input', { class: 'field', placeholder: 'Name, e.g. Mama ji', list: 'face-names', maxlength: 40, });
  const err = h('p', { class: 'err' });
  const groupWide = !fc.display && fc.person;
  const save = async () => {
    const name = input.value.trim();
    if (!name) { err.textContent = 'Type a name'; return; }
    const match = known.find((x) => x.display.toLowerCase() === name.toLowerCase());
    try {
      if (groupWide) {
        if (match) await api(`/api/admin/people-faces/${fc.person}/merge`, { method: 'POST', body: { into: match.id } });
        else await api(`/api/admin/people-faces/${fc.person}`, { method: 'PATCH', body: { name } });
      } else {
        await api(`/api/admin/people-faces/face/${fc.id}`, { method: 'POST', body: match ? { to: match.id } : { name } });
      }
      knownCache = null; toast(`Named ${name}`); close(); done();
    } catch (e) { err.textContent = e.message; }
  };
  const close = openPanel(
    h('div', { class: 'face-head' }, h('img', { src: cropUrl(fc.id), alt: '' }),
      h('div', {}, h('h2', {}, fc.display || 'Unknown person'),
        fc.matched && fc.matched !== fc.display ? h('p', { class: 'muted small' }, `Face setup says: ${fc.matched}`) : null,
        h('p', { class: 'muted small' }, fc.person ? `In ${fc.photos} photo${fc.photos === 1 ? '' : 's'}` : 'Too small or blurry to group with other photos'))),
    h('datalist', { id: 'face-names' }, known.map((x) => h('option', { value: x.display }))),
    input,
    h('p', { class: 'muted small' }, groupWide
      ? `${fc.photos > 1 ? `The name is given to this person in all ${fc.photos} photos.` : 'Names this person.'} Pick an existing name to join them with that person.`
      : fc.display ? `Wrong person? Type the right name to correct this face only.` : 'Names this face.'),
    err,
    h('button', { class: 'btn primary wide', onclick: save }, groupWide ? `Name in ${fc.photos} photo${fc.photos === 1 ? '' : 's'}` : 'Save name'),
    h('div', { class: 'admin-actions' },
      fc.display && fc.person ? h('button', { class: 'btn', onclick: async () => {
        try { await api(`/api/admin/people-faces/face/${fc.id}`, { method: 'POST', body: {} }); knownCache = null; toast('Taken out of that person'); close(); done(); } catch (e) { toast(e.message); }
      } }, `Not ${fc.display}`) : null,
      fc.person ? h('button', { class: 'btn', onclick: () => { close(); closeOuter?.(); showPhotosOf({ id: fc.person, display: fc.display }); } }, 'All their photos') : null));
  setTimeout(() => input.focus(), 50);
}

async function Faces() {
  let view = state.facesView || 'unknown';
  let singles = null;
  const q = h('input', { class: 'field', placeholder: 'Search a name' });
  const list = h('div', { class: 'face-grid' });
  const status = h('p', { class: 'muted small' });
  const segs = h('div', { class: 'side-toggle wrap' });
  let data = null;
  async function load(fresh = true) {
    if (fresh || !data) {
      fill(list, h('p', { class: 'muted pad' }, 'Loading faces…'));
      try { data = await facesData(true); } catch (e) { fill(list, h('p', { class: 'err pad' }, e.message)); return; }
    }
    render();
  }
  function render() {
    const ppl = data.people;
    const counts = { known: 0, unknown: 0, ignored: 0 };
    let singleCount = 0;
    for (const p of ppl) {
      counts[p.hidden ? 'ignored' : p.known ? 'known' : 'unknown'] += 1;
      if (!p.hidden && !p.known && p.photos <= 1) singleCount += 1;
    }
    counts.known = new Set(ppl.filter((p) => p.known && !p.hidden).map(idKey)).size;
    // People seen in one photo only are mostly noise in a big album; show them by default while the list is short
    if (singles === null) singles = counts.unknown - singleCount < 12;
    const segBtn = (v, label) => h('button', { class: 'seg' + (view === v ? ' on' : ''), onclick: () => { view = v; state.facesView = v; render(); } }, `${label} (${counts[v]})`);
    fill(segs, segBtn('unknown', 'Unknown'), segBtn('known', 'Known'), segBtn('ignored', 'Ignored'),
      view === 'unknown' ? h('label', { class: 'seg check' }, h('input', { type: 'checkbox', checked: singles, onchange: (e) => { singles = e.target.checked; render(); } }), ' Include people in only one photo') : null);
    const ago = data.groupedAt ? Math.round((Date.now() - data.groupedAt) / 60000) : null;
    status.textContent = [
      data.ungrouped ? `Grouping faces from older photos: ${data.ungrouped} left${ago !== null ? ` (last progress ${ago <= 0 ? 'just now' : ago + ' min ago'})` : ''}. Refresh to update.` : null,
      data.ungrouped && data.groupError ? `Last problem: ${data.groupError}` : null,
      data.tooSmall ? `${data.tooSmall} faces are too small or blurry to group.` : null,
    ].filter(Boolean).join(' ');
    const term = q.value.trim().toLowerCase();
    let rows = ppl.filter((p) => (view === 'ignored' ? p.hidden : !p.hidden && (view === 'known' ? p.known : !p.known && (singles || p.photos > 1))))
      .filter((p) => !term || (p.display || '').toLowerCase().includes(term));
    if (view === 'known') {
      // One card per person: their face groups together, counted with every photo their face setup found
      const by = new Map();
      for (const p of rows) {
        const k = idKey(p);
        const cur = by.get(k);
        if (!cur) by.set(k, { ...p, groups: [p], photos: p.identityPhotos || p.photos });
        else {
          cur.groups.push(p);
          if (!p.identity) cur.photos += p.photos;
          if (p.photos > cur.groups[0].photos) Object.assign(cur, { id: p.id, face: p.face, faces: p.faces });
        }
      }
      rows = [...by.values()].sort((a, b) => b.photos - a.photos);
    }
    const shownRows = rows.slice(0, 300);
    fill(list, rows.length ? [
      ...shownRows.map((p) => h('button', { class: 'face-card', onclick: () => person(p) },
        p.face ? h('img', { src: cropUrl(p.face), alt: '', loading: 'lazy' }) : h('span', { class: 'face-none' }, '?'),
        h('b', {}, p.display || 'Unknown'),
        h('small', {}, `${p.photos} photo${p.photos === 1 ? '' : 's'}${p.identity ? ' · face set up' : ''}`))),
      rows.length > shownRows.length ? h('p', { class: 'muted small pad full' }, `Showing the ${shownRows.length} people in the most photos. Search to find others.`) : null,
    ] : h('p', { class: 'muted pad full' }, view === 'unknown' ? (singleCount && !singles ? `${singleCount} people appear in only one photo. Tick the box above to see them.` : 'Nobody unknown here.')
      : view === 'known' ? 'Nobody named yet. Open Unknown and give names.' : 'Nothing ignored.'));
  }

  async function person(p) {
    const known = data.people.filter((x) => x.known && x.id !== p.id);
    // Same person split into more than one group (e.g. recognised twice from face setup): offer to join them
    const twins = known.filter((x) => !x.hidden && idKey(x) === idKey(p));
    const name = h('input', { class: 'field', placeholder: 'Name, e.g. Mama ji', value: p.name || '', list: 'face-names-2', maxlength: 40 });
    const link = h('input', { class: 'field', placeholder: 'Type to pick from your People list', list: 'people-names', value: p.userName ? p.userName : '' });
    const linkList = h('datalist', { id: 'people-names' });
    let users = [];
    peopleList().then((us) => { users = us; fill(linkList, us.map((u) => h('option', { value: `${u.name} ••${u.phone_last4}` }))); }).catch(() => {});
    const err = h('p', { class: 'err' });
    const facesBox = h('div', { class: 'face-picks' }, h('p', { class: 'muted small' }, 'Loading…'));
    const selBar = h('div', { class: 'face-sel-bar' });
    const act = async (fn, msg) => {
      try {
        let r;
        try { r = await fn(false); } catch (e) {
          // Joining two groups that look like different people needs a second yes
          if (!e.data?.needsConfirm || !confirm(e.message)) throw e;
          r = await fn(true);
        }
        toast(r?.mergedInto ? `${msg} (joined with the existing person)` : msg); close(); knownCache = null; load();
      } catch (e) { err.textContent = e.message; }
    };
    const saveName = () => {
      const v = name.value.trim();
      const match = v && known.find((x) => x.display.toLowerCase() === v.toLowerCase());
      if (match) return act((force) => api(`/api/admin/people-faces/${p.id}/merge`, { method: 'POST', body: { into: match.id, force } }), `Joined with ${match.display}`);
      return act((force) => api(`/api/admin/people-faces/${p.id}`, { method: 'PATCH', body: { name: v, force } }), v ? `Named ${v}` : 'Name removed');
    };
    const saveLink = () => {
      const v = link.value.trim();
      const u = users.find((x) => `${x.name} ••${x.phone_last4}` === v) || users.filter((x) => x.name.toLowerCase() === v.toLowerCase()).at(0);
      if (!u) { err.textContent = 'Pick someone from the list'; return; }
      return act((force) => api(`/api/admin/people-faces/${p.id}`, { method: 'PATCH', body: { userId: u.id, force } }), `Linked to ${u.name}`);
    };
    const close = openPanel(
      h('div', { class: 'face-head' }, p.face ? h('img', { src: cropUrl(p.face), alt: '' }) : null,
        h('div', {}, h('h2', {}, p.display || 'Unknown person'),
          h('p', { class: 'muted small' }, `${p.photos} photo${p.photos === 1 ? '' : 's'} · ${p.faces} face${p.faces === 1 ? '' : 's'}`),
          p.recognisedAs ? h('p', { class: 'muted small' }, `Recognised by face setup as ${p.recognisedAs}`) : null)),
      h('button', { class: 'btn primary wide', onclick: () => { close(); showPhotosOf(p); } }, `See ${p.photos} photo${p.photos === 1 ? '' : 's'}`),
      p.identity ? h('p', { class: 'muted small' }, 'Includes every photo their face setup found, also ones where the face was too small to group here.') : null,
      h('h3', { class: 'sheet-h' }, 'Name'),
      h('datalist', { id: 'face-names-2' }, known.map((x) => h('option', { value: x.display }))),
      h('div', { class: 'inline' }, name, h('button', { class: 'btn small', onclick: saveName }, 'Save')),
      h('p', { class: 'muted small' }, 'Only you see this name. Pick an existing name if this is the same person, and the two are joined.'),
      h('h3', { class: 'sheet-h' }, 'Someone in your People list?'),
      linkList,
      h('div', { class: 'inline' }, link, h('button', { class: 'btn small', onclick: saveLink }, 'Link')),
      p.userId ? h('button', { class: 'btn wide', onclick: () => confirm(`Show these photos in ${p.userName}'s own album? Their clearest faces here are added to ${p.userName}'s face setup, so new photos of them are found too.`)
        && act(() => api(`/api/admin/people-faces/${p.id}/share`, { method: 'POST' }), `Added to ${p.userName}'s album`) }, `Show these photos to ${p.userName}`) : null,
      p.known ? h('button', { class: 'btn wide', onclick: () => { close(); shareSheet({ what: { kind: 'person', targets: [p.id], label: `photos with ${p.display}` }, title: `Share photos with ${p.display}` }); } },
        `Share photos with ${p.display} to other guests…`) : null,
      twins.length ? h('button', { class: 'btn wide', onclick: () => act(async () => {
        for (const t of twins) await api(`/api/admin/people-faces/${t.id}/merge`, { method: 'POST', body: { into: p.id, force: true } });
      }, `Joined ${twins.length + 1} groups`) }, `Join ${twins.length} more face group${twins.length === 1 ? '' : 's'} of ${p.display} into one`) : null,
      err,
      h('div', { class: 'admin-actions' },
        p.linked ? h('button', { class: 'btn', onclick: () => act(() => api(`/api/admin/people-faces/${p.id}`, { method: 'PATCH', body: { userId: null } }), 'Unlinked') }, 'Unlink from People') : null,
        h('button', { class: 'btn', onclick: () => act(() => api(`/api/admin/people-faces/${p.id}`, { method: 'PATCH', body: { hidden: !p.hidden } }), p.hidden ? 'Back in the list' : 'Ignored') },
          p.hidden ? 'Stop ignoring' : 'Ignore (stranger, staff)')),
      p.userId && p.identity ? h('button', { class: 'btn wide', onclick: async () => {
        if (!confirm(`Remove faces that don't look like ${p.userName} from their face setup, and the photos those faces found for them?`)) return;
        try { const r = await api(`/api/admin/people-faces/${p.id}/clean-setup`, { method: 'POST' }); toast(`Removed ${r.removedFaces} wrong faces and ${r.removedPhotos} photos from ${p.userName}'s album`); knownCache = null; }
        catch (e) { err.textContent = e.message; }
      } }, `Fix ${p.userName}'s face setup`) : null,
      h('h3', { class: 'sheet-h' }, 'Faces in this group'),
      h('p', { class: 'muted small' }, 'Someone else mixed in? Tap one of their faces, then “Select look-alikes” to pick all of them, and move them out in one go.'),
      selBar,
      facesBox);
    const picked = new Set();
    let tiles = new Map();
    function syncSel() {
      for (const [id, el] of tiles) el.classList.toggle('on', picked.has(id));
      const n = picked.size;
      fill(selBar, n ? [
        h('b', {}, `${n} selected`),
        h('button', { class: 'btn small', onclick: lookAlikes }, 'Select look-alikes'),
        h('button', { class: 'btn small', onclick: moveSel }, 'Move to…'),
        h('button', { class: 'btn small', onclick: () => moveTo({}, 'Taken out') }, 'Not this person'),
        h('button', { class: 'link-btn', onclick: () => { picked.clear(); syncSel(); } }, 'Clear'),
      ] : h('span', { class: 'muted small' }, 'Tap faces to select them.'));
    }
    async function lookAlikes() {
      try {
        const r = await api(`/api/admin/people-faces/${p.id}/similar`, { method: 'POST', body: { faceIds: [...picked] } });
        let n = 0;
        for (const f of r.faces) if (f.score >= 0.45 && tiles.has(f.id) && !picked.has(f.id)) { picked.add(f.id); n += 1; }
        toast(n ? `Selected ${n} more that look alike` : 'No more look-alikes');
        syncSel();
      } catch (e) { toast(e.message); }
    }
    async function moveTo(body, msg) {
      try {
        const r = await api('/api/admin/people-faces/faces/move', { method: 'POST', body: { ...body, faceIds: [...picked] } });
        for (const id of picked) { tiles.get(id)?.remove(); tiles.delete(id); }
        picked.clear(); syncSel(); knownCache = null; toast(`${msg}: ${r.moved} faces`);
      } catch (e) { toast(e.message); }
    }
    function moveSel() {
      const others = data.people.filter((x) => x.known && x.id !== p.id);
      const inp = h('input', { class: 'field', placeholder: 'Who is this? e.g. Anoop', list: 'face-names-3', maxlength: 40 });
      const e2 = h('p', { class: 'err' });
      const closeMove = openPanel(h('h2', {}, `Move ${picked.size} faces`),
        h('datalist', { id: 'face-names-3' }, others.map((x) => h('option', { value: x.display }))), inp,
        h('p', { class: 'muted small' }, 'Pick an existing name to add them to that person, or type a new name.'), e2,
        h('button', { class: 'btn primary wide', onclick: async () => {
          const v = inp.value.trim();
          if (!v) { e2.textContent = 'Type a name'; return; }
          const match = others.find((x) => x.display.toLowerCase() === v.toLowerCase());
          closeMove();
          await moveTo(match ? { to: match.id } : { name: v }, `Moved to ${match ? match.display : v}`);
        } }, 'Move'));
      setTimeout(() => inp.focus(), 50);
    }
    try {
      const r = await api(`/api/admin/people-faces/${p.id}`);
      tiles = new Map(r.faces.map((fc) => [fc.id, h('button', { class: 'face-pick', onclick: () => { if (picked.has(fc.id)) picked.delete(fc.id); else picked.add(fc.id); syncSel(); } },
        h('img', { src: cropUrl(fc.id), alt: '', loading: 'lazy' }))]));
      fill(facesBox, [...tiles.values()]);
      syncSel();
    } catch (e) { fill(facesBox, h('p', { class: 'err' }, e.message)); }
  }

  q.addEventListener('input', () => { clearTimeout(q.t); q.t = setTimeout(render, 200); });
  fill(body,
    h('div', { class: 'card' },
      h('h3', {}, 'Faces'),
      h('p', { class: 'muted small' }, 'Every clear face in the album is grouped with the same person’s face in other photos. Known people have a name, are linked to your People list, or set up their face. Give unknown people a name to filter photos by them. Names are only for you; they do not change who can see a photo.'),
      q, segs, status,
      h('button', { class: 'btn small', onclick: async () => { try { await api('/api/admin/people-faces/group', { method: 'POST' }); } catch { /* */ } load(); } }, 'Refresh')),
    list);
  load();
}

async function Family() {
  const { family } = await api('/api/admin/family');
  const act = async (g, action) => { try { await api(`/api/admin/family/${g.id}`, { method: 'POST', body: { action } }); toast('Done'); Family(); } catch (e) { toast(e.message); } };
  fill(body, h('div', { class: 'rows' }, family.length ? family.map((g) => h('div', { class: 'row' },
    h('div', {}, h('b', {}, g.label), ` · added by ${g.owner} (••${g.phone_last4})`, h('small', { class: 'muted' }, ` ${g.status} · ${fmtDate(g.created_at)}`)),
    h('div', { class: 'row-actions' }, g.status === 'pending' ? h('button', { class: 'link-btn', onclick: () => act(g, 'approve') }, 'Approve') : null,
      h('button', { class: 'link-btn danger', onclick: () => confirm('Revoke this family face?') && act(g, 'revoke') }, 'Revoke')))) : h('p', { class: 'muted pad' }, 'No family faces yet.')));
}

async function Flags() {
  const { flags } = await api('/api/admin/flags');
  const label = { face_already_enrolled: 'Tried to register a face that already belongs to someone', liveness_lock: 'Locked after repeated failed face checks', login_limit: 'Reached the daily sign-in limit (People → Reset today’s sign-in limit if genuine)' };
  fill(body, h('div', { class: 'rows' }, flags.length ? flags.map((f) => h('div', { class: 'row' },
    h('div', {}, h('b', {}, label[f.kind] || f.kind), h('small', { class: 'muted' }, ` · ${f.name || 'deleted user'} ••${f.phone_last4 || ''} · ${fmtDate(f.created_at)}`), f.detail ? h('pre', { class: 'small muted' }, f.detail) : null),
    h('button', { class: 'link-btn', onclick: async () => { await api(`/api/admin/flags/${f.id}`, { method: 'POST' }); Flags(); } }, 'Resolve'))) : h('p', { class: 'muted pad' }, 'Nothing to review.')));
}

function Upload() {
  const ev = h('select', { class: 'field' }, h('option', { value: 'auto' }, 'Auto (by photo time)'), config.events.map((e) => h('option', { value: e.id }, e.name)));
  const sd = h('select', { class: 'field' }, ['joint', 'groom', 'bride'].map((s) => h('option', { value: s }, `${config.sides[s].label} · ${config.sides[s].place}`)));
  const credit = h('input', { class: 'field', placeholder: 'Photographer name (credit)', value: 'Photographer' });
  const pick = h('input', { type: 'file', accept: 'image/jpeg,image/*', multiple: true });
  const status = h('div');
  // Progress: photos sent, a bar that moves with each photo's bytes, current speed and time left
  let shown = false, start = null, bytesDone = 0; const seen = new Map(); const samples = [];
  const render = (items, live, sum) => {
    if (!status.isConnected) { if (shown) off(); return; }
    const active = items.filter((i) => i.status !== 'done');
    if (!active.length) {
      start = null; samples.length = 0; bytesDone = 0; seen.clear();
      fill(status, sum.done ? h('p', { class: 'muted' }, 'All sent. Faces are scanned on the server over the next few minutes.') : null);
      return;
    }
    // bytes moved so far (finished photos keep their full size)
    for (const [id, l] of live) seen.set(id, l);
    for (const [id, l] of seen) if (!live.has(id)) { bytesDone += l.size || 0; seen.delete(id); }
    const inFlight = [...live.values()].reduce((a, l) => a + (l.size || 0) * (l.progress || 0), 0);
    const nowT = Date.now();
    if (start === null) start = { sent: sum.batchSent, at: nowT };
    samples.push([nowT, bytesDone + inFlight]); while (samples.length > 2 && nowT - samples[0][0] > 20_000) samples.shift();
    const [t0, b0] = samples[0]; const bps = nowT - t0 > 2000 ? ((bytesDone + inFlight) - b0) / ((nowT - t0) / 1000) : 0;
    const total = Math.max(sum.batchTotal, sum.batchSent + sum.pending);
    const sent = sum.batchSent;
    const partial = [...live.values()].reduce((a, l) => a + (l.progress || 0), 0);
    const pct = total ? Math.min(100, ((sent + partial) / total) * 100) : 0;
    const perMin = sent - start.sent > 0 ? (sent - start.sent) / ((nowT - start.at) / 60000) : 0;
    const sizes = [...live.values()].map((l) => l.size || 0).filter(Boolean);
    const avg = sizes.length ? sizes.reduce((a, b) => a + b, 0) / sizes.length : 0;
    const left = perMin > 0 ? Math.ceil(sum.pending / perMin) : bps > 0 && avg ? Math.ceil(((sum.pending - partial) * avg) / bps / 60) : null;
    const st = uploader.status();
    const reason = st.reason === 'offline' ? 'Paused: no connection. It carries on by itself.' : st.reason === 'signed_out' ? 'Paused: signed out. Sign in again to continue.' : null;
    const speed = bps > 0 ? (bps > 1e6 ? (bps / 1e6).toFixed(1) + ' MB/s' : Math.round(bps / 1e3) + ' KB/s') : null;
    fill(status, h('div', { class: 'queue-card' + (reason ? ' paused' : '') },
      h('div', { class: 'q-head' }, h('p', { class: 'eyebrow' }, 'Sending'), h('b', {}, `${sent} / ${total} sent`)),
      h('div', { class: 'q-bar', role: 'progressbar', 'aria-valuenow': String(Math.round(pct)), 'aria-valuemin': '0', 'aria-valuemax': '100' },
        h('i', { style: { width: `${pct}%` } })),
      h('p', { class: 'q-line' }, reason || [
        `${Math.round(pct)}%`,
        sum.uploading ? `sending ${sum.uploading} now` : 'starting…',
        speed,
        left !== null ? (left > 90 ? `about ${Math.round(left / 6) / 10} h left` : `about ${left} min left`) : 'working out time left…',
      ].filter(Boolean).join(' · ')),
      sum.failed || sum.error ? h('p', { class: 'q-line warn' },
        [sum.failed ? `${sum.failed} will retry by themselves` : null, sum.error ? `${sum.error} could not be sent` : null].filter(Boolean).join(' · ')) : null,
      h('p', { class: 'q-line' }, 'Keep this tab open. If you close it, sending carries on next time you open admin or the album.'),
      sum.failed || sum.error ? h('div', { class: 'q-btns' },
        h('button', { class: 'btn small', onclick: () => { uploader.retryNow(); toast('Retrying'); } }, 'Retry now'),
        sum.error ? h('button', { class: 'btn small', onclick: () => { if (confirm('Remove the photos that could not be sent from the list?')) uploader.clearErrors(); } }, 'Clear failed') : null) : null));
  };
  const off = uploader.onChange(render);
  uploader.items().then((items) => render(items, new Map(), uploader.summary()));
  uploader.kick();
  pick.addEventListener('change', async () => {
    await uploader.add([...pick.files], { event: ev.value, side: sd.value, mySide: 'joint', source: 'photographer', credit: credit.value });
    pick.value = '';
  });
  fill(body, h('div', { class: 'card' }, h('h3', {}, "Photographer's photos"),
    h('p', { class: 'muted small' }, 'Pick many files at once (works from a phone too). Each is resized for the album and scanned for faces on the server, so guests find themselves automatically.'),
    h('label', {}, 'Event', ev), h('label', {}, 'Side', sd), h('label', {}, 'Credit', credit), pick, status));
  shown = true;
}

function Share() {
  const code = location.origin + '/';
  const msg = `🌼 Anoop & Sanghmitra's wedding album is live!\n\nUpload the photos you take, and find every photo you're in with one quick selfie.\n\n${code}`;
  const qr = qrcode(0, 'M'); qr.addData(code); qr.make();
  const svgBox = h('div', { class: 'qr' });
  svgBox.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true }); // generated locally from our own URL
  fill(body, h('div', { class: 'card center' }, h('h3', {}, 'Invite guests'),
    h('a', { class: 'btn primary wide', href: 'https://wa.me/?text=' + encodeURIComponent(msg), target: '_blank', rel: 'noopener' }, 'Share on WhatsApp'),
    h('button', { class: 'btn wide', onclick: () => navigator.clipboard.writeText(msg).then(() => toast('Copied')) }, 'Copy message'),
    h('div', { class: 'print-card' }, h('p', { class: 'dev-line' }, '॥ शुभ विवाह ॥'), h('h2', {}, 'Anoop & Sanghmitra'), h('p', { class: 'eyebrow' }, 'The wedding album'), svgBox,
      h('p', { class: 'small' }, 'Scan · upload your photos · find yourself with one selfie'), h('p', { class: 'small muted' }, code.replace('https://', ''))),
    h('button', { class: 'btn wide', onclick: () => window.print() }, 'Print table card')));
}

async function Log() {
  const { audit } = await api('/api/admin/audit');
  fill(body, h('div', { class: 'rows' }, audit.map((a) => h('div', { class: 'row' }, h('div', {}, h('b', {}, a.action), ` · ${a.name || ''}`, h('small', { class: 'muted' }, ` ${fmtDate(a.created_at)} ${a.target ? '· ' + a.target.slice(0, 8) : ''}`))))));
}

boot();

// Suggested Highlights: ranked by sharpness, light, who is in it (the two of you, many guests) and what guests loved.
// Nothing goes live until you tap Add.
async function Suggested() {
  fill(body, h('p', { class: 'muted pad' }, 'Finding the best photos…'));
  let data;
  try { data = await api(MOD + '/suggestions'); } catch (e) { fill(body, h('p', { class: 'err pad' }, e.message)); return; }
  const evName = (id) => config.events.find((e) => e.id === id)?.name || id;
  const sideName = (s) => config.sides[s]?.label || s;
  const buckets = h('div', { class: 'sugg-buckets' }, data.highlightsByBucket.length
    ? data.highlightsByBucket.map((b) => h('span', { class: 'seg' }, `${evName(b.event)}${b.side !== 'joint' ? ' · ' + sideName(b.side) : ''}: ${b.n}`))
    : h('span', { class: 'muted small' }, 'No Highlights yet.'));
  const list = h('div', { class: 'sugg-list' });
  const card = (p) => {
    const el = h('div', { class: 'sugg' },
      h('img', { src: thumbUrl(p.id), alt: '', loading: 'lazy', onclick: () => window.open(`/img/view/${p.id}.jpg`, '_blank') }),
      h('div', { class: 'sugg-meta' },
        h('b', {}, `${evName(p.event)}${p.side !== 'joint' ? ' · ' + sideName(p.side) : ''}`),
        h('div', { class: 'sugg-tags' }, p.reasons.map((r) => h('span', {}, r))),
        h('div', { class: 'sugg-btns' },
          h('button', { class: 'btn small primary', onclick: () => decide(p, el, { highlight: true }, 'Added to Highlights') }, '★ Add'),
          h('button', { class: 'btn small', onclick: () => decide(p, el, { suggest_skip: true }, 'Skipped') }, 'Skip'),
          h('button', { class: 'btn small', onclick: () => decide(p, el, { hidden: true }, 'Hidden from everyone') }, 'Hide'))));
    return el;
  };
  async function decide(p, el, patch, msg) {
    try { await api(`${MOD}/photos/${p.id}`, { method: 'PATCH', body: patch }); } catch (e) { toast(e.message); return; }
    el.classList.add('gone'); setTimeout(() => el.remove(), 300); toast(msg);
  }
  fill(list, data.suggestions.length ? data.suggestions.map(card) : h('p', { class: 'muted pad' }, 'No suggestions yet. They appear as photos come in.'));
  fill(body,
    h('div', { class: 'card' }, h('h3', {}, 'Suggested for Highlights'),
      h('p', { class: 'muted small' }, 'Best first, spread across every event and both sides. Tap a photo to see it large. Add puts it in Highlights for everyone; Skip removes it from this list only; Hide removes it from the album.'),
      h('p', { class: 'small', style: { marginTop: '8px' } }, 'Highlights so far:'), buckets),
    list,
    h('button', { class: 'btn wide', onclick: Suggested }, 'Refresh suggestions'));
}

// Helpers: only the Suggested list (plus star/hide inside the album itself)
function helperShell() {
  MOD = '/api/mod';
  body = h('div');
  fill(root, h('header', { class: 'top' }, h('div', {}, h('p', { class: 'dev-line small' }, '॥ शुभ विवाह ॥'), h('p', { class: 'top-names' }, 'Help pick Highlights')),
    h('a', { class: 'link-btn', href: '/' }, 'Album')), body);
  Suggested();
}

// ---------------- People: family & friends, categories, closeness, access ----------------
const ACCESS_LABEL = { guest: 'Standard', family: 'Their side', inner: 'Everything', helper: 'Helper' };
const ACCESS_HELP = {
  guest: 'Their own uploads, photos they are in, and Highlights.',
  family: 'Also every photo from their side’s Mehendi and Haldi, plus Shaadi and Vidai.',
  inner: 'Every photo in the album.',
  helper: 'Every photo, and can add Highlights or hide photos. Cannot change settings or see numbers.',
};
const CLOSE_LABEL = { 1: 'Very close', 2: 'Close', 3: 'Known' };
const CATS = ['Family', 'Friends', 'Colleagues', 'Neighbours', 'Other'];
/** Suggested access from closeness (you can always change it) */
const suggestAccess = (closeness, category) => (closeness === 1 ? (category === 'Family' ? 'inner' : 'family') : closeness === 2 ? 'family' : 'guest');

function selectEl(options, value, attrs = {}) {
  return h('select', { class: 'field', ...attrs }, options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(value ?? '') }, label)));
}

function personForm(p = {}, subs = []) {
  const f = {
    name: h('input', { class: 'field', placeholder: 'Name', value: p.name || '', maxlength: 40 }),
    phone: p.id ? null : h('input', { class: 'field', type: 'tel', inputmode: 'numeric', placeholder: 'Mobile number', maxlength: 14 }),
    side: selectEl([['groom', "Groom's side"], ['bride', "Bride's side"]], p.side || 'groom'),
    category: selectEl([['', 'Category…'], ...CATS.map((c) => [c, c])], p.category),
    subcategory: h('input', { class: 'field', placeholder: 'Sub-group, e.g. Maternal side, College', value: p.subcategory || '', list: 'subcats', maxlength: 40 }),
    relation: h('input', { class: 'field', placeholder: 'Relation, e.g. Mausi, Roommate', value: p.relation || '', maxlength: 40 }),
    closeness: selectEl([['', 'Closeness…'], [1, 'Very close'], [2, 'Close'], [3, 'Known']], p.closeness),
    access: selectEl(Object.entries(ACCESS_LABEL), p.access || 'guest'),
  };
  const help = h('p', { class: 'muted small' }, ACCESS_HELP[f.access.value]);
  f.access.onchange = () => { help.textContent = ACCESS_HELP[f.access.value]; f.access.dataset.touched = '1'; };
  const auto = () => { if (!f.access.dataset.touched && f.closeness.value) { f.access.value = suggestAccess(Number(f.closeness.value), f.category.value); help.textContent = ACCESS_HELP[f.access.value]; } };
  f.closeness.onchange = auto; f.category.onchange = auto;
  const el = h('div', { class: 'person-form' },
    h('datalist', { id: 'subcats' }, subs.map((x) => h('option', { value: x }))),
    f.name, f.phone,
    h('div', { class: 'two' }, f.side, f.closeness),
    h('div', { class: 'two' }, f.category, f.subcategory),
    f.relation,
    h('label', { class: 'small muted' }, 'Can see', f.access), help);
  const value = () => ({ name: f.name.value, phone: f.phone?.value, side: f.side.value, category: f.category.value || null,
    subcategory: f.subcategory.value, relation: f.relation.value, closeness: f.closeness.value ? Number(f.closeness.value) : null, access: f.access.value });
  return { el, value };
}

function openPanel(...kids) {
  const wrap = h('div', { class: 'sheet-wrap open' });
  const close = () => wrap.remove();
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.append(h('div', { class: 'sheet', style: { transform: 'none', opacity: 1 } }, ...kids));
  document.body.append(wrap);
  return close;
}

async function People() {
  const q = h('input', { class: 'field', placeholder: 'Search name or last 4 digits' });
  const list = h('div', { class: 'people-list' });
  let filter = state.peopleFilter || '', cat = '', subs = [];
  state.peopleFilter = '';
  const summary = h('p', { class: 'muted small people-sum' });
  async function load() {
    const p = new URLSearchParams({ q: q.value }); if (filter) p.set('filter', filter); if (cat) p.set('category', cat);
    const r = await api('/api/admin/users?' + p);
    subs = r.subcategories;
    const n = r.users.length, joined = r.users.filter((u) => u.signed_in).length, face = r.users.filter((u) => u.enrolled).length;
    summary.textContent = `${n} shown · ${joined} signed up · ${face} with face set up${n >= 1000 ? ' (first 1000)' : ''}`;
    // group: category → sub-group
    const groups = new Map();
    for (const u of r.users) {
      const key = u.listed ? `${u.category || 'Not grouped'}${u.subcategory ? ' · ' + u.subcategory : ''}` : 'Joined by link';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(u);
    }
    fill(list, groups.size ? [...groups].map(([key, us]) => h('section', { class: 'pgroup' },
      h('h4', {}, key, h('small', {}, ` ${us.length}`)),
      us.map(row))) : h('p', { class: 'muted pad' }, 'Nobody here yet.'));
  }
  const avatar = (u) => u.face_crop
    ? h('span', { class: 'pav face' + (u.closeness ? ' c' + u.closeness : '') }, h('img', { src: `/img/crop/${u.face_crop}.jpg`, alt: '', loading: 'lazy' }))
    : h('span', { class: 'pav c' + (u.closeness || 0) }, (u.name || '?')[0]);
  const row = (u) => h('button', { class: 'prow', onclick: () => edit(u) },
    avatar(u),
    h('span', { class: 'pmain' }, h('b', {}, u.name), h('small', {}, [u.relation, u.side === 'bride' ? "Bride's side" : "Groom's side", '••' + u.phone_last4,
      u.login_count ? `${u.login_count} sign-in${u.login_count === 1 ? '' : 's'}${u.logins_today ? ` (${u.logins_today} today)` : ''}` : null].filter(Boolean).join(' · '))),
    h('span', { class: 'ptags' },
      u.closeness ? h('i', { class: 'tag c' + u.closeness }, CLOSE_LABEL[u.closeness]) : null,
      u.role === 'admin' ? h('i', { class: 'tag acc' }, 'Admin') : u.access !== 'guest' ? h('i', { class: 'tag acc' }, ACCESS_LABEL[u.access]) : null,
      h('i', { class: 'tag ' + (u.signed_in ? (u.enrolled ? 'ok' : 'wait') : 'wait') },
        u.signed_in ? (u.enrolled ? (u.face_how === 'admin_photo' ? 'Face ✓ (photo)' : 'Face ✓') : 'No face yet') : (u.enrolled ? 'Face ✓ · not joined' : 'Not joined')),
      u.role === 'guest' && u.login_count > 0 && !u.last_seen ? h('i', { class: 'tag warn' }, 'Browser blocked sign-in') : null));

  function edit(u) {
    const form = personForm(u, subs);
    const act = async (fn, msg) => { try { await fn(); toast(msg || 'Saved'); close(); load(); } catch (e) { toast(e.message); } };
    const post = (action) => api(`/api/admin/users/${u.id}`, { method: 'POST', body: { action } });
    const sharesBox = h('div', { class: 'share-grants' }, h('p', { class: 'muted small' }, 'Loading…'));
    if (u.role !== 'admin') guestShares(u, sharesBox);
    const close = openPanel(h('h2', {}, u.name),
      h('p', { class: 'muted small' }, `••••${u.phone_last4} · ${u.uploads} uploads · ${u.matched} photos found · ${u.family} family faces${u.status === 'banned' ? ' · BANNED' : ''}`),
      h('p', { class: 'muted small' }, `Signed in ${u.login_count || 0} time${u.login_count === 1 ? '' : 's'} in total, ${u.logins_today || 0} today${u.last_login_at ? ` · last ${fmtDate(u.last_login_at)}` : ''}`),
      form.el,
      h('button', { class: 'btn primary wide', onclick: () => act(() => api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: form.value() })) }, 'Save'),
      u.role === 'admin' ? null : h('h3', { class: 'sheet-h' }, 'Extra photos shared with them'),
      u.role === 'admin' ? null : sharesBox,
      h('div', { class: 'admin-actions' },
        u.role === 'admin' ? null : h('button', { class: 'btn', onclick: () => { close(); shareSheet({ to: [u], title: `Give ${u.name} more photos` }); } }, `Give ${u.name} more photos…`),
        h('button', { class: 'btn', onclick: () => { close(); shareSheet({ what: { kind: 'user', targets: [u.id], label: `${u.name}'s photos` }, title: `Share ${u.name}'s photos` }); } }, `Share ${u.name}'s photos with…`)),
      h('div', { class: 'admin-actions' },
        h('button', { class: 'btn', onclick: () => { close(); faceFromPhoto(u); } }, u.enrolled ? 'Add a family face from a photo' : 'Set their face from a photo'),
        u.role === 'admin' ? null : h('button', { class: 'btn', onclick: () => confirm(`Reset ${u.name}'s face?`) && act(() => post('reset_face'), 'Face reset') }, 'Reset face'),
        u.role === 'admin' ? null : h('button', { class: 'btn', onclick: () => act(() => post('unlock'), 'Unlocked') }, 'Unlock face setup'),
        u.role === 'admin' || !u.logins_today ? null : h('button', { class: 'btn', onclick: () => act(() => post('reset_login'), 'They can sign in again today') }, 'Reset today’s sign-in limit'),
        u.role === 'admin' ? null : h('button', { class: 'btn', onclick: () => act(() => post(u.status === 'banned' ? 'unban' : 'ban')) }, u.status === 'banned' ? 'Unban' : 'Ban'),
        u.listed && u.role !== 'admin' ? h('button', { class: 'btn', onclick: () => confirm(`Remove ${u.name} from your list? If they already joined, they stay as a normal guest.`) && act(() => post('unlist'), 'Removed from list') }, 'Remove from list') : null,
        u.role === 'admin' ? null : h('button', { class: 'btn danger', onclick: () => confirm(`Delete ${u.name}, their face and their uploads?`) && act(() => post('delete'), 'Deleted') }, 'Delete account')));
  }

  function addOne() {
    const form = personForm({}, subs);
    const err = h('p', { class: 'err' });
    const close = openPanel(h('h2', {}, 'Add a person'), form.el, err,
      h('button', { class: 'btn primary wide', onclick: async () => {
        const v = form.value();
        try {
          const r = await api('/api/admin/people', { method: 'POST', body: { people: [v] } });
          if (r.invalid.length) { err.textContent = 'Check the mobile number'; return; }
          toast(r.added.length ? `Added ${v.name}` : `Updated ${v.name}`); close(); load();
        } catch (e) { err.textContent = e.message; }
      } }, 'Add'));
  }

  async function fromContacts() {
    try {
      const picked = await navigator.contacts.select(['name', 'tel'], { multiple: true });
      const rows = picked.map((c) => ({ name: (c.name || [])[0] || '', phone: (c.tel || [])[0] || '' })).filter((r) => r.phone);
      if (rows.length) bulk(rows);
    } catch { /* cancelled */ }
  }

  function bulk(prefill = []) {
    const shared = personForm({}, subs);
    shared.el.querySelector('input[placeholder="Name"]').remove();
    shared.el.querySelector('input[type=tel]')?.remove();
    const ta = h('textarea', { class: 'field', rows: 8, placeholder: 'One person per line:\nName, mobile\nName, mobile, relation' },
      prefill.map((r) => `${r.name}, ${r.phone}`).join('\n'));
    const err = h('p', { class: 'err' });
    const close = openPanel(h('h2', {}, prefill.length ? `Add ${prefill.length} contacts` : 'Paste a list'),
      ta, h('p', { class: 'muted small' }, 'These settings apply to everyone in the list. You can change anyone later.'), shared.el, err,
      h('button', { class: 'btn primary wide', onclick: async () => {
        const common = shared.value();
        const people = ta.value.split('\n').map((l) => l.split(/[,\t;]/).map((x) => x.trim())).filter((p) => p.length >= 2 && p[1])
          .map(([name, phone, relation]) => ({ ...common, name, phone, relation: relation || common.relation }));
        if (!people.length) { err.textContent = 'Add at least one line: Name, mobile'; return; }
        try {
          const r = await api('/api/admin/people', { method: 'POST', body: { people } });
          toast(`Added ${r.added.length}, updated ${r.updated.length}`);
          if (r.invalid.length) { err.textContent = `Could not read these numbers: ${r.invalid.join(', ')}`; load(); return; }
          close(); load();
        } catch (e) { err.textContent = e.message; }
      } }, 'Add everyone'));
  }

  q.addEventListener('input', () => { clearTimeout(q.t); q.t = setTimeout(load, 300); });
  const seg = (label, f) => h('button', { class: 'seg' + (f === filter ? ' on' : ''), onclick: (e) => { filter = f; e.currentTarget.parentElement.querySelectorAll('.seg').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); load(); } }, label);
  const catSel = selectEl([['', 'All categories'], ...CATS.map((c) => [c, c])], '', { onchange: (e) => { cat = e.target.value; load(); } });
  fill(body,
    h('div', { class: 'card' },
      h('h3', {}, 'Family & friends'),
      h('p', { class: 'muted small' }, 'Add people before the wedding. When they sign in with that number, they get what you set here. Numbers are stored scrambled; only the last 4 digits are kept.'),
      h('div', { class: 'admin-actions' },
        h('button', { class: 'btn primary', onclick: addOne }, '+ Add a person'),
        'contacts' in navigator && 'select' in navigator.contacts ? h('button', { class: 'btn', onclick: fromContacts }, 'Pick from contacts') : null,
        h('button', { class: 'btn', onclick: () => bulk() }, 'Paste a list'))),
    h('div', { class: 'card' }, q, catSel,
      h('div', { class: 'side-toggle wrap' }, seg('Everyone', ''), seg('Signed up', 'signed_up'), seg('Face set up', 'face'), seg('Stuck', 'stuck'), seg('My list', 'listed'), seg('Everything', 'inner'), seg('Their side', 'family'), seg('Helpers', 'helper'),
        seg('Not joined', 'not_signed_in'), seg('Frequent sign-ins', 'frequent'), seg('No face', 'no_face'), seg('Banned', 'banned'))),
    summary, list);
  load();
}

// Face from a photo: pick the person in a group photo, attach as their own face or as a family face
async function faceFromPhoto(u) {
  const input = h('input', { type: 'file', accept: 'image/jpeg', class: 'visually-hidden' });
  const label = h('input', { class: 'field', placeholder: 'Name of this family member, e.g. Dadi', maxlength: 40 });
  const asSel = selectEl(u.enrolled ? [['family', `A family member, shown in ${u.name}'s album`]] : [['self', `${u.name} themself`], ['family', `A family member, shown in ${u.name}'s album`]], u.enrolled ? 'family' : 'self');
  const faces = h('div', { class: 'face-picks' });
  const err = h('p', { class: 'err' });
  const syncLabel = () => { label.hidden = asSel.value === 'self'; };
  asSel.onchange = syncLabel; syncLabel();
  let preview = null, chosen = null;
  input.onchange = async () => {
    const file = input.files[0]; if (!file) return;
    err.textContent = ''; fill(faces, h('p', { class: 'muted small' }, 'Finding faces…'));
    try {
      const res = await fetch('/api/admin/faces/preview', { method: 'POST', body: file, headers: { 'content-type': 'image/jpeg' }, credentials: 'same-origin' });
      const d = await res.json(); if (!res.ok) throw new Error(d.error || 'Failed');
      preview = d.previewId; chosen = d.faces.length === 1 ? 0 : null;
      fill(faces, d.faces.map((f) => h('button', { class: 'face-pick' + (f.i === chosen ? ' on' : ''), onclick: (e) => { chosen = f.i; faces.querySelectorAll('.face-pick').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); } },
        h('img', { src: 'data:image/jpeg;base64,' + f.crop, alt: '' }), f.quality < 0.25 ? h('small', {}, 'too blurry') : null)));
    } catch (e) { fill(faces); err.textContent = e.message; }
  };
  const close = openPanel(h('h2', {}, 'Face from a photo'),
    h('p', { class: 'muted small' }, 'For people without a smartphone, or to set someone up before the wedding. Use a clear, recent photo where the face is large and facing the camera.'),
    h('label', { class: 'small muted' }, 'This face is', asSel), label,
    h('button', { class: 'btn wide', onclick: () => input.click() }, 'Choose photo'), input, faces, err,
    h('button', { class: 'btn primary wide', onclick: async () => {
      if (!preview) { err.textContent = 'Choose a photo first'; return; }
      if (chosen === null) { err.textContent = 'Tap the right face'; return; }
      try {
        await api('/api/admin/faces', { method: 'POST', body: { previewId: preview, index: chosen, userId: u.id, as: asSel.value, label: label.value } });
        toast('Face added. Their photos will appear within a few minutes.'); close(); show('People');
      } catch (e) { err.textContent = e.message; }
    } }, 'Save face'));
}

// ---------------- Sharing: extra photos for guests you choose ----------------
// Kinds: user (everything someone is in or uploaded), person (a face group), event (one event, or one side of it), photo (picked photos)
const KIND_ICON = { user: '👤', person: '🙂', event: '📅', photo: '🖼️' };
const grantText = (g) => (g.kind === 'user' ? `Photos of ${g.label}` : g.kind === 'person' ? `Photos with ${g.label}` : g.kind === 'event' ? `All of ${g.label}` : g.label);
const eventOptions = () => config.events.flatMap((e) => [
  [e.id, e.name + (e.sides.length > 1 ? ' (both sides)' : '')],
  ...(e.sides.length > 1 ? e.sides.map((s) => [`${e.id}:${s}`, `${e.name}, ${config.sides[s].label}`]) : []),
]);

/** Pick one or more guests from the People list. Returns { el, chosen() }. */
function guestPicker(preset = [], exclude = new Set()) {
  const chosen = new Map(preset.map((u) => [u.id, u]));
  const q = h('input', { class: 'field', placeholder: 'Search name, relation or last 4 digits' });
  const chips = h('div', { class: 'share-chosen' });
  const list = h('div', { class: 'share-list' }, h('p', { class: 'muted small' }, 'Loading your People list…'));
  const groupsRow = h('div', { class: 'side-toggle wrap' });
  let users = [];
  const label = (u) => `${u.name}${u.relation ? ' · ' + u.relation : ''} ••${u.phone_last4}`;
  function renderChips() {
    fill(chips, chosen.size ? [...chosen.values()].map((u) => h('button', { class: 'seg on', title: 'Remove', onclick: () => { chosen.delete(u.id); renderChips(); renderList(); } }, `${u.name} ✕`))
      : h('p', { class: 'muted small' }, 'Nobody chosen yet.'));
  }
  function renderList() {
    const term = q.value.trim().toLowerCase();
    const rows = users.filter((u) => !exclude.has(u.id) && u.role !== 'admin')
      .filter((u) => !term || `${u.name} ${u.relation || ''} ${u.subcategory || ''} ${u.phone_last4}`.toLowerCase().includes(term));
    const shown = rows.slice(0, 60);
    fill(list, shown.length ? [
      ...shown.map((u) => h('label', { class: 'share-row' },
        h('input', { type: 'checkbox', checked: chosen.has(u.id), onchange: (e) => { if (e.target.checked) chosen.set(u.id, u); else chosen.delete(u.id); renderChips(); } }),
        h('span', {}, h('b', {}, u.name), h('small', { class: 'muted' }, ` ${[u.relation, u.subcategory || u.category, '••' + u.phone_last4].filter(Boolean).join(' · ')}`)))),
      rows.length > shown.length ? h('p', { class: 'muted small' }, `${rows.length - shown.length} more. Type to narrow down.`) : null,
    ] : h('p', { class: 'muted small' }, term ? 'Nobody matches.' : 'Your People list is empty.'));
  }
  peopleList().then((us) => {
    users = us;
    // one tap to choose a whole group, e.g. everyone in "Family · Maternal side"
    const groups = new Map();
    for (const u of us) {
      if (u.role === 'admin' || exclude.has(u.id) || !u.category) continue;
      const k = u.subcategory ? `${u.category} · ${u.subcategory}` : u.category;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(u);
    }
    fill(groupsRow, [...groups].slice(0, 12).map(([k, members]) => h('button', { class: 'seg', onclick: () => { for (const u of members) chosen.set(u.id, u); renderChips(); renderList(); } }, `+ ${k} (${members.length})`)));
    renderList();
  }).catch((e) => fill(list, h('p', { class: 'err' }, e.message)));
  q.addEventListener('input', () => { clearTimeout(q.t); q.t = setTimeout(renderList, 150); });
  renderChips();
  return { el: h('div', { class: 'share-picker' }, chips, q, groupsRow, list), chosen: () => [...chosen.values()] };
}

/**
 * Share sheet. what = { kind, targets, label } to share something already chosen (a face, picked photos, someone's photos);
 * leave it out to pick what to share here. to = guests to start with.
 */
function shareSheet({ what = null, to = [], title, done } = {}) {
  const err = h('p', { class: 'err' });
  let pick = null; // () => { kind, targets } when choosing here
  let whatBox = null;
  if (!what) {
    const kindSel = selectEl([['user', 'Photos of someone (everything they are in or uploaded)'], ['person', 'Photos with a face from the Faces tab'], ['event', 'A whole event']], 'user');
    const slot = h('div');
    const exclude = new Set(to.map((u) => u.id));
    const renderWhat = () => {
      if (kindSel.value === 'event') {
        const ev = selectEl(eventOptions(), '');
        fill(slot, ev);
        pick = () => ({ kind: 'event', targets: [ev.value] });
      } else if (kindSel.value === 'person') {
        const sel = selectEl([['', 'Loading faces…']], '');
        fill(slot, sel, h('p', { class: 'muted small' }, 'Named or linked faces only. Name a face in the Faces tab first if it is missing. New photos of them are included automatically.'));
        knownPeople().then((ppl) => fill(sel, h('option', { value: '' }, 'Choose a face…'),
          ppl.filter((x) => x.known && !x.hidden).sort((a, b) => b.photos - a.photos).map((x) => h('option', { value: x.id }, `${x.display} (${x.photos})`)))).catch(() => {});
        pick = () => ({ kind: 'person', targets: sel.value ? [sel.value] : [] });
      } else {
        const inp = h('input', { class: 'field', placeholder: 'Type to pick from your People list', list: 'share-users' });
        const dl = h('datalist', { id: 'share-users' });
        let us = [];
        peopleList().then((x) => { us = x.filter((u) => !exclude.has(u.id)); fill(dl, us.map((u) => h('option', { value: `${u.name} ••${u.phone_last4}` }))); }).catch(() => {});
        fill(slot, inp, dl, h('p', { class: 'muted small' }, 'Everything their own album shows: photos they are in (found by their face), their family faces, and their uploads. New ones are included automatically.'));
        pick = () => {
          const v = inp.value.trim();
          const u = us.find((x) => `${x.name} ••${x.phone_last4}` === v) || us.filter((x) => x.name.toLowerCase() === v.toLowerCase()).at(0);
          return { kind: 'user', targets: u ? [u.id] : [] };
        };
      }
    };
    kindSel.onchange = renderWhat; renderWhat();
    whatBox = h('div', {}, h('h3', { class: 'sheet-h' }, 'What to share'), kindSel, slot);
  }
  const picker = guestPicker(to, new Set(what?.kind === 'user' ? what.targets : []));
  const btn = h('button', { class: 'btn primary wide' }, 'Share');
  btn.onclick = async () => {
    err.textContent = '';
    const w = what || pick();
    if (!w.targets.length || w.targets.some((x) => !x)) { err.textContent = 'Choose what to share'; return; }
    const guests = picker.chosen();
    if (!guests.length) { err.textContent = 'Choose at least one person'; return; }
    btn.disabled = true; btn.textContent = 'Sharing…';
    try {
      let grantId;
      for (let i = 0; i < w.targets.length; i += 500) {
        const r = await api('/api/admin/shares', { method: 'POST', body: { kind: w.kind, targets: w.targets.slice(i, i + 500), to: guests.map((u) => u.id), grantId } });
        grantId = r.grantId;
      }
      toast(`Shared with ${guests.length === 1 ? guests[0].name : guests.length + ' people'}`);
      close(); done?.();
    } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = 'Share'; }
  };
  const close = openPanel(
    h('h2', {}, title || (what ? `Share ${what.label}` : 'Share more photos')),
    h('p', { class: 'muted small' }, 'Only the people you choose get these photos, under Highlights → Shared with you. Nobody else’s album changes, and hidden photos stay hidden. You can take it back any time in Admin → Sharing.'),
    whatBox,
    h('h3', { class: 'sheet-h' }, 'Share with'),
    picker.el, err, btn);
}

/** One guest's extra photos, with a ✕ to take each back. Used in People. */
async function guestShares(u, box) {
  let r;
  try { r = await api(`/api/admin/shares/user/${u.id}`); } catch (e) { fill(box, h('p', { class: 'err' }, e.message)); return; }
  fill(box, r.grants.length ? [
    h('p', { class: 'muted small' }, `${r.photos} photo${r.photos === 1 ? '' : 's'} shared with ${u.name} on top of their own album.`),
    ...r.grants.map((g) => h('div', { class: 'share-grant' }, h('span', {}, `${KIND_ICON[g.kind]} ${grantText(g)}`),
      h('button', { class: 'link-btn danger', onclick: async () => {
        if (!confirm(`Stop sharing "${grantText(g)}" with ${u.name}?`)) return;
        try { await api(`/api/admin/shares/${g.grantId}?user=${u.id}`, { method: 'DELETE' }); toast('Taken back'); guestShares(u, box); } catch (e) { toast(e.message); }
      } }, 'Take back'))),
  ] : h('p', { class: 'muted small' }, 'Nothing extra shared yet.'));
}

async function Sharing() {
  const list = h('div', { class: 'rows' }, h('p', { class: 'muted pad' }, 'Loading…'));
  async function load() {
    let r;
    try { r = await api('/api/admin/shares'); } catch (e) { fill(list, h('p', { class: 'err pad' }, e.message)); return; }
    const byUser = new Map();
    for (const g of r.grants) { if (!byUser.has(g.userId)) byUser.set(g.userId, { name: g.name, phoneLast4: g.phoneLast4, id: g.userId, grants: [] }); byUser.get(g.userId).grants.push(g); }
    fill(list, byUser.size ? [...byUser.values()].map((u) => h('div', { class: 'share-user' },
      h('div', { class: 'share-user-head' }, h('b', {}, u.name), h('small', { class: 'muted' }, ` ••${u.phoneLast4}`),
        h('button', { class: 'link-btn', onclick: () => shareSheet({ to: [{ id: u.id, name: u.name, phone_last4: u.phoneLast4 }], title: `Give ${u.name} more photos`, done: load }) }, '+ More')),
      u.grants.map((g) => h('div', { class: 'share-grant' }, h('span', {}, `${KIND_ICON[g.kind]} ${grantText(g)}`, h('small', { class: 'muted' }, ` · ${fmtDate(g.at)}`)),
        h('button', { class: 'link-btn danger', onclick: async () => {
          if (!confirm(`Stop sharing "${grantText(g)}" with ${u.name}?`)) return;
          try { await api(`/api/admin/shares/${g.grantId}?user=${u.id}`, { method: 'DELETE' }); toast('Taken back'); load(); } catch (e) { toast(e.message); }
        } }, 'Take back')))))
      : h('p', { class: 'muted pad' }, 'Nothing shared yet. Everyone sees their own photos, Highlights, and what their access level allows.'));
  }
  fill(body,
    h('div', { class: 'card' },
      h('h3', {}, 'Share more photos with people you choose'),
      h('p', { class: 'muted small' }, 'Give chosen guests someone else’s photos (for example, let Neha see everything Rekha is in), all photos with a face, a whole event, or photos you pick in the Photos tab with Select → Share. They find them under Highlights → Shared with you.'),
      h('button', { class: 'btn primary wide', onclick: () => shareSheet({ done: load }) }, '+ Share photos')),
    list);
  load();
}
