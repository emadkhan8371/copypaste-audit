// Slice E owns this directory.
import { formatRepo } from '../names.js';
import { FINDING_CODES, SEVERITY } from '../types.js';
import type { CheckResult, CommandReport, Finding, FindingCode, Grade, ListReport, RepoReport, Severity } from '../types.js';

export interface RenderOptions {
  color: boolean;
  /** Show every repo, not only those with findings. */
  verbose?: boolean;
  /**
   * Whether a GitHub token was used for the audit. When undefined it is taken from `report.tokenUsed`
   * (or inferred from the report: without a token every repo has canonical, archived and isFork unknown, D7).
   */
  tokenUsed?: boolean;
}

// ───────────────────────────── shared helpers ─────────────────────────────

const SEVERITY_RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

/** Display order of repos: worst grade first, then A and N/A. */
const GRADE_ORDER: Grade[] = ['F', 'D', 'C', 'B', 'A', 'N/A'];

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
} as const;

type Paint = (code: keyof typeof ANSI, text: string) => string;

function painter(color: boolean): Paint {
  return (code, text) => (color ? `${ANSI[code]}${text}${ANSI.reset}` : text);
}

const SEVERITY_COLOR: Record<Severity, keyof typeof ANSI> = {
  critical: 'red',
  high: 'red',
  medium: 'yellow',
  low: 'cyan',
  info: 'dim',
};

const GRADE_COLOR: Record<Grade, keyof typeof ANSI> = {
  A: 'green',
  B: 'green',
  C: 'yellow',
  D: 'red',
  F: 'red',
  'N/A': 'dim',
};

/** Bidi overrides/isolates and zero-width characters (Trojan-Source spoofing): removed from printed text. */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/**
 * README-derived text is untrusted: drop bidi / zero-width characters and flatten control characters
 * (ANSI escapes, newlines, U+2028/2029 line separators) to a space before printing.
 */
function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
}

/** Characters JSON output writes as \uXXXX: C1 controls (with DEL) and the bidi / zero-width / line-separator set. */
// eslint-disable-next-line no-control-regex
const JSON_ESCAPE = /[\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;

function repoFindings(repo: RepoReport): Finding[] {
  return [...repo.commands.flatMap((c) => c.findings), ...repo.findings];
}

/** Stable sort, most severe first. */
function bySeverity(findings: Finding[]): Finding[] {
  return findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => SEVERITY_RANK[b.f.severity] - SEVERITY_RANK[a.f.severity] || a.i - b.i)
    .map((x) => x.f);
}

/** Stable sort, worst grade first (F, D, C, B, A, N/A); ties keep list order. */
function byGrade(repos: RepoReport[]): RepoReport[] {
  return repos
    .map((r, i) => ({ r, i }))
    .sort((a, b) => GRADE_ORDER.indexOf(a.r.grade) - GRADE_ORDER.indexOf(b.r.grade) || a.i - b.i)
    .map((x) => x.r);
}

function countByCode(findings: Finding[]): Record<FindingCode, number> {
  const out = Object.fromEntries(FINDING_CODES.map((c) => [c, 0])) as Record<FindingCode, number>;
  for (const f of findings) out[f.code]++;
  return out;
}

function linesText(lines: number[]): string {
  return lines.map((l) => `L${l}`).join(', ');
}

function packageText(f: Finding): string | null {
  if (!f.package) return null;
  return f.ecosystem ? `${f.ecosystem}:${f.package}` : f.package;
}

function inferTokenUsed(report: ListReport): boolean {
  return report.repos.some((r) => r.repo.canonical !== null || r.repo.archived !== null || r.repo.isFork !== null);
}

/** A command whose registry lookup ended in a network / 5xx error: nothing about the package was checked. */
function lookupFailed(c: CommandReport): boolean {
  return c.package?.status === 'error';
}

function packageLines(c: CommandReport): number[] {
  return c.command.occurrences.map((o) => o.line);
}

const REPO_NOT_CHECKED = 'could not be fetched (network error); nothing in it was checked';
const LOOKUP_NOT_CHECKED = 'registry lookup failed (network error); whether the package exists or can be registered is unknown';

/** One entry per errored repo and per errored lookup in a list. */
interface NotChecked {
  repo: string | null;
  pkg: string | null;
  reason: string;
  lines: number[];
}

function listNotChecked(report: ListReport): NotChecked[] {
  const out: NotChecked[] = [];
  for (const r of report.repos) {
    const name = formatRepo(r.repo.ref);
    if (r.repo.status === 'error') out.push({ repo: name, pkg: null, reason: REPO_NOT_CHECKED, lines: [] });
    for (const c of r.commands.filter(lookupFailed)) {
      out.push({ repo: name, pkg: `${c.command.ecosystem}:${c.command.name}`, reason: LOOKUP_NOT_CHECKED, lines: packageLines(c) });
    }
  }
  return out;
}

function notCheckedLine(n: NotChecked, paint: Paint): string {
  const parts = [paint('red', 'NOT CHECKED')];
  if (n.repo) parts.push(clean(n.repo));
  if (n.pkg) parts.push(clean(n.pkg));
  parts.push(n.reason);
  if (n.lines.length) parts.push(`(${linesText(n.lines)})`);
  return `   ${parts.join('  ')}`;
}

const PARTIAL_NO_FINDINGS = 'No findings in what was checked; some items were not checked (see "Not checked").';

// ───────────────────────────── terminal ─────────────────────────────

function findingLine(f: Finding, paint: Paint): string {
  const parts = [paint(SEVERITY_COLOR[f.severity], f.code)];
  const pkg = packageText(f);
  if (pkg) parts.push(clean(pkg));
  parts.push(clean(f.message));
  if (f.lines.length) parts.push(`(${linesText(f.lines)})`);
  return `   ${parts.join('  ')}`;
}

function codeTable(counts: Record<FindingCode, number>, paint: Paint, partial = false): string[] {
  const rows = FINDING_CODES.filter((c) => counts[c] > 0);
  if (!rows.length) return [partial ? PARTIAL_NO_FINDINGS : 'No findings.'];
  const codeW = Math.max(4, ...rows.map((c) => c.length));
  const sevW = Math.max(8, ...rows.map((c) => SEVERITY[c].length));
  const countW = Math.max(5, ...rows.map((c) => String(counts[c]).length));
  const out = ['Findings by code', `  ${'CODE'.padEnd(codeW)}  ${'SEVERITY'.padEnd(sevW)}  ${'COUNT'.padStart(countW)}`];
  for (const c of rows) {
    const sev = SEVERITY[c];
    out.push(`  ${paint(SEVERITY_COLOR[sev], c.padEnd(codeW))}  ${sev.padEnd(sevW)}  ${String(counts[c]).padStart(countW)}`);
  }
  return out;
}

const TOKEN_FOOTER = 'No GitHub token: identity, archived and fork checks need GITHUB_TOKEN (or GH_TOKEN).';

export function renderTerminal(report: ListReport, opts: RenderOptions): string {
  const paint = painter(opts.color);
  const out: string[] = [];
  out.push(paint('bold', `${report.tool.name} ${report.tool.version}`));
  out.push(`Source:   ${clean(report.source.input)}`);
  out.push(`Audited:  ${report.auditedAt.slice(0, 10)}`);
  const s = report.summary;
  const notChecked = listNotChecked(report);
  const reposFailed = s.reposFailed || report.repos.filter((r) => r.repo.status === 'error').length;
  const lookupsFailed = s.lookupsFailed || notChecked.filter((n) => n.pkg !== null).length;
  out.push(
    reposFailed > 0
      ? `Repos:    ${s.reposFetched} fetched (${reposFailed} failed) of ${s.reposLinked} linked`
      : `Repos:    ${s.reposFetched} audited of ${s.reposLinked} linked`,
  );
  if (lookupsFailed > 0) out.push(`Lookups:  ${lookupsFailed} package lookup(s) failed: not checked`);
  out.push(`Grade:    ${paint(GRADE_COLOR[report.grade], report.grade)}`);
  out.push('');

  const all = report.repos.flatMap(repoFindings);
  out.push(...codeTable(countByCode(all), paint, notChecked.length > 0 || reposFailed > 0 || lookupsFailed > 0));

  const shown = byGrade(report.repos).filter((r) => opts.verbose || repoFindings(r).length > 0);
  if (shown.length) {
    out.push('');
    out.push(opts.verbose ? 'Repos' : 'Repos with findings');
    for (const repo of shown) {
      out.push(`${paint(GRADE_COLOR[repo.grade], repo.grade)}  ${clean(formatRepo(repo.repo.ref))}`);
      for (const f of bySeverity(repoFindings(repo))) out.push(findingLine(f, paint));
    }
  }

  if (notChecked.length) {
    out.push('');
    out.push('Not checked');
    for (const n of notChecked) out.push(notCheckedLine(n, paint));
  }

  const tokenUsed = opts.tokenUsed ?? (report.tokenUsed || inferTokenUsed(report));
  if (!tokenUsed) {
    out.push('');
    out.push(paint('dim', TOKEN_FOOTER));
  }
  return `${out.join('\n')}\n`;
}

export function renderCheck(result: CheckResult, opts: RenderOptions): string {
  const paint = painter(opts.color);
  const out: string[] = [];
  out.push(paint('bold', 'copypaste-audit check'));
  out.push(`Command:  ${clean(result.input)}`);
  out.push(
    `Found:    ${result.commands.length} registry command(s), ${result.pipeToShell.length} pipe-to-shell, ${result.skipped.length} skipped`,
  );
  const failed = result.commands.filter(lookupFailed);
  if (failed.length) out.push(`Lookups:  ${failed.length} failed: not checked`);
  out.push('');

  const all = [...result.commands.flatMap((c) => c.findings), ...result.findings];
  out.push(...codeTable(countByCode(all), paint, failed.length > 0));

  if (all.length) {
    out.push('');
    out.push('Findings');
    for (const f of bySeverity(all)) out.push(findingLine(f, paint));
  }

  if (failed.length) {
    out.push('');
    out.push('Not checked');
    for (const c of failed) {
      const n = { repo: null, pkg: `${c.command.ecosystem}:${c.command.name}`, reason: LOOKUP_NOT_CHECKED, lines: packageLines(c) };
      out.push(notCheckedLine(n, paint));
    }
  }

  if (result.skipped.length) {
    out.push('');
    out.push('Skipped');
    for (const s of result.skipped) out.push(`   [${s.reason}]  ${clean(s.raw)}`);
  }

  if (!result.commands.length && !result.pipeToShell.length) {
    out.push('');
    out.push('No registry command or pipe-to-shell found in this text.');
  }
  // `check` never uses a GitHub token and has no repo context, so the token footer does not apply.
  return `${out.join('\n')}\n`;
}

// ───────────────────────────── JSON ─────────────────────────────

/**
 * Pretty JSON of any value (2-space indent, trailing newline, key order as built). C1 controls and
 * bidi / zero-width / line-separator characters are written as \uXXXX escapes so a terminal or
 * editor showing the raw JSON cannot be spoofed. Used for list reports and `check --json`.
 */
export function renderJsonValue(value: unknown): string {
  const text = JSON.stringify(value, null, 2).replace(JSON_ESCAPE, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `${text}\n`;
}

/** Stable, pretty JSON of the report (2-space indent, trailing newline). */
export function renderJson(report: ListReport): string {
  return renderJsonValue(report);
}

// ───────────────────────────── Markdown ─────────────────────────────

/**
 * A Markdown table cell: newlines and control characters flattened, every pipe escaped, and every
 * backslash directly before a pipe escaped too (so a message `a \| b` cannot end the cell early).
 */
function cell(text: string): string {
  return clean(text)
    .replace(/(\\*)\|/g, (_m, slashes: string) => `${slashes.replace(/\\/g, '\\\\')}\\|`)
    .trim();
}

export function renderMarkdown(report: ListReport): string {
  const s = report.summary;
  const notChecked = listNotChecked(report);
  const reposFailed = s.reposFailed || report.repos.filter((r) => r.repo.status === 'error').length;
  const lookupsFailed = s.lookupsFailed || notChecked.filter((n) => n.pkg !== null).length;
  const out: string[] = [];
  out.push('# copypaste-audit report');
  out.push('');
  out.push(`**List grade: ${report.grade}**`);
  out.push('');
  out.push('| | |');
  out.push('| --- | --- |');
  out.push(`| Source | ${cell(report.source.input)} |`);
  out.push(`| Audited | ${cell(report.auditedAt)} |`);
  out.push(`| Tool | ${cell(`${report.tool.name} ${report.tool.version}`)} |`);
  out.push(`| List grade | ${report.grade} |`);
  out.push(`| Repos linked | ${s.reposLinked} |`);
  out.push(`| Repos fetched | ${s.reposFetched} |`);
  out.push(`| Repos failed (not checked) | ${reposFailed} |`);
  out.push(`| Repos with a README | ${s.reposWithReadme} |`);
  out.push(`| Repos with install commands | ${s.reposWithCommands} |`);
  out.push(`| Registry commands | ${s.commands} (npm ${s.commandsByEcosystem.npm}, PyPI ${s.commandsByEcosystem.pypi}) |`);
  out.push(`| Unique packages | ${s.uniquePackages} |`);
  out.push(`| Package lookups failed (not checked) | ${lookupsFailed} |`);
  out.push(`| Pipe-to-shell | ${s.pipeToShell} |`);
  out.push(`| Repos by grade | ${GRADE_ORDER.map((g) => `${g} ${s.reposByGrade[g]}`).join(', ')} |`);
  out.push(`| GitHub token | ${report.tokenUsed ? 'used' : 'not used: identity, archived and fork checks need GITHUB_TOKEN'} |`);
  out.push('');

  out.push('## Findings by code');
  out.push('');
  const rows = FINDING_CODES.filter((c) => s.findingsByCode[c] > 0);
  if (rows.length) {
    out.push('| Code | Severity | Count |');
    out.push('| --- | --- | ---: |');
    for (const c of rows) out.push(`| ${c} | ${SEVERITY[c]} | ${s.findingsByCode[c]} |`);
  } else {
    out.push(notChecked.length > 0 || reposFailed > 0 || lookupsFailed > 0 ? PARTIAL_NO_FINDINGS : 'No findings.');
  }
  out.push('');

  const withFindings = byGrade(report.repos).filter((r) => repoFindings(r).length > 0);
  out.push('## Repos with findings');
  out.push('');
  if (!withFindings.length) {
    out.push('None.');
    out.push('');
  }
  for (const repo of withFindings) {
    out.push(`### ${repo.grade} · ${cell(formatRepo(repo.repo.ref))}`);
    out.push('');
    out.push('| Code | Severity | Package | Message | Lines |');
    out.push('| --- | --- | --- | --- | --- |');
    for (const f of bySeverity(repoFindings(repo))) {
      out.push(`| ${f.code} | ${f.severity} | ${cell(packageText(f) ?? '')} | ${cell(f.message)} | ${linesText(f.lines)} |`);
    }
    out.push('');
  }
  // Repos that could not be fetched are listed under "Not checked", never counted as having no findings.
  const quiet = report.repos.filter((r) => r.repo.status !== 'error').length - withFindings.length;
  if (quiet > 0) {
    out.push(`${quiet} repo(s) with no findings not listed.`);
    out.push('');
  }
  if (notChecked.length) {
    out.push('## Not checked');
    out.push('');
    out.push('| Status | Repo | Package | Reason | Lines |');
    out.push('| --- | --- | --- | --- | --- |');
    for (const n of notChecked) {
      out.push(`| NOT CHECKED | ${cell(n.repo ?? '')} | ${cell(n.pkg ?? '')} | ${n.reason} | ${linesText(n.lines)} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

// ───────────────────────────── badge ─────────────────────────────

const BADGE_COLOR: Record<Grade, string> = {
  A: '#4c1',
  B: '#97ca00',
  C: '#dfb317',
  D: '#fe7d37',
  F: '#e05d44',
  'N/A': '#9f9f9f',
};

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Badge text: also drop lone surrogates and Unicode noncharacters (U+FDD0–FDEF, U+xFFFE/xFFFF), which XML cannot carry. */
function badgeText(text: string): string {
  let out = '';
  for (const ch of clean(text)) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    if ((cp >= 0xfdd0 && cp <= 0xfdef) || (cp & 0xfffe) === 0xfffe) continue;
    out += ch;
  }
  return out;
}

/** Approximate rendered width of 11px Verdana text, in px. */
function textWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    if ('iljI.,:;!|\'` '.includes(ch)) w += 3.7;
    else if ('frt()[]{}/\\-'.includes(ch)) w += 4.9;
    else if ('mwMW@%'.includes(ch)) w += 10.5;
    else if (ch >= 'A' && ch <= 'Z') w += 7.5;
    else w += 6.8;
  }
  return Math.ceil(w);
}

/** Self-contained SVG badge (shields.io flat style): left "copypaste-audit" (or label), right the grade, colour by grade. */
export function renderBadge(grade: Grade, label = 'copypaste-audit'): string {
  // XML 1.0 forbids most control characters, lone surrogates and U+FFFE/FFFF; drop them before escaping.
  const safeLabel = badgeText(label);
  const lw = textWidth(safeLabel) + 10;
  const rw = textWidth(grade) + 10;
  const w = lw + rw;
  const color = BADGE_COLOR[grade];
  const l = escapeXml(safeLabel);
  const g = escapeXml(grade);
  const title = `${l}: ${g}`;
  const lx = lw / 2;
  const rx = lw + rw / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${title}">` +
    `<title>${title}</title>` +
    `<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>` +
    `<clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${rw}" height="20" fill="${color}"/><rect width="${w}" height="20" fill="url(#s)"/></g>` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="11">` +
    `<text x="${lx}" y="15" fill="#010101" fill-opacity=".3">${l}</text><text x="${lx}" y="14">${l}</text>` +
    `<text x="${rx}" y="15" fill="#010101" fill-opacity=".3">${g}</text><text x="${rx}" y="14">${g}</text>` +
    `</g></svg>\n`
  );
}

/** shields.io endpoint JSON: {"schemaVersion":1,"label":…,"message":grade,"color":…}. */
export function renderBadgeEndpoint(grade: Grade, label = 'copypaste-audit'): string {
  return JSON.stringify({ schemaVersion: 1, label, message: grade, color: BADGE_COLOR[grade] });
}
