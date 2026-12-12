"""Admin face groups (known / unknown people), naming, photo filters and bulk move. Run after reset-dev.sh, with the face service on :8090."""
import os, time
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e.py')).read().split("anon = client()")[0]
exec(src)

Adm = client(); login(Adm, '9999900001', 'Anoop')
check(Adm.post('/api/admin/unlock', json={'code': 'dev-admin-code'}).status_code == 200, 'admin unlocks')
U = client(); login(U, '9999900070', 'Uploader', 'groom')
check(enroll(U, face_frames(('sample3.jpg', 1), 'sample1.jpg')).json().get('ok'), 'uploader enrolls')
for sm, ev, sd in [('sample1.jpg', 'haldi', 'groom'), ('sample2.jpg', 'haldi', 'bride'), ('sample3.jpg', 'shaadi', 'joint'),
                   ('sample4.jpg', 'mehendi', 'bride'), ('sample5.jpg', 'shaadi', 'joint'), ('sample6.jpg', 'mehendi', 'groom')]:
    check(upload(U, sm, ev, sd).status_code == 201, f'upload {sm}')
photos = wait_ready(U, 6)
check(len(photos) == 6 and all(p['status'] == 'ready' for p in photos), 'photos processed')

r = Adm.get('/api/admin/people-faces')
check(r.status_code == 200, 'face groups listed')
d = r.json()
people = d['people']
print('   ', len(people), 'groups;', sum(p['known'] for p in people), 'known;', d['ungrouped'], 'ungrouped;', d['tooSmall'], 'too small')
check(len(people) >= 2, 'faces were grouped while processing')
check(d['ungrouped'] == 0, 'no clear face left ungrouped')
me = [p for p in people if p['recognised']]
check(me and me[0]['display'] == 'Uploader', 'group recognised from face setup shows that person (known)')
check(me[0]['photos'] >= 2, 'same person grouped across photos')
unknown = [p for p in people if not p['known']]
check(unknown, 'unknown people listed')
total_faces = sum(p['faces'] for p in people)

# Photo filters by faces
def total(q):
    return Adm.get('/api/photos?scope=admin&count=1&' + q).json()['total']
n_all = total('')
check(n_all == 6, 'total count for admin')
n_known, n_unknown, n_none = total('faces=known'), total('faces=unknown'), total('faces=none')
print('   ', n_known, 'with known,', n_unknown, 'with unknown,', n_none, 'without faces')
check(n_known >= 2 and n_unknown >= 1, 'known / unknown photo filters')
check(me[0]['identity'] and me[0]['identityPhotos'] >= me[0]['photos'], 'face-setup person counted with every photo their setup found')
check(total(f"person={me[0]['id']}") == me[0]['identityPhotos'], 'filter by a face-setup person shows all their photos')
check(total('event=haldi&side=groom') == 1, 'combined event and side filter')
check(total('source=photographer') == 0 and total('source=guest') == 6, 'source filter')
uploaders = Adm.get('/api/admin/uploaders').json()['uploaders']
check(len(uploaders) == 1 and uploaders[0]['n'] == 6, 'uploaders listed')
check(total(f"uploader={uploaders[0]['id']}") == 6, 'uploader filter')

# Name an unknown person: the whole group becomes known
x = max(unknown, key=lambda p: p['photos'])
r = Adm.patch(f"/api/admin/people-faces/{x['id']}", json={'name': 'Mama ji'})
check(r.status_code == 200, 'name an unknown person')
people = Adm.get('/api/admin/people-faces').json()['people']
mama = next(p for p in people if p['id'] == x['id'])
check(mama['known'] and mama['display'] == 'Mama ji', 'named person is known')
check(total(f"person={mama['id']}") == x['photos'], 'their photos filter by name')

# Faces in one photo, and moving one face
pid = Adm.get(f"/api/photos?scope=admin&person={mama['id']}").json()['photos'][0]['id']
faces = Adm.get(f'/api/admin/people-faces/photo/{pid}').json()['faces']
mf = next(f for f in faces if f['person'] == mama['id'])
check(mf['display'] == 'Mama ji' and mf['named'], 'photo faces show the name')
check(Adm.get(f"/img/crop/{mf['id']}.jpg").status_code == 200, 'face crop shown to admin')
r = Adm.post(f"/api/admin/people-faces/face/{mf['id']}", json={})
check(r.status_code == 200 and r.json()['person'] != mama['id'], '"not this person" takes one face out')
r = Adm.post(f"/api/admin/people-faces/face/{mf['id']}", json={'name': 'mama JI'})
check(r.json()['person'] == mama['id'], 'typing an existing name puts the face back with that person')

# Naming another group with the same name merges them
other = next((p for p in unknown if p['id'] != x['id']), None)
if other:
    r = Adm.patch(f"/api/admin/people-faces/{other['id']}", json={'name': 'Mama Ji'})
    check(r.status_code == 409 and r.json().get('needsConfirm'), 'joining two different-looking people asks first')
    r = Adm.patch(f"/api/admin/people-faces/{other['id']}", json={'name': 'Mama Ji', 'force': True})
    check(r.json().get('mergedInto') == mama['id'], 'same name joins the two groups once confirmed')
    people = Adm.get('/api/admin/people-faces').json()['people']
    check(not any(p['id'] == other['id'] for p in people), 'merged group is gone')
    check(next(p for p in people if p['id'] == mama['id'])['faces'] == x['faces'] + other['faces'], 'faces moved over')
    # and split back
    r = Adm.post(f"/api/admin/people-faces/{mama['id']}/merge", json={'into': mama['id']})
    check(r.status_code == 200, 'merging into itself is harmless')

# Split a mixed group: look-alikes of one face, then move them all at once
fs = Adm.get(f"/api/admin/people-faces/{mama['id']}").json()['faces']
other_ids = None
r = Adm.post(f"/api/admin/people-faces/{mama['id']}/similar", json={'faceIds': [fs[-1]['id']]})
check(r.status_code == 200 and r.json()['faces'][0]['id'] == fs[-1]['id'], 'look-alikes ranked with the chosen face first')
alike = [f['id'] for f in r.json()['faces'] if f['score'] >= 0.45]
r = Adm.post('/api/admin/people-faces/faces/move', json={'faceIds': alike, 'name': 'Split Person'})
check(r.status_code == 200 and r.json()['moved'] == len(alike), 'many faces moved to a new name at once')
split = r.json()['person']
left = Adm.get(f"/api/admin/people-faces/{mama['id']}").json()['faces']
check(len(left) == len(fs) - len(alike) and not set(alike) & {f['id'] for f in left}, 'moved faces left the mixed group')
r = Adm.post('/api/admin/people-faces/faces/move', json={'faceIds': alike, 'to': mama['id']})
check(r.status_code == 200, 'and can be moved back')

# Ignore a group
people = Adm.get('/api/admin/people-faces').json()['people']
unk = [p for p in people if not p['known']]
if unk:
    before = total('faces=unknown')
    Adm.patch(f"/api/admin/people-faces/{unk[0]['id']}", json={'hidden': True})
    people = Adm.get('/api/admin/people-faces').json()['people']
    check(next(p for p in people if p['id'] == unk[0]['id'])['hidden'], 'ignored person is in the ignored list')
    check(total('faces=unknown') <= before, 'ignored people do not count as unknown')

# Link to someone in the People list and show them their photos
Adm.post('/api/admin/people', json={'people': [{'name': 'Mama', 'phone': '9999900071', 'side': 'bride', 'category': 'Family'}]})
mu = next(u for u in Adm.get('/api/admin/users?filter=listed').json()['users'] if u['name'] == 'Mama')
r = Adm.patch(f"/api/admin/people-faces/{mama['id']}", json={'userId': mu['id']})
check(r.status_code == 200, 'link a face group to a People entry')
people = Adm.get('/api/admin/people-faces').json()['people']
mama = next(p for p in people if p['id'] == mama['id'])
check(mama['display'] == 'Mama' and mama['userId'] == mu['id'], 'linked group shows the People name')
r = Adm.post(f"/api/admin/people-faces/{mama['id']}/share")
print('   share:', r.status_code, r.json())
if r.status_code == 200:
    M = client(); login(M, '9999900071', 'Mama')
    seen = []
    for _ in range(20):
        seen = M.get('/api/photos?scope=me').json()['photos']
        if seen: break
        time.sleep(1)
    check(len(seen) >= 1, f'linked person now finds their photos ({len(seen)})')
else:
    check(r.status_code in (400, 409), 'share refused with a reason (faces not clear enough or already matched)')

# Fix a face setup that was taught a wrong face
if r.status_code == 200:
    pass
c = Adm.post(f"/api/admin/people-faces/{mama['id']}/clean-setup")
print('   clean:', c.status_code, c.json())
check(c.status_code in (200, 400), 'face setup clean-up runs or explains why not')

up = next(p for p in Adm.get('/api/admin/people-faces').json()['people'] if p['display'] == 'Uploader')
c = Adm.post(f"/api/admin/people-faces/{up['id']}/clean-setup")
check(c.status_code == 200 and c.json()['removedPhotos'] == 0 and c.json()['removedFaces'] == 0, 'clean-up keeps a correct face setup untouched')
stranger = next((p for p in Adm.get('/api/admin/people-faces').json()['people'] if not p['known'] and not p['hidden']), None)
if stranger:
    uid = next(u for u in Adm.get('/api/admin/users').json()['users'] if u['name'] == 'Uploader')['id']
    Adm.patch(f"/api/admin/people-faces/{stranger['id']}", json={'userId': uid, 'force': True})
    r = Adm.post(f"/api/admin/people-faces/{up['id']}/share")
    check(r.status_code in (200, 409), 'share on the joined group')
    after = Adm.get(f"/api/admin/people-faces").json()['people']
    r = Adm.post(f"/api/admin/people-faces/{up['id']}/clean-setup")
    check(r.status_code == 200, 'clean-up after a wrong join runs')
    print('   clean after wrong join:', r.json())

# Bulk move
ids = [p['id'] for p in Adm.get('/api/photos?scope=admin&event=mehendi').json()['photos']]
r = U.post('/api/photos/bulk', json={'action': 'move', 'ids': ids, 'event': 'haldi'})
check(r.status_code == 403, 'guests cannot bulk move')
r = Adm.post('/api/photos/bulk', json={'action': 'move', 'ids': ids, 'event': 'shaadi'})
check(r.status_code == 400, 'invalid event/side combination refused')
r = Adm.post('/api/photos/bulk', json={'action': 'move', 'ids': ids, 'event': 'haldi'})
check(r.status_code == 200 and r.json()['done'] == len(ids), 'bulk move to another event keeps each side')
check(total('event=mehendi') == 0, 'photos moved')

# Admin only
check(U.get('/api/admin/people-faces').status_code == 403, 'guests cannot see face groups')
print(f'\nALL {ok_count} FACE CHECKS PASSED')
