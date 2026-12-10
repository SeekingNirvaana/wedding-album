// Automatic duplicate removal. The same picture uploaded twice (re-selected, or forwarded on WhatsApp and
// uploaded by someone else) is kept once: the largest copy wins, everyone who uploaded it keeps it in
// "My uploads", and Highlights / hidden / guest activity carry over. Burst shots are different photos and stay.
import { deletePhoto } from './photos.js';
import { audit } from './store.js';
import { now } from './util.js';

const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return d;
}

// Same picture: tiny differences from resizing/recompression only
const MAX_D64 = 3, MAX_D256 = 14, MAX_AR = 0.02;

export function isDuplicate(a, b) {
  return hamming(a.d64, b.d64) <= MAX_D64 && hamming(a.d256, b.d256) <= MAX_D256 && Math.abs(a.ar - b.ar) / Math.max(a.ar, b.ar) <= MAX_AR;
}

/** Stores the fingerprint for a photo, then merges it with any copies already in the album. Returns the id that was kept. */
export async function storeAndDedupe(env, photoId, hash) {
  if (!hash?.d64 || !hash?.d256) return photoId;
  const b = [0, 4, 8, 12].map((i) => hash.d64.slice(i, i + 4));
  await env.DB.prepare('UPDATE photos SET d64 = ?, d256 = ?, ar = ?, b0 = ?, b1 = ?, b2 = ?, b3 = ? WHERE id = ?')
    .bind(hash.d64, hash.d256, hash.ar, ...b, photoId).run();
  // Any copy within 3 bits must share at least one 16-bit band exactly
  const { results } = await env.DB.prepare(
    `SELECT id, uploader_id, w, h, d64, d256, ar, created_at, highlight, hidden FROM photos
     WHERE status = 'ready' AND d64 IS NOT NULL AND (b0 = ? OR b1 = ? OR b2 = ? OR b3 = ? OR id = ?) LIMIT 60`)
    .bind(...b, photoId).all();
  const me = results.find((r) => r.id === photoId);
  if (!me) return photoId;
  const copies = results.filter((r) => r.id !== photoId && isDuplicate(me, r));
  if (!copies.length) return photoId;
  // Deterministic choice, so two copies processed at the same moment agree on the keeper
  const group = [me, ...copies].sort((x, y) => (y.w * y.h - x.w * x.h) || (x.created_at - y.created_at) || (x.id < y.id ? -1 : 1));
  const keeper = group[0];
  for (const other of group.slice(1)) await merge(env, other, keeper);
  return keeper.id;
}

async function merge(env, from, into) {
  const t = now();
  await env.DB.batch([
    // Everyone who could see the copy (its uploader, people recognised in it) can see the kept one
    env.DB.prepare(`INSERT OR IGNORE INTO access (user_id, photo_id, reason, group_id, score, created_at, face_id)
                    SELECT user_id, ?, reason, group_id, score, ?, NULL FROM access WHERE photo_id = ?`).bind(into.id, t, from.id),
    env.DB.prepare(`INSERT OR IGNORE INTO engage (photo_id, user_id, kind, at) SELECT ?, user_id, kind, at FROM engage WHERE photo_id = ?`).bind(into.id, from.id),
    // Keep the couple's decisions: starred stays starred, hidden stays hidden
    env.DB.prepare('UPDATE photos SET highlight = MAX(highlight, ?), hidden = MAX(hidden, ?) WHERE id = ?').bind(from.highlight, from.hidden, into.id),
  ]);
  await deletePhoto(env, from.id);
  await audit(env, 'system', 'dedup', into.id, { removed: from.id });
}
