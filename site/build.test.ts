import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { publish } from '../census/publish.js';
import { FIXTURE_LISTS, WITHHELD_FORMS, fixtureReports, publishedRepo } from '../census/test-fixtures.js';
import type { Grade } from '../src/types.js';
import { buildSite, esc } from './build.js';

const DATE = '2026-12-08';
let root: string;
let rawDir: string;
let resultsDir: string;
let outDir: string;
const badgeCalls: string[] = [];
const renderBadge = (g: Grade, label?: string) => {
  badgeCalls.push(`svg:${g}:${label ?? ''}`);
  return `<svg xmlns="http://www.w3.org/2000/svg"><text>${g}</text></svg>`;
};
const renderBadgeEndpoint = (g: Grade, label?: string) => {
  badgeCalls.push(`json:${g}:${label ?? ''}`);
  return JSON.stringify({ schemaVersion: 1, label: label ?? 'copypaste-audit', message: g, color: 'red' });
};
const quiet = () => {};

async function allFiles(dir: string): Promise<{ file: string; text: string }[]> {
  const out: { file: string; text: string }[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) {
      const file = join(e.parentPath, e.name);
      out.push({ file: file.slice(dir.length + 1), text: await readFile(file, 'utf8') });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

async function setup(reveal: boolean, mutate?: (r: ReturnType<typeof fixtureReports>) => void): Promise<void> {
  const reports = fixtureReports();
  mutate?.(reports);
  await mkdir(join(rawDir, DATE), { recursive: true });
  await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(reports.alpha));
  await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(reports.beta));
  await publish({ rawDir, outDir: resultsDir, date: DATE, reveal, lists: FIXTURE_LISTS, gradeList: () => 'F', log: quiet });
}

const build = () => buildSite({ resultsDir, date: DATE, outDir, renderBadge, renderBadgeEndpoint, log: quiet });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'census-site-'));
  rawDir = join(root, 'results-raw');
  resultsDir = join(root, 'results');
  outDir = join(root, 'dist');
  badgeCalls.length = 0;
});

describe('buildSite', () => {
  it('writes index.html, data copies and one badge pair per list', async () => {
    await setup(false);
    await build();
    const files = (await allFiles(outDir)).map((f) => f.file);
    expect(files).toEqual([
      'badges/alpha.json',
      'badges/alpha.svg',
      'badges/beta.json',
      'badges/beta.svg',
      'data/alpha.json',
      'data/beta.json',
      'data/summary.json',
      'index.html',
    ]);
    expect(await readFile(join(outDir, 'data', 'alpha.json'), 'utf8')).toBe(await readFile(join(resultsDir, DATE, 'alpha.json'), 'utf8'));
    expect(JSON.parse(await readFile(join(outDir, 'badges', 'alpha.json'), 'utf8'))).toMatchObject({ message: 'F' });
    expect(badgeCalls.sort()).toEqual(['json:F:', 'json:F:', 'svg:F:', 'svg:F:']);
  });

  it('renders the headline and leaderboard server-side, with n and date', async () => {
    await setup(false);
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    // Leaderboard rows: list, grade, repos audited, commands, % unpinned, claimable, unregistered, identity, pipe.
    const rows = [...html.matchAll(/<tr>\s*<th scope="row"><a href="#list-(\w+)">([^<]+)<\/a><\/th>([\s\S]*?)<\/tr>/g)].map((m) => [
      m[1],
      m[2],
      [...m[3]!.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((c) => c[1]!.replace(/<[^>]+>/g, '')),
    ]);
    // G2: the fixtures ran without a GitHub token, so identity mismatch is "not checked", never a count.
    expect(rows).toEqual([
      ['alpha', 'Awesome Alpha', ['F', '4', '5', '80.0%', '2', '1', 'not checked', '1']],
      ['beta', 'Awesome Beta', ['F', '2', '4', '75.0%', '1', '0', 'not checked', '1']],
    ]);
    expect(html).toContain('<caption>');
    expect(html).toContain('<th scope="col">% unpinned</th>');
    // Headline: aggregate over 5 deduped repos and 7 commands, with date.
    expect(html).toMatch(/<strong>28\.6%<\/strong>[^]*?n = 7 commands across 5 repos from 2 lists, audited 2026-12-08/);
    expect(html).toMatch(/<strong>71\.4%<\/strong>/); // unpinned 5 of 7
    // G2/M4: pipe-to-shell is a share of repos with a README (acme/gone has none): 1 of 4.
    expect(html).toMatch(/<strong>25\.0%<\/strong>[^]*?n = 4 repos with a README from 2 lists/);
    // Methodology links DEFINITIONS.md and the raw JSON; limitations from PLAN §4 G4.
    expect(html).toContain('DEFINITIONS.md');
    expect(html).toContain('href="data/summary.json"');
    expect(html).toContain('href="data/alpha.json"');
    for (const s of ['Monorepo', 'README is read', 'Private registries', 'Docker']) expect(html).toContain(s);
  });

  it('lists repos with findings per list, with grade, link, codes and line refs; withheld names shown as withheld', async () => {
    // acme/plain is a published repo (no withheld command) with a line naming a withheld package (L14) and a pipe (L20).
    await setup(false, (r) => {
      r.alpha.repos.push(publishedRepo());
    });
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    const alpha = html.slice(html.indexOf('<section id="list-alpha"'), html.indexOf('<section id="list-beta"'));
    // Rule: repos with a withheld command are shown by label only; a repo with none keeps its link.
    expect(alpha).not.toContain('server-one');
    expect(alpha).not.toContain('server-two');
    expect(alpha).toContain('withheld repo #1');
    expect(alpha).toContain('withheld repo #2');
    expect(alpha).toContain('href="https://github.com/acme/gone"');
    expect(alpha).not.toContain('acme/clean'); // no findings
    expect(alpha).toContain('CLAIMABLE');
    expect(alpha).toContain('REPO_GONE');
    // L3: no line link for a withheld command (L12), nor for a line whose text names one (visible-pkg, L14).
    expect(alpha).not.toContain('README.md#L12"');
    expect(alpha).not.toContain('README.md#L14"');
    // Withheld repos publish no lines at all; the published repo keeps its pipe-to-shell line link.
    expect(alpha).not.toContain('server-one/blob');
    expect(alpha).toContain('href="https://github.com/acme/plain/blob/HEAD/README.md#L20">L20</a>');
    expect(alpha.match(/README\.md#L/g)).toHaveLength(1);
    expect(alpha).toContain('package name withheld until disclosure');
    // A registered sibling inside a withheld repo (okpkg) is not named; a command in a published repo is.
    expect(alpha).not.toContain('okpkg');
    expect(alpha).toContain('<code>visible-pkg</code>');
    expect(alpha).toContain('href="https://github.com/acme/plain"');
    // A published repo with no withheld command keeps its README line links (beta: other/thing, newish on line 3).
    const beta = html.slice(html.indexOf('<section id="list-beta"'));
    expect(beta).toContain('href="https://github.com/other/thing"');
    expect(beta).toContain('href="https://github.com/other/thing/blob/HEAD/README.md#L3">L3</a>');
    // Worst grade first: F repos before the C repo.
    expect(alpha.indexOf('withheld repo #1')).toBeLessThan(alpha.indexOf('acme/gone'));
  });

  it('no withheld name appears in any built file', async () => {
    await setup(false);
    await build();
    const files = await allFiles(outDir);
    expect(files.length).toBe(8);
    for (const { file, text } of files)
      for (const name of [...WITHHELD_FORMS, 'phantomtool']) expect(text.toLowerCase().includes(name.toLowerCase()), `${name} in ${file}`).toBe(false);
  });

  it('with --reveal the names are shown', async () => {
    await setup(true);
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('<code>ghost-pkg-zeta</code>');
    expect(html).not.toContain('withheld until disclosure');
  });

  it('makes no external resource loads: http(s) only in <a href>', async () => {
    await setup(false);
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).not.toMatch(/<(?:script|img|link|iframe|source|video|audio|embed|object)\b[^>]*\b(?:src|href|data)\s*=\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/url\(\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/@import/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script\b[^>]*\bsrc=/i);
    // Every http(s) URL in the page is inside an <a href="…">.
    const all = [...html.matchAll(/https?:\/\/[^\s"'<>)]+/g)].length;
    const inLinks = [...html.matchAll(/<a href="https?:\/\/[^"]+"/g)].length;
    expect(all).toBe(inLinks);
  });

  it('escapes README-derived text', async () => {
    await setup(true, (r) => {
      r.alpha.repos[0]!.commands[1]!.command.name = 'okpkg"><script>alert(1)</script>';
    });
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain(esc('okpkg"><script>alert(1)</script>'));
  });

  it('reads only the results folder, never results-raw', async () => {
    await setup(false);
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify({ poison: 'RAW-ONLY-MARKER' }));
    await writeFile(join(rawDir, DATE, 'gamma.json'), JSON.stringify({ poison: 'RAW-ONLY-MARKER' }));
    await build();
    for (const { text } of await allFiles(outDir)) expect(text).not.toContain('RAW-ONLY-MARKER');
    expect((await readdir(join(outDir, 'data'))).sort()).toEqual(['alpha.json', 'beta.json', 'summary.json']);
  });

  it('publishes only the files summary.json names, never a stray JSON in the results folder', async () => {
    await setup(false);
    await writeFile(join(resultsDir, DATE, 'old.json'), JSON.stringify({ name: 'ghost-pkg-zeta' }));
    await build();
    expect((await readdir(join(outDir, 'data'))).sort()).toEqual(['alpha.json', 'beta.json', 'summary.json']);
    for (const { text } of await allFiles(outDir)) expect(text.toLowerCase()).not.toContain('ghost-pkg-zeta');
  });

  it('G4: every headline item links data/summary.json; identity shows "not checked" without a token (G2)', async () => {
    await setup(false);
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    const items = html.split('<ul class="headline">')[1]!.split('</ul>')[0]!.match(/<li>[^\n]*<\/li>/g)!;
    expect(items).toHaveLength(5);
    for (const li of items) expect(li).toContain('<a href="data/summary.json">');
    expect(items.find((li) => li.includes('different repo'))).toContain('<strong>not checked</strong>');
  });

  it('G8: per-list error counts are shown and a list with more than 5% failed repos is flagged', async () => {
    await setup(false, (r) => {
      r.alpha.repos[2]!.repo.status = 'error';
    });
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('<strong>Flagged:</strong>');
    expect(html).toContain('1 of 4 repos (25.0%) could not be fetched');
    const beta = html.slice(html.indexOf('<section id="list-beta"'));
    expect(beta).toContain('0 repos could not be fetched (0.0%), 0 package lookups failed');
  });

  it('G9: DEFINITIONS.md is linked at the given commit, and marked not pinned without one', async () => {
    await setup(false);
    await build();
    let html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).not.toContain('__DEFINITIONS_COMMIT__');
    expect(html).not.toContain('blob/main/DEFINITIONS.md');
    expect(html).toContain('<strong>not pinned</strong>');
    const sha = '0123456789abcdef0123456789abcdef01234567';
    await buildSite({ resultsDir, date: DATE, outDir, renderBadge, renderBadgeEndpoint, definitionsCommit: sha, log: quiet });
    html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).toContain(`href="https://github.com/emadkhan8371/copypaste-audit/blob/${sha}/DEFINITIONS.md"`);
    expect(html).not.toContain('__DEFINITIONS_COMMIT__');
    await expect(buildSite({ resultsDir, date: DATE, outDir, renderBadge, renderBadgeEndpoint, definitionsCommit: 'main', log: quiet })).rejects.toThrow();
  });

  it('a withheld repo is shown by its label, with no link and no line links', async () => {
    // other/thing has no withheld command, so only its name can withhold it.
    await setup(false, (r) => {
      r.beta.repos[1]!.repo.ref = { owner: 'other', name: 'ghost-pkg-zeta-thing' };
    });
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    const beta = html.slice(html.indexOf('<section id="list-beta"'));
    expect(beta).toContain('withheld repo #3');
    expect(beta.toLowerCase()).not.toContain('ghost-pkg-zeta');
    expect(beta).not.toContain('other/');
    expect(beta).not.toContain('README.md#L3"');
  });

  it('an incomplete census says so on the page', async () => {
    const reports = fixtureReports();
    await mkdir(join(rawDir, DATE), { recursive: true });
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(reports.alpha));
    await publish({ rawDir, outDir: resultsDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList: () => 'F', allowIncomplete: true, log: quiet });
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('<strong>Incomplete census:</strong> no results for beta.');
  });

  it('rebuilding wipes stale output', async () => {
    await setup(true);
    await build();
    await setup(false);
    await build();
    for (const { text } of await allFiles(outDir)) expect(text.toLowerCase()).not.toContain('ghost-pkg-zeta');
  });

  it('renders the audit counts and the dated live re-check beside the claimable headline', async () => {
    await setup(false);
    const counts = (commands: number, repos: number, flagged: number) => ({ flagged, counted: { commands, repos, uniqueNames: commands }, precision: commands / flagged });
    const audit = {
      results: { CLAIMABLE: counts(92, 85, 147), UNREGISTERED: counts(27, 24, 38) },
      sampleOfOtherFindings: { n: 100, correct: 97 },
      liveRecheck: {
        date: '2026-12-09',
        CLAIMABLE: { stillOpen: 89, repos: 84, publishedByOwnMaintainer: 3, registeredByOthers: 0 },
        UNREGISTERED: { stillOpen: 27, repos: 24 },
      },
    };
    await writeFile(join(resultsDir, DATE, 'audit.json'), JSON.stringify(audit));
    await build();
    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('Independent re-check: 92 of the 147 are live install instructions (in 85 repos)');
    expect(html).toContain('Re-checked live 2026-12-09: 89 still open (in 84 repos); 3 had been published by their own maintainer, none by anyone else.');
    expect(html).toContain('Re-checked live 2026-12-09: all 27 unchanged.');
    expect((await allFiles(outDir)).map((f) => f.file)).toContain('data/audit.json');
  });
});
