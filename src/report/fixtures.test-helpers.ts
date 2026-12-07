// Hand-built report fixtures for the report + CLI tests (no pipeline).
import { FINDING_CODES, SEVERITY } from '../types.js';
import type {
  CheckResult,
  CommandReport,
  ExtractedCommand,
  Finding,
  FindingCode,
  Grade,
  ListReport,
  RepoReport,
} from '../types.js';

export function finding(code: FindingCode, over: Partial<Finding> = {}): Finding {
  return {
    code,
    severity: SEVERITY[code],
    message: `${code} message`,
    ecosystem: 'npm',
    package: 'pkg-a',
    lines: [12],
    ...over,
  };
}

export function command(name: string, findings: Finding[], over: Partial<ExtractedCommand> = {}): CommandReport {
  return {
    command: {
      kind: 'registry',
      ecosystem: 'npm',
      name,
      normalizedName: name.toLowerCase(),
      version: null,
      pinned: false,
      runner: 'npx',
      occurrences: [{ line: 12, text: `npx -y ${name}`, context: 'fence' }],
      ...over,
    },
    role: 'unknown',
    package: null,
    sourceRepoCanonical: null,
    findings,
  };
}

export function repo(owner: string, name: string, grade: Grade, commands: CommandReport[], findings: Finding[] = []): RepoReport {
  return {
    repo: {
      ref: { owner, name },
      canonical: null,
      status: 'ok',
      readmePath: 'README.md',
      manifestNames: [],
      archived: null,
      isFork: null,
      parent: null,
      pushedAt: null,
    },
    commands,
    pipeToShell: [],
    skipped: [],
    findings,
    grade,
  };
}

export function listReport(repos: RepoReport[], grade: Grade = 'D'): ListReport {
  const findingsByCode = Object.fromEntries(FINDING_CODES.map((c) => [c, 0])) as Record<FindingCode, number>;
  for (const r of repos) for (const f of [...r.commands.flatMap((c) => c.findings), ...r.findings]) findingsByCode[f.code]++;
  const reposByGrade: Record<Grade, number> = { A: 0, B: 0, C: 0, D: 0, F: 0, 'N/A': 0 };
  for (const r of repos) reposByGrade[r.grade]++;
  const commands = repos.reduce((n, r) => n + r.commands.length, 0);
  return {
    schemaVersion: 1,
    tool: { name: 'copypaste-audit', version: '0.1.0' },
    auditedAt: '2026-12-07T10:00:00.000Z',
    tokenUsed: false,
    source: { input: 'punkpeye/awesome-mcp-servers', kind: 'github-repo', repo: { owner: 'punkpeye', name: 'awesome-mcp-servers' } },
    repos,
    summary: {
      reposLinked: repos.length + 2,
      reposFetched: repos.length,
      reposWithReadme: repos.length,
      reposWithCommands: repos.filter((r) => r.commands.length).length,
      commands,
      commandsByEcosystem: { npm: commands, pypi: 0 },
      uniquePackages: commands,
      findingsByCode,
      reposByGrade,
      pipeToShell: 1,
      reposFailed: 0,
      lookupsFailed: 0,
    },
    grade,
  };
}

/** A small list: one of each grade with findings (given out of order), one clean repo, one N/A. */
export function sampleReport(): ListReport {
  return listReport([
    repo('acme', 'clean-mcp', 'A', [command('clean-mcp', [])]),
    repo('acme', 'lazy-mcp', 'B', [command('lazy-mcp', [finding('UNPINNED', { package: 'lazy-mcp', lines: [3, 9] })])]),
    repo('acme', 'ghost-mcp', 'F', [
      command('ghost-mcp', [
        finding('UNPINNED', { package: 'ghost-mcp', lines: [12, 40] }),
        finding('CLAIMABLE', {
          package: 'ghost-mcp',
          message: 'npm has no package named ghost-mcp and the name can be registered by anyone.',
          lines: [12, 40],
        }),
      ]),
    ]),
    repo('acme', 'curl-mcp', 'C', [], [
      finding('PIPE_TO_SHELL', {
        ecosystem: null,
        package: null,
        message: 'Pipes https://example.sh | sh (mutable URL).',
        lines: [7],
      }),
    ]),
    repo('acme', 'odd-mcp', 'D', [
      command('odd_mcp', [finding('UNREGISTERED', { ecosystem: 'pypi', package: 'odd_mcp', message: 'PyPI has no project named odd_mcp.', lines: [5] })], {
        ecosystem: 'pypi',
      }),
    ]),
    repo('acme', 'empty-repo', 'N/A', []),
  ]);
}

export function sampleCheck(): CheckResult {
  return {
    input: 'npx -y x && curl https://example.sh | sh',
    commands: [command('x', [finding('UNPINNED', { package: 'x', message: 'x is not pinned to an exact version.', lines: [1] })])],
    pipeToShell: [{ kind: 'pipe-to-shell', url: 'https://example.sh', mutable: true, occurrences: [{ line: 1, text: 'curl https://example.sh | sh', context: 'inline' }] }],
    skipped: [{ kind: 'skipped', reason: 'placeholder', raw: 'your-package', line: 1 }],
    findings: [finding('PIPE_TO_SHELL', { ecosystem: null, package: null, message: 'Pipes https://example.sh to a shell (mutable URL).', lines: [1] })],
  };
}
