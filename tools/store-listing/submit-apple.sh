#!/usr/bin/env bash
# Submit an iOS version to App Review through the App Store Connect API, with the repo's listing on it first.
#   tools/store-listing/submit-apple.sh --version 1.0.1 --dry-run   show the listing diff and preflight; create no submission
#   tools/store-listing/submit-apple.sh --version 1.0.1             write listing.json and its screenshots to the version, preflight, then submit
#   --no-listing   skip the listing step (the preflight still fails if the version has no description or screenshots)
# Only for a version that is not already with App Review. The version, its build, review notes and attachment are set up beforehand.
# Keys come from ~/.config/sylo-app/asc-api.env (ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH); nothing secret is printed.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY=0; LISTING=1; VERSION_STRING=""
while [ $# -gt 0 ]; do case "$1" in
  --dry-run) DRY=1 ;; --no-listing) LISTING=0 ;; --version) VERSION_STRING="${2:?--version needs a value}"; shift ;;
  *) echo "unknown flag: $1" >&2; exit 2 ;; esac; shift; done
[ -n "$VERSION_STRING" ] || { echo "usage: submit-apple.sh --version <x.y.z> [--dry-run] [--no-listing]" >&2; exit 2; }
export DRY VERSION_STRING APP_ID="${APP_ID:-6820082193}"
[ -r "$HOME/.config/sylo-app/asc-api.env" ] || { echo "missing ~/.config/sylo-app/asc-api.env" >&2; exit 1; }
if [ "$LISTING" = 1 ]; then
  if [ "$DRY" = 1 ]; then node "$HERE/sync-apple.mjs" --version "$VERSION_STRING" --check-shots
  else node "$HERE/sync-apple.mjs" --version "$VERSION_STRING" --apply; fi
fi
exec python3 -I - <<'PY'
import json, os, sys, time, base64, urllib.request, urllib.error
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils

env = {}
for l in open(os.path.expanduser('~/.config/sylo-app/asc-api.env')):
    l = l.strip()
    if '=' in l and not l.startswith('#'):
        k, v = l.split('=', 1); env[k] = v.strip().strip('"').strip("'")
def b64(b): return base64.urlsafe_b64encode(b).rstrip(b'=').decode()
def token():
    key = serialization.load_pem_private_key(open(os.path.expanduser(env['ASC_KEY_PATH']), 'rb').read(), None)
    h = b64(json.dumps({'alg': 'ES256', 'kid': env['ASC_KEY_ID'], 'typ': 'JWT'}).encode())
    now = int(time.time())
    c = b64(json.dumps({'iss': env['ASC_ISSUER_ID'], 'iat': now, 'exp': now + 900, 'aud': 'appstoreconnect-v1'}).encode())
    r, s = utils.decode_dss_signature(key.sign((h + '.' + c).encode(), ec.ECDSA(hashes.SHA256())))
    return h + '.' + c + '.' + b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))
def call(method, path, body=None):
    req = urllib.request.Request('https://api.appstoreconnect.apple.com' + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None)
    req.add_header('Authorization', 'Bearer ' + token())
    if body is not None: req.add_header('Content-Type', 'application/json')
    for i in range(4):
        try:
            with urllib.request.urlopen(req) as r:
                t = r.read().decode(); return json.loads(t) if t else {}
        except urllib.error.HTTPError as e:
            if e.code >= 500 and i < 3: time.sleep(5); continue
            sys.exit('ASC %s %s -> HTTP %s: %s' % (method, path.split('?')[0], e.code, e.read().decode()[:1200]))
def fail(msg): sys.exit('PREFLIGHT FAILED: ' + msg)

DRY = os.environ['DRY'] == '1'; APP = os.environ['APP_ID']; VS = os.environ['VERSION_STRING']
print('mode:', 'DRY RUN (will not submit)' if DRY else 'REAL SUBMIT')

# 1. the version
vs = [v for v in call('GET', '/v1/apps/%s/appStoreVersions?filter[platform]=IOS&limit=20' % APP)['data']
      if v['attributes']['versionString'] == VS and v['attributes']['appStoreState'] in
      ('PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'REJECTED', 'DEVELOPER_REJECTED', 'METADATA_REJECTED')]
if not vs: fail('no editable iOS version %s' % VS)
ver = vs[0]; vid = ver['id']
print('version', VS, ver['attributes']['appStoreState'], 'release:', ver['attributes']['releaseType'])
if ver['attributes']['releaseType'] != 'MANUAL': fail('release type is not MANUAL')
# 2. build
b = call('GET', '/v1/appStoreVersions/%s/build' % vid)['data']
if not b: fail('no build on the version')
if b['attributes']['processingState'] != 'VALID' or b['attributes']['expired']: fail('build not VALID')
print('build', b['attributes']['version'], b['attributes']['processingState'])
# 3. review details and the attachment
d = call('GET', '/v1/appStoreVersions/%s/appStoreReviewDetail' % vid)['data']
a = d['attributes']
for f in ('contactFirstName', 'contactLastName', 'contactPhone', 'contactEmail', 'demoAccountName', 'demoAccountPassword', 'notes'):
    if not a.get(f): fail('review detail %s is empty' % f)
if not a.get('demoAccountRequired'): fail('demoAccountRequired is false')
if len(a['notes']) > 4000: fail('notes over 4000')
att = call('GET', '/v1/appStoreReviewDetails/%s/appStoreReviewAttachments' % d['id'])['data']
if not att or any(x['attributes']['assetDeliveryState']['state'] != 'COMPLETE' for x in att): fail('review attachment missing or not COMPLETE')
print('review detail ok; attachments:', [x['attributes']['fileName'] for x in att])
# 4. localization and screenshots
loc = call('GET', '/v1/appStoreVersions/%s/appStoreVersionLocalizations' % vid)['data'][0]
if not loc['attributes'].get('description'): fail('description empty')
sets = call('GET', '/v1/appStoreVersionLocalizations/%s/appScreenshotSets' % loc['id'])['data']
n = 0
for s in sets:
    for sh in call('GET', '/v1/appScreenshotSets/%s/appScreenshots' % s['id'])['data']:
        if sh['attributes']['assetDeliveryState']['state'] != 'COMPLETE': fail('screenshot not COMPLETE')
        n += 1
if n == 0: fail('no screenshots')
print('listing ok; screenshots complete:', n)

if DRY:
    print('DRY RUN OK: preflight passed; no submission was created or changed'); sys.exit(0)

# 5. the review submission. After the Oct 8 rejection the version sits on that submission (UNRESOLVED_ISSUES):
#    resolve its item and resubmit the same submission. Otherwise reuse an empty draft or create a new one.
subs = call('GET', '/v1/apps/%s/reviewSubmissions?filter[platform]=IOS&limit=20' % APP)['data']
live = [s for s in subs if s['attributes']['state'] in ('WAITING_FOR_REVIEW', 'IN_REVIEW')]
if live: fail('a submission is already %s (%s)' % (live[0]['attributes']['state'], live[0]['id']))
def version_item(sid):
    for i in call('GET', '/v1/reviewSubmissions/%s/items?include=appStoreVersion' % sid)['data']:
        if (i['relationships'].get('appStoreVersion', {}).get('data') or {}).get('id') == vid: return i
    return None
sid = item = None
for s in subs:
    if s['attributes']['state'] in ('COMPLETE', 'CANCELING'): continue
    it = version_item(s['id'])
    if it: sid, item = s['id'], it; break
if sid:
    st = [s for s in subs if s['id'] == sid][0]['attributes']['state']
    print('version is on submission', sid, 'state', st, '| item state', item['attributes'].get('state'))
    if item['attributes'].get('state') == 'REJECTED':
        call('PATCH', '/v1/reviewSubmissionItems/%s' % item['id'], {'data': {'type': 'reviewSubmissionItems', 'id': item['id'], 'attributes': {'resolved': True}}})
        print('marked the rejected item resolved')
else:
    draft = [s for s in subs if s['attributes']['state'] == 'READY_FOR_REVIEW']
    sid = draft[0]['id'] if draft else call('POST', '/v1/reviewSubmissions', {'data': {'type': 'reviewSubmissions', 'attributes': {'platform': 'IOS'},
        'relationships': {'app': {'data': {'type': 'apps', 'id': APP}}}}})['data']['id']
    call('POST', '/v1/reviewSubmissionItems', {'data': {'type': 'reviewSubmissionItems', 'relationships': {
        'reviewSubmission': {'data': {'type': 'reviewSubmissions', 'id': sid}},
        'appStoreVersion': {'data': {'type': 'appStoreVersions', 'id': vid}}}}})
    print('added the version item to submission', sid)
cur = call('GET', '/v1/reviewSubmissions/%s' % sid)['data']['attributes']['state']
print('submission', sid, 'is now', cur)

if DRY:
    print('DRY RUN OK: submission %s (%s) holds the version; not submitted' % (sid, cur)); sys.exit(0)
call('PATCH', '/v1/reviewSubmissions/%s' % sid, {'data': {'type': 'reviewSubmissions', 'id': sid, 'attributes': {'submitted': True}}})
time.sleep(3)
s = call('GET', '/v1/reviewSubmissions/%s' % sid)['data']['attributes']
v = call('GET', '/v1/appStoreVersions/%s' % vid)['data']['attributes']
print('submission state:', s['state'], '| version state:', v['appStoreState'])
PY
