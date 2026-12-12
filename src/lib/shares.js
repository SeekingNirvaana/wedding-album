// Extra sharing, set by an admin for guests they choose: someone else's photos, a face group, an event, or picked photos.
// Nothing here changes what anyone else sees. Hidden photos stay hidden.
import { HttpError, json, readJson, now, ID_RE } from './util.js';
import { audit } from './store.js';
import { eventById } from '../config.js';

const KINDS = ['user', 'person', 'event', 'photo'];
const SIDES = ['groom', 'bride', 'joint'];
const MAX_TARGETS = 500;
const MAX_TO = 200;

/** SQL: photo p was shared with viewer ?1 by an admin. */
export const SHARED_SQL = `EXISTS (SELECT 1 FROM shares s WHERE s.user_id = ?1 AND (
    (s.kind = 'photo' AND s.target = p.id)
 OR (s.kind = 'event' AND (s.target = p.event OR s.target = p.event || ':' || p.side))
 OR (s.kind = 'user' AND (p.uploader_id = s.target OR EXISTS (SELECT 1 FROM access sa WHERE sa.user_id = s.target AND sa.photo_id = p.id)))
 OR (s.kind = 'person' AND EXISTS (SELECT 1 FROM face_people sp
       WHERE sp.id = COALESCE((SELECT sm.merged_into FROM face_people sm WHERE sm.id = s.target), s.target) AND (
         -- the face group itself, and other groups of the same person (same People entry or same face setup)
         EXISTS (SELECT 1 FROM faces sf JOIN face_people fq ON fq.id = sf.person_id WHERE sf.photo_id = p.id
                   AND (fq.id = sp.id OR (fq.merged_into IS NULL AND (fq.auto_group = sp.auto_group OR fq.user_id = sp.user_id))))
         -- every photo their face setup found, also where the face was too small to group (as Admin → Photos shows)
      OR EXISTS (SELECT 1 FROM access sa WHERE sa.photo_id = p.id AND sa.reason != 'upload' AND (sa.group_id = sp.auto_group
                   OR sa.group_id IN (SELECT g.id FROM face_groups g WHERE g.user_id = sp.user_id AND g.kind = 'self' AND g.status = 'active'))))))))`;

export async function sharedWith(env, userId, photoId) {
  return !!(await env.DB.prepare(`SELECT 1 FROM photos p WHERE p.id = ?2 AND ${SHARED_SQL}`).bind(userId, photoId).first());
}

export async function hasShares(env, userId) {
  return !!(await env.DB.prepare('SELECT 1 FROM shares WHERE user_id = ? LIMIT 1').bind(userId).first());
}

/** Forget shares that point at or belong to a deleted account / photo. */
export function forgetUserStmts(env, userId) {
  return [
    env.DB.prepare('DELETE FROM shares WHERE user_id = ?').bind(userId),
    env.DB.prepare("DELETE FROM shares WHERE kind = 'user' AND target = ?").bind(userId),
  ];
}
export function forgetPhotoStmt(env, photoId) {
  return env.DB.prepare("DELETE FROM shares WHERE kind = 'photo' AND target = ?").bind(photoId);
}

function eventLabel(target) {
  const [ev, side] = target.split(':');
  const e = eventById(ev);
  const sideName = { groom: "groom's side", bride: "bride's side", joint: 'together' }[side];
  return `${e ? e.name : ev}${sideName ? ` (${sideName})` : ''}`;
}

/** Check the targets and work out a label for the list. */
async function checkTargets(env, kind, targets) {
  if (!Array.isArray(targets) || !targets.length || targets.length > MAX_TARGETS) throw new HttpError(400, `Choose between 1 and ${MAX_TARGETS}`);
  const list = [...new Set(targets.map(String))];
  if (kind === 'event') {
    for (const t of list) {
      const [ev, side, extra] = t.split(':');
      if (extra !== undefined || !eventById(ev) || (side !== undefined && (!SIDES.includes(side) || !eventById(ev).sides.includes(side)))) throw new HttpError(400, 'Unknown event');
    }
    return { list, label: list.map(eventLabel).join(', ') };
  }
  if (list.some((t) => !ID_RE.test(t))) throw new HttpError(400, 'Bad request');
  const ph = list.map(() => '?').join(',');
  if (kind === 'user') {
    const { results } = await env.DB.prepare(`SELECT id, name FROM users WHERE id IN (${ph})`).bind(...list).all();
    if (results.length !== list.length) throw new HttpError(404, 'Person not found');
    return { list, label: results.map((r) => r.name || 'Someone').join(', ') };
  }
  if (kind === 'person') {
    const { results } = await env.DB.prepare(
      `SELECT fp.id, COALESCE(fp.name, u.name) AS name FROM face_people fp LEFT JOIN users u ON u.id = fp.user_id WHERE fp.id IN (${ph}) AND fp.merged_into IS NULL`).bind(...list).all();
    if (results.length !== list.length) throw new HttpError(404, 'Face group not found. Refresh and try again.');
    return { list, label: results.map((r) => r.name || 'Unnamed face').join(', ') };
  }
  const { n } = await env.DB.prepare(`SELECT COUNT(*) AS n FROM photos WHERE id IN (${ph})`).bind(...list).first();
  if (n !== list.length) throw new HttpError(404, 'Some photos were not found. Refresh and try again.');
  return { list, label: null };
}

async function listGrants(env) {
  const { results } = await env.DB.prepare(
    `SELECT s.user_id, s.grant_id, s.kind, MIN(s.label) AS label, MIN(s.target) AS target, COUNT(*) AS n, MIN(s.created_at) AS created_at,
            u.name, u.phone_last4
       FROM shares s JOIN users u ON u.id = s.user_id
      GROUP BY s.user_id, s.grant_id, s.kind ORDER BY u.name COLLATE NOCASE, created_at DESC LIMIT 2000`).all();
  return results.map((r) => ({
    userId: r.user_id, name: r.name, phoneLast4: r.phone_last4, grantId: r.grant_id, kind: r.kind,
    label: r.kind === 'photo' ? `${r.n} chosen photo${r.n === 1 ? '' : 's'}` : r.label, target: r.kind === 'user' ? r.target : null,
    n: r.n, at: r.created_at,
  }));
}

/** How many photos a guest gets through their shares (that they would not see anyway is not worked out). */
async function countFor(env, userId) {
  const { n } = await env.DB.prepare(`SELECT COUNT(*) AS n FROM photos p WHERE p.hidden = 0 AND p.status = 'ready' AND ${SHARED_SQL}`).bind(userId).first();
  return n;
}

// ---------------- admin API: /api/admin/shares ----------------
export async function handleShares(request, env, admin, path, url) {
  const method = request.method;
  if (path === '' && method === 'GET') return json({ grants: await listGrants(env) });

  // { to: [userId], kind, targets: [..], grantId? } — grantId continues a large photo share sent in parts
  if (path === '' && method === 'POST') {
    const body = await readJson(request, 128 * 1024);
    const kind = String(body.kind || '');
    if (!KINDS.includes(kind)) throw new HttpError(400, 'Bad request');
    const to = [...new Set((Array.isArray(body.to) ? body.to : []).map(String))];
    if (!to.length || to.length > MAX_TO || to.some((id) => !ID_RE.test(id))) throw new HttpError(400, 'Choose who to share with');
    const { results: viewers } = await env.DB.prepare(`SELECT id FROM users WHERE id IN (${to.map(() => '?').join(',')})`).bind(...to).all();
    if (viewers.length !== to.length) throw new HttpError(404, 'Person not found');
    const { list, label } = await checkTargets(env, kind, body.targets);
    const grantId = body.grantId && ID_RE.test(String(body.grantId)) ? String(body.grantId) : crypto.randomUUID();
    const t = now();
    const stmts = [];
    let skipped = 0;
    for (const v of to) {
      for (const target of list) {
        if (kind === 'user' && target === v) { skipped += 1; continue; } // their own photos already
        stmts.push(env.DB.prepare(`INSERT INTO shares (user_id, kind, target, grant_id, label, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
                                    ON CONFLICT(user_id, kind, target) DO NOTHING`).bind(v, kind, target, grantId, label, admin, t));
      }
    }
    for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
    await audit(env, admin, 'share', grantId, { kind, to: to.length, targets: list.length, label });
    return json({ ok: true, grantId, added: stmts.length, skipped });
  }

  // a guest's shares, with how many photos they open up
  let m = path.match(/^\/user\/([0-9a-f-]{36})$/);
  if (m && method === 'GET') {
    const grants = (await listGrants(env)).filter((g) => g.userId === m[1]);
    return json({ grants, photos: grants.length ? await countFor(env, m[1]) : 0 });
  }

  // take back one share from one guest (?user=) or from everyone it was given to
  m = path.match(/^\/([0-9a-f-]{36})$/);
  if (m && method === 'DELETE') {
    const user = url.searchParams.get('user');
    if (user && !ID_RE.test(user)) throw new HttpError(400, 'Bad request');
    const r = user
      ? await env.DB.prepare('DELETE FROM shares WHERE grant_id = ? AND user_id = ?').bind(m[1], user).run()
      : await env.DB.prepare('DELETE FROM shares WHERE grant_id = ?').bind(m[1]).run();
    await audit(env, admin, 'unshare', m[1], { user: user || 'all', removed: r.meta.changes });
    return json({ ok: true, removed: r.meta.changes });
  }
  throw new HttpError(404, 'Not found');
}
