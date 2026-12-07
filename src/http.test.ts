import { describe, expect, it } from 'vitest';
import { createFixtureHttp, createHttp, createMapHttp, requestKey } from './http.js';

describe('http spine', () => {
  it('replays recorded fixtures offline', async () => {
    const http = createFixtureHttp('fixtures/http');
    const r = await http.get('https://registry.npmjs.org/cpa-demo-unclaimed');
    expect(r.status).toBe(404);
    const miss = await http.get('https://example.invalid/none');
    expect(miss.status).toBe(599);
  });
  it('retries 5xx then returns the last answer', async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n++;
      return new Response('x', { status: n < 3 ? 503 : 200 });
    }) as typeof fetch;
    const http = createHttp({ fetchImpl, backoffMs: 1 });
    expect((await http.get('https://h.test/a')).status).toBe(200);
    expect(n).toBe(3);
  });
  it('shares concurrent identical requests', async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n++;
      await new Promise((r) => setTimeout(r, 5));
      return new Response('ok');
    }) as typeof fetch;
    const http = createHttp({ fetchImpl });
    await Promise.all([http.get('https://h.test/b'), http.get('https://h.test/b')]);
    expect(n).toBe(1);
  });
  it('map http answers routes and 404s the rest', async () => {
    const http = createMapHttp({ 'https://a.test/x': { json: { ok: 1 } } });
    expect(JSON.parse((await http.get('https://a.test/x')).body)).toEqual({ ok: 1 });
    expect((await http.get('https://a.test/y')).status).toBe(404);
    expect(requestKey('https://a.test/x')).toHaveLength(40);
  });
});
