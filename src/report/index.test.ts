import { describe, expect, it } from 'vitest';
import type { Grade } from '../types.js';
import { command, finding, listReport, repo, sampleCheck, sampleReport } from './fixtures.test-helpers.js';
import { renderBadge, renderBadgeEndpoint, renderCheck, renderJson, renderMarkdown, renderTerminal } from './index.js';

const ESC = '\x1b';

describe('renderTerminal', () => {
  it('matches the snapshot (no colour)', () => {
    expect(renderTerminal(sampleReport(), { color: false })).toMatchSnapshot();
  });

  it('verbose also lists repos with no findings', () => {
    const out = renderTerminal(sampleReport(), { color: false, verbose: true });
    expect(out).toMatchSnapshot();
    expect(out).toContain('A  acme/clean-mcp');
    expect(out).toContain('N/A  acme/empty-repo');
  });

  it('has the header, hides zero rows, orders repos F, D, C, B and formats finding lines', () => {
    const out = renderTerminal(sampleReport(), { color: false });
    expect(out).toContain('Source:   punkpeye/awesome-mcp-servers');
    expect(out).toContain('Audited:  2026-12-07');
    expect(out).toContain('Repos:    6 audited of 8 linked');
    expect(out).toContain('Grade:    D');
    expect(out).toMatch(/CLAIMABLE\s+critical\s+1/);
    expect(out).toMatch(/UNPINNED\s+low\s+2/);
    expect(out).not.toMatch(/DEPRECATED\s+medium/);
    expect(out).not.toContain('acme/clean-mcp');
    expect(out).not.toContain('acme/empty-repo');
    const order = ['F  acme/ghost-mcp', 'D  acme/odd-mcp', 'C  acme/curl-mcp', 'B  acme/lazy-mcp'].map((s) => out.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(out).toContain(
      'CLAIMABLE  npm:ghost-mcp  npm has no package named ghost-mcp and the name can be registered by anyone.  (L12, L40)',
    );
    expect(out).toContain('UNREGISTERED  pypi:odd_mcp  PyPI has no project named odd_mcp.  (L5)');
    // Repo-level / pipe findings: no ecosystem:package segment.
    expect(out).toContain('PIPE_TO_SHELL  Pipes https://example.sh | sh (mutable URL).  (L7)');
  });

  it('uses ANSI colour only when asked', () => {
    expect(renderTerminal(sampleReport(), { color: false })).not.toContain(ESC);
    expect(renderTerminal(sampleReport(), { color: true })).toContain(ESC);
  });

  it('prints the token footer only when no token was used', () => {
    expect(renderTerminal(sampleReport(), { color: false })).toContain('GITHUB_TOKEN');
    expect(renderTerminal(sampleReport(), { color: false, tokenUsed: false })).toContain('GITHUB_TOKEN');
    expect(renderTerminal(sampleReport(), { color: false, tokenUsed: true })).not.toContain('GITHUB_TOKEN');
    // Inferred from repo facts when not told: a known canonical name means a token was used.
    const withToken = listReport([{ ...repo('a', 'b', 'A', []), repo: { ...repo('a', 'b', 'A', []).repo, canonical: { owner: 'a', name: 'b' } } }], 'A');
    expect(renderTerminal(withToken, { color: false })).not.toContain('GITHUB_TOKEN');
  });

  it('says so when there are no findings', () => {
    const out = renderTerminal(listReport([repo('a', 'b', 'A', [command('b', [])])], 'A'), { color: false, tokenUsed: true });
    expect(out).toContain('No findings.');
    expect(out).not.toContain('Repos with findings');
  });

  it('strips control characters from README-derived text', () => {
    const r = listReport([repo('a', 'b', 'F', [command('x', [finding('CLAIMABLE', { package: `x${ESC}[31m`, message: 'bad\nline' })])])], 'F');
    const out = renderTerminal(r, { color: false });
    expect(out).not.toContain(ESC);
    expect(out).toContain('bad line');
  });
});

describe('renderCheck', () => {
  it('matches the snapshot (no colour)', () => {
    expect(renderCheck(sampleCheck(), { color: false })).toMatchSnapshot();
  });

  it('lists the findings in the same line format', () => {
    const out = renderCheck(sampleCheck(), { color: false });
    expect(out).toContain('Command:  npx -y x && curl https://example.sh | sh');
    expect(out).toContain('UNPINNED  npm:x  x is not pinned to an exact version.  (L1)');
    expect(out).toContain('PIPE_TO_SHELL  Pipes https://example.sh to a shell (mutable URL).  (L1)');
    expect(out).toContain('[placeholder]  your-package');
    expect(out).not.toContain(ESC);
    expect(renderCheck(sampleCheck(), { color: true })).toContain(ESC);
  });

  it('says when nothing was found', () => {
    const out = renderCheck({ input: 'echo hi', commands: [], pipeToShell: [], skipped: [], findings: [] }, { color: false });
    expect(out).toContain('No findings.');
    expect(out).toContain('No registry command or pipe-to-shell found');
  });
});

describe('renderJson', () => {
  it('is 2-space indented with a trailing newline and round-trips', () => {
    const report = sampleReport();
    const out = renderJson(report);
    expect(out.endsWith('}\n')).toBe(true);
    expect(out.split('\n')[1]).toMatch(/^ {2}"schemaVersion": 1,$/);
    expect(JSON.parse(out)).toEqual(report);
    expect(Object.keys(JSON.parse(out))).toEqual(Object.keys(report));
  });

  it('matches the snapshot', () => {
    expect(renderJson(sampleReport())).toMatchSnapshot();
  });
});

describe('renderMarkdown', () => {
  it('matches the snapshot', () => {
    expect(renderMarkdown(sampleReport())).toMatchSnapshot();
  });

  it('has a title, summary table, list grade and per-repo tables with escaped pipes', () => {
    const out = renderMarkdown(sampleReport());
    expect(out.startsWith('# copypaste-audit report\n')).toBe(true);
    expect(out).toContain('| List grade | D |');
    expect(out).toContain('| Repos linked | 8 |');
    expect(out).toContain('### F · acme/ghost-mcp');
    expect(out).toContain('| PIPE_TO_SHELL | medium |  | Pipes https://example.sh \\| sh (mutable URL). | L7 |');
    // Every per-repo finding row has the same number of unescaped cell separators as its header.
    const rows = out.split('\n').filter((l) => /^\| [A-Z_]+ \| [a-z]+ \| [^|]*\| /.test(l) && /\| (L\d+(, L\d+)*)? \|$/.test(l));
    expect(rows).toHaveLength(5);
    for (const line of rows) {
      expect(line.replace(/\\\|/g, '').split('|').length).toBe(7);
    }
  });
});

// ───────────────────────────── badge ─────────────────────────────

/** Minimal XML well-formedness check (no XML parser is installed): balanced tags, quoted attributes, escaped text. */
function assertWellFormedXml(xml: string): { root: string; attrs: Record<string, string>; texts: string[] } {
  const stack: string[] = [];
  const texts: string[] = [];
  let root = '';
  let rootAttrs: Record<string, string> = {};
  let i = 0;
  const src = xml.trim();
  const checkText = (t: string) => {
    if (t.includes('<')) throw new Error(`bare < in text: ${t}`);
    const bad = t.match(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/);
    if (bad) throw new Error(`bare & in: ${t}`);
  };
  while (i < src.length) {
    if (src[i] !== '<') {
      const end = src.indexOf('<', i);
      const text = src.slice(i, end === -1 ? src.length : end);
      if (stack.length === 0 && text.trim()) throw new Error(`text outside root: ${text}`);
      checkText(text);
      if (text.trim()) texts.push(text);
      i = end === -1 ? src.length : end;
      continue;
    }
    const close = src.indexOf('>', i);
    if (close === -1) throw new Error('unterminated tag');
    const tag = src.slice(i + 1, close);
    i = close + 1;
    if (tag.startsWith('/')) {
      const name = tag.slice(1).trim();
      const open = stack.pop();
      if (open !== name) throw new Error(`mismatched </${name}>, open <${open}>`);
      continue;
    }
    const selfClosing = tag.endsWith('/');
    const body = selfClosing ? tag.slice(0, -1) : tag;
    const m = /^([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*$/.exec(body);
    if (!m) throw new Error(`malformed tag <${tag}>`);
    const attrs: Record<string, string> = {};
    for (const a of m[2]!.matchAll(/([\w:-]+)="([^"]*)"/g)) {
      if (a[1]! in attrs) throw new Error(`duplicate attribute ${a[1]}`);
      checkText(a[2]!);
      attrs[a[1]!] = a[2]!;
    }
    if (!root) {
      root = m[1]!;
      rootAttrs = attrs;
    } else if (stack.length === 0) throw new Error('second root element');
    if (!selfClosing) stack.push(m[1]!);
  }
  if (stack.length) throw new Error(`unclosed <${stack.join('>, <')}>`);
  return { root, attrs: rootAttrs, texts };
}

const GRADES: Grade[] = ['A', 'B', 'C', 'D', 'F', 'N/A'];
const COLORS: Record<Grade, string> = { A: '#4c1', B: '#97ca00', C: '#dfb317', D: '#fe7d37', F: '#e05d44', 'N/A': '#9f9f9f' };

describe('renderBadge', () => {
  it.each(GRADES)('grade %s is well-formed SVG with title, aria-label and its colour', (grade) => {
    const svg = renderBadge(grade);
    const { root, attrs, texts } = assertWellFormedXml(svg);
    expect(root).toBe('svg');
    expect(attrs.xmlns).toBe('http://www.w3.org/2000/svg');
    expect(attrs['aria-label']).toBe(`copypaste-audit: ${grade}`);
    expect(svg).toContain(`<title>copypaste-audit: ${grade}</title>`);
    expect(svg).toContain(`fill="${COLORS[grade]}"`);
    expect(texts).toContain(grade);
    expect(Number(attrs.width)).toBeGreaterThan(0);
    // Self-contained: no external references.
    expect(svg).not.toMatch(/href=|<image|@import|url\(http/);
  });

  it('escapes the label and stays well-formed', () => {
    const svg = renderBadge('F', `a<b&"c'`);
    const { attrs } = assertWellFormedXml(svg);
    expect(attrs['aria-label']).toBe('a&lt;b&amp;&quot;c&apos;: F');
    expect(svg).toContain('<title>a&lt;b&amp;&quot;c&apos;: F</title>');
  });

  it('gets wider with a longer label', () => {
    const w = (s: string) => Number(assertWellFormedXml(s).attrs.width);
    expect(w(renderBadge('A', 'a much longer label here'))).toBeGreaterThan(w(renderBadge('A', 'short')));
    expect(w(renderBadge('N/A'))).toBeGreaterThan(w(renderBadge('A')));
  });
});

describe('renderBadgeEndpoint', () => {
  it.each(GRADES)('grade %s', (grade) => {
    const out = renderBadgeEndpoint(grade);
    expect(JSON.parse(out)).toEqual({ schemaVersion: 1, label: 'copypaste-audit', message: grade, color: COLORS[grade] });
    expect(Object.keys(JSON.parse(out))).toEqual(['schemaVersion', 'label', 'message', 'color']);
  });

  it('uses a custom label', () => {
    expect(JSON.parse(renderBadgeEndpoint('B', 'mcp list')).label).toBe('mcp list');
  });
});
