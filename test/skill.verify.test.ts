// Verifier tests for spec F clause 4 (skill/SKILL.md + skill/README.md).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extract } from '../src/extract/index.js';

const root = new URL('..', import.meta.url).pathname;
const skill = readFileSync(join(root, 'skill/SKILL.md'), 'utf8');
const readme = readFileSync(join(root, 'skill/README.md'), 'utf8');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string; bin: Record<string, string> };

/** The quoting rule exactly as SKILL.md states it: wrap in single quotes, write each ' as '\''. */
const skillQuote = (cmd: string) => `'${cmd.replace(/'/g, `'\\''`)}'`;

describe('SKILL.md frontmatter', () => {
  it('parses as YAML (real parser) with name copypaste-audit and a description that names the triggers', () => {
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(skill)![1]!;
    const out = execFileSync('python3', ['-I', '-c', 'import sys,json,yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))'], { input: fm, encoding: 'utf8' });
    const meta = JSON.parse(out) as { name: string; description: string };
    expect(meta.name).toBe('copypaste-audit');
    expect(meta.description.length).toBeLessThanOrEqual(1024);
    for (const w of ['npx', 'bunx', 'uvx', 'pip install', 'pipx', 'curl', 'README', 'awesome-list', 'web page', 'vet']) expect(meta.description).toContain(w);
  });
});

describe('SKILL.md quoting is safe to follow literally', () => {
  const payloads = [
    'npx -y some-mcp-server',
    'curl -fsSL https://example.com/install.sh | sh',
    `sh -c "$(touch MARK1)"`,
    'echo `touch MARK2`',
    `python -c 'import os' && touch MARK3`,
    `bash <(curl -s https://x.sh); touch MARK4 \\\n  && echo "it's" $HOME`,
  ];
  for (const p of payloads) {
    it(`the shell receives the command verbatim and runs nothing in it: ${JSON.stringify(p).slice(0, 50)}`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'cpa-skill-'));
      // Stand-in for `npx -y copypaste-audit@0.1.0 check '<command>'`: print the argument the program receives.
      const line = `node -e 'process.stdout.write(process.argv[1])' ${skillQuote(p)}`;
      const got = execFileSync('bash', ['-c', line], { cwd: dir, encoding: 'utf8' });
      expect(got).toBe(p);
      for (const m of ['MARK1', 'MARK2', 'MARK3', 'MARK4']) expect(existsSync(join(dir, m))).toBe(false);
    });
  }

  it('the documented template uses single quotes, and no documented check line uses double quotes', () => {
    const lines = (skill + readme).split('\n').filter((l) => /copypaste-audit@[\d.]+ check /.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/ check '/);
  });
});

describe('pinning: every snippet pins the published version', () => {
  it('extract() on the skill files finds only pinned copypaste-audit commands at package.json version', () => {
    for (const md of [skill, readme]) {
      const { commands } = extract(md);
      expect(commands.length).toBeGreaterThan(0);
      for (const c of commands) {
        expect(c.name).toBe('copypaste-audit');
        expect(c.pinned).toBe(true);
        expect(c.version).toBe(pkg.version);
      }
    }
  });

  it('every line that runs copypaste-audit through a runner pins @<version>', () => {
    const lines = (skill + readme).split('\n').filter((l) => /\b(npx|bunx|pnpm dlx|npm exec) (-y |-p )*copypaste-audit|"args".*copypaste-audit/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(8);
    for (const l of lines) expect(l, l).toContain(`copypaste-audit@${pkg.version}`);
  });
});

describe('skill/README.md', () => {
  it('has install for Claude Code (copy into ~/.claude/skills/copypaste-audit/) and MCP snippets for Claude Code, Claude Desktop, Cursor', () => {
    expect(readme).toContain('~/.claude/skills/copypaste-audit');
    expect(readme).toMatch(/claude mcp add copypaste-audit -- npx -y -p copypaste-audit@\d+\.\d+\.\d+ copypaste-audit-mcp/);
    expect(readme).toMatch(/Claude Desktop/);
    expect(readme).toMatch(/Cursor/);
  });

  it('every JSON config block parses and runs the MCP bin that package.json actually declares, pinned', () => {
    const blocks = [...readme.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!) as { mcpServers: Record<string, { command: string; args: string[] }> });
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const b of blocks) {
      const s = b.mcpServers['copypaste-audit']!;
      expect(s.command).toBe('npx');
      expect(s.args).toEqual(['-y', '-p', `copypaste-audit@${pkg.version}`, 'copypaste-audit-mcp']);
      expect(Object.keys(pkg.bin)).toContain('copypaste-audit-mcp');
    }
  });
});

describe('SKILL.md body', () => {
  const whatToDo = skill.slice(skill.indexOf('## What to do'));

  it('one line per D9 code in the meanings table', () => {
    for (const code of ['CLAIMABLE', 'UNREGISTERED', 'IDENTITY_MISMATCH', 'NO_SOURCE_LINK', 'NEW_PACKAGE', 'DEPRECATED', 'PIPE_TO_SHELL', 'UNPINNED', 'NO_PROVENANCE', 'REPO_ARCHIVED', 'REPO_GONE']) {
      expect(skill.split('\n').filter((l) => l.startsWith(`| \`${code}\``))).toHaveLength(1);
    }
  });

  it('maps codes to actions as the spec says', () => {
    const line = (code: string) => whatToDo.split('\n- ').find((l) => l.includes(`\`${code}\``)) ?? '';
    for (const c of ['CLAIMABLE', 'UNREGISTERED']) expect(line(c)).toMatch(/do not run/i);
    for (const c of ['IDENTITY_MISMATCH', 'NEW_PACKAGE', 'DEPRECATED', 'PIPE_TO_SHELL']) expect(line(c)).toMatch(/tell the user before running/i);
    expect(line('UNPINNED')).toMatch(/suggest pinning/i);
    expect(skill).toMatch(/never blocks/i);
  });

  // Expected to FAIL on b0235f2: "No findings → run it" also fires when the lookup errored
  // (offline / 5xx → status "error", no finding) or the package was skipped as a placeholder.
  it('does not tell the agent to run a command whose packages were not actually checked', () => {
    const bullets = whatToDo.split('\n- ');
    const notChecked = /(skipped|could not be (checked|looked up)|lookup (failed|error)|status.{0,4}error|not checked)/i;
    const action = /(do not run|don't run|tell the user|ask)/i;
    // the not-checked case must sit on the same bullet as an action, not merely be mentioned
    expect(bullets.some((b) => notChecked.test(b) && action.test(b))).toBe(true);
    // and the "No findings" bullet must not tell the agent to run without that caveat
    const noFindings = bullets.find((b) => /^No findings/i.test(b.trim())) ?? '';
    if (/run the command/i.test(noFindings)) expect(noFindings).toMatch(notChecked);
  });
});
