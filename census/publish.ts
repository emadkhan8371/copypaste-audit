// Census publisher (slice G). Reads census/results-raw/<date>/*.json and writes the public copy to
// census/results/<date>/<slug>.json + summary.json. Without --reveal, commands with a CLAIMABLE or
// UNREGISTERED finding are withheld (see redact.ts: the public view is built field by field). The summary
// is computed from the raw reports, so counts are identical with and without --reveal.
// Publishing refuses unless the raw files are exactly the lists in lists.json; --incomplete publishes a
// census with lists missing, and says so in summary.json (`complete: false`, `missingLists`).
//
//   npx tsx census/publish.ts --date YYYY-MM-DD [--reveal] [--incomplete]
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Grade, ListReport, RepoReport } from '../src/types.js';
import { redactReport, withheldNames, withheldRepoNumbers } from './redact.js';
import { loadLists, type CensusList } from './run.js';
import { summarizeCensus, type CensusSummary, type NamedReport } from './summary.js';

export interface PublishOptions {
  /** results-raw root; reads <rawDir>/<date>/*.json. */
  rawDir: string;
  /** results root; writes <outDir>/<date>/. */
  outDir: string;
  date: string;
  reveal: boolean;
  /** lists.json entries, for order and titles. The raw files must be exactly these slugs. */
  lists: CensusList[];
  /** Publish even when some lists have no raw results; summary.json then says which (`complete: false`). */
  allowIncomplete?: boolean;
  gradeList: (repos: RepoReport[]) => Grade;
  log?: (line: string) => void;
}

export interface PublishResult {
  files: string[];
  summary: CensusSummary;
}

const CENSUS_DIR = dirname(fileURLToPath(import.meta.url));

export async function publish(opts: PublishOptions): Promise<PublishResult> {
  const log = opts.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const inDir = join(opts.rawDir, opts.date);
  const slugs = (await readdir(inDir)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length));
  const order = new Map(opts.lists.map((l, i) => [l.slug, i]));
  slugs.sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || a.localeCompare(b));
  if (slugs.length === 0) throw new Error(`no raw results in ${inDir}`);
  // G6: the census is the lists in lists.json, no more and no fewer.
  const unexpected = slugs.filter((s) => !order.has(s));
  if (unexpected.length > 0) throw new Error(`raw results for lists not in lists.json: ${unexpected.join(', ')}`);
  const missing = opts.lists.map((l) => l.slug).filter((s) => !slugs.includes(s));
  if (missing.length > 0 && !opts.allowIncomplete) {
    throw new Error(`raw results missing for ${missing.join(', ')} (publish with --incomplete to publish an incomplete census)`);
  }

  const named: NamedReport[] = [];
  for (const slug of slugs) {
    const report = JSON.parse(await readFile(join(inDir, `${slug}.json`), 'utf8')) as ListReport;
    const title = opts.lists.find((l) => l.slug === slug)?.title ?? report.source.input;
    named.push({ slug, title, report });
  }

  const summary = summarizeCensus(opts.date, named, opts.gradeList, !opts.reveal, missing);
  const names = opts.reveal ? [] : withheldNames(named.map((n) => n.report));
  const repoNumbers = withheldRepoNumbers(named.map((n) => n.report), names);
  const outDir = join(opts.outDir, opts.date);
  await mkdir(outDir, { recursive: true });
  const files: string[] = [];
  for (const { slug, report } of named) {
    const file = join(outDir, `${slug}.json`);
    const pub = opts.reveal ? report : redactReport(report, names, repoNumbers);
    await writeFile(file, `${JSON.stringify(pub, null, 2)}\n`);
    files.push(file);
  }
  const summaryFile = join(outDir, 'summary.json');
  await writeFile(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
  files.push(summaryFile);
  // Remove JSON this run did not write (e.g. a list dropped since an earlier --reveal publish).
  for (const f of await readdir(outDir)) {
    if (f.endsWith('.json') && !files.includes(join(outDir, f))) await rm(join(outDir, f));
  }
  log(
    `publish: ${named.length} lists → ${outDir}${opts.reveal ? ' (names revealed)' : ` (${names.length} name forms withheld, ${repoNumbers.size} repos withheld)`}` +
      (missing.length > 0 ? `; INCOMPLETE, missing ${missing.join(', ')}` : ''),
  );
  return { files, summary };
}

export interface PublishArgs {
  date: string;
  reveal: boolean;
  /** Set (true) only when --incomplete is given. */
  incomplete?: true;
}

export function parsePublishArgs(argv: string[]): PublishArgs {
  let date: string | undefined;
  let reveal = false;
  let incomplete = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--date') date = argv[++i];
    else if (a === '--reveal') reveal = true;
    else if (a === '--incomplete') incomplete = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date YYYY-MM-DD is required');
  return incomplete ? { date, reveal, incomplete: true } : { date, reveal };
}

async function main(): Promise<number> {
  let args: PublishArgs;
  try {
    args = parsePublishArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`publish: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const { gradeList } = await import('../src/checks/index.js');
  await publish({
    rawDir: join(CENSUS_DIR, 'results-raw'),
    outDir: join(CENSUS_DIR, 'results'),
    date: args.date,
    reveal: args.reveal,
    allowIncomplete: args.incomplete === true,
    lists: await loadLists(),
    gradeList,
  });
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`publish: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(1);
    },
  );
}
