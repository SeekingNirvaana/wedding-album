"""Automatic duplicate removal. Run after reset-dev.sh with the face service on :8090."""
import os, io, subprocess
from PIL import Image, ImageEnhance
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e.py')).read().split("anon = client()")[0]
exec(src)

def variant(name, scale=1.0, quality=88, bright=1.0, crop=None):
    im = Image.open(S + name).convert('RGB')
    if crop: im = im.crop(crop)
    if bright != 1.0: im = ImageEnhance.Brightness(im).enhance(bright)
    if scale != 1.0: im = im.resize((int(im.width * scale), int(im.height * scale)))
    b = io.BytesIO(); im.save(b, 'JPEG', quality=quality); return b.getvalue()

def up(c, data, ev='haldi', side='groom'):
    return c.post(f'/api/photos?event={ev}&side={side}', content=data, headers={'content-type': 'image/jpeg'})

def mine(c): return c.get('/api/photos?scope=mine').json()['photos']

A = client(); login(A, '9999900101', 'Aarav', 'groom')
check(enroll(A, face_frames(('sample3.jpg', 1), 'sample1.jpg')).json().get('ok'), 'A enrolls')
B2 = client(); login(B2, '9999900102', 'Bela', 'groom')
check(enroll(B2, face_frames(('sample6.jpg', 2), 'sample4.jpg')).json().get('ok'), 'B enrolls')

# 1) same guest uploads the same photo twice
up(A, variant('sample2.jpg')); wait_ready(A, 1)
up(A, variant('sample2.jpg')); time.sleep(4)
check(len(mine(A)) == 1, f'same guest, same photo twice → kept once ({len(mine(A))})')

# 2) another guest uploads a WhatsApp-style copy (smaller, recompressed)
up(B2, variant('sample2.jpg', scale=0.6, quality=60)); time.sleep(5)
a_m, b_m = mine(A), mine(B2)
check(len(b_m) == 1 and b_m[0]['id'] == a_m[0]['id'], 'recompressed copy merged into the larger original')
check(b_m[0]['mine'], 'second uploader still sees it in My uploads')

# 3) different photos stay: a burst-like change (slight crop + brightness) and a different picture
up(A, variant('sample2.jpg', crop=(40, 30, 700, 500), bright=1.15)); up(A, variant('sample4.jpg')); time.sleep(6)
check(len(mine(A)) == 3, f'similar-but-different and different photos are kept ({len(mine(A))})')

# 4) larger copy arriving later replaces the smaller one, keeping the highlight
small = variant('sample5.jpg', scale=0.5, quality=70)
up(B2, small); time.sleep(5)
sid = [p for p in mine(B2) if p['id'] != b_m[0]['id']][0]['id']
Adm = client(); login(Adm, '9999900001', 'Anoop'); Adm.post('/api/admin/unlock', json={'code': 'dev-admin-code'})
Adm.patch(f'/api/admin/photos/{sid}', json={'highlight': True})
up(A, variant('sample5.jpg')); time.sleep(6)
hl = A.get('/api/photos?scope=highlights').json()['photos']
check(len(hl) == 1 and hl[0]['id'] != sid and hl[0]['w'] > 500, 'bigger later copy kept, highlight carried over')
check(B2.get(f'/img/thumb/{sid}.jpg').status_code == 404, 'smaller copy removed')

# 5) co-uploader "delete" only unlinks for them
shared = b_m[0]['id']
check(B2.delete(f'/api/photos/{shared}').json().get('unlinked'), 'co-uploader delete unlinks only')
check(len(A.get('/api/photos?scope=mine').json()['photos']) >= 1 and A.get(f'/img/thumb/{shared}.jpg').status_code == 200, 'original uploader keeps it')

# 6) backfill: photos from before this feature have no fingerprint; the scheduled job adds it and merges copies
subprocess.run(['node_modules/.bin/wrangler', 'd1', 'execute', 'wedding-album', '--local', '-c', 'wrangler.dev.jsonc', '--command',
                "UPDATE photos SET d64 = NULL, d256 = NULL, ar = NULL, b0 = NULL, b1 = NULL, b2 = NULL, b3 = NULL"], capture_output=True)
before = len(Adm.get('/api/photos?scope=admin').json()['photos'])
up(B2, variant('sample4.jpg', scale=0.7, quality=65)); time.sleep(5)   # copy of A's sample4; old one has no fingerprint yet
mid = len(Adm.get('/api/photos?scope=admin').json()['photos'])
check(mid == before + 1, f'copy of an old photo is kept until the old one is fingerprinted ({before} → {mid})')
httpx.post(B + '/cdn-cgi/local/explorer/api/local/scheduled?worker=wedding-album-dev', json={'cron': '*/30 * * * *'}); time.sleep(12)
after = len(Adm.get('/api/photos?scope=admin').json()['photos'])
check(after == before, f'scheduled job fingerprints old photos and merges the copy ({mid} → {after})')
o = Adm.get('/api/admin/overview').json()
check(o['duplicatesRemoved'] >= 3, f"overview counts removals ({o['duplicatesRemoved']})")
print(f'\nALL {ok_count} DUPLICATE CHECKS PASSED')
