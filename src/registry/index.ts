// Slice B owns this directory. Contract: DEFINITIONS.md D6.
import { builtinModules } from 'node:module';
import { normalizeName, packageKey } from '../names.js';
import type { Claimability, Ecosystem, Http, HttpRequest, HttpResponse, PackageFacts, RepoRef } from '../types.js';
import { parseGitHubRepo as parseGitHub } from './github.js';
import { STDLIB_MODULE_NAMES } from './stdlib.js';

export interface Registry {
  /** Look up one package. Concurrent and repeated calls for the same (ecosystem, normalised name) share one result. Never throws. */
  lookup(ecosystem: Ecosystem, name: string): Promise<PackageFacts>;
}

const NPM = 'https://registry.npmjs.org';

/** D6: PyPI project_urls keys tried in this order (case-insensitive), then info.home_page. */
const PYPI_SOURCE_KEYS = ['source', 'repository', 'code', 'github', 'homepage'];

const SCOPED = /^@([^/]+)\/(.+)$/;

/** PEP 508 name, case-insensitive. */
const PEP508_NAME = /^([A-Z0-9]|[A-Z0-9][A-Z0-9._-]*[A-Z0-9])$/i;

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmptyString = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v : null);

function parseObject(body: string): Json | null {
  try {
    const v: unknown = JSON.parse(body);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

function facts(ecosystem: Ecosystem, name: string, normalizedName: string, status: PackageFacts['status']): PackageFacts {
  return {
    ecosystem,
    name,
    normalizedName,
    status,
    claimability: null,
    similarTo: null,
    sourceUrl: null,
    sourceRepo: null,
    createdAt: null,
    latestVersion: null,
    deprecated: null,
    provenance: null,
  };
}

async function get(http: Http, url: string, init?: HttpRequest): Promise<HttpResponse> {
  try {
    return await http.get(url, init);
  } catch {
    return { status: 0, url, body: '', headers: {} };
  }
}

/** npm package URL: the name as written (D6: legacy packages with uppercase letters exist), every `/` as `%2f`. */
export function npmUrl(name: string): string {
  // Encode everything URL-unsafe (README text is untrusted), keeping `@` and spelling `/` as `%2f`.
  return `${NPM}/${encodeURIComponent(name).replace(/^%40/, '@').replace(/%2F/g, '%2f')}`;
}

/** PyPI JSON API URL for a name (PEP 503-normalised here). */
export function pypiSimpleUrl(name: string): string {
  return `https://pypi.org/simple/${normalizeName('pypi', name)}/`;
}

export function pypiUrl(name: string): string {
  return `https://pypi.org/pypi/${normalizeName('pypi', name)}/json`;
}

/** Node core module names: npm refuses them as new package names (D6). */
const CORE_MODULES = new Set<string>(builtinModules);

/** Rules shared by an unscoped name and the package part of a scoped name. */
function isValidNpmPart(part: string): boolean {
  if (part.length === 0) return false;
  if (part.startsWith('.') || part.startsWith('_')) return false;
  if (part.trim() !== part) return false;
  if (part.toLowerCase() !== part) return false;
  if (/[~'!()*]/.test(part)) return false;
  if (encodeURIComponent(part) !== part) return false;
  return true;
}

/** npm naming rules for a new package, scoped or not (as in validate-npm-package-name), plus Node core module names. */
export function isValidNpmName(name: string): boolean {
  if (name.length === 0 || name.length > 214) return false;
  const scoped = SCOPED.exec(name);
  if (scoped) {
    // R4: uppercase anywhere is invalid; the scope must be URL-safe and the package part valid.
    const scope = scoped[1]!;
    if (scope.toLowerCase() !== scope || encodeURIComponent(scope) !== scope) return false;
    return isValidNpmPart(scoped[2]!);
  }
  if (!isValidNpmPart(name)) return false;
  if (name === 'node_modules' || name === 'favicon.ico') return false;
  if (CORE_MODULES.has(name)) return false;
  return true;
}

/** PEP 508 project name. */
export function isValidPyPIName(name: string): boolean {
  return PEP508_NAME.test(name);
}

/** D6 / O1: standard-library module names, compared PEP 503-normalised (as PyPI does). */
const STDLIB = new Set(STDLIB_MODULE_NAMES.map((n) => normalizeName('pypi', n)));

/** D6 claimability of an unregistered PyPI name, judged on the caller's spelling. */
function pypiClaimability(name: string, normalized: string): Claimability {
  if (!isValidPyPIName(name)) return 'invalid-name';
  if (STDLIB.has(normalized)) return 'invalid-name';
  return 'claimable';
}
const stripPunct = (s: string) => s.toLowerCase().replace(/[._-]/g, '');

/** PEP 503 name → every spelling with a non-empty subset of its separators removed, fully stripped first. Capped at 4 separators (15 spellings); beyond that only the fully stripped one. */
export function separatorVariants(normalized: string): string[] {
  const parts = normalized.split('-');
  const k = parts.length - 1;
  if (k === 0) return [];
  if (k > 4) return [parts.join('')];
  const out: string[] = [];
  for (let mask = (1 << k) - 1; mask >= 1; mask--) {
    let v = parts[0]!;
    for (let i = 1; i <= k; i++) v += (mask & (1 << (i - 1)) ? '' : '-') + parts[i]!;
    out.push(v);
  }
  return out;
}

interface Claim {
  claimability: Claimability | null;
  similarTo: string | null;
}

/** D6 claimability of an unregistered npm name, judged on the caller's spelling. */
async function npmClaimability(http: Http, name: string, normalized: string): Promise<Claim> {
  // Validity is judged on the name as written, scoped or not, before any lookup (R4).
  if (!isValidNpmName(name)) return { claimability: 'invalid-name', similarTo: null };

  const scoped = SCOPED.exec(normalized);
  if (scoped) {
    const res = await get(http, `${NPM}/-/org/${scoped[1]!}/package`);
    if (res.status === 200) return { claimability: 'scope-owned', similarTo: null };
    // D6: 404 "Scope not found" = unowned scope. Any other answer (incl. a 404 saying something else) = unknown.
    if (res.status === 404 && /scope not found/i.test(res.body)) return { claimability: 'claimable', similarTo: null };
    return { claimability: null, similarTo: null };
  }

  const stripped = stripPunct(normalized);
  const query = encodeURIComponent(normalized.replace(/[._-]+/g, ' '));
  const searchP = get(http, `${NPM}/-/v1/search?text=${query}&size=20`);
  const directP: Promise<HttpResponse | null> =
    stripped !== normalized && stripped.length > 0 ? get(http, `${NPM}/${stripped}`) : Promise.resolve(null);
  const [search, direct] = await Promise.all([searchP, directP]);

  let searchOk = false;
  let searchHit: string | null = null;
  if (search.status === 200) {
    const body = parseObject(search.body);
    if (body && Array.isArray(body.objects)) {
      searchOk = true;
      for (const obj of body.objects) {
        const candidate = isObject(obj) && isObject(obj.package) ? obj.package.name : undefined;
        if (typeof candidate !== 'string' || candidate.startsWith('@')) continue;
        // D6: a row equal to the name (any case) is a hit too.
        if (stripPunct(candidate) === stripped) {
          searchHit = candidate;
          break;
        }
      }
    }
  }
  if (searchHit) return { claimability: 'similar-name-exists', similarTo: searchHit };
  if (direct && direct.status === 200) return { claimability: 'similar-name-exists', similarTo: stripped };

  const directOk = direct === null || direct.status === 404;
  if (searchOk && directOk) return { claimability: 'claimable', similarTo: null };
  return { claimability: null, similarTo: null };
}

/** GET one npm spelling (URL = that spelling) → found / not-found / error. Claimability is set per spelling by resolveNpm. */
async function fetchNpm(http: Http, name: string, normalized: string): Promise<PackageFacts> {
  const res = await get(http, npmUrl(name));
  if (res.status === 404) return facts('npm', name, normalized, 'not-found');
  if (res.status !== 200) return facts('npm', name, normalized, 'error');
  const doc = parseObject(res.body);
  if (!doc) return facts('npm', name, normalized, 'error');

  const out = facts('npm', name, normalized, 'found');
  const repo = doc.repository;
  out.sourceUrl = nonEmptyString(repo) ?? (isObject(repo) ? nonEmptyString(repo.url) : null);
  out.sourceRepo = out.sourceUrl ? parseGitHub(out.sourceUrl) : null;
  out.createdAt = isObject(doc.time) ? nonEmptyString(doc.time.created) : null;
  out.latestVersion = isObject(doc['dist-tags']) ? nonEmptyString(doc['dist-tags'].latest) : null;
  const latest = out.latestVersion && isObject(doc.versions) ? doc.versions[out.latestVersion] : undefined;
  if (isObject(latest)) {
    out.deprecated = typeof latest.deprecated === 'string' && latest.deprecated.length > 0;
    out.provenance = isObject(latest.dist) && latest.dist.attestations !== undefined && latest.dist.attestations !== null;
  }
  return out;
}

/** GET the PyPI project → found / not-found / error. Claimability is set per spelling by resolvePyPI. */
async function fetchPyPI(http: Http, name: string, normalized: string): Promise<PackageFacts> {
  const res = await get(http, pypiUrl(normalized));
  if (res.status === 404) {
    // D6: the JSON API answers 404 for a project that exists with zero releases (all deleted, or
    // registered empty). The simple index still lists it, and the name cannot be claimed.
    const simple = await get(http, pypiSimpleUrl(normalized), { headers: { accept: 'application/vnd.pypi.simple.v1+json' } });
    if (simple.status === 404) return facts('pypi', name, normalized, 'not-found');
    if (simple.status !== 200) return facts('pypi', name, normalized, 'error');
    return facts('pypi', name, normalized, 'found'); // registered, no releases: no version facts
  }
  if (res.status !== 200) return facts('pypi', name, normalized, 'error');
  const doc = parseObject(res.body);
  if (!doc) return facts('pypi', name, normalized, 'error');

  const out = facts('pypi', name, normalized, 'found');
  const info = isObject(doc.info) ? doc.info : {};

  let source: string | null = null;
  if (isObject(info.project_urls)) {
    const entries = Object.entries(info.project_urls);
    for (const key of PYPI_SOURCE_KEYS) {
      const hit = entries.find(([k, v]) => k.toLowerCase() === key && nonEmptyString(v) !== null);
      if (hit) {
        source = hit[1] as string;
        break;
      }
    }
  }
  out.sourceUrl = source ?? nonEmptyString(info.home_page);
  out.sourceRepo = out.sourceUrl ? parseGitHub(out.sourceUrl) : null;
  out.latestVersion = nonEmptyString(info.version);

  let files = 0;
  let allYanked = true;
  let earliest: { at: number; raw: string } | null = null;
  if (isObject(doc.releases)) {
    for (const release of Object.values(doc.releases)) {
      if (!Array.isArray(release)) continue;
      for (const file of release) {
        if (!isObject(file)) continue;
        files++;
        if (file.yanked !== true) allYanked = false;
        const raw = nonEmptyString(file.upload_time_iso_8601);
        const at = raw ? Date.parse(raw) : NaN;
        if (raw && Number.isFinite(at) && (!earliest || at < earliest.at)) earliest = { at, raw };
      }
    }
  }
  out.createdAt = earliest?.raw ?? null;
  out.deprecated = files > 0 ? allYanked : null;
  out.provenance = null;
  return out;
}

/** The caller's result on top of the shared npm answer (lowercase name). */
async function resolveNpm(http: Http, name: string, normalized: string, shared: Promise<PackageFacts>): Promise<PackageFacts> {
  let base = await shared;
  // O3: legacy names with uppercase letters (CSSselect) answer only under their own spelling.
  if (base.status === 'not-found' && name !== normalized) base = await fetchNpm(http, name, normalized);
  if (base.status !== 'not-found') return base;
  const claim = await npmClaimability(http, name, normalized);
  return {
    ...base,
    name,
    claimability: claim.claimability,
    similarTo: claim.claimability === 'similar-name-exists' ? claim.similarTo : null,
  };
}

/** The caller's result on top of the shared PyPI answer. */
async function resolvePyPI(http: Http, name: string, normalized: string, shared: Promise<PackageFacts>): Promise<PackageFacts> {
  const base = await shared;
  if (base.status !== 'not-found') return base;
  const claimability = pypiClaimability(name, normalized);
  if (claimability !== 'claimable') return { ...base, name, claimability, similarTo: null };
  // D6: PyPI refuses a new name that equals an existing project once `.`, `-`, `_` are removed
  // (warehouse "too similar"). Approximation: every spelling with some of the name's separators
  // removed (`cpa-demo-mcp` → `cpademo-mcp`, `cpa-demomcp`, `cpademomcp`), on the simple index.
  for (const variant of separatorVariants(normalized)) {
    const res = await get(http, pypiSimpleUrl(variant), { headers: { accept: 'application/vnd.pypi.simple.v1+json' } });
    if (res.status === 200) return { ...base, name, claimability: 'similar-name-exists', similarTo: variant };
    if (res.status !== 404) return { ...base, name, claimability: null, similarTo: null };
  }
  return { ...base, name, claimability, similarTo: null };
}

export function createRegistry(http: Http): Registry {
  // One registry answer per (ecosystem, normalised name); claimability verdicts per spelling (R2).
  const shared = new Map<string, Promise<PackageFacts>>();
  const perSpelling = new Map<string, Promise<PackageFacts>>();
  return {
    lookup(ecosystem, name) {
      let normalized: string;
      try {
        normalized = normalizeName(ecosystem, name);
      } catch {
        return Promise.resolve(facts(ecosystem, name, String(name), 'error'));
      }
      const key = packageKey(ecosystem, normalized);
      const spellingKey = `${key}\n${name}`;
      const cached = perSpelling.get(spellingKey);
      if (cached) return cached;
      let base = shared.get(key);
      if (!base) {
        // npm: the shared GET is the lowercase name; other spellings add their own GET in resolveNpm.
        const run = ecosystem === 'npm' ? fetchNpm(http, normalized, normalized) : fetchPyPI(http, name, normalized);
        base = run.catch(() => facts(ecosystem, name, normalized, 'error'));
        shared.set(key, base);
      }
      const resolved = ecosystem === 'npm' ? resolveNpm(http, name, normalized, base) : resolvePyPI(http, name, normalized, base);
      const p = resolved.catch(() => facts(ecosystem, name, normalized, 'error'));
      perSpelling.set(spellingKey, p);
      return p;
    },
  };
}

/** D6 source-link parsing: any GitHub URL form → owner/repo, else null. Pure. */
export function parseGitHubRepo(url: string): RepoRef | null {
  return parseGitHub(url);
}
