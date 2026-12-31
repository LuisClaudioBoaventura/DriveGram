import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedYouTubeMediaUrl, sanitizeFileName } from '../server/youtube-downloader.js';

describe('server/youtube-downloader helpers', () => {
  it('allows only YouTube and googlevideo HTTP(S) media hosts', () => {
    assert.equal(isAllowedYouTubeMediaUrl('https://rr1---sn-abc.googlevideo.com/videoplayback?itag=18'), true);
    assert.equal(isAllowedYouTubeMediaUrl('https://googlevideo.com/videoplayback'), true);
    assert.equal(isAllowedYouTubeMediaUrl('https://www.youtube.com/watch?v=abc'), true);

    assert.equal(isAllowedYouTubeMediaUrl('http://127.0.0.1:5000/api/health'), false);
    assert.equal(isAllowedYouTubeMediaUrl('http://169.254.169.254/latest/meta-data/'), false);
    assert.equal(isAllowedYouTubeMediaUrl('https://youtube.com.evil.example/video.mp4'), false);
    assert.equal(isAllowedYouTubeMediaUrl('https://evilgooglevideo.com/video.mp4'), false);
    assert.equal(isAllowedYouTubeMediaUrl('file:///etc/passwd'), false);
    assert.equal(isAllowedYouTubeMediaUrl('not-a-url'), false);
  });

  it('sanitizes filenames and caps length safely', () => {
    assert.equal(sanitizeFileName('Aula 01: Intro/Setup? *Novo*'), 'Aula 01_ Intro_Setup_ _Novo_');
    assert.equal(sanitizeFileName(''), 'youtube-video');
    assert.ok(sanitizeFileName('a'.repeat(200)).length <= 120);
  });
});
