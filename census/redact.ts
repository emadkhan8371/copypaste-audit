// Disclosure redaction (slice G, PLAN.md §5 / §12 default, REPAIRS G1/L3). Without --reveal the public copy
// withholds every command with a CLAIMABLE or UNREGISTERED finding.
//
// The public view is BUILT, never scrubbed: every published field is copied explicitly from the raw report.
// - A withheld command is published as `{ withheld: true, ecosystem, role, codes }` only: no name, message,
//   lines, occurrence text or package facts.
// - A repo whose owner/name (as linked, canonical or fork parent) contains a withheld name, compared
//   case-insensitively with separators ignored, is published as `withheld repo #n`, with no ref.
// - Free text copied from a README or built from names (occurrence text, finding messages, skipped raw text,
//   pipe-to-shell URLs) is copied whole, or replaced whole by WITHHELD when it contains a withheld name
//   (same comparison). Manifest names containing a withheld name are dropped.
// - Source links (a package's sourceUrl / sourceRepo and the command's sourceRepoCanonical) can name a
//   withheld repo: when any of them contains a withheld name, sourceUrl becomes WITHHELD (still non-null,
//   so it never reads as "no source link") and sourceRepo / sourceRepoCanonical become null.
// - Other structured fields (enums, numbers, dates, the rest of the package facts of a command that is not
//   withheld, and the command's own name) are copied as they are.
import { repoKey } from '../src/names.js';
import type {
  CommandReport,
  Ecosystem,
  Finding,
  FindingCode,
  Grade,
  ListReport,
  ListSource,
  Occurrence,
  PackageFacts,
  PipeToShell,
  RepoFacts,
  RepoRef,
  RepoReport,
  Role,
  SkippedCommand,
  Summary,
} from '../src/types.js';

export const WITHHELD = '[withheld until disclosure]';

export function isWithheldCommand(c: CommandReport): boolean {
  return c.findings.some((f) => f.code === 'CLAIMABLE' || f.code === 'UNREGISTERED');
}

// ───────────────────────────── Public view types ─────────────────────────────

/** A command with a CLAIMABLE or UNREGISTERED finding, as published before disclosure. */
export interface WithheldCommand {
  withheld: true;
  ecosystem: Ecosystem;
  role: Role;
  /** Unique finding codes of the command, in finding order. */
  codes: FindingCode[];
}

/**
 * Registry facts as published. Same shape as PackageFacts, except that `sourceUrl` is WITHHELD (and
 * `sourceRepo` null) when the source link names a withheld package or repo.
 */
export type PublicPackageFacts = PackageFacts;

export type PublicCommand = CommandReport | WithheldCommand;

export type PublicRepoFacts = Omit<RepoFacts, 'readme'>;

/** A repo whose name contains a withheld package name. */
export interface WithheldRepoFacts {
  withheld: true;
  /** `withheld repo #n`, numbered across the whole census. */
  label: string;
  status: RepoFacts['status'];
  readmePath: string | null;
  archived: boolean | null;
  isFork: boolean | null;
}

export interface PublicRepoReport {
  repo: PublicRepoFacts | WithheldRepoFacts;
  commands: PublicCommand[];
  pipeToShell: PipeToShell[];
  skipped: SkippedCommand[];
  findings: Finding[];
  grade: Grade;
}

export interface PublicListReport {
  schemaVersion: 1;
  tool: { name: 'copypaste-audit'; version: string };
  auditedAt: string;
  tokenUsed: boolean;
  source: ListSource;
  repos: PublicRepoReport[];
  summary: Summary;
  grade: Grade;
}

export const isWithheld = (c: PublicCommand): c is WithheldCommand => 'withheld' in c && c.withheld === true;
export const isWithheldRepo = (r: PublicRepoFacts | WithheldRepoFacts): r is WithheldRepoFacts => 'withheld' in r && r.withheld === true;

// ───────────────────────────── Withheld names ─────────────────────────────

/**
 * `owner/name` (as linked, and canonical when known) of every repo with a withheld command, lowercased.
 * Such a repo is withheld, so its name must not reach the output through any text either
 * (e.g. its own package's source link, a pipe-to-shell URL into it).
 */
export function withheldRepoNames(repos: RepoReport[]): string[] {
  const names = new Set<string>();
  for (const r of repos)
    if (r.commands.some(isWithheldCommand))
      for (const x of [r.repo.ref, r.repo.canonical]) if (x) names.add(`${x.owner}/${x.name}`.toLowerCase());
  return [...names];
}

/**
 * Lowercased name forms of every withheld command across all reports (a name withheld in one list is
 * withheld in all): command name and normalised name, the package's name and normalised name, and for a
 * CLAIMABLE scoped name its scope (the scope is unowned: it is what someone would register). Plus the
 * `owner/name` of every repo with a withheld command (`withheldRepoNames`).
 */
export function withheldNames(reports: ListReport[]): string[] {
  const names = new Set<string>();
  for (const report of reports) for (const n of withheldRepoNames(report.repos)) names.add(n);
  for (const report of reports)
    for (const repo of report.repos)
      for (const c of repo.commands)
        if (isWithheldCommand(c)) {
          const forms = [c.command.name, c.command.normalizedName];
          if (c.package) forms.push(c.package.name, c.package.normalizedName);
          for (const f of forms) names.add(f.toLowerCase());
          if (c.findings.some((f) => f.code === 'CLAIMABLE')) {
            for (const f of forms) {
              const scope = /^@([^/]+)\//.exec(f);
              if (scope) names.add(scope[1]!.toLowerCase());
            }
          }
        }
  // A name with no letter or digit would match everything; extraction never yields one.
  return [...names].filter((n) => /[a-z0-9]/.test(n));
}

/** Case-insensitive, separators ignored: only letters and digits are compared. */
const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

class Needles {
  private readonly folded: string[];
  constructor(names: string[]) {
    this.folded = [...new Set(names.map(fold).filter((n) => n.length > 0))];
  }
  /** True when `text` contains any withheld name (case-insensitive, separators ignored). */
  hit(text: string | null | undefined): boolean {
    if (!text) return false;
    const t = fold(text);
    return this.folded.some((n) => t.includes(n));
  }
  /** `text` whole, or WITHHELD when it contains a withheld name. */
  text(text: string): string {
    return this.hit(text) ? WITHHELD : text;
  }
}

// ───────────────────────────── Construction ─────────────────────────────

const ref = (r: RepoRef): RepoRef => ({ owner: r.owner, name: r.name });
const refOrNull = (r: RepoRef | null): RepoRef | null => (r === null ? null : ref(r));
const refText = (r: RepoRef | null) => (r ? `${r.owner}/${r.name}` : null);

function occurrence(o: Occurrence, n: Needles): Occurrence {
  return { line: o.line, text: n.text(o.text), context: o.context };
}

/** A finding of a published command or a repo-level finding. `package` is the published command's own name (or null). */
function finding(f: Finding, n: Needles): Finding {
  return {
    code: f.code,
    severity: f.severity,
    message: n.text(f.message),
    ecosystem: f.ecosystem,
    package: f.package,
    lines: [...f.lines],
  };
}

/** Registry facts of a command that is not withheld, copied field by field; `sourceWithheld` withholds the source link. */
function packageFacts(p: PackageFacts, sourceWithheld: boolean): PublicPackageFacts {
  return {
    ecosystem: p.ecosystem,
    name: p.name,
    normalizedName: p.normalizedName,
    status: p.status,
    claimability: p.claimability,
    similarTo: p.similarTo,
    sourceUrl: sourceWithheld && p.sourceUrl !== null ? WITHHELD : p.sourceUrl,
    sourceRepo: sourceWithheld ? null : refOrNull(p.sourceRepo),
    createdAt: p.createdAt,
    latestVersion: p.latestVersion,
    deprecated: p.deprecated,
    provenance: p.provenance,
  };
}

function command(c: CommandReport, n: Needles): PublicCommand {
  if (isWithheldCommand(c)) {
    return { withheld: true, ecosystem: c.command.ecosystem, role: c.role, codes: [...new Set(c.findings.map((f) => f.code))] };
  }
  const cmd = c.command;
  const canonical = c.sourceRepoCanonical ?? null;
  const sourceWithheld = n.hit(c.package?.sourceUrl) || n.hit(refText(c.package?.sourceRepo ?? null)) || n.hit(refText(canonical));
  return {
    command: {
      kind: cmd.kind,
      ecosystem: cmd.ecosystem,
      // A command that is not withheld keeps its name, even when a withheld name is part of it (G1 ruling).
      name: cmd.name,
      normalizedName: cmd.normalizedName,
      version: cmd.version,
      pinned: cmd.pinned,
      runner: cmd.runner,
      occurrences: cmd.occurrences.map((o) => occurrence(o, n)),
    },
    role: c.role,
    package: c.package === null ? null : packageFacts(c.package, sourceWithheld),
    sourceRepoCanonical: sourceWithheld ? null : refOrNull(canonical),
    findings: c.findings.map((f) => finding(f, n)),
  };
}

function pipe(p: PipeToShell, n: Needles): PipeToShell {
  return { kind: p.kind, url: p.url === null ? null : n.text(p.url), mutable: p.mutable, occurrences: p.occurrences.map((o) => occurrence(o, n)) };
}

function skipped(s: SkippedCommand, n: Needles): SkippedCommand {
  return { kind: s.kind, reason: s.reason, raw: n.text(s.raw), line: s.line };
}

function repoHit(repo: Omit<RepoFacts, 'readme'>, n: Needles): boolean {
  return n.hit(refText(repo.ref)) || n.hit(refText(repo.canonical)) || n.hit(refText(repo.parent));
}

/** True when the repo as linked, its canonical name or its fork parent contains a withheld name. */
export function repoIsWithheld(repo: Omit<RepoFacts, 'readme'>, names: string[]): boolean {
  return repoHit(repo, new Needles(names));
}

function repoReport(r: RepoReport, n: Needles, label: () => string): PublicRepoReport {
  const f = r.repo;
  // Rule: a published repo name plus a withheld finding points straight at the
  // README line, so ANY repo with a withheld command is withheld too, not only repos whose name hits.
  const repo: PublicRepoFacts | WithheldRepoFacts = repoHit(f, n) || r.commands.some(isWithheldCommand)
    ? { withheld: true, label: label(), status: f.status, readmePath: f.readmePath, archived: f.archived, isFork: f.isFork }
    : {
        ref: ref(f.ref),
        canonical: refOrNull(f.canonical),
        status: f.status,
        readmePath: f.readmePath,
        manifestNames: f.manifestNames.filter((m) => !n.hit(m.name)).map((m) => ({ ecosystem: m.ecosystem, name: m.name })),
        archived: f.archived,
        isFork: f.isFork,
        parent: refOrNull(f.parent),
        pushedAt: f.pushedAt,
      };
  // Rule: inside a withheld repo nothing identifying is published. Every command (even a
  // registered sibling package, which would identify the repo through the registry) becomes the
  // codes-only stub; pipe URLs, skipped text and finding messages become the marker; no line numbers.
  if ('withheld' in repo) {
    return {
      repo,
      commands: r.commands.map((c) => ({ withheld: true as const, ecosystem: c.command.ecosystem, role: c.role, codes: [...new Set(c.findings.map((f) => f.code))] })),
      pipeToShell: r.pipeToShell.map((p) => ({ kind: p.kind, url: p.url === null ? null : WITHHELD, mutable: p.mutable, occurrences: [] })),
      skipped: r.skipped.map((x) => ({ kind: x.kind, reason: x.reason, raw: WITHHELD, line: 0 })),
      findings: r.findings.map((x) => ({ code: x.code, severity: x.severity, message: WITHHELD, ecosystem: null, package: null, lines: [] })),
      grade: r.grade,
    };
  }
  return {
    repo,
    commands: r.commands.map((c) => command(c, n)),
    pipeToShell: r.pipeToShell.map((p) => pipe(p, n)),
    skipped: r.skipped.map((s) => skipped(s, n)),
    findings: r.findings.map((x) => finding(x, n)),
    grade: r.grade,
  };
}

/**
 * Public copy of a report, built field by field (see the header). `names` are the withheld name forms
 * (`withheldNames` over every list). `repoNumbers` maps repoKey(ref) → n for `withheld repo #n`, so a repo
 * gets the same number in every list (`withheldRepoNumbers`); a withheld repo missing from it is numbered
 * after the largest number in it.
 */
export function redactReport(report: ListReport, names: string[], repoNumbers: Map<string, number> = new Map()): PublicListReport {
  // The names of this report's repos with a withheld command are always withheld, even if the caller's list lacks them.
  const n = new Needles([...names, ...withheldRepoNames(report.repos)]);
  let next = Math.max(0, ...repoNumbers.values());
  const local = new Map<string, number>();
  return {
    schemaVersion: report.schemaVersion,
    tool: { name: report.tool.name, version: report.tool.version },
    auditedAt: report.auditedAt,
    tokenUsed: report.tokenUsed === true,
    source: { input: report.source.input, kind: report.source.kind, repo: refOrNull(report.source.repo) },
    repos: report.repos.map((r) =>
      repoReport(r, n, () => {
        const key = repoKey(r.repo.ref);
        let num = repoNumbers.get(key) ?? local.get(key);
        if (num === undefined) {
          num = ++next;
          local.set(key, num);
        }
        return `withheld repo #${num}`;
      }),
    ),
    // Counts only (no names): copied as they are.
    summary: structuredClone(report.summary),
    grade: report.grade,
  };
}

/** Census-wide numbering of withheld repos, in list order then repo order (first appearance wins). */
export function withheldRepoNumbers(reports: ListReport[], names: string[]): Map<string, number> {
  const n = new Needles([...names, ...reports.flatMap((r) => withheldRepoNames(r.repos))]);
  const numbers = new Map<string, number>();
  for (const report of reports)
    for (const r of report.repos) {
      const key = repoKey(r.repo.ref);
      if (!numbers.has(key) && (repoHit(r.repo, n) || r.commands.some(isWithheldCommand))) numbers.set(key, numbers.size + 1);
    }
  return numbers;
}
