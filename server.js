const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const PORT = process.env.PORT || process.env.SERVER_PORT || 3000;
const hlsJobs = new Map();
const actions = [
  'get_live_streams',
  'get_vod_streams',
  'get_series',
  'get_live_categories',
  'get_vod_categories',
  'get_series_categories'
];

async function connectXtream(host, username, password, action) {
  const base = new URL(host);
  if (!['http:', 'https:'].includes(base.protocol)) {
    throw new Error('Server URL tidak valid');
  }

  const api = new URL('/player_api.php', base.origin);
  api.searchParams.set('username', username);
  api.searchParams.set('password', password);
  if (action) api.searchParams.set('action', action);

  const response = await fetch(api, {
    signal: AbortSignal.timeout(180000)
  });

  if (!response.ok) throw new Error('Server IPTV HTTP ' + response.status);
  return await response.json();
}

function makeMovieUrl(input) {
  const base = new URL(input.host);

  if (!['http:', 'https:'].includes(base.protocol)) {
    throw new Error('Alamat server tidak valid');
  }

  if (!/^\d+$/.test(String(input.stream_id || ''))) {
    throw new Error('ID film tidak valid');
  }

  if (!/^[a-zA-Z0-9]+$/.test(String(input.extension || 'mkv'))) {
    throw new Error('Format film tidak valid');
  }

  if (!input.username || !input.password) {
    throw new Error('Akun belum lengkap');
  }

  return new URL(
    '/movie/' + encodeURIComponent(input.username) + '/' +
    encodeURIComponent(input.password) + '/' +
    input.stream_id + '.' + input.extension,
    base.origin
  ).toString();
}
function startMovieHls(input) {
  return new Promise((resolve, reject) => {
    let source;

    try {
      source = makeMovieUrl(input);
    } catch (err) {
      reject(err);
      return;
    }

    const jobId = 'cpi-' + Date.now() + '-' +
      Math.random().toString(36).slice(2, 8);

    const dir = path.join(__dirname, 'hls-output', 'movie', jobId);
    fs.mkdirSync(dir, { recursive: true });

    const playlist = path.join(dir, 'index.m3u8');

    const proc = spawn('ffmpeg', [
      '-nostdin', '-y', '-v', 'error',
      '-i', source,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-c', 'copy',
      '-f', 'hls',
      '-hls_time', '6',
      '-hls_list_size', '0',
      '-hls_segment_filename',
      path.join(dir, 'segment-%05d.ts'),
      playlist
    ]);

    const job = { proc, dir };
    hlsJobs.set(jobId, job);

    let stderr = '';
    let settled = false;

    proc.stderr.on('data', data => {
      stderr = (stderr + data.toString()).slice(-2000);
    });

    function fail(message) {
      if (settled) return;
      settled = true;
      clearInterval(checker);
      hlsJobs.delete(jobId);
      proc.kill('SIGTERM');
      reject(new Error(message));
    }

    const checker = setInterval(() => {
      if (fs.existsSync(playlist)) {
        const files = fs.readdirSync(dir);
        if (files.some(name => /^segment-\d+\.ts$/.test(name))) {
          if (settled) return;
          settled = true;
          clearInterval(checker);
          resolve({
            jobId,
            playlist: '/hls-output/movie/' + jobId + '/index.m3u8'
          });
        }
      }
    }, 500);

    proc.on('error', err => fail(err.message));

proc.on('close', code => {
  job.exitCode = code;
  job.stderr = stderr;
  job.finished = true;

  console.log(
    '[CPI HLS]',
    jobId,
    'FFmpeg selesai. Exit:',
    code,
    'Info:',
    stderr.slice(-1000)
  );

  if (code !== 0 && !settled) {
    fail(stderr || 'FFmpeg gagal membuat HLS.');
  }
});

    setTimeout(() => {
      if (!settled) fail(stderr || 'Waktu proses FFmpeg habis.');
    }, 120000);
  });
}
function probeSubtitles(streamUrl) {
  return new Promise((resolve, reject) => {
    execFile('ffprobe', [
      '-v', 'error',
      '-select_streams', 's',
      '-show_entries', 'stream=index,codec_name:stream_tags=language,title',
      '-of', 'json',
      streamUrl
    ], { timeout: 60000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        const detail = (error.stderr || error.message || 'Kesalahan tidak diketahui').toString().trim();
        return reject(new Error('FFprobe gagal: ' + detail.slice(0, 350)));
      }
      try {
        const data = JSON.parse(stdout || '{}');
        resolve((data.streams || []).map((track, i) => ({
          index: track.index,
          codec: track.codec_name || 'unknown',
          language: track.tags?.language || 'Tidak diketahui',
          title: track.tags?.title || 'Subtitle ' + (i + 1)
        })));
      } catch {
        reject(new Error('Data subtitle tidak terbaca'));
      }
    });
  });
}


function probeAudio(streamUrl) {
  return new Promise((resolve, reject) => {
    execFile('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=format_name:stream=index,codec_type,codec_name,channels,channel_layout,sample_rate:stream_tags=language,title',
      '-of', 'json',
      streamUrl
    ], { timeout: 60000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        const detail = (error.stderr || error.message || 'Kesalahan tidak diketahui').toString().trim();
        return reject(new Error('Pemeriksaan media gagal: ' + detail.slice(0, 350)));
      }

      try {
        const data = JSON.parse(stdout || '{}');
        const video = (data.streams || []).find(track => track.codec_type === 'video');
        const container = data.format?.format_name || 'unknown';

        resolve((data.streams || [])
          .filter(track => track.codec_type === 'audio')
          .map((track, i) => ({
            index: track.index,
            codec: track.codec_name || 'unknown',
            channels: track.channels || 0,
            layout: track.channel_layout || 'unknown',
            sampleRate: track.sample_rate || 'unknown',
            language: track.tags?.language || 'Tidak diketahui',
            title: track.tags?.title || 'Audio ' + (i + 1),
            videoCodec: video?.codec_name || 'unknown',
            container: container
          })));
      } catch {
        reject(new Error('Data media tidak terbaca'));
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
const url = new URL(req.url, 'http://localhost');
  const hlsMatch = url.pathname.match(
    /^\/hls-output\/movie\/(cpi-\d+-[a-z0-9]+)\/(index\.m3u8|segment-\d+\.ts)$/
  );

  if (hlsMatch) {
    const filePath = path.join(
      __dirname,
      'hls-output',
      'movie',
      hlsMatch[1],
      hlsMatch[2]
    );

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('File HLS belum tersedia');
        return;
      }

      const contentType = hlsMatch[2].endsWith('.m3u8')
        ? 'application/vnd.apple.mpegurl'
        : 'video/mp2t';

      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*'
      });

      res.end(data);
    });

    return;
  }

  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET' && url.pathname === '/api/login') {
    try {
      const data = await connectXtream(
        url.searchParams.get('host'),
        url.searchParams.get('username'),
        url.searchParams.get('password')
      );

      if (!data.user_info) throw new Error('Data akun tidak valid');

      res.writeHead(200, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({
        success: true,
        user_info: data.user_info
      }));
    } catch (e) {
      res.writeHead(400, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:e.message}));
    }
  }


  if (req.method === 'POST' && url.pathname === '/api/audio-info') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 20000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const input = JSON.parse(body);
        const base = new URL(input.host);

        if (!['http:', 'https:'].includes(base.protocol)) {
          throw new Error('Alamat server tidak valid');
        }
        if (!/^\d+$/.test(String(input.stream_id || ''))) {
          throw new Error('ID film tidak valid');
        }
        if (!/^[a-zA-Z0-9]+$/.test(String(input.extension || 'mp4'))) {
          throw new Error('Format film tidak valid');
        }
        if (!input.username || !input.password) {
          throw new Error('Akun belum lengkap');
        }

        const filmUrl = new URL(
          '/movie/' +
          encodeURIComponent(input.username) + '/' +
          encodeURIComponent(input.password) + '/' +
          input.stream_id + '.' + input.extension,
          base.origin
        );

        const tracks = await probeAudio(filmUrl.toString());

        res.writeHead(200, {'Content-Type':'application/json'});
        res.end(JSON.stringify({success:true, tracks}));
      } catch (e) {
        res.writeHead(400, {'Content-Type':'application/json'});
        res.end(JSON.stringify({
          success:false,
          error:e.message || 'Pemeriksaan audio gagal'
        }));
      }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/subtitles') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 20000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const input = JSON.parse(body);
        const base = new URL(input.host);

        if (!['http:', 'https:'].includes(base.protocol)) {
          throw new Error('Alamat server tidak valid');
        }
        if (!/^\d+$/.test(String(input.stream_id || ''))) {
          throw new Error('ID film tidak valid');
        }
        if (!/^[a-zA-Z0-9]+$/.test(String(input.extension || 'mkv'))) {
          throw new Error('Format film tidak valid');
        }
        if (!input.username || !input.password) {
          throw new Error('Akun belum lengkap');
        }

        const filmUrl = new URL(
          '/movie/' +
          encodeURIComponent(input.username) + '/' +
          encodeURIComponent(input.password) + '/' +
          input.stream_id + '.' + input.extension,
          base.origin
        );

        const tracks = await probeSubtitles(filmUrl.toString());

        res.writeHead(200, {'Content-Type':'application/json'});
        res.end(JSON.stringify({success:true, tracks}));
      } catch (e) {
        res.writeHead(400, {'Content-Type':'application/json'});
        res.end(JSON.stringify({
          success:false,
          error:e.message || 'Pemeriksaan subtitle gagal'
        }));
      }
    });
    return;
  }


  if (req.method === 'POST' && url.pathname === '/api/subtitle-convert') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 20000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const input = JSON.parse(body);
        const base = new URL(input.host);
        const allowedCodecs = ['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt'];

        if (!['http:', 'https:'].includes(base.protocol)) throw new Error('Alamat server tidak valid');
        if (!/^\d+$/.test(String(input.stream_id || ''))) throw new Error('ID film tidak valid');
        if (!/^[a-zA-Z0-9]+$/.test(String(input.extension || 'mkv'))) throw new Error('Format film tidak valid');
        if (!Number.isInteger(input.track_index) || input.track_index < 0) throw new Error('Nomor subtitle tidak valid');
        if (!input.username || !input.password) throw new Error('Akun belum lengkap');

        const filmUrl = new URL(
          '/movie/' + encodeURIComponent(input.username) + '/' +
          encodeURIComponent(input.password) + '/' +
          input.stream_id + '.' + input.extension,
          base.origin
        );

        const tracks = await probeSubtitles(filmUrl.toString());
        const track = tracks.find(t => t.index === input.track_index);
        if (!track) throw new Error('Track subtitle tidak ditemukan');
        if (!allowedCodecs.includes(track.codec.toLowerCase())) {
          throw new Error('Format subtitle gambar atau tidak didukung: ' + track.codec);
        }

        const outputName = 'cpi-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.vtt';
        const outputPath = path.join(__dirname, 'subtitle-output', outputName);

        await new Promise((resolve, reject) => {
          execFile('ffmpeg', [
            '-nostdin', '-y', '-v', 'error',
            '-i', filmUrl.toString(),
            '-map', '0:' + track.index,
            '-c:s', 'webvtt',
            outputPath
          ], { timeout: 180000, maxBuffer: 1024 * 1024 }, error => {
            if (error) return reject(new Error('Konversi subtitle gagal. Pastikan track berupa subtitle teks.'));
            resolve();
          });
        });

        res.writeHead(200, {'Content-Type':'application/json'});
        res.end(JSON.stringify({success:true, url:'/subtitle-output/' + outputName}));
      } catch (e) {
        res.writeHead(400, {'Content-Type':'application/json'});
        res.end(JSON.stringify({success:false,error:e.message || 'Konversi gagal'}));
      }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/xtream') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const input = JSON.parse(body);
        if (!actions.includes(input.action)) {
          throw new Error('Kategori tidak valid');
        }

        const data = await connectXtream(
          input.host, input.username, input.password, input.action
        );

        res.writeHead(200, {'Content-Type':'application/json'});
        res.end(JSON.stringify({success:true, data}));
      } catch (e) {
        res.writeHead(400, {'Content-Type':'application/json'});
        res.end(JSON.stringify({success:false,error:e.message}));
      }
    });
    return;
  }


  if (req.method === 'POST' && url.pathname === '/api/movie-hls/start') {
    let body = '';

    req.on('data', chunk => body += chunk);

    req.on('end', async () => {
      try {
        const input = JSON.parse(body);
        const result = await startMovieHls(input);

        res.writeHead(200, {
          'Content-Type': 'application/json'
        });

        res.end(JSON.stringify({
          success: true,
          jobId: result.jobId,
          playlist: result.playlist
        }));
      } catch (e) {
        res.writeHead(400, {
          'Content-Type': 'application/json'
        });

        res.end(JSON.stringify({
          success: false,
          error: e.message
        }));
      }
    });

    return;
  }  
if (req.method === 'GET' && url.pathname.startsWith('/subtitle-output/')) {
    const name = url.pathname.slice('/subtitle-output/'.length);

    if (!/^cpi-[0-9]+-[a-z0-9]+\.vtt$/.test(name)) {
      res.writeHead(404);
      return res.end('Subtitle tidak ditemukan');
    }

    const subtitlePath = path.join(__dirname, 'subtitle-output', name);

    return fs.readFile(subtitlePath, (err, content) => {
      if (err) {
        res.writeHead(404);
        return res.end('Subtitle tidak ditemukan');
      }
      res.writeHead(200, {
        'Content-Type': 'text/vtt; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(content);
    });
  }
  // Proxy stream: GET /stream/<scheme>/<host>/<path...>
  // Pemutaran lewat server ini (https) supaya tidak kena blokir mixed-content di browser.
  if (req.method === 'GET' && url.pathname.startsWith('/stream/')) {
    const parts = url.pathname.slice('/stream/'.length).split('/');
    const scheme = parts.shift();
    const host = parts.shift();
    const rest = parts.join('/');
    if (!['http', 'https'].includes(scheme) || !host) {
      res.writeHead(400);
      return res.end('Alamat stream tidak valid');
    }
    const target = scheme + '://' + host + '/' + rest + url.search;
    try {
      const headers = {};
      if (req.headers.range) headers.Range = req.headers.range;
      const upstream = await fetch(target, { headers });
      const out = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };
      const ct = upstream.headers.get('content-type');
      if (ct) out['Content-Type'] = ct;
      const cr = upstream.headers.get('content-range');
      if (cr) out['Content-Range'] = cr;
      const ar = upstream.headers.get('accept-ranges');
      if (ar) out['Accept-Ranges'] = ar;
      const isPlaylist = (ct && /mpegurl/i.test(ct)) || /\.m3u8(\?|$)/i.test(target);
      if (isPlaylist) {
        // Playlist m3u8 dari Xtream berisi URL segmen absolut http://...
        // Browser memblokirnya sebagai mixed-content di halaman https,
        // jadi tulis ulang semua URL absolut lewat proxy /stream/ ini.
        const text = await upstream.text();
        const rewritten = text.replace(/https?:\/\/[^\s"'<>]+/g, (u) => {
          try {
            const p = new URL(u);
            return '/stream/' + p.protocol.replace(':', '') + '/' + p.host + p.pathname + p.search;
          } catch (e) { return u; }
        });
        out['Content-Length'] = Buffer.byteLength(rewritten);
        res.writeHead(upstream.status, out);
        return res.end(rewritten);
      }
      const cl = upstream.headers.get('content-length');
      if (cl) out['Content-Length'] = cl;
      res.writeHead(upstream.status, out);
      if (upstream.body) {
        for await (const chunk of upstream.body) res.write(chunk);
      }
      return res.end();
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Stream tidak bisa dijangkau: ' + e.message }));
    }
  }

  if (req.method === 'GET' && url.pathname === '/cpi-logo.png') {
    const logoFile = path.join(__dirname, 'public', 'cpi-logo.png');

    fs.readFile(logoFile, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end('Logo tidak ditemukan');
      }

      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store'
      });

      res.end(data);
    });

    return;
  }
  const file = path.join(__dirname, 'public', 'index.html');
  fs.readFile(file, (err, content) => {
    if (err) {
      res.writeHead(404);
      return res.end('Halaman tidak ditemukan');
    }
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    res.end(content);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('CPI IPTV PREMIUM berjalan di port ' + PORT);
});
