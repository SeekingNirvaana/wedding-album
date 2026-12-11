// Face groups for the admin ("face people"): every clear face in every photo is grouped with similar faces,
// so the couple can filter photos by person, see who is still unknown, and give names.
// Names are admin-only labels. Nothing here changes who can see which photo, except shareWithPerson(),
// which an admin runs on purpose and which uses the same face setup as "Set their face from a photo".
import { HttpError, json, readJson, now, ID_RE, cleanName, b64ToBytes, bytesToB64 } from './util.js';
import { getSettings, audit } from './store.js';
import { activeGroups, decodeEmb, groupScore, addTemplates } from './faces.js';

export const JOIN = 0.5;      // a face joins a group when it is at least this similar to the group's average face
export const MIN_QUALITY = 0.3; // smaller or blurrier faces are not grouped (too unreliable)
const PAGE = 300;

// ---------------- vectors ----------------
function unit(q, s) {
  const b = b64ToBytes(q);
  const i8 = new Int8Array(b.buffer, b.byteOffset, b.length);
  const v = new Float32Array(512);
  let norm = 0;
  for (let i = 0; i < 512; i++) { v[i] = (i8[i] * s) / 127; norm += v[i] * v[i]; }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < 512; i++) v[i] /= norm;
  return v;
}
function dot(a, b) {
  let acc = 0;
  for (let i = 0; i < 512; i++) acc += a[i] * b[i];
  return acc;
}
function quantise(v) {
  let max = 0;
  for (let i = 0; i < 512; i++) max = Math.max(max, Math.abs(v[i]));
  max = max || 1e-6;
  const q = new Int8Array(512);
  for (let i = 0; i < 512; i++) q[i] = Math.max(-127, Math.min(127, Math.round((v[i] / max) * 127)));
  return { q: bytesToB64(new Uint8Array(q.buffer)), s: max };
}
function normalise(v) {
  let n = 0;
  for (let i = 0; i < 512; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < 512; i++) v[i] /= n;
  return v;
}

const retentionPassed = (settings) => !!settings.retention_date && now() > Date.parse(settings.retention_date + 'T00:00:00+05:30');

// ---------------- per-isolate cache of group averages ----------------
let cache = { since: 0, map: new Map() };

async function groups(env) {
  const { results } = await env.DB.prepare('SELECT id, q, s, n, merged_into, updated_at FROM face_people WHERE updated_at >= ?').bind(cache.since).all();
  for (const r of results) {
    if (r.merged_into || !r.s || !r.q) cache.map.delete(r.id);
    else cache.map.set(r.id, { id: r.id, v: unit(r.q, r.s), n: r.n });
    if (r.updated_at > cache.since) cache.since = r.updated_at;
  }
  return cache.map;
}

/**
 * Put faces into groups. faces: [{ id, photo_id, quality, q, s }]. Returns D1 statements to run.
 * One person appears once per photo, so two faces of the same photo never join the same group.
 */
export async function groupFaces(env, faces) {
  const settings = await getSettings(env);
  if (retentionPassed(settings)) return [];
  const map = await groups(env);
  const t = now();
  const touched = new Map();
  const stmts = [];
  const usedInPhoto = new Map();
  for (const f of faces) {
    if (!f.s || !f.q || f.quality < MIN_QUALITY) continue;
    const e = unit(f.q, f.s);
    const used = usedInPhoto.get(f.photo_id) || new Set();
    let best = null, bestSim = JOIN;
    for (const g of map.values()) {
      if (used.has(g.id)) continue;
      const s = dot(g.v, e);
      if (s >= bestSim) { bestSim = s; best = g; }
    }
    if (best) {
      const w = Math.min(best.n, 50); // later faces still move the average a little, so the group can follow the person
      const v = new Float32Array(512);
      for (let i = 0; i < 512; i++) v[i] = best.v[i] * w + e[i];
      best.v = normalise(v);
      best.n += 1;
    } else {
      best = { id: crypto.randomUUID(), v: e, n: 1 };
      map.set(best.id, best);
    }
    touched.set(best.id, best);
    used.add(best.id);
    usedInPhoto.set(f.photo_id, used);
    stmts.push(env.DB.prepare('UPDATE faces SET person_id = ? WHERE id = ?').bind(best.id, f.id));
  }
  for (const g of touched.values()) {
    const { q, s } = quantise(g.v);
    // Upsert, so a group this isolate remembers is written back even if its row went missing
    stmts.push(env.DB.prepare(`INSERT INTO face_people (id, q, s, n, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
                               ON CONFLICT(id) DO UPDATE SET q = ?2, s = ?3, n = ?4, updated_at = ?5 WHERE merged_into IS NULL`).bind(g.id, q, s, g.n, t));
  }
  return stmts;
}

const setSetting = (env, key, value) => env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, String(value)).run();

/**
 * Background job: group faces found before grouping existed. Works through pages for up to ~20 seconds,
 * then hands over to the next job. Returns the next cursor, or null when done.
 */
export async function groupExisting(env, cursor = 0) {
  const started = now();
  try {
    while (now() - started < 20_000) {
      const { results } = await env.DB.prepare(
        `SELECT id, photo_id, quality, q, s FROM faces WHERE id > ? AND person_id IS NULL AND quality >= ? AND s > 0 ORDER BY id LIMIT ${PAGE}`,
      ).bind(cursor, MIN_QUALITY).all();
      if (!results.length) { cursor = null; break; }
      const stmts = await groupFaces(env, results);
      for (let i = 0; i < stmts.length; i += 80) await env.DB.batch(stmts.slice(i, i + 80));
      await setSetting(env, 'faces_grouped_at', now());
      if (results.length < PAGE) { cursor = null; break; }
      cursor = results[results.length - 1].id;
    }
    await setSetting(env, 'faces_group_error', '');
    return cursor;
  } catch (e) {
    // Shown in the admin Faces tab, so a stuck run is visible
    await setSetting(env, 'faces_group_error', `${new Date().toISOString()} ${String(e?.message || e).slice(0, 300)}`).catch(() => {});
    throw e;
  }
}

/** Start grouping old faces unless a run made progress in the last 3 minutes. */
export async function kickGrouping(env, force = false) {
  const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM faces WHERE person_id IS NULL AND quality >= ? AND s > 0').bind(MIN_QUALITY).first();
  if (!left.n) return 0;
  const last = Number((await getSettings(env, true)).faces_grouped_at || 0);
  if (force || now() - last > 3 * 60_000) {
    await setSetting(env, 'faces_grouped_at', now());
    await env.JOBS.send({ type: 'group_faces', cursor: 0 });
  }
  return left.n;
}

/** Recompute a group's average from its clearest faces (after faces were moved by hand). */
async function recompute(env, personId) {
  const { results } = await env.DB.prepare('SELECT q, s FROM faces WHERE person_id = ? AND s > 0 ORDER BY quality DESC LIMIT 200').bind(personId).all();
  const t = now();
  if (!results.length) {
    await env.DB.prepare("UPDATE face_people SET q = '', s = 0, n = 0, updated_at = ? WHERE id = ?").bind(t, personId).run();
    return;
  }
  const v = new Float32Array(512);
  for (const r of results) { const e = unit(r.q, r.s); for (let i = 0; i < 512; i++) v[i] += e[i]; }
  const { q, s } = quantise(normalise(v));
  await env.DB.prepare('UPDATE face_people SET q = ?, s = ?, n = ?, updated_at = ? WHERE id = ?').bind(q, s, results.length, t, personId).run();
}

// ---------------- who is in each group ----------------
let autoAt = 0;
/** Mark groups whose faces were mostly recognised as someone with a face set up. Cheap enough to run on demand. */
export async function refreshAutoLinks(env, force = false) {
  if (!force && now() - autoAt < 60_000) return;
  autoAt = now();
  const [{ results: links }, { results: sizes }] = await Promise.all([
    env.DB.prepare(`SELECT f.person_id AS pid, a.group_id AS gid, COUNT(DISTINCT f.id) AS k
                      FROM faces f JOIN access a ON a.face_id = f.id AND a.reason != 'upload'
                      JOIN face_groups g ON g.id = a.group_id AND g.status = 'active'
                     WHERE f.person_id IS NOT NULL GROUP BY f.person_id, a.group_id`).all(),
    env.DB.prepare('SELECT fp.id, fp.auto_group, (SELECT COUNT(*) FROM faces f WHERE f.person_id = fp.id) AS n FROM face_people fp WHERE fp.merged_into IS NULL').all(),
  ]);
  const best = new Map();
  for (const l of links) if (!best.has(l.pid) || best.get(l.pid).k < l.k) best.set(l.pid, l);
  const stmts = [];
  for (const p of sizes) {
    const b = best.get(p.id);
    const want = b && b.k >= Math.max(1, Math.ceil(p.n * 0.25)) ? b.gid : null;
    if (want !== (p.auto_group || null)) stmts.push(env.DB.prepare('UPDATE face_people SET auto_group = ? WHERE id = ?').bind(want, p.id));
  }
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
}

/** SQL for "this face_people row (alias fp) is a known person" */
export const KNOWN_SQL = '(fp.name IS NOT NULL OR fp.user_id IS NOT NULL OR fp.auto_group IS NOT NULL)';

async function listPeople(env) {
  await refreshAutoLinks(env);
  const [{ results: rows }, { results: reps }, { results: autos }, left, low] = await Promise.all([
    env.DB.prepare(`SELECT fp.id, fp.name, fp.user_id, fp.hidden, fp.auto_group, u.name AS user_name, u.enrolled AS user_enrolled, c.n, c.photos
                      FROM face_people fp
                      JOIN (SELECT person_id, COUNT(*) AS n, COUNT(DISTINCT photo_id) AS photos FROM faces WHERE person_id IS NOT NULL GROUP BY person_id) c ON c.person_id = fp.id
                      LEFT JOIN users u ON u.id = fp.user_id
                     WHERE fp.merged_into IS NULL`).all(),
    env.DB.prepare(`SELECT person_id, id FROM (SELECT person_id, id, ROW_NUMBER() OVER (PARTITION BY person_id ORDER BY quality DESC) AS rn
                      FROM faces WHERE person_id IS NOT NULL) WHERE rn = 1`).all(),
    env.DB.prepare(`SELECT g.id, g.kind, g.label, u.name, u.id AS user_id FROM face_groups g JOIN users u ON u.id = g.user_id WHERE g.status = 'active'`).all(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM faces WHERE person_id IS NULL AND quality >= ? AND s > 0').bind(MIN_QUALITY).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM faces WHERE person_id IS NULL AND quality < ?').bind(MIN_QUALITY).first(),
  ]);
  // Everyone with a face set up: all photos their face setup found, plus photos of their face groups here
  const { results: idPhotos } = await env.DB.prepare(
    `SELECT gid, COUNT(DISTINCT photo_id) AS n FROM (
       SELECT group_id AS gid, photo_id FROM access WHERE reason != 'upload' AND group_id != ''
       UNION SELECT COALESCE(g.id, fp.auto_group) AS gid, f.photo_id FROM faces f JOIN face_people fp ON fp.id = f.person_id
         LEFT JOIN face_groups g ON g.user_id = fp.user_id AND g.kind = 'self' AND g.status = 'active'
        WHERE fp.merged_into IS NULL AND (fp.auto_group IS NOT NULL OR g.id IS NOT NULL)
     ) WHERE gid IS NOT NULL GROUP BY gid`).all();
  const idCount = new Map(idPhotos.map((r) => [r.gid, r.n]));
  const selfOf = new Map(autos.filter((g) => g.kind === 'self').map((g) => [g.user_id, g.id]));
  const st = await getSettings(env, true);
  const rep = new Map(reps.map((r) => [r.person_id, r.id]));
  const auto = new Map(autos.map((g) => [g.id, g]));
  const people = rows.map((r) => {
    const a = r.auto_group ? auto.get(r.auto_group) : null;
    const autoName = a ? (a.kind === 'self' ? a.name : `${a.label || 'Family'} (${a.name}'s family)`) : null;
    const display = r.name || r.user_name || autoName || null;
    return {
      id: r.id, name: r.name, display, face: rep.get(r.id) || null, faces: r.n, photos: r.photos, hidden: !!r.hidden,
      userId: r.user_id || (a && a.kind === 'self' ? a.user_id : null), userName: r.user_name || (a && a.kind === 'self' ? a.name : null),
      linked: !!r.user_id, recognised: !!a, recognisedAs: autoName,
      known: !!display,
      identity: (r.user_id && selfOf.get(r.user_id)) || r.auto_group || null,
    };
  });
  for (const p of people) p.identityPhotos = p.identity ? idCount.get(p.identity) || p.photos : null;
  people.sort((a, b) => b.photos - a.photos);
  return {
    people, ungrouped: left.n, tooSmall: low.n,
    groupedAt: Number(st.faces_grouped_at || 0) || null, groupError: st.faces_group_error || null,
  };
}

async function findSameName(env, name, exceptId) {
  return env.DB.prepare('SELECT id FROM face_people WHERE merged_into IS NULL AND name = ? COLLATE NOCASE AND id != ? ORDER BY created_at LIMIT 1').bind(name, exceptId).first();
}

async function merge(env, fromId, intoId) {
  if (fromId === intoId) return;
  const into = await env.DB.prepare('SELECT id FROM face_people WHERE id = ? AND merged_into IS NULL').bind(intoId).first();
  if (!into) throw new HttpError(404, 'Person not found');
  const t = now();
  await env.DB.batch([
    env.DB.prepare('UPDATE faces SET person_id = ? WHERE person_id = ?').bind(intoId, fromId),
    env.DB.prepare("UPDATE face_people SET merged_into = ?, q = '', s = 0, updated_at = ? WHERE id = ?").bind(intoId, t, fromId),
    // anything merged into the old group earlier now points at the new one
    env.DB.prepare('UPDATE face_people SET merged_into = ? WHERE merged_into = ?').bind(intoId, fromId),
    // the kept group takes the name and link if it had none
    env.DB.prepare(`UPDATE face_people SET name = COALESCE(name, (SELECT name FROM face_people WHERE id = ?1)),
                      user_id = COALESCE(user_id, (SELECT user_id FROM face_people WHERE id = ?1)), hidden = 0 WHERE id = ?2`).bind(fromId, intoId),
  ]);
  await recompute(env, intoId);
}

/** Show a group's photos in a guest's own album, by adding its clearest faces to that guest's face setup. */
async function shareWithPerson(env, admin, personId) {
  const p = await env.DB.prepare('SELECT fp.*, g.user_id AS auto_user FROM face_people fp LEFT JOIN face_groups g ON g.id = fp.auto_group AND g.kind = \'self\' WHERE fp.id = ? AND fp.merged_into IS NULL').bind(personId).first();
  if (!p) throw new HttpError(404, 'Person not found');
  const userId = p.user_id || p.auto_user;
  if (!userId) throw new HttpError(400, 'Link this face to someone in your People list first');
  const owner = await env.DB.prepare('SELECT id, name, enrolled FROM users WHERE id = ?').bind(userId).first();
  if (!owner) throw new HttpError(404, 'Person not found');
  if (!p.s) throw new HttpError(400, 'Face data has been deleted');
  const centre = unit(p.q, p.s);
  const { results } = await env.DB.prepare('SELECT q, s FROM faces WHERE person_id = ? AND s > 0 AND quality >= 0.5 ORDER BY quality DESC LIMIT 20').bind(personId).all();
  const picks = results.filter((f) => dot(unit(f.q, f.s), centre) >= 0.55).slice(0, 4);
  if (!picks.length) throw new HttpError(400, 'None of these faces is clear enough. Use "Set their face from a photo" in People instead.');
  let group = await env.DB.prepare("SELECT id FROM face_groups WHERE user_id = ? AND kind = 'self' AND status = 'active'").bind(owner.id).first();
  // One face, one person: refuse if these faces already belong to someone else
  for (const g of await activeGroups(env)) {
    if (g.userId === owner.id) continue;
    if (picks.some((f) => groupScore(g, decodeEmb(f.q, f.s)) >= 0.5)) throw new HttpError(409, 'These faces already match someone else in the album. Check the group first.');
  }
  if (!group) {
    group = { id: crypto.randomUUID() };
    await env.DB.prepare("INSERT INTO face_groups (id, user_id, kind, label, status, liveness_mode, created_at) VALUES (?, ?, 'self', NULL, 'active', 'admin_photo', ?)")
      .bind(group.id, owner.id, now()).run();
    await env.DB.prepare("UPDATE users SET enrolled = 1, liveness_mode = COALESCE(liveness_mode, 'admin_photo') WHERE id = ?").bind(owner.id).run();
  }
  await addTemplates(env, group.id, picks.map((f) => ({ q: f.q, s: f.s })), 'confirmed');
  await env.JOBS.send({ type: 'scan', groupId: group.id, cursor: 0 });
  await audit(env, admin, 'face_people_share', personId, { user: owner.id, faces: picks.length });
  return { ok: true, name: owner.name, newSetup: !owner.enrolled };
}

// ---------------- admin API: /api/admin/people-faces/... ----------------
export async function handleFacePeople(request, env, admin, path, url) {
  const method = request.method;
  if (path === '' && method === 'GET') {
    const out = await listPeople(env);
    if (out.ungrouped) await kickGrouping(env);
    return json(out);
  }
  if (path === '/group' && method === 'POST') return json({ left: await kickGrouping(env, true) });

  // faces in one photo, with who they are
  let m = path.match(/^\/photo\/([0-9a-f-]{36})$/);
  if (m && method === 'GET') {
    await refreshAutoLinks(env);
    const { results } = await env.DB.prepare(
      `SELECT f.id, f.x, f.y, f.w, f.h, f.quality, f.person_id, fp.name, fp.user_id, fp.auto_group, fp.hidden, u.name AS user_name,
              (SELECT ug.name FROM access a JOIN users ug ON ug.id = a.user_id WHERE a.face_id = f.id AND a.reason != 'upload' LIMIT 1) AS matched,
              (SELECT g.label FROM access a JOIN face_groups g ON g.id = a.group_id WHERE a.face_id = f.id AND a.reason != 'upload' AND g.kind = 'family' LIMIT 1) AS matched_family,
              (SELECT COUNT(DISTINCT f2.photo_id) FROM faces f2 WHERE f2.person_id = f.person_id) AS photos
         FROM faces f LEFT JOIN face_people fp ON fp.id = f.person_id LEFT JOIN users u ON u.id = fp.user_id
        WHERE f.photo_id = ? ORDER BY f.x`).bind(m[1]).all();
    const groupsById = new Map((await env.DB.prepare(`SELECT g.id, g.kind, g.label, u.name FROM face_groups g JOIN users u ON u.id = g.user_id WHERE g.status = 'active'`).all())
      .results.map((g) => [g.id, g]));
    return json({ faces: results.map((f) => {
      const a = f.auto_group ? groupsById.get(f.auto_group) : null;
      const autoName = a ? (a.kind === 'self' ? a.name : `${a.label || 'Family'} (${a.name}'s family)`) : null;
      const matched = f.matched ? (f.matched_family ? `${f.matched_family} (${f.matched}'s family)` : f.matched) : null;
      return {
        id: f.id, box: [f.x, f.y, f.w, f.h], quality: f.quality, person: f.person_id, photos: f.photos || 0, hidden: !!f.hidden,
        display: f.name || f.user_name || autoName || matched || null, named: !!(f.name || f.user_id), matched,
      };
    }) });
  }

  // move one face: { to: personId } or { name } (an existing name joins that person, a new name starts a new person),
  // or {} for "not this person" (starts its own unnamed group)
  m = path.match(/^\/face\/(\d{1,12})$/);
  if (m && method === 'POST') {
    const body = await readJson(request);
    const f = await env.DB.prepare('SELECT id, person_id, s FROM faces WHERE id = ?').bind(Number(m[1])).first();
    if (!f) throw new HttpError(404, 'Face not found');
    let target = null;
    if (body.to) {
      if (!ID_RE.test(String(body.to))) throw new HttpError(400, 'Bad request');
      target = (await env.DB.prepare('SELECT id FROM face_people WHERE id = ? AND merged_into IS NULL').bind(body.to).first())?.id;
      if (!target) throw new HttpError(404, 'Person not found');
    } else {
      const name = cleanName(body.name || '');
      if (name) target = (await findSameName(env, name, ''))?.id;
      if (!target) {
        target = crypto.randomUUID();
        await env.DB.prepare('INSERT INTO face_people (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').bind(target, name || null, now(), now()).run();
      }
    }
    if (target === f.person_id) return json({ ok: true, person: target });
    await env.DB.prepare('UPDATE faces SET person_id = ? WHERE id = ?').bind(target, f.id).run();
    if (f.person_id) await recompute(env, f.person_id);
    await recompute(env, target);
    await audit(env, admin, 'face_move', String(f.id), { from: f.person_id, to: target });
    return json({ ok: true, person: target });
  }

  m = path.match(/^\/([0-9a-f-]{36})$/);
  if (m && method === 'GET') {
    const p = await env.DB.prepare('SELECT id FROM face_people WHERE id = ? AND merged_into IS NULL').bind(m[1]).first();
    if (!p) throw new HttpError(404, 'Person not found');
    const { results } = await env.DB.prepare(
      'SELECT id, photo_id, quality FROM faces WHERE person_id = ? ORDER BY quality DESC LIMIT 120').bind(m[1]).all();
    return json({ faces: results.map((f) => ({ id: f.id, photo: f.photo_id, quality: f.quality })) });
  }
  if (m && method === 'PATCH') {
    const body = await readJson(request);
    const p = await env.DB.prepare('SELECT * FROM face_people WHERE id = ? AND merged_into IS NULL').bind(m[1]).first();
    if (!p) throw new HttpError(404, 'Person not found');
    // Same name or same People entry as another group: they are one person, so merge
    if (body.userId !== undefined && body.userId !== null) {
      if (!ID_RE.test(String(body.userId))) throw new HttpError(400, 'Bad request');
      const u = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(body.userId).first();
      if (!u) throw new HttpError(404, 'Person not found');
      const other = await env.DB.prepare('SELECT id FROM face_people WHERE user_id = ? AND merged_into IS NULL AND id != ? ORDER BY created_at LIMIT 1').bind(u.id, p.id).first();
      if (other) {
        await merge(env, p.id, other.id);
        await audit(env, admin, 'face_people_merge', p.id, { into: other.id });
        return json({ ok: true, mergedInto: other.id });
      }
      await env.DB.prepare('UPDATE face_people SET user_id = ?, name = NULL, hidden = 0 WHERE id = ?').bind(u.id, p.id).run();
    } else if (body.userId === null) {
      await env.DB.prepare('UPDATE face_people SET user_id = NULL WHERE id = ?').bind(p.id).run();
    }
    if (body.name !== undefined) {
      const name = cleanName(String(body.name || '')) || null;
      if (name) {
        const other = await findSameName(env, name, p.id);
        if (other) {
          await merge(env, p.id, other.id);
          await audit(env, admin, 'face_people_merge', p.id, { into: other.id });
          return json({ ok: true, mergedInto: other.id });
        }
      }
      await env.DB.prepare('UPDATE face_people SET name = ?, hidden = CASE WHEN ? IS NULL THEN hidden ELSE 0 END WHERE id = ?').bind(name, name, p.id).run();
    }
    if (body.hidden !== undefined) await env.DB.prepare('UPDATE face_people SET hidden = ? WHERE id = ?').bind(body.hidden ? 1 : 0, p.id).run();
    await audit(env, admin, 'face_people_update', p.id, body);
    return json({ ok: true });
  }
  m = path.match(/^\/([0-9a-f-]{36})\/merge$/);
  if (m && method === 'POST') {
    const body = await readJson(request);
    if (!ID_RE.test(String(body.into || ''))) throw new HttpError(400, 'Bad request');
    await merge(env, m[1], body.into);
    await audit(env, admin, 'face_people_merge', m[1], { into: body.into });
    return json({ ok: true, mergedInto: body.into });
  }
  m = path.match(/^\/([0-9a-f-]{36})\/share$/);
  if (m && method === 'POST') return json(await shareWithPerson(env, admin, m[1]));
  throw new HttpError(404, 'Not found');
}
