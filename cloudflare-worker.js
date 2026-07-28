/**
 * Family Cookbook — recipe fetch relay
 * ------------------------------------
 * A browser can't read another website's HTML unless that site sends CORS headers,
 * and recipe sites don't. This Worker fetches the page server-side (where CORS
 * doesn't apply) and hands it back with headers your app is allowed to read.
 *
 * Deploy: dash.cloudflare.com → Workers & Pages → Create → Start from Hello World
 *         → Deploy → Edit code → paste this over everything → Deploy.
 * Then copy your https://<name>.<subdomain>.workers.dev URL into the cookbook's
 * Preferences → "Recipe fetch relay" field.
 *
 * Usage: https://<your-worker-url>/?url=https://example.com/some-recipe
 *
 * Free tier covers 100,000 requests/day — a family cookbook will use a handful.
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Max-Age': '86400'
};

// Don't let the Worker be used to poke at internal addresses.
const BLOCKED_HOST = /^(localhost$|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|.*\.internal$|.*\.local$)/i;

const reply = (body, status, extra) =>
  new Response(body, { status, headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8', ...extra } });

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (request.method !== 'GET') return reply('Only GET is supported.', 405);

    const target = new URL(request.url).searchParams.get('url');
    if (!target) return reply('Add ?url=<recipe page address> to this address.', 400);

    let dest;
    try { dest = new URL(target); }
    catch { return reply('That is not a valid web address.', 400); }

    if (dest.protocol !== 'http:' && dest.protocol !== 'https:')
      return reply('Only http and https addresses are allowed.', 400);
    if (BLOCKED_HOST.test(dest.hostname))
      return reply('That address is not allowed.', 403);

    try {
      // Plenty of recipe sites serve a stripped page (or a block page) to unknown clients.
      const res = await fetch(dest.toString(), {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
                        '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9'
        },
        redirect: 'follow',
        cf: { cacheTtl: 300, cacheEverything: true }   // same recipe twice in 5 min = one fetch
      });

      const body = await res.text();
      return reply(body, res.ok ? 200 : res.status, { 'X-Relay-Status': String(res.status) });
    } catch (err) {
      return reply('Could not reach that site: ' + err.message, 502);
    }
  }
};
