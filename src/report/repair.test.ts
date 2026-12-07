// Builder tests for the report repair (REPAIRS.md E1–E5, E-lead, F1).
import { describe, expect, it, vi } from 'vitest';
import { main, type CliDeps } from '../cli.js';
import { createMapHttp } from '../http.js';
import type { CheckResult, CommandReport, ListReport, PackageFacts } from '../types.js';
import { command, finding, listReport, repo, sampleCheck, sampleReport } from './fixtures.test-helpers.js';
import { renderBadge, renderCheck, renderJson, renderJsonValue, renderMarkdown, renderTerminal } from './index.js';

const errPkg = (name: string): PackageFacts => ({
  ecosystem: 'npm',
  name,
  normalizedName: name,
  status: 'error',
  claimability: null,
  similarTo: null,
  sourceUrl: null,
  sourceRepo: null,
  createdAt: null,
  latestVersion: null,
  deprecated: null,
  provenance: null,
});

const errored = (name: string): CommandReport => ({ ...command(name, []), package: errPkg(name) });

/** One repo that could not be fetched, one whose only lookup failed. */
function partialReport(): ListReport {
  const r = listReport([repo('o', 'down', 'N/A', []), repo('o', 'up', 'N/A', [errored('flaky-pkg')])], 'N/A');
  r.repos[0]!.repo.status = 'error';
  r.summary.reposLinked = 2;
  r.summary.reposFetched = 1;
  r.summary.reposFailed = 1;
  r.summary.lookupsFailed = 1;
  return r;
}

function fakeDeps(over: Partial<CliDeps> = {}) {
  let out = '';
  let err = '';
  const deps = {
    audit: vi.fn(async () => sampleReport()),
    auditRepo: vi.fn(async () => sampleReport()),
    checkCommandText: vi.fn(async () => sampleCheck()),
    stdout: (t: string) => void (out += t),
    stderr: (t: string) => void (err += t),
    stdoutIsTTY: false,
    stderrIsTTY: false,
    env: {},
    http: createMapHttp({}),
    writeFile: async () => {},
    ...over,
  } satisfies CliDeps;
  return { deps, out: () => out, err: () => err };
}

describe('E1 / F1: errors are shown as NOT CHECKED, never as clean', () => {
  it('terminal: header counts fetched and failed repos, lookups that failed, and lists each NOT CHECKED item', () => {
    const t = renderTerminal(partialReport(), { color: false });
    expect(t).toContain('Repos:    1 fetched (1 failed) of 2 linked');
    expect(t).toContain('Lookups:  1 package lookup(s) failed: not checked');
    expect(t).toMatch(/^ {3}NOT CHECKED {2}o\/down {2}could not be fetched/m);
    expect(t).toMatch(/^ {3}NOT CHECKED {2}o\/up {2}npm:flaky-pkg {2}registry lookup failed.*\(L12\)$/m);
    expect(t).not.toMatch(/^No findings\.$/m);
  });

  it('terminal: a report with no errors keeps the plain header and no Not checked section', () => {
    const t = renderTerminal(sampleReport(), { color: false });
    expect(t).toContain('Repos:    6 audited of 8 linked');
    expect(t).not.toContain('NOT CHECKED');
    expect(t).not.toContain('Lookups:');
  });

  it('markdown: failed counts in the summary table and a Not checked table; errored repos are not counted as clean', () => {
    const md = renderMarkdown(partialReport());
    expect(md).toContain('| Repos failed (not checked) | 1 |');
    expect(md).toContain('| Package lookups failed (not checked) | 1 |');
    expect(md).toContain('## Not checked');
    expect(md).toMatch(/\| NOT CHECKED \| o\/down \| {2}\| could not be fetched/);
    expect(md).toMatch(/\| NOT CHECKED \| o\/up \| npm:flaky-pkg \| registry lookup failed[^|]*\| L12 \|/);
    expect(md).toContain('1 repo(s) with no findings not listed.');
    expect(md).not.toMatch(/^No findings\.$/m);
  });

  it('check: header counts failed lookups, NOT CHECKED line per errored package, skipped still listed', () => {
    const c: CheckResult = { ...sampleCheck(), commands: [errored('some-pkg')] };
    const t = renderCheck(c, { color: false });
    expect(t).toContain('Lookups:  1 failed: not checked');
    expect(t).toMatch(/^ {3}NOT CHECKED {2}npm:some-pkg {2}registry lookup failed.*\(L12\)$/m);
    expect(t).toContain('[placeholder]  your-package');
  });

  it('check: no findings + failed lookup does not print a bare "No findings."', () => {
    const t = renderCheck({ input: 'npx -y a@1.0.0', commands: [errored('a')], pipeToShell: [], skipped: [], findings: [] }, { color: false });
    expect(t).not.toMatch(/^No findings\.$/m);
    expect(t).toContain('not checked');
  });

  it('report.tokenUsed suppresses the token footer when opts.tokenUsed is not given', () => {
    const r = sampleReport();
    r.tokenUsed = true;
    expect(renderTerminal(r, { color: false })).not.toContain('GITHUB_TOKEN');
    expect(renderMarkdown(r)).toContain('| GitHub token | used |');
  });
});

describe('E1: CLI exit codes and stderr warnings', () => {
  it('check with a failed lookup -> 2 even without --fail-on, warning on stderr, report on stdout', async () => {
    const f = fakeDeps({ checkCommandText: vi.fn(async () => ({ ...sampleCheck(), commands: [errored('x')] })) });
    expect(await main(['check', 'npx -y x'], f.deps)).toBe(2);
    expect(f.err()).toMatch(/^copypaste-audit: warning: 1 package lookup\(s\) failed/);
    expect(f.out()).toContain('NOT CHECKED');
  });

  it('list where some repos failed -> warning, exit decided by --fail-on as usual', async () => {
    const f = fakeDeps({ audit: vi.fn(async () => partialReport()) });
    expect(await main(['l'], f.deps)).toBe(0);
    expect(f.err()).toMatch(/1 repo\(s\) could not be fetched and 1 package lookup\(s\) failed/);
  });

  it('list where no repo could be fetched -> 2 regardless of --fail-on', async () => {
    const r = listReport([repo('o', 'a', 'N/A', [])], 'N/A');
    r.repos[0]!.repo.status = 'error';
    r.summary.reposFetched = 0;
    r.summary.reposFailed = 1;
    const f = fakeDeps({ audit: vi.fn(async () => r) });
    expect(await main(['l'], f.deps)).toBe(2);
    expect(f.err()).toMatch(/could not be fetched/);
  });

  it('a clean list run writes nothing to stderr', async () => {
    const f = fakeDeps();
    expect(await main(['l'], f.deps)).toBe(0);
    expect(f.err()).toBe('');
  });
});

describe('E2: bidi / zero-width characters are stripped from terminal and markdown text', () => {
  const sneaky = 'a\u202eb\u200bc\u2066d\ufeffe\u2028f';
  const r = listReport([repo('o', 'x', 'C', [], [finding('PIPE_TO_SHELL', { ecosystem: null, package: null, message: sneaky })])], 'C');
  it('terminal', () => {
    const t = renderTerminal(r, { color: false, tokenUsed: true });
    expect(t).not.toMatch(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/);
    expect(t).toContain('abcde f');
  });
  it('markdown', () => {
    expect(renderMarkdown(r)).not.toMatch(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/);
  });
});

describe('E3a: JSON escapes C1 controls and bidi / zero-width characters', () => {
  const s = 'x\u007f\u0085\u202e\u200b\u2028\ufeffy';
  it('renderJson writes them as \\uXXXX and still round-trips', () => {
    const r = sampleReport();
    r.source.input = s;
    const out = renderJson(r);
    expect(out).not.toMatch(/[\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/);
    expect(out).toContain('x\\u007f\\u0085\\u202e\\u200b\\u2028\\ufeffy');
    expect(JSON.parse(out)).toEqual(r);
  });
  it('check --json uses the same helper', async () => {
    const c = { ...sampleCheck(), input: s };
    const f = fakeDeps({ checkCommandText: vi.fn(async () => c) });
    await main(['check', 'x', '--json'], f.deps);
    expect(f.out()).toBe(renderJsonValue(c));
    expect(f.out()).not.toContain('\u202e');
  });
});

describe('E5: badge label drops lone surrogates and noncharacters', () => {
  it('keeps the visible text only', () => {
    const svg = renderBadge('A', 'ab\ufffec\ud800d\u{1ffff}e\ufdd0f');
    expect(svg).toContain('aria-label="abcdef: A"');
    expect(svg).not.toMatch(/[\ud800-\udfff\ufffe\uffff\ufdd0-\ufdef]/);
  });
});

describe('E-lead: NO_COLOR and repo URLs', () => {
  it('NO_COLOR disables colour on a TTY', async () => {
    const f = fakeDeps({ stdoutIsTTY: true, env: { NO_COLOR: '1' } });
    await main(['l'], f.deps);
    expect(f.out()).not.toContain('\x1b[');
    const g = fakeDeps({ stdoutIsTTY: true, env: { NO_COLOR: '' } });
    await main(['l'], g.deps);
    expect(g.out()).toContain('\x1b[');
  });

  it.each(['https://github.com/o/r', 'https://github.com/o/r/', 'https://github.com/o/r.git', 'o/r'])('repo %s -> {o, r}', async (arg) => {
    const f = fakeDeps();
    expect(await main(['repo', arg], f.deps)).toBe(0);
    expect(f.deps.auditRepo).toHaveBeenCalledWith({ owner: 'o', name: 'r' }, expect.anything());
  });

  it('a non-GitHub URL is still a usage error', async () => {
    expect(await main(['repo', 'https://gitlab.com/o/r'], fakeDeps().deps)).toBe(2);
  });
});
