// Hand-built ListReports for the census and site tests (slice G). No pipeline, no network.
import { SEVERITY, type CommandReport, type Ecosystem, type Finding, type FindingCode, type Grade, type ListReport, type RepoReport } from '../src/types.js';

export function finding(code: FindingCode, pkg: string | null, lines: number[], message?: string): Finding {
  return {
    code,
    severity: SEVERITY[code],
    message: message ?? (pkg ? `${code} for ${pkg}.` : `${code}.`),
    ecosystem: pkg ? 'npm' : null,
    package: pkg,
    lines,
  };
}

export function cmd(
  ecosystem: Ecosystem,
  name: string,
  normalizedName: string,
  codes: FindingCode[],
  occurrences: { line: number; text: string }[],
  opts: { pinned?: boolean; notFound?: boolean; similarTo?: string | null } = {},
): CommandReport {
  const lines = occurrences.map((o) => o.line);
  return {
    command: {
      kind: 'registry',
      ecosystem,
      name,
      normalizedName,
      version: opts.pinned ? '1.0.0' : null,
      pinned: opts.pinned ?? false,
      runner: ecosystem === 'npm' ? 'npx' : 'pip install',
      occurrences: occurrences.map((o) => ({ ...o, context: 'fence' as const })),
    },
    role: 'own',
    sourceRepoCanonical: null,
    package: {
      ecosystem,
      name,
      normalizedName,
      status: opts.notFound ? 'not-found' : 'found',
      claimability: opts.notFound ? (codes.includes('CLAIMABLE') ? 'claimable' : 'similar-name-exists') : null,
      similarTo: opts.similarTo ?? null,
      sourceUrl: null,
      sourceRepo: null,
      createdAt: '2020-01-01T00:00:00.000Z',
      latestVersion: opts.notFound ? null : '1.0.0',
      deprecated: opts.notFound ? null : false,
      provenance: null,
    },
    findings: codes.map((c) => finding(c, name, lines, `${c}: ${name} (${ecosystem}) checked.`)),
  };
}

export function repo(
  owner: string,
  name: string,
  grade: Grade,
  commands: CommandReport[],
  extra: Partial<Pick<RepoReport, 'findings' | 'skipped' | 'pipeToShell'>> & {
    status?: 'ok' | 'not-found' | 'error';
    manifest?: string[];
  } = {},
): RepoReport {
  const status = extra.status ?? 'ok';
  return {
    repo: {
      ref: { owner, name },
      canonical: null,
      status,
      readmePath: status === 'ok' ? 'README.md' : null,
      manifestNames: (extra.manifest ?? []).map((n) => ({ ecosystem: 'npm' as const, name: n })),
      archived: null,
      isFork: null,
      parent: null,
      pushedAt: null,
    },
    commands,
    pipeToShell: extra.pipeToShell ?? [],
    skipped: extra.skipped ?? [],
    findings: extra.findings ?? [],
    grade,
  };
}

export function listReport(input: string, repos: RepoReport[], grade: Grade, auditedAt = '2026-12-08T10:00:00.000Z'): ListReport {
  const [owner = '', name = ''] = input.split('/');
  return {
    schemaVersion: 1,
    tool: { name: 'copypaste-audit', version: '0.1.0' },
    auditedAt,
    tokenUsed: false,
    source: { input, kind: 'github-repo', repo: { owner, name } },
    repos,
    // The census recomputes its own numbers; this block is carried through unchanged.
    summary: {
      reposLinked: repos.length,
      reposFetched: 0,
      reposWithReadme: 0,
      reposWithCommands: 0,
      commands: 0,
      commandsByEcosystem: { npm: 0, pypi: 0 },
      uniquePackages: 0,
      findingsByCode: {
        CLAIMABLE: 0,
        UNREGISTERED: 0,
        IDENTITY_MISMATCH: 0,
        NO_SOURCE_LINK: 0,
        NEW_PACKAGE: 0,
        DEPRECATED: 0,
        PIPE_TO_SHELL: 0,
        UNPINNED: 0,
        NO_PROVENANCE: 0,
        REPO_ARCHIVED: 0,
        REPO_GONE: 0,
      },
      reposByGrade: { A: 0, B: 0, C: 0, D: 0, F: 0, 'N/A': 0 },
      pipeToShell: 0,
      reposFailed: 0,
      lookupsFailed: 0,
    },
    grade,
  };
}

/**
 * Withheld names in the fixtures, in every form they are written. None of them is a substring of a repo
 * name, list name or other package name, so a plain substring search over the output is exact.
 */
export const WITHHELD_FORMS = ['ghost-pkg-zeta', '@lost-scope/phantom_tool', 'Spectre_Lib', 'spectre-lib'];

/** Two lists. alpha: 4 repos; beta: 2 repos, one shared with alpha (acme/server-one). */
export function fixtureReports(): { alpha: ListReport; beta: ListReport } {
  const serverOne = repo(
    'acme',
    'server-one',
    'F',
    [
      cmd('npm', 'ghost-pkg-zeta', 'ghost-pkg-zeta', ['CLAIMABLE', 'UNPINNED'], [{ line: 12, text: 'npx -y ghost-pkg-zeta' }], { notFound: true }),
      // Same line as the withheld command: its occurrence text must be scrubbed too.
      cmd('npm', 'okpkg', 'okpkg', ['UNPINNED'], [{ line: 14, text: 'npx okpkg && npx ghost-pkg-zeta --flag' }]),
    ],
    {
      manifest: ['ghost-pkg-zeta'],
      findings: [finding('PIPE_TO_SHELL', null, [20], 'curl https://get.example.com/install.sh is piped to sh (mutable URL).')],
      pipeToShell: [
        { kind: 'pipe-to-shell', url: 'https://get.example.com/install.sh', mutable: true, occurrences: [{ line: 20, text: 'curl -fsSL https://get.example.com/install.sh | sh', context: 'fence' }] },
      ],
      skipped: [{ kind: 'skipped', reason: 'placeholder', raw: 'npx ghost-pkg-zeta <your-key>', line: 22 }],
    },
  );
  const serverTwo = repo('acme', 'server-two', 'F', [
    cmd('npm', '@lost-scope/Phantom_Tool', '@lost-scope/phantom_tool', ['UNREGISTERED', 'UNPINNED'], [{ line: 5, text: 'npx @lost-scope/Phantom_Tool' }], {
      notFound: true,
      similarTo: 'phantomtool',
    }),
    cmd('pypi', 'Spectre_Lib', 'spectre-lib', ['CLAIMABLE', 'UNPINNED'], [{ line: 9, text: 'pip install Spectre_Lib' }, { line: 30, text: 'uvx spectre-lib' }], {
      notFound: true,
    }),
    cmd('npm', 'fine-pkg', 'fine-pkg', [], [{ line: 7, text: 'npx fine-pkg@1.0.0' }], { pinned: true }),
  ]);
  const clean = repo('acme', 'clean', 'N/A', []);
  const gone = repo('acme', 'gone', 'C', [], { status: 'not-found', findings: [finding('REPO_GONE', null, [])] });
  const alpha = listReport('owner-a/awesome-alpha', [serverOne, serverTwo, clean, gone], 'F');

  const other = repo('other', 'thing', 'D', [
    cmd('npm', 'newish', 'newish', ['IDENTITY_MISMATCH', 'NEW_PACKAGE', 'UNPINNED'], [{ line: 3, text: 'npx newish' }]),
    cmd('pypi', 'pinned-py', 'pinned-py', [], [{ line: 4, text: 'pip install pinned-py==1.0.0' }], { pinned: true }),
  ]);
  const beta = listReport('owner-b/awesome-beta', [structuredClone(serverOne), other], 'F', '2026-12-08T12:00:00.000Z');
  return { alpha, beta };
}

/**
 * A repo with NO withheld command, so it is published (a repo with a withheld command is
 * withheld whole). Its text sits next to withheld names: an occurrence naming ghost-pkg-zeta on line 14,
 * a skipped placeholder naming it on line 22, and a pipe-to-shell on line 20. Tests push it into a list
 * when they need published commands; it is not in fixtureReports(), so the shared counts are unchanged.
 */
export function publishedRepo(): RepoReport {
  return repo(
    'acme',
    'plain',
    'C',
    [
      cmd('npm', 'visible-pkg', 'visible-pkg', ['UNPINNED'], [{ line: 14, text: 'npx visible-pkg && npx ghost-pkg-zeta --flag' }]),
      cmd('npm', 'pinned-pkg', 'pinned-pkg', [], [{ line: 7, text: 'npx pinned-pkg@1.0.0' }], { pinned: true }),
    ],
    {
      findings: [finding('PIPE_TO_SHELL', null, [20], 'curl https://get.example.com/install.sh is piped to sh (mutable URL).')],
      pipeToShell: [
        { kind: 'pipe-to-shell', url: 'https://get.example.com/install.sh', mutable: true, occurrences: [{ line: 20, text: 'curl -fsSL https://get.example.com/install.sh | sh', context: 'fence' }] },
      ],
      skipped: [{ kind: 'skipped', reason: 'placeholder', raw: 'npx ghost-pkg-zeta <your-key>', line: 22 }],
    },
  );
}

export const FIXTURE_LISTS = [
  { slug: 'alpha', input: 'owner-a/awesome-alpha', title: 'Awesome Alpha' },
  { slug: 'beta', input: 'owner-b/awesome-beta', title: 'Awesome Beta' },
];
