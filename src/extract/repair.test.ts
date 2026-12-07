// Repair pass (specs/REPAIRS.md A1–A13, L1, L2): builder tests for the extract slice.
import { describe, expect, it } from 'vitest';
import type { ExtractionResult } from '../types.js';
import { extract, extractCommandLine } from './index.js';
import { blankComments, extremeListDensity, longListParagraph, needsFallback, walkFencesOnly, type Region } from './markdown.js';
import { isPlaceholder } from './placeholders.js';

const keys = (r: ExtractionResult): string[] => r.commands.map((c) => `${c.ecosystem}:${c.normalizedName}`).sort();
const line = (text: string): string[] => keys(extractCommandLine(text));
const skips = (text: string): string[] => extractCommandLine(text).skipped.map((s) => `${s.reason}:${s.raw}`);
const fence = (body: string, lang = 'bash'): string => `# T\n\n\`\`\`${lang}\n${body}\n\`\`\`\n`;
/** README mode: the command inside a bash fence. */
const md = (text: string): string[] => keys(extract(fence(text)));
const mdSkips = (text: string): string[] => extract(fence(text)).skipped.map((s) => `${s.reason}:${s.raw}`);

describe('A1 HTML comments', () => {
  it('blankComments keeps length and newlines', () => {
    const s = 'a <!-- b\nc --> d <!-- open';
    const b = blankComments(s);
    expect(b.length).toBe(s.length);
    expect(b.split('\n').length).toBe(2);
    expect(b).toBe('a' + ' '.repeat(7) + '\n' + ' '.repeat(6) + 'd <!-- open');
  });
  it('code inside a comment is not read; line numbers after it are unchanged', () => {
    const md = '<!--\n```bash\nnpx in-comment\n```\n-->\n\n```bash\nnpx after-comment\n```\n';
    const r = extract(md);
    expect(keys(r)).toEqual(['npm:after-comment']);
    expect(r.commands[0]!.occurrences[0]!.line).toBe(8);
  });
  it('an inline comment hides only what is inside it', () => {
    const r = extract('para\n\nText <!-- `npx hid` --> and `npx shown` here\n');
    expect(keys(r)).toEqual(['npm:shown']);
    expect(r.commands[0]!.occurrences[0]!.line).toBe(3);
  });
  it('a comment marker inside a fenced block is code, not a comment', () => {
    expect(keys(extract(fence('<!-- x -->\nnpx in-fence', 'html')))).toEqual(['npm:in-fence']);
  });
});

describe('A2 npm protocol specs', () => {
  it('vcs and local specs after a name are skipped with the whole token', () => {
    expect(skips('npm install mylib@github:owner/repo')).toEqual(['vcs:mylib@github:owner/repo']);
    expect(skips('npm i a@gitlab:o/r b@bitbucket:o/r c@gist:abc d@git:x e@git+ssh://x f@http://h/x')).toEqual([
      'vcs:a@gitlab:o/r', 'vcs:b@bitbucket:o/r', 'vcs:c@gist:abc', 'vcs:d@git:x', 'vcs:e@git+ssh://x', 'vcs:f@http://h/x',
    ]);
    expect(skips('npm install mylib@https://h.example/x.tgz')).toEqual(['vcs:mylib@https://h.example/x.tgz']);
    expect(skips('npm install mylib@file:../mylib')).toEqual(['local-path:mylib@file:../mylib']);
    expect(skips('pnpm add mylib@link:../x')).toEqual(['local-path:mylib@link:../x']);
    expect(skips('pnpm add @s/mylib@workspace:*')).toEqual(['local-path:@s/mylib@workspace:*']);
  });
  it('an npm alias is the real package and version', () => {
    const r = extractCommandLine('npm i react17@npm:react@17.0.2');
    expect(r.commands.map((c) => [c.name, c.version, c.pinned])).toEqual([['react', '17.0.2', true]]);
    expect(extractCommandLine('npx x@npm:@s/p@^1').commands.map((c) => [c.name, c.version])).toEqual([['@s/p', '^1']]);
  });
});

describe('A3 / L1 placeholders', () => {
  it('the normalised form (`_` read as `-`) is checked too', () => {
    for (const p of ['your_package', 'YOUR_PACKAGE_NAME', 'package_name', 'some_server', 'my_mcp', 'example_tool', 'thing_placeholder'])
      expect(isPlaceholder(p), p).toBe(true);
    for (const p of ['mcp_remote', 'foo_bar', 'name_server', 'snake_case']) expect(isPlaceholder(p), p).toBe(false);
  });
  it('placeholder scopes', () => {
    for (const p of ['@some/x', '@org/x', '@scope/pkg', '@foo/x', '@user/x', '@username/x', '@company/x', '@yourorg/x', '@myorg/x', '@YourOrg/x', '@your_org/x', '@my-team/x', '@example-co/x'])
      expect(isPlaceholder(p), p).toBe(true);
    for (const p of ['@modelcontextprotocol/inspector', '@smithery/cli', '@users/x', '@organization/x', '@someone/x'])
      expect(isPlaceholder(p), p).toBe(false);
  });
});

describe('A4 value-taking flags', () => {
  it('pip and npm flag values are not packages', () => {
    expect(line('pip install --cert ca.pem --trusted-host h.example --find-links ./w -f ./w2 --target t --prefix p --root r --src s --python-version 3.12 --platform linux --implementation cp --abi none --only-binary :all: --no-binary :none: --upgrade-strategy eager --progress-bar off --config-settings k=v -C k=v --extra-index-url https://x realpkg')).toEqual(['pypi:realpkg']);
    expect(line('npm install --registry https://r --tag next --omit dev --include peer --install-strategy shallow --workspace w -w w2 --prefix p realpkg')).toEqual(['npm:realpkg']);
  });
});

describe('A5 escaped backticks', () => {
  it('an escaped backtick does not open a span; an escaped backslash does not escape it', () => {
    expect(keys(extract('Use \\`npx a\\` and `npx real-b` and \\\\`npx real-c`\n'))).toEqual(['npm:real-b', 'npm:real-c']);
  });
});

describe('A6 / L2 prose after install runners (README mode)', () => {
  it('stops at dashes, stopwords, runner heads and invalid names', () => {
    expect(md('npm i -g realcli — the CLI')).toEqual(['npm:realcli']);
    expect(md('npm i -g realcli – the CLI')).toEqual(['npm:realcli']);
    expect(md('npm install realcli and then run it')).toEqual(['npm:realcli']);
    expect(md('pip install requests httpx --> done')).toEqual(['pypi:httpx', 'pypi:requests']);
    expect(md('pip install requests // comment words')).toEqual(['pypi:requests']);
    expect(md('pip install requests then python app.py')).toEqual(['pypi:requests']);
    expect(md('npm install -g realcli, then use it')).toEqual([]);
    expect(md('npm install realcli Then more')).toEqual(['npm:realcli']);
    expect(md('pip install realpkg e.g. other')).toEqual(['pypi:realpkg']);
  });
  it('npm: an uppercase token ends the list; PyPI keeps mixed-case names', () => {
    expect(md('npm install realcli Then')).toEqual(['npm:realcli']);
    expect(md('npm i -g @Scope/pkg')).toEqual([]);
    expect(md('pip install Foo_Bar')).toEqual(['pypi:foo-bar']);
  });
  it('skips are still classified before the stop rule', () => {
    expect(mdSkips('pip install "foo-bar[cli]>=1" ./a.whl -r r.txt git+https://x/y')).toEqual([
      'requirements-file:r.txt', 'local-path:./a.whl', 'vcs:git+https://x/y',
    ]);
    expect(md('pip install "foo-bar[cli]>=1" ./a.whl -r r.txt git+https://x/y')).toEqual(['pypi:foo-bar']);
  });
  it('exec runners are unchanged (first token only, case kept)', () => {
    expect(md('npx E-Pkg and more')).toEqual(['npm:e-pkg']);
  });
});

describe('A13 check mode (extractCommandLine): the user typed a concrete command', () => {
  it('only templated-character placeholders are skipped', () => {
    expect(line('pip install your_package')).toEqual(['pypi:your-package']);
    expect(line('npx my-mcp')).toEqual(['npm:my-mcp']);
    expect(line('npx @scope/pkg@1.2.3')).toEqual(['npm:@scope/pkg']);
    expect(line('npx foo')).toEqual(['npm:foo']);
    expect(line('npx <your-pkg>')).toEqual([]);
    expect(skips('npx <your-pkg>')).toEqual(['placeholder:<your-pkg>']);
    expect(skips('pip install {pkg} $PKG')).toEqual(['placeholder:{pkg}', 'placeholder:$PKG']);
  });
  it('JSON config in a checked snippet is check mode too', () => {
    expect(line('{"command": "npx", "args": ["-y", "your-server"]}')).toEqual(['npm:your-server']);
  });
  it('install lists stop only at runner heads and comment/dash marks; every other token is looked up', () => {
    expect(line('npm install CSSselect')).toEqual(['npm:cssselect']);
    expect(extractCommandLine('npm install CSSselect').commands[0]!.name).toBe('CSSselect');
    expect(line('pip install run')).toEqual(['pypi:run']);
    expect(line('npm install a-pkg and b-pkg')).toEqual(['npm:a-pkg', 'npm:and', 'npm:b-pkg']);
    expect(line('npm install a-pkg, b-pkg')).toEqual(['npm:b-pkg']);
    expect(line('npm i -g realcli — the CLI')).toEqual(['npm:realcli']);
    expect(line('pip install requests // more')).toEqual(['pypi:requests']);
    expect(line('pip install requests --> more')).toEqual(['pypi:requests']);
    expect(line('pip install requests python app.py')).toEqual(['pypi:requests']);
  });
  it('README mode keeps the full rule for the same text', () => {
    expect(md('pip install your_package')).toEqual([]);
    expect(md('npx my-mcp')).toEqual([]);
    expect(md('npx @scope/pkg@1.2.3')).toEqual([]);
    expect(md('npm install CSSselect')).toEqual([]);
  });
});

describe('A7 extreme list density', () => {
  it('is detected only far beyond real READMEs', () => {
    expect(extremeListDensity('- x\n'.repeat(1000))).toBe(false);
    expect(extremeListDensity('- x\n'.repeat(100_001))).toBe(true);
  });
  it('the fallback reads fences and inline code with their lines and skips comments', () => {
    const md = ['- `npx inline-a`', '', '<!--', '```bash', 'npx hidden', '```', '-->', '- item', '  ```bash', '  npx fenced-b', '  ```', 'tail `npx inline-c`'].join('\n');
    const out: Region[] = [];
    walkFencesOnly(md, (r) => out.push(r));
    expect(out.map((r) => [r.kind, r.text.trim(), r.line])).toEqual([
      ['inline', 'npx inline-a', 1],
      ['block', 'npx fenced-b', 10],
      ['inline', 'npx inline-c', 12],
    ]);
  });
  it('large or long-list-paragraph READMEs take the fallback; golden-sized ones do not', () => {
    expect(needsFallback('x'.repeat(1_000_001))).toBe(true);
    expect(needsFallback('x\n'.repeat(20_001))).toBe(true);
    expect(needsFallback('x\n'.repeat(19_000))).toBe(false);
    expect(longListParagraph('- x\n' + 'plain words\n'.repeat(600))).toBe(true);
    expect(longListParagraph('- x\n\n' + '  plain words\n'.repeat(600))).toBe(true);
    expect(longListParagraph('> - x\n' + '> plain words\n'.repeat(600))).toBe(true);
    expect(longListParagraph('- x\n' + 'plain words\n'.repeat(400))).toBe(false);
    expect(longListParagraph('- x\n\n' + 'plain words\n'.repeat(600))).toBe(false);
    expect(longListParagraph('- x\n'.repeat(5000))).toBe(false);
  });
  it('a long lazy-continuation list item extracts in under 1 second', () => {
    const t = performance.now();
    const r = extract('- x\n' + 'plain words\n'.repeat(16000) + '\n```bash\nnpx lazy-a\n```\n');
    expect(performance.now() - t).toBeLessThan(1000);
    expect(keys(r)).toEqual(['npm:lazy-a']);
  });
  it('many list-item paragraphs just under the limit extract in under 1 second', () => {
    const t = performance.now();
    extract(('- x\n' + 'plain words\n'.repeat(499) + '\n').repeat(39));
    expect(performance.now() - t).toBeLessThan(1000);
  });
  it('an install line with 32k packages extracts in under 1 second (clip once per line)', () => {
    const t = performance.now();
    const r = extractCommandLine('pip install ' + 'abc '.repeat(32000));
    const t2 = performance.now();
    extract(fence('npm i ' + 'abc '.repeat(32000)));
    expect(performance.now() - t2).toBeLessThan(1000);
    expect(t2 - t).toBeLessThan(1000);
    expect(r.commands).toHaveLength(1);
    expect(r.commands[0]!.occurrences).toHaveLength(1);
  });
  it('a dense README still yields its commands quickly', () => {
    const md = '- x\n'.repeat(120_000) + '\n```bash\nnpx dense-a\n```\n\nRun `pip install dense-b`.\n';
    const t = performance.now();
    expect(keys(extract(md))).toEqual(['npm:dense-a', 'pypi:dense-b']);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});

describe('A8 curl / wget URL', () => {
  const urls = (t: string): string[] => extractCommandLine(t).pipeToShell.map((p) => p.url!);
  it('values of header/referer/agent/proxy/data/user/output/cookie options are skipped', () => {
    expect(urls('curl -H "X: https://h.example" -A "https://ua" https://real.example/i.sh | bash')).toEqual(['https://real.example/i.sh']);
    expect(urls('curl --header=https://h.example https://r2.example | sh')).toEqual(['https://r2.example']);
    expect(urls('curl -fsSLo out https://r3.example/x.sh | sh')).toEqual(['https://r3.example/x.sh']);
    expect(urls('curl -x http://proxy:8080 -e https://ref -u a:b -d https://d -b https://c https://r4.example | sh')).toEqual(['https://r4.example']);
    expect(urls('wget -qO- https://w.example/i.sh | sh')).toEqual(['https://w.example/i.sh']);
    expect(urls('curl -H "X: https://only-header.example" | sh')).toEqual([]);
  });
});

describe('A10 JSON fallback window', () => {
  it('args of a later object are not read for a command without args', () => {
    expect(keys(extract(fence('{ "a": {"command": "npx"}, "b": {"args": ["leak-a"]} ,,, garbage', 'json')))).toEqual([]);
    expect(keys(extract(fence('{ "a": {"command": "npx", "env": {"X": "}"}, "args": ["ok-a"]} ,,, garbage', 'json')))).toEqual(['npm:ok-a']);
    expect(keys(extract(fence('{ "a": {"command": {"path": "uvx", "args": ["zed-a"]}} ,,, garbage', 'json')))).toEqual(['pypi:zed-a']);
  });
});

describe('A11 no-package raw', () => {
  it('is the runner segment only', () => {
    expect(skips('npm install && pip install -e ./x')).toEqual(['no-package:npm install', 'local-path:./x']);
    expect(skips('cd app; sudo pnpm install --frozen-lockfile')).toEqual(['no-package:pnpm install --frozen-lockfile']);
  });
});

describe('D2: --from names the package wherever it appears', () => {
  it('uv tool install <exe> --from git+… → vcs skip, the executable is not a package', () => {
    const r = extract('```bash\nuv tool install learn-faster --from git+https://github.com/o/r\n```');
    expect(r.commands.map((c) => c.name)).toEqual([]);
    expect(r.skipped.map((s) => s.reason)).toContain('vcs');
  });
  it('uv tool install <exe> --from <pypi spec> → the spec is the package', () => {
    const r = extract('```bash\nuv tool install learn --from learn-kit==1.2.0\n```');
    expect(r.commands.map((c) => `${c.name}@${c.version}`)).toEqual(['learn-kit@==1.2.0']);
  });
});
