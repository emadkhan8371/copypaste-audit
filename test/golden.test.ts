// Gate G1. Builders never edit this file or the expected*.json labels.
// READMEs are pinned in fixtures/golden/manifest.json and fetched with `pnpm golden:fetch`.
// GOLDEN_DIR=fixtures/golden/holdout scores the held-out set.
// expected.withheld.json (local only, until the disclosure date) holds READMEs that name unregistered packages.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extract } from '../src/extract/index.js';

interface Expected {
  commands: { ecosystem: 'npm' | 'pypi'; name: string; normalized: string; pinned: boolean }[];
  pipeToShell: number;
}

const dir = process.env.GOLDEN_DIR ?? 'fixtures/golden';
const load = (f: string) => (existsSync(join(dir, f)) ? (JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, Expected>) : {});
const expected = { ...load('expected.json'), ...load('expected.withheld.json') };
const keys = Object.keys(expected).sort();
const missing = keys.filter((k) => !existsSync(join(dir, 'readmes', `${k}.md`)));

describe.skipIf(missing.length > 0)(`golden set (${dir}, ${keys.length} READMEs)`, () => {
  let tp = 0, fp = 0, fn = 0, pinOk = 0, pipeOk = 0;
  const misses: string[] = [];
  // vitest still runs a skipped describe's body while collecting: read nothing when READMEs are missing.
  for (const key of missing.length > 0 ? [] : keys) {
    const exp = expected[key]!;
    const got = extract(readFileSync(join(dir, 'readmes', `${key}.md`), 'utf8'));
    const want = new Map(exp.commands.map((c) => [`${c.ecosystem}:${c.normalized}`, c]));
    const have = new Map(got.commands.map((c) => [`${c.ecosystem}:${c.normalizedName}`, c]));
    for (const [k, c] of have) {
      const w = want.get(k);
      if (w) {
        tp++;
        if (w.pinned === c.pinned) pinOk++;
        else misses.push(`${key}: pinned mismatch for ${k}`);
      } else {
        fp++;
        misses.push(`${key}: false positive ${k} (line ${c.occurrences[0]?.line})`);
      }
    }
    for (const k of want.keys()) if (!have.has(k)) { fn++; misses.push(`${key}: missed ${k}`); }
    if (got.pipeToShell.length === exp.pipeToShell) pipeOk++;
    else misses.push(`${key}: pipe-to-shell ${got.pipeToShell.length}, expected ${exp.pipeToShell}`);
  }
  const precision = tp / Math.max(1, tp + fp);
  const recall = tp / Math.max(1, tp + fn);
  const pinAcc = pinOk / Math.max(1, tp);
  const pipeAcc = pipeOk / Math.max(1, keys.length);
  const line = `precision ${precision.toFixed(3)} recall ${recall.toFixed(3)} pinned ${pinAcc.toFixed(3)} pipe ${pipeAcc.toFixed(3)} (tp ${tp} fp ${fp} fn ${fn})`;

  it(`meets the G1 thresholds — ${line}`, () => {
    if (misses.length) console.log(misses.join('\n'));
    expect(precision).toBeGreaterThanOrEqual(0.97);
    expect(recall).toBeGreaterThanOrEqual(0.9);
    expect(pinAcc).toBeGreaterThanOrEqual(0.95);
    expect(pipeAcc).toBeGreaterThanOrEqual(0.9);
  });
});

it.skipIf(missing.length === 0)('golden READMEs are present (run `pnpm golden:fetch`)', () => {
  console.log(`golden set skipped: ${missing.length} READMEs not fetched in ${dir}/readmes`);
});
