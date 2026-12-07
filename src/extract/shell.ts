// Slice A. Shell-line reading for D1 (command position), D2 (runners), D3 (skips), D4 (names) and D5 (pipe to shell).
// Pure string processing: nothing here executes, installs or fetches anything.
import type { CodeContext, Ecosystem, SkipReason } from '../types.js';
import { isPlaceholder as isFullPlaceholder, isTemplatedPlaceholder } from './placeholders.js';

// ───────────────────────────── sink ─────────────────────────────

export interface CommandHit {
  ecosystem: Ecosystem;
  name: string;
  version: string | null;
  pinned: boolean;
  runner: string;
  line: number;
  text: string;
  context: CodeContext;
}

export interface Sink {
  command(hit: CommandHit): void;
  pipe(url: string, line: number, text: string, context: CodeContext): void;
  skip(reason: SkipReason, raw: string, line: number): void;
}

/** Where a logical line came from. `text` is the line as found (used for occurrences). */
export interface LineCtx {
  line: number;
  text: string;
  context: CodeContext;
  sink: Sink;
  /** D3 check mode (`extractCommandLine`): the user typed a concrete command (A13). */
  check?: boolean;
}

// ───────────────────────────── code block → logical lines (D1) ─────────────────────────────

/** Info strings whose `#` lines are comments (D1). An empty info string counts as a shell. */
export const SHELL_LANGS: ReadonlySet<string> = new Set(['', 'sh', 'bash', 'shell', 'zsh', 'console', 'powershell', 'ps1']);

/** Strip one leading `$ ` or `> ` prompt (D1). */
export function stripPrompt(line: string): string {
  if (line.startsWith('$ ') || line.startsWith('> ')) return line.slice(2).trimStart();
  if (line === '$' || line === '>') return '';
  return line;
}

function endsWithContinuation(line: string): boolean {
  let n = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i--) n++;
  return n % 2 === 1;
}

export interface LogicalLine {
  text: string;
  line: number;
}

/**
 * D1: turn a code block body into logical lines: comment lines skipped (shell info strings), prompts stripped,
 * `\` continuations joined. `startLine` is the README line of the body's first line.
 */
export function logicalLines(body: string, lang: string, startLine: number): LogicalLine[] {
  const shell = SHELL_LANGS.has(lang);
  const lines = body.split('\n');
  const out: LogicalLine[] = [];
  let acc: string[] | null = null;
  let accLine = startLine;
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i]!.trim();
    l = stripPrompt(l);
    if (acc === null && shell && l.startsWith('#')) continue;
    const cont = endsWithContinuation(l);
    const piece = cont ? l.slice(0, -1).trim() : l;
    if (acc === null) {
      acc = [piece];
      accLine = startLine + i;
    } else {
      acc.push(piece);
    }
    if (!cont) {
      const text = acc.join(' ').trim();
      if (text) out.push({ text, line: accLine });
      acc = null;
    }
  }
  if (acc !== null) {
    const text = acc.join(' ').trim();
    if (text) out.push({ text, line: accLine });
  }
  return out;
}

// ───────────────────────────── tokenizer ─────────────────────────────

export interface Word {
  v: string;
  /** The word started with a quote character. */
  q: boolean;
}

type Tok = { t: 'w'; w: Word } | { t: 'op'; v: string };

/** Quote-aware shell tokenizer. Emits words and the operators `&& || ; | & $( <( ( ) \``. An unquoted `#` at a word start ends the line. */
export function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  const n = s.length;
  let cur = '';
  let inWord = false;
  let quoted = false;
  const flush = (): void => {
    if (inWord) out.push({ t: 'w', w: { v: cur, q: quoted } });
    cur = '';
    inWord = false;
    quoted = false;
  };
  const op = (v: string): void => {
    flush();
    out.push({ t: 'op', v });
  };
  let i = 0;
  while (i < n) {
    const c = s[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v') {
      flush();
      i++;
      continue;
    }
    if (c === "'") {
      if (!inWord) quoted = true;
      inWord = true;
      const j = s.indexOf("'", i + 1);
      if (j < 0) {
        cur += s.slice(i + 1);
        i = n;
      } else {
        cur += s.slice(i + 1, j);
        i = j + 1;
      }
      continue;
    }
    if (c === '"') {
      if (!inWord) quoted = true;
      inWord = true;
      i++;
      let buf = '';
      while (i < n && s[i] !== '"') {
        const d = s[i]!;
        if (d === '\\' && i + 1 < n && (s[i + 1] === '"' || s[i + 1] === '\\' || s[i + 1] === '$' || s[i + 1] === '`')) {
          buf += s[i + 1];
          i += 2;
        } else {
          buf += d;
          i++;
        }
      }
      cur += buf;
      i++;
      continue;
    }
    if (c === '\\') {
      inWord = true;
      if (i + 1 < n) cur += s[i + 1];
      i += 2;
      continue;
    }
    if (c === '#' && !inWord) break;
    if (c === '&') {
      if (s[i + 1] === '&') {
        op('&&');
        i += 2;
        continue;
      }
      if (s[i + 1] === '>' || cur.endsWith('>')) {
        inWord = true;
        cur += c;
        i++;
        continue;
      }
      op('&');
      i++;
      continue;
    }
    if (c === '|') {
      if (s[i + 1] === '|') {
        op('||');
        i += 2;
      } else {
        op('|');
        i++;
      }
      continue;
    }
    if (c === ';') {
      op(';');
      i++;
      continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      op('$(');
      i += 2;
      continue;
    }
    if (c === '<' && s[i + 1] === '(' && !inWord) {
      op('<(');
      i += 2;
      continue;
    }
    if (c === '(' || c === ')' || c === '`') {
      op(c);
      i++;
      continue;
    }
    inWord = true;
    cur += c;
    i++;
  }
  flush();
  return out;
}

interface Segment {
  words: Word[];
  opBefore: string | null;
  opAfter: string | null;
}

function segments(toks: Tok[]): Segment[] {
  const segs: Segment[] = [];
  let words: Word[] = [];
  let before: string | null = null;
  for (const t of toks) {
    if (t.t === 'w') {
      words.push(t.w);
    } else {
      segs.push({ words, opBefore: before, opAfter: t.v });
      words = [];
      before = t.v;
    }
  }
  segs.push({ words, opBefore: before, opAfter: null });
  return segs;
}

/** Drop redirections (`> file`, `2>&1`, `<file`). `<name>`-style placeholders are kept as words. */
function stripRedirects(words: Word[]): Word[] {
  const out: Word[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (!w.q) {
      if (/^(\d*|&)>>?$/.test(w.v) || w.v === '<' || w.v === '<<' || w.v === '<<<') {
        i++;
        continue;
      }
      if (/^(\d*|&)>/.test(w.v)) continue;
      if (w.v.startsWith('<') && !w.v.includes('>')) continue;
    }
    out.push(w);
  }
  return out;
}

// ───────────────────────────── command position (D1) ─────────────────────────────

const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SUDO_VALUE_FLAGS = new Set(['-u', '-g', '-h', '-p', '-C', '-U', '-r', '-t', '-T', '-D', '--user', '--group', '--host', '--prompt']);

/** Skip D1 prefixes: YAML `run:` / `- run:`, env assignments, `env …`, `sudo …`. Returns the command-position index. */
function skipPrefix(words: Word[], start: number): number {
  let i = start;
  for (let guard = 0; guard < 64 && i < words.length; guard++) {
    const w = words[i]!;
    if (!w.q && w.v === '-' && words[i + 1]?.v === 'run:') {
      i += 2;
      continue;
    }
    if (!w.q && (w.v === 'run:' || w.v === '-run:')) {
      i++;
      continue;
    }
    if (!w.q && ENV_ASSIGN.test(w.v)) {
      i++;
      continue;
    }
    if (w.v === 'env') {
      i++;
      while (i < words.length) {
        const x = words[i]!.v;
        if (x === '-u' || x === '--unset') i += 2;
        else if (x.startsWith('-') || ENV_ASSIGN.test(x)) i++;
        else break;
      }
      continue;
    }
    if (w.v === 'sudo') {
      i++;
      while (i < words.length && words[i]!.v.startsWith('-') && words[i]!.v !== '--') {
        if (SUDO_VALUE_FLAGS.has(words[i]!.v)) i++;
        i++;
      }
      if (words[i]?.v === '--') i++;
      continue;
    }
    break;
  }
  return i;
}

function baseName(word: string): string {
  const parts = word.split(/[\\/]/);
  return (parts[parts.length - 1] ?? '').toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

const MCP_WRAPPERS = new Set(['claude', 'codex', 'gemini']);
const SHELL_LAUNCHERS = new Set(['sh', 'bash', 'zsh', 'dash', 'powershell', 'pwsh', 'cmd']);
const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const COMMAND_STRING_FLAGS = new Set(['-c', '-lc', '-ic', '-command', '/c', '/k']);

// ───────────────────────────── runners (D2) ─────────────────────────────

type Mode = 'exec' | 'install' | 'uvx' | 'pyinstall' | 'nopkg';

interface RunnerMatch {
  label: string;
  ecosystem: Ecosystem;
  mode: Mode;
  argStart: number;
}

/** D2 runner at `words[i]`, or null. Labels follow the `ExtractedCommand.runner` doc. */
export function matchRunner(words: Word[], i: number): RunnerMatch | null {
  const a = words[i]?.v;
  const b = words[i + 1]?.v;
  const c = words[i + 2]?.v;
  const d = words[i + 3]?.v;
  const m = (label: string, ecosystem: Ecosystem, mode: Mode, len: number): RunnerMatch => ({
    label,
    ecosystem,
    mode,
    argStart: i + len,
  });
  switch (a) {
    case 'npx':
      return m('npx', 'npm', 'exec', 1);
    case 'bunx':
      return m('bunx', 'npm', 'exec', 1);
    case 'pnpm':
      if (b === 'dlx') return m('pnpm dlx', 'npm', 'exec', 2);
      if (b === 'add' || b === 'install' || b === 'i') return m('pnpm add', 'npm', 'install', 2);
      return null;
    case 'yarn':
      if (b === 'dlx') return m('yarn dlx', 'npm', 'exec', 2);
      if (b === 'add') return m('yarn add', 'npm', 'install', 2);
      if (b === 'global' && c === 'add') return m('yarn add', 'npm', 'install', 3);
      if (b === 'install') return m('yarn add', 'npm', 'nopkg', 2);
      return null;
    case 'npm':
      if (b === 'exec' || b === 'x') return m('npm exec', 'npm', 'exec', 2);
      if (b === 'install' || b === 'i' || b === 'add') return m('npm install', 'npm', 'install', 2);
      if (b === 'ci') return m('npm install', 'npm', 'nopkg', 2);
      return null;
    case 'bun':
      if (b === 'add' || b === 'install' || b === 'i') return m('bun add', 'npm', 'install', 2);
      return null;
    case 'uvx':
      return m('uvx', 'pypi', 'uvx', 1);
    case 'uv':
      if (b === 'tool' && c === 'run') return m('uvx', 'pypi', 'uvx', 3);
      if (b === 'tool' && c === 'install') return m('uv tool install', 'pypi', 'pyinstall', 3);
      if (b === 'add') return m('uv add', 'pypi', 'pyinstall', 2);
      if (b === 'pip' && c === 'install') return m('uv pip install', 'pypi', 'pyinstall', 3);
      if (b === 'sync') return m('uv add', 'pypi', 'nopkg', 2);
      return null;
    case 'pip':
    case 'pip3':
      if (b === 'install') return m('pip install', 'pypi', 'pyinstall', 2);
      return null;
    case 'python':
    case 'python3':
      if (b === '-m' && c === 'pip' && d === 'install') return m('pip install', 'pypi', 'pyinstall', 4);
      return null;
    case 'pipx':
      if (b === 'install') return m('pipx install', 'pypi', 'pyinstall', 2);
      if (b === 'run') return m('pipx run', 'pypi', 'uvx', 2);
      return null;
    default:
      return null;
  }
}

// Flag tables. Unknown flags are treated as boolean.
const NPM_EXEC_PKG_FLAGS = new Set(['-p', '--package']);
const NPM_EXEC_VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  npx: new Set(['-c', '--call', '--registry', '--cache', '--userconfig', '--prefix', '--node-options', '-w', '--workspace', '--loglevel', '--shell']),
  'npm exec': new Set(['-c', '--call', '--registry', '--cache', '--userconfig', '--prefix', '--node-options', '-w', '--workspace', '--loglevel', '--shell']),
  bunx: new Set(['--registry', '--cwd', '--config']),
  'pnpm dlx': new Set(['--registry', '-C', '--dir', '--reporter', '--loglevel', '--allow-build']),
  'yarn dlx': new Set(['--cwd', '--registry']),
};
const NPM_INSTALL_VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  'npm install': new Set([
    '--registry', '--prefix', '--cache', '--tag', '-w', '--workspace', '--omit', '--include', '--userconfig', '--loglevel',
    '--save-prefix', '--install-strategy', '-C', '--cpu', '--os', '--libc', '--location', '--audit-level',
  ]),
  'pnpm add': new Set(['--registry', '-C', '--dir', '--filter', '-F', '--reporter', '--loglevel', '--store-dir', '--virtual-store-dir', '--config.registry']),
  'yarn add': new Set(['--cwd', '--registry', '--network-timeout', '--modules-folder', '--cache-folder', '--global-folder']),
  'bun add': new Set(['--cwd', '--registry', '--cache-dir', '-c', '--config', '--backend']),
};
const UV_VALUE_FLAGS = new Set([
  '--python', '-p', '--index', '--index-url', '--extra-index-url', '--default-index', '-i', '--find-links', '-f',
  '--directory', '--project', '--config-file', '--cache-dir', '--env-file', '--overrides', '--prerelease',
  '--resolution', '--index-strategy', '--keyring-provider', '--refresh-package', '--reinstall-package',
  '--upgrade-package', '-P', '--color', '--exclude-newer', '--link-mode', '--python-preference',
  '--allow-insecure-host', '--build-constraints', '-b', '--python-platform', '--torch-backend', '--with-editable',
  '--suffix', '--pip-args', '--preinstall', '--index-url', '--group', '--optional', '--extra', '--package',
  '--script', '--target', '-t', '--prefix', '--root', '--src', '--trusted-host', '--platform', '--python-version',
  '--implementation', '--abi', '--only-binary', '--no-binary', '--progress-bar', '--log', '--proxy', '--retries',
  '--timeout', '--upgrade-strategy', '--report', '--config-settings', '-C', '--global-option', '--build-constraint',
  '--no-binary-package', '--only-binary-package', '--branch', '--tag', '--rev', '--marker', '-m',
  '--exists-action', '--client-cert', '--cert', '--use-feature', '--use-deprecated',
]);
const PY_REQ_FLAGS = new Set(['-r', '--requirement', '--requirements', '-c', '--constraint', '--constraints', '--with-requirements']);
const PY_EDIT_FLAGS = new Set(['-e', '--editable']);
const PY_FROM_FLAGS = new Set(['--from', '--spec']);
const PY_WITH_FLAGS = new Set(['--with']);

function splitFlag(a: string): [string, string | undefined] {
  const eq = a.indexOf('=');
  if (a.startsWith('--') && eq > 0) return [a.slice(0, eq), a.slice(eq + 1)];
  return [a, undefined];
}

function isFlag(a: string): boolean {
  return a.length > 1 && a.startsWith('-') && a !== '--';
}

// ───────────────────────────── tokens → packages (D3, D4) ─────────────────────────────

const NPM_PINNED = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PYPI_EXACT = /^===?\s*\d+(?:\.\d+)+[0-9A-Za-z.+!-]*$/;
const PYPI_AT_EXACT = /^\d+(?:\.\d+)+[0-9A-Za-z.+!-]*$/;
const VCS_PREFIX = /^(?:git\+|git:|github:|gitlab:|bitbucket:|gist:|https?:|ssh:|svn\+|hg\+|bzr\+|git@)/i;
const LOCAL_PREFIX = /^(?:\.{1,2}(?:$|[\\/[])|[\\/~]|[A-Za-z]:[\\/]|file:|link:)/;
const LOCAL_SUFFIX = /\.(?:whl|tar\.gz|tgz|zip)$/i;
const NPM_NAME = /^(?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9._~-]+$/;
const PYPI_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const VERSION_LIKE = /^v?\d+(?:\.\d+)*$/;

/** Outcome of reading one package token (D3, D4). */
type PackageRead =
  | { k: 'command'; name: string; version: string | null; pinned: boolean }
  | { k: 'skip'; reason: SkipReason; raw: string }
  /** Not a valid package name for the ecosystem (A6: ends an install runner's package list). */
  | { k: 'invalid' }
  /** Nothing to record (a version-like or letterless word). */
  | { k: 'ignore' };

/** npm protocol specs after `name@` (D3): sources that are not the npm registry. */
const NPM_VCS_SPEC = /^(?:github:|gitlab:|bitbucket:|gist:|git\+|git:|https?:)/i;
const NPM_LOCAL_SPEC = /^(?:file:|link:|workspace:)/i;

/**
 * Classify one package token from a runner (D3, D4). In check mode only templated-character placeholders apply (A13).
 * `aliasDepth` bounds `npm:` alias re-parsing.
 */
function readPackage(token: string, eco: Ecosystem, check: boolean, aliasDepth = 0): PackageRead {
  const isPlaceholder = check ? isTemplatedPlaceholder : isFullPlaceholder;
  const t = token.trim();
  if (!t) return { k: 'ignore' };
  const skip = (reason: SkipReason): PackageRead => ({ k: 'skip', reason, raw: t });
  if (VCS_PREFIX.test(t)) return skip('vcs');
  if (eco === 'pypi' && (/\s@\s/.test(t) || /@\s*(?:git\+|https?:|file:)/i.test(t))) return skip('vcs');
  if (eco === 'npm') {
    // D3: `pkg@github:o/r`, `pkg@git+https://…`, `pkg@https://…/x.tgz` are not registry fetches; neither are
    // `pkg@file:…`, `pkg@link:…`, `pkg@workspace:…`. `x@npm:real@1.2.3` is the package `real`.
    const at = /^(@[^/@\s]+\/[^@\s]+|[^@\s]+)@(.*)$/.exec(t);
    if (at) {
      const spec = at[2]!;
      if (NPM_VCS_SPEC.test(spec)) return skip('vcs');
      if (NPM_LOCAL_SPEC.test(spec)) return skip('local-path');
      if (/^npm:/i.test(spec)) {
        if (aliasDepth > 0) return { k: 'invalid' };
        const target = readPackage(spec.slice(4), 'npm', check, aliasDepth + 1);
        return target.k === 'skip' ? skip(target.reason) : target;
      }
    }
  }
  if (LOCAL_PREFIX.test(t) || LOCAL_SUFFIX.test(t)) return skip('local-path');

  if (eco === 'npm') {
    const m = /^(@[^/@\s]+\/[^@\s]+|[^@\s]+)(?:@(.*))?$/.exec(t);
    if (!m) return isPlaceholder(t) ? skip('placeholder') : { k: 'invalid' };
    const name = m[1]!;
    const version = m[2] ? m[2] : null;
    // D3 applies to the name; a placeholder version (`pkg@<version>`) still names a real package.
    if (isPlaceholder(name)) return skip('placeholder');
    if (!name.startsWith('@') && name.includes('/')) return skip('vcs');
    if (!NPM_NAME.test(name)) return { k: 'invalid' };
    if (!/[A-Za-z]/.test(name) || VERSION_LIKE.test(name)) return { k: 'ignore' };
    return { k: 'command', name, version, pinned: version !== null && NPM_PINNED.test(version) };
  }

  // PyPI: name[extras]<spec> ; markers
  const noMarker = t.split(';')[0]!.trim();
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s*\[[^\]]{0,200}\])?\s*(.*)$/s.exec(noMarker);
  if (!m) return isPlaceholder(t) ? skip('placeholder') : { k: 'invalid' };
  const name = m[1]!;
  const rest = (m[2] ?? '').trim();
  if (rest.startsWith('/') || rest.startsWith('\\')) return skip('local-path');
  const isSpec = rest === '' || /^(?:===?|>=|<=|~=|!=|<|>|@)/.test(rest);
  if (isPlaceholder(name) || (!isSpec && isPlaceholder(rest))) return skip('placeholder');
  if (!PYPI_NAME.test(name)) return { k: 'invalid' };
  if (!/[A-Za-z]/.test(name) || VERSION_LIKE.test(name)) return { k: 'ignore' };
  let version: string | null = null;
  let pinned = false;
  if (rest === '') {
    version = null;
  } else if (rest.startsWith('@')) {
    version = rest.slice(1).trim() || null;
    pinned = version !== null && PYPI_AT_EXACT.test(version);
  } else if (/^(?:===?|>=|<=|~=|!=|<|>)/.test(rest)) {
    version = rest.replace(/\s+/g, '');
    pinned = PYPI_EXACT.test(version);
  } else {
    return { k: 'invalid' };
  }
  return { k: 'command', name, version, pinned };
}

/** Record what `readPackage` found: a command (D4) or a skip (D3). */
function emitRead(read: PackageRead, eco: Ecosystem, runner: string, ctx: LineCtx): void {
  const { sink, line } = ctx;
  if (read.k === 'skip') return sink.skip(read.reason, read.raw, line);
  if (read.k !== 'command') return;
  sink.command({
    ecosystem: eco,
    name: read.name,
    version: read.version,
    pinned: read.pinned,
    runner,
    line,
    text: ctx.text,
    context: ctx.context,
  });
}

/** Classify one package token from a runner (D3), and emit a command (D4) or a skip. */
function emitPackage(token: string, eco: Ecosystem, runner: string, ctx: LineCtx): void {
  emitRead(readPackage(token, eco, ctx.check === true), eco, runner, ctx);
}

/** A6 / D3 "prose after an install command": runner heads and comment/dash marks end an install runner's package list. */
const PROSE_STOP_HEADS: ReadonlySet<string> = new Set([
  'npm', 'npx', 'yarn', 'pnpm', 'bun', 'bunx', 'pip', 'pip3', 'pipx', 'uv', 'uvx', 'python', 'python3', 'node', 'sudo',
  '//', '#', '\u2014', '\u2013', '-->',
]);
/** A6: prose words that also end the list, in README mode only (in check mode the user typed a concrete command). */
const PROSE_STOP_WORDS: ReadonlySet<string> = new Set([
  'and', 'or', 'then', 'to', 'for', 'with', 'the', 'is', 'are', 'be', 'before', 'after', 'if', 'you', 'your', 'it',
  'this', 'that', 'in', 'on', 'of', 'from', 'via', 'using', 'run', 'see', 'e.g.', 'i.e.',
]);

function isProseStop(word: string, check: boolean): boolean {
  if (PROSE_STOP_HEADS.has(word)) return true;
  if (check) return false;
  return PROSE_STOP_WORDS.has(word) || PROSE_STOP_WORDS.has(word.toLowerCase());
}

/**
 * A6: read one token of an install runner (every non-flag token is a package). Returns false when the token ends the
 * package list: a token that is not a valid package name for the ecosystem (npm: also any uppercase letter). In check
 * mode an invalid token is passed over and an uppercase npm name is looked up (A13).
 */
function emitInstallToken(token: string, eco: Ecosystem, runner: string, ctx: LineCtx): boolean {
  const check = ctx.check === true;
  const read = readPackage(token, eco, check);
  if (read.k === 'invalid') return check;
  if (!check && read.k === 'command' && eco === 'npm' && /[A-Z]/.test(read.name)) return false;
  emitRead(read, eco, runner, ctx);
  return true;
}

/** Parse a runner's arguments. Returns the index (into `args`) where the runner's own parsing stopped. */
function parseRunnerArgs(r: RunnerMatch, label: string, args: string[], ctx: LineCtx, segText: string): number {
  const { sink, line } = ctx;
  // A11: the raw text of a no-package skip is the runner's own segment, not the whole line.
  const noPackage = (): void => sink.skip('no-package', segText, line);

  if (r.mode === 'nopkg') {
    noPackage();
    return args.length;
  }

  if (r.mode === 'exec') {
    const valueFlags = NPM_EXEC_VALUE_FLAGS[r.label] ?? new Set<string>();
    const viaFlag: string[] = [];
    let pkg: string | null = null;
    let j = 0;
    for (; j < args.length; j++) {
      const a = args[j]!;
      if (a === '--') {
        if (pkg === null && viaFlag.length === 0) continue;
        break;
      }
      if (isFlag(a)) {
        const [flag, inline] = splitFlag(a);
        if (NPM_EXEC_PKG_FLAGS.has(flag)) {
          const v = inline ?? args[++j];
          if (v !== undefined) viaFlag.push(v);
          continue;
        }
        if (valueFlags.has(flag) && inline === undefined) j++;
        continue;
      }
      if (viaFlag.length > 0) {
        j++; // binary name, not a package
        break;
      }
      pkg = a;
      j++;
      break;
    }
    const pkgs = viaFlag.length > 0 ? viaFlag : pkg !== null ? [pkg] : [];
    if (pkgs.length === 0) {
      // A bare runner word mentioned in inline code (`npx`) is a mention, not a command.
      if (!(args.length === 0 && ctx.context === 'inline')) noPackage();
      return j;
    }
    for (const p of pkgs) emitPackage(p, r.ecosystem, label, ctx);
    return j;
  }

  if (r.mode === 'install') {
    const valueFlags = NPM_INSTALL_VALUE_FLAGS[r.label] ?? new Set<string>();
    let count = 0;
    let j = 0;
    for (; j < args.length; j++) {
      const a = args[j]!;
      if (a === '--') break;
      if (isProseStop(a, ctx.check === true)) break;
      if (isFlag(a)) {
        const [flag, inline] = splitFlag(a);
        if (valueFlags.has(flag) && inline === undefined) j++;
        continue;
      }
      if (!emitInstallToken(a, r.ecosystem, label, ctx)) break;
      count++;
    }
    if (count === 0) noPackage();
    return j;
  }

  // PyPI: 'uvx' (one package, rest is the tool's arguments) and 'pyinstall' (every non-flag token).
  const pkgs: string[] = [];
  let recorded = false;
  let fromGiven = false;
  const fromPkgs: string[] = [];
  let j = 0;
  for (; j < args.length; j++) {
    const a = args[j]!;
    if (r.mode === 'pyinstall' && isProseStop(a, ctx.check === true)) break;
    if (a === '--') {
      if (r.mode === 'uvx' && pkgs.length === 0 && !fromGiven) continue;
      break;
    }
    if (isFlag(a)) {
      const [flag, inline] = splitFlag(a);
      const takeValue = (): string | undefined => inline ?? args[++j];
      if (PY_FROM_FLAGS.has(flag) && !(flag === '--spec' && r.label !== 'pipx run')) {
        const v = takeValue();
        if (v !== undefined) {
          pkgs.push(v);
          fromPkgs.push(v);
          fromGiven = true;
        }
        continue;
      }
      if (PY_WITH_FLAGS.has(flag)) {
        const v = takeValue();
        if (v !== undefined) for (const p of v.split(',')) if (p.trim()) pkgs.push(p.trim());
        continue;
      }
      if (PY_REQ_FLAGS.has(flag) && !(r.mode === 'uvx' && flag === '-c')) {
        const v = takeValue();
        if (v !== undefined) {
          sink.skip('requirements-file', v, line);
          recorded = true;
        }
        continue;
      }
      if (PY_EDIT_FLAGS.has(flag)) {
        const v = takeValue();
        if (v !== undefined) {
          sink.skip(VCS_PREFIX.test(v) ? 'vcs' : 'local-path', v, line);
          recorded = true;
        }
        continue;
      }
      if (flag === '-c' && r.mode === 'uvx') {
        j++; // uvx -c/--constraints <file>
        continue;
      }
      if (UV_VALUE_FLAGS.has(flag) && inline === undefined) j++;
      continue;
    }
    if (r.mode === 'uvx') {
      if (!fromGiven) pkgs.push(a);
      j++;
      break;
    }
    if (fromGiven) continue; // uv tool install --from <spec> <executable>
    // A6: not a package name, so the package list has ended (README mode only; check mode reads every token).
    if (ctx.check !== true && readPackage(a, 'pypi', false).k === 'invalid') break;
    pkgs.push(a);
  }
  // D2: `--from <spec>` names the package wherever it appears (`uv tool install tool --from git+…`);
  // positional tokens are then the executables it provides, never packages.
  const finalPkgs = fromGiven ? fromPkgs : pkgs;
  if (finalPkgs.length === 0) {
    if (!recorded && !(args.length === 0 && ctx.context === 'inline')) noPackage();
    return j;
  }
  for (const p of finalPkgs) emitPackage(p, 'pypi', label, ctx);
  return j;
}

// ───────────────────────────── D5 pipe to shell ─────────────────────────────

const FETCHERS = new Set(['curl', 'wget', 'wget2', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod']);
const PIPE_SHELLS = new Set(['sh', 'bash', 'zsh', 'iex', 'invoke-expression']);

function headOf(words: Word[]): string | null {
  const i = skipPrefix(words, 0);
  const w = words[i];
  return w ? baseName(w.v) : null;
}

/** D5: curl/wget options whose value is not the fetched URL. */
const FETCH_VALUE_LONG: ReadonlySet<string> = new Set([
  '--header', '--referer', '--user-agent', '--proxy', '--data', '--user', '--output', '--cookie',
]);
/** The same options in short form (`-H`, `-e`, `-A`, `-x`, `-d`, `-u`, `-o`, `-b`); they may be combined (`-fsSLo f`). */
const FETCH_VALUE_SHORT = 'HeAxduob';

/** D5: the fetched URL is the first positional argument holding an `http(s)://` URL; option values are skipped. */
function urlIn(words: Word[], start: number, shortCombined: boolean): string | null {
  for (let i = start; i < words.length; i++) {
    const v = words[i]!.v;
    if (isFlag(v)) {
      if (v.startsWith('--')) {
        const [flag, inline] = splitFlag(v);
        if (FETCH_VALUE_LONG.has(flag) && inline === undefined) i++;
        continue;
      }
      if (!shortCombined) continue;
      for (let c = 1; c < v.length; c++) {
        if (!FETCH_VALUE_SHORT.includes(v[c]!)) continue;
        if (c === v.length - 1) i++; // the value is the next word
        break; // otherwise the rest of this word is the value
      }
      continue;
    }
    const m = /https?:\/\/[^\s"'`<>()]+/i.exec(v);
    if (m) return m[0].replace(/[),;.'"]+$/, '');
  }
  return null;
}

/** D5: a URL is mutable unless pinned to a full commit SHA or a version tag; `/latest/` is always mutable. */
export function isMutableUrl(url: string): boolean {
  let path = url.replace(/^https?:\/\/[^/]*/i, '');
  path = path.split('#')[0]!;
  const segs = path.split(/[/?&=@]/).filter(Boolean);
  if (segs.some((s) => s.toLowerCase() === 'latest')) return true;
  for (const s of segs) {
    if (/^[0-9a-f]{40}$/i.test(s)) return false;
    if (/^v?\d+(?:\.\d+)+(?:[-+.][0-9A-Za-z.]+)?$/.test(s)) return false;
  }
  return true;
}

// ───────────────────────────── line processing ─────────────────────────────

const MAX_DEPTH = 4;
const TRIGGER = /npx|bunx|pnpm|yarn|npm|bun|uv|pip|curl|wget|iwr|irm|invoke-|mcp/i;

/** Process one logical line (D1–D5). `shellC` is true when the line is the `-c` string of sh/bash/zsh. */
export function processLine(text: string, ctx: LineCtx, depth = 0, shellC = false): void {
  if (depth > MAX_DEPTH || !TRIGGER.test(text)) return;
  const segs = segments(tokenize(text));
  for (let k = 0; k < segs.length; k++) {
    const seg = segs[k]!;
    const words = stripRedirects(seg.words);
    handleSegment(words, ctx, depth, null);
    detectPipe(segs, k, words, ctx, shellC);
  }
}

function detectPipe(segs: Segment[], k: number, words: Word[], ctx: LineCtx, shellC: boolean): void {
  const head = headOf(words);
  if (!head || !FETCHERS.has(head)) return;
  const seg = segs[k]!;
  let toShell = false;
  if (seg.opAfter === '|') {
    const next = segs[k + 1];
    const nh = next ? headOf(stripRedirects(next.words)) : null;
    if (nh && PIPE_SHELLS.has(nh)) toShell = true;
  }
  if (!toShell && seg.opBefore === '$(' && shellC) toShell = true;
  if (!toShell && seg.opBefore === '$(' && k > 0) {
    // unquoted `sh -c $(curl …)`
    const prev = stripRedirects(segs[k - 1]!.words);
    const ph = headOf(prev);
    if (ph && POSIX_SHELLS.has(ph) && prev[prev.length - 1]?.v === '-c') toShell = true;
  }
  if (!toShell && seg.opBefore === '<(' && k > 0) {
    const prev = stripRedirects(segs[k - 1]!.words);
    const ph = headOf(prev);
    if (ph && POSIX_SHELLS.has(ph)) toShell = true;
  }
  if (!toShell) return;
  const at = skipPrefix(words, 0);
  const url = urlIn(words, at + 1, head === 'curl' || head === 'wget' || head === 'wget2');
  if (url) ctx.sink.pipe(url, ctx.line, ctx.text, ctx.context);
}

/** Handle one simple command (D1 command position, wrappers, quoted commands, runners, `--`). */
export function handleSegment(words: Word[], ctx: LineCtx, depth: number, labelOverride: string | null): void {
  if (depth > MAX_DEPTH) return;
  const i = skipPrefix(words, 0);
  if (i >= words.length) return;
  const head = words[i]!.v;

  // MCP wrappers: `claude|codex|gemini mcp add <name> [flags] [--] <runner> …`
  if (MCP_WRAPPERS.has(head) && words[i + 1]?.v === 'mcp' && words[i + 2]?.v === 'add') {
    for (let j = i + 3; j < words.length; j++) {
      if (words[j]!.v === '--') return handleSegment(words.slice(j + 1), ctx, depth + 1, null);
      if (matchRunner(words, j)) return handleSegment(words.slice(j), ctx, depth + 1, null);
    }
    return;
  }

  // Quoted commands: `powershell -c "…"`, `sh -c '…'`, `cmd /c …`.
  const launcher = baseName(head);
  if (SHELL_LAUNCHERS.has(launcher)) {
    for (let j = i + 1; j < words.length; j++) {
      const prev = words[j - 1]!.v.toLowerCase();
      if (!COMMAND_STRING_FLAGS.has(prev)) continue;
      const w = words[j]!;
      if (w.q || /\s/.test(w.v)) processLine(w.v, ctx, depth + 1, POSIX_SHELLS.has(launcher));
      else handleSegment(words.slice(j), ctx, depth + 1, null);
      return;
    }
  }

  const r = matchRunner(words, i);
  let stop: number;
  if (r) {
    const args = words.slice(r.argStart).map((w) => w.v);
    const segText = words.slice(i).map((w) => w.v).join(' ');
    const used = parseRunnerArgs(r, labelOverride ?? r.label, args, ctx, segText);
    stop = r.argStart + used;
  } else {
    stop = i + 1;
  }
  // `--` gives command position to what follows (D1).
  for (let j = stop; j < words.length; j++) {
    if (words[j]!.v === '--' && !words[j]!.q) return handleSegment(words.slice(j + 1), ctx, depth + 1, null);
  }
}
