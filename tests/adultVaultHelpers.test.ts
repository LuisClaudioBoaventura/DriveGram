import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADULT_VAULT_INACTIVITY_TIMEOUT_MS,
  getAdultVaultToken,
  appendAdultVaultToken,
} from '../src/hooks/useAdultVault.js';

describe('src/hooks/useAdultVault helpers', () => {
  const originalSessionStorage = (globalThis as { sessionStorage?: Storage }).sessionStorage;
  let store = new Map<string, string>();

  beforeEach(() => {
    store = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    };
  });

  afterEach(() => {
    (globalThis as { sessionStorage?: unknown }).sessionStorage = originalSessionStorage;
  });

  it('uses a 15-minute inactivity auto-lock timeout', () => {
    assert.equal(ADULT_VAULT_INACTIVITY_TIMEOUT_MS, 15 * 60 * 1000);
  });

  it('reads and appends vaultToken safely without duplicating query params', () => {
    assert.equal(getAdultVaultToken(), null);
    assert.equal(appendAdultVaultToken('/api/stream/v1'), '/api/stream/v1');

    store.set('drivegram_adult_vault_token', 'tok+1/2=');
    assert.equal(getAdultVaultToken(), 'tok+1/2=');
    assert.equal(
      appendAdultVaultToken('/api/stream/v1'),
      '/api/stream/v1?vaultToken=tok%2B1%2F2%3D'
    );
    assert.equal(
      appendAdultVaultToken('/api/stream/v1?range=1'),
      '/api/stream/v1?range=1&vaultToken=tok%2B1%2F2%3D'
    );
    assert.equal(
      appendAdultVaultToken('/api/stream/v1?vaultToken=existing'),
      '/api/stream/v1?vaultToken=existing'
    );
    assert.equal(appendAdultVaultToken(''), '');
  });
});
