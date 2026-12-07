// Verifier: extraction false positives seen through the pipeline (src/pipeline.ts) with a map Http.
// Every registry lookup answers 404 (npm search answers an empty result), so any wrongly extracted token
// turns into a CLAIMABLE / UNREGISTERED finding. Uncommitted; expected RED on b0235f2.
import { describe, expect, it } from 'vitest';
import { createMapHttp } from '../src/http.js';
import { auditRepo, checkCommandText } from '../src/pipeline.js';

const NOW = new Date('2026-12-07T00:00:00Z');

function http(readme?: string) {
  const base = createMapHttp(readme === undefined ? {} : { 'https://raw.githubusercontent.com/o/r/HEAD/README.md': { body: readme } });
  return {
    async get(url: string, init?: Parameters<typeof base.get>[1]) {
      if (url.includes('/-/v1/search')) return { status: 200, url, body: JSON.stringify({ objects: [], total: 0 }), headers: {} };
      return base.get(url, init);
    },
  };
}

async function accused(text: string): Promise<string[]> {
  const r = await checkCommandText(text, { http: http(), now: NOW });
  return r.commands
    .flatMap((c) => c.findings.filter((f) => f.code === 'CLAIMABLE' || f.code === 'UNREGISTERED').map(() => `${c.command.ecosystem}:${c.command.name}`))
    .sort();
}

describe('RED: non-package tokens must not be accused (check command)', () => {
  it('flag values', async () => {
    expect(await accused('npm install --cpu x64 realpkg')).not.toContain('npm:x64');
    expect(await accused('pip install --client-cert cert.pem realpkg')).not.toContain('pypi:cert.pem');
  });
  it('npm alias and git specs', async () => {
    expect(await accused('npm i react17@npm:react@17.0.2')).not.toContain('npm:react17');
    expect(await accused('npm install mylib@github:o/r')).not.toContain('npm:mylib');
  });
  it('PyPI placeholders written with underscores', async () => {
    // Rule: placeholder name patterns apply to README text (audit), not to a command the user typed (check).
    const readme = '# Tool\n\n```bash\npip install your_package\npip install YOUR_PACKAGE_NAME\n```\n';
    const report = await auditRepo({ owner: 'o', name: 'r' }, { http: http(readme), now: NOW });
    const accusedNames = report.repos[0]!.commands
      .filter((c) => c.findings.some((f) => f.code === 'CLAIMABLE' || f.code === 'UNREGISTERED'))
      .map((c) => `${c.command.ecosystem}:${c.command.name}`);
    expect(accusedNames).toEqual([]);
  });
});

describe('RED: a README HTML comment must not be accused (audit repo)', () => {
  it('commented-out old install command', async () => {
    const readme = '# Tool\n\n<!-- old: <code>pip install old-name-pkg</code> -->\n\n```bash\npip install realpkg\n```\n';
    const report = await auditRepo({ owner: 'o', name: 'r' }, { http: http(readme), now: NOW });
    const names = report.repos[0]!.commands.map((c) => c.command.name);
    expect(names).toContain('realpkg');
    expect(names).not.toContain('old-name-pkg');
  });
});
