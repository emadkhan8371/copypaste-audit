// Verifier tests for spec F clause 3: the real deps (cache dir, token from env).
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HttpOptions } from './http.js';
import type { AuditOptions } from './types.js';

const created: HttpOptions[] = [];
vi.mock('./http.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./http.js')>();
  return {
    ...real,
    createHttp: (opts: HttpOptions = {}) => {
      created.push(opts);
      return real.createMapHttp({});
    },
  };
});

const { createServer } = await import('./mcp.js');

let client: Client | null = null;
afterEach(async () => {
  await client?.close();
  client = null;
  vi.unstubAllEnvs();
  created.length = 0;
});

async function tokenSeen(): Promise<string | undefined> {
  let seen: AuditOptions | undefined;
  const server = createServer({
    auditRepo: async (_ref, opts) => {
      seen = opts;
      throw new Error('stop');
    },
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  client = new Client({ name: 'verify', version: '0' });
  await client.connect(c);
  await client.callTool({ name: 'audit_repo', arguments: { repo: 'a/b' } });
  return seen?.token;
}

describe('real deps', () => {
  it('createHttp gets cacheDir ~/.cache/copypaste-audit', () => {
    createServer();
    expect(created).toHaveLength(1);
    expect(created[0]!.cacheDir).toBe(join(homedir(), '.cache', 'copypaste-audit'));
  });

  it('GITHUB_TOKEN wins over GH_TOKEN', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'gh-a');
    vi.stubEnv('GH_TOKEN', 'gh-b');
    expect(await tokenSeen()).toBe('gh-a');
  });

  it('GH_TOKEN is used when GITHUB_TOKEN is unset or empty', async () => {
    vi.stubEnv('GITHUB_TOKEN', '');
    vi.stubEnv('GH_TOKEN', 'gh-b');
    expect(await tokenSeen()).toBe('gh-b');
  });

  it('no token at all → undefined (never an empty string)', async () => {
    vi.stubEnv('GITHUB_TOKEN', '');
    vi.stubEnv('GH_TOKEN', '');
    expect(await tokenSeen()).toBeUndefined();
  });
});
