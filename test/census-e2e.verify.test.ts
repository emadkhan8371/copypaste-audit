// Verifier tests (slice G). Real pipeline (map Http, offline) → raw results → real publish (real gradeList)
// → real site build (real renderBadge/renderBadgeEndpoint). Then every output byte is searched for every
// withheld name in every form, and summary.json is checked against the PREREG M1–M7 numerators/denominators.
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMapHttp } from '../src/http.js';
import { audit } from '../src/pipeline.js';
import { gradeList } from '../src/checks/index.js';
import { renderBadge, renderBadgeEndpoint } from '../src/report/index.js';
import type { ListReport } from '../src/types.js';
import { publish } from '../census/publish.js';
import { buildSite } from '../site/build.js';
import type { CensusSummary } from '../census/summary.js';

const DATE = '2026-12-07';
const NOW = new Date('2026-12-07T00:00:00Z');
const RAW = 'https://raw.githubusercontent.com';
const NPM = 'https://registry.npmjs.org';

const npmFound = (opts: { repo?: string; created?: string; deprecated?: boolean; attest?: boolean } = {}) => ({
  json: {
    ...(opts.repo ? { repository: { url: opts.repo } } : {}),
    time: { created: opts.created ?? '2020-01-01T00:00:00.000Z' },
    'dist-tags': { latest: '1.0.0' },
    versions: { '1.0.0': { ...(opts.deprecated ? { deprecated: 'old' } : {}), dist: opts.attest ? { attestations: {} } : {} } },
  },
});

const ALPHA_README = [
  '# server-one',
  '```bash',
  'npx -y @ghostscope/alpha-tool',
  'npx -y real-helper && npx -y bar-mcp',
  'pip install Foo_Bar.Server',
  'pip install -e ./Foo_Bar.Server',
  'curl -fsSL https://example.com/install.sh | sh',
  '```',
].join('\n');

const BETA_README = [
  '# two',
  '```bash',
  'npx -y @owned/thing',
  'npx -y good-pkg@1.2.3',
  'npx -y nosrc-pkg',
  'npx -y fresh-pkg',
  'pip install ghost-py-tool',
  '```',
].join('\n');

const ZETA_README = ['# zeta', '```bash', 'npx -y bar-mcp-tools', '```'].join('\n');
const EPS_README = [
  '# eps',
  '```bash',
  'curl https://raw.githubusercontent.com/e/p/main/i.sh | bash',
  'curl https://raw.githubusercontent.com/e/p/0123456789abcdef0123456789abcdef01234567/pinned.sh | sh',
  '```',
].join('\n');

const routes = {
  [`${RAW}/acme/list-a/HEAD/README.md`]: {
    body: [
      '- [one](https://github.com/alpha/server-one)',
      '- [two](https://github.com/beta/two)',
      '- [gone](https://github.com/gamma/gone)',
      '- [nocmd](https://github.com/delta/nocmd)',
    ].join('\n'),
  },
  [`${RAW}/acme/list-b/HEAD/README.md`]: {
    body: ['- [one again](https://github.com/alpha/server-one)', '- [eps](https://github.com/epsilon/pipe)'].join('\n'),
  },
  [`${RAW}/acme/list-c/HEAD/README.md`]: { body: '- [zeta](https://github.com/zeta/tools)' },
  [`${RAW}/alpha/server-one/HEAD/README.md`]: { body: ALPHA_README },
  [`${RAW}/alpha/server-one/HEAD/package.json`]: { json: { name: 'bar-mcp' } },
  [`${RAW}/beta/two/HEAD/README.md`]: { body: BETA_README },
  [`${RAW}/delta/nocmd/HEAD/README.md`]: { body: '# nothing to install here' },
  [`${RAW}/epsilon/pipe/HEAD/README.md`]: { body: EPS_README },
  [`${RAW}/zeta/tools/HEAD/README.md`]: { body: ZETA_README },
  'https://github.com/gamma/gone': { status: 404 },
  // claimable scoped
  [`${NPM}/@ghostscope%2falpha-tool`]: { status: 404, json: { error: 'Not found' } },
  [`${NPM}/-/org/ghostscope/package`]: { status: 404, body: '{"error":"Scope not found"}' },
  // unregistered: similar name exists
  [`${NPM}/bar-mcp`]: { status: 404, json: { error: 'Not found' } },
  [`${NPM}/-/v1/search?text=bar%20mcp&size=20`]: { json: { objects: [{ package: { name: 'barmcp' } }] } },
  [`${NPM}/barmcp`]: npmFound({ repo: 'https://github.com/someone/barmcp' }),
  // unregistered: scope owned
  [`${NPM}/@owned%2fthing`]: { status: 404, json: { error: 'Not found' } },
  [`${NPM}/-/org/owned/package`]: { json: { thing: 'write' } },
  // pypi claimable
  'https://pypi.org/pypi/foo-bar-server/json': { status: 404, body: 'Not Found' },
  'https://pypi.org/pypi/ghost-py-tool/json': { status: 404, body: 'Not Found' },
  // registered
  [`${NPM}/real-helper`]: npmFound({ repo: 'https://github.com/x/real-helper', attest: true }),
  [`${NPM}/good-pkg`]: npmFound({ repo: 'https://github.com/beta/two' }),
  [`${NPM}/nosrc-pkg`]: npmFound({ deprecated: true }),
  [`${NPM}/fresh-pkg`]: npmFound({ repo: 'https://github.com/y/fresh', created: '2026-12-01T00:00:00.000Z' }),
  [`${NPM}/bar-mcp-tools`]: npmFound({ repo: 'https://github.com/zeta/tools', attest: true }),
};

const LISTS = [
  { slug: 'list-a', input: 'acme/list-a', title: 'acme/list-a' },
  { slug: 'list-b', input: 'acme/list-b', title: 'acme/list-b' },
  { slug: 'list-c', input: 'acme/list-c', title: 'acme/list-c' },
];

let root: string;
let raw: ListReport[];
let summary: CensusSummary;
let outputs: { file: string; text: string }[];

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'census-verify-'));
  const http = createMapHttp(routes);
  raw = [];
  await mkdir(join(root, 'raw', DATE), { recursive: true });
  for (const l of LISTS) {
    const report = await audit(l.input, { http, now: NOW, concurrency: 8 });
    raw.push(report);
    await writeFile(join(root, 'raw', DATE, `${l.slug}.json`), JSON.stringify(report, null, 2));
  }
  const res = await publish({
    rawDir: join(root, 'raw'),
    outDir: join(root, 'results'),
    date: DATE,
    reveal: false,
    lists: LISTS,
    gradeList,
    log: () => {},
  });
  summary = res.summary;
  await buildSite({ resultsDir: join(root, 'results'), date: DATE, outDir: join(root, 'dist'), renderBadge, renderBadgeEndpoint, log: () => {} });
  const files = [...(await walk(join(root, 'results'))), ...(await walk(join(root, 'dist')))];
  outputs = await Promise.all(files.map(async (file) => ({ file, text: await readFile(file, 'latin1') })));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const sepVariants = (name: string) => {
  const parts = name.split(/[-_.]+/);
  return ['-', '_', '.', ''].map((s) => parts.join(s));
};

function forms(name: string): string[] {
  const out = new Set<string>();
  for (const v of sepVariants(name)) {
    for (const c of [v, v.toLowerCase(), v.toUpperCase()]) {
      out.add(c);
      out.add(encodeURIComponent(c));
      out.add(encodeURIComponent(c).replace(/%2F/g, '%2f'));
      out.add(c.replace(/\//g, '%2f'));
      out.add(c.replace(/\//g, '&#x2F;'));
      out.add(c.replace(/\//g, '&#47;'));
      out.add(c.replace(/@/g, '&#64;'));
      out.add(c.replace(/\//g, '\\/'));
    }
  }
  return [...out].filter((f) => /[a-z0-9]/i.test(f));
}

function hits(needle: string, allowed: string[] = []): string[] {
  const n = needle.toLowerCase();
  const mask = (text: string) => allowed.reduce((t, a) => t.split(a.toLowerCase()).join(''), text.toLowerCase());
  return outputs.filter((o) => mask(o.text).includes(n)).map((o) => o.file.slice(root.length));
}

// Builder adaptation (repair-census, G1 ruling): `bar-mcp-tools` is a REGISTERED package whose name contains
// the withheld `bar-mcp`. The G1 ruling publishes it intact (and the "published intact" test below requires
// it), so the substring search for `bar-mcp` would always hit it. Only that exact registered name is masked
// before searching; every other byte is still searched for every form of `bar-mcp`.
const PUBLISHED_REGISTERED_NAMES: Record<string, string[]> = { 'bar-mcp': ['bar-mcp-tools'] };

describe('fixture sanity (the real pipeline produced the findings the leak test depends on)', () => {
  it('has the expected withheld commands', () => {
    const codes = Object.fromEntries(
      raw.flatMap((r) => r.repos.flatMap((rp) => rp.commands.map((c) => [c.command.name, c.findings.map((f) => f.code).sort().join(',')]))),
    );
    expect(codes['@ghostscope/alpha-tool']).toContain('CLAIMABLE');
    expect(codes['bar-mcp']).toContain('UNREGISTERED');
    expect(codes['@owned/thing']).toContain('UNREGISTERED');
    expect(codes['Foo_Bar.Server']).toContain('CLAIMABLE');
    expect(codes['bar-mcp-tools']).not.toContain('UNREGISTERED');
    expect(outputs.some((o) => o.file.endsWith('index.html'))).toBe(true);
    expect(outputs.length).toBeGreaterThan(8);
  });
});

describe('redaction: no withheld name in any output byte, any form', () => {
  const WITHHELD_NAMES = ['@ghostscope/alpha-tool', 'bar-mcp', '@owned/thing', 'Foo_Bar.Server', 'foo-bar-server', 'ghost-py-tool'];
  for (const name of WITHHELD_NAMES) {
    it(`full name ${name} (case, separators, URL-encoded, HTML-escaped) appears nowhere`, () => {
      const found = forms(name)
        .filter((f) => f.replace(/[^a-z0-9]/gi, '').length >= 4)
        // the separator-stripped form of bar-mcp is checked separately below
        .filter((f) => !(name === 'bar-mcp' && f.toLowerCase() === 'barmcp'))
        .flatMap((f) => hits(f, PUBLISHED_REGISTERED_NAMES[name] ?? []).map((h) => `${f} in ${h}`));
      expect(found).toEqual([]);
    });
  }

  it('the unowned scope of a CLAIMABLE scoped name is not published (it is what an attacker registers)', () => {
    expect(hits('@ghostscope')).toEqual([]);
    expect(hits('ghostscope')).toEqual([]);
  });

  it('the owned scope of an UNREGISTERED scoped name is not published either', () => {
    expect(hits('@owned')).toEqual([]);
  });

  it('the separator-stripped form of a withheld name (npm similarTo collision) is not published', () => {
    expect(hits('barmcp')).toEqual([]);
  });
});

describe('redaction does not corrupt data that is not withheld', () => {
  it('a registered package whose name contains a withheld name is published intact', async () => {
    const pub = JSON.parse(await readFile(join(root, 'results', DATE, 'list-c.json'), 'utf8')) as ListReport;
    expect(pub.repos[0]!.commands.map((c) => c.command.name)).toEqual(['bar-mcp-tools']);
  });

  it('the site does not show a registered package as partly withheld', async () => {
    const html = await readFile(join(root, 'dist', 'index.html'), 'utf8');
    expect(html).not.toContain('[withheld until disclosure]-tools');
  });
});

// ─── PREREG M1–M7 (aggregate, repos deduped across lists) ───
// Oracle computed from the raw reports using the PREREG definitions, independent of census/summary.ts.
function prereg() {
  const seen = new Map<string, ListReport['repos'][number]>();
  for (const r of raw) for (const rp of r.repos) {
    const k = `${rp.repo.ref.owner}/${rp.repo.ref.name}`.toLowerCase();
    if (!seen.has(k)) seen.set(k, rp);
  }
  const repos = [...seen.values()];
  const cmds = repos.flatMap((r) => r.commands);
  const has = (c: (typeof cmds)[number], code: string) => c.findings.some((f) => f.code === code);
  const registered = cmds.filter((c) => c.package?.status === 'found');
  const withCmds = repos.filter((r) => r.commands.length > 0);
  const withReadme = repos.filter((r) => r.repo.readmePath !== null);
  const pipes = repos.flatMap((r) => r.pipeToShell);
  return {
    M1: [cmds.filter((c) => has(c, 'CLAIMABLE')).length, cmds.length],
    M1b: [withCmds.filter((r) => r.commands.some((c) => has(c, 'CLAIMABLE'))).length, withCmds.length],
    M2: [cmds.filter((c) => has(c, 'UNREGISTERED')).length, cmds.length],
    M3: [cmds.filter((c) => has(c, 'UNPINNED')).length, cmds.length],
    M4: [withReadme.filter((r) => r.findings.some((f) => f.code === 'PIPE_TO_SHELL')).length, withReadme.length],
    M4b: [pipes.filter((p) => p.mutable).length, pipes.length],
    // No token in the fixture: canonical names are unknown on both sides, so M5's denominator is 0.
    M5: [0, 0],
    M6: [
      registered.filter((c) => (c.role === 'own' || c.role === 'unknown') && has(c, 'NO_SOURCE_LINK')).length,
      registered.filter((c) => c.role === 'own' || c.role === 'unknown').length,
    ],
    M7dep: [registered.filter((c) => has(c, 'DEPRECATED')).length, registered.length],
    M7new: [registered.filter((c) => has(c, 'NEW_PACKAGE')).length, registered.length],
  } as Record<string, [number, number]>;
}

/** Every {numerator, denominator} pair the summary publishes for the aggregate, whatever the key names. */
function publishedPairs(node: unknown, out: [number, number][] = []): [number, number][] {
  if (node && typeof node === 'object') {
    const o = node as Record<string, unknown>;
    if (typeof o.n === 'number') for (const k of ['affected', 'count', 'numerator']) if (typeof o[k] === 'number') out.push([o[k] as number, o.n]);
    for (const v of Object.values(o)) publishedPairs(v, out);
  }
  return out;
}

describe('summary.json can report every PREREG metric with its exact numerator and denominator', () => {
  for (const id of ['M1', 'M1b', 'M2', 'M3', 'M4', 'M4b', 'M5', 'M6', 'M7dep', 'M7new']) {
    it(`${id}`, () => {
      const want = prereg()[id]!;
      const pairs = publishedPairs(summary.aggregate.stats).map((p) => p.join('/'));
      expect(pairs, `expected ${want.join('/')} (${id}) among published pairs`).toContain(want.join('/'));
    });
  }

  it('fixture makes each metric pair distinct (M1 != M2, M4b not all-mutable)', () => {
    const m = prereg();
    expect(m.M1!.join('/')).not.toBe(m.M2!.join('/'));
    expect(m.M4b![0]).toBeLessThan(m.M4b![1]);
    expect(m.M4b![0]).toBeGreaterThan(0);
  });

  it('per list too: list-a publishes M4 (repos with README) and M6/M7 (registered commands) pairs', () => {
    const a = raw[0]!;
    const withReadme = a.repos.filter((r) => r.repo.readmePath !== null);
    const pipeRepos = withReadme.filter((r) => r.findings.some((f) => f.code === 'PIPE_TO_SHELL')).length;
    const registered = a.repos.flatMap((r) => r.commands).filter((c) => c.package?.status === 'found').length;
    const pairs = publishedPairs(summary.lists[0]!.stats).map((p) => p[1]);
    expect(pairs, 'M4 denominator').toContain(withReadme.length);
    expect(pairs, 'M6/M7 denominator').toContain(registered);
    expect(pipeRepos).toBeGreaterThan(0);
  });

  it('M1c distinct claimable (ecosystem, name) is published', () => {
    const json = JSON.stringify(summary.aggregate);
    expect(json.toLowerCase()).toMatch(/claimable[a-z]*(packages|names)|uniqueclaimable/);
  });

  it('the fixture separates the denominators (so the metric tests above can fail)', () => {
    const m = prereg();
    expect(m.M4![1]).not.toBe(summary.aggregate.stats.reposLinked);
    expect(m.M6![1]).not.toBe(summary.aggregate.stats.commands);
    expect(m.M7dep![1]).not.toBe(summary.aggregate.stats.commands);
    expect(m.M6![0]).toBeGreaterThan(0);
    expect(m.M7dep![0]).toBeGreaterThan(0);
    expect(m.M7new![0]).toBeGreaterThan(0);
  });
});

describe('site headline: every number has n, date and a link to the JSON it came from (PREREG gate 3 / G4)', () => {
  it('each headline item links the JSON', async () => {
    const html = await readFile(join(root, 'dist', 'index.html'), 'utf8');
    const items = html.split('<ul class="headline">')[1]!.split('</ul>')[0]!.match(/<li>[\s\S]*?<\/li>/g)!;
    expect(items.length).toBeGreaterThan(0);
    for (const li of items) {
      expect(li).toMatch(/n = /);
      expect(li).toContain(DATE);
      expect(li).toMatch(/href="data\/summary\.json/);
    }
  });

  it('identity-mismatch headline does not claim 0.0% of all commands when no canonical names are known (M5 n = 0)', async () => {
    const html = await readFile(join(root, 'dist', 'index.html'), 'utf8');
    const li = html.match(/<li>[^\n]*source is a different repo[^\n]*<\/li>/)![0];
    expect(li).not.toMatch(/<strong>0\.0%<\/strong>/);
  });

  it('pipe-to-shell headline is a share of repos with a README (M4), not of all linked repos', async () => {
    const html = await readFile(join(root, 'dist', 'index.html'), 'utf8');
    const [num, den] = prereg().M4!;
    const li = html.match(/<li>[^\n]*pipe a downloaded script[^\n]*<\/li>/)![0];
    expect(li).toContain(`n = ${den} repos`);
    expect(li).toContain(`${((num / den) * 100).toFixed(1)}%`);
  });
});

describe('site build and badges with the real renderers', () => {
  it('writes a badge pair per list whose grade matches the summary', async () => {
    for (const l of summary.lists) {
      const ep = JSON.parse(await readFile(join(root, 'dist', 'badges', `${l.slug}.json`), 'utf8'));
      expect(ep.message).toBe(l.grade);
      const svg = await readFile(join(root, 'dist', 'badges', `${l.slug}.svg`), 'utf8');
      expect(svg).toContain(`>${l.grade}<`);
    }
  });

  it('no external resource loads: no src=, <link>, @import, url(http) in index.html', async () => {
    const html = await readFile(join(root, 'dist', 'index.html'), 'utf8');
    expect(html).not.toMatch(/\ssrc=|<link\b|@import|url\(\s*['"]?https?:/i);
    const nonAnchor = html.replace(/<a [^>]*href="[^"]*"/g, '').match(/https?:\/\/[^\s"<]+/g) ?? [];
    expect(nonAnchor).toEqual([]);
  });

  it('every in-page and data link resolves to a built file or anchor', async () => {
    const html = await readFile(join(root, 'dist', 'index.html'), 'utf8');
    const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    for (const m of html.matchAll(/href="([^"]+)"/g)) {
      const href = m[1]!;
      if (href.startsWith('#')) expect(ids.has(href.slice(1)), href).toBe(true);
      else if (!/^https?:/.test(href)) expect((await stat(join(root, 'dist', href))).isFile(), href).toBe(true);
    }
  });

  it('aggregate dedupes the repo linked from two lists', () => {
    expect(summary.aggregate.stats.reposLinked).toBe(6);
    expect(summary.lists.reduce((a, l) => a + l.stats.reposLinked, 0)).toBe(7);
  });
});


describe('redaction scope: only name-bearing text is scrubbed, never structural fields', () => {
  it('a withheld name equal to an enum value ("fence") does not rewrite occurrence.context of other commands', async () => {
    const { redactReport } = await import('../census/redact.js');
    // Builder adaptation: every repo with commands in list-a carries a withheld command, so it
    // is withheld whole and publishes no occurrences. The published repos with occurrences are in list-b
    // (epsilon/pipe: pipe-to-shell) and list-c (zeta/tools: bar-mcp-tools).
    const pubs = [redactReport(raw[1]!, ['fence']), redactReport(raw[2]!, ['fence'])];
    const contexts = pubs.flatMap((pub) =>
      pub.repos.flatMap((r) => [
        ...r.commands.flatMap((c) => ('command' in c ? c.command.occurrences.map((o) => o.context) : [])),
        ...r.pipeToShell.flatMap((p) => p.occurrences.map((o) => o.context)),
      ]),
    );
    expect(contexts.length).toBeGreaterThanOrEqual(3);
    expect(contexts.every((c) => c === 'fence')).toBe(true);
  });

  it('a withheld name inside a source URL of an unrelated registered package does not rewrite it', async () => {
    const { redactReport } = await import('../census/redact.js');
    // Builder adaptation: a withheld name in the repo's own name now withholds the whole repo,
    // so the source URL must name a withheld name the published repo (zeta/tools) does not. Here bar-mcp-tools'
    // source link is pointed at zeta/bar-mcp. The URL is withheld WHOLE (never partly rewritten) because it
    // names a withheld package, and it is intact when no withheld name is in it.
    const report = structuredClone(raw[2]!);
    const cmd = report.repos[0]!.commands[0]!;
    cmd.package!.sourceUrl = 'https://github.com/zeta/bar-mcp';
    cmd.package!.sourceRepo = { owner: 'zeta', name: 'bar-mcp' };
    const pub = redactReport(report, ['bar-mcp']);
    expect(pub.repos[0]!.repo).toMatchObject({ ref: { owner: 'zeta', name: 'tools' } });
    const c = pub.repos[0]!.commands[0]!;
    if (!('package' in c)) throw new Error('bar-mcp-tools is registered, in a published repo, so not withheld');
    expect(c.command.name).toBe('bar-mcp-tools');
    expect([c.package!.sourceUrl, c.package!.sourceRepo]).toEqual(['[withheld until disclosure]', null]);
    const intact = redactReport(raw[2]!, ['fence', 'bar-mcp']).repos[0]!.commands[0]!;
    if (!('package' in intact)) throw new Error('bar-mcp-tools is registered, so not withheld');
    expect(intact.package!.sourceUrl).toBe('https://github.com/zeta/tools');
    expect(intact.package!.sourceRepo).toEqual({ owner: 'zeta', name: 'tools' });
  });
});

describe('G1 allowlist construction (added by the repair builder)', () => {
  it('a withheld command is published as exactly { withheld, ecosystem, role, codes }', async () => {
    const pub = JSON.parse(await readFile(join(root, 'results', DATE, 'list-a.json'), 'utf8')) as {
      repos: { commands: Record<string, unknown>[] }[];
    };
    const all = pub.repos.flatMap((r) => r.commands);
    // Rule: both repos with commands in list-a carry a withheld command, so EVERY command in them is the
    // stub: the 5 withheld ones (@ghostscope/alpha-tool, bar-mcp, Foo_Bar.Server, @owned/thing, ghost-py-tool)
    // and the 4 registered siblings (real-helper, good-pkg, nosrc-pkg, fresh-pkg).
    expect(all).toHaveLength(9);
    for (const c of all) expect(Object.keys(c).sort()).toEqual(['codes', 'ecosystem', 'role', 'withheld']);
    const withCode = all.filter((c) => (c.codes as string[]).some((x) => x === 'CLAIMABLE' || x === 'UNREGISTERED'));
    expect(withCode).toHaveLength(5);
  });

  it('a registered sibling package of a withheld repo appears in no output byte, nor do its registry facts', () => {
    // real-helper sits in alpha/server-one; good-pkg, nosrc-pkg, fresh-pkg in beta/two. All are registered.
    for (const name of ['real-helper', 'good-pkg', 'nosrc-pkg', 'fresh-pkg']) {
      const found = forms(name).flatMap((f) => hits(f).map((h) => `${f} in ${h}`));
      expect(found, name).toEqual([]);
    }
    // Their source links (x/real-helper, y/fresh) are not published either.
    expect(hits('github.com/x/')).toEqual([]);
    expect(hits('github.com/y/')).toEqual([]);
  });

  it('a repo whose name contains a withheld name is published as "withheld repo #n", with the same n in every list', async () => {
    const { redactReport, withheldRepoNumbers } = await import('../census/redact.js');
    // Rule: a repo with a withheld command (alpha/server-one, beta/two) is withheld whatever its name.
    // epsilon/pipe has no withheld command, so only its name can withhold it.
    const names = ['epsilon'];
    const numbers = withheldRepoNumbers(raw, names);
    const a = redactReport(raw[0]!, names, numbers);
    const b = redactReport(raw[1]!, names, numbers);
    const c = redactReport(raw[2]!, names, numbers);
    const text = JSON.stringify([a, b, c]).toLowerCase();
    for (const gone of ['server-one', 'serverone', 'beta/two', '"two"', 'epsilon']) expect(text).not.toContain(gone);
    expect(a.repos[0]!.repo).toMatchObject({ withheld: true, label: 'withheld repo #1' });
    expect(a.repos[1]!.repo).toMatchObject({ withheld: true, label: 'withheld repo #2' });
    expect(b.repos[0]!.repo).toMatchObject({ withheld: true, label: 'withheld repo #1' });
    expect(b.repos[1]!.repo).toMatchObject({ withheld: true, label: 'withheld repo #3' });
    // Repos with no withheld command and no name hit keep their identity.
    expect(a.repos[2]!.repo).toMatchObject({ ref: { owner: 'gamma', name: 'gone' } });
    expect(c.repos[0]!.repo).toMatchObject({ ref: { owner: 'zeta', name: 'tools' } });
  });

  it('the site gives no README line link into a repo with a withheld command; other repos keep theirs', async () => {
    const html = await readFile(join(root, 'dist', 'index.html'), 'utf8');
    // Rule: alpha/server-one and beta/two carry withheld commands, so they are withheld repos:
    // no name, no repo link, no line link (not even for the pipe-to-shell on alpha/server-one line 7).
    expect(html).toContain('withheld repo #1');
    // ...and their names appear in no output byte (JSON included: e.g. good-pkg's source link is beta/two).
    for (const name of ['server-one', 'server_one', 'serverone', 'beta/two', 'beta%2ftwo']) expect(hits(name), name).toEqual([]);
    // epsilon/pipe has no withheld command: its pipe-to-shell lines (3, 4) stay linked.
    expect(html).toContain('href="https://github.com/epsilon/pipe"');
    expect(html).toContain('epsilon/pipe/blob/HEAD/README.md#L3"');
  });
});

describe('published counts agree with each other', () => {
  it('reposFetched in summary.json equals ListReport.summary.reposFetched in the same list JSON', () => {
    for (const [i, l] of summary.lists.entries()) expect(l.stats.reposFetched, l.slug).toBe(raw[i]!.summary.reposFetched);
  });
});
