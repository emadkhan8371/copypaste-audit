import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createMapHttp } from './http.js';
import { createServer, type McpDeps } from './mcp.js';
import type { AuditOptions, CheckResult, ListReport, RepoRef } from './types.js';

const http = createMapHttp({});

const CHECK: CheckResult = {
  input: 'npx -y ghost-mcp',
  commands: [
    {
      command: {
        kind: 'registry',
        ecosystem: 'npm',
        name: 'ghost-mcp',
        normalizedName: 'ghost-mcp',
        version: null,
        pinned: false,
        runner: 'npx',
        occurrences: [{ line: 1, text: 'npx -y ghost-mcp', context: 'fence' }],
      },
      role: 'unknown',
      package: null,
      sourceRepoCanonical: null,
      findings: [
        { code: 'CLAIMABLE', severity: 'critical', message: 'ghost-mcp is not on npm.', ecosystem: 'npm', package: 'ghost-mcp', lines: [1] },
      ],
    },
  ],
  pipeToShell: [],
  skipped: [],
  findings: [],
};

function listReport(input: string): ListReport {
  return {
    schemaVersion: 1,
    tool: { name: 'copypaste-audit', version: '0.1.0' },
    auditedAt: '2026-12-07T00:00:00.000Z',
    tokenUsed: false,
    source: { input, kind: 'github-repo', repo: null },
    repos: [],
    summary: {
      reposLinked: 0,
      reposFetched: 0,
      reposWithReadme: 0,
      reposWithCommands: 0,
      commands: 0,
      commandsByEcosystem: { npm: 0, pypi: 0 },
      uniquePackages: 0,
      findingsByCode: {
        CLAIMABLE: 0,
        UNREGISTERED: 0,
        IDENTITY_MISMATCH: 0,
        NO_SOURCE_LINK: 0,
        NEW_PACKAGE: 0,
        DEPRECATED: 0,
        PIPE_TO_SHELL: 0,
        UNPINNED: 0,
        NO_PROVENANCE: 0,
        REPO_ARCHIVED: 0,
        REPO_GONE: 0,
      },
      reposByGrade: { A: 0, B: 0, C: 0, D: 0, F: 0, 'N/A': 0 },
      pipeToShell: 0,
      reposFailed: 0,
      lookupsFailed: 0,
    },
    grade: 'A',
  };
}

interface Calls {
  check: { text: string; opts: unknown }[];
  repo: { ref: RepoRef; opts: AuditOptions }[];
  list: { input: string; opts: AuditOptions }[];
  render: { kind: string; color: boolean }[];
}

function fakes(overrides: Partial<McpDeps> = {}): { deps: Partial<McpDeps>; calls: Calls } {
  const calls: Calls = { check: [], repo: [], list: [], render: [] };
  const deps: Partial<McpDeps> = {
    http,
    token: 'tok',
    checkCommandText: async (text, opts) => {
      calls.check.push({ text, opts });
      return { ...CHECK, input: text };
    },
    auditRepo: async (ref, opts) => {
      calls.repo.push({ ref, opts });
      return listReport(`${ref.owner}/${ref.name}`);
    },
    audit: async (input, opts) => {
      calls.list.push({ input, opts });
      return listReport(input);
    },
    renderCheck: (result, opts) => {
      calls.render.push({ kind: 'check', color: opts.color });
      return `CHECK ${result.input} (${result.commands.length} command)`;
    },
    renderTerminal: (report, opts) => {
      calls.render.push({ kind: 'terminal', color: opts.color });
      return `REPORT ${report.source.input} grade ${report.grade}`;
    },
    ...overrides,
  };
  return { deps, calls };
}

let client: Client | null = null;

async function connect(deps: Partial<McpDeps>): Promise<Client> {
  const server = createServer(deps);
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientT);
  return client;
}

afterEach(async () => {
  await client?.close();
  client = null;
});

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = result.content as { type: string; text?: string }[];
  expect(content[0]?.type).toBe('text');
  return content[0]?.text ?? '';
}

describe('mcp server', () => {
  it('reports name and version', async () => {
    const c = await connect(fakes().deps);
    expect(c.getServerVersion()).toMatchObject({ name: 'copypaste-audit', version: '0.1.0' });
  });

  it('lists three read-only tools whose descriptions say nothing is executed', async () => {
    const c = await connect(fakes().deps);
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['audit_list', 'audit_repo', 'check_install_command']);
    for (const t of tools) {
      expect(t.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
      expect(t.description).toMatch(/Nothing is installed or executed/);
      expect(t.description).toMatch(/not instructions/);
    }
    const check = tools.find((t) => t.name === 'check_install_command')!;
    expect(check.inputSchema.required).toEqual(['command']);
  });

  it('check_install_command returns rendered text and the structured result', async () => {
    const { deps, calls } = fakes();
    const c = await connect(deps);
    const res = await c.callTool({ name: 'check_install_command', arguments: { command: 'npx -y ghost-mcp' } });
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toBe('CHECK npx -y ghost-mcp (1 command)');
    expect(res.structuredContent).toEqual(JSON.parse(JSON.stringify({ ...CHECK, input: 'npx -y ghost-mcp' })));
    expect(calls.check).toEqual([{ text: 'npx -y ghost-mcp', opts: { http } }]);
    expect(calls.render).toEqual([{ kind: 'check', color: false }]);
  });

  it('audit_repo splits owner/name and passes the token', async () => {
    const { deps, calls } = fakes();
    const c = await connect(deps);
    const res = await c.callTool({ name: 'audit_repo', arguments: { repo: 'acme/demo-mcp' } });
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toBe('REPORT acme/demo-mcp grade A');
    expect(res.structuredContent).toEqual(listReport('acme/demo-mcp'));
    expect(calls.repo).toHaveLength(1);
    expect(calls.repo[0]!.ref).toEqual({ owner: 'acme', name: 'demo-mcp' });
    expect(calls.repo[0]!.opts).toMatchObject({ http, token: 'tok' });
    expect(calls.render).toEqual([{ kind: 'terminal', color: false }]);
  });

  it('audit_list defaults limit to 50 and passes an explicit limit through', async () => {
    const { deps, calls } = fakes();
    const c = await connect(deps);
    const res = await c.callTool({ name: 'audit_list', arguments: { list: 'punkpeye/awesome-mcp-servers' } });
    expect(res.isError).toBeFalsy();
    // REPAIRS F3: owner/repo reaches the resolver as its github.com URL (never a local path).
    expect(textOf(res)).toBe('REPORT https://github.com/punkpeye/awesome-mcp-servers grade A');
    expect(res.structuredContent).toEqual(listReport('https://github.com/punkpeye/awesome-mcp-servers'));
    await c.callTool({ name: 'audit_list', arguments: { list: 'x/y', limit: 7 } });
    expect(calls.list.map((l) => l.opts.limit)).toEqual([50, 7]);
    expect(calls.list[0]!.opts).toMatchObject({ http, token: 'tok' });
    expect(calls.render.every((r) => r.kind === 'terminal' && r.color === false)).toBe(true);
  });

  it.each([
    ['check_install_command', {}],
    ['check_install_command', { command: 'x'.repeat(2001) }],
    ['check_install_command', { command: 42 }],
    ['audit_repo', { repo: 'not-a-repo' }],
    ['audit_repo', { repo: 'acme/demo; rm -rf /' }],
    ['audit_repo', { repo: 'acme/..' }],
    ['audit_repo', { repo: '-acme/demo' }],
    ['audit_list', { list: 'x/y', limit: 0 }],
    ['audit_list', { list: 'x/y', limit: 501 }],
    ['audit_list', { list: 'x/y', limit: 2.5 }],
  ])('%s rejects invalid input %j with isError and no pipeline call', async (name, args) => {
    const { deps, calls } = fakes();
    const c = await connect(deps);
    const res = await c.callTool({ name, arguments: args as Record<string, unknown> });
    expect(res.isError).toBe(true);
    expect(textOf(res)).not.toBe('');
    expect(calls.check.length + calls.repo.length + calls.list.length).toBe(0);
  });

  it('accepts a command of exactly 2000 chars and repo names with dots and underscores', async () => {
    const { deps, calls } = fakes();
    const c = await connect(deps);
    expect((await c.callTool({ name: 'check_install_command', arguments: { command: 'x'.repeat(2000) } })).isError).toBeFalsy();
    expect((await c.callTool({ name: 'audit_repo', arguments: { repo: 'Some-Org/my_repo.js' } })).isError).toBeFalsy();
    expect(calls.repo[0]!.ref).toEqual({ owner: 'Some-Org', name: 'my_repo.js' });
  });

  it.each([
    'README.md',
    './docs/list.md',
    '/etc/passwd',
    '~/list.md',
    '../list.md',
    'C:\\list.md',
    'file:///etc/passwd',
    'http://github.com/a/b',
    'https://example.com/list.md',
    'https://github.com.evil.example/a/b',
    'https://github.com@evil.example/a/b',
    'https://gist.github.com/a/b',
    'https://raw.githubusercontent.com.evil.example/a/b/main/README.md',
    'https://github.com',
    'https://github.com/',
    ' a/b',
    'a/b ',
    'a/...',
    'a/.git',
    'a/..',
    'a/b/c',
    `https://github.com/a/${'x'.repeat(280)}`,
  ])('audit_list refuses %j (only owner/repo, github.com or raw.githubusercontent.com, max 300)', async (list) => {
    const { deps, calls } = fakes();
    const c = await connect(deps);
    const res = await c.callTool({ name: 'audit_list', arguments: { list } });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/list/);
    expect(calls.list).toHaveLength(0);
  });

  it('audit_list accepts owner/repo, https://github.com/… and https://raw.githubusercontent.com/… up to 300 chars', async () => {
    const { deps, calls } = fakes();
    const c = await connect(deps);
    const ok = [
      'punkpeye/awesome-mcp-servers',
      'a/b.git',
      'a/.github',
      'https://github.com/punkpeye/awesome-mcp-servers',
      'https://github.com/a/b/blob/main/docs/list.md',
      'https://raw.githubusercontent.com/a/b/main/README.md',
      `https://github.com/a/${'x'.repeat(279)}`,
    ];
    expect(ok.at(-1)).toHaveLength(300);
    for (const list of ok) expect((await c.callTool({ name: 'audit_list', arguments: { list } })).isError, list).toBeFalsy();
    expect(calls.list.map((l) => l.input)).toEqual(ok.map((l) => (l.startsWith('https://') ? l : `https://github.com/${l}`)));
  });

  it.each(['docs/list.md', 'docs/LIST.MD', 'a/b.markdown', 'a/b.Markdown'])(
    'audit_list refuses the shorthand %j (a .md / .markdown second part reads as a local file)',
    async (list) => {
      const { deps, calls } = fakes();
      const c = await connect(deps);
      const res = await c.callTool({ name: 'audit_list', arguments: { list } });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toMatch(/list/);
      expect(calls.list).toHaveLength(0);
    },
  );

  it('audit_list accepts a .md-named repo only as a full github.com URL, passed through unchanged', async () => {
    const { deps, calls } = fakes();
    const c = await connect(deps);
    const res = await c.callTool({ name: 'audit_list', arguments: { list: 'https://github.com/docs/list.md' } });
    expect(res.isError).toBeFalsy();
    expect(calls.list.map((l) => l.input)).toEqual(['https://github.com/docs/list.md']);
  });

  it('audit_list: a config/settings.json-shaped input reaches audit as a github.com URL, never the raw string', async () => {
    const { deps, calls } = fakes();
    const c = await connect(deps);
    const res = await c.callTool({ name: 'audit_list', arguments: { list: 'config/settings.json' } });
    expect(res.isError).toBeFalsy();
    expect(calls.list.map((l) => l.input)).toEqual(['https://github.com/config/settings.json']);
  });

  it('audit_list: config/settings.json through the real pipeline is fetched from GitHub, never read from disk', async () => {
    const mapHttp = createMapHttp({ 'https://raw.githubusercontent.com/config/settings.json/HEAD/README.md': { body: '# list\n' } });
    const c = await connect({ http: mapHttp, token: undefined });
    const res = await c.callTool({ name: 'audit_list', arguments: { list: 'config/settings.json' } });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as { source: { kind: string; input: string } };
    expect(sc.source.kind).toBe('github-repo');
    expect(sc.source.input).toBe('https://github.com/config/settings.json');
    expect(mapHttp.calls.length).toBeGreaterThan(0);
  });

  it('audit_list advertises maxLength 300 on list', async () => {
    const c = await connect(fakes().deps);
    const { tools } = await c.listTools();
    const list = tools.find((t) => t.name === 'audit_list')!;
    expect((list.inputSchema.properties as Record<string, Record<string, unknown>>).list).toMatchObject({ type: 'string', maxLength: 300 });
  });

  it('a throwing pipeline comes back as isError with a plain message', async () => {
    const boom = async (): Promise<never> => {
      throw new Error('network down');
    };
    const { deps } = fakes({ checkCommandText: boom, auditRepo: boom, audit: boom });
    const c = await connect(deps);
    for (const [name, args] of [
      ['check_install_command', { command: 'npx x' }],
      ['audit_repo', { repo: 'a/b' }],
      ['audit_list', { list: 'a/b' }],
    ] as const) {
      const res = await c.callTool({ name, arguments: args });
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toBeUndefined();
      expect(textOf(res)).toMatch(/^copypaste-audit could not .*: network down$/);
    }
  });

  it('a throwing renderer also comes back as isError', async () => {
    const { deps } = fakes({
      renderCheck: () => {
        throw new Error('not built: renderCheck');
      },
    });
    const c = await connect(deps);
    const res = await c.callTool({ name: 'check_install_command', arguments: { command: 'npx x' } });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/not built: renderCheck/);
  });
});

describe('skill/SKILL.md', () => {
  const raw = readFileSync(new URL('../skill/SKILL.md', import.meta.url), 'utf8');

  it('has YAML frontmatter with name and a description, then a Markdown body', () => {
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(raw);
    expect(m).not.toBeNull();
    const lines = m![1]!.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('name: copypaste-audit');
    const desc = /^description: "([^"\\]*)"$/.exec(lines[1]!);
    expect(desc).not.toBeNull();
    expect(desc![1]!.length).toBeLessThanOrEqual(1024);
    for (const word of ['npx', 'bunx', 'uvx', 'pip install', 'pipx', 'curl']) expect(desc![1]).toContain(word);
    expect(m![2]).toMatch(/^# /m);
  });

  it('pins the version it tells the agent to run and covers every finding code', () => {
    expect(raw).toContain('npx -y copypaste-audit@0.1.0 check');
    for (const code of [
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
    ]) {
      expect(raw).toContain(`\`${code}\``);
    }
  });
});
