// Verifier tests for slice A (extract), derived from DEFINITIONS.md D1–D5 and specs/extract.md.
// Uncommitted; the lead decides what to keep. Tests in "RED:" describes are expected to fail on b0235f2.
import { describe, expect, it } from 'vitest';
import type { ExtractionResult } from '../types.js';
import { extract, extractCommandLine } from './index.js';
import { isPlaceholder } from './placeholders.js';

const keys = (r: ExtractionResult): string[] => r.commands.map((c) => `${c.ecosystem}:${c.normalizedName}`).sort();
const fence = (body: string, lang = 'bash'): string => `# T\n\n\`\`\`${lang}\n${body}\n\`\`\`\n`;
const lineKeys = (text: string): string[] => keys(extractCommandLine(text));
const skipReasons = (r: ExtractionResult): string[] => r.skipped.map((s) => `${s.reason}:${s.raw}`);

// ───────────────────────────── green: clause coverage ─────────────────────────────

describe('clause 3 / done-check', () => {
  it('done-check line yields one pinned npm command and one mutable pipe', () => {
    const r = extractCommandLine('claude mcp add x -- npx -y @scope/pkg@1.2.3 --flag && curl -fsSL https://a.b/i.sh | sh');
    expect(r.commands.map((c) => [c.ecosystem, c.name, c.pinned])).toEqual([['npm', '@scope/pkg', true]]);
    expect(r.pipeToShell.map((p) => [p.url, p.mutable])).toEqual([['https://a.b/i.sh', true]]);
  });
  it('extractCommandLine: lines start at 1, context fence, # comments skipped', () => {
    const r = extractCommandLine('# npx commented-out\n$ npx real-tool');
    expect(keys(r)).toEqual(['npm:real-tool']);
    expect(r.commands[0]!.occurrences).toEqual([{ line: 2, text: 'npx real-tool', context: 'fence', pinned: false }]); // per-occurrence pinning added to the contract
  });
});

describe('D1 regions and command position', () => {
  it('prose is never read; inline code and every block kind are', () => {
    const md = [
      'Run npx prose-a then pip install prose-b.', // 1
      '', // 2
      'Use `npx inline-a`.', // 3
      '', // 4
      '    npx indented-a', // 5
      '', // 6
      '> ```', // 7
      '> uvx quoted-a', // 8
      '> ```', // 9
      '', // 10
      '<pre>pip install pre-a</pre>', // 11
      '', // 12
      '<div>npx div-a</div>', // 13
    ].join('\n');
    const r = extract(md);
    expect(keys(r)).toEqual(['npm:indented-a', 'npm:inline-a', 'pypi:pre-a', 'pypi:quoted-a']);
  });
  it('runner words off command position are not commands', () => {
    expect(lineKeys('echo npx not-a-cmd')).toEqual([]);
    expect(lineKeys('docker run img npx not-a-cmd2')).toEqual([]);
  });
  it('command position after env, env, sudo, YAML run, $( and quoted commands', () => {
    expect(lineKeys('FOO=1 npx cp-a')).toEqual(['npm:cp-a']);
    expect(lineKeys('env -i A=1 uvx cp-b')).toEqual(['pypi:cp-b']);
    expect(lineKeys('sudo -H pip install cp-c')).toEqual(['pypi:cp-c']);
    expect(lineKeys('- run: npm i cp-d')).toEqual(['npm:cp-d']);
    expect(lineKeys('echo $(npx cp-e)')).toEqual(['npm:cp-e']);
    expect(lineKeys('sh -c "npx cp-f"')).toEqual(['npm:cp-f']);
    expect(lineKeys('codex mcp add s --env K=V -- uvx cp-g')).toEqual(['pypi:cp-g']);
  });
  it('table \\| in inline code splits commands only inside tables', () => {
    expect(keys(extract('| a |\n|---|\n| `npx t-a \\| npx t-b` |\n'))).toEqual(['npm:t-a', 'npm:t-b']);
  });
  it('comment lines in a shell fence are skipped; prompts stripped; continuations report the first line', () => {
    const r = extract(fence('# npx hidden-c\n> npx shown-a \\\n  --flag'));
    expect(keys(r)).toEqual(['npm:shown-a']);
    expect(r.commands[0]!.occurrences[0]!.line).toBe(5);
  });
});

describe('D2 runners', () => {
  it('every listed runner is recognised', () => {
    const cases: [string, string][] = [
      ['npx r1', 'npm:r1'], ['bunx r2', 'npm:r2'], ['pnpm dlx r3', 'npm:r3'], ['yarn dlx r4', 'npm:r4'],
      ['npm exec r5', 'npm:r5'], ['npm x r6', 'npm:r6'], ['npm install r7', 'npm:r7'], ['npm i r8', 'npm:r8'],
      ['npm add r9', 'npm:r9'], ['pnpm add r10', 'npm:r10'], ['pnpm install r11', 'npm:r11'], ['yarn add r12', 'npm:r12'],
      ['yarn global add r13', 'npm:r13'], ['bun add r14', 'npm:r14'], ['bun install r15', 'npm:r15'],
      ['uvx r16', 'pypi:r16'], ['uv tool run r17', 'pypi:r17'], ['uv tool install r18', 'pypi:r18'], ['uv add r19', 'pypi:r19'],
      ['uv pip install r20', 'pypi:r20'], ['pip install r21', 'pypi:r21'], ['pip3 install r22', 'pypi:r22'],
      ['python -m pip install r23', 'pypi:r23'], ['python3 -m pip install r24', 'pypi:r24'], ['pipx install r25', 'pypi:r25'],
      ['pipx run r26', 'pypi:r26'],
    ];
    for (const [text, key] of cases) expect(lineKeys(text), text).toEqual([key]);
  });
  it('exec runners: first non-flag token only; -p names packages and the next token is a binary', () => {
    expect(lineKeys('npx -y @smithery/cli install other-thing --client claude')).toEqual(['npm:@smithery/cli']);
    expect(lineKeys('npx skills add owner/repo')).toEqual(['npm:skills']);
    expect(lineKeys('npx -p pa -p pb@2 binname arg')).toEqual(['npm:pa', 'npm:pb']);
    expect(lineKeys('npm exec --package=pc@1.0.0 -- binname arg')).toEqual(['npm:pc']);
  });
  it('uvx: --from names the package, --with adds one, --python skips its value', () => {
    expect(lineKeys('uvx --from fromed exe-name arg')).toEqual(['pypi:fromed']);
    expect(lineKeys('uvx --python 3.12 --with extra-p tool-p')).toEqual(['pypi:extra-p', 'pypi:tool-p']);
  });
  it('JSON config: path prefix, .cmd, cmd /c, Zed, comments, trailing commas, regex fallback', () => {
    const md = fence(
      [
        '{',
        '  // c',
        '  "a": {"command": "/usr/local/bin/npx", "args": ["-y", "j-a", "argx"]},',
        '  "b": {"command": "npx.cmd", "args": ["j-b"]},',
        '  "c": {"command": "cmd", "args": ["/c", "npx", "-y", "j-c"]},',
        '  "d": {"command": {"path": "uvx", "args": ["j-d"]}},',
        '  "e": {"command": "node", "args": ["j-e"]},',
        '}',
      ].join('\n'),
      'json',
    );
    expect(keys(extract(md))).toEqual(['npm:j-a', 'npm:j-b', 'npm:j-c', 'pypi:j-d']);
    expect(keys(extract(fence('{"command": "uvx", "args": ["j-f"] ,,, }', 'json')))).toEqual(['pypi:j-f']);
  });
});

describe('D3 skips', () => {
  it('reasons per D3', () => {
    const r = extractCommandLine(
      'npm install && pip install -e ./x -r reqs.txt git+https://g/o/r.git ./a.whl && npx owner/repo && npx <your-pkg>',
    );
    expect(r.commands).toEqual([]);
    expect(skipReasons(r)).toEqual(
      expect.arrayContaining(['local-path:./x', 'requirements-file:reqs.txt', 'vcs:git+https://g/o/r.git', 'local-path:./a.whl', 'vcs:owner/repo', 'placeholder:<your-pkg>']),
    );
    expect(r.skipped.filter((s) => s.reason === 'no-package')).toHaveLength(1);
  });
  it('isPlaceholder: listed patterns and their negatives', () => {
    for (const p of ['<x>', '{x}', '[x]', '$PKG', '%p%', 'a…', 'a...', 'your-x', 'MY-x', 'x-name', 'package', 'package-name', 'pkg', 'example-mcp', 'some-x', 'xxx1', 'foo', 'BAR', 'x-placeholder', '@your-org/srv'])
      expect(isPlaceholder(p), p).toBe(true);
    for (const p of ['react', 'foobar', 'barista', 'mypy', 'packages', 'pkgx', 'namespace', 'placeholder'])
      expect(isPlaceholder(p), p).toBe(false);
  });
});

describe('D4 names and pinning', () => {
  it('npm and PyPI names, versions, pinning, PEP 503 dedupe with all occurrences', () => {
    const r = extract(fence('pip install Foo_Bar==1.2.3\nuvx foo.bar@1.2.3\npip install "foo-bar[cli]>=1"\nnpx @S/P@1.2.3-rc.1\nnpx @s/p@^1'));
    const py = r.commands.find((c) => c.normalizedName === 'foo-bar')!;
    expect(py.name).toBe('Foo_Bar');
    expect(py.version).toBe('==1.2.3');
    expect(py.pinned).toBe(false);
    expect(py.occurrences.map((o) => o.line)).toEqual([4, 5, 6]);
    const np = r.commands.find((c) => c.normalizedName === '@s/p')!;
    expect(np.version).toBe('1.2.3-rc.1');
    expect(np.pinned).toBe(false);
    expect(np.occurrences).toHaveLength(2);
    expect(extractCommandLine('pip install q==1.2').commands[0]!.pinned).toBe(true);
    expect(extractCommandLine('npx q@latest').commands[0]!.pinned).toBe(false);
  });
});

describe('D5 pipe to shell', () => {
  it('forms, URL required, dedupe by URL, mutability', () => {
    const r = extract(
      fence(
        [
          'curl -fsSL https://x.io/a.sh | sudo bash',
          'curl -fsSL https://x.io/a.sh | sh',
          'powershell -c "irm https://x.io/b.ps1 | iex"',
          'bash <(curl -s https://x.io/v1.2.3/c.sh)',
          'sh -c "$(wget -qO- https://raw.githubusercontent.com/o/r/0123456789abcdef0123456789abcdef01234567/d.sh)"',
          'curl | sh',
          'curl -o e.sh https://x.io/e.sh',
        ].join('\n'),
      ),
    );
    expect(r.pipeToShell.map((p) => [p.url, p.mutable, p.occurrences.length])).toEqual([
      ['https://x.io/a.sh', true, 2],
      ['https://x.io/b.ps1', true, 1],
      ['https://x.io/v1.2.3/c.sh', false, 1],
      ['https://raw.githubusercontent.com/o/r/0123456789abcdef0123456789abcdef01234567/d.sh', false, 1],
    ]);
  });
});

// ───────────────────────────── RED: contract violations found by the verifier ─────────────────────────────

describe('RED: D2/D3 npm protocol specs are not registry fetches', () => {
  it('name@github:/git+/file:/workspace: are skipped, never extracted under the alias name', () => {
    expect(lineKeys('npm install mylib@github:owner/repo')).toEqual([]);
    expect(lineKeys('npm install mylib@git+https://github.com/o/r.git')).toEqual([]);
    expect(lineKeys('npx mylib@github:o/r')).toEqual([]);
    expect(lineKeys('npm install mylib@file:../mylib')).toEqual([]);
    expect(lineKeys('pnpm add mylib@workspace:*')).toEqual([]);
    expect(skipReasons(extractCommandLine('npm install mylib@github:owner/repo'))).toEqual(['vcs:mylib@github:owner/repo']);
  });
  it('npm alias name@npm:real@v does not report the alias as a package', () => {
    expect(lineKeys('npm i react17@npm:react@17.0.2')).not.toContain('npm:react17');
  });
});

describe('RED: D2 flags with values skip their value', () => {
  it('npm install --cpu/--os/--libc/--location/--audit-level', () => {
    expect(lineKeys('npm install --cpu x64 --os linux sharp')).toEqual(['npm:sharp']);
    expect(lineKeys('npm install --libc musl sharp')).toEqual(['npm:sharp']);
    expect(lineKeys('npm install -g --location global realcli')).toEqual(['npm:realcli']);
    expect(lineKeys('npm install --audit-level moderate realcli')).toEqual(['npm:realcli']);
  });
  it('pip install --exists-action/--client-cert/--use-feature/--use-deprecated', () => {
    expect(lineKeys('pip install --exists-action w requests')).toEqual(['pypi:requests']);
    expect(lineKeys('pip install --client-cert cert.pem requests')).toEqual(['pypi:requests']);
    expect(lineKeys('pip install --use-feature truststore requests')).toEqual(['pypi:requests']);
    expect(lineKeys('pip install --use-deprecated legacy-resolver requests')).toEqual(['pypi:requests']);
  });
});

describe('RED: D1 text that is not code is never read', () => {
  it('HTML comments are not <pre>/<code> regions', () => {
    expect(keys(extract('<!-- <code>npx hidden-a</code> -->\n'))).toEqual([]);
    expect(keys(extract('Text <!-- `npx hidden-b` --> more\n'))).toEqual([]);
    expect(keys(extract('<!-- old\n<pre>npx hidden-c</pre>\n-->\n'))).toEqual([]);
  });
  it('escaped backticks are not a code span', () => {
    expect(keys(extract('Escaped \\`npx not-code\\` here\n'))).toEqual([]);
  });
});

describe('RED: D5 records the URL that is fetched', () => {
  it('a header value URL is not the fetched URL', () => {
    const r = extractCommandLine("curl -H 'Referer: https://ref.example' https://real.example/i.sh | sh");
    expect(r.pipeToShell.map((p) => p.url)).toEqual(['https://real.example/i.sh']);
  });
});

describe('RED (D3 placeholder read with D4 PEP 503): PyPI placeholders written with _', () => {
  it('package_name / your_package / YOUR_PACKAGE_NAME / some_server are placeholders', () => {
    // Rule: README mode (extract); check mode applies only the templated-character part.
    expect(keys(extract(fence('pip install package_name')))).toEqual([]);
    expect(keys(extract(fence('pip install your_package')))).toEqual([]);
    expect(keys(extract(fence('pip install YOUR_PACKAGE_NAME')))).toEqual([]);
    expect(keys(extract(fence('uvx some_server')))).toEqual([]);
  });
});

describe('RED: clause 5 timing', () => {
  it('2 MB of 10-level nested list lines extracts in under 1 second', () => {
    const size = 2 * 1024 * 1024;
    const unit = '- '.repeat(10) + 'x\n';
    const big = unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
    extract('- - x\n'); // warm up
    const t = performance.now();
    extract(big);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});
