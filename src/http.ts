// Spine: the only module that touches the network. Owned by the lead.
// - createHttp: real fetch with per-host concurrency, retry/backoff on 429/5xx/network, optional disk cache.
// - createFixtureHttp: replays recorded responses from fixtures/http (tests run offline);
//   with `record`, misses are fetched through the given Http and written to disk.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Http, HttpRequest, HttpResponse } from './types.js';
import { USER_AGENT } from './version.js';

export interface HttpOptions {
  /** Directory for the response cache; omit to disable caching. */
  cacheDir?: string;
  /** Cache time-to-live in ms (default 24 h). */
  ttlMs?: number;
  /** Max in-flight requests per host (default 8). */
  concurrencyPerHost?: number;
  /** Retries after the first attempt for 429/5xx/network errors (default 4). */
  retries?: number;
  /** Base backoff in ms (default 500); doubles each retry, honours Retry-After. */
  backoffMs?: number;
  /** Per-request timeout in ms (default 20 s). */
  timeoutMs?: number;
  /** Extra headers sent to a host, e.g. { 'api.github.com': { authorization: 'bearer …' } }. Never cached or recorded. */
  hostHeaders?: Record<string, Record<string, string>>;
  fetchImpl?: typeof fetch;
}

/** Cache / fixture key: method + url + body. Auth headers are deliberately not part of it. */
export function requestKey(url: string, init?: HttpRequest): string {
  const method = init?.method ?? 'GET';
  return createHash('sha1').update(`${method} ${url}\n${init?.body ?? ''}`).digest('hex');
}

class Semaphore {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface CachedEntry {
  savedAt: number;
  response: HttpResponse;
}

export function createHttp(opts: HttpOptions = {}): Http {
  const ttl = opts.ttlMs ?? 24 * 3600 * 1000;
  const perHost = opts.concurrencyPerHost ?? 8;
  const retries = opts.retries ?? 4;
  const backoff = opts.backoffMs ?? 500;
  const timeout = opts.timeoutMs ?? 20_000;
  const doFetch = opts.fetchImpl ?? fetch;
  const hosts = new Map<string, Semaphore>();
  const inflight = new Map<string, Promise<HttpResponse>>();

  const sem = (host: string) => {
    let s = hosts.get(host);
    if (!s) hosts.set(host, (s = new Semaphore(perHost)));
    return s;
  };

  async function readCache(key: string): Promise<HttpResponse | null> {
    if (!opts.cacheDir) return null;
    try {
      const entry = JSON.parse(await readFile(join(opts.cacheDir, key.slice(0, 2), `${key}.json`), 'utf8')) as CachedEntry;
      return Date.now() - entry.savedAt < ttl ? entry.response : null;
    } catch {
      return null;
    }
  }

  async function writeCache(key: string, response: HttpResponse): Promise<void> {
    if (!opts.cacheDir) return;
    // Cache only answers that are facts: 2xx and 404/410. Errors are retried next run.
    if (!(response.status >= 200 && response.status < 300) && response.status !== 404 && response.status !== 410) return;
    const dir = join(opts.cacheDir, key.slice(0, 2));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${key}.json`), JSON.stringify({ savedAt: Date.now(), response } satisfies CachedEntry));
  }

  async function once(url: string, init?: HttpRequest): Promise<HttpResponse> {
    const host = new URL(url).host;
    const headers: Record<string, string> = { 'user-agent': USER_AGENT, ...(init?.headers ?? {}), ...(opts.hostHeaders?.[host] ?? {}) };
    const res = await doFetch(url, {
      method: init?.method ?? 'GET',
      headers,
      body: init?.body,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeout),
    });
    const outHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    return { status: res.status, url: res.url || url, body: await res.text(), headers: outHeaders };
  }

  async function withRetry(url: string, init?: HttpRequest): Promise<HttpResponse> {
    const host = new URL(url).host;
    let last: HttpResponse = { status: 0, url, body: '', headers: {} };
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        last = await sem(host).run(() => once(url, init));
        if (last.status !== 429 && last.status < 500) return last;
        const ra = Number(last.headers['retry-after']);
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60_000) : backoff * 2 ** attempt);
      } catch {
        last = { status: 0, url, body: '', headers: {} };
        await sleep(backoff * 2 ** attempt);
      }
    }
    return last;
  }

  return {
    async get(url, init) {
      const key = requestKey(url, init);
      const running = inflight.get(key);
      if (running) return running;
      const p = (async () => {
        const cached = await readCache(key);
        if (cached) return cached;
        const res = await withRetry(url, init);
        await writeCache(key, res);
        return res;
      })();
      inflight.set(key, p);
      try {
        return await p;
      } finally {
        inflight.delete(key);
      }
    },
  };
}

export interface FixtureOptions {
  /** When set, a missing fixture is fetched through this Http and saved. Without it a miss returns status 599 and is reported via onMiss. */
  record?: Http;
  onMiss?: (url: string, init?: HttpRequest) => void;
}

/** Offline Http backed by `<dir>/<requestKey>.json` files, each { request, response }. */
export function createFixtureHttp(dir: string, opts: FixtureOptions = {}): Http {
  return {
    async get(url, init) {
      const key = requestKey(url, init);
      const file = join(dir, `${key}.json`);
      try {
        return (JSON.parse(await readFile(file, 'utf8')) as { response: HttpResponse }).response;
      } catch {
        if (!opts.record) {
          opts.onMiss?.(url, init);
          return { status: 599, url, body: `fixture missing for ${init?.method ?? 'GET'} ${url}`, headers: {} };
        }
        const response = await opts.record.get(url, init);
        await mkdir(dir, { recursive: true });
        const request = { method: init?.method ?? 'GET', url, body: init?.body ?? null };
        await writeFile(file, JSON.stringify({ request, response }, null, 1));
        return response;
      }
    },
  };
}

/** In-memory Http for unit tests: map of "METHOD url" (or just url for GET) → partial response. Unknown URLs → 404. */
export function createMapHttp(routes: Record<string, Partial<HttpResponse> & { json?: unknown }>): Http & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async get(url, init) {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${url}`);
      const r = routes[`${method} ${url}`] ?? (method === 'GET' ? routes[url] : undefined);
      if (!r) return { status: 404, url, body: '', headers: {} };
      const body = r.json !== undefined ? JSON.stringify(r.json) : (r.body ?? '');
      return { status: r.status ?? 200, url: r.url ?? url, body, headers: r.headers ?? {} };
    },
  };
}
