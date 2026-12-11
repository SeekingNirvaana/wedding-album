"""Long sign-ins: last until the face-data deletion date and renew on visits. Run after reset-dev.sh."""
import re, subprocess, sys, time, httpx

B = 'http://localhost:8787'
ok_count = 0

def check(cond, msg):
    global ok_count
    if not cond:
        print('FAIL:', msg); sys.exit(1)
    ok_count += 1; print('ok  ', msg)

def client():
    return httpx.Client(base_url=B, headers={'origin': B}, timeout=60)

def login(c, phone, name):
    sign_in(phone, c)
DAY = 86400

def sql(cmd):
    r = subprocess.run(['node_modules/.bin/wrangler', 'd1', 'execute', 'wedding-album', '--local', '-c', 'wrangler.dev.jsonc', '--json', '--command', cmd],
                       capture_output=True, text=True)
    import json as j
    return j.loads(r.stdout)[0]['results']

def max_age(resp):
    m = re.search(r'wa_session=[^;]+;.*?Max-Age=(\d+)', resp.headers.get('set-cookie', ''))
    return int(m.group(1)) if m else None

def sign_in(phone, c=None):
    c = c or client()
    r = c.post('/api/auth/start', json={'phone': phone})
    r = c.post('/api/auth/verify', json={'requestId': r.json()['requestId'], 'code': '000000', 'name': 'G', 'consent': True})
    c.headers['cookie'] = r.headers['set-cookie'].split(';')[0]
    return c, r

Adm = client(); login(Adm, '9999900001', 'Anoop'); Adm.post('/api/admin/unlock', json={'code': 'dev-admin-code'})

# No deletion date set: 45 days, as before
c, r = sign_in('9999900071')
age = max_age(r)
check(age and abs(age - 45 * DAY) < 120, f'no deletion date: sign-in lasts 45 days ({age and age / DAY:.1f})')
check(max_age(c.get('/api/me')) is None, 'fresh sign-in is not re-issued on every visit')

# Deletion date a year away: new sign-ins last until then
target = time.strftime('%Y-%m-%d', time.gmtime(time.time() + 365 * DAY))
check(Adm.put('/api/admin/settings', json={'retention_date': target}).status_code == 200, f'set deletion date {target}')
time.sleep(16)  # settings cache
c2, r = sign_in('9999900072')
age = max_age(r)
check(age and 362 * DAY < age < 366 * DAY, f'new sign-in lasts until the deletion date ({age and age / DAY:.1f} days)')

# Someone signed in earlier (45-day sign-in) is extended on their next visit, keeping the same sign-in
r = c.get('/api/me')
age = max_age(r)
check(r.status_code == 200 and age and 362 * DAY < age < 366 * DAY, f'earlier sign-in extended on visit ({age and age / DAY:.1f} days)')
check(c.get('/api/me').status_code == 200, 'still signed in after the extension')
rows = sql("SELECT COUNT(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.phone_last4 = '0071'")
check(rows[0]['n'] == 1, 'no extra sign-in row created')

# An expired sign-in is not brought back
sql("UPDATE sessions SET expires_at = 1 WHERE user_id = (SELECT id FROM users WHERE phone_last4 = '0071')")
check(c.get('/api/me').status_code == 401, 'expired sign-in stays expired')

check(Adm.put('/api/admin/settings', json={'retention_date': ''}).status_code == 200, 'clear deletion date')
print(f'\nALL {ok_count} SESSION CHECKS PASSED')
