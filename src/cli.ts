#!/usr/bin/env node
// Slice E owns this file. See PLAN.md §6 "CLI surface".
import { realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createHttp } from './http.js';
import { audit, auditRepo, checkCommandText } from './pipeline.js';
import { renderBadge, renderCheck, renderJson, renderJsonValue, renderMarkdown, renderTerminal } from './report/index.js';
import type { CheckResult, Finding, Http, ListReport, RepoRef, Severity } from './types.js';
import { VERSION } from './version.js';

/** Everything `main` touches outside itself. Every field is optional; missing ones fall back to the real thing. */
export interface CliDeps {
  audit: typeof audit;
  auditRepo: typeof auditRepo;
  checkCommandText: typeof checkCommandText;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stdoutIsTTY: boolean;
  stderrIsTTY: boolean;
  env: Record<string, string | undefined>;
  /** Used instead of the real cached Http when given. */
  http?: Http;
  writeFile: (path: string, data: string) => Promise<void>;
}

const USAGE = `Usage:
  copypaste-audit <list-url | owner/repo | path.md>   audit every repo a list links to (one hop)
  copypaste-audit repo <owner/repo>                   audit one repo's README
  copypaste-audit check "<command>"                   audit one install command

Options:
  --json                  print the report as JSON
  --md                    print the report as Markdown
  --badge <file.svg>      also write an SVG grade badge to <file.svg>
  --limit <n>             audit only the first n linked repos
  --fail-on <severity>    exit 1 if a finding is at or above: critical, high, medium, low, info
  --no-cache              do not read or write the response cache (~/.cache/copypaste-audit)
  --concurrency <n>       repos processed at once (default 8)
  -h, --help              show this help
  -v, --version           show the version

Set GITHUB_TOKEN (or GH_TOKEN) to enable identity, archived and fork checks. Set NO_COLOR to disable colour.
Exit codes: 0 done, 1 a finding at or above --fail-on, 2 usage or fatal error, a failed registry
lookup in check, or a list where no repo could be fetched.
`;

const SEVERITY_RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

class UsageError extends Error {}

function positiveInt(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) < 1) throw new UsageError(`--${name} must be a positive integer, got "${value}"`);
  return Number(value);
}

function parseRepo(text: string): RepoRef {
  // owner/repo, or https://github.com/owner/repo (optional trailing "/" or ".git").
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(text.trim());
  if (!m) throw new UsageError(`expected owner/repo, got "${text}"`);
  return { owner: m[1]!, name: m[2]! };
}

function listFindings(report: ListReport): Finding[] {
  return report.repos.flatMap((r) => [...r.commands.flatMap((c) => c.findings), ...r.findings]);
}

function checkFindings(result: CheckResult): Finding[] {
  return [...result.commands.flatMap((c) => c.findings), ...result.findings];
}

/** Stderr warning when part of a list audit could not be checked (network / 5xx), or null when everything was. */
function listWarning(report: ListReport): string | null {
  const s = report.summary;
  const repos = s.reposFailed || report.repos.filter((r) => r.repo.status === 'error').length;
  const lookups =
    s.lookupsFailed || report.repos.reduce((n, r) => n + r.commands.filter((c) => c.package?.status === 'error').length, 0);
  const parts: string[] = [];
  if (repos > 0) parts.push(`${repos} repo(s) could not be fetched`);
  if (lookups > 0) parts.push(`${lookups} package lookup(s) failed`);
  return parts.length ? `copypaste-audit: warning: ${parts.join(' and ')}; those were not checked.\n` : null;
}

function exitFor(findings: Finding[], failOn: Severity | undefined): number {
  if (!failOn) return 0;
  return findings.some((f) => SEVERITY_RANK[f.severity] >= SEVERITY_RANK[failOn]) ? 1 : 0;
}

function defaultDeps(): CliDeps {
  return {
    audit,
    auditRepo,
    checkCommandText,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    stdoutIsTTY: !!process.stdout.isTTY,
    stderrIsTTY: !!process.stderr.isTTY,
    env: process.env,
    writeFile: (path, data) => writeFile(path, data, 'utf8'),
  };
}

export async function main(argv: string[], deps: Partial<CliDeps> = {}): Promise<number> {
  const d: CliDeps = { ...defaultDeps(), ...deps };
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: {
          json: { type: 'boolean' },
          md: { type: 'boolean' },
          badge: { type: 'string' },
          limit: { type: 'string' },
          'fail-on': { type: 'string' },
          'no-cache': { type: 'boolean' },
          concurrency: { type: 'string' },
          help: { type: 'boolean', short: 'h' },
          version: { type: 'boolean', short: 'v' },
        },
      });
    } catch (err) {
      throw new UsageError(err instanceof Error ? err.message : String(err));
    }
    const { values, positionals } = parsed;

    if (values.help) {
      d.stdout(USAGE);
      return 0;
    }
    if (values.version) {
      d.stdout(`${VERSION}\n`);
      return 0;
    }

    if (values.json && values.md) throw new UsageError('--json and --md cannot be used together');
    const failOnRaw = values['fail-on'];
    if (failOnRaw !== undefined && !(failOnRaw in SEVERITY_RANK)) {
      throw new UsageError(`--fail-on must be one of critical, high, medium, low, info, got "${failOnRaw}"`);
    }
    const failOn = failOnRaw as Severity | undefined;
    const limit = positiveInt('limit', values.limit);
    const concurrency = positiveInt('concurrency', values.concurrency);
    if (values.badge === '') throw new UsageError('--badge needs a file path');

    const http =
      d.http ?? createHttp({ cacheDir: values['no-cache'] ? undefined : join(homedir(), '.cache', 'copypaste-audit') });
    const token = d.env.GITHUB_TOKEN || d.env.GH_TOKEN || undefined;
    // https://no-color.org: a non-empty NO_COLOR disables colour.
    const color = d.stdoutIsTTY && !d.env.NO_COLOR;

    const [first, ...rest] = positionals;
    if (first === undefined) throw new UsageError('missing <list-url | owner/repo | path.md>, "repo <owner/repo>" or "check <command>"');

    if (first === 'check') {
      if (rest.length !== 1) throw new UsageError('check takes one argument: quote the command, e.g. check "npx -y some-pkg"');
      if (values.md) throw new UsageError('--md is not available for check');
      if (values.badge !== undefined) throw new UsageError('--badge is not available for check (a single command has no grade)');
      const result = await d.checkCommandText(rest[0]!, { http });
      d.stdout(values.json ? renderJsonValue(result) : renderCheck(result, { color }));
      const failed = result.commands.filter((c) => c.package?.status === 'error').length;
      if (failed > 0) {
        // A package that was never looked up is not a pass, whatever --fail-on says (PLAN §6: network error → 2).
        d.stderr(`copypaste-audit: warning: ${failed} package lookup(s) failed (network error); not checked.\n`);
        return 2;
      }
      return exitFor(checkFindings(result), failOn);
    }

    let report: ListReport;
    const progress = d.stderrIsTTY
      ? (done: number, total: number, repo: RepoRef) => d.stderr(`\r\x1b[2K[${done}/${total}] ${repo.owner}/${repo.name}`)
      : undefined;
    const opts = { http, token, limit, concurrency, onProgress: progress };
    try {
      if (first === 'repo') {
        if (rest.length !== 1) throw new UsageError('repo takes one argument: owner/repo');
        report = await d.auditRepo(parseRepo(rest[0]!), opts);
      } else {
        if (rest.length) throw new UsageError(`unexpected argument "${rest[0]}"`);
        report = await d.audit(first, opts);
      }
    } finally {
      if (progress) d.stderr('\r\x1b[2K');
    }

    if (values.badge !== undefined) await d.writeFile(values.badge, renderBadge(report.grade));
    if (values.json) d.stdout(renderJson(report));
    else if (values.md) d.stdout(renderMarkdown(report));
    else d.stdout(renderTerminal(report, { color, tokenUsed: !!token }));
    const warning = listWarning(report);
    if (warning) d.stderr(warning);
    // No linked repo could be fetched: nothing was audited, so this is a network error (2), not a pass.
    if (report.repos.length > 0 && report.summary.reposFetched === 0) return 2;
    return exitFor(listFindings(report), failOn);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    d.stderr(`copypaste-audit: ${message}\n`);
    if (err instanceof UsageError) d.stderr('Run copypaste-audit --help for usage.\n');
    return 2;
  }
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMain()) {
  // `copypaste-audit … | head`: the reader closed the pipe. Stop quietly with the exit code set so far.
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') process.exit(process.exitCode ?? 0);
    throw err;
  });
  process.exitCode = await main(process.argv.slice(2));
}
