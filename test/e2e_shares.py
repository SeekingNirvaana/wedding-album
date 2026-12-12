"""Admin sharing: extra photos for chosen guests (someone's photos, a face group, an event, picked photos), and taking them back.
Run after reset-dev.sh, with the face service on :8090."""
import os, time
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e.py')).read().split("anon = client()")[0]
exec(src)

Adm = client(); login(Adm, '9999900001', 'Anoop')
check(Adm.post('/api/admin/unlock', json={'code': 'dev-admin-code'}).status_code == 200, 'admin unlocks')
U = client(); login(U, '9999900080', 'Rekha', 'groom')
check(enroll(U, face_frames(('sample3.jpg', 1), 'sample1.jpg')).json().get('ok'), 'Rekha sets up her face')
for sm, ev, sd in [('sample1.jpg', 'haldi', 'groom'), ('sample2.jpg', 'haldi', 'bride'), ('sample3.jpg', 'shaadi', 'joint'),
                   ('sample4.jpg', 'mehendi', 'bride'), ('sample5.jpg', 'shaadi', 'joint'), ('sample6.jpg', 'mehendi', 'groom')]:
    check(upload(U, sm, ev, sd).status_code == 201, f'Rekha uploads {sm}')
photos = wait_ready(U, 6)
check(len(photos) == 6 and all(p['status'] == 'ready' for p in photos), 'photos processed')
N = client(); login(N, '9999900081', 'Neha', 'bride')
O = client(); login(O, '9999900082', 'Other', 'groom')
users = {u['name']: u for u in Adm.get('/api/admin/users').json()['users']}
rekha, neha, other = users['Rekha']['id'], users['Neha']['id'], users['Other']['id']

def seen(c, scope='all'):
    return {p['id'] for p in c.get(f'/api/photos?scope={scope}&limit=100').json()['photos']}
def grants(uid):
    return Adm.get(f'/api/admin/shares/user/{uid}').json()
def share(kind, targets, to, **kw):
    return Adm.post('/api/admin/shares', json={'kind': kind, 'targets': targets, 'to': to, **kw})

pid = photos[0]['id']
check(seen(N) == set() and seen(N, 'shared') == set(), 'Neha sees nothing before any share')
check(N.get(f'/img/thumb/{pid}.jpg').status_code == 404, 'Neha cannot open Rekha’s photo')
check(N.get('/api/me').json()['shared'] is False, 'Neha has no shares yet')

# Guests cannot share
check(N.post('/api/admin/shares', json={'kind': 'user', 'targets': [rekha], 'to': [neha]}).status_code == 403, 'guests cannot share')

# 1. Rekha's photos with Neha
r = share('user', [rekha], [neha])
check(r.status_code == 200 and r.json()['added'] == 1, 'share Rekha’s photos with Neha')
g_user = r.json()['grantId']
all_ids = {p['id'] for p in photos}
check(seen(N, 'shared') == all_ids, 'Neha now sees all 6 of Rekha’s photos under Shared')
check(all_ids <= seen(N), 'and in everything she can see')
check(N.get(f'/img/thumb/{pid}.jpg').status_code == 200 and N.get(f'/img/full/{pid}.jpg?dl=1').status_code == 200, 'Neha can open and download them')
check(N.get('/api/me').json()['shared'] is True, 'Neha’s app knows she has shared photos')
check(sum(c['n'] for c in N.get('/api/counts?scope=shared').json()['counts']) == 6, 'counts for the shared view')
check(seen(O) == set() and O.get(f'/img/thumb/{pid}.jpg').status_code == 404, 'nobody else gets them')
check(share('user', [rekha], [rekha]).json()['added'] == 0, 'sharing someone’s photos with themself is skipped')
check(share('user', [rekha], [neha]).status_code == 200 and len(grants(neha)['grants']) == 1, 'sharing twice does not duplicate')

# Hidden photos stay hidden
check(Adm.patch(f'/api/admin/photos/{pid}', json={'hidden': True}).status_code == 200, 'admin hides one photo')
check(pid not in seen(N, 'shared') and N.get(f'/img/thumb/{pid}.jpg').status_code == 404, 'hidden photo is not shared')
Adm.patch(f'/api/admin/photos/{pid}', json={'hidden': False})

# Take back
check(Adm.delete(f'/api/admin/shares/{g_user}?user={neha}').json()['removed'] == 1, 'take back from Neha')
check(seen(N, 'shared') == set() and N.get(f'/img/thumb/{pid}.jpg').status_code == 404, 'Neha no longer sees them')

# 2. An event, one side, and both sides, for two guests at once
r = share('event', ['haldi:groom'], [neha, other])
check(r.status_code == 200 and r.json()['added'] == 2, 'share Haldi (groom’s side) with two guests')
check(len(seen(N, 'shared')) == 1 and len(seen(O, 'shared')) == 1, 'each sees the one groom’s-side Haldi photo')
g_ev = r.json()['grantId']
check(share('event', ['haldi'], [neha]).status_code == 200 and len(seen(N, 'shared')) == 2, 'both sides of Haldi: 2 photos')
check(share('event', ['shaadi:groom'], [neha]).status_code == 400, 'a side an event does not have is refused')
check(share('event', ['nope'], [neha]).status_code == 400, 'unknown event refused')
check(Adm.delete(f'/api/admin/shares/{g_ev}').json()['removed'] == 2, 'take back from everyone at once')
check(len(seen(O, 'shared')) == 0 and len(seen(N, 'shared')) == 2, 'Other loses it; Neha keeps her separate Haldi share')
for g in grants(neha)['grants']: Adm.delete(f"/api/admin/shares/{g['grantId']}")

# 3. A face group, including after it is merged into another group
ppl = Adm.get('/api/admin/people-faces').json()['people']
unknown = sorted([p for p in ppl if not p['known'] and not p['hidden']], key=lambda p: -p['photos'])
x = unknown[0]
Adm.patch(f"/api/admin/people-faces/{x['id']}", json={'name': 'Mama ji'})
n_x = Adm.get(f"/api/photos?scope=admin&person={x['id']}&count=1").json()['total']
r = share('person', [x['id']], [neha])
check(r.status_code == 200, 'share photos with Mama ji')
check(len(seen(N, 'shared')) == n_x, f'Neha sees the {n_x} photos with Mama ji')
check(grants(neha)['grants'][0]['label'] == 'Mama ji', 'listed by name')
if len(unknown) > 1:
    y = unknown[1]
    n_y = Adm.get(f"/api/photos?scope=admin&person={y['id']}&count=1").json()['total']
    check(Adm.post(f"/api/admin/people-faces/{x['id']}/merge", json={'into': y['id'], 'force': True}).status_code == 200, 'merge Mama ji into another group')
    n_merged = Adm.get(f"/api/photos?scope=admin&person={y['id']}&count=1").json()['total']
    check(len(seen(N, 'shared')) == n_merged, 'share follows the merged group')
for g in grants(neha)['grants']: Adm.delete(f"/api/admin/shares/{g['grantId']}")
check(share('person', ['00000000-0000-0000-0000-000000000000'], [neha]).status_code == 404, 'unknown face group refused')
# A recognised person's face card: the share matches what Admin → Photos shows for them (every photo their face setup found)
ppl = Adm.get('/api/admin/people-faces').json()['people']
rk = next(p for p in ppl if p.get('recognised') and not p['hidden'])
n_rk = Adm.get(f"/api/photos?scope=admin&person={rk['id']}&count=1").json()['total']
r = share('person', [rk['id']], [neha])
check(r.status_code == 200 and len(seen(N, 'shared')) == n_rk, f'sharing Rekha’s face card gives the same {n_rk} photos admin sees for her')
Adm.delete(f"/api/admin/shares/{r.json()['grantId']}")

# 4. Picked photos, sent in two parts under one share
picked = [p['id'] for p in photos[:3]]
r = share('photo', picked[:2], [neha])
check(r.status_code == 200, 'share 2 picked photos')
check(share('photo', picked[2:], [neha], grantId=r.json()['grantId']).status_code == 200, 'third photo added to the same share')
gl = grants(neha)
check(len(gl['grants']) == 1 and gl['grants'][0]['n'] == 3 and gl['photos'] == 3, 'listed as one share of 3 photos')
check(seen(N, 'shared') == set(picked), 'Neha sees exactly the picked photos')
lst = Adm.get('/api/admin/shares').json()['grants']
check(any(g['userId'] == neha and g['label'] == '3 chosen photos' for g in lst), 'Sharing tab lists it')
# deleting a shared photo removes it from the share
check(Adm.delete(f'/api/admin/photos/{picked[0]}').status_code == 200, 'admin deletes a shared photo')
check(grants(neha)['grants'][0]['n'] == 2, 'the share forgets the deleted photo')
check(share('photo', ['00000000-0000-0000-0000-000000000000'], [neha]).status_code == 404, 'unknown photo refused')
check(share('photo', picked[1:], ['00000000-0000-0000-0000-000000000000']).status_code == 404, 'unknown guest refused')
check(share('photo', [], [neha]).status_code == 400 and share('weird', picked[1:], [neha]).status_code == 400, 'bad requests refused')

# 5. Deleting an account forgets its shares, both ways
share('user', [other], [neha])
check(Adm.post(f'/api/admin/users/{other}', json={'action': 'delete'}).status_code == 200, 'delete Other')
check(all(g['kind'] != 'user' for g in grants(neha)['grants']), 'shares of Other’s photos are gone')

print(f'\nall {ok_count} checks passed')
