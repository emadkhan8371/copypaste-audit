// Fetch the pinned test-set READMEs (fixtures/golden/manifest.json) and verify each by SHA-256.
// Usage: pnpm golden:fetch
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface Entry { key: string; split: 'dev' | 'holdout'; repo: string; commit: string; path: string; sha256: string }

const manifest = JSON.parse(await readFile('fixtures/golden/manifest.json', 'utf8')) as { readmes: Entry[] };
let ok = 0;
let bad = 0;
for (const e of manifest.readmes) {
  const url = `https://raw.githubusercontent.com/${e.repo}/${e.commit}/${e.path}`;
  const res = await fetch(url);
  const body = Buffer.from(await res.arrayBuffer());
  const hash = createHash('sha256').update(body).digest('hex');
  if (!res.ok || hash !== e.sha256) {
    console.error(`MISMATCH ${e.key}: HTTP ${res.status}, sha256 ${hash.slice(0, 12)} expected ${e.sha256.slice(0, 12)}`);
    bad++;
    continue;
  }
  const dir = e.split === 'dev' ? 'fixtures/golden/readmes' : 'fixtures/golden/holdout/readmes';
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${e.key}.md`), body);
  ok++;
}
console.log(`fetched ${ok} READMEs${bad ? `, ${bad} failed verification` : ''}`);
process.exitCode = bad ? 1 : 0;
