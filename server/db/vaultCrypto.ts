import crypto from 'crypto';

/**
 * Hash SHA-256 legado (mantido apenas para retrocompatibilidade e migração automática para scrypt).
 */
export function hashLegacySha256(str: string): string {
  return crypto.createHash('sha256').update(str.trim().toLowerCase()).digest('hex');
}

export function hashSecretScrypt(str: string, caseInsensitive: boolean = false): string {
  const normalized = caseInsensitive ? str.trim().toLowerCase() : str.trim();
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(normalized, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function safeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

export function verifyStoredSecret(
  input: string,
  storedHash: string,
  caseInsensitive: boolean = false
): { valid: boolean; needsRehash: boolean } {
  if (!input || !storedHash) return { valid: false, needsRehash: false };

  if (storedHash.startsWith('scrypt:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return { valid: false, needsRehash: false };
    const [, salt, expectedHex] = parts;
    if (!salt || !expectedHex) return { valid: false, needsRehash: false };
    const normalized = caseInsensitive ? input.trim().toLowerCase() : input.trim();
    const derivedHex = crypto.scryptSync(normalized, salt, 64).toString('hex');
    return { valid: safeHexEqual(derivedHex, expectedHex), needsRehash: false };
  }

  // Retrocompatibilidade com hashes SHA-256 legados (migra para scrypt no próximo login bem-sucedido)
  const legacyHex = hashLegacySha256(input);
  const valid = safeHexEqual(legacyHex, storedHash);
  return { valid, needsRehash: valid };
}
