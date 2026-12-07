import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { createMapHttp } from '../src/http.js';
import type { AuditOptions, ListReport } from '../src/types.js';
import { loadLists, parseRunArgs, runCensus, type CensusList } from './run.js';
import { fixtureReports, listReport } from './test-fixtures.js';

const LISTS: CensusList[] = [
  { slug: 'one', input: 'o/one', title: 'One' },
  { slug: 'two', input: 'o/two', title: 'Two' },
  { slug: 'three', input: 'o/three', title: 'Three' },
];

function fakeAudit(fail: string[] = []) {
  const calls: { input: string; opts: AuditOptions }[] = [];
  const audit = async (input: string, opts: AuditOptions): Promise<ListReport> => {
    calls.push({ input, opts });
    if (fail.includes(input)) throw new Error(`boom: ${input}`);
    opts.onProgress?.(1, 1, { owner: 'acme', name: 'x' });
    return listReport(input, fixtureReports().alpha.repos, 'F');
  };
  return { audit, calls };
}

let rawDir: string;
const http = createMapHttp({});
const quiet = () => {};

beforeEach(async () => {
  rawDir = await mkdtemp(join(tmpdir(), 'census-run-'));
});

describe('runCensus', () => {
  it('audits every list and writes <rawDir>/<date>/<slug>.json with the full report', async () => {
    const { audit, calls } = fakeAudit();
    const res = await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit, http, token: 'tok', log: quiet });
    expect(res.written).toEqual(['one', 'two', 'three']);
    expect(res.failed).toEqual([]);
    expect((await readdir(join(rawDir, '2026-12-08'))).sort()).toEqual(['one.json', 'three.json', 'two.json']);
    const saved = JSON.parse(await readFile(join(rawDir, '2026-12-08', 'two.json'), 'utf8')) as ListReport;
    expect(saved.source.input).toBe('o/two');
    expect(saved.repos).toHaveLength(4);
    expect(calls.map((c) => c.input)).toEqual(['o/one', 'o/two', 'o/three']);
    for (const c of calls) {
      expect(c.opts.http).toBe(http);
      expect(c.opts.token).toBe('tok');
      expect(c.opts.concurrency).toBe(8);
      expect(c.opts.limit).toBeUndefined();
    }
  });

  it('is resumable: existing files are skipped, --force redoes them', async () => {
    const first = fakeAudit();
    await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit: first.audit, http, log: quiet });
    expect(first.calls).toHaveLength(3);

    const second = fakeAudit();
    const res2 = await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit: second.audit, http, log: quiet });
    expect(second.calls).toHaveLength(0);
    expect(res2.skipped).toEqual(['one', 'two', 'three']);

    const forced = fakeAudit();
    const res3 = await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit: forced.audit, http, force: true, log: quiet });
    expect(forced.calls).toHaveLength(3);
    expect(res3.written).toEqual(['one', 'two', 'three']);
  });

  it('resumes only the missing lists; a leftover temp file does not count as done', async () => {
    const dir = join(rawDir, '2026-12-08');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'one.json'), JSON.stringify(listReport('o/one', [], 'N/A')));
    await writeFile(join(dir, 'two.json.tmp-123'), '{"partial":');
    const { audit, calls } = fakeAudit();
    const res = await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit, http, log: quiet });
    expect(calls.map((c) => c.input)).toEqual(['o/two', 'o/three']);
    expect(res.skipped).toEqual(['one']);
    expect(existsSync(join(dir, 'two.json'))).toBe(true);
  });

  it('one failing list does not stop the others and is reported as failed', async () => {
    const lines: string[] = [];
    const { audit, calls } = fakeAudit(['o/two']);
    const res = await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit, http, log: (l) => lines.push(l) });
    expect(calls).toHaveLength(3);
    expect(res.written).toEqual(['one', 'three']);
    expect(res.failed).toEqual([{ slug: 'two', error: 'boom: o/two' }]);
    expect(existsSync(join(rawDir, '2026-12-08', 'two.json'))).toBe(false);
    expect(lines.some((l) => l.includes('two') && l.includes('FAILED') && l.includes('boom'))).toBe(true);
    // A rerun retries only the failed list.
    const retry = fakeAudit();
    await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit: retry.audit, http, log: quiet });
    expect(retry.calls.map((c) => c.input)).toEqual(['o/two']);
  });

  it('--only and --limit narrow the run', async () => {
    const { audit, calls } = fakeAudit();
    const res = await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit, http, only: 'three', limit: 5, log: quiet });
    expect(calls.map((c) => c.input)).toEqual(['o/three']);
    expect(calls[0]!.opts.limit).toBe(5);
    expect(res.written).toEqual(['three']);
  });

  it('L4: a --limit run writes to <date>-limit-<n>, so a later full run of that date is not skipped', async () => {
    const trial = fakeAudit();
    await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit: trial.audit, http, limit: 5, log: quiet });
    expect((await readdir(rawDir)).sort()).toEqual(['2026-12-08-limit-5']);
    expect((await readdir(join(rawDir, '2026-12-08-limit-5'))).sort()).toEqual(['one.json', 'three.json', 'two.json']);
    const full = fakeAudit();
    const res = await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit: full.audit, http, log: quiet });
    expect(full.calls).toHaveLength(3);
    expect(res.written).toEqual(['one', 'two', 'three']);
    expect((await readdir(join(rawDir, '2026-12-08'))).sort()).toEqual(['one.json', 'three.json', 'two.json']);
  });

  it('an unknown --only slug is a failure, with no audit call', async () => {
    const { audit, calls } = fakeAudit();
    const res = await runCensus({ lists: LISTS, rawDir, date: '2026-12-08', audit, http, only: 'nope', log: quiet });
    expect(calls).toHaveLength(0);
    expect(res.failed).toHaveLength(1);
  });
});

describe('parseRunArgs', () => {
  it('parses flags and defaults the date to today (UTC)', () => {
    expect(parseRunArgs([], new Date('2026-12-08T23:30:00Z'))).toEqual({ date: '2026-12-08', force: false });
    expect(parseRunArgs(['--only', 'x', '--limit', '10', '--date', '2026-01-02', '--force'])).toEqual({
      only: 'x',
      limit: 10,
      date: '2026-01-02',
      force: true,
    });
    expect(() => parseRunArgs(['--date', '8 Dec'])).toThrow();
    expect(() => parseRunArgs(['--limit', '0'])).toThrow();
    expect(() => parseRunArgs(['--bogus'])).toThrow();
  });
});

describe('lists.json and the CLI', () => {
  // L5: lists.json = the 11 lists in PREREG.md, slugs as written there (replaces the five seed lists).
  it('holds the eleven PREREG lists with PREREG slugs', async () => {
    const lists = await loadLists();
    expect(lists.map((l) => [l.slug, l.input])).toEqual([
      ['punkpeye-mcp', 'punkpeye/awesome-mcp-servers'],
      ['composio-skills', 'ComposioHQ/awesome-claude-skills'],
      ['awesome-claude-code', 'hesreallyhim/awesome-claude-code'],
      ['voltagent-skills', 'VoltAgent/awesome-agent-skills'],
      ['voltagent-subagents', 'VoltAgent/awesome-claude-code-subagents'],
      ['travisvn-skills', 'travisvn/awesome-claude-skills'],
      ['behisecc-skills', 'BehiSecc/awesome-claude-skills'],
      ['heilcheng-skills', 'heilcheng/awesome-agent-skills'],
      ['appcypher-mcp', 'appcypher/awesome-mcp-servers'],
      ['libukai-skills', 'libukai/awesome-agent-skills'],
      ['official-mcp', 'modelcontextprotocol/servers'],
    ]);
    for (const l of lists) {
      expect(l.slug).toMatch(/^[a-z0-9-]+$/);
      expect(l.title.length).toBeGreaterThan(0);
    }
    expect(new Set(lists.map((l) => l.slug)).size).toBe(lists.length);
  });

  it('exits 1 when a list fails (unknown --only slug: no network, nothing written)', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'census/run.ts', '--only', 'no-such-list', '--date', '2000-01-01'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no-such-list');
    expect(existsSync(join(root, 'census', 'results-raw', '2000-01-01'))).toBe(false);
  });
});
