// Slice A. D1/D2 JSON config (MCP client config) inside code blocks.
import { handleSegment, type LineCtx, type Sink, type Word } from './shell.js';

const JSON_RUNNERS = new Set(['npx', 'bunx', 'uvx']);

function baseName(word: string): string {
  const parts = word.split(/[\\/]/);
  return (parts[parts.length - 1] ?? '').toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

/**
 * Replace comments and trailing commas with spaces, outside strings. Same length and same newlines
 * as the input, so offsets still map to README lines.
 */
export function stripJsonNoise(s: string): string {
  const out = s.split('');
  const n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i]!;
    if (c === '"') {
      i++;
      while (i < n && s[i] !== '"' && s[i] !== '\n') i += s[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }
    if (c === '/' && s[i + 1] === '/') {
      while (i < n && s[i] !== '\n') out[i++] = ' ';
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      for (; i < stop; i++) if (out[i] !== '\n') out[i] = ' ';
      continue;
    }
    if (c === ',') {
      let j = i + 1;
      while (j < n && /\s/.test(s[j]!)) j++;
      // a comment between the comma and the bracket was already blanked only if seen; look past // and /* */ too
      while (j < n && s[j] === '/' && (s[j + 1] === '/' || s[j + 1] === '*')) {
        if (s[j + 1] === '/') {
          while (j < n && s[j] !== '\n') j++;
        } else {
          const end = s.indexOf('*/', j + 2);
          j = end < 0 ? n : end + 2;
        }
        while (j < n && /\s/.test(s[j]!)) j++;
      }
      if (s[j] === '}' || s[j] === ']') out[i] = ' ';
    }
    i++;
  }
  return out.join('');
}

/** Returns a function mapping an offset in `s` to its 0-based line index (binary search over newline offsets). */
function lineIndexer(s: string): (pos: number) => number {
  const nl: number[] = [];
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) nl.push(i);
  return (pos: number): number => {
    let lo = 0;
    let hi = nl.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nl[mid]! < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}

interface Found {
  command: unknown;
  args: unknown;
  pos: number;
}

function runCommand(command: unknown, args: unknown, line: number, sink: Sink, check: boolean): void {
  let cmd = command;
  let argv = args;
  if (cmd && typeof cmd === 'object' && !Array.isArray(cmd)) {
    // Zed: "command": { "path": "uvx", "args": [ … ] }
    const o = cmd as Record<string, unknown>;
    if (typeof o.path !== 'string') return;
    cmd = o.path;
    argv = o.args;
  }
  if (typeof cmd !== 'string' || !Array.isArray(argv)) return;
  let list = argv.filter((a) => typeof a === 'string' || typeof a === 'number').map((a) => String(a));
  let runner = baseName(cmd.trim());
  if (runner === 'cmd') {
    if (!/^\/c$/i.test(list[0] ?? '')) return;
    runner = baseName(list[1] ?? '');
    list = list.slice(2);
  }
  if (!JSON_RUNNERS.has(runner)) return;
  const text = [runner, ...list].join(' ').replace(/\s+/g, ' ').trim();
  const words: Word[] = [{ v: runner, q: false }, ...list.map((v) => ({ v, q: false }))];
  const ctx: LineCtx = { line, text, context: 'json', sink, check };
  handleSegment(words, ctx, 0, `json:${runner}`);
}

function collect(value: unknown, positions: number[], counter: { n: number }, out: Found[], depth: number): void {
  if (depth > 64 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const v of value) collect(v, positions, counter, out, depth + 1);
    return;
  }
  const o = value as Record<string, unknown>;
  for (const key of Object.keys(o)) {
    if (key === 'command') {
      const pos = positions[counter.n++] ?? -1;
      out.push({ command: o.command, args: o.args, pos });
    }
    collect(o[key], positions, counter, out, depth + 1);
  }
}

function tryParse(s: string): unknown {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return undefined;
  }
}

const STRING = /"((?:[^"\\\n]|\\.){0,2000})"/g;

function unescapeJson(s: string): string {
  const v = tryParse(`"${s}"`);
  return typeof v === 'string' ? v : s;
}

/**
 * A10: offset of the `}` that closes the object holding the match (depth counted from `from`, strings skipped),
 * or `limit` when it is not found before `limit`.
 */
function closingBrace(body: string, from: number, limit: number): number {
  let depth = 0;
  for (let i = from; i < limit; i++) {
    const c = body[i];
    if (c === '"') {
      i++;
      while (i < limit && body[i] !== '"' && body[i] !== '\n') i += body[i] === '\\' ? 2 : 1;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) return i;
      depth--;
    }
  }
  return limit;
}

/** D1 fallback: `"command": "<runner>"` followed by an `"args": [ … ]` array, scanned with bounded regexes. */
function regexFallback(body: string, startLine: number, sink: Sink, check: boolean): void {
  const re = /"command"\s*:\s*(?:"((?:[^"\\\n]|\\.){0,500})"|\{\s*"path"\s*:\s*"((?:[^"\\\n]|\\.){0,500})")/g;
  const lineOf = lineIndexer(body);
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = re.exec(body)) !== null && guard++ < 10000) {
    const cmd = unescapeJson(m[1] ?? m[2] ?? '');
    const after = m.index + m[0].length;
    const next = body.indexOf('"command"', after);
    // A10: the args must belong to the command's own object, so the window also ends at the `}` closing it.
    const windowEnd = closingBrace(body, after, Math.min(next < 0 ? body.length : next, after + 4000));
    const seg = body.slice(after, windowEnd);
    const am = /"args"\s*:\s*\[/.exec(seg);
    if (!am) continue;
    const arrStart = am.index + am[0].length;
    const arrEnd = seg.indexOf(']', arrStart);
    if (arrEnd < 0) continue;
    const items: string[] = [];
    for (const sm of seg.slice(arrStart, arrEnd).matchAll(STRING)) items.push(unescapeJson(sm[1] ?? ''));
    runCommand(cmd, items, startLine + lineOf(m.index), sink, check);
  }
}

/**
 * D1/D2: read MCP client config JSON from a code block body whose first line is README line `startLine`.
 * `check` is D3 check mode (A13).
 */
export function scanJson(body: string, startLine: number, sink: Sink, check = false): void {
  if (!/"command"\s*:/.test(body)) return;
  const cleaned = stripJsonNoise(body);
  let value = tryParse(cleaned);
  // Fragments such as `"name": { "command": … }` parse once wrapped in braces.
  if (value === undefined) value = tryParse(`{${cleaned}}`);
  if (value === undefined || value === null || typeof value !== 'object') {
    regexFallback(body, startLine, sink, check);
    return;
  }
  const positions: number[] = [];
  for (const pm of cleaned.matchAll(/"command"\s*:/g)) positions.push(pm.index);
  const found: Found[] = [];
  collect(value, positions, { n: 0 }, found, 0);
  const lineOf = lineIndexer(cleaned);
  for (const f of found) {
    const line = startLine + (f.pos >= 0 ? lineOf(f.pos) : 0);
    runCommand(f.command, f.args, line, sink, check);
  }
}
