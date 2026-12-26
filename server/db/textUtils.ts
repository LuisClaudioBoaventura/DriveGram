export function fixUtf8Encoding(text: string): string {
  if (!text || typeof text !== 'string') return text;

  // 1. Decode HTML / XML numeric and named entities
  let clean = text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return !isNaN(code) ? String.fromCharCode(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return !isNaN(code) ? String.fromCharCode(code) : '';
    });

  // 2. Fix double UTF-8 / latin1 mojibake (e.g. Ã§ -> ç, Ã£ -> ã, Ã© -> é, Ã´ -> ô, etc.)
  if (/[\u00C0-\u00FF]/.test(clean)) {
    try {
      const fixed = Buffer.from(clean, 'latin1').toString('utf8');
      if (!fixed.includes('\ufffd') && fixed !== clean) {
        clean = fixed;
      }
    } catch {}
  }

  return clean;
}

export function deepSanitizeUtf8<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') {
    return fixUtf8Encoding(obj) as unknown as T;
  }
  if (Array.isArray(obj)) {
    return obj.map(item => deepSanitizeUtf8(item)) as unknown as T;
  }
  if (typeof obj === 'object') {
    const res: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      res[key] = deepSanitizeUtf8((obj as Record<string, unknown>)[key]);
    }
    return res as T;
  }
  return obj;
}

export function normalizeFolderName(name: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(e|and|de|do|da|dos|das)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
