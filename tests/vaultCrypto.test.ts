import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hashLegacySha256,
  hashSecretScrypt,
  safeHexEqual,
  verifyStoredSecret,
} from '../server/db/vaultCrypto.js';

describe('server/db/vaultCrypto', () => {
  it('generates salted scrypt hashes and verifies case sensitivity accurately', () => {
    const h1 = hashSecretScrypt('MySecret123', false);
    const h2 = hashSecretScrypt('MySecret123', false);
    assert.ok(h1.startsWith('scrypt:'));
    assert.notEqual(h1, h2, 'random salt should produce distinct hashes');

    assert.deepEqual(verifyStoredSecret('MySecret123', h1, false), { valid: true, needsRehash: false });
    assert.deepEqual(verifyStoredSecret('mysecret123', h1, false), { valid: false, needsRehash: false });

    const recoveryHash = hashSecretScrypt('Rex The Dog', true);
    assert.deepEqual(verifyStoredSecret('rex the dog', recoveryHash, true), { valid: true, needsRehash: false });
  });

  it('supports legacy SHA-256 hashes and flags them for rehash migration', () => {
    const legacy = hashLegacySha256('OldPass');
    assert.deepEqual(verifyStoredSecret('OldPass', legacy, false), { valid: true, needsRehash: true });
    assert.deepEqual(verifyStoredSecret('WrongPass', legacy, false), { valid: false, needsRehash: false });
  });

  it('rejects malformed stored hashes and mismatched hex lengths safely', () => {
    assert.deepEqual(verifyStoredSecret('x', 'scrypt:onlytwo'), { valid: false, needsRehash: false });
    assert.deepEqual(verifyStoredSecret('x', 'scrypt::abc'), { valid: false, needsRehash: false });
    assert.deepEqual(verifyStoredSecret('', 'scrypt:aa:bb'), { valid: false, needsRehash: false });
    assert.equal(safeHexEqual('abcd', 'ab'), false);
    assert.equal(safeHexEqual('', ''), false);
    assert.equal(safeHexEqual('0a1b', '0a1b'), true);
  });
});
