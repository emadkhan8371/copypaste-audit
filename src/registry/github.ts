// D6 source-link parsing: GitHub URL forms → owner/repo.
import type { RepoRef } from '../types.js';

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const REPO = /^[A-Za-z0-9._-]+$/;
const GITHUB_HOSTS = new Set(['github.com', 'www.github.com']);

/** owner/repo from the first two path segments (anything after them, e.g. /tree/…, is ignored). */
function fromPath(path: string): RepoRef | null {
  const segments = path.split('/').filter((s) => s.length > 0);
  if (segments.length < 2) return null;
  const owner = segments[0]!;
  let name = segments[1]!;
  if (name.toLowerCase().endsWith('.git')) name = name.slice(0, -4);
  if (!OWNER.test(owner) || !REPO.test(name) || name === '.' || name === '..') return null;
  return { owner, name };
}

const stripRef = (s: string) => s.replace(/[#?].*$/, '');

/** D6 source-link parsing: any GitHub URL form → owner/repo, else null. Pure. Never throws. */
export function parseGitHubRepo(url: string): RepoRef | null {
  try {
    if (typeof url !== 'string') return null;
    let s = url.trim();
    if (!s) return null;

    // github:o/r
    const shorthand = /^github:(.*)$/i.exec(s);
    if (shorthand) return fromPath(stripRef(shorthand[1]!));

    // scp-like: git@github.com:o/r.git (also with a git+ssh:// or ssh:// prefix)
    const scp = /^(?:(?:git\+)?ssh:\/\/)?git@((?:www\.)?github\.com):(?!\d+\/)(.*)$/i.exec(s);
    if (scp) return fromPath(stripRef(scp[2]!));

    // bare npm shorthand o/r (no scheme, no host)
    if (!s.includes(':') && /^[^/\s]+\/[^/\s]+\/?(?:[#?].*)?$/.test(s) && !s.startsWith('@')) {
      return fromPath(stripRef(s));
    }

    if (/^git\+/i.test(s)) s = s.slice(4);
    if (!/^(?:https?|git|ssh):\/\//i.test(s)) return null;
    const parsed = new URL(s);
    if (!GITHUB_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return fromPath(parsed.pathname);
  } catch {
    return null;
  }
}
