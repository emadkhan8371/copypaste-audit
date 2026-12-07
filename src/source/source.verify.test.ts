// Verifier tests for slice C (source), derived from specs/source.md + DEFINITIONS.md D7.
// Tests under "[beyond spec]" describe real-world defects outside the literal clause text.
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFixtureHttp, createMapHttp } from '../http.js';
import { checkRepo } from '../checks/index.js';
import { audit } from '../pipeline.js';
import type { Http, HttpRequest, HttpResponse, RepoRef } from '../types.js';
import { fetchRepo, fetchRepoMeta, listRepos, resolveCanonical, resolveList } from './index.js';

const D7_FILES = ['README.md', 'readme.md', 'Readme.md', 'README.MD', 'README.markdown', 'README', 'docs/README.md'];
const raw = (o: string, r: string, f: string) => `https://raw.githubusercontent.com/${o}/${r}/HEAD/${f}`;
const GQL = 'https://api.github.com/graphql';

function spy(answer: (url: string, init?: HttpRequest) => Partial<HttpResponse> | undefined) {
  const reqs: { url: string; init?: HttpRequest }[] = [];
  const http: Http = {
    async get(url, init) {
      reqs.push({ url, init });
      const r = answer(url, init) ?? { status: 404 };
      return { status: r.status ?? 200, url: r.url ?? url, body: r.body ?? '', headers: r.headers ?? {} };
    },
  };
  return { http, reqs };
}

const keys = (refs: RepoRef[]) => refs.map((r) => `${r.owner}/${r.name}`);

// ───────────────────────── Clause 1 ─────────────────────────
describe('verify clause 1: resolveList', () => {
  it('owner/repo walks the D7 README fallbacks in order and stops at the first 200', async () => {
    const { http, reqs } = spy((u) => (u === raw('o', 'r', 'Readme.md') ? { body: '# list' } : { status: 404 }));
    const res = await resolveList('o/r', http);
    expect(res.markdown).toBe('# list');
    expect(res.source).toEqual({ input: 'o/r', kind: 'github-repo', repo: { owner: 'o', name: 'r' } });
    expect(reqs.map((r) => r.url)).toEqual([raw('o', 'r', 'README.md'), raw('o', 'r', 'readme.md'), raw('o', 'r', 'Readme.md')]);
  });

  it('https://github.com/o/r and variants resolve to the repo README', async () => {
    for (const input of ['https://github.com/o/r', 'https://github.com/o/r/', 'http://www.github.com/o/r.git', 'https://github.com/o/r?tab=readme-ov-file', 'https://github.com/o/r#readme']) {
      const { http, reqs } = spy((u) => (u === raw('o', 'r', 'README.md') ? { body: 'x' } : undefined));
      const res = await resolveList(input, http);
      expect(res.source.kind, input).toBe('github-repo');
      expect(res.source.repo, input).toEqual({ owner: 'o', name: 'r' });
      expect(reqs[0]!.url, input).toBe(raw('o', 'r', 'README.md'));
    }
  });

  it('docs/README.md is the last fallback; all 404 → Error naming the input', async () => {
    const { http, reqs } = spy(() => ({ status: 404 }));
    await expect(resolveList('acme/list', http)).rejects.toThrow(/acme\/list/);
    expect(reqs.map((r) => r.url)).toEqual(D7_FILES.map((f) => raw('acme', 'list', f)));
  });

  it('blob URL → exact raw URL, repo set', async () => {
    const want = 'https://raw.githubusercontent.com/o/r/main/docs/LIST.md';
    const { http, reqs } = spy((u) => (u === want ? { body: 'md' } : undefined));
    const res = await resolveList('https://github.com/o/r/blob/main/docs/LIST.md', http);
    expect(reqs.map((r) => r.url)).toEqual([want]);
    expect(res.markdown).toBe('md');
    expect(res.source.repo).toEqual({ owner: 'o', name: 'r' });
  });

  it('raw and other http(s) URLs are fetched exactly as given; non-GitHub → repo null, kind url', async () => {
    const other = 'https://example.com/a/b.md?x=1';
    const { http, reqs } = spy(() => ({ body: 'md' }));
    const res = await resolveList(other, http);
    expect(reqs.map((r) => r.url)).toEqual([other]);
    expect(res.source).toEqual({ input: other, kind: 'url', repo: null });
    const rawIn = 'https://raw.githubusercontent.com/o/r/dev/x.md';
    const r2 = await resolveList(rawIn, http);
    expect(reqs.at(-1)!.url).toBe(rawIn);
    expect(r2.source.kind).toBe('url');
  });

  it('local file path is read with fs; kind file, repo null, no HTTP', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpa-verify-'));
    const p = join(dir, 'list.md');
    await writeFile(p, '- https://github.com/a/b\n');
    const { http, reqs } = spy(() => ({ status: 500 }));
    const res = await resolveList(p, http);
    expect(res.markdown).toContain('a/b');
    expect(res.source).toEqual({ input: p, kind: 'file', repo: null });
    expect(reqs).toHaveLength(0);
  });

  it('failures throw an Error whose message names the input (404 URL, 5xx repo, missing file, 599)', async () => {
    await expect(resolveList('https://example.com/nope.md', spy(() => ({ status: 404 })).http)).rejects.toThrow(/https:\/\/example\.com\/nope\.md/);
    await expect(resolveList('o/r', spy(() => ({ status: 503 })).http)).rejects.toThrow(/o\/r/);
    await expect(resolveList('o/r', spy(() => ({ status: 599 })).http)).rejects.toThrow(Error);
    await expect(resolveList('/definitely/not/here-cpa.md', spy(() => ({ status: 200 })).http)).rejects.toThrow(/\/definitely\/not\/here-cpa\.md/);
  });
});

// ───────────────────────── Clause 2 ─────────────────────────
describe('verify clause 2: listRepos', () => {
  it('finds Markdown links, autolinks, HTML hrefs, reference definitions and bare URLs', () => {
    const md = [
      '[A](https://github.com/a/one)',
      '<https://github.com/b/two>',
      '<a href="https://github.com/c/three">c</a>',
      "<a href='https://github.com/c2/three2'>c</a>",
      '[ref]: https://github.com/d/four',
      'see https://github.com/e/five for more',
    ].join('\n');
    expect(keys(listRepos(md, null))).toEqual(['a/one', 'b/two', 'c/three', 'c2/three2', 'd/four', 'e/five']);
  });

  it('strips trailing .git and sentence punctuation from the name', () => {
    const md = 'https://github.com/a/x.git. https://github.com/b/y, https://github.com/c/z. https://github.com/d/w! (https://github.com/e/v) https://github.com/f/u; https://github.com/g/t: https://github.com/h/s...';
    expect(keys(listRepos(md, null))).toEqual(['a/x', 'b/y', 'c/z', 'd/w', 'e/v', 'f/u', 'g/t', 'h/s']);
  });

  it('keeps legitimate dots, dashes and underscores inside names', () => {
    expect(keys(listRepos('https://github.com/a_b/c.js https://github.com/x-y/next.js-app https://github.com/o/.github', null))).toEqual(['a_b/c.js', 'x-y/next.js-app', 'o/.github']);
  });

  it('/tree, /blob, /discussions, /releases, /wiki, /actions reduce to the repo (one entry)', () => {
    const md = ['tree/main/x', 'blob/main/README.md', 'discussions/1', 'releases/tag/v1', 'wiki/Home', 'actions/workflows/x.yml'].map((s) => `https://github.com/o/r/${s}`).join('\n');
    expect(keys(listRepos(md, null))).toEqual(['o/r']);
    // each one alone also yields the repo
    for (const s of ['tree/main', 'discussions', 'releases', 'wiki', 'actions']) expect(keys(listRepos(`https://github.com/p/q/${s}`, null)), s).toEqual(['p/q']);
  });

  it('issues/pull/pulls links are dropped (D7)', () => {
    expect(listRepos('https://github.com/o/r/issues/1 https://github.com/o/r/pull/2 https://github.com/o/r/pulls', null)).toEqual([]);
  });

  it('every listed GitHub non-owner first segment is dropped (any case)', () => {
    const segs = ['topics', 'sponsors', 'orgs', 'apps', 'marketplace', 'features', 'settings', 'login', 'about', 'pricing', 'site', 'collections', 'trending', 'explore', 'enterprise', 'security', 'customer-stories', 'readme', 'events', 'search', 'notifications', 'new', 'codespaces', 'contact', 'team', 'users'];
    const md = segs.map((s) => `https://github.com/${s}/thing`).join('\n') + '\nhttps://github.com/Topics/mcp https://github.com/ORGS/x';
    expect(listRepos(md, null)).toEqual([]);
    // negative: a real owner that merely starts with a page word is kept
    expect(keys(listRepos('https://github.com/topicsco/x https://github.com/apps-inc/y', null))).toEqual(['topicsco/x', 'apps-inc/y']);
  });

  it('drops links to self case-insensitively, including subpath links', () => {
    const md = 'https://github.com/Me/List https://github.com/me/list/blob/main/x.md https://github.com/a/b';
    expect(keys(listRepos(md, { owner: 'me', name: 'list' }))).toEqual(['a/b']);
    // negative: with no self, the list repo is kept
    expect(keys(listRepos(md, null))).toEqual(['Me/List', 'a/b']);
  });

  it('dedupes case-insensitively, first-seen order and casing', () => {
    expect(keys(listRepos('https://github.com/B/x https://github.com/a/y https://github.com/b/X https://github.com/A/Y/tree/m', null))).toEqual(['B/x', 'a/y']);
  });

  it('non-github hosts and look-alikes are not repos', () => {
    const md = 'https://gist.github.com/u/abc https://api.github.com/repos/a/b https://github.com.evil.com/a/b https://notgithub.com/a/b https://docs.github.com/en/x https://github.com/onlyowner https://raw.githubusercontent.com/a/b/HEAD/x';
    expect(listRepos(md, null)).toEqual([]);
  });

  it('rejects names/owners outside [A-Za-z0-9_.-] ("." / ".." segments too)', () => {
    expect(listRepos('https://github.com/../etc https://github.com/o/..', null)).toEqual([]);
  });

  it('Markdown-escaped underscore in a URL yields the real repo, not a truncated one', () => {
    // CommonMark: `\_` inside a link destination is an escaped "_" → the URL is .../my_repo
    expect(keys(listRepos('[x](https://github.com/o/my\\_repo)', null))).toEqual(['o/my_repo']);
  });

  it('escaped-underscore link to a live repo must not end as REPO_GONE (end-to-end through fetchRepo + checkRepo)', async () => {
    const refs = listRepos('[x](https://github.com/o/my\\_repo)', null);
    const http = createMapHttp({ [raw('o', 'my_repo', 'README.md')]: { body: '# live' }, 'https://github.com/o/my_repo': { body: '<html>' } });
    const facts = await Promise.all(refs.map((r) => fetchRepo(r, http)));
    const report = facts.map((f) => `${f.ref.owner}/${f.ref.name}:${f.status}:${checkRepo(f).map((x) => x.code).join(',')}`);
    expect(report).toEqual(['o/my_repo:ok:']);
  });

  it('bare URL wrapped in _emphasis_ does not keep the closing underscore (GFM autolink trailing punctuation)', () => {
    expect(keys(listRepos('_https://github.com/o/r_', null))).toEqual(['o/r']);
  });
});

// ───────────────────────── Clause 3 ─────────────────────────
describe('verify clause 3: fetchRepo', () => {
  const ref = { owner: 'o', name: 'r' };

  it('README fallbacks in D7 order, stop at first 200; readmePath set; meta fields null', async () => {
    const { http, reqs } = spy((u) => (u === raw('o', 'r', 'docs/README.md') ? { body: 'DOC' } : { status: 404 }));
    const f = await fetchRepo(ref, http);
    expect(f.status).toBe('ok');
    expect(f.readme).toBe('DOC');
    expect(f.readmePath).toBe('docs/README.md');
    const readmeCalls = reqs.map((r) => r.url).filter((u) => !/package\.json|pyproject\.toml/.test(u));
    expect(readmeCalls).toEqual(D7_FILES.map((x) => raw('o', 'r', x)));
    expect(reqs.some((r) => r.url === 'https://github.com/o/r')).toBe(false);
    expect([f.canonical, f.archived, f.isFork, f.parent, f.pushedAt]).toEqual([null, null, null, null, null]);
    expect(f.ref).toEqual(ref);
  });

  it('manifest names: package.json name (npm) and pyproject [project] name (pypi)', async () => {
    const http = createMapHttp({
      [raw('o', 'r', 'README.md')]: { body: 'r' },
      [raw('o', 'r', 'package.json')]: { json: { name: '@s/pkg', version: '1' } },
      [raw('o', 'r', 'pyproject.toml')]: { body: '[build-system]\nrequires = ["x"]\n\n[project]\nname = "py-pkg" # c\nversion = "1"\n[project.urls]\nname = "nope"\n' },
    });
    const f = await fetchRepo(ref, http);
    expect(f.manifestNames).toEqual([
      { ecosystem: 'npm', name: '@s/pkg' },
      { ecosystem: 'pypi', name: 'py-pkg' },
    ]);
  });

  it('pyproject: [tool.poetry] name used when [project] has none; sub-tables ignored', async () => {
    const http = createMapHttp({
      [raw('o', 'r', 'README.md')]: { body: 'r' },
      [raw('o', 'r', 'pyproject.toml')]: { body: "[tool.poetry.dependencies]\nname = 'dep'\n[tool.poetry]\nname = 'poet'\n" },
    });
    expect((await fetchRepo(ref, http)).manifestNames).toEqual([{ ecosystem: 'pypi', name: 'poet' }]);
  });

  it('no name in manifests / invalid JSON → no manifest names, status still ok', async () => {
    const http = createMapHttp({
      [raw('o', 'r', 'README.md')]: { body: 'r' },
      [raw('o', 'r', 'package.json')]: { body: '{not json' },
      [raw('o', 'r', 'pyproject.toml')]: { body: '[tool.black]\nname = "x"\n' },
    });
    const f = await fetchRepo(ref, http);
    expect(f.status).toBe('ok');
    expect(f.manifestNames).toEqual([]);
  });

  it('every README 404 → GET github.com/o/r: 404 → not-found', async () => {
    const { http, reqs } = spy(() => ({ status: 404 }));
    const f = await fetchRepo(ref, http);
    expect(f.status).toBe('not-found');
    expect(f.readme).toBeNull();
    expect(reqs.some((r) => r.url === 'https://github.com/o/r')).toBe(true);
  });

  it('every README 404 → page 200 → ok with readme null', async () => {
    const http = createMapHttp({ 'https://github.com/o/r': { body: '<html>' }, [raw('o', 'r', 'package.json')]: { json: { name: 'p' } } });
    const f = await fetchRepo(ref, http);
    expect(f.status).toBe('ok');
    expect(f.readme).toBeNull();
    expect(f.readmePath).toBeNull();
  });

  it('0/5xx/599 on any README attempt → error (never not-found), later names not tried', async () => {
    for (const status of [0, 500, 502, 599]) {
      const { http, reqs } = spy((u) => (u === raw('o', 'r', 'Readme.md') ? { status } : { status: 404 }));
      const f = await fetchRepo(ref, http);
      expect(f.status, String(status)).toBe('error');
      expect(f.readme).toBeNull();
      expect(reqs.some((r) => r.url === raw('o', 'r', 'README.MD')), String(status)).toBe(false);
      expect(reqs.some((r) => r.url === 'https://github.com/o/r')).toBe(false);
    }
  });

  it('0/5xx/599/429/403 on the repo page → error (never not-found)', async () => {
    for (const status of [0, 503, 599, 429, 403]) {
      const { http } = spy((u) => (u === 'https://github.com/o/r' ? { status } : { status: 404 }));
      expect((await fetchRepo(ref, http)).status, String(status)).toBe('error');
    }
  });

  it('a throwing Http yields error, never throws', async () => {
    const http: Http = { get: async () => { throw new Error('boom'); } };
    expect((await fetchRepo(ref, http)).status).toBe('error');
  });
});

// ───────────────────────── Clause 4 ─────────────────────────
describe('verify clause 4: fetchRepoMeta', () => {
  const aliasesIn = (body: string) => [...(JSON.parse(body).query as string).matchAll(/\br(\d+): repository\(/g)].map((m) => Number(m[1]));

  it('POST api.github.com/graphql, bearer auth, ≤ 50 aliases per query (120 → 50/50/20), exact field text', async () => {
    const refs = Array.from({ length: 120 }, (_, i) => ({ owner: 'o', name: `n${i}` }));
    const { http, reqs } = spy(() => ({ body: '{"data":{}}' }));
    await fetchRepoMeta(refs, http, 'TKN');
    expect(reqs).toHaveLength(3);
    for (const r of reqs) {
      expect(r.url).toBe(GQL);
      expect(r.init?.method).toBe('POST');
      expect(r.init?.headers?.authorization).toBe('bearer TKN');
    }
    expect(reqs.map((r) => aliasesIn(r.init!.body!).length).sort((a, b) => b - a)).toEqual([50, 50, 20]);
    const q = JSON.parse(reqs[0]!.init!.body!).query as string;
    expect(q).toContain('repository(owner: "o", name: "n0") { nameWithOwner isArchived isFork parent { nameWithOwner } pushedAt }');
  });

  it('untrusted refs (quotes, spaces, braces, newline, backslash, unicode, ..) never reach the query', async () => {
    const bad: RepoRef[] = [
      { owner: 'a") { x } r9: repository(owner:"b', name: 'c' },
      { owner: 'a', name: 'b c' },
      { owner: 'a', name: 'b\nc' },
      { owner: 'a\\', name: 'b' },
      { owner: 'а', name: 'b' }, // Cyrillic a
      { owner: '..', name: 'b' },
      { owner: 'a', name: '' },
    ];
    const { http, reqs } = spy(() => ({ body: '{"data":{}}' }));
    const m = await fetchRepoMeta(bad, http, 't');
    expect(reqs).toHaveLength(0);
    expect(m.size).toBe(0);
    const mixed = await fetchRepoMeta([...bad, { owner: 'ok', name: 'fine' }], http, 't');
    expect(reqs).toHaveLength(1);
    const q = JSON.parse(reqs[0]!.init!.body!).query as string;
    expect(aliasesIn(reqs[0]!.init!.body!)).toHaveLength(1);
    expect(q).not.toContain('r9');
    expect(mixed.size).toBe(0);
  });

  it('maps aliases: object → exists + fields; null alias (NOT_FOUND) → exists:false with nulls', async () => {
    const http = createMapHttp({
      [`POST ${GQL}`]: {
        json: {
          data: {
            r0: { nameWithOwner: 'New/Name', isArchived: true, isFork: true, parent: { nameWithOwner: 'up/stream' }, pushedAt: '2026-01-01T00:00:00Z' },
            r1: null,
          },
          errors: [{ type: 'NOT_FOUND', path: ['r1'], message: 'Could not resolve' }],
        },
      },
    });
    const m = await fetchRepoMeta([{ owner: 'Old', name: 'name' }, { owner: 'gone', name: 'x' }], http, 't');
    expect(m.get('old/name')).toEqual({ exists: true, canonical: { owner: 'New', name: 'Name' }, archived: true, isFork: true, parent: { owner: 'up', name: 'stream' }, pushedAt: '2026-01-01T00:00:00Z' });
    expect(m.get('gone/x')).toEqual({ exists: false, canonical: null, archived: null, isFork: null, parent: null, pushedAt: null });
  });

  it('batch failure (HTTP 0/502/401, data:null, unparseable) → refs absent', async () => {
    const answers: Partial<HttpResponse>[] = [{ status: 0 }, { status: 502 }, { status: 401, body: '{"message":"Bad credentials"}' }, { body: '{"data":null,"errors":[{"type":"RATE_LIMITED"}]}' }, { body: '<html>' }];
    for (const a of answers) {
      const m = await fetchRepoMeta([{ owner: 'a', name: 'b' }], spy(() => a).http, 't');
      expect(m.size, JSON.stringify(a)).toBe(0);
    }
  });

  it('one failing batch does not erase the others', async () => {
    const refs = Array.from({ length: 60 }, (_, i) => ({ owner: 'o', name: `n${i}` }));
    let n = 0;
    const http = spy((_u, init) => {
      const ids = [...(JSON.parse(init!.body!).query as string).matchAll(/\b(r\d+):/g)].map((m) => m[1]!);
      return n++ === 0 ? { status: 502 } : { body: JSON.stringify({ data: Object.fromEntries(ids.map((id) => [id, { nameWithOwner: 'x/y', isArchived: false, isFork: false, parent: null, pushedAt: null }])) }) };
    }).http;
    const m = await fetchRepoMeta(refs, http, 't');
    expect(m.size === 50 || m.size === 10).toBe(true);
  });

  it('concurrency: > 1 and ≤ 4 batches in flight with 6 batches', async () => {
    let active = 0;
    let peak = 0;
    const http: Http = {
      async get(url) {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return { status: 200, url, body: '{"data":{}}', headers: {} };
      },
    };
    await fetchRepoMeta(Array.from({ length: 300 }, (_, i) => ({ owner: 'o', name: `n${i}` })), http, 't');
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });
});

// ───────────────────────── Clause 5 ─────────────────────────
describe('verify clause 5: resolveCanonical', () => {
  it('no token: GET github.com/o/r and read owner/name from the final URL', async () => {
    const { http, reqs } = spy((u) => (u === 'https://github.com/old/n' ? { url: 'https://github.com/NewOwner/new-n' } : undefined));
    expect(await resolveCanonical({ owner: 'old', name: 'n' }, http)).toEqual({ owner: 'NewOwner', name: 'new-n' });
    expect(reqs.map((r) => r.url)).toEqual(['https://github.com/old/n']);
  });

  it('no token: 404, 0, 5xx, 599 → null', async () => {
    for (const status of [404, 0, 503, 599]) expect(await resolveCanonical({ owner: 'a', name: 'b' }, spy(() => ({ status })).http), String(status)).toBeNull();
  });

  it('token: one GraphQL POST, no github.com GET; exists → canonical; NOT_FOUND / failure → null', async () => {
    const ok = spy(() => ({ body: JSON.stringify({ data: { r0: { nameWithOwner: 'X/Y', isArchived: false, isFork: false, parent: null, pushedAt: null } } }) }));
    expect(await resolveCanonical({ owner: 'a', name: 'b' }, ok.http, 't')).toEqual({ owner: 'X', name: 'Y' });
    expect(ok.reqs.map((r) => `${r.init?.method} ${r.url}`)).toEqual([`POST ${GQL}`]);
    const gone = spy(() => ({ body: JSON.stringify({ data: { r0: null }, errors: [{ type: 'NOT_FOUND', path: ['r0'] }] }) }));
    expect(await resolveCanonical({ owner: 'a', name: 'b' }, gone.http, 't')).toBeNull();
    expect(await resolveCanonical({ owner: 'a', name: 'b' }, spy(() => ({ status: 502 })).http, 't')).toBeNull();
  });

  it('untrusted ref without token → no request, null', async () => {
    const { http, reqs } = spy(() => ({ url: 'https://github.com/evil/x' }));
    expect(await resolveCanonical({ owner: 'a/../../evil', name: 'x' }, http)).toBeNull();
    expect(reqs).toHaveLength(0);
  });
});

// ───────────────────────── Done-check + pipeline seam ─────────────────────────
describe('verify done-check (fixtures + map routes for uncovered fallbacks)', () => {
  const fx = createFixtureHttp('fixtures/http');
  const gone = { owner: 'emadkhan8371', name: 'definitely-not-a-repo-cpa' };
  const composite: Http = {
    async get(url, init) {
      if ((init?.method ?? 'GET') === 'GET' && url.startsWith(`https://raw.githubusercontent.com/${gone.owner}/${gone.name}/HEAD/`) && url !== raw(gone.owner, gone.name, 'README.md'))
        return { status: 404, url, body: '', headers: {} };
      return fx.get(url, init);
    },
  };

  it('awesome list: > 100 unique repos, no self, no topics/user-attachments, no duplicates', async () => {
    const { source, markdown } = await resolveList('appcypher/awesome-mcp-servers', fx);
    const repos = listRepos(markdown, source.repo);
    expect(repos.length).toBeGreaterThan(100);
    const ks = repos.map((r) => `${r.owner}/${r.name}`.toLowerCase());
    expect(new Set(ks).size).toBe(ks.length);
    expect(ks).not.toContain('appcypher/awesome-mcp-servers');
    expect(ks.filter((k) => k.startsWith('topics/') || k.startsWith('user-attachments/'))).toEqual([]);
  });

  it('fetch-mcp → ok + README + npm name; crypto-news-mcp → PyPI name', async () => {
    const a = await fetchRepo({ owner: 'zcaceres', name: 'fetch-mcp' }, fx);
    expect(a.status).toBe('ok');
    expect(a.readme!.length).toBeGreaterThan(100);
    expect(a.manifestNames.some((m) => m.ecosystem === 'npm')).toBe(true);
    const b = await fetchRepo({ owner: 'kukapay', name: 'crypto-news-mcp' }, fx);
    expect(b.manifestNames.some((m) => m.ecosystem === 'pypi')).toBe(true);
  });

  it('gone repo → not-found; REPO_GONE only with a GraphQL NOT_FOUND answer (D7); fixture-only Http (599 misses) → error, not not-found', async () => {
    const f = await fetchRepo(gone, composite);
    expect(f.status).toBe('not-found');
    // Repair (spec repair-source clause 5, D7): REPO_GONE needs GraphQL to say the repo does not exist.
    // Without that answer the pipeline reports the repo as "could not check" (status error), no REPO_GONE.
    const list = 'https://example.com/gone-list.md';
    const withList = (gql?: Partial<HttpResponse>): Http => ({
      async get(url, init) {
        if (url === list) return { status: 200, url, body: `- https://github.com/${gone.owner}/${gone.name}`, headers: {} };
        if (url === GQL && gql) return { status: gql.status ?? 200, url, body: gql.body ?? '', headers: {} };
        return composite.get(url, init);
      },
    });
    const noToken = await audit(list, { http: withList(), now: new Date('2026-12-07') });
    expect(noToken.repos[0]!.repo.status).toBe('error');
    expect(noToken.repos[0]!.findings.map((x) => x.code)).not.toContain('REPO_GONE');
    const notFound = { body: JSON.stringify({ data: { r0: null }, errors: [{ type: 'NOT_FOUND', path: ['r0'] }] }) };
    const withToken = await audit(list, { http: withList(notFound), token: 't', now: new Date('2026-12-07') });
    expect(withToken.repos[0]!.findings.map((x) => x.code)).toContain('REPO_GONE');
    expect((await fetchRepo(gone, fx)).status).toBe('error');
  });

  it('pipeline: GraphQL says the repo exists → README 404s do not produce REPO_GONE; NOT_FOUND → REPO_GONE', async () => {
    const md = '- [x](https://github.com/o/live)\n- [y](https://github.com/o/dead)';
    const http = createMapHttp({
      'https://example.com/l.md': { body: md },
      [`POST ${GQL}`]: { json: { data: { r0: { nameWithOwner: 'o/live', isArchived: false, isFork: false, parent: null, pushedAt: null }, r1: null }, errors: [{ type: 'NOT_FOUND', path: ['r1'] }] } },
    });
    const rep = await audit('https://example.com/l.md', { http, token: 't', now: new Date('2026-12-07') });
    const byName = Object.fromEntries(rep.repos.map((r) => [r.repo.ref.name, r]));
    expect(byName.live!.findings.map((f) => f.code)).not.toContain('REPO_GONE');
    expect(byName.dead!.findings.map((f) => f.code)).toContain('REPO_GONE');
  });
});

// ───────────────────────── Beyond spec (real-world) ─────────────────────────
describe('[beyond spec] verify real-world inputs', () => {
  it('pipeline seam: token + GraphQL batch 502 + README/page 404 → no REPO_GONE (D7: needs GraphQL 404; never on network errors)', async () => {
    const http = createMapHttp({ 'https://example.com/l.md': { body: '- https://github.com/o/maybe' }, [`POST ${GQL}`]: { status: 502 } });
    const rep = await audit('https://example.com/l.md', { http, token: 't', now: new Date('2026-12-07') });
    expect(rep.repos[0]!.findings.map((f) => f.code)).not.toContain('REPO_GONE');
  });

  it('resolveList: a relative local path with one slash (docs/list.md) is not fetched from GitHub first', async () => {
    const { http, reqs } = spy(() => ({ status: 404 }));
    await resolveList('docs/list.md', http).catch(() => undefined);
    expect(reqs.map((r) => r.url)).toEqual([]);
  });

  it('resolveList: github.com/o/r/tree/main is the repo (repo set so self-links drop), not an HTML page', async () => {
    const { http, reqs } = spy((u) => (u === raw('o', 'r', 'README.md') ? { body: 'x' } : { body: '<html>' }));
    const res = await resolveList('https://github.com/o/r/tree/main', http);
    expect(res.source.repo).toEqual({ owner: 'o', name: 'r' });
    expect(reqs[0]!.url).not.toBe('https://github.com/o/r/tree/main');
  });

  it('listRepos: GitHub non-repo pages beyond the spec list (stars lists, advisories, mcp registry, resources, solutions) are not repos', () => {
    const md = 'https://github.com/stars/u/lists/mcp https://github.com/advisories/GHSA-aaaa-bbbb-cccc https://github.com/mcp/github/github-mcp-server https://github.com/resources/articles https://github.com/solutions/ai';
    expect(keys(listRepos(md, null))).toEqual([]);
  });
});
