// Spine helpers shared by every slice. Owned by the lead.
import type { Ecosystem, RepoRef } from './types.js';

/** D4 normalisation. npm: lowercase. PyPI: PEP 503. */
export function normalizeName(ecosystem: Ecosystem, name: string): string {
  if (ecosystem === 'npm') return name.toLowerCase();
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/** Stable lowercase key for a repo: "owner/name". */
export function repoKey(ref: RepoRef): string {
  return `${ref.owner}/${ref.name}`.toLowerCase();
}

export function sameRepo(a: RepoRef | null | undefined, b: RepoRef | null | undefined): boolean {
  return !!a && !!b && repoKey(a) === repoKey(b);
}

export function formatRepo(ref: RepoRef): string {
  return `${ref.owner}/${ref.name}`;
}

/** Stable key for a package across a run. */
export function packageKey(ecosystem: Ecosystem, normalizedName: string): string {
  return `${ecosystem}:${normalizedName}`;
}
