"""Record real HTTP responses into fixtures/http/<sha1>.json (same key as src/http.ts requestKey).
Run: python3 -I scripts/record-fixtures.py   (lead only; builders never run it)"""
import hashlib, json, os, sys, urllib.request, urllib.error
OUT = 'fixtures/http'
URLS = {
  # npm: found
  'https://registry.npmjs.org/mcp-remote': 'npm found, unscoped, GitHub repository field',
  'https://registry.npmjs.org/@modelcontextprotocol%2fserver-filesystem': 'npm found, scoped',
  'https://registry.npmjs.org/@4da%2fmcp-server': 'npm found, scoped, check dist.attestations',
  'https://registry.npmjs.org/cpa-demo-unclaimed': 'npm 404 unscoped (synthetic name)',
  'https://registry.npmjs.org/-/v1/search?text=cpa%20demo%20unclaimed&size=20': 'npm search for similarity check',
  'https://registry.npmjs.org/cpa-demo-unclaimed-two': 'npm 404 unscoped (synthetic name)',
  'https://registry.npmjs.org/-/v1/search?text=cpa%20demo%20unclaimed%20two&size=20': 'npm search',
  'https://registry.npmjs.org/mcp_remote': 'npm 404; punctuation-collides with mcp-remote',
  'https://registry.npmjs.org/-/v1/search?text=mcp%20remote&size=20': 'npm search (punctuation → spaces), contains mcp-remote',
  'https://registry.npmjs.org/@cpa-demo-unowned%2fserver': 'npm 404 scoped (synthetic name, unowned scope)',
  'https://registry.npmjs.org/-/org/cpa-demo-unowned/package': 'scope lookup (404 = unowned → claimable)',
  'https://registry.npmjs.org/@modelcontextprotocol%2fserver-does-not-exist-cpa': 'npm 404 scoped, scope owned',
  'https://registry.npmjs.org/-/org/modelcontextprotocol/package': 'scope lookup 200 = scope-owned',
  'https://registry.npmjs.org/request': 'npm deprecated (large doc)',
  'https://registry.npmjs.org/cpademounclaimed': 'stripped-name direct lookup (404)',
  'https://registry.npmjs.org/cpademounclaimedtwo': 'stripped-name direct lookup',
  'https://registry.npmjs.org/mcpremote': 'stripped-name direct lookup',
  'https://registry.npmjs.org/-/v1/search?text=demo%20mcp&size=20': 'search for e2e demo name',
  'https://registry.npmjs.org/demomcp': 'stripped-name lookup for e2e demo name',
  # PyPI
  'https://pypi.org/pypi/mcp-server-fetch/json': 'PyPI found',
  'https://pypi.org/pypi/qiniu-mcp-server/json': 'PyPI found (spike: no source link?)',
  'https://pypi.org/pypi/wet/json': 'PyPI 404',
  'https://pypi.org/simple/wet/': 'PyPI simple index 404 (no project)',
  'https://pypi.org/pypi/n24q02m-wet/json': 'PyPI found',
  # GitHub raw (source slice)
  'https://raw.githubusercontent.com/appcypher/awesome-mcp-servers/HEAD/README.md': 'a small awesome list (62 KB)',
  'https://raw.githubusercontent.com/zcaceres/fetch-mcp/HEAD/README.md': 'repo README',
  'https://raw.githubusercontent.com/zcaceres/fetch-mcp/HEAD/package.json': 'root package.json',
  'https://raw.githubusercontent.com/kukapay/crypto-news-mcp/HEAD/README.md': 'repo README (python)',
  'https://raw.githubusercontent.com/kukapay/crypto-news-mcp/HEAD/package.json': 'expected 404',
  'https://raw.githubusercontent.com/kukapay/crypto-news-mcp/HEAD/pyproject.toml': 'root pyproject.toml',
  'https://raw.githubusercontent.com/emadkhan8371/definitely-not-a-repo-cpa/HEAD/README.md': '404 (gone repo)',
  'https://github.com/emadkhan8371/definitely-not-a-repo-cpa': '404 page (gone repo check)',
}
os.makedirs(OUT, exist_ok=True)
index = []
for url, note in URLS.items():
    key = hashlib.sha1(f'GET {url}\n'.encode()).hexdigest()
    if os.path.exists(f'{OUT}/{key}.json'):
        index.append(f'| (kept) | `{url}` | `{key}.json` | {note} |'); continue  # already recorded
    req = urllib.request.Request(url, headers={'User-Agent': 'copypaste-audit/0.1.0 (fixture recorder)'})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            status, final, body, headers = r.status, r.geturl(), r.read().decode('utf-8', 'replace'), dict(r.headers)
    except urllib.error.HTTPError as e:
        status, final, body, headers = e.code, url, e.read().decode('utf-8', 'replace'), dict(e.headers)
    if len(body) > 400_000:
        # keep fixtures small: trim huge npm docs to the fields the registry slice reads
        try:
            d = json.loads(body)
            keep = {k: d[k] for k in ('name', 'dist-tags', 'repository', 'time', 'deprecated') if k in d}
            latest = d.get('dist-tags', {}).get('latest')
            keep['time'] = {k: v for k, v in d.get('time', {}).items() if k in ('created', 'modified', latest)}
            keep['versions'] = {latest: d['versions'][latest]} if latest in d.get('versions', {}) else {}
            body = json.dumps(keep); note += ' [trimmed to name/dist-tags/repository/time/latest version]'
        except Exception:
            body = body[:400_000]; note += ' [truncated]'
    headers = {k.lower(): v for k, v in headers.items() if k.lower() in ('content-type', 'retry-after', 'location')}
    json.dump({'request': {'method': 'GET', 'url': url, 'body': None}, 'response': {'status': status, 'url': final, 'body': body, 'headers': headers}, 'note': note}, open(f'{OUT}/{key}.json', 'w'), indent=1)
    index.append(f'| {status} | `{url}` | `{key}.json` | {note} |')
    print(status, url)
open(f'{OUT}/INDEX.md', 'w').write('# Recorded HTTP fixtures (recorded 2026-12-07)\n\nLoad with `createFixtureHttp(\'fixtures/http\')` or read a file\'s `response.body` into `createMapHttp` routes.\n\n| Status | URL | File | Note |\n| --- | --- | --- | --- |\n' + '\n'.join(index) + '\n')
