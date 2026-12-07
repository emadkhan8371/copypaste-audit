// Spine: wires the slices together. Owned by the lead.
import { checkCommand, checkPipe, checkRepo, gradeList, gradeRepo, isOwnByManifest, summarize } from './checks/index.js';
import { extract, extractCommandLine } from './extract/index.js';
import { packageKey, repoKey, sameRepo } from './names.js';
import { createRegistry, type Registry } from './registry/index.js';
import { fetchRepo, fetchRepoMeta, listRepos, resolveCanonical, resolveList } from './source/index.js';
import type {
  AuditOptions,
  CheckResult,
  CommandReport,
  Http,
  ListReport,
  ListSource,
  RepoFacts,
  RepoMeta,
  RepoRef,
  RepoReport,
} from './types.js';
import { VERSION } from './version.js';

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

function mergeMeta(facts: RepoFacts, meta: RepoMeta | undefined): RepoFacts {
  if (!meta) return facts;
  const merged: RepoFacts = {
    ...facts,
    canonical: meta.canonical,
    archived: meta.archived,
    isFork: meta.isFork,
    parent: meta.parent,
    pushedAt: meta.pushedAt,
  };
  // D7 REPO_GONE needs both sides to agree: if GraphQL knows the repo, it is not gone.
  if (meta.exists && facts.status === 'not-found') merged.status = 'ok';
  return merged;
}

interface Shared {
  http: Http;
  registry: Registry;
  token?: string;
  now: Date;
  canonicalCache: Map<string, Promise<RepoRef | null>>;
}

function canonicalOf(shared: Shared, ref: RepoRef): Promise<RepoRef | null> {
  const key = repoKey(ref);
  let p = shared.canonicalCache.get(key);
  if (!p) shared.canonicalCache.set(key, (p = resolveCanonical(ref, shared.http, shared.token)));
  return p;
}

/** Audit one fetched repo: extract, look up packages, run checks, grade. */
async function auditFacts(facts: RepoFacts, shared: Shared): Promise<RepoReport> {
  const extraction = facts.readme ? extract(facts.readme) : { commands: [], pipeToShell: [], skipped: [] };
  const commands: CommandReport[] = await Promise.all(
    extraction.commands.map(async (cmd) => {
      const pkg = await shared.registry.lookup(cmd.ecosystem, cmd.name);
      // Resolve the package's source repo canonical name only where D9 IDENTITY_MISMATCH can fire:
      // own-by-manifest, found, has a GitHub source link that differs from the repo as linked/canonical.
      let sourceRepoCanonical: RepoRef | null = null;
      if (
        pkg.status === 'found' &&
        pkg.sourceRepo &&
        isOwnByManifest(cmd, facts) &&
        !sameRepo(pkg.sourceRepo, facts.ref) &&
        !sameRepo(pkg.sourceRepo, facts.canonical)
      ) {
        sourceRepoCanonical = await canonicalOf(shared, pkg.sourceRepo);
      } else if (pkg.sourceRepo) {
        sourceRepoCanonical = pkg.sourceRepo;
      }
      return checkCommand(cmd, pkg, facts, { now: shared.now, sourceRepoCanonical });
    }),
  );
  const { readme: _readme, ...repo } = facts;
  void _readme;
  const partial: Omit<RepoReport, 'grade'> = {
    repo,
    commands,
    pipeToShell: extraction.pipeToShell,
    skipped: extraction.skipped,
    findings: [...checkRepo(facts), ...extraction.pipeToShell.map(checkPipe)],
  };
  return { ...partial, grade: gradeRepo(partial) };
}

async function auditRefs(refs: RepoRef[], source: ListSource, opts: AuditOptions): Promise<ListReport> {
  const now = opts.now ?? new Date();
  const shared: Shared = {
    http: opts.http,
    registry: createRegistry(opts.http),
    token: opts.token,
    now,
    canonicalCache: new Map(),
  };
  const meta = opts.token ? await fetchRepoMeta(refs, opts.http, opts.token) : new Map<string, RepoMeta>();
  let done = 0;
  const repos = await mapLimit(refs, opts.concurrency ?? 8, async (ref) => {
    const m = meta.get(repoKey(ref));
    const facts = mergeMeta(await fetchRepo(ref, opts.http), m);
    // D7: REPO_GONE needs GitHub's API to say the repo does not exist. Without that answer
    // (no token, or the GraphQL batch failed) a missing README + 404 page is "could not check".
    if (facts.status === 'not-found' && !(m && m.exists === false)) facts.status = 'error';
    const report = await auditFacts(facts, shared);
    opts.onProgress?.(++done, refs.length, ref);
    return report;
  });
  return {
    schemaVersion: 1,
    tool: { name: 'copypaste-audit', version: VERSION },
    auditedAt: now.toISOString(),
    tokenUsed: !!opts.token,
    source,
    repos,
    summary: summarize(repos, refs.length),
    grade: gradeList(repos),
  };
}

/** Audit an awesome-list: every GitHub repo it links to (one hop). */
export async function audit(input: string, opts: AuditOptions): Promise<ListReport> {
  const { source, markdown } = await resolveList(input, opts.http);
  let refs = listRepos(markdown, source.repo);
  if (opts.limit !== undefined) refs = refs.slice(0, opts.limit);
  return auditRefs(refs, source, opts);
}

/** Audit a single repo's README. */
export async function auditRepo(ref: RepoRef, opts: AuditOptions): Promise<ListReport> {
  const source: ListSource = { input: `${ref.owner}/${ref.name}`, kind: 'github-repo', repo: ref };
  return auditRefs([ref], source, opts);
}

/** Audit one command line with no repo context. */
export async function checkCommandText(text: string, opts: Pick<AuditOptions, 'http' | 'now'>): Promise<CheckResult> {
  const now = opts.now ?? new Date();
  const registry = createRegistry(opts.http);
  const extraction = extractCommandLine(text);
  const commands = await Promise.all(
    extraction.commands.map(async (cmd) => {
      const pkg = await registry.lookup(cmd.ecosystem, cmd.name);
      return checkCommand(cmd, pkg, null, { now, sourceRepoCanonical: pkg.sourceRepo });
    }),
  );
  return {
    input: text,
    commands,
    pipeToShell: extraction.pipeToShell,
    skipped: extraction.skipped,
    findings: extraction.pipeToShell.map(checkPipe),
  };
}

export { packageKey };
