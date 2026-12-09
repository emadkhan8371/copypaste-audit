// Static results site (slice G). Built from census/results/<date>/ only (the public, redacted copy),
// never from results-raw. One page, no framework, no external requests.
//
//   npx tsx site/build.ts --date YYYY-MM-DD
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WITHHELD, isWithheld, isWithheldRepo, type PublicListReport, type PublicRepoReport } from '../census/redact.js';
import type { CensusSummary, ListSummary, Stats } from '../census/summary.js';
import type { Finding, FindingCode, Grade } from '../src/types.js';

export const REPO_URL = 'https://github.com/emadkhan8371/hijackable';
/** Replaced at build with the PREREG-finalising commit (G9), so DEFINITIONS.md is linked as preregistered. */
export const DEFINITIONS_COMMIT_TOKEN = '__DEFINITIONS_COMMIT__';
const DEFINITIONS_LINK = `<a href="${REPO_URL}/blob/${DEFINITIONS_COMMIT_TOKEN}/DEFINITIONS.md">DEFINITIONS.md</a>`;
const WORST_FIRST: Grade[] = ['F', 'D', 'C', 'B', 'A', 'N/A'];
const BEST_FIRST: Grade[] = ['A', 'B', 'C', 'D', 'F', 'N/A'];

export interface BuildOptions {
  /** results root; reads <resultsDir>/<date>/. */
  resultsDir: string;
  date: string;
  /** Output directory (wiped and rebuilt). */
  outDir: string;
  renderBadge: (grade: Grade, label?: string) => string;
  renderBadgeEndpoint: (grade: Grade, label?: string) => string;
  /**
   * Commit SHA that DEFINITIONS.md is linked at (the PREREG-finalising commit). Without it the page names
   * DEFINITIONS.md as not pinned and links nothing.
   */
  definitionsCommit?: string;
  log?: (line: string) => void;
}

export function esc(s: string | number): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const pct = (share: number | null) => (share === null ? 'n/a' : `${(share * 100).toFixed(1)}%`);
const num = (n: number) => n.toLocaleString('en-GB');

function gradeTag(g: Grade): string {
  const cls = g === 'N/A' ? 'na' : g.toLowerCase();
  return `<span class="grade g-${cls}">${esc(g)}</span>`;
}

function repoUrl(owner: string, name: string): string {
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/** Identity mismatch could not be checked: no GitHub token, or no command with canonical names known on both sides (M5 n = 0). */
function identityNotChecked(tokenUsed: boolean, stats: Stats): boolean {
  return !tokenUsed || stats.prereg.M5.n === 0;
}

function headline(summary: CensusSummary, audit: AuditSummary | null = null): string {
  const s = summary.aggregate.stats;
  const p = s.prereg;
  const when = `audited ${esc(summary.auditDate)}`;
  const lists = `${num(summary.aggregate.lists)} lists`;
  const across = `${num(s.reposLinked)} repos from ${lists}`;
  const identity: [string, string, string] = identityNotChecked(summary.aggregate.tokenUsed, s)
    ? [
        'not checked',
        `whether install commands for a repo's own package point at a package whose source is a different repo: ${
          summary.aggregate.tokenUsed ? 'no command had canonical repo names known on both sides' : 'the census ran without a GitHub token, so canonical repo names are unknown'
        }`,
        `n = ${num(p.M5.n)} own-by-manifest commands with known canonical names on both sides`,
      ]
    : [
        pct(p.M5.share),
        `of install commands for a repo's own package (${num(p.M5.numerator)}) name a package whose registry entry says its source is a different repo`,
        `n = ${num(p.M5.n)} own-by-manifest commands with known canonical names on both sides, across ${across}`,
      ];
  const items: [string, string, string, string?][] = [
    [
      pct(p.M1.share),
      `of install commands (${num(p.M1.numerator)}) name a package nobody has registered, so anyone could publish it`,
      `n = ${num(p.M1.n)} commands across ${across}`,
      auditLine(audit, 'CLAIMABLE'),
    ],
    [
      pct(p.M2.share),
      `of install commands (${num(p.M2.numerator)}) name a package that is not on its registry, where the name could not be confirmed as claimable`,
      `n = ${num(p.M2.n)} commands across ${across}`,
      auditLine(audit, 'UNREGISTERED'),
    ],
    [
      pct(p.M3.share),
      `of install commands (${num(p.M3.numerator)}) are not pinned to an exact version`,
      `n = ${num(p.M3.n)} commands across ${across}`,
    ],
    identity,
    [
      pct(p.M4.share),
      `of repos with a README (${num(p.M4.numerator)}) tell you to pipe a downloaded script straight into a shell`,
      `n = ${num(p.M4.n)} repos with a README from ${lists}`,
    ],
  ];
  return `<section aria-labelledby="h-headline">
<h2 id="h-headline">Across all lists</h2>
<ul class="headline">
${items
  .map(
    ([big, text, n, auditHtml]) =>
      `<li><strong>${esc(big)}</strong> <span>${esc(text)}.</span> <small>${esc(n)}, ${when}. <a href="data/summary.json">Source: data/summary.json</a></small>${auditHtml ?? ''}</li>`,
  )
  .join('\n')}
</ul>
<p class="note">Repos that appear in more than one list are counted once here. Every number uses the numerator and denominator preregistered in PREREG.md (metrics M1 to M5): command shares are of registry commands, pipe-to-shell is a share of repos with a README.</p>
</section>`;
}

function leaderboard(summary: CensusSummary): string {
  const rows = [...summary.lists].sort(
    (a, b) => BEST_FIRST.indexOf(a.grade) - BEST_FIRST.indexOf(b.grade) || a.title.localeCompare(b.title),
  );
  const row = (l: ListSummary) => {
    const s: Stats = l.stats;
    return `<tr>
<th scope="row"><a href="#list-${esc(l.slug)}">${esc(l.title)}</a></th>
<td>${gradeTag(l.grade)}</td>
<td>${num(s.reposLinked)}</td>
<td>${num(s.commands)}</td>
<td>${esc(pct(s.unpinned.share))}</td>
<td>${num(s.findings.CLAIMABLE.affected)}</td>
<td>${num(s.findings.UNREGISTERED.affected)}</td>
<td>${identityNotChecked(l.tokenUsed, s) ? 'not checked' : num(s.findings.IDENTITY_MISMATCH.affected)}</td>
<td>${num(s.findings.PIPE_TO_SHELL.affected)}</td>
</tr>`;
  };
  return `<section aria-labelledby="h-leaderboard">
<h2 id="h-leaderboard">Leaderboard</h2>
<div class="scroll">
<table>
<caption>Lists audited ${esc(summary.auditDate)}, best grade first. Counts are commands, except pipe-to-shell (repos).</caption>
<thead><tr>
<th scope="col">List</th><th scope="col">Grade</th><th scope="col">Repos audited</th><th scope="col">Commands</th>
<th scope="col">% unpinned</th><th scope="col">Claimable</th><th scope="col">Unregistered</th>
<th scope="col">Identity mismatches</th><th scope="col">Pipe-to-shell</th>
</tr></thead>
<tbody>
${rows.map(row).join('\n')}
</tbody>
</table>
</div>
${errorNote(summary)}
</section>`;
}

/** G8: lists where more than 5% of linked repos could not be fetched are flagged under the leaderboard. */
function errorNote(summary: CensusSummary): string {
  const flagged = summary.lists.filter((l) => l.stats.errors.flagged);
  if (flagged.length === 0) return '';
  const items = flagged.map(
    (l) => `<li><a href="#list-${esc(l.slug)}">${esc(l.title)}</a>: ${num(l.stats.errors.reposFailed)} of ${num(l.stats.reposLinked)} repos (${esc(pct(l.stats.errors.reposFailedShare))}) could not be fetched, so nothing in them was checked.</li>`,
  );
  return `<div class="flagged" role="note"><p><strong>Flagged:</strong> more than 5% of linked repos could not be fetched in these lists, so their numbers undercount.</p><ul>${items.join('')}</ul></div>`;
}

function lineLinks(repo: PublicRepoReport, lines: number[]): string {
  if (lines.length === 0) return '';
  const r = repo.repo;
  const path = r.readmePath;
  const parts = [...new Set(lines)].sort((a, b) => a - b).map((l) => {
    if (!path || isWithheldRepo(r)) return `L${l}`;
    const href = `${repoUrl(r.ref.owner, r.ref.name)}/blob/HEAD/${path.split('/').map(encodeURIComponent).join('/')}#L${l}`;
    return `<a href="${esc(href)}">L${l}</a>`;
  });
  return ` <span class="lines">lines ${parts.join(', ')}</span>`;
}

function codes(list: FindingCode[]): string {
  return [...new Set(list)].map((c) => `<span class="code">${esc(c)}</span>`).join(' ');
}

const findingCodes = (findings: Finding[]) => findings.map((f) => f.code);

function repoRow(repo: PublicRepoReport): string {
  const items: string[] = [];
  for (const c of repo.commands) {
    if (isWithheld(c)) {
      // L3: a withheld command has no name and no line references.
      if (c.codes.length > 0) {
        items.push(`<li><em class="withheld">package name withheld until disclosure</em> <small>(${esc(c.ecosystem)}, ${esc(c.role)})</small> ${codes(c.codes)}</li>`);
      }
      continue;
    }
    if (c.findings.length === 0) continue;
    // An occurrence whose text was withheld names a withheld package on that line: no line link to it.
    const lines = c.command.occurrences.filter((o) => o.text !== WITHHELD).map((o) => o.line);
    items.push(`<li><code>${esc(c.command.name)}</code> <small>(${esc(c.command.ecosystem)}, ${esc(c.role)})</small> ${codes(findingCodes(c.findings))}${lineLinks(repo, lines)}</li>`);
  }
  for (const f of repo.findings) {
    items.push(`<li>${codes([f.code])}${lineLinks(repo, f.lines)}</li>`);
  }
  const r = repo.repo;
  const label = isWithheldRepo(r)
    ? `<em class="withheld">${esc(r.label)}</em> <small>(name withheld until disclosure)</small>`
    : `<a href="${esc(repoUrl(r.ref.owner, r.ref.name))}">${esc(`${r.ref.owner}/${r.ref.name}`)}</a>`;
  return `<tr>
<td>${gradeTag(repo.grade)}</td>
<th scope="row">${label}</th>
<td><ul>${items.join('')}</ul></td>
</tr>`;
}

function hasFindings(r: PublicRepoReport): boolean {
  return r.findings.length > 0 || r.commands.some((c) => (isWithheld(c) ? c.codes.length > 0 : c.findings.length > 0));
}

const repoSortKey = (r: PublicRepoReport) => (isWithheldRepo(r.repo) ? `~${r.repo.label}` : r.repo.ref.owner);

function detail(summary: CensusSummary, reports: Map<string, PublicListReport>): string {
  const sections = summary.lists.map((l) => {
    const report = reports.get(l.slug);
    const repos = (report?.repos ?? []).filter(hasFindings).sort(
      (a, b) => WORST_FIRST.indexOf(a.grade) - WORST_FIRST.indexOf(b.grade) || repoSortKey(a).localeCompare(repoSortKey(b)),
    );
    const e = l.stats.errors;
    return `<section id="list-${esc(l.slug)}" class="list" aria-labelledby="h-list-${esc(l.slug)}">
<h3 id="h-list-${esc(l.slug)}">${esc(l.title)} ${gradeTag(l.grade)}</h3>
<p>${num(l.stats.reposLinked)} repos audited ${esc(l.auditedAt)} with hijackable ${esc(l.toolVersion)}${l.tokenUsed ? '' : ' (no GitHub token: identity, archived and gone checks not run)'}; ${num(repos.length)} with findings. Not checked: ${num(e.reposFailed)} repos could not be fetched (${esc(pct(e.reposFailedShare))})${e.flagged ? ' <strong class="flag">flagged: more than 5%</strong>' : ''}, ${num(e.lookupsFailed)} package lookups failed. Raw data: <a href="data/${esc(l.slug)}.json">data/${esc(l.slug)}.json</a>. Badge: <a href="badges/${esc(l.slug)}.svg">SVG</a>, <a href="badges/${esc(l.slug)}.json">shields endpoint</a>.</p>
<details>
<summary>Repos with findings (${num(repos.length)})</summary>
<div class="scroll">
<table class="repos">
<caption>${esc(l.title)}: repos with at least one finding, worst grade first</caption>
<thead><tr><th scope="col">Grade</th><th scope="col">Repo</th><th scope="col">Findings and README lines</th></tr></thead>
<tbody>
${repos.map(repoRow).join('\n')}
</tbody>
</table>
</div>
</details>
</section>`;
  });
  return `<section aria-labelledby="h-detail">
<h2 id="h-detail">Per list</h2>
<p><label for="filter" hidden id="filter-label">Filter repos</label> <input id="filter" type="search" hidden placeholder="Filter repos or finding codes"></p>
${sections.join('\n')}
</section>`;
}

function methodology(summary: CensusSummary): string {
  return `<section aria-labelledby="h-method">
<h2 id="h-method">Methodology</h2>
<p>Each list is read for links to GitHub repos (one hop). Each linked repo's README is parsed for install commands in code only (fenced, indented and inline code, and MCP JSON config), and every npm or PyPI package named is looked up on its registry. What counts as a command, a pin, a claimable name and each finding is defined in ${DEFINITIONS_LINK}, at the commit that finalised PREREG.md.</p>
<p>Every number on this page comes from <a href="data/summary.json">data/summary.json</a>; the per-list reports are in <code>data/&lt;list&gt;.json</code>. Audit date ${esc(summary.auditDate)}, hijackable ${esc(summary.toolVersion)}. Shares carry their n. The headline numbers are PREREG metrics M1 to M5 (<code>stats.prereg</code> in summary.json, with M1b, M1c, M4b, M6 and M7). In the per-code counts (<code>stats.findings</code>), command findings are a share of registry commands and pipe-to-shell, archived and gone are a share of linked repos.</p>
${summary.namesWithheld ? '<p>Package names of commands with a claimable or unregistered finding are withheld until disclosure, and so is the name of any repo that contains one of those package names. All counts are published.</p>' : ''}
<p>Reproduce one list with one command: <code>npx hijackable &lt;owner/repo&gt; --json</code>. Reproduce the whole census from a clone of the repo: <code>npx tsx census/run.ts --date ${esc(summary.auditDate)}</code>, then <code>census/publish.ts</code> and <code>site/build.ts</code> with the same date.</p>
</section>`;
}

function limitations(): string {
  return `<section aria-labelledby="h-limits">
<h2 id="h-limits">Limitations</h2>
<ul>
<li>Monorepo sub-packages: a package is only recognised as a repo's own from the root <code>package.json</code> / <code>pyproject.toml</code> or the package's source link, so packages in sub-folders can be counted as unknown.</li>
<li>Only the README is read. Install instructions in other docs, wikis or websites are not seen.</li>
<li>Only the public npm and PyPI registries are checked. Private registries and custom index URLs are not.</li>
<li>Docker images and other installers (brew, cargo, go install, apt and similar) are out of scope.</li>
</ul>
</section>`;
}

const CSS = `
:root{color-scheme:light;--fg:#1a1a1a;--muted:#4a4a4a;--bg:#fff;--line:#d0d0d0;--link:#0b5394}
*{box-sizing:border-box}
body{margin:0 auto;max-width:72rem;padding:1.5rem;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:var(--fg);background:var(--bg)}
a{color:var(--link)}
code,.code,.lines{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:.9em}
h1{font-size:1.8rem;margin:.2rem 0}
h2{margin-top:2.2rem;border-bottom:1px solid var(--line)}
.sub,.note,small{color:var(--muted)}
.headline{list-style:none;padding:0;display:grid;gap:.8rem}
.headline li{border:1px solid var(--line);border-radius:6px;padding:.7rem 1rem}
.headline strong{font-size:1.6rem;margin-right:.3rem}
.headline .audit{display:block;margin-top:.4rem;font-style:normal;font-size:.9rem;border-left:3px solid var(--line);padding-left:.6rem}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;margin:.5rem 0}
caption{text-align:left;color:var(--muted);padding:.3rem 0}
th,td{border-bottom:1px solid var(--line);padding:.4rem .5rem;text-align:left;vertical-align:top}
thead th{border-bottom:2px solid var(--fg)}
td ul{margin:0;padding-left:1rem}
.grade{display:inline-block;min-width:2.2em;text-align:center;font-weight:700;border-radius:4px;padding:0 .3em}
.g-a{background:#d7f5d0;color:#0a3d00}.g-b{background:#e8f5c8;color:#2d3d00}.g-c{background:#fbefc0;color:#4a3800}
.g-d{background:#fde0cc;color:#5c2400}.g-f{background:#fbd5d0;color:#6b0f00}.g-na{background:#e6e6e6;color:#333}
.code{background:#f0f0f0;border-radius:3px;padding:0 .25em}
.withheld{color:#6b0f00}
.flagged{border:1px solid #6b0f00;border-radius:6px;padding:.3rem 1rem;margin:.8rem 0}
.flag{color:#6b0f00}
summary{cursor:pointer;font-weight:600}
`;

const SCRIPT = `
(function(){var i=document.getElementById('filter'),l=document.getElementById('filter-label');if(!i)return;i.hidden=false;l.hidden=false;
i.addEventListener('input',function(){var q=i.value.toLowerCase();document.querySelectorAll('table.repos tbody tr').forEach(function(r){r.hidden=q!==''&&r.textContent.toLowerCase().indexOf(q)<0;});
if(q)document.querySelectorAll('section.list details').forEach(function(d){d.open=true;});});})();
`;

function incompleteNote(summary: CensusSummary): string {
  if (summary.complete !== false) return '';
  return `<p class="flagged" role="note"><strong>Incomplete census:</strong> no results for ${esc(summary.missingLists.join(', '))}. The numbers below cover only the lists shown.</p>`;
}

export function renderPage(summary: CensusSummary, reports: Map<string, PublicListReport>, audit: AuditSummary | null = null): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>hijackable census ${esc(summary.auditDate)}</title>
<style>${CSS}</style>
</head>
<body>
<header>
<h1>hijackable census</h1>
<p class="sub">Are the install commands that awesome-lists tell you to copy-paste safe to run? Audited ${esc(summary.auditDate)} with <a href="${REPO_URL}">hijackable</a> ${esc(summary.toolVersion)} (named copypaste-audit when the census ran; same code).</p>
</header>
<main>
${incompleteNote(summary)}
${headline(summary, audit)}
${leaderboard(summary)}
${detail(summary, reports)}
${methodology(summary)}
${limitations()}
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

/** Quality gate 2 (PREREG): the hand audit of every CLAIMABLE / UNREGISTERED command, counts only. */
export interface AuditSummary {
  results: Record<'CLAIMABLE' | 'UNREGISTERED', { flagged: number; counted: { commands: number; repos: number; uniqueNames: number }; precision: number }>;
  sampleOfOtherFindings: { n: number; correct: number };
  liveRecheck?: {
    date: string;
    CLAIMABLE: { stillOpen: number; repos: number; publishedByOwnMaintainer: number; registeredByOthers: number };
    UNREGISTERED: { stillOpen: number; repos: number };
  };
}

function recheckLine(a: AuditSummary, code: 'CLAIMABLE' | 'UNREGISTERED'): string {
  const l = a.liveRecheck;
  if (!l) return '';
  const r = l[code];
  const counted = a.results[code].counted.commands;
  if (code === 'UNREGISTERED' || r.stillOpen === counted) return ` Re-checked live ${esc(l.date)}: all ${num(counted)} unchanged.`;
  const c = l.CLAIMABLE;
  const others = c.registeredByOthers ? `, ${num(c.registeredByOthers)} registered by someone else` : ', none by anyone else';
  return ` Re-checked live ${esc(l.date)}: ${num(c.stillOpen)} still open (in ${num(c.repos)} repos); ${num(c.publishedByOwnMaintainer)} had been published by their own maintainer${others}.`;
}

function auditLine(a: AuditSummary | null, code: 'CLAIMABLE' | 'UNREGISTERED'): string {
  if (!a) return '';
  const r = a.results[code];
  return ` <em class="audit">Independent re-check: ${num(r.counted.commands)} of the ${num(r.flagged)} are live install instructions (in ${num(r.counted.repos)} repos); the rest are "once published" notes, binaries of a package installed earlier, prohibitions and examples.${recheckLine(a, code)} <a href="data/audit.json">data/audit.json</a></em>`;
}

export async function buildSite(opts: BuildOptions): Promise<string[]> {
  const log = opts.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const inDir = join(opts.resultsDir, opts.date);
  const summary = JSON.parse(await readFile(join(inDir, 'summary.json'), 'utf8')) as CensusSummary;
  const audit = existsSync(join(inDir, 'audit.json')) ? (JSON.parse(await readFile(join(inDir, 'audit.json'), 'utf8')) as AuditSummary) : null;
  const reports = new Map<string, PublicListReport>();
  for (const l of summary.lists) {
    reports.set(l.slug, JSON.parse(await readFile(join(inDir, `${l.slug}.json`), 'utf8')) as PublicListReport);
  }
  const commit = opts.definitionsCommit;
  if (commit !== undefined && !/^[0-9a-f]{7,40}$/.test(commit)) throw new Error(`definitionsCommit must be a commit SHA, got ${commit}`);
  await rm(opts.outDir, { recursive: true, force: true });
  await mkdir(join(opts.outDir, 'data'), { recursive: true });
  await mkdir(join(opts.outDir, 'badges'), { recursive: true });
  const files: string[] = [];
  const index = join(opts.outDir, 'index.html');
  const page = renderPage(summary, reports, audit);
  await writeFile(
    index,
    commit !== undefined
      ? page.replaceAll(DEFINITIONS_COMMIT_TOKEN, commit)
      : page.replace(DEFINITIONS_LINK, 'DEFINITIONS.md (<strong>not pinned</strong>: this build was not given the commit that finalised PREREG.md)'),
  );
  files.push(index);
  // Only the files the summary names: a stray JSON left in the results folder is never published.
  for (const f of ['summary.json', ...(audit ? ['audit.json'] : []), ...summary.lists.map((l) => `${l.slug}.json`)]) {
    const dest = join(opts.outDir, 'data', f);
    await copyFile(join(inDir, f), dest);
    files.push(dest);
  }
  for (const l of summary.lists) {
    const json = join(opts.outDir, 'badges', `${l.slug}.json`);
    const svg = join(opts.outDir, 'badges', `${l.slug}.svg`);
    await writeFile(json, opts.renderBadgeEndpoint(l.grade));
    await writeFile(svg, opts.renderBadge(l.grade));
    files.push(json, svg);
  }
  log(`site: ${files.length} files → ${opts.outDir}`);
  return files;
}

function parseBuildArgs(argv: string[]): { date: string; definitionsRef?: string } {
  let date: string | undefined;
  let definitionsRef: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--date') date = argv[++i];
    else if (argv[i] === '--definitions-ref') definitionsRef = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date YYYY-MM-DD is required');
  return definitionsRef === undefined ? { date } : { date, definitionsRef };
}

/**
 * G9: the commit DEFINITIONS.md is linked at. `--definitions-ref <rev>` is resolved with `git rev-parse`;
 * by default it is the last commit that touched PREREG.md (the finalising commit, while PREREG has no
 * later dated change).
 */
function resolveDefinitionsCommit(repoRoot: string, ref?: string): string {
  const git = (args: string[]) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  const rev = ref ?? git(['log', '-1', '--format=%H', '--', 'PREREG.md']);
  if (!rev) throw new Error('no commit touches PREREG.md; pass --definitions-ref <commit>');
  return git(['rev-parse', '--verify', `${rev}^{commit}`]);
}

async function main(): Promise<number> {
  let args: { date: string; definitionsRef?: string };
  try {
    args = parseBuildArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`site: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const { renderBadge, renderBadgeEndpoint } = await import('../src/report/index.js');
  await buildSite({
    resultsDir: join(here, '..', 'census', 'results'),
    date: args.date,
    outDir: join(here, 'dist'),
    renderBadge,
    renderBadgeEndpoint,
    definitionsCommit: resolveDefinitionsCommit(join(here, '..'), args.definitionsRef),
  });
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`site: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(1);
    },
  );
}
