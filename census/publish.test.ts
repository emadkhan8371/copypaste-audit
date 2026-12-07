import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Grade, ListReport, RepoReport } from '../src/types.js';
import { parsePublishArgs, publish } from './publish.js';
import { WITHHELD, isWithheld, redactReport, withheldNames, type PublicListReport } from './redact.js';
import type { CensusSummary } from './summary.js';
import { FIXTURE_LISTS, WITHHELD_FORMS, fixtureReports, publishedRepo } from './test-fixtures.js';

const DATE = '2026-12-08';
let root: string;
let rawDir: string;
let outDir: string;
const graded: RepoReport[][] = [];
const gradeList = (repos: RepoReport[]): Grade => {
  graded.push(repos);
  return 'F';
};

async function seedRaw(): Promise<void> {
  const { alpha, beta } = fixtureReports();
  await mkdir(join(rawDir, DATE), { recursive: true });
  await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(alpha));
  await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(beta));
}

async function allText(dir: string): Promise<{ file: string; text: string }[]> {
  const out: { file: string; text: string }[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) {
      const file = join(e.parentPath, e.name);
      out.push({ file, text: await readFile(file, 'utf8') });
    }
  }
  return out;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'census-publish-'));
  rawDir = join(root, 'results-raw');
  outDir = join(root, 'results');
  graded.length = 0;
  await seedRaw();
});

describe('publish (default: names withheld)', () => {
  it('writes <outDir>/<date>/<slug>.json + summary.json in lists.json order', async () => {
    const { files, summary } = await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    expect(files.map((f) => f.slice(join(outDir, DATE).length + 1))).toEqual(['alpha.json', 'beta.json', 'summary.json']);
    expect(summary.lists.map((l) => [l.slug, l.title])).toEqual([
      ['alpha', 'Awesome Alpha'],
      ['beta', 'Awesome Beta'],
    ]);
    expect(summary.namesWithheld).toBe(true);
  });

  it('no withheld name appears anywhere in any output file (case-insensitive)', async () => {
    const reports = fixtureReports();
    reports.alpha.repos.push(publishedRepo());
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(reports.alpha));
    await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(reports.beta));
    await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    const files = await allText(outDir);
    expect(files.length).toBe(3);
    for (const { file, text } of files) {
      const lower = text.toLowerCase();
      for (const name of [...WITHHELD_FORMS, 'phantomtool']) expect(lower.includes(name.toLowerCase()), `${name} in ${file}`).toBe(false);
    }
    // Names of repos with no withheld command, list names, non-withheld package names and counts stay.
    const alpha = files.find((f) => f.file.endsWith('alpha.json'))!.text;
    for (const kept of ['"clean"', '"gone"', '"plain"', 'acme', 'owner-a', 'awesome-alpha', 'visible-pkg', 'pinned-pkg', 'get.example.com']) expect(alpha).toContain(kept);
    // Rule: a repo with a withheld command is withheld itself (server-one, server-two), and so is
    // everything identifying inside it, including its registered sibling packages (okpkg, fine-pkg).
    for (const gone of ['server-one', 'server-two', 'okpkg', 'fine-pkg']) expect(alpha).not.toContain(gone);
    expect(alpha).toContain(WITHHELD);
  });

  // Repair (G1 ruling): the public view is built by allowlist, not scrubbed. Replaces the old
  // "withholds the spec fields of withheld commands and keeps the ListReport shape" test.
  it('builds the public view: a withheld command is { withheld, ecosystem, role, codes } only (G1)', async () => {
    // acme/clean has no withheld command; give it a manifest name that is a withheld name, so the drop is tested on a published repo.
    const { alpha, beta } = fixtureReports();
    alpha.repos.push(publishedRepo());
    alpha.repos[2]!.repo.manifestNames = [
      { ecosystem: 'npm', name: 'ghost-pkg-zeta' },
      { ecosystem: 'npm', name: 'clean-server' },
    ];
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(alpha));
    await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(beta));
    await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    const pub = JSON.parse(await readFile(join(outDir, DATE, 'alpha.json'), 'utf8')) as PublicListReport;
    const [ghost, ok] = pub.repos[0]!.commands;
    expect(ghost).toEqual({ withheld: true, ecosystem: 'npm', role: 'own', codes: ['CLAIMABLE', 'UNPINNED'] });
    // Rule: inside a withheld repo even a registered sibling (okpkg) is the codes-only stub, and
    // pipe URLs, skipped text and repo findings carry no URL, text or line.
    expect(ok).toEqual({ withheld: true, ecosystem: 'npm', role: 'own', codes: ['UNPINNED'] });
    expect(pub.repos[0]!.skipped).toEqual([{ kind: 'skipped', reason: 'placeholder', raw: WITHHELD, line: 0 }]);
    expect(pub.repos[0]!.pipeToShell).toEqual([{ kind: 'pipe-to-shell', url: WITHHELD, mutable: true, occurrences: [] }]);
    expect(pub.repos[0]!.findings).toEqual([{ code: 'PIPE_TO_SHELL', severity: 'medium', message: WITHHELD, ecosystem: null, package: null, lines: [] }]);
    // In a published repo (acme/plain) a non-withheld command keeps its name; an occurrence whose text names a
    // withheld package is withheld whole, keeping its line and context.
    const plain = pub.repos[4]!;
    const visible = plain.commands[0]!;
    if (isWithheld(visible)) throw new Error('visible-pkg must be published');
    expect(visible.command.name).toBe('visible-pkg');
    expect(visible.command.occurrences.map((o) => [o.line, o.text, o.context])).toEqual([[14, WITHHELD, 'fence']]);
    expect(visible.findings[0]!.package).toBe('visible-pkg');
    // Rule: a repo with a withheld command is withheld; repos with none keep their identity.
    const refs = pub.repos.map((r) => ('ref' in r.repo ? `${r.repo.ref.owner}/${r.repo.ref.name}` : r.repo.label));
    expect(refs).toEqual(['withheld repo #1', 'withheld repo #2', 'acme/clean', 'acme/gone', 'acme/plain']);
    // On a published repo, the manifest name that is a withheld name is dropped; the other is kept.
    expect('manifestNames' in pub.repos[2]!.repo && pub.repos[2]!.repo.manifestNames).toEqual([{ ecosystem: 'npm', name: 'clean-server' }]);
    // In the published repo, skipped raw text naming a withheld package is withheld whole (line kept); an
    // unrelated pipe URL, its occurrence and the finding's line are kept.
    expect(plain.skipped).toEqual([{ kind: 'skipped', reason: 'placeholder', raw: WITHHELD, line: 22 }]);
    expect(plain.pipeToShell[0]!.url).toBe('https://get.example.com/install.sh');
    expect(plain.pipeToShell[0]!.occurrences.map((o) => o.line)).toEqual([20]);
    expect(plain.findings[0]!.lines).toEqual([20]);
    const pinned = plain.commands[1]!;
    expect(!isWithheld(pinned) && pinned.command.name).toBe('pinned-pkg');
    expect(pub.repos[1]!.commands[0]).toEqual({ withheld: true, ecosystem: 'npm', role: 'own', codes: ['UNREGISTERED', 'UNPINNED'] });
    expect(pub.repos[1]!.commands[1]).toEqual({ withheld: true, ecosystem: 'pypi', role: 'own', codes: ['CLAIMABLE', 'UNPINNED'] });
    // fine-pkg is a registered sibling in withheld acme/server-two: a stub with no codes.
    expect(pub.repos[1]!.commands[2]).toEqual({ withheld: true, ecosystem: 'npm', role: 'own', codes: [] });
  });

  it('withholds the whole source link of a registered package when it names a withheld package or repo (G1)', async () => {
    const { alpha, beta } = fixtureReports();
    // pinned-pkg is registered and sits in a PUBLISHED repo (acme/plain), so only its source link can be withheld.
    alpha.repos.push(publishedRepo());
    const fine = alpha.repos[4]!.commands[1]!;
    fine.package!.sourceUrl = 'git+https://github.com/acme/Ghost_Pkg_Zeta.git';
    fine.package!.sourceRepo = { owner: 'acme', name: 'Ghost_Pkg_Zeta' };
    fine.sourceRepoCanonical = { owner: 'acme', name: 'ghost-pkg-zeta' };
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(alpha));
    await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(beta));
    await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    for (const { file, text } of await allText(outDir)) expect(text.toLowerCase().replace(/[-_.]/g, ''), file).not.toContain('ghostpkgzeta');
    const pub = JSON.parse(await readFile(join(outDir, DATE, 'alpha.json'), 'utf8')) as PublicListReport;
    expect(pub.repos[4]!.repo).toMatchObject({ ref: { owner: 'acme', name: 'plain' } });
    const c = pub.repos[4]!.commands[1]!;
    if (isWithheld(c)) throw new Error('pinned-pkg is registered, in a published repo');
    expect(c.command.name).toBe('pinned-pkg');
    expect([c.package!.sourceUrl, c.package!.sourceRepo, c.sourceRepoCanonical]).toEqual([WITHHELD, null, null]);
  });

  it('the name of a repo withheld for its commands does not leak through a source link, in any list', async () => {
    const { alpha, beta } = fixtureReports();
    // A registered package in beta (other/thing, published) whose source link names acme/server-two (withheld in alpha).
    const pinned = beta.repos[1]!.commands[1]!;
    pinned.package!.sourceUrl = 'https://github.com/acme/server-two';
    pinned.package!.sourceRepo = { owner: 'acme', name: 'server-two' };
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(alpha));
    await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(beta));
    await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    for (const { file, text } of await allText(outDir)) expect(text.toLowerCase().replace(/[-_.]/g, ''), file).not.toContain('servertwo');
    const pub = JSON.parse(await readFile(join(outDir, DATE, 'beta.json'), 'utf8')) as PublicListReport;
    expect(pub.repos[1]!.repo).toMatchObject({ ref: { owner: 'other', name: 'thing' } });
    const c = pub.repos[1]!.commands[1]!;
    expect(!isWithheld(c) && [c.command.name, c.package!.sourceUrl, c.package!.sourceRepo]).toEqual(['pinned-py', WITHHELD, null]);
  });

  it('a registered sibling package of a withheld repo appears in no output byte, nor do its facts', async () => {
    const { alpha, beta } = fixtureReports();
    // fine-pkg is registered, next to withheld names in acme/server-two; give it identifying registry facts.
    const sib = alpha.repos[1]!.commands[2]!;
    sib.package!.sourceUrl = 'https://github.com/sibling-org/sibling-core';
    sib.package!.sourceRepo = { owner: 'sibling-org', name: 'sibling-core' };
    sib.sourceRepoCanonical = { owner: 'sibling-org', name: 'sibling-core' };
    sib.findings.push({ code: 'NO_PROVENANCE', severity: 'info', message: 'The npm package fine-pkg has no provenance.', ecosystem: 'npm', package: 'fine-pkg', lines: [7] });
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(alpha));
    await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(beta));
    await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    for (const { file, text } of await allText(outDir)) {
      const t = text.toLowerCase().replace(/[-_.]/g, '');
      for (const needle of ['finepkg', 'siblingorg', 'siblingcore', 'okpkg']) expect(t, `${needle} in ${file}`).not.toContain(needle);
    }
    const pub = JSON.parse(await readFile(join(outDir, DATE, 'alpha.json'), 'utf8')) as PublicListReport;
    expect(pub.repos[1]!.commands[2]).toEqual({ withheld: true, ecosystem: 'npm', role: 'own', codes: ['NO_PROVENANCE'] });
  });

  it('publishes a repo whose name contains a withheld name as "withheld repo #n", the same n in every list (G1/L3)', async () => {
    // acme/gone has no withheld command, so only its name can withhold it. It is linked from both lists.
    const { alpha, beta } = fixtureReports();
    alpha.repos[3]!.repo.ref = { owner: 'acme', name: 'ghost-pkg-zeta-server' };
    beta.repos.push(structuredClone(alpha.repos[3]!));
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(alpha));
    await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(beta));
    await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    const want = { withheld: true, label: 'withheld repo #3', status: 'not-found', readmePath: null, archived: null, isFork: null };
    for (const slug of ['alpha', 'beta']) {
      const text = await readFile(join(outDir, DATE, `${slug}.json`), 'utf8');
      expect(text.toLowerCase()).not.toContain('ghost-pkg-zeta');
      const pub = JSON.parse(text) as PublicListReport;
      // server-one (withheld command) is #1 in both lists; the name-hit repo is #3 in both.
      expect(pub.repos[0]!.repo).toMatchObject({ withheld: true, label: 'withheld repo #1' });
      expect(pub.repos.at(-1)!.repo).toEqual(want);
    }
  });

  it('summary counts are identical with and without --reveal', async () => {
    const hidden = await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    const shown = await publish({ rawDir, outDir: join(root, 'revealed'), date: DATE, reveal: true, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    expect({ ...hidden.summary, namesWithheld: null }).toEqual({ ...shown.summary, namesWithheld: null });
  });
});

describe('publish refuses a census that is not exactly lists.json (G6)', () => {
  it('refuses when a list has no raw results, unless allowIncomplete, which marks the summary', async () => {
    const lists = [...FIXTURE_LISTS, { slug: 'gamma', input: 'o/gamma', title: 'Gamma' }];
    await expect(publish({ rawDir, outDir, date: DATE, reveal: false, lists, gradeList, log: () => {} })).rejects.toThrow(/gamma/);
    const { summary } = await publish({ rawDir, outDir, date: DATE, reveal: false, lists, gradeList, allowIncomplete: true, log: () => {} });
    expect(summary.complete).toBe(false);
    expect(summary.missingLists).toEqual(['gamma']);
  });

  it('refuses raw results for a list that is not in lists.json', async () => {
    await expect(publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS.slice(0, 1), gradeList, log: () => {} })).rejects.toThrow(/beta/);
  });

  it('a complete census says so', async () => {
    const { summary } = await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    expect(summary.complete).toBe(true);
    expect(summary.missingLists).toEqual([]);
  });
});

describe('summary PREREG metrics, errors and token (G2, G3, G8)', () => {
  it('per list: M1–M7 with PREREG denominators, tokenUsed and error counts', async () => {
    const { alpha, beta } = fixtureReports();
    alpha.tokenUsed = true;
    alpha.repos[2]!.repo.status = 'error';
    alpha.repos[2]!.repo.readmePath = null;
    alpha.repos[0]!.commands[1]!.package!.status = 'error';
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(alpha));
    await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(beta));
    const { summary } = await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    const a = summary.lists[0]!;
    expect(a.tokenUsed).toBe(true);
    expect(summary.lists[1]!.tokenUsed).toBe(false);
    expect(summary.aggregate.tokenUsed).toBe(false);
    const p = a.stats.prereg;
    expect([p.M1.numerator, p.M1.n]).toEqual([2, 5]);
    expect([p.M1b.numerator, p.M1b.n]).toEqual([2, 2]);
    expect(p.M1c.uniqueClaimablePackages).toBe(2);
    expect([p.M2.numerator, p.M2.n]).toEqual([1, 5]);
    expect([p.M3.numerator, p.M3.n]).toEqual([4, 5]);
    // M4 over repos with a README: server-one, server-two (clean now errored, gone has none).
    expect([p.M4.numerator, p.M4.n, p.M4.share]).toEqual([1, 2, 0.5]);
    expect([p.M4b.numerator, p.M4b.n]).toEqual([1, 1]);
    // No canonical names in the fixture: M5 n = 0, share null.
    expect([p.M5.numerator, p.M5.n, p.M5.share]).toEqual([0, 0, null]);
    // Registered: fine-pkg only (okpkg's lookup errored).
    expect([p.M6.numerator, p.M6.n]).toEqual([0, 1]);
    expect([p.M7deprecated.numerator, p.M7deprecated.n]).toEqual([0, 1]);
    expect([p.M7new.numerator, p.M7new.n]).toEqual([0, 1]);
    expect(a.stats.errors).toEqual({ reposFailed: 1, lookupsFailed: 1, reposFailedShare: 0.25, flagged: true });
    expect(summary.lists[1]!.stats.errors).toEqual({ reposFailed: 0, lookupsFailed: 0, reposFailedShare: 0, flagged: false });
    expect(a.stats.reposFetched).toBe(3);
  });

  it('M5 counts own-by-manifest commands with canonical names known on both sides', async () => {
    const { alpha, beta } = fixtureReports();
    const two = beta.repos[1]!;
    two.repo.canonical = { owner: 'other', name: 'thing' };
    two.repo.manifestNames = [{ ecosystem: 'npm', name: 'NewIsh' }];
    two.commands[0]!.sourceRepoCanonical = { owner: 'else', name: 'where' };
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(alpha));
    await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(beta));
    const { summary } = await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    expect(summary.lists[1]!.stats.prereg.M5).toMatchObject({ numerator: 1, n: 1, share: 1 });
  });

  it('aggregate dedupes repos by canonical name when known (G10)', async () => {
    const { alpha, beta } = fixtureReports();
    // beta links acme/server-one under an old name; both resolve to the same canonical repo.
    beta.repos[0]!.repo.ref = { owner: 'acme', name: 'server-one-old' };
    beta.repos[0]!.repo.canonical = { owner: 'acme', name: 'server-one' };
    alpha.repos[0]!.repo.canonical = { owner: 'acme', name: 'server-one' };
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(alpha));
    await writeFile(join(rawDir, DATE, 'beta.json'), JSON.stringify(beta));
    const { summary } = await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    expect(summary.aggregate.stats.reposLinked).toBe(5);
  });
});

describe('publish removes stale output', () => {
  it('deletes JSON in the results folder that this run did not write', async () => {
    await mkdir(join(outDir, DATE), { recursive: true });
    await writeFile(join(outDir, DATE, 'old.json'), JSON.stringify({ name: 'ghost-pkg-zeta' }));
    await writeFile(join(outDir, DATE, 'notes.txt'), 'kept');
    await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    expect((await readdir(join(outDir, DATE))).sort()).toEqual(['alpha.json', 'beta.json', 'notes.txt', 'summary.json']);
  });
});

describe('publish --reveal', () => {
  it('keeps every name', async () => {
    await publish({ rawDir, outDir, date: DATE, reveal: true, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    const alpha = await readFile(join(outDir, DATE, 'alpha.json'), 'utf8');
    for (const name of WITHHELD_FORMS) expect(alpha).toContain(name);
    expect(alpha).not.toContain(WITHHELD);
    const s = JSON.parse(await readFile(join(outDir, DATE, 'summary.json'), 'utf8')) as CensusSummary;
    expect(s.namesWithheld).toBe(false);
  });
});

describe('summary arithmetic', () => {
  it('per list and aggregate (repos deduped across lists)', async () => {
    await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    const s = JSON.parse(await readFile(join(outDir, DATE, 'summary.json'), 'utf8')) as CensusSummary;
    expect(s.schemaVersion).toBe(1);
    expect(s.auditDate).toBe(DATE);
    expect(s.toolVersion).toBe('0.1.0');

    const a = s.lists[0]!;
    expect(a).toMatchObject({ slug: 'alpha', input: 'owner-a/awesome-alpha', auditedAt: '2026-12-08T10:00:00.000Z', toolVersion: '0.1.0', grade: 'F' });
    expect(a.stats).toMatchObject({
      reposLinked: 4,
      // G7: fetched = status !== 'error' (same as checks summarize); acme/gone is 'not-found', so it counts.
      reposFetched: 4,
      reposWithReadme: 3,
      reposWithCommands: 2,
      commands: 5,
      commandsByEcosystem: { npm: 4, pypi: 1 },
      uniquePackages: 5,
      unpinned: { count: 4, n: 5, share: 0.8 },
      reposByGrade: { A: 0, B: 0, C: 1, D: 0, F: 2, 'N/A': 1 },
    });
    expect(a.stats.findings.CLAIMABLE).toEqual({ count: 2, affected: 2, n: 5, denominator: 'commands', share: 0.4 });
    expect(a.stats.findings.UNREGISTERED).toEqual({ count: 1, affected: 1, n: 5, denominator: 'commands', share: 0.2 });
    expect(a.stats.findings.UNPINNED).toEqual({ count: 4, affected: 4, n: 5, denominator: 'commands', share: 0.8 });
    expect(a.stats.findings.IDENTITY_MISMATCH).toEqual({ count: 0, affected: 0, n: 5, denominator: 'commands', share: 0 });
    expect(a.stats.findings.PIPE_TO_SHELL).toEqual({ count: 1, affected: 1, n: 4, denominator: 'repos', share: 0.25 });
    expect(a.stats.findings.REPO_GONE).toEqual({ count: 1, affected: 1, n: 4, denominator: 'repos', share: 0.25 });
    expect(a.stats.findings.REPO_ARCHIVED).toEqual({ count: 0, affected: 0, n: 4, denominator: 'repos', share: 0 });

    const b = s.lists[1]!;
    expect(b.stats).toMatchObject({ reposLinked: 2, commands: 4, uniquePackages: 4, unpinned: { count: 3, n: 4, share: 0.75 } });
    expect(b.stats.findings.IDENTITY_MISMATCH.share).toBe(0.25);
    expect(b.stats.findings.NEW_PACKAGE.affected).toBe(1);
    expect(b.stats.findings.PIPE_TO_SHELL).toMatchObject({ affected: 1, n: 2, share: 0.5 });

    const g = s.aggregate;
    expect(g).toMatchObject({ lists: 2, dedupe: 'repos-by-canonical-else-ref', auditedFrom: '2026-12-08T10:00:00.000Z', auditedTo: '2026-12-08T12:00:00.000Z', grade: 'F' });
    expect(g.stats).toMatchObject({
      reposLinked: 5,
      reposWithCommands: 3,
      commands: 7,
      uniquePackages: 7,
      unpinned: { count: 5, n: 7 },
      reposByGrade: { A: 0, B: 0, C: 1, D: 1, F: 2, 'N/A': 1 },
    });
    expect(g.stats.findings.CLAIMABLE).toMatchObject({ affected: 2, n: 7 });
    expect(g.stats.findings.PIPE_TO_SHELL).toMatchObject({ affected: 1, n: 5, share: 0.2 });
    // The aggregate grade comes from the injected gradeList, over the deduped repos.
    expect(graded.at(-1)!.map((r) => r.repo.ref.name)).toEqual(['server-one', 'server-two', 'clean', 'gone', 'thing']);
  });

  it('shares are null when there is nothing to divide by', async () => {
    const empty = fixtureReports().alpha;
    empty.repos = [];
    await writeFile(join(rawDir, DATE, 'alpha.json'), JSON.stringify(empty));
    const { summary } = await publish({ rawDir, outDir, date: DATE, reveal: false, lists: FIXTURE_LISTS, gradeList, log: () => {} });
    expect(summary.lists[0]!.stats.unpinned.share).toBeNull();
    expect(summary.lists[0]!.stats.findings.CLAIMABLE.share).toBeNull();
    expect(summary.lists[0]!.stats.findings.REPO_GONE.share).toBeNull();
  });
});

describe('redaction helpers', () => {
  it('collects withheld names across all lists, and withholds text naming one in another list', () => {
    const { alpha, beta } = fixtureReports();
    const names = withheldNames([alpha]);
    // Rule: the owner/name of each repo with a withheld command is a withheld name too.
    expect(names.sort()).toEqual(['@lost-scope/phantom_tool', 'acme/server-one', 'acme/server-two', 'ghost-pkg-zeta', 'spectre-lib', 'spectre_lib']);
    // beta mentions spectre-lib only as plain text in a non-withheld command: that text is withheld whole (G1: no scrubbing).
    beta.repos[1]!.commands[0]!.command.occurrences[0]!.text = 'npx newish; uvx Spectre-Lib';
    const pub = redactReport(beta, names);
    const c = pub.repos[1]!.commands[0]!;
    if (isWithheld(c)) throw new Error('newish is not withheld');
    expect(c.command.occurrences[0]!.text).toBe(WITHHELD);
    expect(c.command.name).toBe('newish');
    expect(beta.repos[1]!.commands[0]!.command.occurrences[0]!.text).toBe('npx newish; uvx Spectre-Lib');
  });

  it('the scope of a CLAIMABLE scoped name is a withheld name too (it is what someone would register)', () => {
    const { alpha } = fixtureReports();
    const c = alpha.repos[1]!.commands[0]!;
    c.findings[0]!.code = 'CLAIMABLE';
    expect(withheldNames([alpha])).toContain('lost-scope');
  });
});

describe('parsePublishArgs', () => {
  it('requires --date', () => {
    expect(parsePublishArgs(['--date', DATE])).toEqual({ date: DATE, reveal: false });
    expect(parsePublishArgs(['--date', DATE, '--reveal'])).toEqual({ date: DATE, reveal: true });
    expect(parsePublishArgs(['--date', DATE, '--incomplete'])).toEqual({ date: DATE, reveal: false, incomplete: true });
    expect(() => parsePublishArgs([])).toThrow();
    expect(() => parsePublishArgs(['--date', 'x'])).toThrow();
  });
});
