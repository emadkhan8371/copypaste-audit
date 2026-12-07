// Census runner (slice G). Audits every list in census/lists.json and writes the full report to
// census/results-raw/<date>/<slug>.json (gitignored). Resumable: a list whose file exists is skipped
// unless --force. One failing list never stops the others; the exit code is 1 if any failed.
// A --limit run is a trial, not the census: it writes to census/results-raw/<date>-limit-<n>/, which
// publish (--date YYYY-MM-DD) never reads and a later full run never mistakes for done.
//
//   npx tsx census/run.ts [--only slug] [--limit n] [--date YYYY-MM-DD] [--force]
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuditOptions, Http, ListReport } from '../src/types.js';

export interface CensusList {
  slug: string;
  input: string;
  title: string;
}

export type AuditFn = (input: string, opts: AuditOptions) => Promise<ListReport>;

export interface RunOptions {
  lists: CensusList[];
  /** The results-raw root; files go to <rawDir>/<date>/<slug>.json (<rawDir>/<date>-limit-<n>/ with a limit). */
  rawDir: string;
  date: string;
  only?: string;
  limit?: number;
  force?: boolean;
  token?: string;
  concurrency?: number;
  audit: AuditFn;
  http: Http;
  log?: (line: string) => void;
}

export interface RunResult {
  written: string[];
  skipped: string[];
  failed: { slug: string; error: string }[];
}

const CENSUS_DIR = dirname(fileURLToPath(import.meta.url));

export function todayUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The folder a run writes to: <rawDir>/<date>, or <rawDir>/<date>-limit-<n> for a --limit run. */
export function runDir(rawDir: string, date: string, limit?: number): string {
  return join(rawDir, limit === undefined ? date : `${date}-limit-${limit}`);
}

export async function runCensus(opts: RunOptions): Promise<RunResult> {
  const log = opts.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const outDir = runDir(opts.rawDir, opts.date, opts.limit);
  const result: RunResult = { written: [], skipped: [], failed: [] };
  let lists = opts.lists;
  if (opts.only !== undefined) {
    lists = lists.filter((l) => l.slug === opts.only);
    if (lists.length === 0) {
      result.failed.push({ slug: opts.only, error: `no list with slug "${opts.only}" in lists.json` });
      log(`census: no list with slug "${opts.only}"`);
      return result;
    }
  }
  await mkdir(outDir, { recursive: true });
  for (const [i, list] of lists.entries()) {
    const file = join(outDir, `${list.slug}.json`);
    const tag = `[${i + 1}/${lists.length}] ${list.slug}`;
    if (!opts.force && (await exists(file))) {
      log(`${tag}: already done, skipping (--force to redo)`);
      result.skipped.push(list.slug);
      continue;
    }
    log(`${tag}: auditing ${list.input}`);
    const started = Date.now();
    try {
      const report = await opts.audit(list.input, {
        http: opts.http,
        token: opts.token,
        concurrency: opts.concurrency ?? 8,
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
        onProgress: (done, total, repo) => {
          if (done === total || done % 25 === 0) log(`${tag}: ${done}/${total} repos (last ${repo.owner}/${repo.name})`);
        },
      });
      // Write to a temp name then rename, so a crash never leaves a partial file that resume would skip.
      const tmp = `${file}.tmp-${process.pid}`;
      await writeFile(tmp, `${JSON.stringify(report, null, 2)}\n`);
      await rename(tmp, file);
      result.written.push(list.slug);
      log(`${tag}: done in ${((Date.now() - started) / 1000).toFixed(1)}s, ${report.repos.length} repos → ${file}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result.failed.push({ slug: list.slug, error: message });
      log(`${tag}: FAILED: ${message}`);
    }
  }
  log(`census: ${result.written.length} written, ${result.skipped.length} skipped, ${result.failed.length} failed`);
  return result;
}

export interface RunArgs {
  only?: string;
  limit?: number;
  date: string;
  force: boolean;
}

export function parseRunArgs(argv: string[], now = new Date()): RunArgs {
  const args: RunArgs = { date: todayUtc(now), force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--only') args.only = value();
    else if (a === '--limit') {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1) throw new Error('--limit must be a positive integer');
      args.limit = n;
    } else if (a === '--date') {
      const d = value();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('--date must be YYYY-MM-DD');
      args.date = d;
    } else if (a === '--force') args.force = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

export async function loadLists(file = join(CENSUS_DIR, 'lists.json')): Promise<CensusList[]> {
  return JSON.parse(await readFile(file, 'utf8')) as CensusList[];
}

async function main(): Promise<number> {
  let args: RunArgs;
  try {
    args = parseRunArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`census: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const [{ audit }, { createHttp }] = await Promise.all([import('../src/pipeline.js'), import('../src/http.js')]);
  const result = await runCensus({
    lists: await loadLists(),
    rawDir: join(CENSUS_DIR, 'results-raw'),
    date: args.date,
    only: args.only,
    limit: args.limit,
    force: args.force,
    token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined,
    concurrency: 8,
    audit,
    http: createHttp({ cacheDir: join(homedir(), '.cache', 'copypaste-audit') }),
  });
  return result.failed.length > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`census: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(1);
    },
  );
}
