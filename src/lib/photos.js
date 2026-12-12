import { HttpError, json, readJson, now, cleanName, ID_RE, SECURITY_HEADERS } from './util.js';
import { getSettings, hit } from './store.js';
import { eventById } from '../config.js';
import { decodeEmb, addTemplates } from './faces.js';
import { zipStream } from './zip.js';
import { refreshAutoLinks, KNOWN_SQL } from './people.js';
import { audit } from './store.js';
import { SHARED_SQL, sharedWith, forgetPhotoStmt } from './shares.js';

const MAX_UPLOAD = 12 * 1024 * 1024;
const isJpeg = (u8) => u8.length > 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff;

function validEventSide(event, side) {
  const ev = eventById(event);
  if (!ev) throw new HttpError(400, 'Unknown event');
  if (!ev.sides.includes(side)) throw new HttpError(400, 'Side not valid for this event');
}

// ---------------- visibility (the single source of truth) ----------------
// Everyone: their uploads, photos they are recognised in, Highlights, and anything an admin shared with them
// (Admin → Sharing: someone's photos, a face group, an event, or picked photos).
// Access levels set by the couple widen that:
//   family → also every photo from their own side's events, plus joint events (Shaadi, Vidai)
//   inner / helper (and admins) → every photo
const BASE = `(p.uploader_id = ?1 OR (p.highlight = 1 AND p.status = 'ready') OR EXISTS (SELECT 1 FROM access a WHERE a.user_id = ?1 AND a.photo_id = p.id)
  OR (p.status = 'ready' AND ${SHARED_SQL}))`;
const SIDES = new Set(['groom', 'bride']);

/** SQL fragment for photos this session may see. Uses ?1 = viewer id. Only fixed, validated values are inlined. */
export function visibleSql(session) {
  if (session.access === 'inner' || session.access === 'helper') return `(p.uploader_id = ?1 OR p.status = 'ready')`;
  if (session.access === 'family' && SIDES.has(session.user.side)) {
    return `(${BASE} OR (p.status = 'ready' AND p.side IN ('joint', '${session.user.side}')))`;
  }
  return BASE;
}

export async function canSee(env, session, photoId) {
  const p = await env.DB.prepare('SELECT id, uploader_id, status, hidden, highlight, side FROM photos WHERE id = ?').bind(photoId).first();
  if (!p) return null;
  if (session.isAdmin) return p;
  if (p.hidden) return null;
  if (p.uploader_id === session.user.id) return p;
  if (p.status !== 'ready') return null;
  if (p.highlight) return p;
  if (session.access === 'inner' || session.access === 'helper') return p;
  if (session.access === 'family' && (p.side === 'joint' || p.side === session.user.side)) return p;
  const a = await env.DB.prepare('SELECT 1 FROM access WHERE user_id = ? AND photo_id = ?').bind(session.user.id, photoId).first();
  if (a) return p;
  return (await sharedWith(env, session.user.id, photoId)) ? p : null;
}

function photoOut(r, session) {
  return {
    id: r.id, event: r.event, side: r.side, source: r.source, credit: r.credit || null,
    w: r.w, h: r.h, t: r.sort_ts, status: r.status, faces: r.face_count,
    highlight: !!r.highlight, hidden: !!r.hidden, mine: r.uploader_id === session.user.id || !!r.co_upload,
    reason: r.reason || null, group: r.group_id || null, lq: r.lqip || null,
  };
}

// ---------------- upload ----------------
export async function upload(request, env, session, ctx) {
  const u = session.user;
  const url = new URL(request.url);
  const settings = await getSettings(env);
  // Admin accounts are never limited, even when the admin passcode is not currently unlocked on this phone
  if (!session.isAdmin && u.role !== 'admin') {
    if (settings.uploads_open !== '1') throw new HttpError(403, 'Uploads are closed');
    if (!u.enrolled) throw new HttpError(403, 'Set up your face first, then you can upload', { code: 'enroll_first' });
    const d = await hit(env, `up:${u.id}:${new Date().toISOString().slice(0, 10)}`, Number(settings.upload_daily_cap) || 300, 86400);
    if (!d.ok) throw new HttpError(429, 'Daily upload limit reached. Thank you for all the photos!');
  }
  const len = Number(request.headers.get('content-length') || 0);
  if (!len || len > MAX_UPLOAD) throw new HttpError(413, 'Photo too large');
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_UPLOAD || !isJpeg(new Uint8Array(buf, 0, 4))) throw new HttpError(415, 'Only JPEG photos');

  const event = url.searchParams.get('event') || 'other';
  const side = url.searchParams.get('side') || 'joint';
  validEventSide(event, side);
  const tk = Number(url.searchParams.get('takenAt'));
  const takenAt = Number.isFinite(tk) && tk > 1.6e12 && tk < now() + 86400_000 ? Math.round(tk) : null;
  const source = session.isAdmin && url.searchParams.get('source') === 'photographer' ? 'photographer' : 'guest';
  const credit = source === 'photographer' ? cleanName(url.searchParams.get('credit')) || 'Photographer' : u.name;

  const id = crypto.randomUUID();
  await env.PHOTOS.put(`orig/${id}.jpg`, buf, { httpMetadata: { contentType: 'image/jpeg' } });
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO photos (id, uploader_id, source, credit, event, side, taken_at, sort_ts, created_at, bytes)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, u.id, source, credit, event, side, takenAt, takenAt || now(), now(), buf.byteLength),
    env.DB.prepare("INSERT INTO access (user_id, photo_id, reason, created_at) VALUES (?, ?, 'upload', ?)").bind(u.id, id, now()),
  ]);
  await env.JOBS.send({ type: 'process', photoId: id });
  return json({ id }, 201);
}

/** Replace a photo with a better-quality original (same ID, same links). Owner only, within 7 days. */
export async function upgrade(request, env, session, photoId) {
  const p = await env.DB.prepare('SELECT uploader_id, status, bytes, created_at FROM photos WHERE id = ?').bind(photoId).first();
  if (!p || p.uploader_id !== session.user.id) throw new HttpError(404, 'Not found');
  if (p.status !== 'ready' || now() - p.created_at > 7 * 86400_000) throw new HttpError(409, 'Cannot upgrade this photo now');
  const len = Number(request.headers.get('content-length') || 0);
  if (!len || len > MAX_UPLOAD) throw new HttpError(413, 'Photo too large');
  const buf = await request.arrayBuffer();
  if (!isJpeg(new Uint8Array(buf, 0, 4))) throw new HttpError(415, 'Only JPEG photos');
  if (buf.byteLength <= (p.bytes || 0) * 1.15) return json({ ok: true, skipped: true });
  await env.PHOTOS.put(`orig/${photoId}.jpg`, buf, { httpMetadata: { contentType: 'image/jpeg' } });
  await env.JOBS.send({ type: 'process', photoId, upgrade: true });
  return json({ ok: true });
}

// ---------------- list ----------------
export async function list(request, env, session) {
  const url = new URL(request.url);
  const scope = url.searchParams.get('scope') || 'all';
  const where = ['?1 IS NOT NULL']; // ?1 is always the viewer's id; keeps numbered bindings consistent
  const args = [session.user.id];
  let from = 'photos p';
  let select = `p.*, EXISTS (SELECT 1 FROM access u WHERE u.user_id = ?1 AND u.photo_id = p.id AND u.reason = 'upload') AS co_upload`;

  // "Mine" includes photos merged from a duplicate this person also uploaded
  if (scope === 'mine') where.push(`(p.uploader_id = ?1 OR EXISTS (SELECT 1 FROM access u WHERE u.user_id = ?1 AND u.photo_id = p.id AND u.reason = 'upload'))`);
  else if (scope === 'highlights') where.push("p.highlight = 1 AND p.status = 'ready'");
  else if (scope === 'shared') where.push(SHARED_SQL);
  else if (scope === 'me' || scope.startsWith('group:')) {
    const groupId = scope === 'me' ? null : scope.slice(6);
    if (groupId && !ID_RE.test(groupId)) throw new HttpError(400, 'Bad scope');
    from = 'access a JOIN photos p ON p.id = a.photo_id';
    select = `p.*, a.reason, a.group_id, EXISTS (SELECT 1 FROM access u WHERE u.user_id = ?1 AND u.photo_id = p.id AND u.reason = 'upload') AS co_upload`;
    where.push("a.user_id = ?1 AND a.reason != 'upload'");
    if (groupId) { where.push(`a.group_id = ?${args.length + 1}`); args.push(groupId); }
    else where.push(`a.group_id IN (SELECT id FROM face_groups WHERE user_id = ?1 AND kind = 'self')`);
  } else if (scope === 'admin' && session.isAdmin) {
    // everything, for moderation
  } else {
    where.push(visibleSql(session));
  }
  if (!session.isAdmin) where.push('p.hidden = 0');
  if (scope !== 'mine' && scope !== 'admin') where.push("p.status = 'ready'");

  const event = url.searchParams.get('event');
  if (event) { where.push(`p.event = ?${args.length + 1}`); args.push(event); }
  const side = url.searchParams.get('side');
  if (side) { where.push(`p.side = ?${args.length + 1}`); args.push(side); }
  const source = url.searchParams.get('source');
  if (source === 'guest' || source === 'photographer') { where.push(`p.source = ?${args.length + 1}`); args.push(source); }
  if (scope === 'admin') {
    const st = url.searchParams.get('status');
    if (['processing', 'ready', 'failed'].includes(st)) { where.push(`p.status = ?${args.length + 1}`); args.push(st); }
    if (url.searchParams.get('hidden') === '1') where.push('p.hidden = 1');
    if (url.searchParams.get('highlight') === '1') where.push('p.highlight = 1');
    const uploader = url.searchParams.get('uploader');
    if (uploader && ID_RE.test(uploader)) { where.push(`p.uploader_id = ?${args.length + 1}`); args.push(uploader); }
    // Faces: a person's face group, photos without faces, or with any known / unknown person
    const person = url.searchParams.get('person');
    if (person && ID_RE.test(person)) {
      // A person with a face set up: every photo their face setup found, plus all their face groups
      const id = await env.DB.prepare(`SELECT COALESCE((SELECT g.id FROM face_groups g WHERE g.user_id = fp.user_id AND g.kind = 'self' AND g.status = 'active' LIMIT 1), fp.auto_group) AS gid
                                         FROM face_people fp WHERE fp.id = ?`).bind(person).first();
      const owner = id?.gid ? (await env.DB.prepare("SELECT user_id FROM face_groups WHERE id = ? AND kind = 'self'").bind(id.gid).first())?.user_id : null;
      if (id?.gid) {
        const n = args.length;
        where.push(`(EXISTS (SELECT 1 FROM access a WHERE a.photo_id = p.id AND a.group_id = ?${n + 2} AND a.reason != 'upload')
                     OR EXISTS (SELECT 1 FROM faces f JOIN face_people fp ON fp.id = f.person_id WHERE f.photo_id = p.id
                                AND (fp.id = ?${n + 1} OR (fp.merged_into IS NULL AND (fp.auto_group = ?${n + 2} OR fp.user_id = ?${n + 3})))))`);
        args.push(person, id.gid, owner || '');
      } else { where.push(`EXISTS (SELECT 1 FROM faces f WHERE f.photo_id = p.id AND f.person_id = ?${args.length + 1})`); args.push(person); }
    }
    const faces = url.searchParams.get('faces');
    if (faces === 'none') where.push('p.face_count = 0');
    if (faces === 'known' || faces === 'unknown') {
      await refreshAutoLinks(env);
      where.push(`EXISTS (SELECT 1 FROM faces f JOIN face_people fp ON fp.id = f.person_id WHERE f.photo_id = p.id AND fp.hidden = 0 AND ${faces === 'known' ? '' : 'NOT '}${KNOWN_SQL})`);
    }
    const fromTs = Number(url.searchParams.get('from')), toTs = Number(url.searchParams.get('to'));
    if (fromTs > 0) { where.push(`p.sort_ts >= ?${args.length + 1}`); args.push(fromTs); }
    if (toTs > 0) { where.push(`p.sort_ts < ?${args.length + 1}`); args.push(toTs); }
  }
  // Admins can ask for the total that matches the filters (first page only)
  let total;
  if (scope === 'admin' && session.isAdmin && url.searchParams.get('count') === '1' && !url.searchParams.get('cursor')) {
    total = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${from} WHERE ${where.join(' AND ')}`).bind(...args).first()).n;
  }
  const cursor = url.searchParams.get('cursor');
  if (cursor) {
    const [ts, cid] = cursor.split('_');
    if (!Number.isFinite(Number(ts)) || !ID_RE.test(cid || '')) throw new HttpError(400, 'Bad cursor');
    where.push(`(p.sort_ts < ?${args.length + 1} OR (p.sort_ts = ?${args.length + 1} AND p.id < ?${args.length + 2}))`);
    args.push(Number(ts), cid);
  }
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 60));
  const sql = `SELECT ${select} FROM ${from} WHERE ${where.join(' AND ') || '1=1'} ORDER BY p.sort_ts DESC, p.id DESC LIMIT ${limit + 1}`;
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  return json({ photos: page.map((r) => photoOut(r, session)), next: results.length > limit && last ? `${last.sort_ts}_${last.id}` : null, total });
}

export async function counts(request, env, session) {
  const scope = new URL(request.url).searchParams.get('scope') || 'all';
  let sql;
  if (scope === 'mine') sql = `SELECT event, side, COUNT(*) AS n FROM photos p WHERE (p.uploader_id = ?1 OR EXISTS (SELECT 1 FROM access u WHERE u.user_id = ?1 AND u.photo_id = p.id AND u.reason = 'upload')) AND p.hidden = 0 GROUP BY event, side`;
  else if (scope === 'me') sql = `SELECT p.event, p.side, COUNT(*) AS n FROM access a JOIN photos p ON p.id = a.photo_id
            WHERE a.user_id = ?1 AND a.group_id IN (SELECT id FROM face_groups WHERE user_id = ?1 AND kind = 'self')
              AND p.hidden = 0 AND p.status = 'ready' GROUP BY p.event, p.side`;
  else if (scope === 'shared') sql = `SELECT event, side, COUNT(*) AS n FROM photos p WHERE ${SHARED_SQL} AND p.hidden = 0 AND p.status = 'ready' GROUP BY event, side`;
  else if (scope === 'highlights') sql = "SELECT event, side, COUNT(*) AS n FROM photos p WHERE p.highlight = 1 AND p.hidden = 0 AND p.status = 'ready' AND ?1 IS NOT NULL GROUP BY event, side";
  else sql = `SELECT event, side, COUNT(*) AS n FROM photos p WHERE ${visibleSql(session)} AND p.hidden = 0 AND p.status = 'ready' GROUP BY event, side`;
  const { results } = await env.DB.prepare(sql).bind(session.user.id).all();
  return json({ counts: results });
}

export async function remove(env, session, photoId) {
  const p = await env.DB.prepare('SELECT uploader_id FROM photos WHERE id = ?').bind(photoId).first();
  if (!p) throw new HttpError(404, 'Not found');
  if (!session.isAdmin && p.uploader_id !== session.user.id) {
    // Someone else's copy of the same picture was kept: take it off this person's uploads only
    const r = await env.DB.prepare("DELETE FROM access WHERE user_id = ? AND photo_id = ? AND reason = 'upload'").bind(session.user.id, photoId).run();
    if (!r.meta.changes) throw new HttpError(403, 'Not yours');
    return json({ ok: true, unlinked: true });
  }
  await deletePhoto(env, photoId);
  return json({ ok: true });
}

export async function deletePhoto(env, photoId) {
  const { results } = await env.DB.prepare('SELECT id FROM faces WHERE photo_id = ?').bind(photoId).all();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM engage WHERE photo_id = ?').bind(photoId),
    env.DB.prepare('DELETE FROM candidates WHERE photo_id = ?').bind(photoId),
    env.DB.prepare('DELETE FROM access WHERE photo_id = ?').bind(photoId),
    env.DB.prepare('DELETE FROM faces WHERE photo_id = ?').bind(photoId),
    env.DB.prepare('DELETE FROM photos WHERE id = ?').bind(photoId),
    forgetPhotoStmt(env, photoId),
  ]);
  const keys = ['orig', 'full', 'view', 'thumb'].map((k) => `${k}/${photoId}.jpg`).concat(results.map((f) => `crop/${f.id}.jpg`));
  for (let i = 0; i < keys.length; i += 900) await env.PHOTOS.delete(keys.slice(i, i + 900));
}

// ---------------- "Is this you?" ----------------
export async function listCandidates(env, session) {
  const { results } = await env.DB.prepare(
    `SELECT c.face_id, c.group_id, c.score, g.label, g.kind FROM candidates c
       JOIN photos p ON p.id = c.photo_id JOIN face_groups g ON g.id = c.group_id
      WHERE c.user_id = ? AND c.status = 'pending' AND p.hidden = 0 AND p.status = 'ready' AND g.status = 'active'
      ORDER BY c.score DESC LIMIT 60`).bind(session.user.id).all();
  return json({ candidates: results.map((r) => ({ faceId: r.face_id, who: r.kind === 'self' ? 'you' : r.label })) });
}

export async function answerCandidate(request, env, session, faceId) {
  const body = await readJson(request);
  const c = await env.DB.prepare(
    `SELECT c.*, f.quality, f.q, f.s FROM candidates c JOIN faces f ON f.id = c.face_id WHERE c.user_id = ? AND c.face_id = ? AND c.status = 'pending'`
  ).bind(session.user.id, faceId).first();
  if (!c) throw new HttpError(404, 'Not found');
  const yes = body.answer === 'yes';
  const stmts = [env.DB.prepare('UPDATE candidates SET status = ? WHERE user_id = ? AND face_id = ?').bind(yes ? 'yes' : 'no', session.user.id, faceId)];
  if (yes) {
    stmts.push(env.DB.prepare(`INSERT INTO access (user_id, photo_id, reason, group_id, score, created_at, face_id) VALUES (?, ?, 'confirmed', ?, ?, ?, ?)
                               ON CONFLICT(user_id, photo_id, group_id) DO NOTHING`).bind(session.user.id, c.photo_id, c.group_id, c.score, now(), faceId));
  }
  await env.DB.batch(stmts);
  // A confirmed, good-quality face teaches the template the wedding-day look (capped, and only close calls)
  if (yes && c.quality >= 0.6 && c.score >= 0.36) {
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM templates WHERE group_id = ? AND source = 'confirmed'").bind(c.group_id).first();
    if (n < 6) {
      await addTemplates(env, c.group_id, [{ q: c.q, s: c.s }], 'confirmed');
      await env.JOBS.send({ type: 'scan', groupId: c.group_id, cursor: 0 });
    }
  }
  return json({ ok: true });
}

// ---------------- images ----------------
export async function serveImage(request, env, session, url) {
  const m = url.pathname.match(/^\/img\/(full|view|thumb|crop)\/([0-9a-f-]{36}|\d{1,12})\.jpg$/);
  if (!m) return new Response('Not found', { status: 404 });
  const [, size, id] = m;
  let key;
  if (size === 'crop') {
    if (!/^\d+$/.test(id)) return new Response('Not found', { status: 404 });
    if (!session.isAdmin) {
      const c = await env.DB.prepare('SELECT 1 FROM candidates WHERE user_id = ? AND face_id = ?').bind(session.user.id, Number(id)).first();
      if (!c) return new Response('Not found', { status: 404 });
    }
    key = `crop/${id}.jpg`;
  } else {
    if (!ID_RE.test(id)) return new Response('Not found', { status: 404 });
    const p = await canSee(env, session, id);
    if (!p) return new Response('Not found', { status: 404 });
    key = p.status === 'ready' ? `${size}/${id}.jpg` : `orig/${id}.jpg`;
  }
  const etag = `"${key}"`;
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
  const obj = await env.PHOTOS.get(key);
  if (!obj) return new Response('Not found', { status: 404 });
  const headers = new Headers({
    'content-type': 'image/jpeg',
    'cache-control': key.startsWith('orig/') ? 'private, no-store' : 'private, max-age=2592000, immutable',
    etag,
    ...SECURITY_HEADERS,
    'content-security-policy': "default-src 'none'; sandbox",
  });
  if (url.searchParams.get('dl') === '1') headers.set('content-disposition', `attachment; filename="anoop-sanghmitra-${id.slice(0, 8)}.jpg"`);
  return new Response(obj.body, { headers });
}

export { validEventSide, decodeEmb };

/** Records that a guest opened, downloaded or shared a photo (once per guest per kind). Feeds Highlights suggestions. */
export async function engage(request, env, session, photoId) {
  const body = await readJson(request, 200);
  const kind = ['view', 'download', 'share'].includes(body.kind) ? body.kind : null;
  if (!kind) throw new HttpError(400, 'Bad kind');
  if (!(await canSee(env, session, photoId))) throw new HttpError(404, 'Not found');
  await env.DB.prepare('INSERT OR IGNORE INTO engage (photo_id, user_id, kind, at) VALUES (?, ?, ?, ?)').bind(photoId, session.user.id, kind, now()).run();
  return json({ ok: true });
}

// ---------------- bulk: download as one zip, delete, moderate ----------------
const MAX_ZIP = 100;
const MAX_BULK = 200;

function parseIds(list, max) {
  const ids = [...new Set((Array.isArray(list) ? list : String(list || '').split(',')).map(String))];
  if (!ids.length || ids.length > max || ids.some((id) => !ID_RE.test(id))) throw new HttpError(400, `Choose between 1 and ${max} photos`);
  return ids;
}

/** GET /api/photos/zip?ids=a,b,c → one zip of the full-size photos the viewer may see. */
export async function zipDownload(request, env, session, url) {
  const ids = parseIds(url.searchParams.get('ids'), MAX_ZIP);
  const seen = [];
  for (const id of ids) {
    const p = await canSee(env, session, id);
    if (p && p.status === 'ready') seen.push(id);
  }
  if (!seen.length) throw new HttpError(404, 'Nothing to download');
  const { results } = await env.DB.prepare(`SELECT id, event, sort_ts FROM photos WHERE id IN (${seen.map(() => '?').join(',')}) ORDER BY sort_ts`).bind(...seen).all();
  const count = {};
  const files = results.map((r) => {
    count[r.event] = (count[r.event] || 0) + 1;
    return {
      name: `anoop-sanghmitra-${eventById(r.event)?.id || 'moments'}-${String(count[r.event]).padStart(3, '0')}.jpg`,
      date: new Date(r.sort_ts + 5.5 * 3600_000), // zip times have no time zone; store India time
      open: async () => (await env.PHOTOS.get(`full/${r.id}.jpg`))?.body || null,
    };
  });
  const stamp = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 16).replace(/[-:T]/g, '');
  return new Response(zipStream(files), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="anoop-sanghmitra-${files.length}-photos-${stamp}.zip"`,
      'cache-control': 'private, no-store',
      ...SECURITY_HEADERS,
    },
  });
}

/** POST /api/photos/bulk { action, ids } — delete (own photos; admins any), or highlight/unhighlight/hide (helpers and admins). */
export async function bulk(request, env, session) {
  const body = await readJson(request, 32 * 1024);
  const ids = parseIds(body.ids, MAX_BULK);
  const action = String(body.action || '');
  const ph = ids.map(() => '?').join(',');
  if (action === 'delete') {
    const { results } = await env.DB.prepare(`SELECT id, uploader_id FROM photos WHERE id IN (${ph})`).bind(...ids).all();
    const own = results.filter((r) => session.isAdmin || r.uploader_id === session.user.id);
    const others = results.filter((r) => !own.includes(r));
    const links = others.length ? (await env.DB.prepare(`SELECT photo_id FROM access WHERE user_id = ? AND reason = 'upload' AND photo_id IN (${others.map(() => '?').join(',')})`)
      .bind(session.user.id, ...others.map((r) => r.id)).all()).results.map((r) => r.photo_id) : [];
    if (links.length < others.length) throw new HttpError(403, 'Some of these photos are not yours to delete');
    for (const r of own) await deletePhoto(env, r.id);
    for (const id of links) await env.DB.prepare("DELETE FROM access WHERE user_id = ? AND photo_id = ? AND reason = 'upload'").bind(session.user.id, id).run();
    const allowed = [...own, ...links];
    if (session.isAdmin) await audit(env, session.user.id, 'bulk_delete', null, { n: allowed.length });
    return json({ ok: true, done: allowed.length });
  }
  if (action === 'move') {
    // Admins: move many photos to another event and/or side at once
    if (!session.isAdmin) throw new HttpError(403, 'Admins only');
    const { results } = await env.DB.prepare(`SELECT id, event, side FROM photos WHERE id IN (${ph})`).bind(...ids).all();
    const stmt = env.DB.prepare('UPDATE photos SET event = ?, side = ? WHERE id = ?');
    const moves = results.map((p) => {
      const event = body.event || p.event, side = body.side || p.side;
      validEventSide(event, side);
      return stmt.bind(event, side, p.id);
    });
    if (moves.length) await env.DB.batch(moves);
    await audit(env, session.user.id, 'bulk_move', null, { n: moves.length, event: body.event || null, side: body.side || null });
    return json({ ok: true, done: moves.length });
  }
  const set = { highlight: 'highlight = 1', unhighlight: 'highlight = 0', hide: 'hidden = 1', unhide: 'hidden = 0' }[action];
  if (!set) throw new HttpError(400, 'Unknown action');
  if (!session.canModerate) throw new HttpError(403, 'Helpers only');
  const r = await env.DB.prepare(`UPDATE photos SET ${set} WHERE id IN (${ph})`).bind(...ids).run();
  await audit(env, session.user.id, 'bulk_' + action, null, { n: r.meta.changes });
  return json({ ok: true, done: r.meta.changes });
}
