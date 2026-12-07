import { describe, expect, it } from 'vitest';
import { FINDING_CODES } from '../types.js';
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
  Role,
} from '../types.js';
import { extractCommandLine } from '../extract/index.js';
import { HELPERS } from './helpers.js';
import { checkCommand, checkPipe, checkRepo, gradeList, gradeRepo, isOwnByManifest, summarize } from './index.js';

const NOW = new Date('2026-12-07T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (d: number) => new Date(NOW.getTime() - d * DAY).toISOString();

function cmd(over: Partial<ExtractedCommand> = {}): ExtractedCommand {
  return {
    kind: 'registry',
    ecosystem: 'npm',
    name: 'my-server',
    normalizedName: 'my-server',
    version: '1.2.3',
    pinned: true,
    runner: 'npx',
    occurrences: [
      { line: 10, text: 'npx my-server@1.2.3', context: 'fence' },
      { line: 22, text: 'npx my-server@1.2.3', context: 'fence' },
    ],
    ...over,
  };
}

function pkg(over: Partial<PackageFacts> = {}): PackageFacts {
  return {
    ecosystem: 'npm',
    name: 'my-server',
    normalizedName: 'my-server',
    status: 'found',
    claimability: null,
    similarTo: null,
    sourceUrl: 'git+https://github.com/acme/my-server.git',
    sourceRepo: { owner: 'acme', name: 'my-server' },
    createdAt: daysAgo(400),
    latestVersion: '1.2.3',
    deprecated: false,
    provenance: true,
    ...over,
  };
}

function repo(over: Partial<RepoFacts> = {}): RepoFacts {
  return {
    ref: { owner: 'acme', name: 'my-server' },
    canonical: { owner: 'acme', name: 'my-server' },
    status: 'ok',
    readme: '# x',
    readmePath: 'README.md',
    manifestNames: [{ ecosystem: 'npm', name: 'my-server' }],
    archived: false,
    isFork: false,
    parent: null,
    pushedAt: null,
    ...over,
  };
}

const notMine = (): RepoFacts => repo({ manifestNames: [] });
const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  now: NOW,
  sourceRepoCanonical: { owner: 'acme', name: 'my-server' },
  ...over,
});

const codes = (r: CommandReport) => r.findings.map((f) => f.code).sort();

// ───────────────────────────── helpers allowlist ─────────────────────────────

describe('HELPERS', () => {
  it('holds exactly the 24 listed normalised names, keyed by ecosystem', () => {
    expect([...HELPERS].sort()).toEqual(
      [
        'npm:@modelcontextprotocol/inspector', 'npm:mcp-remote', 'npm:@smithery/cli', 'npm:wrangler', 'npm:typescript', 'npm:tsx',
        'npm:ts-node', 'pypi:uv', 'pypi:pip', 'pypi:pipx', 'npm:skills', 'npm:vercel', 'npm:add-mcp', 'npm:eslint', 'npm:prettier', 'npm:playwright',
        'npm:@playwright/mcp', 'npm:npm', 'npm:pnpm', 'npm:yarn', 'npm:create-next-app', 'npm:@anthropic-ai/claude-code',
        'npm:@openai/codex', 'npm:@google/gemini-cli',
      ].sort(),
    );
  });
});

// ───────────────────────────── roles (D8) ─────────────────────────────

describe('role (D8)', () => {
  const rows: { name: string; c: ExtractedCommand; r: RepoFacts | null; x: CheckContext; role: Role }[] = [
    { name: 'own by manifest', c: cmd(), r: repo(), x: ctx({ sourceRepoCanonical: null }), role: 'own' },
    {
      name: 'own by manifest, pypi PEP 503 normalised',
      c: cmd({ ecosystem: 'pypi', name: 'My_Server', normalizedName: 'my-server' }),
      r: repo({ manifestNames: [{ ecosystem: 'pypi', name: 'my.server' }] }),
      x: ctx({ sourceRepoCanonical: null }),
      role: 'own',
    },
    {
      name: 'manifest of other ecosystem does not count',
      c: cmd({ ecosystem: 'pypi' }),
      r: repo({ manifestNames: [{ ecosystem: 'npm', name: 'my-server' }] }),
      x: ctx({ sourceRepoCanonical: null }),
      role: 'unknown',
    },
    {
      name: 'own by source link to canonical (case-insensitive)',
      c: cmd(),
      r: notMine(),
      x: ctx({ sourceRepoCanonical: { owner: 'ACME', name: 'My-Server' } }),
      role: 'own',
    },
    {
      name: 'own by source link to ref when canonical unknown',
      c: cmd(),
      r: repo({ manifestNames: [], canonical: null, ref: { owner: 'old', name: 'name' } }),
      x: ctx({ sourceRepoCanonical: { owner: 'old', name: 'name' } }),
      role: 'own',
    },
    {
      name: 'source link to ref counts when canonical is known and differs (renamed repo, D2 ruling)',
      c: cmd(),
      r: repo({ manifestNames: [], canonical: { owner: 'new', name: 'name' }, ref: { owner: 'old', name: 'name' } }),
      x: ctx({ sourceRepoCanonical: { owner: 'old', name: 'name' } }),
      role: 'own',
    },
    {
      name: 'helper',
      c: cmd({ name: 'mcp-remote', normalizedName: 'mcp-remote' }),
      r: notMine(),
      x: ctx({ sourceRepoCanonical: { owner: 'geelen', name: 'mcp-remote' } }),
      role: 'helper',
    },
    {
      name: 'own beats helper',
      c: cmd({ name: 'mcp-remote', normalizedName: 'mcp-remote' }),
      r: repo({ manifestNames: [{ ecosystem: 'npm', name: 'mcp-remote' }] }),
      x: ctx(),
      role: 'own',
    },
    { name: 'unknown', c: cmd(), r: notMine(), x: ctx({ sourceRepoCanonical: { owner: 'x', name: 'y' } }), role: 'unknown' },
    { name: 'no repo: unknown even if source matches', c: cmd(), r: null, x: ctx(), role: 'unknown' },
    {
      name: 'no repo: helper',
      c: cmd({ name: '@smithery/cli', normalizedName: '@smithery/cli' }),
      r: null,
      x: ctx(),
      role: 'helper',
    },
    // D8: the helper allowlist is keyed by ecosystem
    { name: 'pypi uv is a helper', c: cmd({ ecosystem: 'pypi', name: 'uv', normalizedName: 'uv' }), r: notMine(), x: ctx({ sourceRepoCanonical: null }), role: 'helper' },
    { name: 'npm uv is not a helper', c: cmd({ name: 'uv', normalizedName: 'uv' }), r: notMine(), x: ctx({ sourceRepoCanonical: null }), role: 'unknown' },
    { name: 'pypi typescript is not a helper', c: cmd({ ecosystem: 'pypi', name: 'typescript', normalizedName: 'typescript' }), r: null, x: ctx(), role: 'unknown' },
    { name: 'pypi vercel is not a helper', c: cmd({ ecosystem: 'pypi', name: 'vercel', normalizedName: 'vercel' }), r: null, x: ctx(), role: 'unknown' },
    { name: 'npm pip is not a helper', c: cmd({ name: 'pip', normalizedName: 'pip' }), r: null, x: ctx(), role: 'unknown' },
  ];
  it.each(rows)('$name', ({ c, r, x, role }) => {
    expect(checkCommand(c, pkg(), r, x).role).toBe(role);
  });
});

describe('isOwnByManifest', () => {
  it('compares normalised names of the same ecosystem', () => {
    expect(isOwnByManifest(cmd({ name: 'My-Server', normalizedName: 'my-server' }), repo({ manifestNames: [{ ecosystem: 'npm', name: 'MY-SERVER' }] }))).toBe(true);
    expect(isOwnByManifest(cmd(), repo({ manifestNames: [{ ecosystem: 'pypi', name: 'my-server' }] }))).toBe(false);
    expect(isOwnByManifest(cmd(), repo({ manifestNames: [] }))).toBe(false);
  });
});

// ───────────────────────────── findings (D9), table-driven ─────────────────────────────

interface Row {
  name: string;
  code: FindingCode;
  fires: boolean;
  c?: ExtractedCommand;
  p?: PackageFacts | null;
  r?: RepoFacts | null;
  x?: CheckContext;
}

const forkRepo = (over: Partial<RepoFacts> = {}) =>
  repo({ isFork: true, parent: { owner: 'upstream', name: 'my-server' }, ...over });
const elsewhere = { owner: 'someone', name: 'other' };

const findingRows: Row[] = [
  // CLAIMABLE
  { name: 'not-found + claimable', code: 'CLAIMABLE', fires: true, p: pkg({ status: 'not-found', claimability: 'claimable' }) },
  { name: 'claimable fires for helper role too', code: 'CLAIMABLE', fires: true, c: cmd({ name: 'mcp-remote', normalizedName: 'mcp-remote' }), r: notMine(), p: pkg({ status: 'not-found', claimability: 'claimable' }) },
  { name: 'not-found + scope-owned', code: 'CLAIMABLE', fires: false, p: pkg({ status: 'not-found', claimability: 'scope-owned' }) },
  { name: 'found', code: 'CLAIMABLE', fires: false },
  { name: 'error status', code: 'CLAIMABLE', fires: false, p: pkg({ status: 'error', claimability: 'claimable' }) },
  // UNREGISTERED
  { name: 'not-found + scope-owned', code: 'UNREGISTERED', fires: true, p: pkg({ status: 'not-found', claimability: 'scope-owned' }) },
  { name: 'not-found + similar-name-exists', code: 'UNREGISTERED', fires: true, p: pkg({ status: 'not-found', claimability: 'similar-name-exists', similarTo: 'mcp-remote' }) },
  { name: 'not-found + invalid-name', code: 'UNREGISTERED', fires: true, p: pkg({ status: 'not-found', claimability: 'invalid-name' }) },
  { name: 'not-found + claimability unknown', code: 'UNREGISTERED', fires: true, p: pkg({ status: 'not-found', claimability: null }) },
  { name: 'not-found + claimable', code: 'UNREGISTERED', fires: false, p: pkg({ status: 'not-found', claimability: 'claimable' }) },
  { name: 'error status', code: 'UNREGISTERED', fires: false, p: pkg({ status: 'error' }) },
  { name: 'pkg null', code: 'UNREGISTERED', fires: false, p: null },
  // IDENTITY_MISMATCH
  { name: 'own by manifest, source elsewhere, not a fork', code: 'IDENTITY_MISMATCH', fires: true, x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'source equals canonical', code: 'IDENTITY_MISMATCH', fires: false },
  { name: 'source canonical unknown', code: 'IDENTITY_MISMATCH', fires: false, x: ctx({ sourceRepoCanonical: null }) },
  { name: 'pkg.sourceRepo null', code: 'IDENTITY_MISMATCH', fires: false, p: pkg({ sourceRepo: null }), x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'repo canonical unknown', code: 'IDENTITY_MISMATCH', fires: false, r: repo({ canonical: null }), x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'isFork unknown', code: 'IDENTITY_MISMATCH', fires: false, r: repo({ isFork: null }), x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'fork, source is fork parent', code: 'IDENTITY_MISMATCH', fires: false, r: forkRepo(), x: ctx({ sourceRepoCanonical: { owner: 'Upstream', name: 'MY-SERVER' } }) },
  { name: 'fork, source elsewhere', code: 'IDENTITY_MISMATCH', fires: true, r: forkRepo(), x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'renamed repo, source link = repo as linked (unresolved)', code: 'IDENTITY_MISMATCH', fires: false, r: repo({ ref: { owner: 'old', name: 'name' }, canonical: { owner: 'new', name: 'name' } }), p: pkg({ sourceRepo: { owner: 'old', name: 'name' } }), x: ctx({ sourceRepoCanonical: { owner: 'old', name: 'name' } }) },
  { name: 'fork, parent unknown', code: 'IDENTITY_MISMATCH', fires: false, r: forkRepo({ parent: null }), x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'not own by manifest (unknown role)', code: 'IDENTITY_MISMATCH', fires: false, r: notMine(), x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'not-found package', code: 'IDENTITY_MISMATCH', fires: false, p: pkg({ status: 'not-found', claimability: 'claimable' }), x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'no repo context', code: 'IDENTITY_MISMATCH', fires: false, r: null, x: ctx({ sourceRepoCanonical: elsewhere }) },
  // NO_SOURCE_LINK
  { name: 'own, no source link', code: 'NO_SOURCE_LINK', fires: true, p: pkg({ sourceUrl: null, sourceRepo: null }), x: ctx({ sourceRepoCanonical: null }) },
  { name: 'unknown role, no source link', code: 'NO_SOURCE_LINK', fires: true, r: notMine(), p: pkg({ sourceUrl: null, sourceRepo: null }), x: ctx({ sourceRepoCanonical: null }) },
  { name: 'helper role, no source link', code: 'NO_SOURCE_LINK', fires: false, c: cmd({ name: 'tsx', normalizedName: 'tsx' }), r: notMine(), p: pkg({ sourceUrl: null, sourceRepo: null }), x: ctx({ sourceRepoCanonical: null }) },
  { name: 'non-GitHub raw source link still counts', code: 'NO_SOURCE_LINK', fires: false, r: notMine(), p: pkg({ sourceUrl: 'https://gitlab.com/a/b', sourceRepo: null }), x: ctx({ sourceRepoCanonical: null }) },
  { name: 'not-found package', code: 'NO_SOURCE_LINK', fires: false, p: pkg({ status: 'not-found', claimability: 'claimable', sourceUrl: null, sourceRepo: null }) },
  { name: 'error package', code: 'NO_SOURCE_LINK', fires: false, p: pkg({ status: 'error', sourceUrl: null, sourceRepo: null }) },
  // NEW_PACKAGE
  { name: '29 days old', code: 'NEW_PACKAGE', fires: true, p: pkg({ createdAt: daysAgo(29) }) },
  { name: '29 days old, helper role', code: 'NEW_PACKAGE', fires: true, c: cmd({ name: 'uv', normalizedName: 'uv', ecosystem: 'pypi' }), r: notMine(), p: pkg({ createdAt: daysAgo(29) }) },
  { name: 'just under 30 days', code: 'NEW_PACKAGE', fires: true, p: pkg({ createdAt: new Date(NOW.getTime() - 30 * DAY + 1000).toISOString() }) },
  { name: 'exactly 30 days', code: 'NEW_PACKAGE', fires: false, p: pkg({ createdAt: daysAgo(30) }) },
  { name: '31 days old', code: 'NEW_PACKAGE', fires: false, p: pkg({ createdAt: daysAgo(31) }) },
  { name: 'createdAt unknown', code: 'NEW_PACKAGE', fires: false, p: pkg({ createdAt: null }) },
  { name: 'createdAt unparseable', code: 'NEW_PACKAGE', fires: false, p: pkg({ createdAt: 'not a date' }) },
  { name: 'error package', code: 'NEW_PACKAGE', fires: false, p: pkg({ status: 'error', createdAt: daysAgo(1) }) },
  // DEPRECATED
  { name: 'deprecated npm', code: 'DEPRECATED', fires: true, p: pkg({ deprecated: true }) },
  { name: 'all yanked pypi, unknown role', code: 'DEPRECATED', fires: true, c: cmd({ ecosystem: 'pypi' }), r: notMine(), p: pkg({ ecosystem: 'pypi', deprecated: true }) },
  { name: 'deprecated helper', code: 'DEPRECATED', fires: true, c: cmd({ name: 'tsx', normalizedName: 'tsx' }), r: notMine(), p: pkg({ deprecated: true }) },
  { name: 'not deprecated', code: 'DEPRECATED', fires: false },
  { name: 'deprecated unknown', code: 'DEPRECATED', fires: false, p: pkg({ deprecated: null }) },
  { name: 'error package', code: 'DEPRECATED', fires: false, p: pkg({ status: 'error', deprecated: true }) },
  // UNPINNED
  { name: 'unpinned', code: 'UNPINNED', fires: true, c: cmd({ pinned: false, version: null }) },
  { name: 'unpinned helper, no repo', code: 'UNPINNED', fires: true, c: cmd({ name: 'mcp-remote', normalizedName: 'mcp-remote', pinned: false, version: 'latest' }), r: null },
  { name: 'unpinned, pkg error', code: 'UNPINNED', fires: true, c: cmd({ pinned: false }), p: pkg({ status: 'error' }) },
  { name: 'unpinned, pkg null', code: 'UNPINNED', fires: true, c: cmd({ pinned: false }), p: null },
  { name: 'unpinned, not-found', code: 'UNPINNED', fires: true, c: cmd({ pinned: false }), p: pkg({ status: 'not-found', claimability: 'claimable' }) },
  { name: 'pinned', code: 'UNPINNED', fires: false },
  // NO_PROVENANCE
  { name: 'own npm, provenance false', code: 'NO_PROVENANCE', fires: true, p: pkg({ provenance: false }) },
  { name: 'own by source link, provenance false', code: 'NO_PROVENANCE', fires: true, r: notMine(), p: pkg({ provenance: false }) },
  { name: 'unknown role, provenance false', code: 'NO_PROVENANCE', fires: false, r: notMine(), p: pkg({ provenance: false }), x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'helper role, provenance false', code: 'NO_PROVENANCE', fires: false, c: cmd({ name: 'tsx', normalizedName: 'tsx' }), r: notMine(), p: pkg({ provenance: false }), x: ctx({ sourceRepoCanonical: elsewhere }) },
  { name: 'provenance unknown', code: 'NO_PROVENANCE', fires: false, p: pkg({ provenance: null }) },
  { name: 'provenance true', code: 'NO_PROVENANCE', fires: false },
  { name: 'pypi own, provenance false', code: 'NO_PROVENANCE', fires: false, c: cmd({ ecosystem: 'pypi' }), r: repo({ manifestNames: [{ ecosystem: 'pypi', name: 'my-server' }] }), p: pkg({ ecosystem: 'pypi', provenance: false }) },
  { name: 'error package', code: 'NO_PROVENANCE', fires: false, p: pkg({ status: 'error', provenance: false }) },
];

describe('findings (D9)', () => {
  it.each(findingRows)('$code: $name → fires=$fires', ({ code, fires, c, p, r, x }) => {
    const report = checkCommand(c ?? cmd(), p === undefined ? pkg() : p, r === undefined ? repo() : r, x ?? ctx());
    expect(report.findings.some((f) => f.code === code)).toBe(fires);
  });

  it('covers every command-level finding code', () => {
    const covered = new Set(findingRows.map((r) => r.code));
    for (const c of ['CLAIMABLE', 'UNREGISTERED', 'IDENTITY_MISMATCH', 'NO_SOURCE_LINK', 'NEW_PACKAGE', 'DEPRECATED', 'UNPINNED', 'NO_PROVENANCE'] as const) {
      expect(covered.has(c)).toBe(true);
    }
  });

  it('a clean own package has no findings', () => {
    expect(checkCommand(cmd(), pkg(), repo(), ctx()).findings).toEqual([]);
  });

  it('error or null package: only UNPINNED can fire', () => {
    const bad = pkg({ status: 'error', claimability: 'claimable', sourceUrl: null, sourceRepo: null, createdAt: daysAgo(1), deprecated: true, provenance: false });
    expect(codes(checkCommand(cmd({ pinned: false }), bad, repo(), ctx({ sourceRepoCanonical: elsewhere })))).toEqual(['UNPINNED']);
    expect(codes(checkCommand(cmd({ pinned: true }), bad, repo(), ctx({ sourceRepoCanonical: elsewhere })))).toEqual([]);
    expect(codes(checkCommand(cmd({ pinned: false }), null, repo(), ctx()))).toEqual(['UNPINNED']);
    expect(checkCommand(cmd(), null, repo(), ctx()).package).toBeNull();
  });

  it('IDENTITY_MISMATCH needs own by manifest, not own by source link', () => {
    // own by source link (ref), canonical differs from source: still no mismatch because not own by manifest.
    const r = repo({ manifestNames: [], canonical: null });
    expect(checkCommand(cmd(), pkg(), r, ctx()).role).toBe('own');
    expect(codes(checkCommand(cmd(), pkg(), r, ctx()))).not.toContain('IDENTITY_MISMATCH');
  });

  it('package finding fields', () => {
    const c = cmd({ name: '@Acme/Srv', normalizedName: '@acme/srv', pinned: false, version: '^1' });
    const report = checkCommand(c, pkg({ status: 'not-found', claimability: 'claimable' }), repo(), ctx());
    expect(report.findings).toHaveLength(2);
    for (const f of report.findings) {
      expect(f.ecosystem).toBe('npm');
      expect(f.package).toBe('@Acme/Srv');
      expect(f.lines).toEqual([10, 22]);
    }
    const claim = report.findings.find((f) => f.code === 'CLAIMABLE')!;
    expect(claim.severity).toBe('critical');
    expect(claim.message).toBe('No npm package named @Acme/Srv exists, and its scope @Acme is unowned: anyone can register it.');
    expect(report.findings.find((f) => f.code === 'UNPINNED')!.severity).toBe('low');
  });

  it('severities match SEVERITY', () => {
    const sev: Record<string, string> = {};
    for (const row of findingRows.filter((r) => r.fires)) {
      const report = checkCommand(row.c ?? cmd(), row.p === undefined ? pkg() : row.p, row.r === undefined ? repo() : row.r, row.x ?? ctx());
      for (const f of report.findings) sev[f.code] = f.severity;
    }
    expect(sev).toEqual({
      CLAIMABLE: 'critical',
      UNREGISTERED: 'high',
      IDENTITY_MISMATCH: 'high',
      NO_SOURCE_LINK: 'medium',
      NEW_PACKAGE: 'medium',
      DEPRECATED: 'medium',
      UNPINNED: 'low',
      NO_PROVENANCE: 'info',
    });
  });
});

// ───────────────────────────── pipe + repo findings ─────────────────────────────

const pipe = (over: Partial<PipeToShell> = {}): PipeToShell => ({
  kind: 'pipe-to-shell',
  url: 'https://example.sh/install',
  mutable: true,
  occurrences: [{ line: 5, text: 'curl https://example.sh/install | sh', context: 'fence' }, { line: 9, text: 'curl https://example.sh/install | sh', context: 'fence' }],
  ...over,
});

describe('checkPipe', () => {
  it('mutable URL', () => {
    const f = checkPipe(pipe());
    expect(f).toMatchObject({ code: 'PIPE_TO_SHELL', severity: 'medium', ecosystem: null, package: null, lines: [5, 9] });
    expect(f.message).toContain('https://example.sh/install');
    expect(f.message).toContain('not pinned');
  });
  it('pinned URL', () => {
    const f = checkPipe(pipe({ url: 'https://raw.githubusercontent.com/o/r/v1.2.0/install.sh', mutable: false }));
    expect(f.message).toContain('is pinned to a commit or version tag');
    expect(f.message).not.toContain('not pinned');
  });
  it('null URL does not crash', () => {
    expect(checkPipe(pipe({ url: null })).message.length).toBeGreaterThan(0);
  });
});

describe('checkRepo', () => {
  it.each([
    { name: 'archived', r: repo({ archived: true }), out: ['REPO_ARCHIVED'] },
    { name: 'archived unknown', r: repo({ archived: null }), out: [] },
    { name: 'not archived', r: repo({ archived: false }), out: [] },
    { name: 'gone', r: repo({ status: 'not-found', readme: null, readmePath: null, archived: null }), out: ['REPO_GONE'] },
    { name: 'error is not gone', r: repo({ status: 'error', readme: null, readmePath: null }), out: [] },
    { name: 'archived and gone', r: repo({ status: 'not-found', archived: true }), out: ['REPO_ARCHIVED', 'REPO_GONE'] },
  ])('$name', ({ r, out }) => {
    const fs = checkRepo(r);
    expect(fs.map((f) => f.code).sort()).toEqual(out);
    for (const f of fs) expect(f).toMatchObject({ severity: 'medium', ecosystem: null, package: null, lines: [] });
  });
});

// ───────────────────────────── messages ─────────────────────────────

describe('messages', () => {
  it('are one plain sentence and never say malicious/attack/compromised', () => {
    const all: Finding[] = [];
    for (const row of findingRows) {
      all.push(...checkCommand(row.c ?? cmd(), row.p === undefined ? pkg() : row.p, row.r === undefined ? repo() : row.r, row.x ?? ctx()).findings);
    }
    for (const cl of ['claimable', 'scope-owned', 'similar-name-exists', 'invalid-name', null] as const) {
      for (const eco of ['npm', 'pypi'] as const) {
        for (const name of ['plain-name', '@scope/name']) {
          all.push(...checkCommand(cmd({ ecosystem: eco, name, normalizedName: name, pinned: false }), pkg({ ecosystem: eco, status: 'not-found', claimability: cl, similarTo: cl === 'similar-name-exists' ? 'plainname' : null }), null, ctx()).findings);
        }
      }
    }
    all.push(checkPipe(pipe()), checkPipe(pipe({ mutable: false })), checkPipe(pipe({ url: null })));
    all.push(...checkRepo(repo({ status: 'not-found', archived: true })));
    expect(new Set(all.map((f) => f.code))).toEqual(new Set(FINDING_CODES));
    for (const f of all) {
      expect(f.message).not.toMatch(/malicious|attack|compromis/i);
      expect(f.message).toMatch(/^[A-Z].*\.$/);
      expect(f.message).not.toMatch(/\. [A-Z]/); // one sentence
      expect(f.message).not.toMatch(/\s{2,}/);
    }
  });
});

describe('UNPINNED message (D1 repair: which occurrences lack an exact version)', () => {
  // Not 'my-server': extract treats my-* as a placeholder, and README commands with such names never reach the checks.
  const unpinnedMsg = (c: ExtractedCommand) => checkCommand(c, pkg(), repo(), ctx()).findings.find((f) => f.code === 'UNPINNED')!.message;
  // Note: occurrences now carry the extractor's per-line pinning; derive it the way the pipeline does.
  const occ = (line: number, text: string) => ({
    line,
    text,
    context: 'fence' as const,
    pinned: extractCommandLine(text).commands[0]?.occurrences[0]?.pinned ?? null,
  });

  it('every occurrence without a version: unchanged wording', () => {
    const c = cmd({ name: 'acme-srv', normalizedName: 'acme-srv', version: null, pinned: false, occurrences: [occ(3, 'npx -y acme-srv'), occ(9, 'npx acme-srv')] });
    expect(unpinnedMsg(c)).toBe('The npm package acme-srv is not pinned to an exact version: no version is given.');
  });

  it('every occurrence with a range: unchanged wording quoting the first spec', () => {
    const c = cmd({ name: 'acme-srv', normalizedName: 'acme-srv', version: '^1', pinned: false, occurrences: [occ(3, 'npx acme-srv@^1'), occ(9, 'npx acme-srv@latest')] });
    expect(unpinnedMsg(c)).toBe('The npm package acme-srv is not pinned to an exact version: it is written as "^1".');
  });

  it('first pinned, second unpinned: names the unpinned line, never the exact version as the reason', () => {
    const c = cmd({ name: 'acme-srv', normalizedName: 'acme-srv', version: '1.2.3', pinned: false, occurrences: [occ(3, 'npx -y acme-srv@1.2.3'), occ(9, 'npx -y acme-srv')] });
    const m = unpinnedMsg(c);
    expect(m).toBe('The npm package acme-srv is not pinned to an exact version everywhere it is used: line 9 gives no exact version.');
    expect(m).not.toContain('1.2.3');
  });

  it('first unpinned, later pinned: does not claim "no version is given"', () => {
    const c = cmd({ name: 'acme-srv', normalizedName: 'acme-srv', version: null, pinned: false, occurrences: [occ(3, 'npx acme-srv'), occ(9, 'npx acme-srv@1.2.3'), occ(14, 'npm i acme-srv@latest')] });
    expect(unpinnedMsg(c)).toBe('The npm package acme-srv is not pinned to an exact version everywhere it is used: lines 3 and 14 give no exact version.');
  });

  it('pypi: == pin on one line, >= on another', () => {
    const c = cmd({ ecosystem: 'pypi', name: 'acme_srv', normalizedName: 'acme-srv', version: '==1.0', pinned: false, runner: 'pip install', occurrences: [occ(2, 'pip install acme_srv==1.0'), occ(5, 'pip install "acme-srv>=1.0"')] });
    expect(unpinnedMsg(c)).toBe('The PyPI package acme_srv is not pinned to an exact version everywhere it is used: line 5 gives no exact version.');
  });

  it('three loose lines are listed with commas', () => {
    const c = cmd({ name: 'acme-srv', normalizedName: 'acme-srv', version: '1.0.0', pinned: false, occurrences: [occ(1, 'npx acme-srv@1.0.0'), occ(2, 'npx acme-srv'), occ(3, 'npx acme-srv@^1'), occ(4, 'npx acme-srv@next')] });
    expect(unpinnedMsg(c)).toMatch(/: lines 2, 3 and 4 give no exact version\.$/);
  });

  it('occurrence text that does not yield the package: no per-line claim, no version quoted', () => {
    const c = cmd({ name: 'acme-srv', normalizedName: 'acme-srv', version: '1.2.3', pinned: false, occurrences: [occ(3, 'npx acme-srv@1.2.3'), occ(9, 'see the docs')] });
    expect(unpinnedMsg(c)).toBe('The npm package acme-srv is not pinned to an exact version everywhere it is used: not every occurrence gives one (lines 3 and 9).');
  });

  it('pinned and unpinned use on the same line (one occurrence): no "written as", no "no version is given"', () => {
    for (const text of ['npx -y acme-srv@1.2.3 || npx -y acme-srv', 'npx acme-srv || npx acme-srv@1.2.3', 'npx acme-srv@1.2.3 && npx acme-srv@^1; npx acme-srv']) {
      const first = text.startsWith('npx acme-srv@1.2.3') || text.startsWith('npx -y acme-srv@1.2.3') ? '1.2.3' : null;
      const m = unpinnedMsg(cmd({ name: 'acme-srv', normalizedName: 'acme-srv', version: first, pinned: false, occurrences: [occ(2, text)] }));
      expect(m).not.toMatch(/written as|no version is given/);
      expect(m).toBe('The npm package acme-srv is not pinned to an exact version everywhere it is used: not every occurrence gives one (line 2).');
    }
  });

  it('mixed line plus a clean loose line: only the clean loose line is named', () => {
    const c = cmd({ name: 'acme-srv', normalizedName: 'acme-srv', version: '1.2.3', pinned: false, occurrences: [occ(2, 'npx acme-srv@1.2.3 || npx acme-srv'), occ(3, 'npx acme-srv@^2')] });
    expect(unpinnedMsg(c)).toBe('The npm package acme-srv is not pinned to an exact version everywhere it is used: line 3 gives no exact version.');
  });

  it('no occurrences at all: still one plain sentence', () => {
    const c = cmd({ name: 'acme-srv', normalizedName: 'acme-srv', version: null, pinned: false, occurrences: [] });
    expect(unpinnedMsg(c)).toBe('The npm package acme-srv is not pinned to an exact version everywhere it is used.');
  });

  it('pinned command: no UNPINNED even if an occurrence text looks loose (pinned is authoritative)', () => {
    const c = cmd({ name: 'acme-srv', normalizedName: 'acme-srv', pinned: true, occurrences: [occ(3, 'npx acme-srv')] });
    expect(codes(checkCommand(c, pkg(), repo(), ctx()))).not.toContain('UNPINNED');
  });
});

// ───────────────────────────── grades (D10) ─────────────────────────────

function finding(code: FindingCode): Finding {
  const severity = ({ CLAIMABLE: 'critical', UNREGISTERED: 'high', IDENTITY_MISMATCH: 'high', UNPINNED: 'low', NO_PROVENANCE: 'info' } as Record<string, Finding['severity']>)[code] ?? 'medium';
  return { code, severity, message: 'x.', ecosystem: null, package: null, lines: [] };
}

function cr(findings: FindingCode[], c: ExtractedCommand = cmd()): CommandReport {
  return { command: c, role: 'own', package: pkg(), sourceRepoCanonical: null, findings: findings.map(finding) };
}

function partial(commandFindings: FindingCode[][], repoFindings: FindingCode[] = [], pipes = 0): Omit<RepoReport, 'grade'> {
  const { readme: _r, ...facts } = repo();
  void _r;
  return {
    repo: facts,
    commands: commandFindings.map((fs) => cr(fs)),
    pipeToShell: Array.from({ length: pipes }, (_, i) => pipe({ url: `https://x${i}.sh` })),
    skipped: [],
    findings: repoFindings.map(finding),
  };
}

describe('gradeRepo (D10)', () => {
  it.each<{ name: string; p: Omit<RepoReport, 'grade'>; g: Grade }>([
    { name: 'no commands, no pipe → N/A', p: partial([]), g: 'N/A' },
    { name: 'no commands, no pipe, repo gone → N/A', p: partial([], ['REPO_GONE', 'REPO_ARCHIVED']), g: 'N/A' },
    { name: 'commands, no findings → A', p: partial([[], []]), g: 'A' },
    { name: 'only low → B', p: partial([['UNPINNED'], []]), g: 'B' },
    { name: 'only info → B', p: partial([['NO_PROVENANCE']]), g: 'B' },
    { name: 'low + info → B', p: partial([['UNPINNED', 'NO_PROVENANCE']]), g: 'B' },
    { name: 'medium command finding → C', p: partial([['UNPINNED'], ['NEW_PACKAGE']]), g: 'C' },
    { name: 'medium repo finding → C', p: partial([['UNPINNED']], ['REPO_ARCHIVED']), g: 'C' },
    { name: 'pipe only, PIPE_TO_SHELL → C', p: partial([], ['PIPE_TO_SHELL'], 1), g: 'C' },
    { name: 'pipe only, no findings passed → A', p: partial([], [], 1), g: 'A' },
    { name: 'UNREGISTERED → D', p: partial([['UNREGISTERED', 'UNPINNED'], ['DEPRECATED']]), g: 'D' },
    { name: 'IDENTITY_MISMATCH → D', p: partial([['IDENTITY_MISMATCH']], ['REPO_ARCHIVED']), g: 'D' },
    { name: 'CLAIMABLE → F', p: partial([['UNREGISTERED'], ['CLAIMABLE']]), g: 'F' },
  ])('$name', ({ p, g }) => {
    expect(gradeRepo(p)).toBe(g);
  });
});

function repoWithGrade(grade: Grade): RepoReport {
  return { ...partial([]), grade };
}

function list(bad: number, good: number, na = 0, badGrade: Grade = 'D'): RepoReport[] {
  return [
    ...Array.from({ length: bad }, () => repoWithGrade(badGrade)),
    ...Array.from({ length: good }, (_, i) => repoWithGrade((['A', 'B', 'C'] as const)[i % 3]!)),
    ...Array.from({ length: na }, () => repoWithGrade('N/A')),
  ];
}

describe('gradeList (D10)', () => {
  it.each<{ name: string; repos: RepoReport[]; g: Grade }>([
    { name: '0/100 → A', repos: list(0, 100), g: 'A' },
    { name: '0.99% (1/101) → A', repos: list(1, 100), g: 'A' },
    { name: '1/100 = 1% → B', repos: list(1, 99), g: 'B' },
    { name: '2/100 → B', repos: list(2, 98), g: 'B' },
    { name: '3/100 = 3% → C', repos: list(3, 97, 0, 'F'), g: 'C' },
    { name: '6/100 → C', repos: list(6, 94), g: 'C' },
    { name: '7/100 = 7% → D', repos: list(7, 93), g: 'D' },
    { name: '21/300 = 7% exactly → D', repos: list(21, 279), g: 'D' },
    { name: '14/100 → D', repos: list(14, 86), g: 'D' },
    { name: '15/100 = 15% → F', repos: list(15, 85), g: 'F' },
    { name: 'all bad → F', repos: list(5, 0), g: 'F' },
    { name: 'N/A repos excluded from denominator: 1 bad / 100 graded + 1000 N/A → B', repos: list(1, 99, 1000), g: 'B' },
    { name: 'no graded repos → N/A', repos: list(0, 0, 3), g: 'N/A' },
    { name: 'empty list → N/A', repos: [], g: 'N/A' },
  ])('$name', ({ repos, g }) => {
    expect(gradeList(repos)).toBe(g);
  });
});

// ───────────────────────────── summarize ─────────────────────────────

describe('summarize', () => {
  it('fills every Summary field', () => {
    const { readme: _r, ...facts } = repo();
    void _r;
    const npmA = cmd({ name: 'Pkg-A', normalizedName: 'pkg-a' });
    const npmB = cmd({ name: 'pkg-b', normalizedName: 'pkg-b' });
    const pyA = cmd({ ecosystem: 'pypi', name: 'pkg_a', normalizedName: 'pkg-a' });
    const repos: RepoReport[] = [
      // repo 1: two commands, one pipe, one repo-level finding
      {
        repo: facts,
        commands: [
          { command: npmA, role: 'own', package: null, sourceRepoCanonical: null, findings: [finding('CLAIMABLE'), finding('UNPINNED')] },
          { command: pyA, role: 'unknown', package: null, sourceRepoCanonical: null, findings: [finding('UNPINNED')] },
        ],
        pipeToShell: [pipe()],
        skipped: [],
        findings: [finding('PIPE_TO_SHELL'), finding('REPO_ARCHIVED')],
        grade: 'F',
      },
      // repo 2: same npm package again (dedupe across list) plus another
      {
        repo: { ...facts, ref: { owner: 'b', name: 'b' } },
        commands: [
          { command: cmd({ name: 'pkg-a', normalizedName: 'pkg-a' }), role: 'unknown', package: null, sourceRepoCanonical: null, findings: [] },
          { command: npmB, role: 'helper', package: null, sourceRepoCanonical: null, findings: [finding('NEW_PACKAGE')] },
        ],
        pipeToShell: [pipe({ url: 'https://a.sh' }), pipe({ url: 'https://example.sh/install' })],
        skipped: [],
        findings: [finding('PIPE_TO_SHELL'), finding('PIPE_TO_SHELL')],
        grade: 'C',
      },
      // repo 3: README but no commands
      { repo: { ...facts, ref: { owner: 'c', name: 'c' } }, commands: [], pipeToShell: [], skipped: [], findings: [], grade: 'N/A' },
      // repo 4: gone (fetched: status not-found ≠ error), no README
      {
        repo: { ...facts, ref: { owner: 'd', name: 'd' }, status: 'not-found', readmePath: null },
        commands: [],
        pipeToShell: [],
        skipped: [],
        findings: [finding('REPO_GONE')],
        grade: 'N/A',
      },
      // repo 5: fetch error
      { repo: { ...facts, ref: { owner: 'e', name: 'e' }, status: 'error', readmePath: null }, commands: [], pipeToShell: [], skipped: [], findings: [], grade: 'N/A' },
    ];
    expect(summarize(repos, 7)).toEqual({
      reposLinked: 7,
      reposFetched: 4,
      reposWithReadme: 3,
      reposWithCommands: 2,
      commands: 4,
      commandsByEcosystem: { npm: 3, pypi: 1 },
      uniquePackages: 3,
      findingsByCode: {
        CLAIMABLE: 1,
        UNREGISTERED: 0,
        IDENTITY_MISMATCH: 0,
        NO_SOURCE_LINK: 0,
        NEW_PACKAGE: 1,
        DEPRECATED: 0,
        PIPE_TO_SHELL: 3,
        UNPINNED: 2,
        NO_PROVENANCE: 0,
        REPO_ARCHIVED: 1,
        REPO_GONE: 1,
      },
      reposByGrade: { A: 0, B: 0, C: 1, D: 0, F: 1, 'N/A': 3 },
      pipeToShell: 3,
      reposFailed: 1,
      lookupsFailed: 4, // every command here has package: null (lookup not attempted)
    });
  });

  it('reposFailed counts repos with status error; lookupsFailed counts command reports whose lookup errored or was not attempted', () => {
    const { readme: _r, ...facts } = repo();
    void _r;
    const report = (c: ExtractedCommand, p: PackageFacts | null): CommandReport => ({ command: c, role: 'unknown', package: p, sourceRepoCanonical: null, findings: [] });
    const repos: RepoReport[] = [
      {
        repo: facts,
        commands: [
          report(cmd({ name: 'a', normalizedName: 'a' }), pkg({ name: 'a', normalizedName: 'a', status: 'found' })),
          report(cmd({ name: 'b', normalizedName: 'b' }), pkg({ name: 'b', normalizedName: 'b', status: 'error' })),
          report(cmd({ name: 'c', normalizedName: 'c' }), pkg({ name: 'c', normalizedName: 'c', status: 'not-found', claimability: 'claimable' })),
          report(cmd({ name: 'd', normalizedName: 'd' }), null),
        ],
        pipeToShell: [],
        skipped: [],
        findings: [],
        grade: 'A',
      },
      // same erroring package in a second repo: counted per command report
      { repo: { ...facts, ref: { owner: 'b', name: 'b' } }, commands: [report(cmd({ name: 'b', normalizedName: 'b' }), pkg({ name: 'b', normalizedName: 'b', status: 'error' }))], pipeToShell: [], skipped: [], findings: [], grade: 'A' },
      { repo: { ...facts, ref: { owner: 'c', name: 'c' }, status: 'not-found', readmePath: null }, commands: [], pipeToShell: [], skipped: [], findings: [], grade: 'N/A' },
      { repo: { ...facts, ref: { owner: 'd', name: 'd' }, status: 'error', readmePath: null }, commands: [], pipeToShell: [], skipped: [], findings: [], grade: 'N/A' },
      { repo: { ...facts, ref: { owner: 'e', name: 'e' }, status: 'error', readmePath: null }, commands: [], pipeToShell: [], skipped: [], findings: [], grade: 'N/A' },
    ];
    const s = summarize(repos, 5);
    expect(s.reposFailed).toBe(2);
    expect(s.reposFetched).toBe(3);
    expect(s.lookupsFailed).toBe(3);
    expect(s.uniquePackages).toBe(4);
    expect(summarize([], 0)).toMatchObject({ reposFailed: 0, lookupsFailed: 0 });
  });

  it('empty list has every key at 0', () => {
    const s = summarize([], 0);
    expect(Object.keys(s.findingsByCode).sort()).toEqual([...FINDING_CODES].sort());
    expect(Object.values(s.findingsByCode).every((v) => v === 0)).toBe(true);
    expect(s.reposByGrade).toEqual({ A: 0, B: 0, C: 0, D: 0, F: 0, 'N/A': 0 });
    expect(s.commandsByEcosystem).toEqual({ npm: 0, pypi: 0 });
  });
});
