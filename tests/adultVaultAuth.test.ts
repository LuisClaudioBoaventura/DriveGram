import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, ChildProcess } from 'node:child_process';

const TEST_PORT = 5098;
const BUNDLE_PATH = path.resolve('www/nodejs-project/server.bundle.js');

function httpRequest(
  method: string,
  urlPath: string,
  options: { headers?: Record<string, string>; body?: any; rawBody?: string } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : null;

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: TEST_PORT,
        path: urlPath,
        method,
        headers: options.headers || {}
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

describe('integration: embedded server security & Red Locker auth', () => {
  let tmpDir = '';
  let serverProc: ChildProcess | null = null;
  let vaultToken = '';

  before(async () => {
    assert.ok(fs.existsSync(BUNDLE_PATH), 'server.bundle.js must exist (run npm run package:embedded)');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-int-test-'));
    const dataDir = path.join(tmpDir, 'data');
    const uploadsDir = path.join(tmpDir, 'uploads');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(uploadsDir, 'v1.mp4'), Buffer.from('0123456789abcdef'));

    const seed = {
      folders: [],
      files: [{
        id: 'v1',
        name: 'v1.mp4',
        extension: 'mp4',
        type: 'video',
        mimeType: 'video/mp4',
        size: 16,
        folderId: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }],
      adultVideos: [{
        id: 'av1',
        title: 'Test Vault Video',
        fileId: 'v1',
        category: 'Test',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }],
      adultVault: null
    };
    fs.writeFileSync(path.join(dataDir, 'drivegram_data.json'), JSON.stringify(seed));

    serverProc = spawn(process.execPath, [BUNDLE_PATH], {
      env: {
        ...process.env,
        PORT: String(TEST_PORT),
        DRIVEGRAM_DATA_DIR: dataDir,
        DRIVEGRAM_UPLOADS_DIR: uploadsDir,
        DRIVEGRAM_EMBEDDED: '1',
        OMDB_API_KEY: ''
      },
      stdio: 'ignore'
    });

    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await httpRequest('GET', '/api/health');
        if (res.status === 200) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(ready, true, 'Embedded server should respond on /api/health');
  });

  after(async () => {
    if (serverProc) {
      serverProc.kill();
      await new Promise((r) => setTimeout(r, 300));
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sets security headers and enforces CORS allowlist', async () => {
    const tauriRes = await httpRequest('GET', '/api/health', {
      headers: { Origin: 'http://tauri.localhost' }
    });
    assert.equal(tauriRes.status, 200);
    assert.equal(tauriRes.headers['x-frame-options'], 'SAMEORIGIN');
    assert.equal(tauriRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(tauriRes.headers['referrer-policy'], 'no-referrer');
    const csp = String(tauriRes.headers['content-security-policy'] || '');
    assert.ok(csp.includes("default-src 'self'"), 'CSP must include default-src self');
    assert.ok(csp.includes("object-src 'none'"), 'CSP must forbid object-src');
    assert.ok(!csp.includes('unsafe-eval'), 'CSP must not allow unsafe-eval');
    assert.equal(tauriRes.headers['access-control-allow-origin'], 'http://tauri.localhost');
    assert.equal(tauriRes.headers['x-powered-by'], undefined);

    const evilRes = await httpRequest('GET', '/api/folders', {
      headers: { Origin: 'https://evil.example.com' }
    });
    assert.equal(evilRes.headers['access-control-allow-origin'], undefined);
  });

  it('enforces 2MB JSON limit on general routes and returns clean 400 on malformed JSON', async () => {
    const bigPayload = JSON.stringify({ name: 'a'.repeat(2.5 * 1024 * 1024) });
    const tooLarge = await httpRequest('POST', '/api/folders', {
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(bigPayload))
      },
      rawBody: bigPayload
    });
    assert.equal(tooLarge.status, 413);

    const badJson = await httpRequest('POST', '/api/folders', {
      headers: { 'Content-Type': 'application/json' },
      rawBody: '{bad'
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.includes('<html'), false);
  });

  it('protects Red Locker setup, CRUD, stream, and download routes', async () => {
    const setup = await httpRequest('POST', '/api/adult-vault/setup', {
      headers: { 'Content-Type': 'application/json' },
      body: { password: 'correct-password', recoveryQuestion: 'q', recoveryAnswer: 'a' }
    });
    assert.equal(setup.status, 200);
    vaultToken = JSON.parse(setup.body).token;
    assert.ok(vaultToken);

    // Duplicate setup must return 409
    const dupSetup = await httpRequest('POST', '/api/adult-vault/setup', {
      headers: { 'Content-Type': 'application/json' },
      body: { password: 'other', recoveryQuestion: 'q', recoveryAnswer: 'a' }
    });
    assert.equal(dupSetup.status, 409);

    assert.equal((await httpRequest('GET', '/api/adult-videos')).status, 401);
    assert.equal((await httpRequest('GET', `/api/adult-videos?vaultToken=${vaultToken}`)).status, 401);
    assert.equal(
      (await httpRequest('GET', '/api/adult-videos', { headers: { 'X-Adult-Vault-Token': vaultToken } })).status,
      200
    );

    assert.equal((await httpRequest('GET', '/api/stream/v1')).status, 401);
    assert.equal((await httpRequest('GET', `/api/stream/v1?vaultToken=${vaultToken}`)).status, 200);
    assert.equal(
      (await httpRequest('GET', `/api/stream/v1?vaultToken=${vaultToken}`, { headers: { Range: 'bytes=0-4' } })).status,
      206
    );
    assert.equal((await httpRequest('GET', '/api/files/download/v1')).status, 401);
    assert.equal((await httpRequest('GET', `/api/files/download/v1?vaultToken=${vaultToken}`)).status, 200);
    assert.equal((await httpRequest('GET', '/api/subtitles/v1')).status, 401);
    assert.equal((await httpRequest('GET', '/api/stream/v1/playlist.m3u')).status, 401);
    const m3uOk = await httpRequest('GET', `/api/stream/v1/playlist.m3u?vaultToken=${vaultToken}`, {
      headers: { Origin: 'https://evil.example.com' }
    });
    assert.equal(m3uOk.status, 200);
    assert.equal(m3uOk.headers['access-control-allow-origin'], undefined);

    const streamEvil = await httpRequest('GET', `/api/stream/v1?vaultToken=${vaultToken}`, {
      headers: { Origin: 'https://evil.example.com' }
    });
    assert.equal(streamEvil.status, 200);
    assert.equal(streamEvil.headers['access-control-allow-origin'], undefined);

    const streamTauri = await httpRequest('GET', `/api/stream/v1?vaultToken=${vaultToken}`, {
      headers: { Origin: 'http://tauri.localhost' }
    });
    assert.equal(streamTauri.status, 200);
    assert.equal(streamTauri.headers['access-control-allow-origin'], 'http://tauri.localhost');

    // Lock invalidates token immediately
    const lock = await httpRequest('POST', '/api/adult-vault/lock', {
      headers: { 'X-Adult-Vault-Token': vaultToken }
    });
    assert.equal(lock.status, 200);
    assert.equal((await httpRequest('GET', `/api/stream/v1?vaultToken=${vaultToken}`)).status, 401);
  });

  it('locks out brute-force password attempts with 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await httpRequest('POST', '/api/adult-vault/verify', {
        headers: { 'Content-Type': 'application/json' },
        body: { password: 'wrong' }
      });
      statuses.push(r.status);
    }
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
  });

  it('serves escaped /tv player, /tv/mirror, and /api/cast/network-ip', async () => {
    const ipRes = await httpRequest('GET', '/api/cast/network-ip');
    assert.equal(ipRes.status, 200);
    const ipJson = JSON.parse(ipRes.body);
    assert.ok(ipJson.ip && ipJson.port);

    const tvRes = await httpRequest('GET', '/tv?title=%3Cscript%3Ealert(1)%3C%2Fscript%3E');
    assert.equal(tvRes.status, 200);
    assert.equal(tvRes.body.includes('<script>alert(1)</script>'), false);
    assert.equal(tvRes.body.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);

    const mirrorRes = await httpRequest('GET', '/tv/mirror');
    assert.equal(mirrorRes.status, 200);
  });

  it('serves /api/covers/stats and rejects invalid cover hash identifiers', async () => {
    const statsRes = await httpRequest('GET', '/api/covers/stats');
    assert.equal(statsRes.status, 200);
    const badHash = await httpRequest('GET', '/api/covers/hash/invalid-name.jpg');
    assert.equal(badHash.status, 400);
  });

  it('validates required parameters on /api/youtube routes', async () => {
    const parseMissing = await httpRequest('POST', '/api/youtube/parse', {
      headers: { 'Content-Type': 'application/json' },
      body: {}
    });
    assert.equal(parseMissing.status, 400);

    const saveInvalid = await httpRequest('POST', '/api/youtube/save-to-telegram', {
      headers: { 'Content-Type': 'application/json' },
      body: { videoUrl: 'https://evil.example.com/not-youtube' }
    });
    assert.equal(saveInvalid.status, 400);
  });

  it('validates /api/system/open-url, update allowlist, and storage-paths', async () => {
    const pathsRes = await httpRequest('GET', '/api/system/storage-paths');
    assert.equal(pathsRes.status, 200);
    const badUrl = await httpRequest('POST', '/api/system/open-url', {
      headers: { 'Content-Type': 'application/json' },
      body: { url: 'javascript:alert(1)' }
    });
    assert.equal(badUrl.status, 400);
    const badUpdate = await httpRequest('POST', '/api/system/download-and-run-update', {
      headers: { 'Content-Type': 'application/json' },
      body: { downloadUrl: 'https://evil.example.com/DriveGram.exe', version: '1.99.0' }
    });
    assert.equal(badUpdate.status, 400);
  });

  it('serves /api/telegram/status and /api/telegram/pending-uploads cleanly', async () => {
    const statusRes = await httpRequest('GET', '/api/telegram/status');
    assert.equal(statusRes.status, 200);
    const pendingRes = await httpRequest('GET', '/api/telegram/pending-uploads');
    assert.equal(pendingRes.status, 200);
  });

  it('serves /api/audio-shows and validates /api/podcasts/parse-rss', async () => {
    const showsRes = await httpRequest('GET', '/api/audio-shows');
    assert.equal(showsRes.status, 200);
    assert.ok(Array.isArray(JSON.parse(showsRes.body)));

    const badRss = await httpRequest('POST', '/api/podcasts/parse-rss', {
      headers: { 'Content-Type': 'application/json' },
      body: {}
    });
    assert.equal(badRss.status, 400);
  });

  it('serves /api/books and validates /api/google-books/volume id', async () => {
    const booksRes = await httpRequest('GET', '/api/books');
    assert.equal(booksRes.status, 200);
    assert.ok(Array.isArray(JSON.parse(booksRes.body)));

    const badVol = await httpRequest('GET', '/api/google-books/volume?id=../invalid');
    assert.equal(badVol.status, 400);
  });

  it('serves movies, personal-videos, recipes, and series catalog endpoints', async () => {
    for (const route of ['/api/videos', '/api/personal-videos', '/api/recipes', '/api/series']) {
      const res = await httpRequest('GET', route);
      assert.equal(res.status, 200, `${route} should return 200`);
      assert.ok(Array.isArray(JSON.parse(res.body)), `${route} should return an array`);
    }
  });

  it('serves /api/comics and /api/courses catalog endpoints', async () => {
    for (const route of ['/api/comics', '/api/courses']) {
      const res = await httpRequest('GET', route);
      assert.equal(res.status, 200, `${route} should return 200`);
      assert.ok(Array.isArray(JSON.parse(res.body)), `${route} should return an array`);
    }
  });

  it('requires an explicit OMDb API key instead of a hardcoded fallback', async () => {
    for (const route of ['/api/omdb/search?query=matrix', '/api/omdb/movie?title=matrix']) {
      const res = await httpRequest('GET', route);
      assert.equal(res.status, 400, `${route} should return 400 without apiKey`);
      const body = JSON.parse(res.body);
      assert.match(body.error, /OMDb/i);
    }
  });
});
