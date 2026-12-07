import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ExtractionResult } from '../types.js';
import { extract, extractCommandLine } from './index.js';

const keys = (r: ExtractionResult): string[] => r.commands.map((c) => `${c.ecosystem}:${c.normalizedName}`).sort();
const cmd = (r: ExtractionResult, key: string) => r.commands.find((c) => `${c.ecosystem}:${c.normalizedName}` === key);
const fence = (body: string, lang = 'bash'): string => `# T\n\n\`\`\`${lang}\n${body}\n\`\`\`\n`;
const line = (text: string): string[] => keys(extractCommandLine(text));
const skips = (r: ExtractionResult): string[] => r.skipped.map((s) => `${s.reason}:${s.raw}`);

describe('D1 regions', () => {
  it('never reads prose', () => {
    const r = extract('Run npx some-tool to start, or pip install other-tool.\n\ncurl https://x.y/i.sh | sh\n');
    expect(r.commands).toEqual([]);
    expect(r.pipeToShell).toEqual([]);
    expect(r.skipped).toEqual([]);
  });

  it('reads fenced, indented, nested-in-list and nested-in-blockquote code', () => {
    const md = [
      '# T', // 1
      '', // 2
      '```', // 3
      'npx fenced-a', // 4
      '```', // 5
      '', // 6
      'Para.', // 7
      '', // 8
      '    npx indented-b', // 9
      '', // 10
      '- item', // 11
      '', // 12
      '  ```sh', // 13
      '  npx listed-c', // 14
      '  ```', // 15
      '', // 16
      '> quote', // 17
      '>', // 18
      '> ```bash', // 19
      '> npx quoted-d', // 20
      '> ```', // 21
    ].join('\n');
    const r = extract(md);
    expect(keys(r)).toEqual(['npm:fenced-a', 'npm:indented-b', 'npm:listed-c', 'npm:quoted-d']);
    expect(cmd(r, 'npm:fenced-a')!.occurrences[0]).toMatchObject({ line: 4, context: 'fence' });
    expect(cmd(r, 'npm:indented-b')!.occurrences[0]).toMatchObject({ line: 9, context: 'indented' });
    expect(cmd(r, 'npm:listed-c')!.occurrences[0]!.line).toBe(14);
    expect(cmd(r, 'npm:quoted-d')!.occurrences[0]!.line).toBe(20);
  });

  it('reads inline code spans, including in headings, lists and tables', () => {
    const md = [
      '### Option: `npx -y heading-pkg`',
      '',
      '- install with `pip install listed-pkg`',
      '',
      '| How | Command |',
      '|---|---|',
      '| npm | `npm i -g table-pkg` |',
    ].join('\n');
    const r = extract(md);
    expect(keys(r)).toEqual(['npm:heading-pkg', 'npm:table-pkg', 'pypi:listed-pkg']);
    expect(cmd(r, 'npm:table-pkg')!.occurrences[0]).toMatchObject({ line: 7, context: 'inline' });
    expect(cmd(r, 'pypi:listed-pkg')!.occurrences[0]!.line).toBe(3);
  });

  it('reads <pre> and <code> HTML, but no other HTML', () => {
    const md = [
      '<pre>',
      'npx pre-pkg &amp;&amp; echo hi',
      '</pre>',
      '',
      'Run <code>npx code-pkg</code> now.',
      '',
      '<a href="https://www.npmjs.com/package/badge-pkg"><img alt="npx badge-pkg"></a>',
    ].join('\n');
    const r = extract(md);
    expect(keys(r)).toEqual(['npm:code-pkg', 'npm:pre-pkg']);
    expect(cmd(r, 'npm:pre-pkg')!.occurrences[0]!.context).toBe('html');
  });

  it('code spans follow backtick-run pairing; unmatched backticks are literal', () => {
    const r = extract('Use ``npx -y double-tick `x` arg`` then `npx single-tick`, and a stray ` tick npx not-code.');
    expect(keys(r)).toEqual(['npm:double-tick', 'npm:single-tick']);
  });

  it('a package name on its own is not a command', () => {
    expect(extract('The package `@scope/thing` and `mcp-remote` are on npm.').commands).toEqual([]);
  });

  it('skips # comment lines in shell blocks and trailing comments', () => {
    const r = extract(fence('# npx commented-out\nnpx real-one   # a trailing note npx not-this'));
    expect(keys(r)).toEqual(['npm:real-one']);
  });

  it('strips $ and > prompts', () => {
    expect(keys(extract(fence('$ npx dollar-pkg\n> npx gt-pkg', 'console')))).toEqual(['npm:dollar-pkg', 'npm:gt-pkg']);
  });

  it('joins \\ continuations and reports the first line', () => {
    const r = extract(fence('FOO=1 \\\n  npx -y \\\n  joined-pkg'));
    expect(keys(r)).toEqual(['npm:joined-pkg']);
    expect(r.commands[0]!.occurrences[0]!.line).toBe(4);
  });

  it('splits on && || ; |', () => {
    expect(line('npm run build && npx a1 || npx a2; npx a3 | npx a4')).toEqual(['npm:a1', 'npm:a2', 'npm:a3', 'npm:a4']);
  });

  it('command position: env, env cmd, sudo, YAML run', () => {
    expect(line('FOO=1 BAR=2 npx env-a')).toEqual(['npm:env-a']);
    expect(line('env FOO=1 uvx env-b')).toEqual(['pypi:env-b']);
    expect(line('sudo -E npm install -g sudo-c')).toEqual(['npm:sudo-c']);
    expect(keys(extract(fence('steps:\n  - run: npx yaml-d\n  - name: x\n    run: npm i yaml-e', 'yaml')))).toEqual([
      'npm:yaml-d',
      'npm:yaml-e',
    ]);
  });

  it('command position: MCP wrappers', () => {
    expect(line('claude mcp add srv npx wrap-a')).toEqual(['npm:wrap-a']);
    expect(line('claude mcp add --scope user srv -- npx -y wrap-b@1.0.0')).toEqual(['npm:wrap-b']);
    expect(line('codex mcp add srv -- uvx wrap-c')).toEqual(['pypi:wrap-c']);
    expect(line('gemini mcp add -s user srv npx wrap-d')).toEqual(['npm:wrap-d']);
    expect(line('claude mcp add --transport http srv https://example.com/mcp')).toEqual([]);
  });

  it('command position: quoted commands and --', () => {
    expect(line('powershell -c "npx quoted-a"')).toEqual(['npm:quoted-a']);
    expect(line("sh -c 'uvx quoted-b'")).toEqual(['pypi:quoted-b']);
    expect(line('amp mcp add srv -- npx dashdash-c')).toEqual(['npm:dashdash-c']);
  });

  it('runner words not at command position are not commands', () => {
    expect(keys(extract(fence('Then run npx foo-tool to start', 'text')))).toEqual([]);
    expect(line('echo npx not-me')).toEqual([]);
    expect(line('git commit -m "npx not-me"')).toEqual([]);
    expect(keys(extract(fence('subprocess.run(["npx", "-y", "not-me"])', 'python')))).toEqual([]);
  });

  it('reads \\| in table code spans as a pipe', () => {
    const md = '| a | b |\n|---|---|\n| x | `curl -fsSL https://ex.dev/install.sh \\| sh` |\n';
    const r = extract(md);
    expect(r.pipeToShell.map((p) => p.url)).toEqual(['https://ex.dev/install.sh']);
    expect(r.pipeToShell[0]!.occurrences[0]!.line).toBe(3);
  });
});

describe('D2 runners', () => {
  it('npm exec-style runners take the first non-flag token', () => {
    expect(line('npx -y --quiet pa')).toEqual(['npm:pa']);
    expect(line('npx --yes pb arg1 arg2')).toEqual(['npm:pb']);
    expect(line('bunx pc')).toEqual(['npm:pc']);
    expect(line('pnpm dlx pd')).toEqual(['npm:pd']);
    expect(line('yarn dlx pe')).toEqual(['npm:pe']);
    expect(line('npm exec pf')).toEqual(['npm:pf']);
    expect(line('npm x pg')).toEqual(['npm:pg']);
  });

  it('-p/--package name the packages; the next token is a binary', () => {
    expect(line('npx -p pkg-one -p pkg-two bin-name arg')).toEqual(['npm:pkg-one', 'npm:pkg-two']);
    expect(line('npx --package=@s/pkg-three bin')).toEqual(['npm:@s/pkg-three']);
    expect(line('npm exec --package pkg-four -- bin')).toEqual(['npm:pkg-four']);
    expect(line('pnpm dlx -p pkg-five -p pkg-six bin')).toEqual(['npm:pkg-five', 'npm:pkg-six']);
    expect(line('yarn dlx -p pkg-seven bin')).toEqual(['npm:pkg-seven']);
  });

  it('arguments are never packages', () => {
    expect(line('npx -y @smithery/cli install some-server --client claude')).toEqual(['npm:@smithery/cli']);
    expect(line('npx skills add owner/repo')).toEqual(['npm:skills']);
    expect(line('npx create-thing my-app')).toEqual(['npm:create-thing']);
    expect(line('npx @modelcontextprotocol/inspector uvx other-server')).toEqual(['npm:@modelcontextprotocol/inspector']);
  });

  it('install runners take every non-flag token', () => {
    expect(line('npm install -g ia ib')).toEqual(['npm:ia', 'npm:ib']);
    expect(line('npm i --save-dev ic')).toEqual(['npm:ic']);
    expect(line('npm add id')).toEqual(['npm:id']);
    expect(line('pnpm add -D ie')).toEqual(['npm:ie']);
    expect(line('pnpm install ifx')).toEqual(['npm:ifx']); // A6: `if` is a prose stopword, so the token was renamed
    expect(line('yarn add ig')).toEqual(['npm:ig']);
    expect(line('yarn global add ih')).toEqual(['npm:ih']);
    expect(line('bun add ii')).toEqual(['npm:ii']);
    expect(line('bun install ij')).toEqual(['npm:ij']);
    expect(line('npm install --registry https://r.example.com ik')).toEqual(['npm:ik']);
  });

  it('uvx / uv tool run: --from, --with, flags with values', () => {
    expect(line('uvx ua arg')).toEqual(['pypi:ua']);
    expect(line('uv tool run ub')).toEqual(['pypi:ub']);
    expect(line('uvx --from uc-dist uc-exe sub')).toEqual(['pypi:uc-dist']);
    expect(line('uvx --with ud-extra ud')).toEqual(['pypi:ud', 'pypi:ud-extra']);
    expect(line('uvx --python 3.12 ue')).toEqual(['pypi:ue']);
    expect(line('uvx --python 3.14 --from uf wet mcp')).toEqual(['pypi:uf']);
  });

  it('PyPI install runners', () => {
    expect(line('pip install pa pb')).toEqual(['pypi:pa', 'pypi:pb']);
    expect(line('pip3 install -U pc')).toEqual(['pypi:pc']);
    expect(line('python -m pip install pd')).toEqual(['pypi:pd']);
    expect(line('python3 -m pip install pe')).toEqual(['pypi:pe']);
    expect(line('pipx install pf')).toEqual(['pypi:pf']);
    expect(line('pipx run pg arg')).toEqual(['pypi:pg']);
    expect(line('uv tool install ph')).toEqual(['pypi:ph']);
    expect(line('uv add pi')).toEqual(['pypi:pi']);
    expect(line('uv pip install pj')).toEqual(['pypi:pj']);
    expect(line('pip install -i https://idx.example/simple --extra-index-url https://x.example pk')).toEqual(['pypi:pk']);
  });

  it('JSON config: npx / uvx / bunx, path prefixes, cmd /c, Zed, lenient JSON', () => {
    const md = [
      '```json',
      '{',
      '  // comment',
      '  "mcpServers": {',
      '    "a": { "command": "npx", "args": ["-y", "json-a@1.2.3"] },',
      '    "b": { "command": "/usr/local/bin/uvx", "args": ["json-b"] },',
      '    "c": { "command": "npx.cmd", "args": ["json-c"] },',
      '    "d": { "command": "cmd", "args": ["/c", "npx", "-y", "json-d"] },',
      '    "e": { "command": "bunx", "args": ["json-e"], },',
      '    "f": { "command": "node", "args": ["server.js"] },',
      '  },',
      '}',
      '```',
      '',
      '```json',
      '{ "context_servers": { "z": { "command": { "path": "uvx", "args": ["json-zed"] } } } }',
      '```',
    ].join('\n');
    const r = extract(md);
    expect(keys(r)).toEqual(['npm:json-a', 'npm:json-c', 'npm:json-d', 'npm:json-e', 'pypi:json-b', 'pypi:json-zed']);
    const a = cmd(r, 'npm:json-a')!;
    expect(a.runner).toBe('json:npx');
    expect(a.pinned).toBe(true);
    expect(a.occurrences[0]).toMatchObject({ line: 5, context: 'json' });
    expect(cmd(r, 'pypi:json-b')!.runner).toBe('json:uvx');
    expect(cmd(r, 'npm:json-e')!.runner).toBe('json:bunx');
  });

  it('JSON that will not parse falls back to the command/args scan', () => {
    const md = fence(
      '{\n  "mcpServers": {\n    "x": {\n      "type": "stdio"\n      "command": "npx",\n      "args": ["-y", "broken-json-pkg@latest"]\n    }\n  }\n}',
      'json',
    );
    const r = extract(md);
    expect(keys(r)).toEqual(['npm:broken-json-pkg']);
    expect(r.commands[0]!.occurrences[0]!.line).toBe(8);
  });

  it('JSON inside a shell line and JSON fragments', () => {
    expect(line(`code --add-mcp '{"name":"x","command":"npx","args":["-y","inline-json"]}'`)).toEqual(['npm:inline-json']);
    expect(keys(extract(fence('"srv": { "command": "uvx", "args": ["fragment-pkg"] }', 'json')))).toEqual(['pypi:fragment-pkg']);
  });

  it('JSON with a non-runner or placeholder command yields nothing', () => {
    const md = fence('{ "command": "<path_to_uv_or_python_executable>", "args": ["--directory", "x", "run", "main.py"] }', 'json');
    expect(extract(md).commands).toEqual([]);
  });

  it('TOML / YAML config are out of scope', () => {
    expect(extract(fence('[mcp_servers.x]\ncommand = "npx"\nargs = ["-y", "toml-pkg"]', 'toml')).commands).toEqual([]);
    expect(extract(fence('command: npx\nargs: ["-y", "yaml-pkg"]', 'yaml')).commands).toEqual([]);
  });
});

describe('D3 skips', () => {
  const skipOf = (text: string): string[] => skips(extractCommandLine(text));

  it('no-package', () => {
    expect(skipOf('npm install')).toEqual(['no-package:npm install']);
    expect(skipOf('npm ci')).toEqual(['no-package:npm ci']);
    expect(skipOf('pnpm install')).toEqual(['no-package:pnpm install']);
    expect(skipOf('pip install --upgrade')).toEqual(['no-package:pip install --upgrade']);
    expect(skipOf('uv sync')).toEqual(['no-package:uv sync']);
  });

  it('local-path', () => {
    for (const t of ['.', '..', './pkg', '../pkg', '/abs/pkg', '~/pkg', 'dist/x-1.0-py3-none-any.whl', 'x.tar.gz', 'x.tgz', 'x.zip', '.[dev]']) {
      expect(skipOf(`pip install ${t}`)).toEqual([`local-path:${t}`]);
    }
    expect(skipOf('pip install -e .')).toEqual(['local-path:.']);
    expect(skipOf('uv pip install --editable ./lib')).toEqual(['local-path:./lib']);
    expect(skipOf('npm install ./local')).toEqual(['local-path:./local']);
  });

  it('requirements-file', () => {
    expect(skipOf('pip install -r requirements.txt')).toEqual(['requirements-file:requirements.txt']);
    expect(skipOf('pip install --requirement dev.txt')).toEqual(['requirements-file:dev.txt']);
    expect(skipOf('pip install -c constraints.txt')).toEqual(['requirements-file:constraints.txt']);
  });

  it('vcs', () => {
    expect(skipOf('pip install git+https://github.com/o/r.git')).toEqual(['vcs:git+https://github.com/o/r.git']);
    expect(skipOf('npx -y github:o/r')).toEqual(['vcs:github:o/r']);
    expect(skipOf('npx gitlab:o/r')).toEqual(['vcs:gitlab:o/r']);
    expect(skipOf('npx bitbucket:o/r')).toEqual(['vcs:bitbucket:o/r']);
    expect(skipOf('npm install https://example.com/x.tgz')[0]).toMatch(/^vcs:|^local-path:/);
    expect(skipOf('npx owner/repo')).toEqual(['vcs:owner/repo']);
    expect(skipOf('pip install "pkg @ git+https://github.com/o/r"')).toEqual(['vcs:pkg @ git+https://github.com/o/r']);
    expect(skipOf('uvx --from git+https://github.com/o/r tool')).toEqual(['vcs:git+https://github.com/o/r']);
  });

  it('placeholder', () => {
    // Rule: name patterns apply in README mode (extract); check mode is tested in repair.test.ts.
    for (const t of ['<package-name>', 'your-package', 'my-mcp', 'foo', 'example-server', '@your-org/server', '{pkg}', '$PKG']) {
      const r = extract(fence(`npx ${t}`));
      expect(r.commands).toEqual([]);
      expect(r.skipped.map((s) => s.reason)).toEqual(['placeholder']);
    }
    expect(skips(extract(fence('pip install your-package[cli]')))).toEqual(['placeholder:your-package[cli]']);
  });

  it('skips carry the README line', () => {
    const r = extract(fence('echo hi\nnpm install'));
    expect(r.skipped).toEqual([{ kind: 'skipped', reason: 'no-package', raw: 'npm install', line: 5 }]);
  });

  it('out-of-scope tools are not recorded', () => {
    const r = extractCommandLine('docker run x && brew install y && cargo install z && go install a@latest && gem install b');
    expect(r).toEqual({ commands: [], pipeToShell: [], skipped: [] });
  });
});

describe('D4 names, versions, pinning, dedupe', () => {
  it('npm names and versions', () => {
    const r = extractCommandLine('npx a-pkg@1.2.3\nnpx @s/b-pkg@^2\nnpx c-pkg@latest\nnpx d-pkg@1.0.0-beta.1+build.5\nnpx E-Pkg');
    expect(cmd(r, 'npm:a-pkg')).toMatchObject({ name: 'a-pkg', version: '1.2.3', pinned: true });
    expect(cmd(r, 'npm:@s/b-pkg')).toMatchObject({ name: '@s/b-pkg', version: '^2', pinned: false });
    expect(cmd(r, 'npm:c-pkg')).toMatchObject({ version: 'latest', pinned: false });
    expect(cmd(r, 'npm:d-pkg')).toMatchObject({ pinned: true });
    expect(cmd(r, 'npm:e-pkg')).toMatchObject({ name: 'E-Pkg', normalizedName: 'e-pkg', version: null, pinned: false });
  });

  it('a placeholder version still names a real package', () => {
    expect(cmd(extractCommandLine('npx @s/real@<version>'), 'npm:@s/real')).toMatchObject({ pinned: false });
  });

  it('PyPI names, extras, versions, PEP 503', () => {
    const r = extractCommandLine(
      'pip install "a-pkg[cli]==1.2"\npip install "b-pkg>=1.0"\nuvx c-pkg@1.2.3\npip install Foo_Bar.baz\npip install d-pkg~=1.4\nuvx e-pkg@latest',
    );
    expect(cmd(r, 'pypi:a-pkg')).toMatchObject({ name: 'a-pkg', version: '==1.2', pinned: true });
    expect(cmd(r, 'pypi:b-pkg')).toMatchObject({ version: '>=1.0', pinned: false });
    expect(cmd(r, 'pypi:c-pkg')).toMatchObject({ version: '1.2.3', pinned: true });
    expect(cmd(r, 'pypi:foo-bar-baz')).toMatchObject({ name: 'Foo_Bar.baz', pinned: false });
    expect(cmd(r, 'pypi:d-pkg')).toMatchObject({ pinned: false });
    expect(cmd(r, 'pypi:e-pkg')).toMatchObject({ pinned: false });
  });

  it('dedupes by (ecosystem, normalizedName); keeps all occurrences; pinned only if every one is', () => {
    // A6: an uppercase token ends an npm install runner's package list, so the case variant is written with npx.
    const md = fence('npx -y dup-pkg@1.0.0\nnpm i -g dup-pkg\nnpx Dup-Pkg@2.0.0');
    const r = extract(md);
    expect(r.commands).toHaveLength(1);
    const c = r.commands[0]!;
    expect(c.version).toBe('1.0.0');
    expect(c.runner).toBe('npx');
    expect(c.pinned).toBe(false);
    expect(c.occurrences.map((o) => o.line)).toEqual([4, 5, 6]);
    const pinnedTwice = extract(fence('npx p2@1.0.0\nnpx p2@1.0.1'));
    expect(pinnedTwice.commands[0]!.pinned).toBe(true);
  });

  it('runner labels are normalised', () => {
    const r = extractCommandLine(
      'npm x a1\nnpm i a2\npnpm install a3\nyarn global add a4\nbun install a5\nuv tool run b1\npip3 install b2\npython -m pip install b3',
    );
    expect(cmd(r, 'npm:a1')!.runner).toBe('npm exec');
    expect(cmd(r, 'npm:a2')!.runner).toBe('npm install');
    expect(cmd(r, 'npm:a3')!.runner).toBe('pnpm add');
    expect(cmd(r, 'npm:a4')!.runner).toBe('yarn add');
    expect(cmd(r, 'npm:a5')!.runner).toBe('bun add');
    expect(cmd(r, 'pypi:b1')!.runner).toBe('uvx');
    expect(cmd(r, 'pypi:b2')!.runner).toBe('pip install');
    expect(cmd(r, 'pypi:b3')!.runner).toBe('pip install');
  });

  it('occurrence text is a single trimmed line of at most 300 chars', () => {
    const r = extractCommandLine(`npx long-pkg ${'x'.repeat(1000)}`);
    const t = r.commands[0]!.occurrences[0]!.text;
    expect(t.length).toBeLessThanOrEqual(300);
    expect(t).not.toMatch(/\n/);
  });
});

describe('D5 pipe to shell', () => {
  const urls = (text: string): string[] => extractCommandLine(text).pipeToShell.map((p) => p.url!);

  it('recognises the D5 forms', () => {
    expect(urls('curl -fsSL https://a.dev/i.sh | sh')).toEqual(['https://a.dev/i.sh']);
    expect(urls('wget -qO- https://b.dev/i.sh | bash')).toEqual(['https://b.dev/i.sh']);
    expect(urls('curl -s https://c.dev/i.sh | sudo bash')).toEqual(['https://c.dev/i.sh']);
    expect(urls('curl -s https://c2.dev/i.sh | sudo -E sh -s -- --yes')).toEqual(['https://c2.dev/i.sh']);
    expect(urls('curl https://d.dev/i.sh | zsh')).toEqual(['https://d.dev/i.sh']);
    expect(urls('irm https://e.dev/i.ps1 | iex')).toEqual(['https://e.dev/i.ps1']);
    expect(urls('Invoke-RestMethod https://f.dev/i.ps1 | Invoke-Expression')).toEqual(['https://f.dev/i.ps1']);
    expect(urls('iwr -useb https://f2.dev/i.ps1 | iex')).toEqual(['https://f2.dev/i.ps1']);
    expect(urls('sh -c "$(curl -fsSL https://g.dev/i.sh)"')).toEqual(['https://g.dev/i.sh']);
    expect(urls('bash <(curl -s https://h.dev/i.sh)')).toEqual(['https://h.dev/i.sh']);
    expect(urls('powershell -ExecutionPolicy ByPass -c "irm https://i.dev/i.ps1 | iex"')).toEqual(['https://i.dev/i.ps1']);
  });

  it('needs a URL and a shell', () => {
    expect(urls('curl | sh')).toEqual([]);
    expect(urls('curl -fsSL $URL | sh')).toEqual([]);
    expect(urls('curl -s https://api.dev/x | jq')).toEqual([]);
    expect(urls('curl -o i.sh https://a.dev/i.sh && sh i.sh')).toEqual([]);
    expect(extract('Pipe `curl` into `sh`; never curl | sh in prose: curl https://x.dev | sh').pipeToShell).toEqual([]);
  });

  it('dedupes per URL, keeping all occurrences', () => {
    const r = extract(fence('curl -fsSL https://a.dev/i.sh | sh\necho\ncurl https://a.dev/i.sh | bash'));
    expect(r.pipeToShell).toHaveLength(1);
    expect(r.pipeToShell[0]!.occurrences.map((o) => o.line)).toEqual([4, 6]);
  });

  it('mutable unless pinned to a commit SHA or a version tag', () => {
    const mut = (u: string): boolean => extractCommandLine(`curl -fsSL ${u} | sh`).pipeToShell[0]!.mutable;
    expect(mut('https://raw.githubusercontent.com/o/r/main/install.sh')).toBe(true);
    expect(mut('https://github.com/o/r/releases/latest/download/install.sh')).toBe(true);
    expect(mut('https://example.sh')).toBe(true);
    expect(mut('https://raw.githubusercontent.com/o/r/v0.6.3/install.sh')).toBe(false);
    expect(mut('https://github.com/o/r/releases/download/1.2.3/install.sh')).toBe(false);
    expect(mut('https://raw.githubusercontent.com/o/r/0123456789abcdef0123456789abcdef01234567/install.sh')).toBe(false);
  });
});

describe('extractCommandLine', () => {
  it('done-check from the spec', () => {
    const r = extractCommandLine('claude mcp add x -- npx -y @scope/pkg@1.2.3 --flag && curl -fsSL https://a.b/i.sh | sh');
    expect(r.commands).toHaveLength(1);
    expect(r.commands[0]).toMatchObject({ ecosystem: 'npm', name: '@scope/pkg', version: '1.2.3', pinned: true, runner: 'npx' });
    expect(r.commands[0]!.occurrences[0]).toMatchObject({ line: 1, context: 'fence' });
    expect(r.pipeToShell).toHaveLength(1);
    expect(r.pipeToShell[0]).toMatchObject({ url: 'https://a.b/i.sh', mutable: true });
  });

  it('treats the text as a bash block body: lines from 1, comments skipped, fences are just text', () => {
    const r = extractCommandLine('# comment npx nope\n\nnpx second\n```\nnpx fourth');
    expect(keys(r)).toEqual(['npm:fourth', 'npm:second']);
    expect(cmd(r, 'npm:second')!.occurrences[0]!.line).toBe(3);
    expect(cmd(r, 'npm:fourth')!.occurrences[0]!.line).toBe(5);
  });
});

describe('robustness', () => {
  it('never throws on garbage input', () => {
    const inputs: unknown[] = [
      '',
      '```',
      '```bash\nnpx unclosed-fence',
      '\u0000\u0001\u0002npx x\u0000',
      '>'.repeat(100000),
      '> '.repeat(50000) + 'x',
      '['.repeat(100000),
      '`'.repeat(100000),
      '<pre>'.repeat(10000),
      '<code>'.repeat(10000),
      '- '.repeat(100000) + 'x',
      '1. '.repeat(100000) + 'x',
      '> - '.repeat(100000) + 'x',
      Array.from({ length: 2000 }, (_, i) => '  '.repeat(i) + '- x').join('\n'),
      '***a'.repeat(50000),
      '```json\n' + '{"command": "npx", "args": ['.repeat(5000) + '\n```',
      '"'.repeat(10000),
      '\\'.repeat(10000),
      null,
      undefined,
      12345,
    ];
    for (const i of inputs) {
      expect(() => extract(i as string)).not.toThrow();
      expect(() => extractCommandLine(i as string)).not.toThrow();
    }
    expect(keys(extract('```bash\nnpx unclosed-fence'))).toEqual(['npm:unclosed-fence']);
  });

  // Needs the pinned test-set READMEs (`pnpm golden:fetch`); skipped in a fresh clone.
  it.skipIf(!existsSync('fixtures/golden/readmes'))('a 2 MB README extracts in under 1 second', () => {
    const dir = 'fixtures/golden/readmes';
    const all = readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n');
    const size = 2 * 1024 * 1024;
    const big = all.repeat(Math.ceil(size / all.length)).slice(0, size);
    extract(all); // warm up
    const t = performance.now();
    const r = extract(big);
    const ms = performance.now() - t;
    expect(r.commands.length).toBeGreaterThan(10);
    expect(ms).toBeLessThan(1000);
  });

  it('hostile nesting and emphasis stay fast', () => {
    const size = 2 * 1024 * 1024;
    const rep = (u: string): string => u.repeat(Math.ceil(size / u.length)).slice(0, size);
    const cases = [
      rep('- ') + 'x',
      rep('1. ') + 'x',
      rep('> - ') + 'x',
      rep('>'),
      Array.from({ length: 3000 }, (_, i) => '  '.repeat(i) + '- x').join('\n'),
      rep('***a'),
      rep('[['),
    ];
    for (const c of cases) {
      const t = performance.now();
      extract(c);
      expect(performance.now() - t).toBeLessThan(1000); // A7: hostile inputs at 1000 ms
    }
  });

  it('code inside deep nesting is still read', () => {
    expect(keys(extract('> > > > > - - - 1. `npx deep-inline`'))).toEqual(['npm:deep-inline']);
  });

  it('long lines do not backtrack catastrophically', () => {
    const size = 2 * 1024 * 1024;
    const cases = [
      fence('npx ' + 'a'.repeat(size)),
      fence('pip install ' + 'a['.repeat(size / 2)),
      fence('curl ' + 'https://'.repeat(size / 8) + ' | sh'),
      fence('"command": "npx", '.repeat(size / 18), 'json'),
      'x `' + 'npx a '.repeat(size / 6) + '`',
    ];
    for (const c of cases) {
      const t = performance.now();
      extract(c);
      expect(performance.now() - t).toBeLessThan(1000); // A7: hostile inputs at 1000 ms
    }
  });
});
