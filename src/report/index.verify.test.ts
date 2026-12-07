// Verifier tests for spec E clauses 1-3, derived from the spec (not the implementation).
import { marked } from 'marked';
import { describe, expect, it } from 'vitest';
import type { CheckResult, Grade, ListReport, PackageFacts } from '../types.js';
import { command, finding, listReport, repo } from './fixtures.test-helpers.js';
import { renderBadge, renderBadgeEndpoint, renderCheck, renderJson, renderMarkdown, renderTerminal } from './index.js';

const ESC = '\x1b';

function shuffledReport(): ListReport {
  // Input order deliberately not worst-first.
  const r = listReport(
    [
      repo('o', 'bee', 'B', [command('bee-pkg', [finding('UNPINNED', { package: 'bee-pkg', lines: [3] })])]),
      repo('o', 'clean', 'A', [command('clean-pkg', [])]),
      repo('o', 'cee', 'C', [], [finding('REPO_ARCHIVED', { ecosystem: null, package: null, lines: [], message: 'Archived.' })]),
      repo('o', 'eff', 'F', [
        command('eff-pkg', [finding('CLAIMABLE', { package: 'eff-pkg', message: 'Claimable.', lines: [12, 40] })]),
      ]),
      repo('o', 'none', 'N/A', []),
      repo('o', 'dee', 'D', [
        command('dee_pkg', [finding('UNREGISTERED', { ecosystem: 'pypi', package: 'dee_pkg', message: 'Missing.', lines: [5] })]),
      ]),
    ],
    'F',
  );
  r.auditedAt = '2026-01-31T23:59:59.000Z';
  r.source = { input: 'some/list', kind: 'github-repo', repo: { owner: 'some', name: 'list' } };
  r.summary.reposLinked = 9;
  return r;
}

describe('verify clause 1: renderTerminal', () => {
  const out = renderTerminal(shuffledReport(), { color: false, tokenUsed: true });

  it('header carries source input, audit date, repos audited of linked and the list grade', () => {
    expect(out).toContain('some/list');
    expect(out).toContain('2026-01-31');
    expect(out).toMatch(/6 audited of 9 linked/);
    expect(out).toMatch(/Grade:\s+F/);
  });

  it('findings-by-code table lists code, severity, count and hides zero rows', () => {
    expect(out).toMatch(/CLAIMABLE\s+critical\s+1/);
    expect(out).toMatch(/UNREGISTERED\s+high\s+1/);
    expect(out).toMatch(/REPO_ARCHIVED\s+medium\s+1/);
    expect(out).toMatch(/UNPINNED\s+low\s+1/);
    for (const zero of ['IDENTITY_MISMATCH', 'NO_SOURCE_LINK', 'NEW_PACKAGE', 'DEPRECATED', 'PIPE_TO_SHELL', 'NO_PROVENANCE', 'REPO_GONE']) {
      expect(out).not.toContain(zero);
    }
  });

  it('orders repos with findings F, D, C, B and hides clean repos unless verbose', () => {
    const idx = ['F  o/eff', 'D  o/dee', 'C  o/cee', 'B  o/bee'].map((s) => out.indexOf(s));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(out).not.toContain('o/clean');
    expect(out).not.toContain('o/none');
    const v = renderTerminal(shuffledReport(), { color: false, tokenUsed: true, verbose: true });
    expect(v).toContain('o/clean');
    expect(v).toContain('o/none');
  });

  it('finding line is CODE  ecosystem:package  message  (L12, L40)', () => {
    expect(out).toMatch(/^\s*CLAIMABLE {2}npm:eff-pkg {2}Claimable\. {2}\(L12, L40\)$/m);
    expect(out).toMatch(/^\s*UNREGISTERED {2}pypi:dee_pkg {2}Missing\. {2}\(L5\)$/m);
  });

  it('ANSI colour only when opts.color', () => {
    expect(out).not.toContain(ESC);
    expect(renderTerminal(shuffledReport(), { color: true, tokenUsed: true })).toContain(ESC);
  });

  it('token footer only when no token was used', () => {
    expect(out).not.toMatch(/GITHUB_TOKEN/);
    expect(renderTerminal(shuffledReport(), { color: false, tokenUsed: false })).toMatch(/identity.*GITHUB_TOKEN/);
  });

  it('README-derived control characters (C0, C1) never reach the terminal raw', () => {
    const r = listReport(
      [
        repo('o', 'x', 'F', [
          command('x', [finding('CLAIMABLE', { package: `x${ESC}]0;title\x07`, message: `m\x9b2J\r\nfake line` })]),
        ]),
      ],
      'F',
    );
    r.source.input = `list${ESC}[2J`;
    const t = renderTerminal(r, { color: false, tokenUsed: true });
    expect(t).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
    expect(t).not.toContain('\nfake line');
  });

  it('Unicode bidi overrides / zero-width chars from README text are neutralised (Trojan-Source spoofing)', () => {
    const r = listReport(
      [repo('o', 'x', 'C', [], [finding('PIPE_TO_SHELL', { ecosystem: null, package: null, message: 'Pipes https://x.sh/a‮hs.lave | sh' })])],
      'C',
    );
    const t = renderTerminal(r, { color: false, tokenUsed: true });
    expect(t).not.toMatch(/[​-‏‪-‮⁦-⁩]/);
  });

  it('a list where no repo could be fetched is not presented as audited and clean', () => {
    const r = listReport([repo('o', 'one', 'N/A', []), repo('o', 'two', 'N/A', [])], 'N/A');
    for (const x of r.repos) x.repo.status = 'error';
    r.summary.reposFetched = 0;
    r.summary.reposLinked = 2;
    const t = renderTerminal(r, { color: false, tokenUsed: true });
    // Observed: "Repos:    2 audited of 2 linked" + "No findings." with no mention of the fetch errors.
    expect(t).toMatch(/error|could not|failed|unreachable/i);
    expect(t).not.toMatch(/2 audited of 2 linked/);
  });
});

describe('verify clause 1: renderCheck', () => {
  const errPkg: PackageFacts = {
    ecosystem: 'npm',
    name: 'some-pkg',
    normalizedName: 'some-pkg',
    status: 'error',
    claimability: null,
    similarTo: null,
    sourceUrl: null,
    sourceRepo: null,
    createdAt: null,
    latestVersion: null,
    deprecated: null,
    provenance: null,
  };
  const check = (): CheckResult => ({
    input: 'npx -y some-pkg',
    commands: [{ ...command('some-pkg', [finding('UNPINNED', { package: 'some-pkg', message: 'Not pinned.', lines: [1] })]), package: errPkg }],
    pipeToShell: [],
    skipped: [],
    findings: [],
  });

  it('same table + finding line format, no colour unless asked', () => {
    const out = renderCheck(check(), { color: false });
    expect(out).toContain('npx -y some-pkg');
    expect(out).toMatch(/UNPINNED\s+low\s+1/);
    expect(out).toMatch(/^\s*UNPINNED {2}npm:some-pkg {2}Not pinned\. {2}\(L1\)$/m);
    expect(out).not.toContain(ESC);
    expect(renderCheck(check(), { color: true })).toContain(ESC);
  });

  it('says when the registry lookup failed (status error) instead of looking checked', () => {
    // Observed: only "UNPINNED ..." is shown; nothing says existence/claimability was never checked.
    expect(renderCheck(check(), { color: false })).toMatch(/error|could not|failed|lookup/i);
  });

  it('bidi override in the untrusted command input is neutralised', () => {
    const c = check();
    c.input = 'curl https://x.sh/a‮hs.lave | sh';
    expect(renderCheck(c, { color: false })).not.toMatch(/[‪-‮⁦-⁩]/);
  });
});

describe('verify clause 2: renderJson', () => {
  it('2-space indent, trailing newline, key order as built (not sorted)', () => {
    const base = shuffledReport();
    // Build with a non-alphabetical key order and confirm it survives.
    const reordered = { grade: base.grade, schemaVersion: base.schemaVersion, summary: base.summary, tool: base.tool, auditedAt: base.auditedAt, source: base.source, repos: base.repos } as unknown as ListReport;
    const out = renderJson(reordered);
    expect(out.endsWith('\n')).toBe(true);
    expect(out.endsWith('\n\n')).toBe(false);
    expect(out.split('\n')[1]).toBe('  "grade": "F",');
    expect(Object.keys(JSON.parse(out))).toEqual(['grade', 'schemaVersion', 'summary', 'tool', 'auditedAt', 'source', 'repos']);
  });
});

describe('verify clause 2: renderMarkdown', () => {
  const nasty = ['a | b', 'a \\| b', 'ends with backslash \\', 'code `x | y` span', 'two || pipes'];
  const r = listReport(
    [
      repo(
        'o',
        'x',
        'C',
        nasty.map((m, i) => command(`p${i}`, [finding('NEW_PACKAGE', { package: `p${i}`, message: m, lines: [i + 1] })])),
      ),
    ],
    'C',
  );
  const md = renderMarkdown(r);

  it('has a title, summary table and list grade', () => {
    expect(md).toMatch(/^# .+/);
    expect(md).toMatch(/grade[^\n]*C/i);
    const tables = marked.lexer(md).filter((t) => t.type === 'table');
    expect(tables.length).toBeGreaterThanOrEqual(2);
  });

  it('per-repo findings table: every row parses into 5 cells with pipes in messages escaped', () => {
    const tables = marked.lexer(md).filter((t) => t.type === 'table') as unknown as { header: { text: string }[]; rows: { text: string }[][] }[];
    const per = tables.find((t) => t.header.map((h) => h.text).includes('Message'))!;
    expect(per).toBeDefined();
    expect(per.rows).toHaveLength(nasty.length);
    for (const row of per.rows) expect(row).toHaveLength(per.header.length);
    const msgIdx = per.header.findIndex((h) => h.text === 'Message');
    const pkgIdx = per.header.findIndex((h) => h.text === 'Package');
    // Note (repair wave): compare what a reader sees (the cell's inline tokens), not marked's raw
    // `.text`, which cannot represent an odd number of backslashes before an escaped pipe.
    const visible = (c: { text: string; tokens?: { type?: string; text?: string }[] }) => (c.tokens ? c.tokens.map((t) => (t.type === 'codespan' ? '`' + (t.text ?? '') + '`' : t.text ?? '')).join('') : c.text);
    const byPkg = new Map(per.rows.map((row) => [visible(row[pkgIdx] as never), visible(row[msgIdx] as never)]));
    // Every message must round-trip exactly (marked pads/truncates rows, so the cell count alone proves nothing).
    nasty.forEach((m, i) => expect(byPkg.get(`npm:p${i}`)).toBe(m));
  });
});

describe('verify clause 3: badge + endpoint', () => {
  const colors: Record<Grade, string> = { A: '#4c1', B: '#97ca00', C: '#dfb317', D: '#fe7d37', F: '#e05d44', 'N/A': '#9f9f9f' };
  it.each(Object.keys(colors) as Grade[])('grade %s: title, aria-label, colour, default label', (g) => {
    const svg = renderBadge(g);
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain(`aria-label="copypaste-audit: ${g}"`);
    expect(svg).toContain(`<title>copypaste-audit: ${g}</title>`);
    expect(svg).toContain(colors[g]);
    for (const other of Object.values(colors).filter((c) => c !== colors[g])) expect(svg).not.toContain(`"${other}"`);
    expect(JSON.parse(renderBadgeEndpoint(g))).toEqual({ schemaVersion: 1, label: 'copypaste-audit', message: g, color: colors[g] });
  });

  it('width follows label text length', () => {
    const width = (s: string) => Number(/width="(\d+(?:\.\d+)?)"/.exec(s)![1]);
    expect(width(renderBadge('A', 'x'.repeat(40)))).toBeGreaterThan(width(renderBadge('A', 'x'.repeat(10))) + 100);
  });

  it('escapes the label (no raw markup injection)', () => {
    const svg = renderBadge('A', '</text><script>alert(1)</script>');
    expect(svg).not.toContain('<script>');
  });
});
