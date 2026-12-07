// Slice A owns this directory. Contract: DEFINITIONS.md D1–D5.
import { normalizeName } from '../names.js';
import type {
  CodeContext,
  ExtractedCommand,
  ExtractionResult,
  Occurrence,
  PipeToShell,
  SkipReason,
  SkippedCommand,
} from '../types.js';
import { scanJson } from './json.js';
import { capNesting, needsFallback, walkFencesOnly, walkRegions, type Region } from './markdown.js';
import { isMutableUrl, logicalLines, processLine, type CommandHit, type Sink } from './shell.js';

const MAX_TEXT = 300;

function clip(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) : t;
}

/** Collects hits and applies D4/D5 dedupe: one entry per (ecosystem, normalizedName) / per URL, all occurrences kept. */
class Collector implements Sink {
  private readonly commands = new Map<string, ExtractedCommand>();
  private readonly occKeys = new Map<string, Set<string>>();
  private readonly pipes = new Map<string, PipeToShell>();
  private readonly pipeOccKeys = new Map<string, Set<string>>();
  private readonly skipped: SkippedCommand[] = [];
  private readonly skipKeys = new Set<string>();
  /** Every hit from one line carries the same text: clip it once per line, so a line with many packages stays linear. */
  private lastText: string | null = null;
  private lastClip = '';

  private clipOnce(text: string): string {
    if (text !== this.lastText) {
      this.lastText = text;
      this.lastClip = clip(text);
    }
    return this.lastClip;
  }

  command(hit: CommandHit): void {
    const normalizedName = normalizeName(hit.ecosystem, hit.name);
    const key = `${hit.ecosystem}:${normalizedName}`;
    const occ: Occurrence = { line: hit.line, text: this.clipOnce(hit.text), context: hit.context, pinned: hit.pinned };
    const occKey = `${occ.line}\u0000${occ.context}\u0000${occ.text}`;
    const existing = this.commands.get(key);
    if (!existing) {
      this.commands.set(key, {
        kind: 'registry',
        ecosystem: hit.ecosystem,
        name: hit.name,
        normalizedName,
        version: hit.version,
        pinned: hit.pinned,
        runner: hit.runner,
        occurrences: [occ],
      });
      this.occKeys.set(key, new Set([occKey]));
      return;
    }
    existing.pinned = existing.pinned && hit.pinned;
    const seen = this.occKeys.get(key)!;
    if (!seen.has(occKey)) {
      seen.add(occKey);
      existing.occurrences.push(occ);
    } else {
      // Same line used twice (`npx srv@1.2.3 || npx srv`): keep true/false only when both uses agree.
      const prev = existing.occurrences.find((o) => `${o.line}\u0000${o.context}\u0000${o.text}` === occKey);
      if (prev && prev.pinned !== hit.pinned) prev.pinned = null;
    }
  }

  pipe(url: string, line: number, text: string, context: CodeContext): void {
    const occ: Occurrence = { line, text: clip(text), context };
    const occKey = `${occ.line}\u0000${occ.context}\u0000${occ.text}`;
    const existing = this.pipes.get(url);
    if (!existing) {
      this.pipes.set(url, { kind: 'pipe-to-shell', url, mutable: isMutableUrl(url), occurrences: [occ] });
      this.pipeOccKeys.set(url, new Set([occKey]));
      return;
    }
    const seen = this.pipeOccKeys.get(url)!;
    if (!seen.has(occKey)) {
      seen.add(occKey);
      existing.occurrences.push(occ);
    }
  }

  skip(reason: SkipReason, raw: string, line: number): void {
    const r = clip(raw);
    const key = `${reason}\u0000${line}\u0000${r}`;
    if (this.skipKeys.has(key)) return;
    this.skipKeys.add(key);
    this.skipped.push({ kind: 'skipped', reason, raw: r, line });
  }

  result(): ExtractionResult {
    return {
      commands: [...this.commands.values()],
      pipeToShell: [...this.pipes.values()],
      skipped: this.skipped,
    };
  }
}

/** `check` is D3 check mode (A13): set only by `extractCommandLine`. */
function processRegion(r: Region, sink: Sink, check = false): void {
  try {
    if (r.kind === 'inline') {
      const text = r.text.trim();
      if (text) processLine(text, { line: r.line, text, context: r.context, sink, check });
      return;
    }
    for (const l of logicalLines(r.text, r.lang, r.line)) {
      processLine(l.text, { line: l.line, text: l.text, context: r.context, sink, check });
    }
    scanJson(r.text, r.line, sink, check);
  } catch {
    // never throw: a region that cannot be read contributes nothing
  }
}

function asText(input: unknown): string {
  if (typeof input === 'string') return input.replace(/\r\n?/g, '\n');
  if (input === null || input === undefined) return '';
  try {
    return String(input).replace(/\r\n?/g, '\n');
  } catch {
    return '';
  }
}

/** Extract registry commands, pipe-to-shell commands and skipped items from a README (D1–D5). Pure; never throws. */
export function extract(markdown: string): ExtractionResult {
  const sink = new Collector();
  try {
    const src = capNesting(asText(markdown));
    try {
      // A7: inputs that make the lexer take seconds (very large, extreme container-marker density, long list-item
      // paragraphs) are read as fences + inline code instead.
      if (needsFallback(src)) walkFencesOnly(src, (r) => processRegion(r, sink));
      else walkRegions(src, (r) => processRegion(r, sink));
    } catch {
      // The Markdown lexer failed (e.g. pathological nesting): fall back to fenced blocks only.
      const fallback = new Collector();
      try {
        walkFencesOnly(src, (r) => processRegion(r, fallback));
        return fallback.result();
      } catch {
        return sink.result();
      }
    }
  } catch {
    // fall through with whatever was collected
  }
  return sink.result();
}

/** Extract from one shell command line or snippet, treated as the body of a shell code block (used by `check`). Line numbers start at 1. */
export function extractCommandLine(text: string): ExtractionResult {
  const sink = new Collector();
  try {
    processRegion({ kind: 'block', text: asText(text), lang: 'bash', line: 1, context: 'fence' }, sink, true);
  } catch {
    // never throw
  }
  return sink.result();
}
