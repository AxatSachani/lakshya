import { base } from '$app/paths';

// Browser fetch helper. Strips the SvelteKit base path so /api/* routes go to
// the Express backend (which is unaware of /v2 prefix).
async function http<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const url = path.startsWith('/api') ? path : `${base}${path}`;
  const r = await fetch(url, { ...opts, headers: { Accept: 'application/json', ...(opts.headers || {}) } });
  if (!r.ok) {
    let body = '';
    try { body = await r.text(); } catch { /* ignore */ }
    throw new Error(`${r.status} ${r.statusText} — ${body.slice(0, 200)}`);
  }
  return r.json() as Promise<T>;
}

export const api = {
  get: <T>(path: string) => http<T>(path),
  post: <T>(path: string, body: unknown) => http<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
};
