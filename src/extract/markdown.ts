// Slice A. D1 regions: fenced/indented code blocks (incl. nested in lists and blockquotes), inline code spans,
// and the contents of `<pre>` / `<code>` HTML. Prose is never read.
import { Lexer, type Token, type Tokens } from 'marked';
import type { CodeContext } from '../types.js';

export interface Region {
  kind: 'block' | 'inline';
  text: string;
  /** Lowercased first word of the info string ('' when none). */
  lang: string;
  /** README line of the region's first line (1-based). */
  line: number;
  context: CodeContext;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8}|#39);/gi, (m, e: string) => {
    const low = e.toLowerCase();
    if (low in ENTITIES) return ENTITIES[low]!;
    try {
      if (low.startsWith('#x')) return String.fromCodePoint(parseInt(low.slice(2), 16));
      if (low.startsWith('#')) return String.fromCodePoint(parseInt(low.slice(1), 10));
    } catch {
      return m;
    }
    return m;
  });
}

/**
 * D1: blank every `<!-- … -->` span (each character except newlines becomes a space). Same length and same newlines,
 * so offsets and line numbers are unchanged. An unclosed `<!--` is left as is. Linear time.
 */
export function blankComments(s: string): string {
  let i = s.indexOf('<!--');
  if (i < 0) return s;
  let out = '';
  let last = 0;
  while (i >= 0) {
    const close = s.indexOf('-->', i + 4);
    if (close < 0) break;
    const end = close + 3;
    out += s.slice(last, i) + s.slice(i, end).replace(/[^\n]/g, ' ');
    last = end;
    i = s.indexOf('<!--', end);
  }
  return out + s.slice(last);
}

function stripTags(s: string): string {
  return s.replace(/<[^<>]{0,2000}>/g, '');
}

class LineMap {
  private readonly starts: number[] = [0];
  constructor(private readonly src: string) {
    for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) this.starts.push(i + 1);
  }
  /** 1-based line of offset `pos`. */
  lineAt(pos: number): number {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }
  /** Offset of the start of 1-based line `line` (clamped). */
  startOf(line: number): number {
    const i = Math.max(0, Math.min(this.starts.length - 1, line - 1));
    return this.starts[i]!;
  }
  get length(): number {
    return this.src.length;
  }
}

const MAX_MISSES = 500;

const MAX_CONTAINER_DEPTH = 8;
/** One container marker at a line start: blockquote `>` or a list marker (`-`, `*`, `+`, `1.`, `1)`) followed by a space. */
const CONTAINER_UNIT = /[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$))/g;
const DEEP_CONTAINERS = new RegExp(`^(?:${CONTAINER_UNIT.source}){${MAX_CONTAINER_DEPTH + 1},}`, 'gm');

const MAX_INDENT = 32;
const DEEP_INDENT = new RegExp(`^[ \\t]{${MAX_INDENT + 1},}`, 'gm');

/**
 * Bound the nesting the Markdown lexer has to recurse through, which otherwise takes seconds or crashes the process
 * on hostile input: container markers (blockquotes, list markers) written on one line are capped at 32, and leading
 * whitespace at 32 columns (16+ levels of indented lists). Only characters inside a line change, so line numbers
 * are unchanged; code lines are trimmed before reading, so their content is unaffected. No real README nests this deep.
 */
export function capNesting(src: string): string {
  const capped = src.replace(DEEP_CONTAINERS, (run) => {
    CONTAINER_UNIT.lastIndex = 0;
    let end = 0;
    for (let n = 0; n < MAX_CONTAINER_DEPTH; n++) {
      const u = CONTAINER_UNIT.exec(run);
      if (!u) break;
      end = CONTAINER_UNIT.lastIndex;
    }
    return run.slice(0, end) + ' ';
  });
  return capped.replace(DEEP_INDENT, ' '.repeat(MAX_INDENT));
}

/** Container markers (blockquote / list) at line starts above which the Markdown lexer is too slow (A7). */
const MAX_CONTAINER_MARKERS = 100_000;
const CONTAINER_RUN = new RegExp(`^(?:${CONTAINER_UNIT.source})+`, 'gm');

/**
 * True when the README has so many container markers at line starts (blockquote `>`, list markers) that the Markdown
 * lexer would take seconds: the caller then reads it with `walkFencesOnly`. No real README comes near the limit.
 * Linear: runs are already capped at 8 markers per line by `capNesting`.
 */
export function extremeListDensity(src: string): boolean {
  let total = 0;
  CONTAINER_RUN.lastIndex = 0;
  for (let m = CONTAINER_RUN.exec(src); m !== null; m = CONTAINER_RUN.exec(src)) {
    if (m[0].length === 0) {
      CONTAINER_RUN.lastIndex++;
      continue;
    }
    let units = 0;
    for (let i = 0; i < m[0].length; i++) {
      const c = m[0].charCodeAt(i);
      const prev = i === 0 ? 32 : m[0].charCodeAt(i - 1);
      if (c !== 32 && c !== 9 && (c === 62 || prev === 32 || prev === 9 || prev === 62)) units++;
    }
    total += units;
    if (total > MAX_CONTAINER_MARKERS) return true;
  }
  return false;
}

/** Above these sizes the README is read with `walkFencesOnly` (the lexer's cost grows faster than linearly). */
const MAX_LEXED_CHARS = 1_000_000;
const MAX_LEXED_LINES = 20_000;
/** Consecutive non-blank lines in one list-item paragraph above which marked's list tokenizer goes quadratic. */
const MAX_ITEM_PARAGRAPH_LINES = 500;
const LIST_MARKER_LINE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const QUOTE_PREFIX = /^(?:[ \t]*>)+/;

/**
 * True when a list item holds a paragraph (lazy or indented continuation lines) longer than
 * `MAX_ITEM_PARAGRAPH_LINES`: marked's list tokenizer is quadratic in that length. Linear pre-scan.
 */
export function longListParagraph(src: string): boolean {
  let inList = false;
  let run = 0;
  let prevBlank = true;
  let start = 0;
  while (start <= src.length) {
    let end = src.indexOf('\n', start);
    if (end < 0) end = src.length;
    let l = src.slice(start, end);
    start = end + 1;
    if (l.includes('>')) l = l.replace(QUOTE_PREFIX, '');
    if (l.trim() === '') {
      run = 0;
      prevBlank = true;
      continue;
    }
    if (LIST_MARKER_LINE.test(l)) {
      inList = true;
      run = 1;
    } else {
      if (prevBlank && l.charCodeAt(0) !== 32 && l.charCodeAt(0) !== 9) inList = false; // an unindented paragraph ends the list
      run++;
      if (inList && run > MAX_ITEM_PARAGRAPH_LINES) return true;
    }
    prevBlank = false;
  }
  return false;
}

/** A7: read this README with `walkFencesOnly` instead of the Markdown lexer. */
export function needsFallback(src: string): boolean {
  if (src.length > MAX_LEXED_CHARS) return true;
  let lines = 1;
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) if (++lines > MAX_LEXED_LINES) return true;
  return extremeListDensity(src) || longListParagraph(src);
}

/** Walk the README's code regions in document order and hand each to `emit`. `src` should already be capNesting'd. */
export function walkRegions(src: string, emit: (r: Region) => void): void {
  const lines = new LineMap(src);
  // Block structure only. Inline code is found by `inlineCodes` (linear); the lexer's inline pass is not run because
  // its emphasis handling is quadratic on some inputs (e.g. 100 KB of `***a` takes seconds).
  const tokens = new Lexer({ gfm: true }).blockTokens(src, []);

  let cursor = 0;
  let end = src.length;
  let misses = 0;
  const find = (needle: string): number => {
    if (!needle || misses > MAX_MISSES) return -1;
    const p = src.indexOf(needle, cursor);
    if (p < 0 || p >= end) {
      misses++;
      return -1;
    }
    return p;
  };

  const emitCode = (tok: Tokens.Code): void => {
    const text = tok.text ?? '';
    const lang = (tok.lang ?? '').trim().split(/[\s{,]/)[0]!.toLowerCase().replace(/^\./, '');
    const indented = (tok as { codeBlockStyle?: string }).codeBlockStyle === 'indented';
    const bodyLines = text.split('\n');
    let firstLine: number;
    if (!indented) {
      const fence = (tok.raw ?? '').split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
      const p = find(fence);
      firstLine = (p >= 0 ? lines.lineAt(p) : lines.lineAt(cursor)) + 1;
      // Move past the closing fence so the next block's opening fence is not matched against it.
      const marker = /^(`{3,}|~{3,})/.exec(fence)?.[1];
      cursor = Math.max(cursor, lines.startOf(firstLine + bodyLines.length));
      const close = marker ? find(marker) : -1;
      if (close >= 0 && lines.lineAt(close) <= firstLine + bodyLines.length + 1) cursor = close + marker!.length;
    } else {
      const idx = bodyLines.findIndex((l) => l.trim() !== '');
      const p = idx >= 0 ? find(bodyLines[idx]!.trim()) : -1;
      firstLine = (p >= 0 ? lines.lineAt(p) : lines.lineAt(cursor)) - Math.max(0, idx);
    }
    cursor = Math.max(cursor, lines.startOf(firstLine + bodyLines.length));
    emit({ kind: 'block', text, lang, line: firstLine, context: indented ? 'indented' : 'fence' });
  };

  const emitInline = (text: string, raw: string, context: CodeContext, inTable: boolean): void => {
    // In table cells the lexer has already turned `\|` into `|`; the source still has `\|`.
    const escaped = raw.includes('|') ? raw.replace(/\|/g, '\\|') : null;
    const needles = escaped ? (inTable ? [escaped, raw] : [raw, escaped]) : [raw];
    let p = -1;
    let used = raw;
    for (const n of needles) {
      p = find(n);
      if (p >= 0) {
        used = n;
        break;
      }
    }
    const line = p >= 0 ? lines.lineAt(p) : lines.lineAt(cursor);
    if (p >= 0) cursor = p + used.length;
    emit({ kind: 'inline', text: text.replace(/\s*\n\s*/g, ' '), lang: '', line, context });
  };

  /** `<pre>` and `<code>` contents inside an HTML block. Linear scan; an unclosed tag stops the scan. */
  const emitHtmlBlock = (rawIn: string): void => {
    const p0 = find(rawIn.split('\n').find((l) => l.trim() !== '')?.trim() ?? '');
    const base = p0 >= 0 ? p0 : cursor;
    const baseLine = lines.lineAt(base);
    // D1: nothing inside an HTML comment is read (same length, so line counts below are unchanged).
    const raw = blankComments(rawIn);
    const lower = raw.toLowerCase();
    const pres: [number, number][] = [];
    for (let i = lower.indexOf('<pre'); i >= 0; ) {
      const open = lower.indexOf('>', i);
      if (open < 0) break;
      const close = lower.indexOf('</pre', open);
      if (close < 0) break;
      const inner = raw.slice(open + 1, close);
      pres.push([i, close]);
      const text = decodeEntities(stripTags(inner)).replace(/^\n/, '');
      const startLine = baseLine + countNl(raw, 0, open + 1) + (inner.startsWith('\n') ? 1 : 0);
      emit({ kind: 'block', text, lang: '', line: startLine, context: 'html' });
      i = lower.indexOf('<pre', close);
    }
    for (let i = lower.indexOf('<code'); i >= 0; ) {
      const open = lower.indexOf('>', i);
      if (open < 0) break;
      const close = lower.indexOf('</code', open);
      if (close < 0) break;
      if (!pres.some(([a, b]) => i > a && i < b)) {
        const inner = raw.slice(open + 1, close);
        const text = decodeEntities(stripTags(inner));
        const startLine = baseLine + countNl(raw, 0, open + 1);
        if (text.includes('\n')) emit({ kind: 'block', text: text.replace(/^\n/, ''), lang: '', line: startLine + (text.startsWith('\n') ? 1 : 0), context: 'html' });
        else emit({ kind: 'inline', text, lang: '', line: startLine, context: 'html' });
      }
      i = lower.indexOf('<code', close);
    }
    if (p0 >= 0) cursor = Math.max(cursor, p0 + 1);
  };

  const emitInlines = (text: string | undefined, inTable: boolean): void => {
    if (!text) return;
    for (const c of inlineCodes(blankComments(text))) emitInline(c.text, c.raw, c.context, inTable);
  };

  const visitBlocks = (toks: Token[] | undefined, depth: number): void => {
    if (!toks || depth > 200) return;
    for (const t of toks) visit(t, depth + 1);
  };

  const visit = (t: Token, depth: number): void => {
    if (depth > 200) return;
    switch (t.type) {
      case 'code':
        emitCode(t as Tokens.Code);
        return;
      case 'html':
        emitHtmlBlock(t.raw);
        return;
      case 'paragraph':
      case 'text':
      case 'heading':
        emitInlines((t as { text?: string }).text, false);
        return;
      case 'table': {
        const tt = t as Tokens.Table;
        for (const cell of tt.header ?? []) emitInlines(cell.text, true);
        for (const row of tt.rows ?? []) for (const cell of row) emitInlines(cell.text, true);
        return;
      }
      case 'list':
        for (const item of (t as Tokens.List).items ?? []) visitBlocks(item.tokens, depth + 1);
        return;
      default: {
        const kids = (t as { tokens?: Token[] }).tokens;
        if (Array.isArray(kids)) visitBlocks(kids, depth + 1);
      }
    }
  };

  let off = 0;
  for (const t of tokens) {
    const raw = t.raw ?? '';
    let start = off;
    if (!src.startsWith(raw, off)) {
      const p = src.indexOf(raw, off);
      if (p >= 0) start = p;
    }
    cursor = Math.max(cursor, start);
    end = Math.min(src.length, start + raw.length);
    if (end <= cursor) end = src.length;
    visit(t, 0);
    off = start + raw.length;
  }
}

export interface InlineCode {
  text: string;
  /** The span as it appears in the block text (used to find its README line). */
  raw: string;
  context: CodeContext;
}

/**
 * Inline code in one block's text, in document order: backtick code spans (a run of n backticks closes at the next
 * run of exactly n) and `<code>…</code>` HTML outside code spans. Linear time.
 */
export function inlineCodes(text: string): InlineCode[] {
  const found: { at: number; code: InlineCode }[] = [];
  const spans: [number, number][] = [];
  if (text.includes('`')) {
    const pos: number[] = [];
    const len: number[] = [];
    /** D1: the run is preceded by an odd number of backslashes, so its first backtick is escaped and cannot open a span. */
    const esc: boolean[] = [];
    for (let i = text.indexOf('`'); i >= 0; ) {
      let j = i;
      while (text.charCodeAt(j) === 96) j++;
      let b = 0;
      while (i - b - 1 >= 0 && text.charCodeAt(i - b - 1) === 92) b++;
      pos.push(i);
      len.push(j - i);
      esc.push(b % 2 === 1);
      i = text.indexOf('`', j);
    }
    const byLen = new Map<number, number[]>();
    for (let k = 0; k < len.length; k++) {
      const list = byLen.get(len[k]!);
      if (list) list.push(k);
      else byLen.set(len[k]!, [k]);
    }
    const ptr = new Map<number, number>();
    let k = 0;
    while (k < pos.length) {
      if (esc[k]) {
        // An escaped backtick does not open a code span (it can still close one, which is handled below via `m`).
        k++;
        continue;
      }
      const n = len[k]!;
      const list = byLen.get(n)!;
      let p = ptr.get(n) ?? 0;
      while (p < list.length && list[p]! <= k) p++;
      ptr.set(n, p);
      if (p >= list.length) {
        k++;
        continue;
      }
      const m = list[p]!;
      const start = pos[k]!;
      const endPos = pos[m]! + n;
      let content = text.slice(start + n, pos[m]!).replace(/\n/g, ' ');
      if (content.length > 1 && content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '') content = content.slice(1, -1);
      found.push({ at: start, code: { text: content, raw: text.slice(start, endPos), context: 'inline' } });
      spans.push([start, endPos]);
      k = m + 1;
    }
  }
  const lower = text.toLowerCase();
  let s = 0;
  for (let i = lower.indexOf('<code'); i >= 0; ) {
    const after = lower[i + 5];
    if (after !== '>' && after !== ' ' && after !== '\t' && after !== '\n') {
      i = lower.indexOf('<code', i + 5);
      continue;
    }
    while (s < spans.length && spans[s]![1] <= i) s++;
    if (s < spans.length && spans[s]![0] <= i) {
      i = lower.indexOf('<code', spans[s]![1]);
      continue;
    }
    const open = lower.indexOf('>', i);
    if (open < 0) break;
    const close = lower.indexOf('</code', open);
    if (close < 0) break;
    const inner = text.slice(open + 1, close);
    found.push({ at: i, code: { text: decodeEntities(stripTags(inner)).replace(/\s*\n\s*/g, ' '), raw: inner, context: 'html' } });
    i = lower.indexOf('<code', close);
  }
  found.sort((a, b) => a.at - b.at);
  return found.map((f) => f.code);
}

function countNl(s: string, from: number, to: number): number {
  let n = 0;
  for (let i = s.indexOf('\n', from); i >= 0 && i < to; i = s.indexOf('\n', i + 1)) n++;
  return n;
}

/** A fence opener after any container prefix (blockquote `>`, list markers, indentation). */
const FENCE_OPEN = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)))*[ \t]*(`{3,}|~{3,})[ \t]*([^\s`]*)/;

/**
 * Fallback when the Markdown lexer fails or would be too slow (A7): fenced blocks found line by line, plus a linear
 * inline-code scan of the text between them (one paragraph at a time). HTML comments are skipped. Indented code and
 * HTML `<pre>` blocks are not read on this path.
 */
export function walkFencesOnly(src: string, emit: (r: Region) => void): void {
  const ls = src.split('\n');
  let para: string[] = [];
  let paraLine = 1;
  const flush = (): void => {
    if (para.length === 0) return;
    const text = blankComments(para.join('\n'));
    para = [];
    if (!text.includes('`') && !text.toLowerCase().includes('<code')) return;
    let cursor = 0;
    for (const c of inlineCodes(text)) {
      const p = text.indexOf(c.raw, cursor);
      const at = p >= 0 ? p : cursor;
      if (p >= 0) cursor = p + c.raw.length;
      emit({ kind: 'inline', text: c.text.replace(/\s*\n\s*/g, ' '), lang: '', line: paraLine + countNl(text, 0, at), context: c.context });
    }
  };
  let inComment = false;
  let i = 0;
  while (i < ls.length) {
    const l = ls[i]!;
    if (inComment) {
      if (l.includes('-->')) inComment = false;
      i++;
      continue;
    }
    const m = FENCE_OPEN.exec(l);
    if (!m) {
      if (l.trim() === '') {
        flush();
      } else if (/^[ \t]*<!--/.test(l) && !l.includes('-->', l.indexOf('<!--') + 4)) {
        flush();
        inComment = true;
      } else {
        if (para.length === 0) paraLine = i + 1;
        para.push(l);
      }
      i++;
      continue;
    }
    flush();
    const fence = m[1]!;
    const lang = (m[2] ?? '').toLowerCase();
    const body: string[] = [];
    let j = i + 1;
    for (; j < ls.length; j++) {
      if (ls[j]!.trim().replace(/^(?:>[ \t]*)+/, '').startsWith(fence)) break;
      body.push(ls[j]!);
    }
    emit({ kind: 'block', text: body.join('\n'), lang, line: i + 2, context: 'fence' });
    i = j + 1;
  }
  flush();
}
