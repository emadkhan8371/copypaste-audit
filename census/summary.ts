// Census summary arithmetic (slice G). Computed from the RAW reports (before redaction), so unique
// package counts see real names. Every share carries its numerator, n and denominator (PLAN.md §4 G4).
import { normalizeName, packageKey, repoKey } from '../src/names.js';
import { FINDING_CODES, type CommandReport, type Ecosystem, type FindingCode, type Grade, type ListReport, type RepoReport } from '../src/types.js';

/** Codes that live on RepoReport.findings; their share is of repos. Every other code is a command code (share of commands). */
export const REPO_CODES: readonly FindingCode[] = ['PIPE_TO_SHELL', 'REPO_ARCHIVED', 'REPO_GONE'];
export const GRADES: readonly Grade[] = ['A', 'B', 'C', 'D', 'F', 'N/A'];

export interface CodeStat {
  /** Number of findings with this code. */
  count: number;
  /** Commands (command codes) or repos (repo codes) with at least one finding of this code. */
  affected: number;
  /** The denominator of `share`. */
  n: number;
  denominator: 'commands' | 'repos';
  /** affected / n, or null when n is 0. */
  share: number | null;
}

/** One PREREG metric (PREREG.md "Metrics and denominators"): numerator / n, with n named. */
export interface PreregMetric {
  numerator: number;
  n: number;
  /** numerator / n, or null when n is 0. */
  share: number | null;
  /** What is counted, in PREREG's words. */
  counts: string;
  /** What n is, in PREREG's words. */
  of: string;
}

/** PREREG M1–M7, numerators and denominators exactly as PREREG.md. M7 is published as two metrics. */
export interface Prereg {
  M1: PreregMetric;
  M1b: PreregMetric;
  /** Distinct (ecosystem, normalised name) with CLAIMABLE: a count, no denominator. */
  M1c: { uniqueClaimablePackages: number; counts: string };
  M2: PreregMetric;
  M3: PreregMetric;
  M4: PreregMetric;
  M4b: PreregMetric;
  M5: PreregMetric;
  M6: PreregMetric;
  M7deprecated: PreregMetric;
  M7new: PreregMetric;
}

/** Repos and package lookups that could not be checked (REPAIRS G8). */
export interface ErrorStats {
  /** Repos whose fetch ended in status 'error'. */
  reposFailed: number;
  /** Command reports whose package lookup ended in status 'error' (or was not attempted). */
  lookupsFailed: number;
  /** reposFailed / reposLinked, or null when no repo was linked. */
  reposFailedShare: number | null;
  /** True when more than 5% of linked repos could not be fetched. */
  flagged: boolean;
}

export interface Stats {
  /** Repos linked from the list (after --limit); for the aggregate, unique across lists. */
  reposLinked: number;
  /** Repos whose fetch did not end in 'error' (same definition as ListReport.summary.reposFetched). */
  reposFetched: number;
  reposWithReadme: number;
  /** Repos with at least one registry command. */
  reposWithCommands: number;
  commands: number;
  commandsByEcosystem: Record<Ecosystem, number>;
  /** Unique (ecosystem, normalizedName). */
  uniquePackages: number;
  unpinned: { count: number; n: number; share: number | null };
  findings: Record<FindingCode, CodeStat>;
  reposByGrade: Record<Grade, number>;
  /** PREREG M1–M7 with PREREG denominators (the headline numbers). */
  prereg: Prereg;
  errors: ErrorStats;
}

export interface ListSummary {
  slug: string;
  title: string;
  input: string;
  auditedAt: string;
  toolVersion: string;
  /** Whether this list's audit ran with a GitHub token (identity / archived / gone checks need it). */
  tokenUsed: boolean;
  grade: Grade;
  stats: Stats;
}

export interface AggregateSummary {
  lists: number;
  /** Repos appearing in several lists are counted once (deduped by canonical owner/name when known, else as linked; first list wins). */
  dedupe: 'repos-by-canonical-else-ref';
  auditedFrom: string | null;
  auditedTo: string | null;
  toolVersion: string;
  /** True only when every list's audit ran with a GitHub token. */
  tokenUsed: boolean;
  grade: Grade;
  stats: Stats;
}

export interface CensusSummary {
  schemaVersion: 1;
  /** The census date folder (YYYY-MM-DD). */
  auditDate: string;
  toolVersion: string;
  /** True when package names of CLAIMABLE / UNREGISTERED commands are withheld in the public copy. */
  namesWithheld: boolean;
  /** False when published with --incomplete: some lists in lists.json have no raw results. */
  complete: boolean;
  /** Slugs in lists.json with no raw results (empty when complete). */
  missingLists: string[];
  lists: ListSummary[];
  aggregate: AggregateSummary;
}

const share = (a: number, n: number): number | null => (n === 0 ? null : a / n);

const metric = (numerator: number, n: number, counts: string, of: string): PreregMetric => ({ numerator, n, share: share(numerator, n), counts, of });

/** D8 "own by manifest": the normalised command name equals a same-ecosystem manifest name, normalised. */
function ownByManifest(cmd: CommandReport, repo: RepoReport): boolean {
  return repo.repo.manifestNames.some(
    (m) => m.ecosystem === cmd.command.ecosystem && normalizeName(m.ecosystem, m.name) === cmd.command.normalizedName,
  );
}

/** PREREG.md M1–M7 over the given repos (already deduped for the aggregate). */
export function computePrereg(repos: RepoReport[]): Prereg {
  const commands = repos.flatMap((r) => r.commands);
  const has = (c: CommandReport, code: FindingCode) => c.findings.some((f) => f.code === code);
  const withCommands = repos.filter((r) => r.commands.length > 0);
  const withReadme = repos.filter((r) => r.repo.readmePath !== null);
  const pipes = repos.flatMap((r) => r.pipeToShell);
  const registered = commands.filter((c) => c.package?.status === 'found');
  const ownOrUnknown = registered.filter((c) => c.role === 'own' || c.role === 'unknown');
  const m5 = repos.flatMap((r) =>
    r.commands.filter((c) => c.role === 'own' && ownByManifest(c, r) && r.repo.canonical !== null && (c.sourceRepoCanonical ?? null) !== null),
  );
  const claimable = new Set(commands.filter((c) => has(c, 'CLAIMABLE')).map((c) => packageKey(c.command.ecosystem, c.command.normalizedName)));
  const ALL = 'all registry commands';
  const REG = 'registered commands';
  return {
    M1: metric(commands.filter((c) => has(c, 'CLAIMABLE')).length, commands.length, 'commands with CLAIMABLE', ALL),
    M1b: metric(withCommands.filter((r) => r.commands.some((c) => has(c, 'CLAIMABLE'))).length, withCommands.length, 'repos with >= 1 CLAIMABLE', 'repos with commands'),
    M1c: { uniqueClaimablePackages: claimable.size, counts: 'distinct (ecosystem, name) with CLAIMABLE' },
    M2: metric(commands.filter((c) => has(c, 'UNREGISTERED')).length, commands.length, 'commands with UNREGISTERED', ALL),
    M3: metric(commands.filter((c) => has(c, 'UNPINNED')).length, commands.length, 'commands with UNPINNED', ALL),
    M4: metric(withReadme.filter((r) => r.findings.some((f) => f.code === 'PIPE_TO_SHELL')).length, withReadme.length, 'repos with >= 1 PIPE_TO_SHELL', 'repos with a README'),
    M4b: metric(pipes.filter((p) => p.mutable).length, pipes.length, 'pipe URLs flagged mutable', 'all pipe URLs'),
    M5: metric(
      m5.filter((c) => has(c, 'IDENTITY_MISMATCH')).length,
      m5.length,
      'own-by-manifest commands with IDENTITY_MISMATCH',
      'own-by-manifest commands with known canonical names on both sides',
    ),
    M6: metric(ownOrUnknown.filter((c) => has(c, 'NO_SOURCE_LINK')).length, ownOrUnknown.length, 'NO_SOURCE_LINK', 'registered own + unknown commands'),
    M7deprecated: metric(registered.filter((c) => has(c, 'DEPRECATED')).length, registered.length, 'DEPRECATED', REG),
    M7new: metric(registered.filter((c) => has(c, 'NEW_PACKAGE')).length, registered.length, 'NEW_PACKAGE', REG),
  };
}

export function computeErrors(repos: RepoReport[]): ErrorStats {
  const reposFailed = repos.filter((r) => r.repo.status === 'error').length;
  return {
    reposFailed,
    lookupsFailed: repos.reduce((n, r) => n + r.commands.filter((c) => !c.package || c.package.status === 'error').length, 0),
    reposFailedShare: share(reposFailed, repos.length),
    flagged: reposFailed * 100 > 5 * repos.length,
  };
}

export function computeStats(repos: RepoReport[]): Stats {
  const commands = repos.flatMap((r) => r.commands);
  const byCode = Object.fromEntries(FINDING_CODES.map((c) => [c, { count: 0, affected: 0 }])) as Record<FindingCode, { count: number; affected: number }>;
  for (const cmd of commands) {
    const seen = new Set<FindingCode>();
    for (const f of cmd.findings) {
      if (REPO_CODES.includes(f.code)) continue;
      byCode[f.code].count++;
      seen.add(f.code);
    }
    for (const c of seen) byCode[c].affected++;
  }
  for (const repo of repos) {
    const seen = new Set<FindingCode>();
    for (const f of repo.findings) {
      if (!REPO_CODES.includes(f.code)) continue;
      byCode[f.code].count++;
      seen.add(f.code);
    }
    for (const c of seen) byCode[c].affected++;
  }
  const findings = Object.fromEntries(
    FINDING_CODES.map((code) => {
      const isRepo = REPO_CODES.includes(code);
      const n = isRepo ? repos.length : commands.length;
      const { count, affected } = byCode[code];
      const stat: CodeStat = { count, affected, n, denominator: isRepo ? 'repos' : 'commands', share: share(affected, n) };
      return [code, stat];
    }),
  ) as Record<FindingCode, CodeStat>;
  const reposByGrade = Object.fromEntries(GRADES.map((g) => [g, 0])) as Record<Grade, number>;
  for (const r of repos) reposByGrade[r.grade]++;
  const unpinned = commands.filter((c) => !c.command.pinned).length;
  return {
    reposLinked: repos.length,
    reposFetched: repos.filter((r) => r.repo.status !== 'error').length,
    reposWithReadme: repos.filter((r) => r.repo.readmePath !== null).length,
    reposWithCommands: repos.filter((r) => r.commands.length > 0).length,
    commands: commands.length,
    commandsByEcosystem: {
      npm: commands.filter((c) => c.command.ecosystem === 'npm').length,
      pypi: commands.filter((c) => c.command.ecosystem === 'pypi').length,
    },
    uniquePackages: new Set(commands.map((c) => packageKey(c.command.ecosystem, c.command.normalizedName))).size,
    unpinned: { count: unpinned, n: commands.length, share: share(unpinned, commands.length) },
    findings,
    reposByGrade,
    prereg: computePrereg(repos),
    errors: computeErrors(repos),
  };
}

/** Repos across lists, each once: keyed by canonical owner/name when known, else as linked (first list wins). */
export function dedupeRepos(reports: ListReport[]): RepoReport[] {
  const seen = new Map<string, RepoReport>();
  for (const report of reports)
    for (const r of report.repos) {
      const key = repoKey(r.repo.canonical ?? r.repo.ref);
      if (!seen.has(key)) seen.set(key, r);
    }
  return [...seen.values()];
}

export interface NamedReport {
  slug: string;
  title: string;
  report: ListReport;
}

export function summarizeCensus(
  date: string,
  lists: NamedReport[],
  gradeList: (repos: RepoReport[]) => Grade,
  namesWithheld: boolean,
  missingLists: string[] = [],
): CensusSummary {
  const versions = [...new Set(lists.map((l) => l.report.tool.version))];
  const toolVersion = versions.join(', ');
  const times = lists.map((l) => l.report.auditedAt).sort();
  const all = dedupeRepos(lists.map((l) => l.report));
  return {
    schemaVersion: 1,
    auditDate: date,
    toolVersion,
    namesWithheld,
    complete: missingLists.length === 0,
    missingLists: [...missingLists],
    lists: lists.map(({ slug, title, report }) => ({
      slug,
      title,
      input: report.source.input,
      auditedAt: report.auditedAt,
      toolVersion: report.tool.version,
      tokenUsed: report.tokenUsed === true,
      grade: report.grade,
      stats: computeStats(report.repos),
    })),
    aggregate: {
      lists: lists.length,
      dedupe: 'repos-by-canonical-else-ref',
      auditedFrom: times[0] ?? null,
      auditedTo: times[times.length - 1] ?? null,
      toolVersion,
      tokenUsed: lists.length > 0 && lists.every((l) => l.report.tokenUsed === true),
      grade: gradeList(all),
      stats: computeStats(all),
    },
  };
}
