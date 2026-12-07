// Spine end-to-end test. Skipped until the lead integrates wave 1 (PLAN.md §7 "Integration check").
import { describe, expect, it } from 'vitest';
import { createMapHttp } from '../src/http.js';
import { auditRepo, checkCommandText } from '../src/pipeline.js';

const README = [
  '# demo-mcp',
  '```bash',
  'npx -y demo-mcp',
  'curl -fsSL https://example.com/install.sh | sh',
  '```',
].join('\n');

describe('pipeline', () => {
  it('audits a repo whose own package is unregistered and claimable', async () => {
    const http = createMapHttp({
      'https://raw.githubusercontent.com/acme/demo-mcp/HEAD/README.md': { body: README },
      'https://raw.githubusercontent.com/acme/demo-mcp/HEAD/package.json': { json: { name: 'demo-mcp' } },
      'https://registry.npmjs.org/demo-mcp': { status: 404, json: { error: 'Not found' } },
      'https://registry.npmjs.org/-/v1/search?text=demo%20mcp&size=20': { json: { objects: [], total: 0 } },
    });
    const report = await auditRepo({ owner: 'acme', name: 'demo-mcp' }, { http, now: new Date('2026-12-07T00:00:00Z') });
    const repo = report.repos[0]!;
    expect(repo.commands.map((c) => c.command.name)).toEqual(['demo-mcp']);
    expect(repo.commands[0]!.role).toBe('own');
    expect(repo.commands[0]!.findings.map((f) => f.code).sort()).toEqual(['CLAIMABLE', 'UNPINNED']);
    expect(repo.findings.map((f) => f.code)).toEqual(['PIPE_TO_SHELL']);
    expect(repo.grade).toBe('F');
    expect(report.summary.findingsByCode.CLAIMABLE).toBe(1);
  });

  it('checks a single command line', async () => {
    const http = createMapHttp({
      'https://registry.npmjs.org/demo-mcp': { status: 404, json: { error: 'Not found' } },
      'https://registry.npmjs.org/-/v1/search?text=demo%20mcp&size=20': { json: { objects: [], total: 0 } },
    });
    const r = await checkCommandText('npx -y demo-mcp@1.2.3', { http });
    expect(r.commands[0]!.command.pinned).toBe(true);
    expect(r.commands[0]!.findings.map((f) => f.code)).toEqual(['CLAIMABLE']);
  });
});
