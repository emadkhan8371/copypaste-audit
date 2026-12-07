// Verifier tests for spec E clause 4 (CLI), derived from the spec + PLAN.md §6.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditOptions, CheckResult, ListReport, PackageFacts } from '../types.js';
import { command, finding, listReport, repo } from './fixtures.test-helpers.js';
import { renderBadge, renderCheck, renderJson } from './index.js';

const createHttpCalls: unknown[] = [];
vi.mock('../http.js', async (orig) => {
  const real = await orig<typeof import('../http.js')>();
  return {
    ...real,
    createHttp: (opts: unknown) => {
      createHttpCalls.push(opts);
      return real.createMapHttp({});
    },
  };
});

const { main } = await import('../cli.js');
type Deps = NonNullable<Parameters<typeof main>[1]>;

const critical = (): ListReport =>
  listReport([repo('o', 'r', 'F', [command('p', [finding('CLAIMABLE')])])], 'F');
const clean = (): ListReport => listReport([repo('o', 'r', 'A', [command('p', [])])], 'A');

function harness(over: Deps = {}) {
  let out = '';
  let err = '';
  const files: Record<string, string> = {};
  const deps: Deps = {
    audit: vi.fn(async () => critical()),
    auditRepo: vi.fn(async () => critical()),
    checkCommandText: vi.fn(async (): Promise<CheckResult> => ({ input: 'npx -y x', commands: [], pipeToShell: [], skipped: [], findings: [] })),
    stdout: (t) => void (out += t),
    stderr: (t) => void (err += t),
    stdoutIsTTY: false,
    stderrIsTTY: false,
    env: {},
    writeFile: async (p, d) => void (files[p] = d),
    ...over,
  };
  return { deps, out: () => out, err: () => err, files };
}

beforeEach(() => {
  createHttpCalls.length = 0;
});

describe('verify clause 4: done-check and routing', () => {
  it("main(['check','npx -y x'], fakeDeps) returns 0 and writes the rendered check to stdout", async () => {
    const h = harness();
    expect(await main(['check', 'npx -y x'], h.deps)).toBe(0);
    expect(h.out()).toBe(renderCheck({ input: 'npx -y x', commands: [], pipeToShell: [], skipped: [], findings: [] }, { color: false }));
    expect(h.err()).toBe('');
  });

  it('list report goes to stdout only; stderr silent when not a TTY', async () => {
    const h = harness({ audit: vi.fn(async (_i: string, o: AuditOptions) => (o.onProgress?.(1, 1, { owner: 'o', name: 'r' }), clean())) });
    expect(await main(['some/list'], h.deps)).toBe(0);
    expect(h.out()).toMatch(/Grade:\s+A/);
    expect(h.err()).toBe('');
  });

  it('progress goes to stderr when stderr is a TTY, never to stdout', async () => {
    const h = harness({
      stderrIsTTY: true,
      audit: vi.fn(async (_i: string, o: AuditOptions) => (o.onProgress?.(1, 1, { owner: 'o', name: 'progress-me' }), clean())),
    });
    await main(['some/list'], h.deps);
    expect(h.err()).toContain('o/progress-me');
    expect(h.out()).not.toContain('progress-me');
  });

  it('--json output is parseable and equals renderJson; --badge still writes the file', async () => {
    const h = harness();
    expect(await main(['some/list', '--json', '--badge', 'b.svg'], h.deps)).toBe(0);
    expect(h.out()).toBe(renderJson(critical()));
    expect(h.files['b.svg']).toBe(renderBadge('F'));
  });
});

describe('verify clause 4: --fail-on thresholds', () => {
  it.each([
    ['critical', 1],
    ['high', 1],
    ['medium', 1],
    ['low', 1],
    ['info', 1],
  ])('critical finding with --fail-on %s → %i', async (sev, code) => {
    expect(await main(['l', '--fail-on', sev], harness().deps)).toBe(code);
  });

  it('only-medium findings: --fail-on high → 0, medium → 1', async () => {
    const med = () => listReport([repo('o', 'r', 'C', [command('p', [finding('DEPRECATED')])])], 'C');
    expect(await main(['l', '--fail-on', 'high'], harness({ audit: vi.fn(async () => med()) }).deps)).toBe(0);
    expect(await main(['l', '--fail-on', 'medium'], harness({ audit: vi.fn(async () => med()) }).deps)).toBe(1);
  });

  it('no findings with --fail-on info → 0', async () => {
    expect(await main(['l', '--fail-on', 'info'], harness({ audit: vi.fn(async () => clean()) }).deps)).toBe(0);
  });
});

describe('verify clause 4: token, cache, usage', () => {
  it('GITHUB_TOKEN preferred, GH_TOKEN fallback (also when GITHUB_TOKEN is empty)', async () => {
    const a = harness({ env: { GITHUB_TOKEN: 'one', GH_TOKEN: 'two' } });
    await main(['l'], a.deps);
    expect(vi.mocked(a.deps.audit!).mock.calls[0]![1].token).toBe('one');
    const b = harness({ env: { GITHUB_TOKEN: '', GH_TOKEN: 'two' } });
    await main(['l'], b.deps);
    expect(vi.mocked(b.deps.audit!).mock.calls[0]![1].token).toBe('two');
  });

  it('real http uses ~/.cache/copypaste-audit, and no cache dir with --no-cache', async () => {
    await main(['l'], harness().deps);
    expect(createHttpCalls).toEqual([{ cacheDir: join(homedir(), '.cache', 'copypaste-audit') }]);
    createHttpCalls.length = 0;
    await main(['l', '--no-cache'], harness().deps);
    expect(createHttpCalls).toHaveLength(1);
    expect((createHttpCalls[0] as { cacheDir?: string }).cacheDir).toBeUndefined();
  });

  it.each([[['l', '--limit', '1.5']], [['l', '--concurrency', '0']], [['repo']], [['repo', 'a/b', 'c']], [['check', '--json']], [['--md', '--json', 'l']]])(
    'usage error %j → 2, stderr message, no stdout, pipeline not called',
    async (argv) => {
      const h = harness();
      expect(await main(argv, h.deps)).toBe(2);
      expect(h.out()).toBe('');
      expect(h.err()).toMatch(/^copypaste-audit: /);
      expect(h.deps.audit).not.toHaveBeenCalled();
      expect(h.deps.checkCommandText).not.toHaveBeenCalled();
    },
  );

  it('fatal error: exit 2, message on stderr, no stack trace (Error and non-Error)', async () => {
    const e = new Error('boom');
    const h = harness({ audit: vi.fn(async () => Promise.reject(e)) });
    expect(await main(['l'], h.deps)).toBe(2);
    expect(h.err()).toContain('boom');
    expect(h.err()).not.toMatch(/\n\s+at /);
    const s = harness({ audit: vi.fn(async () => Promise.reject('plain string')) });
    expect(await main(['l'], s.deps)).toBe(2);
    expect(s.err()).toContain('plain string');
  });

  it('badge write failure is a fatal error (exit 2), not a crash', async () => {
    const h = harness({ writeFile: async () => Promise.reject(new Error('EACCES: permission denied')) });
    expect(await main(['l', '--badge', '/nope/b.svg'], h.deps)).toBe(2);
    expect(h.err()).toMatch(/EACCES/);
  });
});

describe('verify clause 4 / PLAN §6: network errors are not reported as a clean pass', () => {
  it('every linked repo failed to fetch → not exit 0, warning on stderr', async () => {
    const r = listReport([repo('o', 'one', 'N/A', []), repo('o', 'two', 'N/A', [])], 'N/A');
    for (const x of r.repos) x.repo.status = 'error';
    r.summary.reposFetched = 0;
    const h = harness({ audit: vi.fn(async () => r) });
    const code = await main(['./list.md', '--fail-on', 'info'], h.deps);
    // Observed: exit 0, stderr empty, stdout "2 audited of 2 linked ... No findings."
    expect(code).not.toBe(0);
    expect(h.err()).toMatch(/error|could not|failed/i);
  });

  it('check whose registry lookup errored → not exit 0 under --fail-on high, warning on stderr', async () => {
    const pkg: PackageFacts = {
      ecosystem: 'npm', name: 'some-pkg', normalizedName: 'some-pkg', status: 'error', claimability: null, similarTo: null,
      sourceUrl: null, sourceRepo: null, createdAt: null, latestVersion: null, deprecated: null, provenance: null,
    };
    const res: CheckResult = {
      input: 'npx -y some-pkg',
      commands: [{ ...command('some-pkg', [finding('UNPINNED', { package: 'some-pkg' })]), package: pkg }],
      pipeToShell: [],
      skipped: [],
      findings: [],
    };
    const h = harness({ checkCommandText: vi.fn(async () => res) });
    const code = await main(['check', 'npx -y some-pkg', '--fail-on', 'high'], h.deps);
    // Observed: exit 0 and nothing on stderr; a CI gate passes a package that was never looked up.
    expect(code).not.toBe(0);
    expect(h.err()).toMatch(/error|could not|failed/i);
  });
});
