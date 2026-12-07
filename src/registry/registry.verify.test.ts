// Verifier tests for slice B (registry), derived from specs/registry.md + DEFINITIONS.md D6.
import { describe, expect, it } from 'vitest';
import { createFixtureHttp, createMapHttp } from '../http.js';
import { checkCommandText } from '../pipeline.js';
import type { Http, HttpResponse, PackageFacts } from '../types.js';
import { createRegistry, parseGitHubRepo } from './index.js';

const NPM = 'https://registry.npmjs.org';
const search = (q: string) => `${NPM}/-/v1/search?text=${q}&size=20`;
const rows = (...names: string[]) => ({ json: { objects: names.map((name) => ({ package: { name } })) } });

const NULL_FIELDS: (keyof PackageFacts)[] = ['sourceUrl', 'sourceRepo', 'createdAt', 'latestVersion', 'deprecated', 'provenance'];

// ───────────── Clause 1: URLs, status mapping, shared promise ─────────────
describe('clause 1: lookup URLs', () => {
  it('npm unscoped: lowercased name, no other encoding', async () => {
    const http = createMapHttp({});
    await createRegistry(http).lookup('npm', 'Mcp-Remote');
    expect(http.calls[0]).toBe(`GET ${NPM}/mcp-remote`);
  });
  it('npm scoped: / becomes %2f and the whole name is lowercased', async () => {
    const http = createMapHttp({});
    await createRegistry(http).lookup('npm', '@Scope/Pkg.Name');
    expect(http.calls[0]).toBe(`GET ${NPM}/@scope%2fpkg.name`);
  });
  it('PyPI: PEP 503 normalised name', async () => {
    const http = createMapHttp({});
    await createRegistry(http).lookup('pypi', 'Foo__Bar..Baz');
    // D6 (change log): a JSON-API 404 is confirmed on the simple index.
    expect(http.calls.slice(0, 3)).toEqual(['GET https://pypi.org/pypi/foo-bar-baz/json', 'GET https://pypi.org/simple/foo-bar-baz/', 'GET https://pypi.org/simple/foobarbaz/']);
    expect(http.calls).toHaveLength(5); // + foobar-baz, foo-barbaz
  });
});

describe('clause 1: status mapping', () => {
  for (const status of [0, 301, 401, 403, 410, 429, 500, 502, 503, 599]) {
    it(`npm ${status} → error, claimability null, no claimability lookups`, async () => {
      const http = createMapHttp({ [`${NPM}/foo-bar`]: { status } });
      const f = await createRegistry(http).lookup('npm', 'foo-bar');
      expect(f.status).toBe('error');
      expect(f.claimability).toBeNull();
      expect(f.similarTo).toBeNull();
      for (const k of NULL_FIELDS) expect(f[k]).toBeNull();
      expect(http.calls).toEqual([`GET ${NPM}/foo-bar`]);
    });
    it(`PyPI ${status} → error, claimability null`, async () => {
      const f = await createRegistry(createMapHttp({ 'https://pypi.org/pypi/foo/json': { status } })).lookup('pypi', 'foo');
      expect(f.status).toBe('error');
      expect(f.claimability).toBeNull();
    });
  }
  it('fixture miss (599) is error, never not-found/claimable', async () => {
    const f = await createRegistry(createFixtureHttp('fixtures/http')).lookup('npm', 'zz-no-fixture-for-this-cpa');
    expect(f.status).toBe('error');
    expect(f.claimability).toBeNull();
  });
  for (const body of ['{oops', '', 'null', '[]', '"str"']) {
    it(`npm 200 with body ${JSON.stringify(body)} → error`, async () => {
      const f = await createRegistry(createMapHttp({ [`${NPM}/x`]: { status: 200, body } })).lookup('npm', 'x');
      expect(f.status).toBe('error');
    });
    it(`PyPI 200 with body ${JSON.stringify(body)} → error`, async () => {
      const f = await createRegistry(createMapHttp({ 'https://pypi.org/pypi/x/json': { status: 200, body } })).lookup('pypi', 'x');
      expect(f.status).toBe('error');
    });
  }
  it('npm 200 → found; 404 → not-found', async () => {
    const http = createMapHttp({ [`${NPM}/a`]: { json: { name: 'a' } }, [search('b')]: rows() });
    const reg = createRegistry(http);
    expect((await reg.lookup('npm', 'a')).status).toBe('found');
    expect((await reg.lookup('npm', 'b')).status).toBe('not-found');
  });
});

describe('clause 1: one shared promise per (ecosystem, normalised name)', () => {
  it('concurrent npm Foo/foo/FOO → one registry GET, same object', async () => {
    const http = createMapHttp({ [`${NPM}/foo`]: { json: { name: 'foo' } } });
    const reg = createRegistry(http);
    const [a, b, c] = await Promise.all([reg.lookup('npm', 'foo'), reg.lookup('npm', 'Foo'), reg.lookup('npm', 'FOO')]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(http.calls).toEqual([`GET ${NPM}/foo`]);
  });
  it('a later call after resolution reuses the result (no new requests)', async () => {
    const http = createMapHttp({ [search('foo')]: rows() });
    const reg = createRegistry(http);
    await reg.lookup('npm', 'foo');
    const n = http.calls.length;
    await reg.lookup('npm', 'foo');
    expect(http.calls.length).toBe(n);
  });
  it('same name in different ecosystems is NOT shared', async () => {
    const http = createMapHttp({});
    const reg = createRegistry(http);
    const a = await reg.lookup('npm', 'foo');
    const b = await reg.lookup('pypi', 'foo');
    expect(a.ecosystem).toBe('npm');
    expect(b.ecosystem).toBe('pypi');
    expect(http.calls).toContain('GET https://pypi.org/pypi/foo/json');
  });
  it('an error result is also shared (not retried within the registry life)', async () => {
    const http = createMapHttp({ [`${NPM}/foo`]: { status: 503 } });
    const reg = createRegistry(http);
    await reg.lookup('npm', 'foo');
    await reg.lookup('npm', 'foo');
    expect(http.calls).toEqual([`GET ${NPM}/foo`]);
  });
  it('claimability of a shared npm key does not depend on which spelling was looked up first', async () => {
    // D4 makes Foo and foo the same package; the run's verdict must not flip with call order.
    const routes = { [search('foo')]: rows() };
    const r1 = createRegistry(createMapHttp(routes));
    await r1.lookup('npm', 'foo');
    const fooFirst = await r1.lookup('npm', 'Foo');
    const r2 = createRegistry(createMapHttp(routes));
    const upperFirst = await r2.lookup('npm', 'Foo');
    expect(fooFirst.claimability).toBe(upperFirst.claimability);
  });
});

// ───────────── Clause 2: claimability (D6) ─────────────
describe('clause 2: npm scoped', () => {
  const pkg = `${NPM}/@acme%2fwidget`;
  const org = `${NPM}/-/org/acme/package`;
  // Note (repair wave, D6 ruling): uppercase anywhere is invalid-name before any scope lookup;
  // the name as written is also fetched (legacy uppercase packages exist).
  it('uppercase scoped name → invalid-name, no scope lookup, no search', async () => {
    const http = createMapHttp({ [org]: { status: 404, body: '{"error":"Scope not found"}' } });
    const f = await createRegistry(http).lookup('npm', '@ACME/widget');
    expect(http.calls).toEqual([`GET ${pkg}`, `GET ${NPM}/@ACME%2fwidget`]);
    expect(f.claimability).toBe('invalid-name');
  });
  it('scope lookup URL is exact and no search is done (valid scoped name)', async () => {
    const http = createMapHttp({ [org]: { status: 404, body: '{"error":"Scope not found"}' } });
    await createRegistry(http).lookup('npm', '@acme/widget');
    expect(http.calls).toEqual([`GET ${pkg}`, `GET ${org}`]);
  });
  it('404 "Scope not found" → claimable, similarTo null', async () => {
    const f = await createRegistry(createMapHttp({ [org]: { status: 404, body: '{"error":"Scope not found"}' } })).lookup('npm', '@acme/widget');
    expect(f.status).toBe('not-found');
    expect(f.claimability).toBe('claimable');
    expect(f.similarTo).toBeNull();
  });
  it('200 → scope-owned', async () => {
    const f = await createRegistry(createMapHttp({ [org]: { json: { '@acme/x': 'write' } } })).lookup('npm', '@acme/widget');
    expect(f.claimability).toBe('scope-owned');
    expect(f.similarTo).toBeNull();
  });
  for (const r of [
    { status: 404, body: '{"error":"Not found"}' },
    { status: 404, body: '' },
    { status: 401, body: '{"error":"Scope not found"}' },
    { status: 403, body: '' },
    { status: 500, body: 'Scope not found' },
    { status: 0, body: '' },
    { status: 599, body: '' },
  ]) {
    it(`scope answer ${r.status} ${JSON.stringify(r.body)} → null (never claimable)`, async () => {
      const f = await createRegistry(createMapHttp({ [org]: r })).lookup('npm', '@acme/widget');
      expect(f.status).toBe('not-found');
      expect(f.claimability).toBeNull();
    });
  }
});

describe('clause 2: npm unscoped validity', () => {
  for (const name of ['Foo', 'fooBar', '.foo', '_foo', 'x'.repeat(215), 'foo bar', 'foo:bar', 'foo@bar', 'föo']) {
    it(`${JSON.stringify(name.slice(0, 20))} → invalid-name, no similarity lookups`, async () => {
      const http = createMapHttp({});
      const f = await createRegistry(http).lookup('npm', name);
      expect(f.status).toBe('not-found');
      expect(f.claimability).toBe('invalid-name');
      expect(http.calls.every((c) => !c.includes('/-/v1/search'))).toBe(true);
    });
  }
  it('214-char lowercase name is valid (boundary) → goes on to similarity', async () => {
    const name = 'a'.repeat(214);
    const http = createMapHttp({ [search(name)]: rows() });
    const f = await createRegistry(http).lookup('npm', name);
    expect(f.claimability).toBe('claimable');
  });
});

describe('clause 2: npm unscoped similarity', () => {
  it('exact search URL (runs of . - _ → one space, encodeURIComponent) and stripped direct GET', async () => {
    const http = createMapHttp({ [search('a%20b%20c%20d')]: rows() });
    const f = await createRegistry(http).lookup('npm', 'a.b--c__d');
    expect(http.calls).toEqual([`GET ${NPM}/a.b--c__d`, `GET ${search('a%20b%20c%20d')}`, `GET ${NPM}/abcd`]);
    expect(f.claimability).toBe('claimable');
  });
  it('no punctuation → no direct GET; search answered without hit → claimable', async () => {
    const http = createMapHttp({ [search('plain')]: rows('plainer', 'pla-in-x') });
    const f = await createRegistry(http).lookup('npm', 'plain');
    expect(http.calls).toEqual([`GET ${NPM}/plain`, `GET ${search('plain')}`]);
    expect(f.claimability).toBe('claimable');
  });
  it('search row whose stripped name collides → similar-name-exists with that row', async () => {
    const f = await createRegistry(createMapHttp({ [search('foo%20bar')]: rows('other', 'foo.bar') })).lookup('npm', 'foo_bar');
    expect(f.claimability).toBe('similar-name-exists');
    expect(f.similarTo).toBe('foo.bar');
  });
  it('no-punctuation name collides with a punctuated row → similar-name-exists', async () => {
    const f = await createRegistry(createMapHttp({ [search('foobar')]: rows('foo-bar') })).lookup('npm', 'foobar');
    expect(f.claimability).toBe('similar-name-exists');
    expect(f.similarTo).toBe('foo-bar');
  });
  it('scoped search rows are ignored', async () => {
    const f = await createRegistry(createMapHttp({ [search('foo%20bar')]: rows('@x/foo-bar', '@foo/bar') })).lookup('npm', 'foo-bar');
    expect(f.claimability).toBe('claimable');
  });
  it('direct GET of stripped name 200 → similar-name-exists', async () => {
    const f = await createRegistry(createMapHttp({ [search('foo%20bar')]: rows(), [`${NPM}/foobar`]: { json: {} } })).lookup('npm', 'foo-bar');
    expect(f.claimability).toBe('similar-name-exists');
    expect(f.similarTo).toBe('foobar');
  });
  // D6: "Both lookups answered and no hit → claimable. Either lookup failing → null."
  for (const bad of [{ status: 0 }, { status: 500 }, { status: 503 }, { status: 599 }, { status: 429 }, { status: 403 }]) {
    it(`search ${bad.status} → null, never claimable`, async () => {
      const f = await createRegistry(createMapHttp({ [search('foo%20bar')]: bad })).lookup('npm', 'foo-bar');
      expect(f.claimability).toBeNull();
      expect(f.similarTo).toBeNull();
    });
    it(`direct stripped GET ${bad.status} → null, never claimable`, async () => {
      const f = await createRegistry(createMapHttp({ [search('foo%20bar')]: rows(), [`${NPM}/foobar`]: bad })).lookup('npm', 'foo-bar');
      expect(f.claimability).toBeNull();
    });
  }
  for (const body of ['{oops', '{}', '{"objects":null}', '[]']) {
    it(`search 200 with unusable body ${body} → null, never claimable`, async () => {
      const f = await createRegistry(createMapHttp({ [search('foo%20bar')]: { status: 200, body } })).lookup('npm', 'foo-bar');
      expect(f.claimability).toBeNull();
    });
  }
  it('search row that is a case variant of the 404 name is a collision (npm compares case-insensitively), not claimable', async () => {
    // Real shape: npm has the legacy package "CSSselect" while GET /cssselect is 404.
    const f = await createRegistry(createMapHttp({ [search('cssselect')]: rows('CSSselect') })).lookup('npm', 'cssselect');
    expect(f.status).toBe('not-found');
    expect(f.claimability).not.toBe('claimable');
  });
  it('search row equal to the 404 name: lookups disagree, so the name is not proven claimable', async () => {
    const f = await createRegistry(createMapHttp({ [search('ghost%20pkg')]: rows('ghost-pkg') })).lookup('npm', 'ghost-pkg');
    expect(f.claimability).not.toBe('claimable');
  });
});

describe('clause 2: PyPI', () => {
  for (const name of ['wet', 'A', 'a.b_c-d', 'Foo9']) {
    it(`404 + valid PEP 508 ${name} → claimable`, async () => {
      const f = await createRegistry(createMapHttp({})).lookup('pypi', name);
      expect(f.status).toBe('not-found');
      expect(f.claimability).toBe('claimable');
      expect(f.similarTo).toBeNull();
    });
  }
  for (const name of ['-foo', 'foo-', 'foo_', '.foo', 'foo bar', 'foo!', 'föo', '']) {
    it(`404 + invalid PEP 508 ${JSON.stringify(name)} → invalid-name`, async () => {
      const f = await createRegistry(createMapHttp({})).lookup('pypi', name);
      expect(f.claimability).toBe('invalid-name');
    });
  }
  it('PyPI makes no npm calls', async () => {
    const http = createMapHttp({});
    await createRegistry(http).lookup('pypi', 'wet');
    expect(http.calls).toEqual(['GET https://pypi.org/pypi/wet/json', 'GET https://pypi.org/simple/wet/']);
  });
});

describe('D6: PyPI punctuation collision', () => {
  it('cpa-index is refused when cpaindex exists → similar-name-exists, not claimable', async () => {
    const http = createMapHttp({ 'https://pypi.org/simple/cpaindex/': { status: 200, body: '{}' } });
    const f = await createRegistry(http).lookup('pypi', 'cpa-index');
    expect(f.claimability).toBe('similar-name-exists');
    expect(f.similarTo).toBe('cpaindex');
  });
  it('partial collision: cpa-demo-mcp is refused when cpademo-mcp exists', async () => {
    const http = createMapHttp({ 'https://pypi.org/simple/cpademo-mcp/': { status: 200, body: '{}' } });
    const f = await createRegistry(http).lookup('pypi', 'cpa-demo-mcp');
    expect(f.claimability).toBe('similar-name-exists');
    expect(f.similarTo).toBe('cpademo-mcp');
  });
  it('collision lookup error → claimability unknown, never claimable', async () => {
    const http = createMapHttp({ 'https://pypi.org/simple/flakyx/': { status: 503 } });
    const f = await createRegistry(http).lookup('pypi', 'flaky-x');
    expect(f.claimability).toBeNull();
  });
  it('no punctuation → no extra lookup', async () => {
    const http = createMapHttp({});
    const f = await createRegistry(http).lookup('pypi', 'plainname');
    expect(f.claimability).toBe('claimable');
    expect(http.calls).toHaveLength(2);
  });
});

describe('D6: PyPI project with zero releases', () => {
  it('JSON API 404 but simple index 200 → found, not claimable', async () => {
    const http = createMapHttp({ 'https://pypi.org/simple/graphify-x/': { status: 200, body: '{"files":[]}' } });
    const f = await createRegistry(http).lookup('pypi', 'graphify-x');
    expect(f.status).toBe('found');
    expect(f.claimability).toBeNull();
  });
  it('simple index error → error, never claimable', async () => {
    const http = createMapHttp({ 'https://pypi.org/simple/flaky-x/': { status: 503 } });
    const f = await createRegistry(http).lookup('pypi', 'flaky-x');
    expect(f.status).toBe('error');
  });
});

describe('clause 2: claimability only for not-found', () => {
  it('found npm and PyPI packages have claimability and similarTo null', async () => {
    const http = createMapHttp({ [`${NPM}/a`]: { json: {} }, 'https://pypi.org/pypi/a/json': { json: { info: {} } } });
    const reg = createRegistry(http);
    for (const f of [await reg.lookup('npm', 'a'), await reg.lookup('pypi', 'a')]) {
      expect(f.claimability).toBeNull();
      expect(f.similarTo).toBeNull();
    }
  });
});

// ───────────── Clause 3: found-package fields ─────────────
describe('clause 3: npm fields', () => {
  const doc = (extra: Record<string, unknown>) => ({ json: { 'dist-tags': { latest: '2.0.0' }, time: { created: '2021-02-03T04:05:06.000Z' }, ...extra } });
  it('repository object .url, createdAt, latestVersion', async () => {
    const f = await createRegistry(
      createMapHttp({ [`${NPM}/a`]: doc({ repository: { type: 'git', url: 'git+ssh://git@github.com/Own/Repo.git' }, versions: { '2.0.0': { dist: {} } } }) }),
    ).lookup('npm', 'a');
    expect(f.sourceUrl).toBe('git+ssh://git@github.com/Own/Repo.git');
    expect(f.sourceRepo).toEqual({ owner: 'Own', name: 'Repo' });
    expect(f.createdAt).toBe('2021-02-03T04:05:06.000Z');
    expect(f.latestVersion).toBe('2.0.0');
  });
  it('non-GitHub repository keeps raw text, sourceRepo null', async () => {
    const f = await createRegistry(createMapHttp({ [`${NPM}/a`]: doc({ repository: 'https://gitlab.com/o/r' }) })).lookup('npm', 'a');
    expect(f.sourceUrl).toBe('https://gitlab.com/o/r');
    expect(f.sourceRepo).toBeNull();
  });
  it('no repository → sourceUrl and sourceRepo null', async () => {
    const f = await createRegistry(createMapHttp({ [`${NPM}/a`]: doc({}) })).lookup('npm', 'a');
    expect(f.sourceUrl).toBeNull();
    expect(f.sourceRepo).toBeNull();
  });
  it('deprecated reads the LATEST version only', async () => {
    const http = createMapHttp({
      [`${NPM}/old`]: doc({ versions: { '1.0.0': { deprecated: 'old' }, '2.0.0': { dist: {} } } }),
      [`${NPM}/new`]: doc({ versions: { '1.0.0': {}, '2.0.0': { deprecated: 'use x', dist: {} } } }),
    });
    const reg = createRegistry(http);
    expect((await reg.lookup('npm', 'old')).deprecated).toBe(false);
    expect((await reg.lookup('npm', 'new')).deprecated).toBe(true);
  });
  it('deprecated non-string (true) is not "a non-empty string" → false', async () => {
    const f = await createRegistry(createMapHttp({ [`${NPM}/a`]: doc({ versions: { '2.0.0': { deprecated: true, dist: {} } } }) })).lookup('npm', 'a');
    expect(f.deprecated).toBe(false);
  });
  it('provenance: attestations on latest → true; only on an older version → false', async () => {
    const http = createMapHttp({
      [`${NPM}/p`]: doc({ versions: { '2.0.0': { dist: { attestations: { url: 'u', provenance: {} } } } } }),
      [`${NPM}/q`]: doc({ versions: { '1.0.0': { dist: { attestations: { url: 'u' } } }, '2.0.0': { dist: {} } } }),
    });
    const reg = createRegistry(http);
    expect((await reg.lookup('npm', 'p')).provenance).toBe(true);
    expect((await reg.lookup('npm', 'q')).provenance).toBe(false);
  });
  it('not-found npm: all fact fields null', async () => {
    const f = await createRegistry(createMapHttp({ [search('nope')]: rows() })).lookup('npm', 'nope');
    for (const k of NULL_FIELDS) expect(f[k]).toBeNull();
  });
});

describe('clause 3: PyPI fields', () => {
  const pypi = (json: unknown) => createMapHttp({ 'https://pypi.org/pypi/p/json': { json } });
  it('project_urls in D6 order, case-insensitive: Source beats Homepage/Repository regardless of key order', async () => {
    const f = await createRegistry(
      pypi({ info: { version: '1', home_page: 'https://github.com/h/h', project_urls: { Homepage: 'https://x.dev', REPOSITORY: 'https://github.com/r/r', sOuRcE: 'https://github.com/s/s' } } }),
    ).lookup('pypi', 'p');
    expect(f.sourceUrl).toBe('https://github.com/s/s');
    expect(f.sourceRepo).toEqual({ owner: 's', name: 's' });
  });
  it('GitHub key beats Homepage; Code beats GitHub', async () => {
    let f = await createRegistry(pypi({ info: { project_urls: { Homepage: 'https://x.dev', GitHub: 'https://github.com/g/g' } } })).lookup('pypi', 'p');
    expect(f.sourceUrl).toBe('https://github.com/g/g');
    f = await createRegistry(pypi({ info: { project_urls: { github: 'https://github.com/g/g', code: 'https://github.com/c/c' } } })).lookup('pypi', 'p');
    expect(f.sourceUrl).toBe('https://github.com/c/c');
  });
  it('unlisted keys ignored; falls back to home_page', async () => {
    const f = await createRegistry(pypi({ info: { home_page: 'https://github.com/h/h', project_urls: { Documentation: 'https://github.com/d/d', 'Source Code': 'https://github.com/x/x' } } })).lookup('pypi', 'p');
    expect(f.sourceUrl).toBe('https://github.com/h/h');
  });
  it('no links at all → null', async () => {
    const f = await createRegistry(pypi({ info: { home_page: '', project_urls: null } })).lookup('pypi', 'p');
    expect(f.sourceUrl).toBeNull();
    expect(f.sourceRepo).toBeNull();
  });
  it('createdAt is the earliest upload across ALL releases (not the first key)', async () => {
    const f = await createRegistry(
      pypi({
        info: { version: '3' },
        releases: {
          '3': [{ upload_time_iso_8601: '2024-01-01T00:00:00.000000Z' }],
          '1': [{ upload_time_iso_8601: '2022-06-01T00:00:00.000000Z' }, { upload_time_iso_8601: '2021-12-31T23:59:59.000000Z' }],
          '2': [],
        },
      }),
    ).lookup('pypi', 'p');
    expect(f.createdAt).not.toBeNull();
    expect(Date.parse(f.createdAt!)).toBe(Date.parse('2021-12-31T23:59:59Z'));
    expect(f.latestVersion).toBe('3');
  });
  it('deprecated: all files yanked → true; one unyanked → false; no files → null', async () => {
    const y = { upload_time_iso_8601: '2024-01-01T00:00:00Z', yanked: true };
    const n = { upload_time_iso_8601: '2024-01-01T00:00:00Z', yanked: false };
    expect((await createRegistry(pypi({ info: {}, releases: { '1': [y], '2': [y, y] } })).lookup('pypi', 'p')).deprecated).toBe(true);
    expect((await createRegistry(pypi({ info: {}, releases: { '1': [y], '2': [y, n] } })).lookup('pypi', 'p')).deprecated).toBe(false);
    expect((await createRegistry(pypi({ info: {}, releases: { '1': [], '2': [] } })).lookup('pypi', 'p')).deprecated).toBeNull();
    expect((await createRegistry(pypi({ info: {} })).lookup('pypi', 'p')).deprecated).toBeNull();
  });
  it('provenance is always null for PyPI', async () => {
    const f = await createRegistry(pypi({ info: {}, releases: { '1': [{ yanked: false }] } })).lookup('pypi', 'p');
    expect(f.provenance).toBeNull();
  });
});

// ───────────── Clause 4: parseGitHubRepo ─────────────
describe('clause 4: parseGitHubRepo', () => {
  it.each([
    ['https://github.com/o/r', 'o', 'r'],
    ['http://github.com/o/r', 'o', 'r'],
    ['https://www.github.com/o/r', 'o', 'r'],
    ['git+https://github.com/o/r.git', 'o', 'r'],
    ['git://github.com/o/r.git', 'o', 'r'],
    ['ssh://git@github.com/o/r.git', 'o', 'r'],
    ['git@github.com:o/r.git', 'o', 'r'],
    ['git@github.com:o/r', 'o', 'r'],
    ['github:o/r', 'o', 'r'],
    ['o/r', 'o', 'r'],
    ['https://github.com/o/r.git', 'o', 'r'],
    ['https://github.com/o/r/tree/main/packages/x', 'o', 'r'],
    ['https://github.com/o/r/blob/main/README.md', 'o', 'r'],
    ['https://github.com/o/r#readme', 'o', 'r'],
    ['https://github.com/o/r?tab=readme-ov-file', 'o', 'r'],
    ['https://github.com/o/r.git#main', 'o', 'r'],
    ['git+https://github.com/Some-Org/my.repo.js.git', 'Some-Org', 'my.repo.js'],
    ['  https://github.com/o/r  ', 'o', 'r'],
  ])('%s', (url, owner, name) => {
    expect(parseGitHubRepo(url)).toEqual({ owner, name });
  });
  it.each([
    'https://gitlab.com/o/r',
    'git@gitlab.com:o/r.git',
    'https://bitbucket.org/o/r',
    'https://gist.github.com/o/abc',
    'https://api.github.com/repos/o/r',
    'https://raw.githubusercontent.com/o/r/HEAD/x',
    'https://github.com.evil.example/o/r',
    'https://evil.example/github.com/o/r',
    'https://github.com@evil.example/o/r',
    'https://github.com/o',
    'https://github.com/',
    'https://example.com',
    '',
    'gitlab:o/r',
  ])('%s → null', (url) => {
    expect(parseGitHubRepo(url)).toBeNull();
  });
  it('never throws on non-string input', () => {
    expect(() => parseGitHubRepo(undefined as unknown as string)).not.toThrow();
    expect(() => parseGitHubRepo(null as unknown as string)).not.toThrow();
    expect(() => parseGitHubRepo({} as unknown as string)).not.toThrow();
  });
});

// ───────────── Clause 5: never throws ─────────────
describe('clause 5: never throws', () => {
  const throwingSync: Http = {
    get: () => {
      throw new Error('sync boom');
    },
  };
  const rejecting: Http = { get: () => Promise.reject(new Error('async boom')) };
  const undef: Http = { get: () => Promise.resolve(undefined as unknown as HttpResponse) };
  const badBody: Http = { get: async (url) => ({ status: 200, url, body: undefined as unknown as string, headers: {} }) };
  for (const [label, http] of [
    ['sync throw', throwingSync],
    ['rejection', rejecting],
    ['undefined response', undef],
    ['undefined body', badBody],
  ] as const) {
    for (const eco of ['npm', 'pypi'] as const) {
      for (const name of ['foo-bar', '@s/p']) {
        it(`${label} / ${eco} / ${name} → resolves with status error`, async () => {
          const f = await createRegistry(http).lookup(eco, name);
          expect(f.status).toBe('error');
          expect(f.claimability).toBeNull();
        });
      }
    }
  }
  it('404 then everything throws → claimability null, not claimable', async () => {
    let n = 0;
    const http: Http = {
      get: async (url) => {
        if (n++ === 0) return { status: 404, url, body: '', headers: {} };
        throw new Error('down');
      },
    };
    const f = await createRegistry(http).lookup('npm', 'foo-bar');
    expect(f.status).toBe('not-found');
    expect(f.claimability).toBeNull();
    let m = 0;
    const scoped: Http = {
      get: async (url) => {
        if (m++ === 0) return { status: 404, url, body: '', headers: {} };
        throw new Error('down');
      },
    };
    const g = await createRegistry(scoped).lookup('npm', '@s/p');
    expect(g.claimability).toBeNull();
  });
  it('non-string names resolve (no throw)', async () => {
    const reg = createRegistry(createMapHttp({}));
    await expect(reg.lookup('npm', undefined as unknown as string)).resolves.toBeTruthy();
    await expect(reg.lookup('pypi', 42 as unknown as string)).resolves.toBeTruthy();
  });
});

// ───────────── Done-check (fixtures), full objects ─────────────
describe('done-check with recorded fixtures', () => {
  const misses: string[] = [];
  const reg = createRegistry(createFixtureHttp('fixtures/http', { onMiss: (u) => misses.push(u) }));
  it('all nine cases', async () => {
    const s = await reg.lookup('npm', 'cpa-demo-unclaimed');
    expect([s.status, s.claimability, s.similarTo]).toEqual(['not-found', 'claimable', null]);
    const m = await reg.lookup('npm', 'mcp_remote');
    expect([m.status, m.claimability, m.similarTo]).toEqual(['not-found', 'similar-name-exists', 'mcp-remote']);
    expect((await reg.lookup('npm', '@cpa-demo-unowned/server')).claimability).toBe('claimable');
    expect((await reg.lookup('npm', '@modelcontextprotocol/server-does-not-exist-cpa')).claimability).toBe('scope-owned');
    const r = await reg.lookup('npm', 'mcp-remote');
    expect(r.status).toBe('found');
    expect(r.sourceRepo).toEqual({ owner: 'punkpeye', name: 'mcp-remote' });
    expect((await reg.lookup('npm', '@4da/mcp-server')).provenance).toBe(true);
    expect((await reg.lookup('npm', 'request')).deprecated).toBe(true);
    const w = await reg.lookup('pypi', 'wet');
    expect([w.status, w.claimability]).toEqual(['not-found', 'claimable']);
    expect((await reg.lookup('pypi', 'mcp-server-fetch')).sourceRepo).toEqual({ owner: 'modelcontextprotocol', name: 'servers' });
    expect(misses).toEqual([]);
  });
});

// ───────────── Through the pipeline: CLAIMABLE only with both lookups answered ─────────────
describe('pipeline: CLAIMABLE finding requires positive answers', () => {
  const codes = async (routes: Parameters<typeof createMapHttp>[0], cmd: string) => {
    const res = await checkCommandText(cmd, { http: createMapHttp(routes), now: new Date('2026-12-07T00:00:00Z') });
    return res.commands.flatMap((c) => c.findings.map((f) => f.code));
  };
  it('npx foo-bar with search 503 → UNREGISTERED, not CLAIMABLE', async () => {
    const c = await codes({ [search('foo%20bar')]: { status: 503 } }, 'npx foo-bar');
    expect(c).toContain('UNREGISTERED');
    expect(c).not.toContain('CLAIMABLE');
  });
  it('npx foo-bar with both answered, no hit → CLAIMABLE', async () => {
    const c = await codes({ [search('foo%20bar')]: rows() }, 'npx foo-bar');
    expect(c).toContain('CLAIMABLE');
  });
  it('npx @acme/w with scope 404 "Not found" → not CLAIMABLE', async () => {
    const c = await codes({ [`${NPM}/-/org/acme/package`]: { status: 404, body: '{"error":"Not found"}' } }, 'npx @acme/w');
    expect(c).not.toContain('CLAIMABLE');
  });
  it('npx foo-bar with registry 503 → no CLAIMABLE / UNREGISTERED', async () => {
    const c = await codes({ [`${NPM}/foo-bar`]: { status: 503 } }, 'npx foo-bar');
    expect(c).not.toContain('CLAIMABLE');
    expect(c).not.toContain('UNREGISTERED');
  });
  it('uvx wet (PyPI 404) → CLAIMABLE', async () => {
    const c = await codes({}, 'uvx wet');
    expect(c).toContain('CLAIMABLE');
  });
});
