// Keeps the dashboard API reachable only from this computer's own browser.
//
// The API can place and close real broker orders (auto-trade in live mode, the kill switch),
// so it must never be reachable from the local network or from another website:
//   - the server listens on 127.0.0.1 unless HOST says otherwise (see server.js);
//   - requests whose Host header isn't a local name are refused, which stops DNS-rebinding
//     pages from talking to it;
//   - write requests (anything but GET/HEAD/OPTIONS) must come from the dashboard itself:
//     a browser request from another site is refused by its Origin / Sec-Fetch-Site headers.
//
// ALLOWED_HOSTS (comma-separated host names) adds names, e.g. a hostname you set up yourself.

const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function extraHosts() {
  return (process.env.ALLOWED_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

export function hostnameOf(hostHeader) {
  if (!hostHeader) return '';
  const h = String(hostHeader).trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1); // [::1]:3737 -> [::1]
  return h.split(':')[0];
}

export function isAllowedHost(hostHeader, extra = extraHosts()) {
  const name = hostnameOf(hostHeader);
  return LOCAL_NAMES.has(name) || extra.includes(name);
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isCrossSiteWrite(req, extra = extraHosts()) {
  if (SAFE_METHODS.has(req.method)) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    try {
      return !isAllowedHost(new URL(origin).host, extra);
    } catch {
      return true;
    }
  }
  return origin === 'null';
}

export function localOnly() {
  return (req, res, next) => {
    if (!isAllowedHost(req.headers.host)) {
      return res.status(421).json({ error: 'This dashboard only answers on localhost (see ALLOWED_HOSTS).' });
    }
    if (isCrossSiteWrite(req)) {
      return res.status(403).json({ error: 'Cross-site request refused.' });
    }
    next();
  };
}
