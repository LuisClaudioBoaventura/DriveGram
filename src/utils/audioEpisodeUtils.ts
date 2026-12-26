import type { AudioShow, AudioTrack } from '../types/index.js';

/**
 * Robust parser for podcast / track release date
 */
export function parseEpisodePublicationDate(
  track: AudioTrack,
  show?: AudioShow,
  trackIndex: number = 0
): Date | null {
  if (track.releaseDate) {
    const raw = track.releaseDate.trim();
    const d1 = new Date(raw);
    if (!isNaN(d1.getTime())) return d1;

    const cleaned = raw.replace(/^[a-zA-Z]+,\s*/, '').trim();
    const d2 = new Date(cleaned);
    if (!isNaN(d2.getTime())) return d2;

    if (/^\d{10,13}$/.test(raw)) {
      const num = parseInt(raw, 10);
      const dNum = new Date(num > 1e11 ? num : num * 1000);
      if (!isNaN(dNum.getTime())) return dNum;
    }
  }

  if (track.title) {
    const isoMatch = track.title.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (isoMatch) {
      const d = new Date(`${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`);
      if (!isNaN(d.getTime())) return d;
    }

    const brMatch = track.title.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
    if (brMatch) {
      const d = new Date(`${brMatch[3]}-${brMatch[2].padStart(2, '0')}-${brMatch[1].padStart(2, '0')}`);
      if (!isNaN(d.getTime())) return d;
    }
  }

  if (show && show.showType === 'podcast') {
    const baseDate = show.createdAt ? new Date(show.createdAt) : new Date();
    if (!isNaN(baseDate.getTime()) && trackIndex < 5) {
      return new Date(baseDate.getTime() - (trackIndex * 3 * 24 * 60 * 60 * 1000));
    }
  }

  return null;
}

export function formatEpisodeFullDate(date: Date | null): string {
  if (!date) return '';
  return date.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
}

export function formatEpisodeBadgeDate(date: Date | null): string {
  if (!date) return '';
  return date.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'short',
  });
}

export function formatEpisodeDescription(raw?: string): string {
  if (!raw) return '';
  let formatted = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<p[^>]*>/gi, '')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/li>/gi, '\n');

  formatted = formatted.replace(/<[^>]+>/g, '');

  formatted = formatted
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');

  return formatted.replace(/\n{3,}/g, '\n\n').trim();
}
