import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFixtureHttp, createMapHttp } from '../http.js';
import { repoKey } from '../names.js';
import type { Http, HttpRequest, HttpResponse, RepoRef } from '../types.js';
import { README_FILES, fetchRepo, fetchRepoMeta, listRepos, pyprojectName, resolveCanonical, resolveList } from './index.js';

const fixtures = () => createFixtureHttp('fixtures/http');
const raw = (o: string, r: string, f: string) => `https://raw.githubusercontent.com/${o}/${r}/HEAD/${f}`;

/** Map routes win; everything else goes to the fallback Http. */
function overlay(routes: Record<string, Partial<HttpResponse>>, fallback: Http): Http {
  return {
    async get(url, init) {
      const r = routes[url];
      if (r && (init?.method ?? 'GET') === 'GET') return { status: r.status ?? 200, url: r.url ?? url, body: r.body ?? '', headers: r.headers ?? {} };
      return fallback.get(url, init);
    },
  };
}

/** Records every request (incl. headers and body) and answers via `answer`. */
function spyHttp(answer: (url: string, init?: HttpRequest) => Partial<HttpResponse>): Http & { reqs: { url: string; init?: HttpRequest }[] } {
  const reqs: { url: string; init?: HttpRequest }[] = [];
  return {
    reqs,
    async get(url, init) {
      reqs.push({ url, init });
      const r = answer(url, init);
      return { status: r.status ?? 200, url: r.url ?? url, body: r.body ?? '', headers: r.headers ?? {} };
    },
  };
}

describe('done-check (fixtures)', () => {
  it('resolves appcypher/awesome-mcp-servers and lists > 100 repos without self or topics', async () => {
    const http = fixtures();
    const { source, markdown } = await resolveList('appcypher/awesome-mcp-servers', http);
    expect(source).toEqual({ input: 'appcypher/awesome-mcp-servers', kind: 'github-repo', repo: { owner: 'appcypher', name: 'awesome-mcp-servers' } });
    expect(markdown.length).toBeGreaterThan(10_000);
    const repos = listRepos(markdown, source.repo);
    const keys = repos.map(repoKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(repos.length).toBeGreaterThan(100);
    expect(keys).not.toContain('appcypher/awesome-mcp-servers');
    expect(repos.some((r) => r.owner.toLowerCase() === 'topics')).toBe(false);
    expect(repos.some((r) => r.owner.toLowerCase() === 'user-attachments')).toBe(false);
    expect(keys).toContain('modelcontextprotocol/servers');
  });

  it('fetchRepo zcaceres/fetch-mcp → ok + README + npm manifest name', async () => {
    const http = overlay({ [raw('zcaceres', 'fetch-mcp', 'pyproject.toml')]: { status: 404 } }, fixtures());
    const f = await fetchRepo({ owner: 'zcaceres', name: 'fetch-mcp' }, http);
    expect(f.status).toBe('ok');
    expect(f.readmePath).toBe('README.md');
    expect(f.readme && f.readme.length).toBeGreaterThan(100);
    expect(f.manifestNames).toEqual([{ ecosystem: 'npm', name: 'mcp-fetch-server' }]);
    expect([f.canonical, f.archived, f.isFork, f.parent, f.pushedAt]).toEqual([null, null, null, null, null]);
  });

  it('fetchRepo without the pyproject route still ok (manifest misses never change status)', async () => {
    const f = await fetchRepo({ owner: 'zcaceres', name: 'fetch-mcp' }, fixtures());
    expect(f.status).toBe('ok');
    expect(f.manifestNames).toEqual([{ ecosystem: 'npm', name: 'mcp-fetch-server' }]);
  });

  it('fetchRepo kukapay/crypto-news-mcp → PyPI manifest name', async () => {
    const f = await fetchRepo({ owner: 'kukapay', name: 'crypto-news-mcp' }, fixtures());
    expect(f.status).toBe('ok');
    expect(f.manifestNames).toEqual([{ ecosystem: 'pypi', name: 'crypto-news-mcp' }]);
  });

  it('fetchRepo on a gone repo → not-found', async () => {
    const o = 'emadkhan8371';
    const r = 'definitely-not-a-repo-cpa';
    const routes = Object.fromEntries(README_FILES.slice(1).map((f) => [raw(o, r, f), { status: 404 }]));
    const f = await fetchRepo({ owner: o, name: r }, overlay(routes, fixtures()));
    expect(f.status).toBe('not-found');
    expect(f.readme).toBeNull();
    expect(f.manifestNames).toEqual([]);
  });
});

describe('resolveList', () => {
  it('https://github.com/o/r (with trailing slash / .git / #readme) uses README fallbacks', async () => {
    for (const input of ['https://github.com/acme/list', 'https://github.com/acme/list/', 'https://github.com/acme/list.git', 'https://github.com/acme/list#readme']) {
      const http = createMapHttp({ [raw('acme', 'list', 'readme.md')]: { body: '# hi' } });
      const res = await resolveList(input, http);
      expect(res.markdown).toBe('# hi');
      expect(res.source).toEqual({ input, kind: 'github-repo', repo: { owner: 'acme', name: 'list' } });
      expect(http.calls).toEqual([`GET ${raw('acme', 'list', 'README.md')}`, `GET ${raw('acme', 'list', 'readme.md')}`]);
    }
  });

  it('blob URL → raw URL, ref with slashes kept', async () => {
    const url = 'https://raw.githubusercontent.com/acme/list/feature/x/docs/LIST.md';
    const http = createMapHttp({ [url]: { body: 'L' } });
    const res = await resolveList('https://github.com/acme/list/blob/feature/x/docs/LIST.md', http);
    expect(res.markdown).toBe('L');
    expect(res.source.kind).toBe('url');
    expect(res.source.repo).toEqual({ owner: 'acme', name: 'list' });
    expect(http.calls).toEqual([`GET ${url}`]);
  });

  it('raw and other URLs are fetched as given', async () => {
    const rawUrl = 'https://raw.githubusercontent.com/acme/list/main/README.md';
    const other = 'https://example.com/list.md';
    const http = createMapHttp({ [rawUrl]: { body: 'R' }, [other]: { body: 'O' } });
    const a = await resolveList(rawUrl, http);
    expect(a).toEqual({ source: { input: rawUrl, kind: 'url', repo: { owner: 'acme', name: 'list' } }, markdown: 'R' });
    const b = await resolveList(other, http);
    expect(b).toEqual({ source: { input: other, kind: 'url', repo: null }, markdown: 'O' });
  });

  it('local file path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpa-source-'));
    const file = join(dir, 'list.md');
    await writeFile(file, '# local');
    const http = createMapHttp({});
    const res = await resolveList(file, http);
    expect(res).toEqual({ source: { input: file, kind: 'file', repo: null }, markdown: '# local' });
    expect(http.calls).toEqual([]);
  });

  it('./x/y is a local path, not owner/repo', async () => {
    const http = createMapHttp({});
    await expect(resolveList('./nope/missing.md', http)).rejects.toThrow(/\.\/nope\/missing\.md/);
    expect(http.calls).toEqual([]);
  });

  it('failures throw a message naming the input', async () => {
    await expect(resolveList('acme/none', createMapHttp({}))).rejects.toThrow(/acme\/none/);
    await expect(resolveList('https://example.com/x.md', createMapHttp({ 'https://example.com/x.md': { status: 500 } }))).rejects.toThrow(/https:\/\/example\.com\/x\.md/);
    await expect(resolveList('acme/err', createMapHttp({ [raw('acme', 'err', 'README.md')]: { status: 0 } }))).rejects.toThrow(/acme\/err/);
  });
});

describe('listRepos', () => {
  const self: RepoRef = { owner: 'Me', name: 'awesome' };

  it('finds links, autolinks, hrefs, bare URLs; dedupes case-insensitively in first-seen order', () => {
    const md = [
      '- [a](https://github.com/alpha/one) text',
      '- <https://github.com/beta/two>',
      '- <a href="https://github.com/gamma/three.git">x</a>',
      '- see https://github.com/delta/four.',
      '- [dup](https://github.com/ALPHA/One/tree/main/src)',
      '- [blob](https://github.com/eps/five/blob/main/README.md)',
      '[ref]: https://www.github.com/zeta/six',
      '- http://github.com/eta/seven_x.y-z',
    ].join('\n');
    expect(listRepos(md, null)).toEqual([
      { owner: 'alpha', name: 'one' },
      { owner: 'beta', name: 'two' },
      { owner: 'gamma', name: 'three' },
      { owner: 'delta', name: 'four' },
      { owner: 'eps', name: 'five' },
      { owner: 'zeta', name: 'six' },
      { owner: 'eta', name: 'seven_x.y-z' },
    ]);
  });

  it('drops self, GitHub non-owner pages and non-github hosts', () => {
    const md = [
      'https://github.com/me/AWESOME',
      'https://github.com/topics/mcp',
      'https://github.com/sponsors/someone',
      'https://github.com/orgs/acme/repositories',
      'https://github.com/marketplace/actions/foo',
      'https://github.com/user-attachments/assets/abc-123',
      'https://gist.github.com/user/abcdef',
      'https://api.github.com/repos/x/y',
      'https://docs.github.com/en/get-started',
      'https://github.com/onlyowner',
      'https://notgithub.com/a/b',
      'https://github.com/keep/me',
    ].join('\n');
    expect(listRepos(md, self)).toEqual([{ owner: 'keep', name: 'me' }]);
  });

  it('issues/pull/pulls links are dropped (D7); other subpaths reduce to the repo', () => {
    const md = [
      'https://github.com/a/issue-only/issues/1',
      'https://github.com/a/pr-only/pull/2',
      'https://github.com/a/prs-only/pulls',
      'https://github.com/a/disc/discussions/3',
      'https://github.com/a/rel/releases/latest',
      'https://github.com/a/wiki/wiki/Home',
      'https://github.com/a/act/actions/workflows/ci.yml',
    ].join('\n');
    expect(listRepos(md, null).map(repoKey)).toEqual(['a/disc', 'a/rel', 'a/wiki', 'a/act']);
  });
});

describe('fetchRepo', () => {
  const ref = { owner: 'acme', name: 'tool' };

  it('stops at the first 200 README', async () => {
    const http = createMapHttp({ [raw('acme', 'tool', 'README.markdown')]: { body: 'R' } });
    const f = await fetchRepo(ref, http);
    expect(f.readmePath).toBe('README.markdown');
    const readmeCalls = http.calls.filter((c) => !c.endsWith('package.json') && !c.endsWith('pyproject.toml'));
    expect(readmeCalls).toEqual(README_FILES.slice(0, 5).map((f) => `GET ${raw('acme', 'tool', f)}`));
  });

  it('every README 404 + repo page 200 → ok with readme null, manifests read', async () => {
    const http = createMapHttp({
      'https://github.com/acme/tool': { body: '<html>' },
      [raw('acme', 'tool', 'package.json')]: { json: { name: '@acme/tool' } },
    });
    const f = await fetchRepo(ref, http);
    expect(f).toMatchObject({ status: 'ok', readme: null, readmePath: null, manifestNames: [{ ecosystem: 'npm', name: '@acme/tool' }] });
  });

  it('network/5xx/599 on README or repo page → error, never not-found', async () => {
    for (const status of [0, 500, 503, 599]) {
      const a = await fetchRepo(ref, createMapHttp({ [raw('acme', 'tool', 'readme.md')]: { status } }));
      expect(a.status).toBe('error');
      const b = await fetchRepo(ref, createMapHttp({ 'https://github.com/acme/tool': { status } }));
      expect(b.status).toBe('error');
    }
  });

  it('README 5xx then later names never tried', async () => {
    const http = createMapHttp({ [raw('acme', 'tool', 'README.md')]: { status: 502 }, [raw('acme', 'tool', 'readme.md')]: { body: 'x' } });
    const f = await fetchRepo(ref, http);
    expect(f.status).toBe('error');
    expect(http.calls).toEqual([`GET ${raw('acme', 'tool', 'README.md')}`]);
  });
});

describe('pyprojectName', () => {
  it('reads [project] name, ignoring subtables', () => {
    expect(pyprojectName('[project.urls]\nname = "nope"\n[project]\nversion="1"\nname = "real-pkg"  # c\n')).toBe('real-pkg');
  });
  it('falls back to [tool.poetry], ignoring [[tool.poetry.source]] and dependencies', () => {
    const t = "[[tool.poetry.source]]\nname = 'mirror'\n[tool.poetry.dependencies]\nname = 'x'\n[tool.poetry]\nname = 'poet'\n";
    expect(pyprojectName(t)).toBe('poet');
  });
  it('prefers [project] over [tool.poetry] regardless of order', () => {
    expect(pyprojectName('[tool.poetry]\nname = "poet"\n[project]\nname = "proj"\n')).toBe('proj');
  });
  it('none → null', () => {
    expect(pyprojectName('[build-system]\nrequires = []\n')).toBeNull();
  });
});

describe('fetchRepoMeta', () => {
  it('maps GraphQL aliases (createMapHttp)', async () => {
    const http = createMapHttp({
      'POST https://api.github.com/graphql': {
        json: {
          data: {
            r0: { nameWithOwner: 'NewOwner/tool', isArchived: true, isFork: true, parent: { nameWithOwner: 'up/tool' }, pushedAt: '2026-01-01T00:00:00Z' },
            r1: null,
          },
          errors: [{ type: 'NOT_FOUND', path: ['r1'], message: 'Could not resolve' }],
        },
      },
    });
    const m = await fetchRepoMeta([{ owner: 'Old', name: 'Tool' }, { owner: 'gone', name: 'x' }], http, 'tkn');
    expect(m.get('old/tool')).toEqual({
      exists: true,
      canonical: { owner: 'NewOwner', name: 'tool' },
      archived: true,
      isFork: true,
      parent: { owner: 'up', name: 'tool' },
      pushedAt: '2026-01-01T00:00:00Z',
    });
    expect(m.get('gone/x')).toEqual({ exists: false, canonical: null, archived: null, isFork: null, parent: null, pushedAt: null });
    expect(http.calls).toEqual(['POST https://api.github.com/graphql']);
  });

  it('sends bearer auth, ≤ 50 aliases per query, JSON-quoted args, skips bad charset', async () => {
    const http = spyHttp(() => ({ body: JSON.stringify({ data: {} }) }));
    const refs = Array.from({ length: 51 }, (_, i) => ({ owner: 'o', name: `n${i}` }));
    refs.push({ owner: 'evil"){x}', name: 'y' }, { owner: 'o', name: 'a b' });
    await fetchRepoMeta(refs, http, 'secret');
    expect(http.reqs).toHaveLength(2);
    for (const r of http.reqs) {
      expect(r.url).toBe('https://api.github.com/graphql');
      expect(r.init?.method).toBe('POST');
      expect(r.init?.headers?.authorization).toBe('bearer secret');
    }
    const queries = http.reqs.map((r) => (JSON.parse(r.init!.body!) as { query: string }).query);
    expect(queries[0]!.match(/repository\(/g)).toHaveLength(50);
    expect(queries[1]!.match(/repository\(/g)).toHaveLength(1);
    expect(queries[0]).toContain('r0: repository(owner: "o", name: "n0") { nameWithOwner isArchived isFork parent { nameWithOwner } pushedAt }');
    expect(queries.join(' ')).not.toContain('evil');
    expect(queries.join(' ')).not.toContain('a b');
  });

  it('batch failure → refs absent; non-NOT_FOUND alias error → absent', async () => {
    const failing = await fetchRepoMeta([{ owner: 'a', name: 'b' }], createMapHttp({ 'POST https://api.github.com/graphql': { status: 502 } }), 't');
    expect(failing.size).toBe(0);
    const rateLimited = await fetchRepoMeta([{ owner: 'a', name: 'b' }], createMapHttp({ 'POST https://api.github.com/graphql': { json: { data: null, errors: [{ type: 'RATE_LIMITED' }] } } }), 't');
    expect(rateLimited.size).toBe(0);
    const garbage = await fetchRepoMeta([{ owner: 'a', name: 'b' }], createMapHttp({ 'POST https://api.github.com/graphql': { body: 'not json' } }), 't');
    expect(garbage.size).toBe(0);
    const forbidden = await fetchRepoMeta(
      [{ owner: 'a', name: 'b' }],
      createMapHttp({ 'POST https://api.github.com/graphql': { json: { data: { r0: null }, errors: [{ type: 'FORBIDDEN', path: ['r0'] }] } } }),
      't',
    );
    expect(forbidden.size).toBe(0);
  });

  it('runs at most 4 batches at once', async () => {
    let active = 0;
    let peak = 0;
    const http: Http = {
      async get(url) {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return { status: 200, url, body: '{"data":{}}', headers: {} };
      },
    };
    const refs = Array.from({ length: 50 * 9 }, (_, i) => ({ owner: 'o', name: `n${i}` }));
    await fetchRepoMeta(refs, http, 't');
    expect(peak).toBe(4);
  });
});

describe('resolveCanonical', () => {
  it('without token follows the github.com redirect', async () => {
    const http = createMapHttp({ 'https://github.com/old/name': { url: 'https://github.com/New/Name' } });
    expect(await resolveCanonical({ owner: 'old', name: 'name' }, http)).toEqual({ owner: 'New', name: 'Name' });
  });

  it('without token: 404 or failure → null', async () => {
    expect(await resolveCanonical({ owner: 'x', name: 'y' }, createMapHttp({}))).toBeNull();
    expect(await resolveCanonical({ owner: 'x', name: 'y' }, createMapHttp({ 'https://github.com/x/y': { status: 0 } }))).toBeNull();
    expect(await resolveCanonical({ owner: 'emadkhan8371', name: 'definitely-not-a-repo-cpa' }, fixtures())).toBeNull();
  });

  it('with token uses GraphQL', async () => {
    const http = createMapHttp({ 'POST https://api.github.com/graphql': { json: { data: { r0: { nameWithOwner: 'Can/On', isArchived: false, isFork: false, parent: null, pushedAt: null } } } } });
    expect(await resolveCanonical({ owner: 'a', name: 'b' }, http, 't')).toEqual({ owner: 'Can', name: 'On' });
    expect(http.calls).toEqual(['POST https://api.github.com/graphql']);
    const gone = createMapHttp({ 'POST https://api.github.com/graphql': { json: { data: { r0: null }, errors: [{ type: 'NOT_FOUND', path: ['r0'] }] } } });
    expect(await resolveCanonical({ owner: 'a', name: 'b' }, gone, 't')).toBeNull();
  });
});

describe('repairs (REPAIRS.md C1, C2, C4, C5/L6, C6, C7)', () => {
  it('C1: escaped charset punctuation in owner/name is unescaped; other escapes still end the name', () => {
    expect(listRepos('[x](https://github.com/o/my\\_repo) [y](https://github.com/a\\-b/c\\.js)', null).map(repoKey)).toEqual(['o/my_repo', 'a-b/c.js']);
    expect(listRepos('[x](https://github.com/o/r\\))', null).map(repoKey)).toEqual(['o/r']);
    expect(listRepos('[x](https://github.com/o/r/issues\\_x)', null).map(repoKey)).toEqual(['o/r']);
  });

  it('C2: closing emphasis marker stripped only when the URL opens with the same marker', () => {
    expect(listRepos('__https://github.com/a/b__ *https://github.com/c/d* _https://github.com/e/f_. _https://github.com/g/h/issues_', null).map(repoKey)).toEqual(['a/b', 'c/d', 'e/f']);
    // not preceded by "_": a trailing underscore is part of the name
    expect(listRepos('see https://github.com/o/name_', null).map(repoKey)).toEqual(['o/name_']);
    // one opening "_" strips at most one closing "_"
    expect(listRepos('_https://github.com/o/r__', null).map(repoKey)).toEqual(['o/r_']);
  });

  it('C6: more GitHub non-owner first segments are dropped', () => {
    const segs = ['stars', 'advisories', 'mcp', 'resources', 'solutions', 'organizations', 'account', 'dashboard', 'sponsors', 'github-copilot', 'copilot', 'models', 'signup', 'join', 'home'];
    expect(listRepos(segs.map((s) => `https://github.com/${s}/x`).join('\n'), null)).toEqual([]);
    expect(listRepos('https://github.com/mcp-org/x https://github.com/homebrew/y', null).map(repoKey)).toEqual(['mcp-org/x', 'homebrew/y']);
  });

  it('C7: placeholder owners are dropped; real owners kept', () => {
    const md = 'https://github.com/owner/repo https://github.com/username/repo https://github.com/user/repo https://github.com/your-username/x https://github.com/YOUR_USERNAME/y https://github.com/your-org/z https://github.com/Owner/Repo';
    expect(listRepos(md, null)).toEqual([]);
    expect(listRepos('https://github.com/users-group/a https://github.com/ownerx/b https://github.com/example/c https://github.com/my-org/d', null).map(repoKey)).toEqual(['users-group/a', 'ownerx/b', 'example/c', 'my-org/d']);
  });

  it('C4: github.com/o/r/tree/<ref>/<dir> → README fallbacks at that ref/dir, kind github-repo, repo set', async () => {
    const want = 'https://raw.githubusercontent.com/o/r/main/docs/readme.md';
    const http = spyHttp((u) => (u === want ? { body: 'md' } : { status: 404 }));
    const res = await resolveList('https://github.com/o/r/tree/main/docs/', http);
    expect(res).toEqual({ source: { input: 'https://github.com/o/r/tree/main/docs/', kind: 'github-repo', repo: { owner: 'o', name: 'r' } }, markdown: 'md' });
    expect(http.reqs.map((r) => r.url)).toEqual(['https://raw.githubusercontent.com/o/r/main/docs/README.md', want]);
    const bare = spyHttp(() => ({ status: 404 }));
    await expect(resolveList('https://github.com/o/r/tree/feat/x', bare)).rejects.toThrow(/tree\/feat\/x/);
    expect(bare.reqs[0]!.url).toBe('https://raw.githubusercontent.com/o/r/feat/x/README.md');
  });

  it('C5/L6: an existing local file with owner/repo shape is read locally; a missing x/y.md is a local path, not GitHub', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpa-src-'));
    const prev = process.cwd();
    try {
      process.chdir(dir);
      await import('node:fs/promises').then((fs) => fs.mkdir('docs'));
      await writeFile(join(dir, 'docs', 'list'), '# local list');
      const http = createMapHttp({});
      expect(await resolveList('docs/list', http)).toEqual({ source: { input: 'docs/list', kind: 'file', repo: null }, markdown: '# local list' });
      await expect(resolveList('docs/missing.md', http)).rejects.toThrow(/docs\/missing\.md/);
      expect(http.calls).toEqual([]);
      // a directory with the same shape is not a file: still the GitHub shorthand
      const gh = createMapHttp({ [raw('docs', 'sub', 'README.md')]: { body: 'gh' } });
      await import('node:fs/promises').then((fs) => fs.mkdir('docs/sub'));
      expect((await resolveList('docs/sub', gh)).source.kind).toBe('github-repo');
      // dotted repo names are still repos
      const next = createMapHttp({ [raw('vercel', 'next.js', 'README.md')]: { body: 'n' } });
      expect((await resolveList('vercel/next.js', next)).source.kind).toBe('github-repo');
    } finally {
      process.chdir(prev);
    }
  });
});
