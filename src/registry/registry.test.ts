import { describe, expect, it } from 'vitest';
import { createFixtureHttp, createMapHttp } from '../http.js';
import { createRegistry, parseGitHubRepo } from './index.js';

const misses: string[] = [];
const fixtures = () => createFixtureHttp('fixtures/http', { onMiss: (url) => misses.push(url) });

describe('done-check against recorded fixtures', () => {
  const reg = createRegistry(fixtures());

  it('cpa-demo-unclaimed: not-found, claimable', async () => {
    const f = await reg.lookup('npm', 'cpa-demo-unclaimed');
    expect(f.status).toBe('not-found');
    expect(f.claimability).toBe('claimable');
    expect(f.similarTo).toBeNull();
    expect(f.sourceUrl).toBeNull();
    expect(f.deprecated).toBeNull();
    expect(f.provenance).toBeNull();
  });

  it('mcp_remote: not-found, similar-name-exists mcp-remote', async () => {
    const f = await reg.lookup('npm', 'mcp_remote');
    expect(f.status).toBe('not-found');
    expect(f.claimability).toBe('similar-name-exists');
    expect(f.similarTo).toBe('mcp-remote');
  });

  it('unowned scope → claimable', async () => {
    const f = await reg.lookup('npm', '@cpa-demo-unowned/server');
    expect(f.status).toBe('not-found');
    expect(f.claimability).toBe('claimable');
  });

  it('owned scope → scope-owned', async () => {
    const f = await reg.lookup('npm', '@modelcontextprotocol/server-does-not-exist-cpa');
    expect(f.status).toBe('not-found');
    expect(f.claimability).toBe('scope-owned');
    expect(f.similarTo).toBeNull();
  });

  it('mcp-remote: found, sourceRepo punkpeye/mcp-remote', async () => {
    const f = await reg.lookup('npm', 'mcp-remote');
    expect(f.status).toBe('found');
    expect(f.claimability).toBeNull();
    expect(f.sourceUrl).toBe('git+https://github.com/punkpeye/mcp-remote.git');
    expect(f.sourceRepo).toEqual({ owner: 'punkpeye', name: 'mcp-remote' });
    expect(f.createdAt).toBe('2025-03-17T03:34:26.182Z');
    expect(f.latestVersion).toBe('0.18.0');
  });

  it('@4da/mcp-server: provenance true', async () => {
    const f = await reg.lookup('npm', '@4da/mcp-server');
    expect(f.status).toBe('found');
    expect(f.provenance).toBe(true);
    expect(f.deprecated).toBe(false);
  });

  it('request: deprecated true', async () => {
    const f = await reg.lookup('npm', 'request');
    expect(f.status).toBe('found');
    expect(f.deprecated).toBe(true);
    expect(f.provenance).toBe(false);
  });

  it('PyPI wet: not-found, claimable', async () => {
    const f = await reg.lookup('pypi', 'wet');
    expect(f.status).toBe('not-found');
    expect(f.claimability).toBe('claimable');
  });

  it('PyPI mcp-server-fetch: found, sourceRepo modelcontextprotocol/servers', async () => {
    const f = await reg.lookup('pypi', 'mcp-server-fetch');
    expect(f.status).toBe('found');
    expect(f.sourceRepo).toEqual({ owner: 'modelcontextprotocol', name: 'servers' });
    expect(f.provenance).toBeNull();
    expect(f.deprecated).toBe(false);
    expect(f.latestVersion).toBe('2026.12.5');
    expect(f.createdAt).not.toBeNull();
  });

  it('no fixture misses', () => {
    expect(misses).toEqual([]);
  });
});

describe('lookup with map http', () => {
  it('builds the exact URLs (scoped %2f, lowercased; PyPI normalised)', async () => {
    const http = createMapHttp({});
    const reg = createRegistry(http);
    await reg.lookup('npm', '@Scope/Pkg');
    await reg.lookup('pypi', 'My_Cool.Pkg');
    expect(http.calls[0]).toBe('GET https://registry.npmjs.org/@scope%2fpkg');
    // Note (D6 ruling): uppercase → invalid-name before the scope lookup; name as written is fetched too.
    expect(http.calls).not.toContain('GET https://registry.npmjs.org/-/org/scope/package');
    expect(http.calls).toContain('GET https://registry.npmjs.org/@Scope%2fPkg');
    expect(http.calls).toContain('GET https://pypi.org/pypi/my-cool-pkg/json');
  });

  it('5xx, 0, 599 and malformed JSON → error, never not-found', async () => {
    for (const status of [0, 500, 503, 599]) {
      const reg = createRegistry(createMapHttp({ 'https://registry.npmjs.org/x': { status } }));
      const f = await reg.lookup('npm', 'x');
      expect(f.status).toBe('error');
      expect(f.claimability).toBeNull();
    }
    const reg = createRegistry(createMapHttp({ 'https://pypi.org/pypi/x/json': { status: 200, body: '{not json' } }));
    expect((await reg.lookup('pypi', 'x')).status).toBe('error');
  });

  it('never throws when http throws', async () => {
    const reg = createRegistry({
      get: () => {
        throw new Error('boom');
      },
    });
    const f = await reg.lookup('npm', 'x');
    expect(f.status).toBe('error');
  });

  it('shares one promise per (ecosystem, normalised name)', async () => {
    const http = createMapHttp({ 'https://pypi.org/pypi/foo-bar/json': { json: { info: { version: '1' }, releases: {} } } });
    const reg = createRegistry(http);
    const [a, b] = await Promise.all([reg.lookup('pypi', 'Foo_Bar'), reg.lookup('pypi', 'foo.bar')]);
    const c = await reg.lookup('pypi', 'FOO-BAR');
    expect(a).toBe(b);
    expect(a).toBe(c);
    expect(http.calls).toEqual(['GET https://pypi.org/pypi/foo-bar/json']);
  });

  it('npm invalid names → invalid-name without search', async () => {
    for (const name of ['Bad', '.dot', '_under', 'a b', 'x'.repeat(215)]) {
      const http = createMapHttp({});
      const f = await createRegistry(http).lookup('npm', name);
      expect(f.claimability).toBe('invalid-name');
      // Note (D6 ruling): an uppercase spelling also fetches the name as written; never a search.
      expect(http.calls.some((c) => c.includes('/-/v1/search'))).toBe(false);
    }
  });

  it('similarity: search query, stripped lookup, unknown on failure', async () => {
    const search = 'https://registry.npmjs.org/-/v1/search?text=foo%20bar%20baz&size=20';
    const stripped = 'https://registry.npmjs.org/foobarbaz';
    // both answer, no hit → claimable
    let http = createMapHttp({ [search]: { json: { objects: [{ package: { name: '@x/foo-bar-baz' } }] } } });
    let f = await createRegistry(http).lookup('npm', 'foo-bar..baz');
    expect(f.claimability).toBe('claimable');
    expect(http.calls).toContain(`GET ${search}`);
    expect(http.calls).toContain(`GET ${stripped}`);
    // direct stripped hit
    http = createMapHttp({ [search]: { json: { objects: [] } }, [stripped]: { json: {} } });
    f = await createRegistry(http).lookup('npm', 'foo-bar..baz');
    expect(f.claimability).toBe('similar-name-exists');
    expect(f.similarTo).toBe('foobarbaz');
    // search fails → null
    http = createMapHttp({ [search]: { status: 503 } });
    f = await createRegistry(http).lookup('npm', 'foo-bar..baz');
    expect(f.claimability).toBeNull();
    // stripped lookup fails → null
    http = createMapHttp({ [search]: { json: { objects: [] } }, [stripped]: { status: 0 } });
    f = await createRegistry(http).lookup('npm', 'foo-bar..baz');
    expect(f.claimability).toBeNull();
    expect(f.similarTo).toBeNull();
    // no punctuation → no stripped lookup
    http = createMapHttp({ 'https://registry.npmjs.org/-/v1/search?text=plain&size=20': { json: { objects: [] } } });
    f = await createRegistry(http).lookup('npm', 'plain');
    expect(f.claimability).toBe('claimable');
    expect(http.calls.length).toBe(2);
  });

  it('scope lookup: other answers → null', async () => {
    const http = createMapHttp({ 'https://registry.npmjs.org/-/org/s/package': { status: 500 } });
    expect((await createRegistry(http).lookup('npm', '@s/p')).claimability).toBeNull();
  });

  it('PyPI invalid PEP 508 name → invalid-name', async () => {
    const f = await createRegistry(createMapHttp({})).lookup('pypi', '-bad');
    expect(f.status).toBe('not-found');
    expect(f.claimability).toBe('invalid-name');
  });

  it('PyPI fields: project_urls order, earliest upload, yanked', async () => {
    const http = createMapHttp({
      'https://pypi.org/pypi/p/json': {
        json: {
          info: {
            version: '2.0',
            home_page: 'https://example.com',
            project_urls: { homepage: 'https://h.example', CODE: 'https://github.com/o/code', repository: 'https://github.com/o/repo' },
          },
          releases: {
            '1.0': [{ upload_time_iso_8601: '2024-05-01T00:00:00.000000Z', yanked: true }],
            '2.0': [
              { upload_time_iso_8601: '2023-01-02T00:00:00.000000Z', yanked: true },
              { upload_time_iso_8601: '2025-01-02T00:00:00.000000Z', yanked: true },
            ],
          },
        },
      },
      'https://pypi.org/pypi/q/json': { json: { info: { home_page: 'https://github.com/o/q', project_urls: null }, releases: { '1': [] } } },
    });
    const reg = createRegistry(http);
    const p = await reg.lookup('pypi', 'p');
    expect(p.sourceUrl).toBe('https://github.com/o/repo');
    expect(p.createdAt).toBe('2023-01-02T00:00:00.000000Z');
    expect(p.deprecated).toBe(true);
    expect(p.provenance).toBeNull();
    const q = await reg.lookup('pypi', 'q');
    expect(q.sourceRepo).toEqual({ owner: 'o', name: 'q' });
    expect(q.deprecated).toBeNull();
    expect(q.createdAt).toBeNull();
  });

  it('npm fields: string repository, no attestations, empty deprecated', async () => {
    const http = createMapHttp({
      'https://registry.npmjs.org/n': {
        json: {
          repository: 'o/r',
          'dist-tags': { latest: '1.0.0' },
          time: { created: '2020-01-01T00:00:00.000Z' },
          versions: { '1.0.0': { deprecated: '', dist: {} } },
        },
      },
    });
    const f = await createRegistry(http).lookup('npm', 'n');
    expect(f.sourceUrl).toBe('o/r');
    expect(f.sourceRepo).toEqual({ owner: 'o', name: 'r' });
    expect(f.deprecated).toBe(false);
    expect(f.provenance).toBe(false);
  });
});

describe('parseGitHubRepo', () => {
  const r = { owner: 'o', name: 'r' };
  it.each([
    'https://github.com/o/r',
    'http://github.com/o/r',
    'https://www.github.com/o/r',
    'git+https://github.com/o/r.git',
    'git://github.com/o/r.git',
    'ssh://git@github.com/o/r.git',
    'git+ssh://git@github.com/o/r.git',
    'git@github.com:o/r.git',
    'github:o/r',
    'o/r',
    'https://github.com/o/r.git',
    'https://github.com/o/r/',
    'https://github.com/o/r/tree/main/src/fetch',
    'https://github.com/o/r/blob/main/README.md',
    'https://github.com/o/r#readme',
    'https://github.com/o/r?tab=readme',
    'https://GitHub.com/o/r',
  ])('%s → o/r', (url) => {
    expect(parseGitHubRepo(url)).toEqual(r);
  });

  it.each([
    'https://gitlab.com/o/r',
    'gitlab:o/r',
    'bitbucket:o/r',
    'https://example.com/o/r',
    'https://github.com/o',
    'https://github.com.evil.com/o/r',
    'https://notgithub.com/o/r',
    '',
    'not a url',
    'UNKNOWN',
  ])('%s → null', (url) => {
    expect(parseGitHubRepo(url)).toBeNull();
  });
});
