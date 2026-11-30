import os, hmac, hashlib, base64
from urllib.parse import urlparse
def preview_cookies(base):
    f = os.environ.get('PREVIEW_KEY_FILE')
    if not f: return []
    key = open(f).read().strip()
    tok = base64.urlsafe_b64encode(hmac.new(key.encode(), b'onrecord-preview', hashlib.sha256).digest()).decode().rstrip('=')
    u = urlparse(base)
    return [{'name': 'orp', 'value': tok, 'domain': u.hostname, 'path': '/', 'httpOnly': True, 'secure': u.scheme == 'https', 'sameSite': 'Lax'}]
