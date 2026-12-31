export interface BoundMediaMetadata {
  title: string;
  subtitle?: string;
  artworkUrl?: string;
  hasNext?: boolean;
  hasPrevious?: boolean;
  onNext?: () => void;
  onPrevious?: () => void;
  onStop?: () => void;
}

interface AndroidMediaBridge {
  updateMediaState?: (
    title: string,
    subtitle: string,
    artworkUrl: string,
    isPlaying: boolean,
    currentTimeSec: number,
    durationSec: number,
    hasNext: boolean,
    hasPrev: boolean
  ) => void;
  clearMediaState?: () => void;
}

declare global {
  interface Window {
    __drivegramMediaAction?: (action: string, seekMs?: number) => void;
    DriveGramAndroidBridge?: AndroidMediaBridge & Record<string, unknown>;
  }
}

const elementMetadata = new WeakMap<HTMLMediaElement, BoundMediaMetadata>();
let activeElement: HTMLMediaElement | null = null;
let initialized = false;
let lastSyncAt = 0;
let lastSyncPlaying: boolean | null = null;
let lastSyncTitle = '';
let clearTimer: ReturnType<typeof setTimeout> | null = null;
let handlingExternalStop = false;

const STEADY_SYNC_INTERVAL_MS = 5000;
const REWIND_SECONDS = 15;
const FORWARD_SECONDS = 30;

function getAndroidBridge(): AndroidMediaBridge | null {
  if (typeof window === 'undefined') return null;
  const b = window.DriveGramAndroidBridge;
  return b && typeof b === 'object' ? b : null;
}

function getMetadataForElement(el: HTMLMediaElement): BoundMediaMetadata {
  const bound = elementMetadata.get(el);
  if (bound) return bound;

  const fallbackTitle =
    el.getAttribute('aria-label') ||
    el.getAttribute('title') ||
    (el.tagName === 'VIDEO' ? 'Vídeo em reprodução' : 'Áudio em reprodução');
  return {
    title: fallbackTitle,
    subtitle: 'DriveGram',
    artworkUrl: '',
    hasNext: false,
    hasPrevious: false,
  };
}

export function safeArtworkUrlForAndroid(url: string | undefined): string {
  if (!url || typeof url !== 'string') return '';
  if (
    url.startsWith('http://127.0.0.1:5000/') ||
    url.startsWith('http://localhost:5000/') ||
    url.startsWith('https://')
  ) {
    return url;
  }
  return '';
}

function syncWebMediaSession(el: HTMLMediaElement, meta: BoundMediaMetadata, isPlaying: boolean): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    const ms = navigator.mediaSession;
    const artworkList = meta.artworkUrl
      ? [{ src: meta.artworkUrl, sizes: '512x512' }]
      : [];

    if (typeof MediaMetadata !== 'undefined') {
      ms.metadata = new MediaMetadata({
        title: meta.title || 'DriveGram',
        artist: meta.subtitle || 'DriveGram',
        album: 'DriveGram',
        artwork: artworkList,
      });
    }
    ms.playbackState = isPlaying ? 'playing' : 'paused';

    const dur = el.duration;
    const cur = el.currentTime;
    if (
      typeof ms.setPositionState === 'function' &&
      Number.isFinite(dur) &&
      dur > 0 &&
      Number.isFinite(cur) &&
      cur >= 0 &&
      cur <= dur
    ) {
      ms.setPositionState({
        duration: dur,
        playbackRate: el.playbackRate || 1,
        position: cur,
      });
    }
  } catch {
    // Web MediaSession not supported in this context
  }
}

function syncNativeMediaState(el: HTMLMediaElement, force = false): void {
  if (!el) return;
  const meta = getMetadataForElement(el);
  const isPlaying = !el.paused && !el.ended;
  const now = Date.now();
  const title = meta.title || 'DriveGram';

  if (
    !force &&
    lastSyncPlaying === isPlaying &&
    lastSyncTitle === title &&
    now - lastSyncAt < STEADY_SYNC_INTERVAL_MS
  ) {
    return;
  }

  lastSyncAt = now;
  lastSyncPlaying = isPlaying;
  lastSyncTitle = title;

  syncWebMediaSession(el, meta, isPlaying);

  const bridge = getAndroidBridge();
  if (bridge && typeof bridge.updateMediaState === 'function') {
    try {
      const curSec = Number.isFinite(el.currentTime) && el.currentTime > 0 ? el.currentTime : 0;
      const durSec = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
      bridge.updateMediaState(
        title,
        meta.subtitle || 'DriveGram',
        safeArtworkUrlForAndroid(meta.artworkUrl),
        isPlaying,
        curSec,
        durSec,
        Boolean(meta.hasNext && meta.onNext),
        Boolean(meta.hasPrevious && meta.onPrevious)
      );
    } catch {
      // Bridge call failed silently
    }
  }
}

function clearNativeMediaState(): void {
  lastSyncPlaying = null;
  lastSyncTitle = '';
  lastSyncAt = 0;

  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = 'none';
      navigator.mediaSession.metadata = null;
    } catch {
      // Ignore
    }
  }

  const bridge = getAndroidBridge();
  if (bridge && typeof bridge.clearMediaState === 'function') {
    try {
      bridge.clearMediaState();
    } catch {
      // Ignore
    }
  }
}

export function bindMediaElementMetadata(
  el: HTMLMediaElement | null,
  meta: BoundMediaMetadata
): void {
  if (!el) return;
  elementMetadata.set(el, meta);
  if (activeElement === el) {
    syncNativeMediaState(el, true);
  }
}

export function unbindMediaElementMetadata(el: HTMLMediaElement | null): void {
  if (!el) return;
  elementMetadata.delete(el);
  if (activeElement === el) {
    activeElement = null;
    if (!handlingExternalStop) {
      clearNativeMediaState();
    }
  }
}

function handleMediaAction(action: string, seekMs = -1): void {
  const el = activeElement;
  if (!el) return;
  const meta = getMetadataForElement(el);

  switch (action) {
    case 'play':
      el.play().catch(() => {});
      break;
    case 'pause':
      el.pause();
      break;
    case 'toggle':
      if (el.paused || el.ended) {
        el.play().catch(() => {});
      } else {
        el.pause();
      }
      break;
    case 'rewind':
      el.currentTime = Math.max(0, (el.currentTime || 0) - REWIND_SECONDS);
      syncNativeMediaState(el, true);
      break;
    case 'forward': {
      const nextPos = (el.currentTime || 0) + FORWARD_SECONDS;
      el.currentTime = Number.isFinite(el.duration) && el.duration > 0
        ? Math.min(el.duration, nextPos)
        : nextPos;
      syncNativeMediaState(el, true);
      break;
    }
    case 'seek':
      if (seekMs >= 0) {
        const targetSec = seekMs / 1000;
        el.currentTime = Number.isFinite(el.duration) && el.duration > 0
          ? Math.min(el.duration, Math.max(0, targetSec))
          : Math.max(0, targetSec);
        syncNativeMediaState(el, true);
      }
      break;
    case 'next':
      if (meta.onNext) meta.onNext();
      break;
    case 'previous':
      if (meta.onPrevious) meta.onPrevious();
      break;
    case 'stop':
      handlingExternalStop = true;
      try {
        el.pause();
        if (meta.onStop) {
          meta.onStop();
        }
      } finally {
        handlingExternalStop = false;
      }
      break;
    default:
      break;
  }
}

function isMediaElement(target: EventTarget | null): target is HTMLMediaElement {
  return target instanceof HTMLMediaElement;
}

export function initMediaSessionBridge(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined' || initialized) return;
  initialized = true;

  window.__drivegramMediaAction = handleMediaAction;

  // Register standard Web MediaSession action handlers (Desktop / Chrome / WebView)
  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ['play', () => handleMediaAction('play')],
      ['pause', () => handleMediaAction('pause')],
      ['seekbackward', () => handleMediaAction('rewind')],
      ['seekforward', () => handleMediaAction('forward')],
      ['seekto', (details) => {
        if (typeof details.seekTime === 'number') {
          handleMediaAction('seek', details.seekTime * 1000);
        }
      }],
      ['previoustrack', () => handleMediaAction('previous')],
      ['nexttrack', () => handleMediaAction('next')],
      ['stop', () => handleMediaAction('stop')],
    ];
    for (const [action, handler] of handlers) {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Action not supported by this WebView/browser
      }
    }
  }

  // Capture-phase listeners cover every <audio> and <video> element in the app
  document.addEventListener(
    'play',
    (e) => {
      if (!isMediaElement(e.target)) return;
      if (clearTimer) {
        clearTimeout(clearTimer);
        clearTimer = null;
      }
      activeElement = e.target;
      syncNativeMediaState(e.target, true);
    },
    true
  );

  document.addEventListener(
    'pause',
    (e) => {
      if (!isMediaElement(e.target) || e.target !== activeElement) return;
      syncNativeMediaState(e.target, true);
    },
    true
  );

  document.addEventListener(
    'loadedmetadata',
    (e) => {
      if (!isMediaElement(e.target) || e.target !== activeElement) return;
      syncNativeMediaState(e.target, true);
    },
    true
  );

  document.addEventListener(
    'seeked',
    (e) => {
      if (!isMediaElement(e.target) || e.target !== activeElement) return;
      syncNativeMediaState(e.target, true);
    },
    true
  );

  document.addEventListener(
    'timeupdate',
    (e) => {
      if (!isMediaElement(e.target) || e.target !== activeElement) return;
      syncNativeMediaState(e.target, false);
    },
    true
  );

  document.addEventListener(
    'ended',
    (e) => {
      if (!isMediaElement(e.target) || e.target !== activeElement) return;
      if (clearTimer) clearTimeout(clearTimer);
      clearTimer = setTimeout(() => {
        clearTimer = null;
        if (!activeElement || (activeElement.ended && activeElement.paused)) {
          if (activeElement && !activeElement.isConnected) {
            clearNativeMediaState();
            activeElement = null;
          } else if (activeElement) {
            syncNativeMediaState(activeElement, true);
          }
        }
      }, 600);
    },
    true
  );
}
