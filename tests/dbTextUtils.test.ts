import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  fixUtf8Encoding,
  deepSanitizeUtf8,
  normalizeFolderName,
} from '../server/db/textUtils.js';

describe('server/db/textUtils', () => {
  it('fixUtf8Encoding decodes HTML entities and repairs latin1/UTF-8 mojibake', () => {
    assert.equal(fixUtf8Encoding('Tom &amp; Jerry &#039;Classic&#039;'), "Tom & Jerry 'Classic'");
    assert.equal(fixUtf8Encoding('A&#xE7;&#xE3;o'), 'Ação');
    assert.equal(fixUtf8Encoding('ColeÃ§Ã£o de VÃ­deos'), 'Coleção de Vídeos');
    assert.equal(fixUtf8Encoding(''), '');
  });

  it('deepSanitizeUtf8 recursively sanitizes strings and strips prototype pollution keys', () => {
    const raw = JSON.parse('{"title":"AÃ§Ã£o","__proto__":{"polluted":true},"nested":{"constructor":"bad","items":["CafÃ© &amp; PÃ£o"]}}');
    const cleaned = deepSanitizeUtf8(raw) as Record<string, any>;

    assert.equal(cleaned.title, 'Ação');
    assert.equal(cleaned.nested.items[0], 'Café & Pão');
    assert.equal(Object.prototype.hasOwnProperty.call(cleaned, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cleaned.nested, 'constructor'), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it('normalizeFolderName strips accents, punctuation, and PT/EN connectors', () => {
    assert.equal(normalizeFolderName('Ação & Aventura'), 'acao aventura');
    assert.equal(normalizeFolderName('Cursos de Programação e IA'), 'cursos programacao ia');
    assert.equal(normalizeFolderName('Movies and Series!'), 'movies series');
  });
});
