// CLI tests live here (not src/cli.test.ts) so `vitest run src/report src/cli.ts` picks them up.
import { describe, expect, it, vi } from 'vitest';
import { main, type CliDeps } from '../cli.js';
import { createMapHttp } from '../http.js';
import type { AuditOptions, ListReport } from '../types.js';
import { VERSION } from '../version.js';
import { command, finding, listReport, repo, sampleCheck, sampleReport } from './fixtures.test-helpers.js';
import { renderBadge, renderCheck, renderJson, renderMarkdown, renderTerminal } from './index.js';

function fakeDeps(over: Partial<CliDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const files: Record<string, string> = {};
  const deps = {
    audit: vi.fn(async (_input: string, _opts: AuditOptions): Promise<ListReport> => sampleReport()),
    auditRepo: vi.fn(async (): Promise<ListReport> => sampleReport()),
    checkCommandText: vi.fn(async () => sampleCheck()),
    stdout: (t: string) => void out.push(t),
    stderr: (t: string) => void err.push(t),
    stdoutIsTTY: false,
    stderrIsTTY: false,
    env: {},
    http: createMapHttp({}),
    writeFile: async (p: string, d: string) => void (files[p] = d),
    ...over,
  } satisfies CliDeps;
  return { deps, stdout: () => out.join(''), stderr: () => err.join(''), files };
}

describe('main: check', () => {
  it('returns 0 and writes the rendered check to stdout (done-check)', async () => {
    const f = fakeDeps();
    expect(await main(['check', 'npx -y x'], f.deps)).toBe(0);
    expect(f.deps.checkCommandText).toHaveBeenCalledWith('npx -y x', expect.objectContaining({ http: f.deps.http }));
    expect(f.stdout()).toBe(renderCheck(sampleCheck(), { color: false }));
    expect(f.stderr()).toBe('');
  });

  it('works with only checkCommandText and stdout injected', async () => {
    let out = '';
    const code = await main(['check', 'npx -y x'], {
      checkCommandText: async () => sampleCheck(),
      stdout: (t) => void (out += t),
      stdoutIsTTY: false,
    });
    expect(code).toBe(0);
    expect(out).toBe(renderCheck(sampleCheck(), { color: false }));
  });

  it('--json prints the CheckResult as JSON', async () => {
    const f = fakeDeps();
    expect(await main(['check', 'npx -y x', '--json'], f.deps)).toBe(0);
    expect(JSON.parse(f.stdout())).toEqual(sampleCheck());
  });

  it('--fail-on applies to check findings', async () => {
    expect(await main(['check', 'npx -y x', '--fail-on', 'medium'], fakeDeps().deps)).toBe(1); // PIPE_TO_SHELL
    expect(await main(['check', 'npx -y x', '--fail-on', 'high'], fakeDeps().deps)).toBe(0);
  });

  it('--md and --badge are usage errors for check', async () => {
    for (const extra of [['--md'], ['--badge', 'b.svg']]) {
      const f = fakeDeps();
      expect(await main(['check', 'npx -y x', ...extra], f.deps)).toBe(2);
      expect(f.stdout()).toBe('');
      expect(f.stderr()).toMatch(/not available for check/);
    }
  });

  it('needs exactly one quoted command', async () => {
    expect(await main(['check'], fakeDeps().deps)).toBe(2);
    expect(await main(['check', 'npx', 'x'], fakeDeps().deps)).toBe(2);
  });
});

describe('main: list and repo', () => {
  it('audits a list and prints the terminal report to stdout', async () => {
    const f = fakeDeps();
    expect(await main(['punkpeye/awesome-mcp-servers'], f.deps)).toBe(0);
    expect(f.deps.audit).toHaveBeenCalledWith('punkpeye/awesome-mcp-servers', expect.objectContaining({ http: f.deps.http }));
    expect(f.stdout()).toBe(renderTerminal(sampleReport(), { color: false, tokenUsed: false }));
    expect(f.stderr()).toBe('');
  });

  it('colours output only when stdout is a TTY', async () => {
    const f = fakeDeps({ stdoutIsTTY: true });
    await main(['list.md'], f.deps);
    expect(f.stdout()).toContain('\x1b[');
  });

  it('repo <owner/repo> calls auditRepo with the parsed ref', async () => {
    const f = fakeDeps();
    expect(await main(['repo', 'zcaceres/fetch-mcp'], f.deps)).toBe(0);
    expect(f.deps.auditRepo).toHaveBeenCalledWith({ owner: 'zcaceres', name: 'fetch-mcp' }, expect.anything());
    expect(f.deps.audit).not.toHaveBeenCalled();
  });

  it('repo with a bad ref is a usage error', async () => {
    const f = fakeDeps();
    expect(await main(['repo', 'not-a-repo'], f.deps)).toBe(2);
    expect(f.stderr()).toMatch(/owner\/repo/);
  });

  it('--json and --md route the matching renderer to stdout', async () => {
    const j = fakeDeps();
    expect(await main(['x', '--json'], j.deps)).toBe(0);
    expect(j.stdout()).toBe(renderJson(sampleReport()));
    const m = fakeDeps();
    expect(await main(['x', '--md'], m.deps)).toBe(0);
    expect(m.stdout()).toBe(renderMarkdown(sampleReport()));
    expect(await main(['x', '--json', '--md'], fakeDeps().deps)).toBe(2);
  });

  it('--badge writes the SVG file and still prints the report', async () => {
    const f = fakeDeps();
    expect(await main(['x', '--badge', 'out/badge.svg'], f.deps)).toBe(0);
    expect(f.files['out/badge.svg']).toBe(renderBadge('D'));
    expect(f.stdout()).toContain('copypaste-audit 0.1.0');
  });

  it('passes --limit, --concurrency and the token through', async () => {
    const f = fakeDeps({ env: { GH_TOKEN: 'gh-secret' } });
    await main(['x', '--limit', '5', '--concurrency', '3'], f.deps);
    expect(f.deps.audit).toHaveBeenCalledWith('x', expect.objectContaining({ limit: 5, concurrency: 3, token: 'gh-secret' }));
    expect(f.stdout()).not.toContain('GITHUB_TOKEN');

    const g = fakeDeps({ env: { GITHUB_TOKEN: 'primary', GH_TOKEN: 'secondary' } });
    await main(['x'], g.deps);
    expect(g.deps.audit).toHaveBeenCalledWith('x', expect.objectContaining({ token: 'primary' }));

    const h = fakeDeps();
    await main(['x'], h.deps);
    expect(vi.mocked(h.deps.audit).mock.calls[0]![1].token).toBeUndefined();
    expect(h.stdout()).toContain('GITHUB_TOKEN');
  });

  it('accepts --no-cache', async () => {
    expect(await main(['x', '--no-cache'], fakeDeps().deps)).toBe(0);
  });

  it('progress goes to stderr only when stderr is a TTY', async () => {
    const progressAudit = async (_input: string, opts: AuditOptions) => {
      opts.onProgress?.(1, 2, { owner: 'acme', name: 'one' });
      opts.onProgress?.(2, 2, { owner: 'acme', name: 'two' });
      return sampleReport();
    };
    const quiet = fakeDeps({ audit: vi.fn(progressAudit) });
    await main(['x'], quiet.deps);
    expect(quiet.stderr()).toBe('');

    const tty = fakeDeps({ audit: vi.fn(progressAudit), stderrIsTTY: true });
    await main(['x'], tty.deps);
    expect(tty.stderr()).toContain('[2/2] acme/two');
    expect(tty.stdout()).not.toContain('[2/2]');
  });
});

describe('main: exit codes', () => {
  const lowOnly = () => listReport([repo('a', 'b', 'B', [command('b', [finding('UNPINNED')])])], 'A');

  it('0 without --fail-on even with findings', async () => {
    expect(await main(['x'], fakeDeps().deps)).toBe(0);
  });

  it('1 when a finding is at or above --fail-on, else 0', async () => {
    expect(await main(['x', '--fail-on', 'critical'], fakeDeps().deps)).toBe(1); // CLAIMABLE in sample
    expect(await main(['x', '--fail-on', 'low'], fakeDeps({ audit: vi.fn(async () => lowOnly()) }).deps)).toBe(1);
    expect(await main(['x', '--fail-on', 'medium'], fakeDeps({ audit: vi.fn(async () => lowOnly()) }).deps)).toBe(0);
    expect(await main(['x', '--fail-on', 'info'], fakeDeps({ audit: vi.fn(async () => lowOnly()) }).deps)).toBe(1);
  });

  it('counts repo-level findings for --fail-on', async () => {
    const gone = listReport([repo('a', 'b', 'C', [], [finding('REPO_GONE', { ecosystem: null, package: null, lines: [] })])], 'A');
    expect(await main(['x', '--fail-on', 'medium'], fakeDeps({ audit: vi.fn(async () => gone) }).deps)).toBe(1);
  });

  it.each([
    [[]],
    [['--bogus']],
    [['x', '--fail-on', 'severe']],
    [['x', '--limit', '0']],
    [['x', '--limit', 'ten']],
    [['x', '--concurrency', '-1']],
    [['x', 'y']],
  ])('2 on usage error %j, message on stderr, nothing on stdout', async (argv) => {
    const f = fakeDeps();
    expect(await main(argv, f.deps)).toBe(2);
    expect(f.stdout()).toBe('');
    expect(f.stderr()).toMatch(/^copypaste-audit: /);
    expect(f.deps.audit).not.toHaveBeenCalled();
  });

  it('2 on a fatal pipeline error, message only (no stack trace)', async () => {
    const f = fakeDeps({ audit: vi.fn(async () => Promise.reject(new Error('list not found: nope'))) });
    expect(await main(['nope'], f.deps)).toBe(2);
    expect(f.stdout()).toBe('');
    expect(f.stderr()).toBe('copypaste-audit: list not found: nope\n');
  });

  it('--help and --version print to stdout and exit 0', async () => {
    const h = fakeDeps();
    expect(await main(['--help'], h.deps)).toBe(0);
    expect(h.stdout()).toMatch(/Usage:/);
    expect(h.stdout()).toMatch(/--fail-on/);
    const v = fakeDeps();
    expect(await main(['--version'], v.deps)).toBe(0);
    expect(v.stdout()).toBe(`${VERSION}\n`);
  });
});
