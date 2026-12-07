// Verifier: slice D (checks) behaviour through the real pipeline, offline.
import { describe, expect, it } from 'vitest';
import { createMapHttp } from '../src/http.js';
import { auditRepo, audit, checkCommandText } from '../src/pipeline.js';
import type { Http, HttpResponse, RepoRef } from '../src/types.js';

const NOW = new Date('2026-12-07T12:00:00Z');
type Meta = { nameWithOwner: string; isArchived?: boolean; isFork?: boolean; parent?: string | null };
type Routes = Parameters<typeof createMapHttp>[0];

/** GETs go to a map; GraphQL POSTs are answered per alias from `repos` (lowercased owner/name). */
function gqlHttp(routes: Routes, repos: Record<string, Meta | 'fail'>, opts: { graphqlStatus?: number } = {}): Http & { calls: string[] } {
  const map = createMapHttp(routes);
  return {
    calls: map.calls,
    async get(url, init): Promise<HttpResponse> {
      if (init?.method === 'POST' && url === 'https://api.github.com/graphql') {
        map.calls.push(`POST ${url} ${init.body}`);
        if (opts.graphqlStatus && opts.graphqlStatus !== 200) return { status: opts.graphqlStatus, url, body: '', headers: {} };
        const q = (JSON.parse(init.body ?? '{}') as { query: string }).query;
        const data: Record<string, unknown> = {};
        const errors: unknown[] = [];
        for (const m of q.matchAll(/(r\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\)/g)) {
          const key = `${m[2]}/${m[3]}`.toLowerCase();
          const meta = repos[key];
          if (meta === 'fail') return { status: 502, url, body: '', headers: {} };
          if (!meta) {
            data[m[1]!] = null;
            errors.push({ type: 'NOT_FOUND', path: [m[1]] });
            continue;
          }
          data[m[1]!] = {
            nameWithOwner: meta.nameWithOwner,
            isArchived: meta.isArchived ?? false,
            isFork: meta.isFork ?? false,
            parent: meta.parent ? { nameWithOwner: meta.parent } : null,
            pushedAt: '2026-11-01T00:00:00Z',
          };
        }
        return { status: 200, url, body: JSON.stringify({ data, errors }), headers: {} };
      }
      return map.get(url, init);
    },
  };
}

const raw = (o: string, r: string, f: string) => `https://raw.githubusercontent.com/${o}/${r}/HEAD/${f}`;

function npmDoc(name: string, repository: string | null, extra: { created?: string; provenance?: boolean } = {}) {
  return {
    name,
    ...(repository ? { repository: { type: 'git', url: repository } } : {}),
    time: { created: extra.created ?? '2020-01-01T00:00:00Z' },
    'dist-tags': { latest: '1.0.0' },
    versions: { '1.0.0': { dist: extra.provenance === false ? {} : { attestations: { url: 'x' } } } },
  };
}

function repoRoutes(o: string, r: string, readme: string, manifest: string | null): Routes {
  return {
    [raw(o, r, 'README.md')]: { body: readme },
    ...(manifest ? { [raw(o, r, 'package.json')]: { json: { name: manifest } } } : {}),
  };
}

const README = '# x\n\n```bash\nnpx -y srv@1.0.0\n```\n';
const ref = (owner: string, name: string): RepoRef => ({ owner, name });
const codesOf = (rep: Awaited<ReturnType<typeof auditRepo>>) => rep.repos[0]!.commands[0]!.findings.map((f) => f.code).sort();

describe('pipeline × checks: IDENTITY_MISMATCH only on fully known facts', () => {
  const base = (source: string): Routes => ({
    ...repoRoutes('acme', 'srv', README, 'srv'),
    'https://registry.npmjs.org/srv': { json: npmDoc('srv', source) },
  });

  it('POSITIVE CONTROL: token, own by manifest, source elsewhere (resolves to itself) → IDENTITY_MISMATCH, grade D', async () => {
    const http = gqlHttp(base('git+https://github.com/someone/other.git'), {
      'acme/srv': { nameWithOwner: 'acme/srv' },
      'someone/other': { nameWithOwner: 'someone/other' },
    });
    const rep = await auditRepo(ref('acme', 'srv'), { http, token: 't', now: NOW });
    expect(rep.repos[0]!.commands[0]!.role).toBe('own');
    expect(codesOf(rep)).toEqual(['IDENTITY_MISMATCH']);
    expect(rep.repos[0]!.grade).toBe('D');
  });

  it('no token → canonical/isFork unknown → no IDENTITY_MISMATCH', async () => {
    const http = gqlHttp(
      { ...base('git+https://github.com/someone/other.git'), 'https://github.com/someone/other': { body: '' } },
      {},
    );
    const rep = await auditRepo(ref('acme', 'srv'), { http, now: NOW });
    expect(codesOf(rep)).toEqual([]);
    expect(rep.repos[0]!.grade).toBe('A');
  });

  it('token, source repo unknown to GitHub (NOT_FOUND) → no finding', async () => {
    const http = gqlHttp(base('git+https://github.com/someone/other.git'), { 'acme/srv': { nameWithOwner: 'acme/srv' } });
    const rep = await auditRepo(ref('acme', 'srv'), { http, token: 't', now: NOW });
    expect(codesOf(rep)).toEqual([]);
  });

  it('token, source resolve errors (502) → no finding', async () => {
    const http = gqlHttp(base('git+https://github.com/someone/other.git'), { 'acme/srv': { nameWithOwner: 'acme/srv' }, 'someone/other': 'fail' });
    const rep = await auditRepo(ref('acme', 'srv'), { http, token: 't', now: NOW });
    expect(codesOf(rep)).toEqual([]);
  });

  it('token, whole GraphQL down (repo meta absent) → no finding, and no REPO_GONE', async () => {
    const http = gqlHttp(base('git+https://github.com/someone/other.git'), {}, { graphqlStatus: 503 });
    const rep = await auditRepo(ref('acme', 'srv'), { http, token: 't', now: NOW });
    expect(codesOf(rep)).toEqual([]);
    expect(rep.repos[0]!.findings).toEqual([]);
  });

  it('fork whose parent is the source → no finding; fork + source elsewhere → finding', async () => {
    const http1 = gqlHttp(base('https://github.com/upstream/srv'), {
      'acme/srv': { nameWithOwner: 'acme/srv', isFork: true, parent: 'upstream/srv' },
      'upstream/srv': { nameWithOwner: 'upstream/srv' },
    });
    expect(codesOf(await auditRepo(ref('acme', 'srv'), { http: http1, token: 't', now: NOW }))).toEqual([]);
    const http2 = gqlHttp(base('https://github.com/third/srv'), {
      'acme/srv': { nameWithOwner: 'acme/srv', isFork: true, parent: 'upstream/srv' },
      'third/srv': { nameWithOwner: 'third/srv' },
    });
    expect(codesOf(await auditRepo(ref('acme', 'srv'), { http: http2, token: 't', now: NOW }))).toEqual(['IDENTITY_MISMATCH']);
  });

  it('source link is an OLD name of the fork parent (resolves to parent) → no finding', async () => {
    const http = gqlHttp(base('https://github.com/oldup/srv'), {
      'acme/srv': { nameWithOwner: 'acme/srv', isFork: true, parent: 'upstream/srv' },
      'oldup/srv': { nameWithOwner: 'upstream/srv' },
    });
    expect(codesOf(await auditRepo(ref('acme', 'srv'), { http, token: 't', now: NOW }))).toEqual([]);
  });

  it('renamed repo: list links old/srv, canonical new/srv, package links old/srv → no finding (accepted guard)', async () => {
    const http = gqlHttp(
      { ...repoRoutes('old', 'srv', README, 'srv'), 'https://registry.npmjs.org/srv': { json: npmDoc('srv', 'https://github.com/old/srv') } },
      { 'old/srv': { nameWithOwner: 'new/srv' } },
    );
    const rep = await auditRepo(ref('old', 'srv'), { http, token: 't', now: NOW });
    expect(codesOf(rep)).toEqual([]);
    expect(rep.repos[0]!.commands[0]!.role).toBe('own');
  });

  it('renamed repo, package links the NEW name → no finding', async () => {
    const http = gqlHttp(
      { ...repoRoutes('old', 'srv', README, 'srv'), 'https://registry.npmjs.org/srv': { json: npmDoc('srv', 'https://github.com/new/srv') } },
      { 'old/srv': { nameWithOwner: 'new/srv' } },
    );
    expect(codesOf(await auditRepo(ref('old', 'srv'), { http, token: 't', now: NOW }))).toEqual([]);
  });
});

describe('pipeline × checks: D8 role for a renamed repo without manifest', () => {
  it('package links the old name of this repo, no manifest → D8: link resolves to canonical → own', async () => {
    const http = gqlHttp(
      { ...repoRoutes('old', 'srv', README, null), 'https://registry.npmjs.org/srv': { json: npmDoc('srv', 'https://github.com/old/srv', { provenance: false }) } },
      { 'old/srv': { nameWithOwner: 'new/srv' } },
    );
    const rep = await auditRepo(ref('old', 'srv'), { http, token: 't', now: NOW });
    const c = rep.repos[0]!.commands[0]!;
    expect(c.role).toBe('own');
    expect(c.findings.map((f) => f.code)).toContain('NO_PROVENANCE');
  });
});

describe('pipeline × checks: unknown registry facts', () => {
  it('registry 503 for own package → only UNPINNED (when unpinned), grade not D/F', async () => {
    const http = gqlHttp(
      { ...repoRoutes('acme', 'srv', '```bash\nnpx -y srv\n```\n', 'srv'), 'https://registry.npmjs.org/srv': { status: 503, body: '' } },
      { 'acme/srv': { nameWithOwner: 'acme/srv' } },
    );
    const rep = await auditRepo(ref('acme', 'srv'), { http, token: 't', now: NOW });
    expect(codesOf(rep)).toEqual(['UNPINNED']);
    expect(rep.repos[0]!.grade).toBe('B');
    expect(rep.grade).toBe('A');
  });

  it('check "<cmd>": found package with source anywhere → role never own, no IDENTITY_MISMATCH/NO_PROVENANCE', async () => {
    const http = createMapHttp({ 'https://registry.npmjs.org/srv': { json: npmDoc('srv', 'https://github.com/x/y', { provenance: false }) } });
    const r = await checkCommandText('npx -y srv@1.0.0', { http, now: NOW });
    expect(r.commands[0]!.role).toBe('unknown');
    expect(r.commands[0]!.findings).toEqual([]);
  });

  it('check "<cmd>" helper with no source link → helper, no NO_SOURCE_LINK', async () => {
    const http = createMapHttp({ 'https://registry.npmjs.org/mcp-remote': { json: npmDoc('mcp-remote', null) } });
    const r = await checkCommandText('npx -y mcp-remote@1.0.0', { http, now: NOW });
    expect(r.commands[0]!.role).toBe('helper');
    expect(r.commands[0]!.findings).toEqual([]);
  });
});

describe('pipeline × checks: REPO_GONE (D7: only when GraphQL said the repo does not exist, and every README attempt 404s)', () => {
  it('token: GraphQL knows the repo, README 404s → not gone', async () => {
    const http = gqlHttp({}, { 'acme/srv': { nameWithOwner: 'acme/srv' } });
    const rep = await auditRepo(ref('acme', 'srv'), { http, token: 't', now: NOW });
    expect(rep.repos[0]!.findings.map((f) => f.code)).toEqual([]);
  });
  it('token: GraphQL NOT_FOUND + README/page 404 → REPO_GONE', async () => {
    const http = gqlHttp({}, {});
    const rep = await auditRepo(ref('acme', 'srv'), { http, token: 't', now: NOW });
    expect(rep.repos[0]!.findings.map((f) => f.code)).toEqual(['REPO_GONE']);
    expect(rep.repos[0]!.repo.status).toBe('not-found');
  });
  it('token but GraphQL network-down (503): README/page 404 → D7 "never on network errors" → no REPO_GONE', async () => {
    const http = gqlHttp({}, {}, { graphqlStatus: 503 });
    const rep = await auditRepo(ref('acme', 'srv'), { http, token: 't', now: NOW });
    expect(rep.repos[0]!.findings.map((f) => f.code)).toEqual([]);
    expect(rep.repos[0]!.repo.status).toBe('error'); // D7: GraphQL batch failed → "could not check", never not-found
  });
  it('no token: README 404 + page 404, GraphQL never asked → D7: status error ("could not check"), no REPO_GONE', async () => {
    const http = gqlHttp({}, {});
    const rep = await auditRepo(ref('acme', 'srv'), { http, now: NOW });
    // D7: without a token GraphQL is not consulted, so "gone" is not established.
    expect(rep.repos[0]!.findings.map((f) => f.code)).toEqual([]);
    expect(rep.repos[0]!.repo.status).toBe('error');
  });
});

describe('pipeline × checks: UNPINNED message on a mixed-pin README', () => {
  it('first occurrence pinned, second unpinned → pinned=false, message must not quote the exact version as the reason', async () => {
    const readme = '# x\n\n```bash\nnpx -y srv@1.2.3\n```\n\nor\n\n```bash\nnpx -y srv\n```\n';
    const http = gqlHttp({ ...repoRoutes('acme', 'srv', readme, null), 'https://registry.npmjs.org/srv': { json: npmDoc('srv', 'https://github.com/acme/srv') } }, {});
    const rep = await auditRepo(ref('acme', 'srv'), { http, now: NOW });
    const c = rep.repos[0]!.commands[0]!;
    expect(c.command.pinned).toBe(false);
    const msg = c.findings.find((f) => f.code === 'UNPINNED')!.message;
    expect(msg).not.toMatch(/written as "1\.2\.3"/);
  });
});

describe('pipeline × checks: list summary', () => {
  it('summary + grade over a 3-repo list', async () => {
    const list = '# list\n- [a](https://github.com/a/a)\n- [b](https://github.com/b/b)\n- [c](https://github.com/c/c)\n';
    const pipeReadme = '```bash\ncurl -fsSL https://get.example.sh | sh\n```\n';
    const http = gqlHttp(
      {
        'https://raw.githubusercontent.com/me/list/HEAD/README.md': { body: list },
        ...repoRoutes('a', 'a', pipeReadme, null),
        ...repoRoutes('b', 'b', pipeReadme + '\n```bash\nnpx -y srv@1.0.0\n```\n', null),
        'https://registry.npmjs.org/srv': { json: npmDoc('srv', 'https://github.com/b/b') },
      },
      {},
    );
    const rep = await audit('me/list', { http, now: NOW });
    const s = rep.summary;
    expect(s.reposLinked).toBe(3);
    expect(s.reposFetched).toBe(2); // D7 as now written: no token, so c (README 404) is status error ("could not check"), not not-found
    expect(s.reposFailed).toBe(1);
    expect(s.reposWithReadme).toBe(2);
    expect(s.reposWithCommands).toBe(1);
    expect(s.commands).toBe(1);
    expect(s.uniquePackages).toBe(1);
    expect(s.findingsByCode.PIPE_TO_SHELL).toBe(2);
    expect(s.pipeToShell).toBe(2); // sum per README; deduped across list it would be 1
    expect(rep.repos.map((r) => r.grade)).toEqual(['C', 'C', 'N/A']);
    expect(rep.grade).toBe('A');
  });
});
