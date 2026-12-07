// Slice D owns this directory. Contract: DEFINITIONS.md D8–D10. Pure functions, no I/O.
import { formatRepo, normalizeName, packageKey, sameRepo } from '../names.js';
import { FINDING_CODES, SEVERITY } from '../types.js';
import type {
  CheckContext,
  CommandReport,
  Ecosystem,
  ExtractedCommand,
  Finding,
  FindingCode,
  Grade,
  Occurrence,
  PackageFacts,
  PipeToShell,
  RepoFacts,
  RepoReport,
  Role,
  Summary,
} from '../types.js';
import { HELPERS } from './helpers.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NEW_PACKAGE_WINDOW_MS = 30 * DAY_MS;
const GRADES: readonly Grade[] = ['A', 'B', 'C', 'D', 'F', 'N/A'];

function registryLabel(ecosystem: Ecosystem): string {
  return ecosystem === 'npm' ? 'npm' : 'PyPI';
}

function lineNumbers(occurrences: { line: number }[]): number[] {
  return occurrences.map((o) => o.line);
}

function packageFinding(code: FindingCode, cmd: ExtractedCommand, message: string): Finding {
  return {
    code,
    severity: SEVERITY[code],
    message,
    ecosystem: cmd.ecosystem,
    package: cmd.name,
    lines: lineNumbers(cmd.occurrences),
  };
}

function scopeOf(name: string): string | null {
  if (!name.startsWith('@')) return null;
  const slash = name.indexOf('/');
  return slash > 1 ? name.slice(0, slash) : null;
}

function claimableMessage(cmd: ExtractedCommand): string {
  const reg = registryLabel(cmd.ecosystem);
  if (cmd.ecosystem === 'npm') {
    const scope = scopeOf(cmd.name);
    if (scope) return `No npm package named ${cmd.name} exists, and its scope ${scope} is unowned: anyone can register it.`;
    return `No npm package named ${cmd.name} exists, and no existing name blocks it: anyone can register it.`;
  }
  return `No ${reg} package named ${cmd.name} exists, and the name is valid: anyone can register it.`;
}

function unregisteredMessage(cmd: ExtractedCommand, pkg: PackageFacts): string {
  const reg = registryLabel(cmd.ecosystem);
  const base = `No ${reg} package named ${cmd.name} exists`;
  switch (pkg.claimability) {
    case 'scope-owned': {
      const scope = scopeOf(cmd.name);
      return scope
        ? `${base}; its scope ${scope} is owned, so only the scope owner can publish it.`
        : `${base}; its scope is owned, so only the scope owner can publish it.`;
    }
    case 'similar-name-exists':
      return pkg.similarTo
        ? `${base}; ${reg} would refuse the name because it collides with the existing package ${pkg.similarTo}.`
        : `${base}; ${reg} would refuse the name because it collides with an existing package.`;
    case 'invalid-name':
      return `${base}, and the name is not a valid ${reg} package name.`;
    default:
      return `${base}; whether the name can be registered by someone else could not be checked.`;
  }
}

/** D4 pinning of one occurrence as recorded by the extractor (true / false / null = mixed or unknown). */
function occurrencePinned(occ: Occurrence): boolean | null {
  return occ.pinned ?? null;
}

function linesPhrase(lines: number[]): string {
  if (lines.length === 1) return `line ${lines[0]}`;
  return `lines ${lines.slice(0, -1).join(', ')} and ${lines[lines.length - 1]}`;
}

/** D9 UNPINNED message. Names the occurrences that lack an exact version when some occurrence has one (D4: pinned only if every occurrence is). */
function unpinnedMessage(cmd: ExtractedCommand): string {
  const reg = registryLabel(cmd.ecosystem);
  const verdicts = cmd.occurrences.map((o) => occurrencePinned(o));
  if (verdicts.length > 0 && verdicts.every((v) => v === false)) {
    const how = cmd.version === null ? 'no version is given' : `it is written as "${cmd.version}"`;
    return `The ${reg} package ${cmd.name} is not pinned to an exact version: ${how}.`;
  }
  const loose = [...new Set(cmd.occurrences.filter((_, i) => verdicts[i] === false).map((o) => o.line))];
  const base = `The ${reg} package ${cmd.name} is not pinned to an exact version everywhere it is used`;
  if (loose.length > 0) return `${base}: ${linesPhrase(loose)} ${loose.length === 1 ? 'gives' : 'give'} no exact version.`;
  const all = [...new Set(lineNumbers(cmd.occurrences))];
  return all.length > 0 ? `${base}: not every occurrence gives one (${linesPhrase(all)}).` : `${base}.`;
}

/** D8 "own by manifest": normalised command name equals a same-ecosystem manifest name, normalised. */
export function isOwnByManifest(cmd: ExtractedCommand, repo: RepoFacts): boolean {
  return repo.manifestNames.some(
    (m) => m.ecosystem === cmd.ecosystem && normalizeName(m.ecosystem, m.name) === cmd.normalizedName,
  );
}

function roleOf(cmd: ExtractedCommand, repo: RepoFacts | null, ctx: CheckContext): { role: Role; ownByManifest: boolean } {
  if (repo) {
    if (isOwnByManifest(cmd, repo)) return { role: 'own', ownByManifest: true };
    // D8: the source link resolves to the repo's canonical name, or names the repo as linked (GitHub redirects a renamed repo).
    if (sameRepo(ctx.sourceRepoCanonical, repo.canonical ?? repo.ref) || sameRepo(ctx.sourceRepoCanonical, repo.ref)) {
      return { role: 'own', ownByManifest: false };
    }
  }
  if (HELPERS.has(packageKey(cmd.ecosystem, cmd.normalizedName))) return { role: 'helper', ownByManifest: false };
  return { role: 'unknown', ownByManifest: false };
}

/** D9 IDENTITY_MISMATCH: every fact must be known; any unknown → no finding. */
function identityMismatch(pkg: PackageFacts, repo: RepoFacts, ctx: CheckContext): boolean {
  const source = ctx.sourceRepoCanonical;
  if (pkg.status !== 'found' || pkg.sourceRepo === null) return false;
  if (source === null || repo.canonical === null || repo.isFork === null) return false;
  if (sameRepo(source, repo.canonical)) return false;
  // The pipeline passes the unresolved link when it equals the repo as linked (renamed repo): same repo, no finding.
  if (sameRepo(source, repo.ref)) return false;
  if (repo.isFork) {
    if (repo.parent === null) return false; // fork parent unknown
    if (sameRepo(source, repo.parent)) return false;
  }
  return true;
}

/** D8 + D9: role and findings for one command. `repo` is null for `check` (no repo context → role is 'helper' if allowlisted, else 'unknown'). */
export function checkCommand(cmd: ExtractedCommand, pkg: PackageFacts | null, repo: RepoFacts | null, ctx: CheckContext): CommandReport {
  const { role, ownByManifest } = roleOf(cmd, repo, ctx);
  const findings: Finding[] = [];
  const reg = registryLabel(cmd.ecosystem);

  if (pkg && pkg.status === 'not-found') {
    if (pkg.claimability === 'claimable') findings.push(packageFinding('CLAIMABLE', cmd, claimableMessage(cmd)));
    else findings.push(packageFinding('UNREGISTERED', cmd, unregisteredMessage(cmd, pkg)));
  }

  if (pkg && pkg.status === 'found') {
    if (ownByManifest && repo && identityMismatch(pkg, repo, ctx)) {
      const source = formatRepo(ctx.sourceRepoCanonical!);
      const here = formatRepo(repo.canonical!);
      const parent = repo.isFork && repo.parent ? ` or its fork parent ${formatRepo(repo.parent)}` : '';
      findings.push(
        packageFinding(
          'IDENTITY_MISMATCH',
          cmd,
          `The ${reg} package ${cmd.name} matches this repo's manifest name, but its source link points to ${source}, not to ${here}${parent}.`,
        ),
      );
    }

    if ((role === 'own' || role === 'unknown') && pkg.sourceUrl === null && pkg.sourceRepo === null) {
      findings.push(packageFinding('NO_SOURCE_LINK', cmd, `The ${reg} package ${cmd.name} declares no source repository.`));
    }

    if (pkg.createdAt !== null) {
      const created = Date.parse(pkg.createdAt);
      if (!Number.isNaN(created)) {
        const age = ctx.now.getTime() - created;
        if (age >= 0 && age < NEW_PACKAGE_WINDOW_MS) {
          const days = Math.floor(age / DAY_MS);
          const when = days === 0 ? 'less than a day' : days === 1 ? '1 day' : `${days} days`;
          findings.push(
            packageFinding(
              'NEW_PACKAGE',
              cmd,
              `The ${reg} package ${cmd.name} was first published ${when} before this audit (${new Date(created).toISOString().slice(0, 10)}).`,
            ),
          );
        }
      }
    }

    if (pkg.deprecated === true) {
      const msg =
        cmd.ecosystem === 'npm'
          ? `The latest version of the npm package ${cmd.name} is marked deprecated.`
          : `Every release of the PyPI package ${cmd.name} is yanked.`;
      findings.push(packageFinding('DEPRECATED', cmd, msg));
    }
  }

  if (!cmd.pinned) findings.push(packageFinding('UNPINNED', cmd, unpinnedMessage(cmd)));

  if (pkg && pkg.status === 'found' && cmd.ecosystem === 'npm' && role === 'own' && pkg.provenance === false) {
    findings.push(packageFinding('NO_PROVENANCE', cmd, `The latest version of the npm package ${cmd.name} has no provenance attestation.`));
  }

  return { command: cmd, role, package: pkg, sourceRepoCanonical: ctx.sourceRepoCanonical, findings };
}

/** D9 PIPE_TO_SHELL. */
export function checkPipe(p: PipeToShell): Finding {
  const where = p.url ? `from ${p.url}` : 'from a URL';
  const mutability = p.mutable
    ? 'and the URL is not pinned to a commit or version tag, so its content can change'
    : 'and the URL is pinned to a commit or version tag';
  return {
    code: 'PIPE_TO_SHELL',
    severity: SEVERITY.PIPE_TO_SHELL,
    message: `A script downloaded ${where} is piped straight into a shell, ${mutability}.`,
    ecosystem: null,
    package: null,
    lines: lineNumbers(p.occurrences),
  };
}

function repoFinding(code: FindingCode, message: string): Finding {
  return { code, severity: SEVERITY[code], message, ecosystem: null, package: null, lines: [] };
}

/** D9 repo-level findings (REPO_ARCHIVED, REPO_GONE). */
export function checkRepo(repo: RepoFacts): Finding[] {
  const name = formatRepo(repo.ref);
  const findings: Finding[] = [];
  if (repo.archived === true) findings.push(repoFinding('REPO_ARCHIVED', `The repo ${name} is archived on GitHub.`));
  if (repo.status === 'not-found') findings.push(repoFinding('REPO_GONE', `The repo ${name} returns 404: it no longer exists or is not public.`));
  return findings;
}

function allFindings(report: Omit<RepoReport, 'grade'>): Finding[] {
  return [...report.findings, ...report.commands.flatMap((c) => c.findings)];
}

/** D10 repo grade from all its findings (command + repo-level). */
export function gradeRepo(report: Omit<RepoReport, 'grade'>): Grade {
  if (report.commands.length === 0 && report.pipeToShell.length === 0) return 'N/A';
  const findings = allFindings(report);
  if (findings.length === 0) return 'A';
  const has = (code: FindingCode) => findings.some((f) => f.code === code);
  if (has('CLAIMABLE')) return 'F';
  if (has('UNREGISTERED') || has('IDENTITY_MISMATCH')) return 'D';
  if (findings.some((f) => f.severity !== 'low' && f.severity !== 'info')) return 'C';
  return 'B';
}

/** D10 list grade. */
export function gradeList(repos: RepoReport[]): Grade {
  const graded = repos.filter((r) => r.grade !== 'N/A');
  if (graded.length === 0) return 'N/A';
  const bad = graded.filter((r) => r.grade === 'D' || r.grade === 'F').length;
  const n = graded.length;
  // Integer comparisons: bad/n < k% ⇔ bad*100 < k*n.
  if (bad * 100 < 1 * n) return 'A';
  if (bad * 100 < 3 * n) return 'B';
  if (bad * 100 < 7 * n) return 'C';
  if (bad * 100 < 15 * n) return 'D';
  return 'F';
}

export function summarize(repos: RepoReport[], reposLinked: number): Summary {
  const commandsByEcosystem: Record<Ecosystem, number> = { npm: 0, pypi: 0 };
  const findingsByCode = Object.fromEntries(FINDING_CODES.map((c) => [c, 0])) as Record<FindingCode, number>;
  const reposByGrade = Object.fromEntries(GRADES.map((g) => [g, 0])) as Record<Grade, number>;
  const packages = new Set<string>();
  let commands = 0;
  let pipeToShell = 0;

  for (const r of repos) {
    for (const c of r.commands) {
      commands++;
      commandsByEcosystem[c.command.ecosystem]++;
      packages.add(packageKey(c.command.ecosystem, c.command.normalizedName));
      for (const f of c.findings) findingsByCode[f.code]++;
    }
    for (const f of r.findings) findingsByCode[f.code]++;
    reposByGrade[r.grade]++;
    pipeToShell += r.pipeToShell.length;
  }

  return {
    reposLinked,
    reposFetched: repos.filter((r) => r.repo.status !== 'error').length,
    reposWithReadme: repos.filter((r) => r.repo.readmePath !== null).length,
    reposWithCommands: repos.filter((r) => r.commands.length > 0).length,
    commands,
    commandsByEcosystem,
    uniquePackages: packages.size,
    findingsByCode,
    reposByGrade,
    pipeToShell,
    reposFailed: repos.filter((r) => r.repo.status === 'error').length,
    lookupsFailed: repos.reduce((n, r) => n + r.commands.filter((c) => !c.package || c.package.status === 'error').length, 0),
  };
}
