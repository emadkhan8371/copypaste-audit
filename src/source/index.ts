// Slice C owns this directory. Contract: DEFINITIONS.md D7.
import { readFile, stat } from 'node:fs/promises';
import { repoKey } from '../names.js';
import type { Ecosystem, Http, ListSource, RepoFacts, RepoMeta, RepoRef } from '../types.js';

/** D7 README filenames, tried in this order. */
export const README_FILES = ['README.md', 'readme.md', 'Readme.md', 'README.MD', 'README.markdown', 'README', 'docs/README.md'] as const;

/** Owner/name charset (D7 / spec clause 2). */
const SEGMENT = /^[A-Za-z0-9_.-]+$/;

function validSegment(s: string): boolean {
  return SEGMENT.test(s) && s !== '.' && s !== '..';
}

function rawUrl(ref: RepoRef, gitRef: string, path: string): string {
  return `https://raw.githubusercontent.com/${ref.owner}/${ref.name}/${gitRef}/${path}`;
}

/** Strip trailing dots (sentence punctuation), then a trailing `.git`. */
function cleanName(name: string): string {
  let n = name.replace(/\.+$/, '');
  if (/\.git$/i.test(n)) n = n.slice(0, -4);
  return n.replace(/\.+$/, '');
}

function refFrom(owner: string | undefined, name: string | undefined): RepoRef | null {
  if (owner === undefined || name === undefined) return null;
  const n = cleanName(name);
  if (!validSegment(owner) || !validSegment(n)) return null;
  return { owner, name: n };
}

type ReadmeResult =
  | { kind: 'found'; path: string; body: string }
  | { kind: 'absent' }
  | { kind: 'error'; status: number; url: string };

/**
 * D7 README fallbacks, one at a time, stopping at the first 200. Only 404 means "try the next name".
 * `base` is the raw path prefix after owner/name: `HEAD` for the default branch, or `<ref>/<dir>` from a `/tree/` URL.
 */
async function fetchReadme(ref: RepoRef, http: Http, base = 'HEAD'): Promise<ReadmeResult> {
  for (const file of README_FILES) {
    const url = rawUrl(ref, base, file);
    const res = await http.get(url);
    if (res.status === 200) return { kind: 'found', path: file, body: res.body };
    if (res.status !== 404) return { kind: 'error', status: res.status, url };
  }
  return { kind: 'absent' };
}

// ───────────────────────────── Clause 1: resolveList ─────────────────────────────

const GITHUB_REPO_URL = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?(?:[?#].*)?$/i;
const GITHUB_BLOB_URL = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/blob\/(.+)$/i;
/** REPAIRS C4: `github.com/o/r/tree/<ref>[/<dir>]` is the repo; README fallbacks at that ref/dir. Groups: owner, name, ref+dir (may be empty). */
const GITHUB_TREE_URL = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tree(?:\/([^?#]*))?\/?(?:[?#].*)?$/i;
const RAW_URL = /^https?:\/\/raw\.githubusercontent\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\//i;
const SHORTHAND = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

async function listFromRepo(input: string, ref: RepoRef, http: Http, base = 'HEAD'): Promise<{ source: ListSource; markdown: string }> {
  const r = await fetchReadme(ref, http, base);
  if (r.kind === 'found') return { source: { input, kind: 'github-repo', repo: ref }, markdown: r.body };
  if (r.kind === 'absent') throw new Error(`No README found for ${input} (tried ${README_FILES.join(', ')})`);
  throw new Error(`Could not fetch the list ${input}: HTTP ${r.status} from ${r.url}`);
}

async function listFromUrl(input: string, url: string, repo: RepoRef | null, http: Http): Promise<{ source: ListSource; markdown: string }> {
  const res = await http.get(url);
  if (res.status !== 200) throw new Error(`Could not fetch the list ${input}: HTTP ${res.status} from ${url}`);
  return { source: { input, kind: 'url', repo }, markdown: res.body };
}

async function isLocalFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve what the user typed to the list's Markdown.
 * Accepts: "owner/repo", "https://github.com/o/r", "https://github.com/o/r/tree/<ref>[/<dir>]", "https://github.com/o/r/blob/<ref>/<path>.md",
 * "https://raw.githubusercontent.com/…", any other http(s) URL to Markdown, or a local file path.
 * Throws an Error with a user-readable message when the list cannot be fetched.
 */
export async function resolveList(input: string, http: Http): Promise<{ source: ListSource; markdown: string }> {
  const text = input.trim();

  if (/^https?:\/\//i.test(text)) {
    const repoMatch = GITHUB_REPO_URL.exec(text);
    if (repoMatch) {
      const ref = refFrom(repoMatch[1], repoMatch[2]);
      if (ref) return listFromRepo(input, ref, http);
    }
    const treeMatch = GITHUB_TREE_URL.exec(text);
    if (treeMatch) {
      const ref = refFrom(treeMatch[1], treeMatch[2]);
      // The git ref may contain '/', so "<ref>/<dir>" is carried over as one string (as for blob URLs).
      const base = (treeMatch[3] ?? '').replace(/\/+$/, '');
      if (ref) return listFromRepo(input, ref, http, base === '' ? 'HEAD' : base);
    }
    const blobMatch = GITHUB_BLOB_URL.exec(text);
    if (blobMatch) {
      const ref = refFrom(blobMatch[1], blobMatch[2]);
      if (ref && blobMatch[3]) {
        // The git ref may contain '/', so "<ref>/<path>" is carried over as one string.
        const url = `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}`;
        return listFromUrl(input, url, ref, http);
      }
    }
    const rawMatch = RAW_URL.exec(text);
    if (rawMatch) return listFromUrl(input, text, refFrom(rawMatch[1], rawMatch[2]), http);
    return listFromUrl(input, text, null, http);
  }

  // owner/repo shorthand; inputs starting with '.', '/' or '~' are always local paths.
  // REPAIRS C5/L6: an existing local file wins over the shorthand (`docs/list.md`), and a shorthand
  // whose second part ends in .md / .markdown is read as a local path even when it does not exist.
  if (!/^[./~]/.test(text) && !(await isLocalFile(text))) {
    const m = SHORTHAND.exec(text);
    if (m && !/\.(?:md|markdown)$/i.test(m[2]!)) {
      const ref = refFrom(m[1], m[2]);
      if (ref) return listFromRepo(input, ref, http);
    }
  }

  let markdown: string;
  try {
    markdown = await readFile(text, 'utf8');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not read the list file ${input}: ${reason}`);
  }
  return { source: { input, kind: 'file', repo: null }, markdown };
}

// ───────────────────────────── Clause 2: listRepos ─────────────────────────────

/** First path segments on github.com that are GitHub pages, not owners. */
const NON_OWNER_SEGMENTS = new Set([
  'topics', 'sponsors', 'orgs', 'apps', 'marketplace', 'features', 'settings', 'login', 'about',
  'pricing', 'site', 'collections', 'trending', 'explore', 'enterprise', 'security',
  'customer-stories', 'readme', 'events', 'search', 'notifications', 'new', 'codespaces', 'contact',
  'team', 'users',
  // Not in the spec's list; D7's list is open ("such as"). Image uploads: github.com/user-attachments/assets/<id>.
  'user-attachments',
  // REPAIRS C6.
  'stars', 'advisories', 'mcp', 'resources', 'solutions', 'organizations', 'account', 'dashboard',
  'github-copilot', 'copilot', 'models', 'signup', 'join', 'home',
]);

/**
 * D7 / REPAIRS C7: placeholder owners in example links (`username/repo`, `your-username/…`, `owner/repo`,
 * `user/repo`). Case-insensitive, `_` read as `-` (`YOUR_USERNAME`). Kept local on purpose: the D3
 * package-name patterns (`example*`, `my-*`, `foo`, …) would drop real GitHub owners.
 */
const PLACEHOLDER_OWNERS = new Set(['username', 'user', 'owner', 'your-username']);

function isPlaceholderOwner(owner: string): boolean {
  const o = owner.toLowerCase().replace(/_/g, '-');
  return PLACEHOLDER_OWNERS.has(o) || o.startsWith('your-');
}

/** D7 / REPAIRS C1: Markdown backslash escapes before ASCII punctuation are unescaped (`my\_repo` → `my_repo`). */
function unescapeMd(s: string): string {
  return s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

/** D7: links into issues/pulls are dropped (contribute no repo). Other subpaths reduce to the repo. */
const DROPPED_SUBPATHS = new Set(['issues', 'pull', 'pulls']);

/**
 * GitHub URLs in Markdown links, autolinks, HTML hrefs, reference definitions and bare URLs.
 * The host is anchored right after the scheme, so gist./api./docs.github.com never match.
 * Owner/name also take Markdown-escaped charset punctuation (`\_`, `\.`, `\-`), unescaped after the match;
 * other escapes (`\)`) still end the segment.
 * Groups: 1 owner, 2 name, 3 first path segment after the name (if any).
 */
const GITHUB_LINK = /https?:\/\/(?:www\.)?github\.com\/((?:[A-Za-z0-9_.-]|\\[_.-])+)\/((?:[A-Za-z0-9_.-]|\\[_.-])+)(?:\/([^\s/?#)\]"'<>]*))?/gi;

/**
 * REPAIRS C2: a URL wrapped in emphasis (`_url_`, `__url__`, `*url*`) does not keep the closing
 * marker. Only when the URL is directly preceded by that same character; strips at most as many as
 * precede it, from the end of `seg` (trailing dots first, so `_…/r_.` → `r`).
 */
function stripEmphasis(markdown: string, index: number, seg: string): string {
  const mark = markdown[index - 1];
  if (mark !== '_' && mark !== '*') return seg;
  let run = 0;
  while (markdown[index - 1 - run] === mark) run++;
  let out = seg.replace(/\.+$/, '');
  let n = 0;
  while (n < run && out.endsWith(mark)) {
    out = out.slice(0, -1);
    n++;
  }
  return n === 0 ? seg : out;
}

/** D7: GitHub repos linked from a list, deduped case-insensitively, first-seen order, excluding `self` and non-repo paths. Pure. */
export function listRepos(markdown: string, self: RepoRef | null): RepoRef[] {
  const out: RepoRef[] = [];
  const seen = new Set<string>();
  const selfKey = self ? repoKey(self) : null;
  for (const m of markdown.matchAll(GITHUB_LINK)) {
    if (m[1] === undefined || m[2] === undefined) continue;
    const owner = unescapeMd(m[1]);
    let rawName = unescapeMd(m[2]);
    let sub = m[3] === undefined ? undefined : unescapeMd(m[3]);
    if (sub !== undefined) sub = stripEmphasis(markdown, m.index, sub);
    else rawName = stripEmphasis(markdown, m.index, rawName);
    if (NON_OWNER_SEGMENTS.has(owner.toLowerCase())) continue;
    if (isPlaceholderOwner(owner)) continue;
    if (sub !== undefined && DROPPED_SUBPATHS.has(sub.toLowerCase())) continue;
    const ref = refFrom(owner, rawName);
    if (!ref) continue;
    const key = repoKey(ref);
    if (key === selfKey || seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

// ───────────────────────────── Clause 3: fetchRepo ─────────────────────────────

function packageJsonName(body: string): string | null {
  try {
    const json = JSON.parse(body) as unknown;
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      const name = (json as Record<string, unknown>).name;
      if (typeof name === 'string' && name.trim() !== '') return name.trim();
    }
  } catch {
    // not JSON: no manifest name
  }
  return null;
}

/** Section-aware read of `[project].name`, else `[tool.poetry].name`. Single-line string values only. */
export function pyprojectName(body: string): string | null {
  let section: string | null = null;
  let project: string | null = null;
  let poetry: string | null = null;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[[')) {
      section = null; // array of tables, e.g. [[tool.poetry.source]] has its own `name`
      continue;
    }
    const header = /^\[([^[\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
    if (header) {
      section = header[1]!
        .split('.')
        .map((p) => p.trim().replace(/^["']|["']$/g, ''))
        .join('.');
      continue;
    }
    if (section !== 'project' && section !== 'tool.poetry') continue;
    const kv = /^name\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(trimmed);
    if (!kv) continue;
    const value = (kv[1] ?? kv[2] ?? '').trim();
    if (value === '') continue;
    if (section === 'project' && project === null) project = value;
    if (section === 'tool.poetry' && poetry === null) poetry = value;
  }
  return project ?? poetry;
}

async function fetchManifestNames(ref: RepoRef, http: Http): Promise<{ ecosystem: Ecosystem; name: string }[]> {
  const [pkg, py] = await Promise.all([
    http.get(rawUrl(ref, 'HEAD', 'package.json')),
    http.get(rawUrl(ref, 'HEAD', 'pyproject.toml')),
  ]);
  const out: { ecosystem: Ecosystem; name: string }[] = [];
  if (pkg.status === 200) {
    const n = packageJsonName(pkg.body);
    if (n) out.push({ ecosystem: 'npm', name: n });
  }
  if (py.status === 200) {
    const n = pyprojectName(py.body);
    if (n) out.push({ ecosystem: 'pypi', name: n });
  }
  return out;
}

/** D7: README (with filename fallbacks) and root manifest names. Meta fields (canonical, archived, isFork, parent, pushedAt) are left null. Never throws. */
export async function fetchRepo(ref: RepoRef, http: Http): Promise<RepoFacts> {
  const facts: RepoFacts = {
    ref,
    canonical: null,
    status: 'error',
    readme: null,
    readmePath: null,
    manifestNames: [],
    archived: null,
    isFork: null,
    parent: null,
    pushedAt: null,
  };
  try {
    const r = await fetchReadme(ref, http);
    if (r.kind === 'error') return facts;
    if (r.kind === 'found') {
      facts.status = 'ok';
      facts.readme = r.body;
      facts.readmePath = r.path;
    } else {
      const page = await http.get(`https://github.com/${ref.owner}/${ref.name}`);
      if (page.status === 404) {
        facts.status = 'not-found';
        return facts;
      }
      if (page.status !== 200) return facts;
      facts.status = 'ok';
    }
    // Manifest lookups never change status: a failed one just yields no name.
    facts.manifestNames = await fetchManifestNames(ref, http);
    return facts;
  } catch {
    return { ...facts, status: 'error', readme: null, readmePath: null, manifestNames: [] };
  }
}

// ───────────────────────────── Clause 4: fetchRepoMeta ─────────────────────────────

const GRAPHQL_URL = 'https://api.github.com/graphql';
const BATCH_SIZE = 50;
const BATCH_CONCURRENCY = 4;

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

function parseNameWithOwner(v: unknown): RepoRef | null {
  if (typeof v !== 'string') return null;
  const i = v.indexOf('/');
  if (i <= 0 || i === v.length - 1) return null;
  return { owner: v.slice(0, i), name: v.slice(i + 1) };
}

interface GqlRepo {
  nameWithOwner?: unknown;
  isArchived?: unknown;
  isFork?: unknown;
  parent?: { nameWithOwner?: unknown } | null;
  pushedAt?: unknown;
}

interface GqlError {
  type?: unknown;
  path?: unknown;
}

function toMeta(r: GqlRepo): RepoMeta {
  return {
    exists: true,
    canonical: parseNameWithOwner(r.nameWithOwner),
    archived: typeof r.isArchived === 'boolean' ? r.isArchived : null,
    isFork: typeof r.isFork === 'boolean' ? r.isFork : null,
    parent: r.parent ? parseNameWithOwner(r.parent.nameWithOwner) : null,
    pushedAt: typeof r.pushedAt === 'string' ? r.pushedAt : null,
  };
}

/** D7: GitHub GraphQL metadata in batches (≤ 50 repos per query). Map key = repoKey(ref). Repos GitHub does not know → { exists: false, … }. Network failure → repo absent from the map. */
export async function fetchRepoMeta(refs: RepoRef[], http: Http, token: string): Promise<Map<string, RepoMeta>> {
  const result = new Map<string, RepoMeta>();
  // README text is untrusted: only well-formed owner/name pairs reach the query. Deduped by key.
  const queried: RepoRef[] = [];
  const keys = new Set<string>();
  for (const ref of refs) {
    if (!validSegment(ref.owner) || !validSegment(ref.name)) continue;
    const key = repoKey(ref);
    if (keys.has(key)) continue;
    keys.add(key);
    queried.push(ref);
  }
  const batches: { ref: RepoRef; alias: string }[][] = [];
  for (let i = 0; i < queried.length; i += BATCH_SIZE) {
    batches.push(queried.slice(i, i + BATCH_SIZE).map((ref, j) => ({ ref, alias: `r${i + j}` })));
  }

  await mapLimit(batches, BATCH_CONCURRENCY, async (batch) => {
    const fields = batch
      .map(
        ({ ref, alias }) =>
          `${alias}: repository(owner: ${JSON.stringify(ref.owner)}, name: ${JSON.stringify(ref.name)}) { nameWithOwner isArchived isFork parent { nameWithOwner } pushedAt }`,
      )
      .join(' ');
    try {
      const res = await http.get(GRAPHQL_URL, {
        method: 'POST',
        headers: { authorization: `bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query: `query { ${fields} }` }),
      });
      if (res.status !== 200) return;
      const json = JSON.parse(res.body) as { data?: Record<string, GqlRepo | null> | null; errors?: GqlError[] };
      const data = json.data;
      if (!data || typeof data !== 'object') return;
      const errors = Array.isArray(json.errors) ? json.errors : [];
      for (const { ref, alias } of batch) {
        if (!(alias in data)) continue;
        const value = data[alias];
        if (value && typeof value === 'object') {
          result.set(repoKey(ref), toMeta(value));
          continue;
        }
        // null alias: NOT_FOUND (or no error given) → exists:false; any other error type (e.g. FORBIDDEN) → unknown, absent.
        const aliasErrors = errors.filter((e) => Array.isArray(e.path) && e.path[0] === alias);
        if (aliasErrors.some((e) => e.type !== 'NOT_FOUND')) continue;
        result.set(repoKey(ref), { exists: false, canonical: null, archived: null, isFork: null, parent: null, pushedAt: null });
      }
    } catch {
      // batch failure (unparseable body): these refs stay absent
    }
  });
  return result;
}

// ───────────────────────────── Clause 5: resolveCanonical ─────────────────────────────

/** Canonical owner/name of a repo after renames/transfers. With a token: GraphQL. Without: follow the github.com redirect. null when unknown or not found. */
export async function resolveCanonical(ref: RepoRef, http: Http, token?: string): Promise<RepoRef | null> {
  try {
    if (token) {
      const meta = (await fetchRepoMeta([ref], http, token)).get(repoKey(ref));
      return meta && meta.exists ? meta.canonical : null;
    }
    if (!validSegment(ref.owner) || !validSegment(ref.name)) return null;
    const res = await http.get(`https://github.com/${ref.owner}/${ref.name}`);
    if (res.status !== 200) return null;
    const u = new URL(res.url);
    if (!/^(?:www\.)?github\.com$/i.test(u.hostname)) return null;
    const parts = u.pathname.split('/').filter((p) => p !== '');
    return refFrom(parts[0], parts[1]);
  } catch {
    return null;
  }
}
