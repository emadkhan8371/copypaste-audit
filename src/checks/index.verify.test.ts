// Verifier tests for slice D (checks). Derived from specs/checks.md + DEFINITIONS.md D8–D10.
import { describe, expect, it } from 'vitest';
import { FINDING_CODES, SEVERITY } from '../types.js';
import type {
  CheckContext,
  CommandReport,
  ExtractedCommand,
  Finding,
  FindingCode,
  Grade,
  PackageFacts,
  PipeToShell,
  RepoFacts,
  RepoReport,
  RepoRef,
} from '../types.js';
import { HELPERS } from './helpers.js';
import { checkCommand, checkPipe, checkRepo, gradeList, gradeRepo, isOwnByManifest, summarize } from './index.js';

const NOW = new Date('2026-12-07T12:00:00.000Z');
const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const R = (owner: string, name: string): RepoRef => ({ owner, name });

function cmd(over: Partial<ExtractedCommand> = {}): ExtractedCommand {
  return {
    kind: 'registry',
    ecosystem: 'npm',
    name: 'srv',
    normalizedName: 'srv',
    version: null,
    pinned: false,
    runner: 'npx',
    occurrences: [
      { line: 3, text: 'npx srv', context: 'fence' },
      { line: 40, text: 'npx srv', context: 'inline' },
    ],
    ...over,
  };
}

function pkg(over: Partial<PackageFacts> = {}): PackageFacts {
  return {
    ecosystem: 'npm',
    name: 'srv',
    normalizedName: 'srv',
    status: 'found',
    claimability: null,
    similarTo: null,
    sourceUrl: 'https://github.com/acme/srv',
    sourceRepo: R('acme', 'srv'),
    createdAt: ago(1000 * DAY),
    latestVersion: '1.0.0',
    deprecated: false,
    provenance: true,
    ...over,
  };
}

function repo(over: Partial<RepoFacts> = {}): RepoFacts {
  return {
    ref: R('acme', 'srv'),
    canonical: R('acme', 'srv'),
    status: 'ok',
    readme: '#',
    readmePath: 'README.md',
    manifestNames: [{ ecosystem: 'npm', name: 'srv' }],
    archived: false,
    isFork: false,
    parent: null,
    pushedAt: null,
    ...over,
  };
}

const ctx = (src: RepoRef | null = R('acme', 'srv')): CheckContext => ({ now: NOW, sourceRepoCanonical: src });
const codes = (r: CommandReport) => r.findings.map((f) => f.code).sort();
const has = (r: CommandReport, c: FindingCode) => r.findings.some((f) => f.code === c);

// ─────────────── D9 "unknown never produces a finding": combinatorial sweep ───────────────

describe('D9 unknown sweep: no finding rests on a null fact', () => {
  // For each fact that gates a finding, null it in an otherwise firing setup and require the finding to vanish.
  const elsewhere = R('evil', 'other');
  const base = () => ({
    c: cmd({ pinned: true, version: '1.0.0' }),
    p: pkg({ sourceRepo: R('evil', 'other'), sourceUrl: 'https://github.com/evil/other', createdAt: ago(2 * DAY), deprecated: true, provenance: false }),
    r: repo(),
    x: ctx(elsewhere),
  });

  it('positive control: the base setup fires IDENTITY_MISMATCH, NEW_PACKAGE, DEPRECATED, NO_PROVENANCE', () => {
    const b = base();
    expect(codes(checkCommand(b.c, b.p, b.r, b.x))).toEqual(['DEPRECATED', 'IDENTITY_MISMATCH', 'NEW_PACKAGE', 'NO_PROVENANCE']);
  });

  const cases: { name: string; mutate: (b: ReturnType<typeof base>) => void; gone: FindingCode }[] = [
    { name: 'ctx.sourceRepoCanonical null', mutate: (b) => (b.x = ctx(null)), gone: 'IDENTITY_MISMATCH' },
    { name: 'pkg.sourceRepo null (non-GitHub link)', mutate: (b) => (b.p = { ...b.p, sourceRepo: null, sourceUrl: 'https://gitlab.com/x/y' }), gone: 'IDENTITY_MISMATCH' },
    { name: 'repo.canonical null', mutate: (b) => (b.r = { ...b.r, canonical: null }), gone: 'IDENTITY_MISMATCH' },
    { name: 'repo.isFork null', mutate: (b) => (b.r = { ...b.r, isFork: null }), gone: 'IDENTITY_MISMATCH' },
    { name: 'fork with parent null', mutate: (b) => (b.r = { ...b.r, isFork: true, parent: null }), gone: 'IDENTITY_MISMATCH' },
    { name: 'createdAt null', mutate: (b) => (b.p = { ...b.p, createdAt: null }), gone: 'NEW_PACKAGE' },
    { name: 'createdAt garbage', mutate: (b) => (b.p = { ...b.p, createdAt: 'yesterday' }), gone: 'NEW_PACKAGE' },
    { name: 'deprecated null', mutate: (b) => (b.p = { ...b.p, deprecated: null }), gone: 'DEPRECATED' },
    { name: 'provenance null', mutate: (b) => (b.p = { ...b.p, provenance: null }), gone: 'NO_PROVENANCE' },
  ];
  it.each(cases)('$name → no $gone', ({ mutate, gone }) => {
    const b = base();
    mutate(b);
    const out = checkCommand(b.c, b.p, b.r, b.x);
    expect(has(out, gone)).toBe(false);
  });

  it('pkg status error with every other fact set to "bad" → no findings when pinned, only UNPINNED when not', () => {
    const p = pkg({ status: 'error', claimability: 'claimable', sourceUrl: null, sourceRepo: null, createdAt: ago(DAY), deprecated: true, provenance: false });
    for (const r of [repo(), repo({ manifestNames: [] }), null]) {
      expect(codes(checkCommand(cmd({ pinned: true, version: '1.0.0' }), p, r, ctx(R('evil', 'x'))))).toEqual([]);
      expect(codes(checkCommand(cmd(), p, r, ctx(R('evil', 'x'))))).toEqual(['UNPINNED']);
    }
  });

  it('pkg null → only UNPINNED, for every role', () => {
    for (const c of [cmd(), cmd({ name: 'tsx', normalizedName: 'tsx' })]) {
      for (const r of [repo(), repo({ manifestNames: [] }), null]) {
        expect(codes(checkCommand(c, null, r, ctx()))).toEqual(['UNPINNED']);
      }
    }
  });
});

// ─────────────── role × finding matrix (wrong-role high/critical is the worst class) ───────────────

describe('role restrictions (D9 Roles column)', () => {
  type Setup = { role: string; c: ExtractedCommand; r: RepoFacts | null; x: CheckContext };
  const setups: Setup[] = [
    { role: 'own-manifest', c: cmd(), r: repo(), x: ctx(R('evil', 'other')) },
    { role: 'own-source', c: cmd(), r: repo({ manifestNames: [] }), x: ctx(R('ACME', 'SRV')) },
    { role: 'helper', c: cmd({ name: 'mcp-remote', normalizedName: 'mcp-remote' }), r: repo({ manifestNames: [] }), x: ctx(R('evil', 'other')) },
    { role: 'unknown', c: cmd(), r: repo({ manifestNames: [] }), x: ctx(R('evil', 'other')) },
    { role: 'no-repo', c: cmd(), r: null, x: ctx(R('acme', 'srv')) },
  ];
  const bad = pkg({ sourceRepo: R('evil', 'other'), createdAt: ago(DAY), deprecated: true, provenance: false });

  it.each(setups)('$role', ({ role, c, r, x }) => {
    const out = checkCommand(c, bad, r, x);
    const expectedRole = role.startsWith('own') ? 'own' : role === 'no-repo' ? 'unknown' : role;
    expect(out.role).toBe(expectedRole);
    expect(has(out, 'IDENTITY_MISMATCH')).toBe(role === 'own-manifest');
    expect(has(out, 'NO_PROVENANCE')).toBe(role.startsWith('own'));
    expect(has(out, 'NEW_PACKAGE')).toBe(true);
    expect(has(out, 'DEPRECATED')).toBe(true);
    expect(has(out, 'UNPINNED')).toBe(true);
    // NO_SOURCE_LINK: own/unknown yes, helper no (needs no link at all)
    const noLink = checkCommand(c, { ...bad, sourceUrl: null, sourceRepo: null }, r, { ...x, sourceRepoCanonical: role === 'own-source' ? x.sourceRepoCanonical : null });
    expect(has(noLink, 'NO_SOURCE_LINK')).toBe(role !== 'helper');
    // CLAIMABLE / UNREGISTERED fire for every role
    expect(has(checkCommand(c, pkg({ status: 'not-found', claimability: 'claimable', sourceRepo: null, sourceUrl: null }), r, x), 'CLAIMABLE')).toBe(true);
    expect(has(checkCommand(c, pkg({ status: 'not-found', claimability: null, sourceRepo: null, sourceUrl: null }), r, x), 'UNREGISTERED')).toBe(true);
  });

  it('CLAIMABLE and UNREGISTERED are mutually exclusive', () => {
    for (const cl of ['claimable', 'scope-owned', 'similar-name-exists', 'invalid-name', null] as const) {
      const out = checkCommand(cmd(), pkg({ status: 'not-found', claimability: cl }), repo(), ctx());
      expect(['CLAIMABLE', 'UNREGISTERED'].filter((k) => has(out, k as FindingCode))).toHaveLength(1);
    }
  });

  it('helper allowlist applies to a pypi name too (normalised)', () => {
    expect(checkCommand(cmd({ ecosystem: 'pypi', name: 'UV', normalizedName: 'uv' }), null, repo({ manifestNames: [] }), ctx(null)).role).toBe('helper');
  });

  it('own by manifest takes precedence over a mismatching source link for role', () => {
    expect(checkCommand(cmd(), pkg(), repo(), ctx(R('x', 'y'))).role).toBe('own');
  });
});

// ─────────────── IDENTITY_MISMATCH boundaries ───────────────

describe('IDENTITY_MISMATCH (clause 2)', () => {
  it('fork: source = parent → none; source = repo canonical → none; source = third → fires', () => {
    const fork = repo({ isFork: true, parent: R('up', 'srv') });
    expect(has(checkCommand(cmd(), pkg({ sourceRepo: R('up', 'srv') }), fork, ctx(R('up', 'srv'))), 'IDENTITY_MISMATCH')).toBe(false);
    expect(has(checkCommand(cmd(), pkg(), fork, ctx(R('acme', 'srv'))), 'IDENTITY_MISMATCH')).toBe(false);
    expect(has(checkCommand(cmd(), pkg({ sourceRepo: R('z', 'z') }), fork, ctx(R('z', 'z'))), 'IDENTITY_MISMATCH')).toBe(true);
  });

  it('not a fork but parent field set: parent is ignored only for forks (D9 compares parent for forks)', () => {
    const r = repo({ isFork: false, parent: R('up', 'srv') });
    // a non-fork has no fork parent; source = that stray parent is still a different repo
    expect(has(checkCommand(cmd(), pkg({ sourceRepo: R('up', 'srv') }), r, ctx(R('up', 'srv'))), 'IDENTITY_MISMATCH')).toBe(true);
  });

  it('case-only difference in canonical names is not a mismatch', () => {
    expect(has(checkCommand(cmd(), pkg(), repo(), ctx(R('Acme', 'SRV'))), 'IDENTITY_MISMATCH')).toBe(false);
  });

  it('pypi own-by-manifest (PEP 503) also gets IDENTITY_MISMATCH', () => {
    const c = cmd({ ecosystem: 'pypi', name: 'My_Srv', normalizedName: 'my-srv' });
    const r = repo({ manifestNames: [{ ecosystem: 'pypi', name: 'my.srv' }] });
    const out = checkCommand(c, pkg({ ecosystem: 'pypi', sourceRepo: R('evil', 'x') }), r, ctx(R('evil', 'x')));
    expect(out.role).toBe('own');
    expect(has(out, 'IDENTITY_MISMATCH')).toBe(true);
    expect(out.findings.find((f) => f.code === 'IDENTITY_MISMATCH')!.severity).toBe('high');
  });
});

// ─────────────── NEW_PACKAGE boundaries ───────────────

describe('NEW_PACKAGE window (30×24h before ctx.now)', () => {
  it.each([
    { name: '1 ms old', age: 1, fires: true },
    { name: '29 days', age: 29 * DAY, fires: true },
    { name: '30 days − 1 ms', age: 30 * DAY - 1, fires: true },
    { name: 'exactly 30 days', age: 30 * DAY, fires: false },
    { name: '30 days + 1 ms', age: 30 * DAY + 1, fires: false },
    { name: '31 days', age: 31 * DAY, fires: false },
  ])('$name → $fires', ({ age, fires }) => {
    expect(has(checkCommand(cmd(), pkg({ createdAt: ago(age) }), repo(), ctx()), 'NEW_PACKAGE')).toBe(fires);
  });

  it('timezone offsets in createdAt are honoured (29.9 days in +05:00 notation)', () => {
    // 2026-11-07T12:00:00Z + 2h = 29 days 22 h before NOW
    expect(has(checkCommand(cmd(), pkg({ createdAt: '2026-11-07T19:00:00+05:00' }), repo(), ctx()), 'NEW_PACKAGE')).toBe(true);
    // 2026-11-07T11:00:00Z = 30 days 1 h before NOW
    expect(has(checkCommand(cmd(), pkg({ createdAt: '2026-11-07T16:00:00+05:00' }), repo(), ctx()), 'NEW_PACKAGE')).toBe(false);
  });

  it('message is one sentence and does not contradict the age', () => {
    const f = checkCommand(cmd(), pkg({ createdAt: ago(5 * DAY + 3600_000) }), repo(), ctx()).findings.find((x) => x.code === 'NEW_PACKAGE')!;
    expect(f.message).toContain('5 days');
  });
});

// ─────────────── Finding fields (clause 5) ───────────────

describe('finding fields', () => {
  it('package findings carry ecosystem, name as written, occurrence lines, SEVERITY', () => {
    const c = cmd({ ecosystem: 'pypi', name: 'Foo_Bar', normalizedName: 'foo-bar', occurrences: [{ line: 7, text: 'uvx Foo_Bar', context: 'fence' }, { line: 91, text: 'pip install Foo_Bar', context: 'fence' }] });
    const outs = [
      checkCommand(c, pkg({ ecosystem: 'pypi', status: 'not-found', claimability: 'claimable' }), null, ctx(null)),
      checkCommand(c, pkg({ ecosystem: 'pypi', status: 'not-found', claimability: 'invalid-name' }), null, ctx(null)),
      checkCommand(c, pkg({ ecosystem: 'pypi', sourceUrl: null, sourceRepo: null, createdAt: ago(DAY), deprecated: true }), null, ctx(null)),
    ];
    const all = outs.flatMap((o) => o.findings);
    expect(new Set(all.map((f) => f.code))).toEqual(new Set(['CLAIMABLE', 'UNREGISTERED', 'UNPINNED', 'NO_SOURCE_LINK', 'NEW_PACKAGE', 'DEPRECATED']));
    for (const f of all) {
      expect(f.ecosystem).toBe('pypi');
      expect(f.package).toBe('Foo_Bar');
      expect(f.lines).toEqual([7, 91]);
      expect(f.severity).toBe(SEVERITY[f.code]);
    }
  });

  it('repo-level and pipe findings have no package and the right lines', () => {
    for (const f of checkRepo(repo({ status: 'not-found', archived: true }))) {
      expect(f.lines).toEqual([]);
      expect(f.ecosystem).toBeNull();
      expect(f.package).toBeNull();
      expect(f.severity).toBe('medium');
    }
    const p: PipeToShell = { kind: 'pipe-to-shell', url: 'https://x.sh', mutable: true, occurrences: [{ line: 12, text: 'curl https://x.sh | sh', context: 'fence' }] };
    expect(checkPipe(p)).toMatchObject({ code: 'PIPE_TO_SHELL', severity: 'medium', lines: [12], ecosystem: null, package: null });
  });

  it('checkRepo: archived false/null and status ok/error never fire', () => {
    for (const archived of [false, null] as const) {
      for (const status of ['ok', 'error'] as const) {
        expect(checkRepo(repo({ archived, status }))).toEqual([]);
      }
    }
  });

  it('UNPINNED message does not claim an exact version is "written" while saying it is unpinned', () => {
    // D4: first occurrence pinned (version "1.2.3"), a later one unpinned → pinned=false, version="1.2.3".
    const c = cmd({
      version: '1.2.3',
      pinned: false,
      occurrences: [
        { line: 3, text: 'npx srv@1.2.3', context: 'fence' },
        { line: 9, text: 'npx srv', context: 'fence' },
      ],
    });
    const f = checkCommand(c, pkg(), repo(), ctx()).findings.find((x) => x.code === 'UNPINNED')!;
    // The message must not state a falsehood: "1.2.3" IS an exact version.
    expect(f.message).not.toMatch(/written as "1\.2\.3"/);
  });

  it('no message contains malicious/attack/compromise, across all paths', () => {
    const all: Finding[] = [];
    for (const eco of ['npm', 'pypi'] as const)
      for (const cl of ['claimable', 'scope-owned', 'similar-name-exists', 'invalid-name', null] as const)
        all.push(...checkCommand(cmd({ ecosystem: eco, name: '@s/attack-tool', normalizedName: '@s/attack-tool' }), pkg({ ecosystem: eco, status: 'not-found', claimability: cl, similarTo: 'x' }), repo(), ctx()).findings);
    for (const f of all) expect(f.message.replace(/attack-tool/g, '')).not.toMatch(/malicious|attack|compromis/i);
  });
});

// ─────────────── isOwnByManifest (clause 3) ───────────────

describe('isOwnByManifest', () => {
  it('PEP 503 runs of separators collapse; npm is case-insensitive; ecosystems never cross', () => {
    const py = cmd({ ecosystem: 'pypi', name: 'a__b', normalizedName: 'a-b' });
    expect(isOwnByManifest(py, repo({ manifestNames: [{ ecosystem: 'pypi', name: 'A.-_B' }] }))).toBe(true);
    expect(isOwnByManifest(py, repo({ manifestNames: [{ ecosystem: 'npm', name: 'a-b' }] }))).toBe(false);
    expect(isOwnByManifest(cmd({ name: '@S/P', normalizedName: '@s/p' }), repo({ manifestNames: [{ ecosystem: 'npm', name: '@s/P' }] }))).toBe(true);
    // npm does not PEP-503 normalise
    expect(isOwnByManifest(cmd({ name: 'a_b', normalizedName: 'a_b' }), repo({ manifestNames: [{ ecosystem: 'npm', name: 'a-b' }] }))).toBe(false);
  });
});

// ─────────────── D8 rename case (lead decides) ───────────────

describe('D8 own by source link when the repo was renamed', () => {
  it('source link = repo as linked (old name), canonical known and different → D8 says the link resolves to the canonical: own', () => {
    // GitHub redirects old/srv → new/srv, so the package's source link "resolves to the repo's canonical name".
    const r = repo({ ref: R('old', 'srv'), canonical: R('new', 'srv'), manifestNames: [] });
    const out = checkCommand(cmd(), pkg({ sourceRepo: R('old', 'srv'), provenance: false }), r, ctx(R('old', 'srv')));
    expect(out.role).toBe('own');
  });
});

// ─────────────── grades (D10) ───────────────

function f(code: FindingCode): Finding {
  return { code, severity: SEVERITY[code], message: 'x.', ecosystem: null, package: null, lines: [] };
}
function partial(cmdFindings: FindingCode[][], repoFindings: FindingCode[] = [], pipes = 0): Omit<RepoReport, 'grade'> {
  const { readme: _r, ...facts } = repo();
  void _r;
  return {
    repo: facts,
    commands: cmdFindings.map((fs) => ({ command: cmd(), role: 'unknown', package: null, sourceRepoCanonical: null, findings: fs.map(f) })),
    pipeToShell: Array.from({ length: pipes }, (_, i) => ({ kind: 'pipe-to-shell' as const, url: `https://p${i}.sh`, mutable: true, occurrences: [] })),
    skipped: [],
    findings: repoFindings.map(f),
  };
}

describe('gradeRepo every D10 rule, each with its neighbour', () => {
  it.each<{ n: string; p: Omit<RepoReport, 'grade'>; g: Grade }>([
    { n: 'CLAIMABLE alone → F', p: partial([['CLAIMABLE']]), g: 'F' },
    { n: 'CLAIMABLE beats IDENTITY_MISMATCH → F', p: partial([['IDENTITY_MISMATCH'], ['CLAIMABLE', 'UNPINNED']]), g: 'F' },
    { n: 'UNREGISTERED alone → D', p: partial([['UNREGISTERED']]), g: 'D' },
    { n: 'IDENTITY_MISMATCH alone → D', p: partial([['IDENTITY_MISMATCH']]), g: 'D' },
    { n: 'every medium code alone → C (NO_SOURCE_LINK)', p: partial([['NO_SOURCE_LINK']]), g: 'C' },
    { n: 'DEPRECATED → C', p: partial([['DEPRECATED']]), g: 'C' },
    { n: 'PIPE_TO_SHELL with commands → C', p: partial([[]], ['PIPE_TO_SHELL'], 1), g: 'C' },
    { n: 'REPO_GONE with commands → C', p: partial([['UNPINNED']], ['REPO_GONE']), g: 'C' },
    { n: 'UNPINNED only → B', p: partial([['UNPINNED'], ['UNPINNED']]), g: 'B' },
    { n: 'NO_PROVENANCE only → B', p: partial([['NO_PROVENANCE']]), g: 'B' },
    { n: 'commands, zero findings → A', p: partial([[]]), g: 'A' },
    { n: 'pipe only with its finding → C (not N/A)', p: partial([], ['PIPE_TO_SHELL'], 1), g: 'C' },
    { n: 'nothing → N/A', p: partial([]), g: 'N/A' },
  ])('$n', ({ p, g }) => expect(gradeRepo(p)).toBe(g));
});

function graded(gs: Grade[]): RepoReport[] {
  return gs.map((g) => ({ ...partial([]), grade: g }));
}
const many = (g: Grade, n: number): Grade[] => Array.from({ length: n }, () => g);

describe('gradeList D10 thresholds (share of graded D/F)', () => {
  it.each<{ n: string; gs: Grade[]; g: Grade }>([
    { n: '1/101 (0.990%) → A', gs: [...many('F', 1), ...many('A', 100)], g: 'A' },
    { n: '1/100 (1%) → B', gs: [...many('D', 1), ...many('B', 99)], g: 'B' },
    { n: '2/67 (2.985%) → B', gs: [...many('D', 2), ...many('C', 65)], g: 'B' },
    { n: '2/66 (3.03%) → C', gs: [...many('D', 2), ...many('C', 64)], g: 'C' },
    { n: '1/15 (6.67%) → C', gs: [...many('F', 1), ...many('A', 14)], g: 'C' },
    { n: '1/14 (7.14%) → D', gs: [...many('F', 1), ...many('A', 13)], g: 'D' },
    { n: '1/7 (14.29%) → D', gs: [...many('D', 1), ...many('A', 6)], g: 'D' },
    { n: '2/13 (15.38%) → F', gs: [...many('D', 2), ...many('A', 11)], g: 'F' },
    { n: 'C repos are not bad: 0 D/F of 5 → A', gs: many('C', 5), g: 'A' },
    { n: 'N/A excluded: 1 D + 6 A + 50 N/A → D (1/7)', gs: [...many('D', 1), ...many('A', 6), ...many('N/A', 50)], g: 'D' },
    { n: 'only N/A → N/A', gs: many('N/A', 4), g: 'N/A' },
  ])('$n', ({ gs, g }) => expect(gradeList(graded(gs))).toBe(g));
});

// ─────────────── summarize: every field ───────────────

describe('summarize (clause 4)', () => {
  it('asserts every Summary field on a mixed list', () => {
    const { readme: _r, ...facts } = repo();
    void _r;
    const pyFoo = cmd({ ecosystem: 'pypi', name: 'Foo.Bar', normalizedName: 'foo-bar' });
    const npmFoo = cmd({ name: 'foo-bar', normalizedName: 'foo-bar' }); // same normalised name, different ecosystem → distinct
    const npmX = cmd({ name: 'X', normalizedName: 'x' });
    const pipeA: PipeToShell = { kind: 'pipe-to-shell', url: 'https://a.sh', mutable: true, occurrences: [] };
    const reports: RepoReport[] = [
      {
        repo: facts,
        commands: [
          { command: pyFoo, role: 'own', package: null, sourceRepoCanonical: null, findings: [f('UNREGISTERED'), f('UNPINNED')] },
          { command: npmFoo, role: 'unknown', package: null, sourceRepoCanonical: null, findings: [f('IDENTITY_MISMATCH'), f('NO_PROVENANCE')] },
        ],
        pipeToShell: [pipeA],
        skipped: [],
        findings: [f('PIPE_TO_SHELL')],
        grade: 'D',
      },
      {
        repo: { ...facts, ref: R('b', 'b'), archived: true },
        commands: [{ command: cmd({ name: 'x', normalizedName: 'x' }), role: 'helper', package: null, sourceRepoCanonical: null, findings: [f('DEPRECATED'), f('NO_SOURCE_LINK')] }, { command: npmX, role: 'helper', package: null, sourceRepoCanonical: null, findings: [] }],
        pipeToShell: [],
        skipped: [{ kind: 'skipped', reason: 'placeholder', raw: 'npx <your-server>', line: 2 }],
        findings: [f('REPO_ARCHIVED')],
        grade: 'C',
      },
      { repo: { ...facts, ref: R('c', 'c'), status: 'not-found', readmePath: null }, commands: [], pipeToShell: [], skipped: [], findings: [f('REPO_GONE')], grade: 'N/A' },
      { repo: { ...facts, ref: R('d', 'd'), status: 'error', readmePath: null }, commands: [], pipeToShell: [], skipped: [], findings: [], grade: 'N/A' },
      { repo: { ...facts, ref: R('e', 'e') }, commands: [], pipeToShell: [pipeA], skipped: [], findings: [f('PIPE_TO_SHELL')], grade: 'C' },
      { repo: { ...facts, ref: R('g', 'g') }, commands: [{ command: cmd({ name: 'z', normalizedName: 'z', pinned: true }), role: 'unknown', package: null, sourceRepoCanonical: null, findings: [f('CLAIMABLE')] }], pipeToShell: [], skipped: [], findings: [], grade: 'F' },
      { repo: { ...facts, ref: R('h', 'h') }, commands: [{ command: cmd({ name: 'q', normalizedName: 'q' }), role: 'unknown', package: null, sourceRepoCanonical: null, findings: [f('NEW_PACKAGE')] }], pipeToShell: [], skipped: [], findings: [], grade: 'C' },
      { repo: { ...facts, ref: R('i', 'i') }, commands: [{ command: cmd({ name: 'q2', normalizedName: 'q2' }), role: 'unknown', package: null, sourceRepoCanonical: null, findings: [] }], pipeToShell: [], skipped: [], findings: [], grade: 'A' },
      { repo: { ...facts, ref: R('j', 'j') }, commands: [{ command: cmd({ name: 'q3', normalizedName: 'q3' }), role: 'unknown', package: null, sourceRepoCanonical: null, findings: [f('UNPINNED')] }], pipeToShell: [], skipped: [], findings: [], grade: 'B' },
    ];
    const s = summarize(reports, 12);
    expect(s).toEqual({
      reposLinked: 12,
      reposFetched: 8,
      reposWithReadme: 7,
      reposWithCommands: 6,
      commands: 8,
      commandsByEcosystem: { npm: 7, pypi: 1 },
      uniquePackages: 7, // pypi:foo-bar, npm:foo-bar, npm:x (twice), z, q, q2, q3
      findingsByCode: {
        CLAIMABLE: 1,
        UNREGISTERED: 1,
        IDENTITY_MISMATCH: 1,
        NO_SOURCE_LINK: 1,
        NEW_PACKAGE: 1,
        DEPRECATED: 1,
        PIPE_TO_SHELL: 2,
        UNPINNED: 2,
        NO_PROVENANCE: 1,
        REPO_ARCHIVED: 1,
        REPO_GONE: 1,
      },
      reposByGrade: { A: 1, B: 1, C: 3, D: 1, F: 1, 'N/A': 2 },
      pipeToShell: 2, // per-README unique URLs summed (same URL in two repos counts twice) — see report
      reposFailed: 1, // d (status error)
      lookupsFailed: 8, // every command here has package: null (lookup not attempted)
    });
    expect(Object.keys(s.findingsByCode)).toHaveLength(FINDING_CODES.length);
  });
});

describe('HELPERS', () => {
  it('normalised names only (lowercase), 24 entries', () => {
    expect(HELPERS.size).toBe(24);
    for (const h of HELPERS) expect(h).toBe(h.toLowerCase());
  });
});
