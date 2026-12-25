import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {
  getSafeFilePath,
  isSemVer,
  isValidSessionId,
  escapeHtml,
  escapeXml,
  isValidHttpUrl,
  isAllowedCoverFallbackUrl,
  isOfficialReleaseUrl,
  parseByteRange,
  stripDangerousKeys,
  sanitizeErrorMessage,
  normalizeClientIp,
  isLoopbackClientIp,
  isAllowedCorsOrigin
} from '../server/utils/security.js';

describe('server/utils/security', () => {
  it('getSafeFilePath allows safe names and neutralizes traversal', () => {
    const base = path.join(os.tmpdir(), 'dg-safe-base');
    const baseResolved = path.resolve(base);
    const ok = getSafeFilePath(base, 'video.mp4');
    assert.ok(ok.startsWith(baseResolved + path.sep));

    // Strips directory components so result never escapes baseDir
    const sanitized = getSafeFilePath(base, '../secret.txt');
    assert.equal(sanitized, path.join(baseResolved, 'secret.txt'));
    const sanitizedWin = getSafeFilePath(base, '..\\..\\windows\\system32\\cmd.exe');
    assert.ok(sanitizedWin.startsWith(baseResolved + path.sep));

    assert.throws(() => getSafeFilePath(base, '..'));
    assert.throws(() => getSafeFilePath(base, '.'));
    assert.throws(() => getSafeFilePath(base, ''));
  });

  it('isSemVer and isValidSessionId validate strict formats', () => {
    assert.equal(isSemVer('1.32.0'), true);
    assert.equal(isSemVer('v1.32.0'), false);
    assert.equal(isSemVer('1.2;rm -rf'), false);
    assert.equal(isValidSessionId('drivegram-tv_123'), true);
    assert.equal(isValidSessionId('../bad'), false);
    assert.equal(isValidSessionId(''), false);
  });

  it('escapeHtml and escapeXml neutralize markup characters', () => {
    assert.equal(escapeHtml('<script>"alert(\'x\')"&</script>'), '&lt;script&gt;&quot;alert(&#39;x&#39;)&quot;&amp;&lt;/script&gt;');
    assert.equal(escapeXml('<a b="c">&\'d\''), '&lt;a b=&quot;c&quot;&gt;&amp;&#39;d&#39;');
  });

  it('URL validators restrict schemes, cover fallbacks, and official releases', () => {
    assert.equal(isValidHttpUrl('https://example.com/a'), true);
    assert.equal(isValidHttpUrl('http://example.com/a'), true);
    assert.equal(isValidHttpUrl('javascript:alert(1)'), false);
    assert.equal(isValidHttpUrl('file:///etc/passwd'), false);

    assert.equal(isAllowedCoverFallbackUrl('https://yt3.googleusercontent.com/abc'), true);
    assert.equal(isAllowedCoverFallbackUrl('https://i.ytimg.com/vi/abc/hqdefault.jpg'), true);
    assert.equal(isAllowedCoverFallbackUrl('https://evil.example.com/x.jpg'), false);
    assert.equal(isAllowedCoverFallbackUrl('http://127.0.0.1:5000/api/health'), false);

    assert.equal(
      isOfficialReleaseUrl('https://github.com/LuisClaudioBoaventura/DriveGram/releases/download/v1.32.0/DriveGram.exe'),
      true
    );
    assert.equal(isOfficialReleaseUrl('https://evil.example.com/DriveGram.exe'), false);
  });

  it('parseByteRange follows RFC 9110 single byte ranges', () => {
    assert.deepEqual(parseByteRange('bytes=0-9', 100), { valid: true, start: 0, end: 9 });
    assert.deepEqual(parseByteRange('bytes=90-999', 100), { valid: true, start: 90, end: 99 });
    assert.deepEqual(parseByteRange('bytes=-10', 100), { valid: true, start: 90, end: 99 });
    assert.deepEqual(parseByteRange('bytes=50-', 100), { valid: true, start: 50, end: 99 });
    assert.deepEqual(parseByteRange('bytes=20-10', 100), { valid: false });
    assert.deepEqual(parseByteRange('bytes=100-120', 100), { valid: false });
    assert.deepEqual(parseByteRange('bytes=0-1,2-3', 100), { valid: false });
    assert.deepEqual(parseByteRange('bytes=-', 100), { valid: false });
  });

  it('stripDangerousKeys blocks prototype pollution keys and disallowed fields', () => {
    const input = JSON.parse('{"name":"ok","__proto__":{"polluted":true},"constructor":{},"secret":"no"}');
    const cleaned = stripDangerousKeys(input, ['secret']);
    assert.equal(cleaned.name, 'ok');
    assert.equal('secret' in cleaned, false);
    assert.equal(Object.prototype.hasOwnProperty.call(cleaned, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cleaned, 'constructor'), false);
  });

  it('sanitizeErrorMessage removes OS paths and stack traces', () => {
    const winMsg = 'ENOENT: C:\\Users\\luizi\\secret.json\n    at Object.openSync (/home/dev/app.js:12:3)';
    assert.equal(sanitizeErrorMessage(winMsg), 'ENOENT: <path>');
    assert.equal(sanitizeErrorMessage('Falha em /home/dev/app/secret.json'), 'Falha em <path>');
    assert.equal(sanitizeErrorMessage(''), 'Erro interno do servidor');
  });

  it('normalizeClientIp, isLoopbackClientIp, and isAllowedCorsOrigin behave securely', () => {
    assert.equal(normalizeClientIp('::ffff:127.0.0.1'), '127.0.0.1');
    assert.equal(isLoopbackClientIp('127.0.0.1'), true);
    assert.equal(isLoopbackClientIp('::ffff:127.0.0.1'), true);
    assert.equal(isLoopbackClientIp('::1'), true);
    assert.equal(isLoopbackClientIp('192.168.1.25'), false);

    assert.equal(isAllowedCorsOrigin(undefined), true);
    assert.equal(isAllowedCorsOrigin('http://localhost:3000'), true);
    assert.equal(isAllowedCorsOrigin('http://tauri.localhost'), true);
    assert.equal(isAllowedCorsOrigin('https://tauri.localhost'), true);
    assert.equal(isAllowedCorsOrigin('capacitor://localhost'), true);
    assert.equal(isAllowedCorsOrigin('tauri://localhost'), true);
    assert.equal(isAllowedCorsOrigin('null'), false);
    assert.equal(isAllowedCorsOrigin('https://evil.example.com', true), false);
    assert.equal(isAllowedCorsOrigin('http://192.168.1.50:5000', false), false);
    assert.equal(isAllowedCorsOrigin('http://192.168.1.50:5000', true), true);
  });
});
