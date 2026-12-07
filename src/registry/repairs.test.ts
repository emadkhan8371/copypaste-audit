// Builder tests for the registry repairs (REPAIRS.md Verifier B: R1–R5, O1–O3; DEFINITIONS.md D6).
import { describe, expect, it } from 'vitest';
import { createMapHttp } from '../http.js';
import { createRegistry } from './index.js';
import { STDLIB_MODULE_NAMES } from './stdlib.js';

const NPM = 'https://registry.npmjs.org';
const search = (q: string) => `${NPM}/-/v1/search?text=${q}&size=20`;
const rows = (...names: string[]) => ({ json: { objects: names.map((name) => ({ package: { name } })) } });

describe('R1: a search row equal to the 404 name is a hit', () => {
  it('same spelling → similar-name-exists with that row', async () => {
    const f = await createRegistry(createMapHttp({ [search('ghost%20pkg')]: rows('ghost-pkg') })).lookup('npm', 'ghost-pkg');
    expect(f.claimability).toBe('similar-name-exists');
    expect(f.similarTo).toBe('ghost-pkg');
  });
  it('case variant (legacy CSSselect) → similar-name-exists', async () => {
    const f = await createRegistry(createMapHttp({ [search('cssselect')]: rows('CSSselect') })).lookup('npm', 'cssselect');
    expect(f.claimability).toBe('similar-name-exists');
    expect(f.similarTo).toBe('CSSselect');
  });
});

describe('R2: validity per spelling, independent of call order', () => {
  const routes = { [search('foo')]: rows() };
  it('foo then Foo', async () => {
    const reg = createRegistry(createMapHttp(routes));
    expect((await reg.lookup('npm', 'foo')).claimability).toBe('claimable');
    expect((await reg.lookup('npm', 'Foo')).claimability).toBe('invalid-name');
  });
  it('Foo then foo', async () => {
    const reg = createRegistry(createMapHttp(routes));
    expect((await reg.lookup('npm', 'Foo')).claimability).toBe('invalid-name');
    expect((await reg.lookup('npm', 'foo')).claimability).toBe('claimable');
  });
  it('concurrent spellings each get their own verdict', async () => {
    const reg = createRegistry(createMapHttp(routes));
    const [a, b] = await Promise.all([reg.lookup('npm', 'Foo'), reg.lookup('npm', 'foo')]);
    expect(a.claimability).toBe('invalid-name');
    expect(a.name).toBe('Foo');
    expect(b.claimability).toBe('claimable');
    expect(b.name).toBe('foo');
  });
  it('PyPI: an invalid spelling does not leak into a valid one', async () => {
    const reg = createRegistry(createMapHttp({}));
    const [bad, good] = await Promise.all([reg.lookup('pypi', 'foo-'), reg.lookup('pypi', 'foo')]);
    expect(bad.claimability).toBe('invalid-name');
    expect(good.claimability).toBe('claimable');
  });
});

describe('R3: Node core module names are invalid for new npm packages', () => {
  for (const name of ['fs', 'http2', 'child_process', 'worker_threads']) {
    it(`${name} → invalid-name, no search`, async () => {
      const http = createMapHttp({});
      const f = await createRegistry(http).lookup('npm', name);
      expect(f.status).toBe('not-found');
      expect(f.claimability).toBe('invalid-name');
      expect(http.calls.some((c) => c.includes('/-/v1/search'))).toBe(false);
    });
  }
  it('a core name as a scoped package part is not invalid for that reason', async () => {
    const f = await createRegistry(createMapHttp({ [`${NPM}/-/org/acme/package`]: { status: 404, body: '{"error":"Scope not found"}' } })).lookup(
      'npm',
      '@acme/fs',
    );
    expect(f.claimability).toBe('claimable');
  });
});

describe('R4: scoped validity before the scope lookup', () => {
  for (const name of ['@Acme/widget', '@acme/Widget', '@acme/.widget', '@acme/_widget', '@acme/wid get', '@acme/wid(get)', '@ac me/widget', '@acme/a/b']) {
    it(`${name} → invalid-name, no scope lookup`, async () => {
      const http = createMapHttp({ [`${NPM}/-/org/acme/package`]: { status: 404, body: '{"error":"Scope not found"}' } });
      const f = await createRegistry(http).lookup('npm', name);
      expect(f.status).toBe('not-found');
      expect(f.claimability).toBe('invalid-name');
      expect(http.calls.some((c) => c.includes('/-/org/'))).toBe(false);
    });
  }
  it('over 214 chars → invalid-name', async () => {
    const f = await createRegistry(createMapHttp({})).lookup('npm', `@acme/${'a'.repeat(209)}`);
    expect(f.claimability).toBe('invalid-name');
  });
});

describe('R5: latest version missing from versions', () => {
  it('deprecated and provenance stay null', async () => {
    const f = await createRegistry(createMapHttp({ [`${NPM}/a`]: { json: { 'dist-tags': { latest: '2.0.0' }, versions: { '1.0.0': { deprecated: 'x' } } } } })).lookup(
      'npm',
      'a',
    );
    expect(f.status).toBe('found');
    expect(f.latestVersion).toBe('2.0.0');
    expect(f.deprecated).toBeNull();
    expect(f.provenance).toBeNull();
  });
});

describe('O1: PyPI standard-library names are invalid', () => {
  it('the list is CPython 3.13 (spot checks)', () => {
    expect(STDLIB_MODULE_NAMES).toContain('sqlite3');
    expect(STDLIB_MODULE_NAMES).toContain('_pyrepl');
    expect(STDLIB_MODULE_NAMES).not.toContain('telnetlib');
    expect(STDLIB_MODULE_NAMES).not.toContain('annotationlib');
  });
  for (const name of ['sqlite3', 'asyncio', 'Tkinter', 'zoneinfo', 'xml']) {
    it(`${name} → invalid-name`, async () => {
      const f = await createRegistry(createMapHttp({})).lookup('pypi', name);
      expect(f.status).toBe('not-found');
      expect(f.claimability).toBe('invalid-name');
    });
  }
  it('a non-stdlib name stays claimable', async () => {
    expect((await createRegistry(createMapHttp({})).lookup('pypi', 'sqlite4')).claimability).toBe('claimable');
  });
});

describe('O2/O3: npm names as written', () => {
  const doc = { json: { name: 'CSSselect', 'dist-tags': { latest: '0.7.0' }, versions: { '0.7.0': { dist: {} } } } };
  it('legacy uppercase package: lowercase 404, as-written 200 → found', async () => {
    const http = createMapHttp({ [`${NPM}/CSSselect`]: doc });
    const f = await createRegistry(http).lookup('npm', 'CSSselect');
    expect(f.status).toBe('found');
    expect(f.name).toBe('CSSselect');
    expect(f.latestVersion).toBe('0.7.0');
    expect(http.calls).toEqual([`GET ${NPM}/cssselect`, `GET ${NPM}/CSSselect`]);
  });
  it('as-written lookup failing → error, never not-found', async () => {
    const f = await createRegistry(createMapHttp({ [`${NPM}/CSSselect`]: { status: 503 } })).lookup('npm', 'CSSselect');
    expect(f.status).toBe('error');
    expect(f.claimability).toBeNull();
  });
  it('lowercase found → the uppercase spelling shares it with no extra GET', async () => {
    const http = createMapHttp({ [`${NPM}/foo`]: { json: { name: 'foo' } } });
    const reg = createRegistry(http);
    const a = await reg.lookup('npm', 'Foo');
    expect(a.status).toBe('found');
    expect(await reg.lookup('npm', 'foo')).toBe(a);
    expect(http.calls).toEqual([`GET ${NPM}/foo`]);
  });
  it('the CSSselect spelling and the cssselect spelling get different answers, whatever the order', async () => {
    const routes = { [`${NPM}/CSSselect`]: doc, [search('cssselect')]: rows('CSSselect') };
    for (const order of [
      ['cssselect', 'CSSselect'],
      ['CSSselect', 'cssselect'],
    ]) {
      const reg = createRegistry(createMapHttp(routes));
      const out = new Map<string, Awaited<ReturnType<typeof reg.lookup>>>();
      for (const n of order) out.set(n, await reg.lookup('npm', n));
      expect(out.get('CSSselect')!.status).toBe('found');
      expect(out.get('cssselect')!.status).toBe('not-found');
      expect(out.get('cssselect')!.claimability).toBe('similar-name-exists');
    }
  });
});
