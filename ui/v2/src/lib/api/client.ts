import { base } from '$app/paths';

// Browser fetch helper with:
//   1. In-flight de-duplication — concurrent identical GETs share the same
//      promise, so 8 components on the Trade tab all asking for /api/chain/NIFTY
//      on mount fire ONE network request, not 8.
//   2. Short-TTL response cache — repeat GETs within `DEFAULT_TTL_MS` return
//      the cached JSON instantly, no network call. Massive win for tab-switch
//      back (return to Trade tab after peeking Ideas → renders immediately).
//   3. Poll-friendly: TTL is short enough (4s) that a 5s poll always hits
//      the network on its next tick. Any caller that needs guaranteed-fresh
//      data can pass `{ cache: false }` or `{ cache: 0 }` to bypass entirely.
//
// The cache lives per-page-load (JS module state). Hard reload clears it —
// that's intentional so users get a fully fresh view on Ctrl+R.

const DEFAULT_TTL_MS = 4000;

interface CachedResponse<T = unknown> {
  data: T;
  at: number;
}
interface Opts extends RequestInit {
  cache?: boolean | number;   // false = bypass; true = default TTL; number = custom ms
}

const _cache = new Map<string, CachedResponse>();
const _inflight = new Map<string, Promise<unknown>>();

function _ttlOf(opts?: Opts): number {
  if (opts?.cache === false || opts?.cache === 0) return 0;
  if (typeof opts?.cache === 'number') return opts.cache;
  return DEFAULT_TTL_MS;
}

async function http<T>(path: string, opts: Opts = {}): Promise<T> {
  const url = path.startsWith('/api') ? path : `${base}${path}`;
  const method = String(opts.method || 'GET').toUpperCase();
  const ttl = _ttlOf(opts);

  // Cache + dedupe only for cacheable GETs. Everything else (POST/PATCH/DELETE,
  // or GET with cache disabled) goes straight to fetch.
  const cacheable = method === 'GET' && ttl > 0;

  if (cacheable) {
    // Serve from cache if fresh.
    const hit = _cache.get(url);
    if (hit && Date.now() - hit.at < ttl) return hit.data as T;
    // Dedupe: return the in-flight promise if one exists for the same URL.
    const pending = _inflight.get(url);
    if (pending) return pending as Promise<T>;
  }

  const p = (async () => {
    const r = await fetch(url, {
      ...opts,
      headers: { Accept: 'application/json', ...(opts.headers || {}) },
    });
    if (!r.ok) {
      let body = '';
      try { body = await r.text(); } catch { /* ignore */ }
      throw new Error(`${r.status} ${r.statusText} — ${body.slice(0, 200)}`);
    }
    const data = (await r.json()) as T;
    if (cacheable) _cache.set(url, { data, at: Date.now() });
    return data;
  })();

  if (cacheable) {
    _inflight.set(url, p);
    // Clean up in-flight entry when the promise settles either way.
    p.finally(() => { _inflight.delete(url); }).catch(() => { /* swallow — original caller sees the error */ });
  }
  return p;
}

// Escape hatch: clear all cached entries or entries whose URL matches a pattern.
// Useful when the user hits a "refresh" button or after an action that mutates
// something the cache would return stale data for.
export function invalidateCache(match?: string | RegExp) {
  if (!match) { _cache.clear(); return; }
  const test = typeof match === 'string'
    ? (u: string) => u.includes(match)
    : (u: string) => match.test(u);
  for (const key of _cache.keys()) if (test(key)) _cache.delete(key);
}

export const api = {
  get: <T>(path: string, opts?: Opts) => http<T>(path, opts),
  post: <T>(path: string, body: unknown, opts?: Opts) =>
    http<T>(path, { ...(opts || {}), method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
};
