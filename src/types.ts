// Shared contracts. Owned by the lead (spine). Builders consume these and never edit them.
// Every definition referenced as D<n> lives in DEFINITIONS.md.

export type Ecosystem = 'npm' | 'pypi';
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type Grade = 'A' | 'B' | 'C' | 'D' | 'F' | 'N/A';
export type Role = 'own' | 'helper' | 'unknown';

/** A GitHub repository, as `owner/name`. Comparisons are case-insensitive. */
export interface RepoRef {
  owner: string;
  name: string;
}

// ───────────────────────────── HTTP (spine: src/http.ts) ─────────────────────────────

export interface HttpRequest {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  /** HTTP status. 0 means a network error after all retries. Never throws for a status. */
  status: number;
  /** Final URL after redirects. */
  url: string;
  body: string;
  headers: Record<string, string>;
}

export interface Http {
  get(url: string, init?: HttpRequest): Promise<HttpResponse>;
}

// ───────────────────────────── Extraction (slice A: src/extract) ─────────────────────────────

export type CodeContext = 'fence' | 'indented' | 'inline' | 'html' | 'json';

export interface Occurrence {
  /** 1-based line number in the README. */
  line: number;
  /** The command text as found (single line, trimmed, max 300 chars). */
  text: string;
  context: CodeContext;
  /** D4 pinning of the use(s) on this line: true = exact, false = not exact, null = the line holds both. Absent in reports from older versions. */
  pinned?: boolean | null;
}

/** D2/D4: a command that fetches a named package from npm or PyPI. Unique per README by (ecosystem, normalizedName). */
export interface ExtractedCommand {
  kind: 'registry';
  ecosystem: Ecosystem;
  /** As written, without version or extras. */
  name: string;
  /** D4 normalisation. */
  normalizedName: string;
  /** Version spec as written on the first occurrence ("1.2.3", "^1", "latest", "==0.3", ">=1"), or null. */
  version: string | null;
  /** D4: true only if every occurrence is exactly pinned. */
  pinned: boolean;
  /** Runner of the first occurrence, normalised: 'npx' | 'bunx' | 'pnpm dlx' | 'yarn dlx' | 'npm exec' | 'npm install' | 'pnpm add' | 'yarn add' | 'bun add' | 'uvx' | 'uv tool install' | 'uv add' | 'uv pip install' | 'pip install' | 'pipx install' | 'pipx run' | 'json:npx' | 'json:uvx' | 'json:bunx'. */
  runner: string;
  occurrences: Occurrence[];
}

/** D5: unique per README by URL. */
export interface PipeToShell {
  kind: 'pipe-to-shell';
  url: string | null;
  /** D5: not pinned to a commit SHA or version tag. */
  mutable: boolean;
  occurrences: Occurrence[];
}

export type SkipReason = 'no-package' | 'local-path' | 'requirements-file' | 'vcs' | 'placeholder';

/** D3 */
export interface SkippedCommand {
  kind: 'skipped';
  reason: SkipReason;
  /** The offending token or command text. */
  raw: string;
  line: number;
}

export interface ExtractionResult {
  commands: ExtractedCommand[];
  pipeToShell: PipeToShell[];
  skipped: SkippedCommand[];
}

// ───────────────────────────── Registry (slice B: src/registry) ─────────────────────────────

export type Claimability = 'claimable' | 'scope-owned' | 'similar-name-exists' | 'invalid-name';

/** D6 */
export interface PackageFacts {
  ecosystem: Ecosystem;
  name: string;
  normalizedName: string;
  /** 'error' = network/5xx after retries; never treated as not-found. */
  status: 'found' | 'not-found' | 'error';
  /** Only set when status is 'not-found'. */
  claimability: Claimability | null;
  /** For 'similar-name-exists': the existing package it collides with. */
  similarTo: string | null;
  /** Raw source link text from the registry, or null if none. */
  sourceUrl: string | null;
  /** sourceUrl parsed to a GitHub repo, or null if not a GitHub link / none. */
  sourceRepo: RepoRef | null;
  /** ISO date-time. */
  createdAt: string | null;
  latestVersion: string | null;
  deprecated: boolean | null;
  /** npm: latest version has dist.attestations. PyPI: always null in v1. */
  provenance: boolean | null;
}

// ───────────────────────────── Source (slice C: src/source) ─────────────────────────────

export interface ListSource {
  /** What the user typed. */
  input: string;
  kind: 'github-repo' | 'url' | 'file';
  /** The list's own repo, when known (its links to itself are dropped, D7). */
  repo: RepoRef | null;
}

/** D7 */
export interface RepoFacts {
  /** As linked from the list. */
  ref: RepoRef;
  /** nameWithOwner after renames/transfers; null if unknown (no token). */
  canonical: RepoRef | null;
  status: 'ok' | 'not-found' | 'error';
  readme: string | null;
  /** e.g. "README.md"; null if none found. */
  readmePath: string | null;
  manifestNames: { ecosystem: Ecosystem; name: string }[];
  archived: boolean | null;
  isFork: boolean | null;
  parent: RepoRef | null;
  pushedAt: string | null;
}

// ───────────────────────────── Checks (slice D: src/checks) ─────────────────────────────

export type FindingCode =
  | 'CLAIMABLE'
  | 'UNREGISTERED'
  | 'IDENTITY_MISMATCH'
  | 'NO_SOURCE_LINK'
  | 'NEW_PACKAGE'
  | 'DEPRECATED'
  | 'PIPE_TO_SHELL'
  | 'UNPINNED'
  | 'NO_PROVENANCE'
  | 'REPO_ARCHIVED'
  | 'REPO_GONE';

export const FINDING_CODES: readonly FindingCode[] = [
  'CLAIMABLE',
  'UNREGISTERED',
  'IDENTITY_MISMATCH',
  'NO_SOURCE_LINK',
  'NEW_PACKAGE',
  'DEPRECATED',
  'PIPE_TO_SHELL',
  'UNPINNED',
  'NO_PROVENANCE',
  'REPO_ARCHIVED',
  'REPO_GONE',
] as const;

/** D9 severities, fixed. */
export const SEVERITY: Record<FindingCode, Severity> = {
  CLAIMABLE: 'critical',
  UNREGISTERED: 'high',
  IDENTITY_MISMATCH: 'high',
  NO_SOURCE_LINK: 'medium',
  NEW_PACKAGE: 'medium',
  DEPRECATED: 'medium',
  PIPE_TO_SHELL: 'medium',
  UNPINNED: 'low',
  NO_PROVENANCE: 'info',
  REPO_ARCHIVED: 'medium',
  REPO_GONE: 'medium',
};

export interface Finding {
  code: FindingCode;
  severity: Severity;
  /** One plain sentence stating the checked fact. Never says "malicious". */
  message: string;
  ecosystem: Ecosystem | null;
  /** Package name as written, when the finding is about a package. */
  package: string | null;
  /** README line numbers the finding refers to (empty for repo-level findings). */
  lines: number[];
}

/** Facts the checks need besides the command and package. Supplied by the pipeline. */
export interface CheckContext {
  /** Audit time; NEW_PACKAGE compares against this. */
  now: Date;
  /** Canonical name of the package's sourceRepo (after GitHub redirects), when it was resolved; null if unknown. */
  sourceRepoCanonical: RepoRef | null;
}

// ───────────────────────────── Reports (D builds them, E renders them) ─────────────────────────────

export interface CommandReport {
  command: ExtractedCommand;
  role: Role;
  /** null only if the lookup was not attempted. */
  package: PackageFacts | null;
  /** Canonical owner/name of the package's GitHub source repo as used by the checks (CheckContext.sourceRepoCanonical); null if unknown. PREREG M5 denominator. */
  sourceRepoCanonical: RepoRef | null;
  findings: Finding[];
}

export interface RepoReport {
  repo: Omit<RepoFacts, 'readme'>;
  commands: CommandReport[];
  pipeToShell: PipeToShell[];
  skipped: SkippedCommand[];
  /** Repo-level and pipe-to-shell findings (command findings live on each CommandReport). */
  findings: Finding[];
  grade: Grade;
}

export interface Summary {
  reposLinked: number;
  reposFetched: number;
  reposWithReadme: number;
  reposWithCommands: number;
  commands: number;
  commandsByEcosystem: Record<Ecosystem, number>;
  /** Unique (ecosystem, normalizedName) across the whole list. */
  uniquePackages: number;
  /** Count of findings per code across commands + repo-level findings. */
  findingsByCode: Record<FindingCode, number>;
  reposByGrade: Record<Grade, number>;
  pipeToShell: number;
  /** Repos whose fetch ended in status 'error' (network / 5xx): nothing in them was checked. */
  reposFailed: number;
  /** Command reports whose package lookup ended in status 'error' (or was not attempted): not checked. */
  lookupsFailed: number;
}

export interface ListReport {
  schemaVersion: 1;
  tool: { name: 'copypaste-audit'; version: string };
  auditedAt: string;
  /** Whether a GitHub token was used (identity / archived / gone checks need it). */
  tokenUsed: boolean;
  source: ListSource;
  repos: RepoReport[];
  summary: Summary;
  grade: Grade;
}

export interface AuditOptions {
  http: Http;
  /** GitHub token for GraphQL repo facts; optional. */
  token?: string;
  /** Audit only the first N linked repos. */
  limit?: number;
  now?: Date;
  /** Max repos processed at once (default 8). */
  concurrency?: number;
  onProgress?: (done: number, total: number, repo: RepoRef) => void;
}

/** Result of `copypaste-audit check "<command>"`: one command line audited with no repo context. */
export interface CheckResult {
  input: string;
  commands: CommandReport[];
  pipeToShell: PipeToShell[];
  skipped: SkippedCommand[];
  /** Pipe-to-shell findings. */
  findings: Finding[];
}

/** GitHub metadata for one repo (GraphQL), merged into RepoFacts by the pipeline. */
export interface RepoMeta {
  exists: boolean;
  canonical: RepoRef | null;
  archived: boolean | null;
  isFork: boolean | null;
  parent: RepoRef | null;
  pushedAt: string | null;
}
