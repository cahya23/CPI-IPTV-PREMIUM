// CPI IPTV Premium — Cloudflare Pages _worker.js
// Menggantikan server.js: proxy API Xtream + proxy stream (live/film)
// agar bisa jalan di https (Cloudflare Pages) walau server Xtream http.
// Yang TIDAK bisa di Worker: ffmpeg/ffprobe (ubah film ke HLS, cek audio,
// subtitle) — endpoint itu mengembalikan pesan error yang sopan.

const ALLOWED_HOSTS = new Set([
  'uaepwsf.ujikol.com', // server Xtream Cahya — tambah host lain di sini bila ganti provider
]);

const XTREAM_ACTIONS = new Set([
  'get_live_streams',
  'get_vod_streams',
  'get_series',
  'get_live_categories',
  'get_vod_categories',
  'get_series_categories',
]);

const NO_FFMPEG_MSG = 'Fitur ini tidak tersedia di Cloudflare (butuh ffmpeg). Film mp4 tetap bisa diputar langsung.';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function normalizeHost(host) {
  const h = String(host || '').trim().replace(/\/+$/, '');
  if (!h) return '';
  return /^https?:\/\//i.test(h) ? h : 'http://' + h;
}

function hostAllowed(host) {
  try {
    const u = new URL(normalizeHost(host));
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    return ALLOWED_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

async function connectXtream(host, username, password, action) {
  if (!hostAllowed(host)) throw new Error('Host server tidak diizinkan');
  const base = new URL(normalizeHost(host));
  const api = new URL('/player_api.php', base.origin);
  api.searchParams.set('username', username);
  api.searchParams.set('password', password);
  if (action) api.searchParams.set('action', action);
  const r = await fetch(api, { signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error('Server IPTV HTTP ' + r.status);
  return await r.json();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // --- API login (GET) ---
    if (request.method === 'GET' && url.pathname === '/api/login') {
      try {
        const data = await connectXtream(
          url.searchParams.get('host'),
          url.searchParams.get('username'),
          url.searchParams.get('password')
        );
        if (!data.user_info) throw new Error('Data akun tidak valid');
        return json({ success: true, user_info: data.user_info });
      } catch (e) {
        return json({ error: e.message }, 400);
      }
    }

    // --- API lain (POST) ---
    if (request.method === 'POST' && url.pathname.startsWith('/api/')) {
      let input = {};
      try { input = await request.json(); } catch { return json({ success: false, error: 'Data tidak valid' }, 400); }

      if (url.pathname === '/api/xtream') {
        try {
          if (!XTREAM_ACTIONS.has(input.action)) throw new Error('Kategori tidak valid');
          const data = await connectXtream(input.host, input.username, input.password, input.action);
          return json({ success: true, data });
        } catch (e) {
          return json({ success: false, error: e.message }, 400);
        }
      }

      // Endpoint ffmpeg/ffprobe: tidak tersedia di Worker
      if (['/api/audio-info', '/api/subtitles', '/api/subtitle-convert', '/api/movie-hls/start'].includes(url.pathname)) {
        return json({ success: false, error: NO_FFMPEG_MSG }, 400);
      }

      return json({ success: false, error: 'Endpoint tidak dikenal' }, 404);
    }

    // --- Proxy stream: /stream/<http|https>/<host>[:port]/<path...> ---
    if (request.method === 'GET' && url.pathname.startsWith('/stream/')) {
      const parts = url.pathname.split('/').filter(Boolean); // ['stream', scheme, host, ...path]
      const scheme = parts[1];
      const host = parts[2];
      const rest = parts.slice(3).join('/');
      if (!['http', 'https'].includes(scheme) || !host || !rest) {
        return new Response('Alamat stream tidak valid', { status: 400 });
      }
      if (!ALLOWED_HOSTS.has(host.split(':')[0])) {
        return new Response('Host stream tidak diizinkan', { status: 403 });
      }
      const target = scheme + '://' + host + '/' + rest + url.search;
      const headers = new Headers();
      const range = request.headers.get('Range');
      if (range) headers.set('Range', range);
      try {
        const upstream = await fetch(target, { headers, signal: AbortSignal.timeout(25000) });
        const out = new Headers();
        for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
          const v = upstream.headers.get(name);
          if (v) out.set(name, v);
        }
        out.set('Cache-Control', 'no-store');
        out.set('Access-Control-Allow-Origin', '*');
        return new Response(upstream.body, { status: upstream.status, headers: out });
      } catch (e) {
        return new Response('Stream gagal diambil: ' + e.message, { status: 502 });
      }
    }

    // --- Selain itu: file statis dari public/ ---
    return env.ASSETS.fetch(request);
  },
};
