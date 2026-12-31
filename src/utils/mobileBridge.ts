import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { App as CapApp } from '@capacitor/app';

const SERVER_URL_KEY = 'drivegram_custom_server_url';

interface DriveGramAndroidBridge {
  getStatusBarHeightDp?: () => number | string;
  getNavigationBarHeightDp?: () => number | string;
  downloadAndInstallApk?: (apkUrl: string, versionName: string) => void;
  openNativeFolder?: (path: string) => void;
}

interface NodeJsMobileBridge {
  start?: (entry: string, callback: (err: unknown) => void) => void;
}

type DriveGramWindow = Omit<Window, 'DriveGramAndroidBridge'> & {
  __TAURI_INTERNALS__?: unknown;
  __TAURI__?: unknown;
  DriveGramAndroidBridge?: DriveGramAndroidBridge;
  nodejs?: NodeJsMobileBridge;
};

export function isTauriPlatform(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as DriveGramWindow;
  return typeof win.__TAURI_INTERNALS__ !== 'undefined' ||
         typeof win.__TAURI__ !== 'undefined' ||
         window.location.hostname === 'tauri.localhost' ||
         window.location.protocol === 'tauri:' ||
         window.location.origin.includes('tauri.localhost');
}

export function getCustomServerUrl(): string {
  const saved = localStorage.getItem(SERVER_URL_KEY);
  if (saved && saved.trim()) {
    return saved.trim().replace(/\/+$/, '');
  }
  // If running in Capacitor (Android/iOS) or Tauri (Desktop), default to internal embedded server
  if (Capacitor.isNativePlatform() || isTauriPlatform()) {
    return 'http://127.0.0.1:5000';
  }
  return '';
}

export function hasCustomServerUrl(): boolean {
  return Boolean(localStorage.getItem(SERVER_URL_KEY));
}

export function setCustomServerUrl(url: string): void {
  if (!url || !url.trim()) {
    localStorage.removeItem(SERVER_URL_KEY);
  } else {
    localStorage.setItem(SERVER_URL_KEY, url.trim().replace(/\/+$/, ''));
  }
}

export function resolveApiUrl(url: string | undefined | null): string {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('blob:') || url.startsWith('data:')) {
    return url;
  }
  const baseUrl = getCustomServerUrl();
  if (baseUrl) {
    const cleanPath = url.startsWith('/') ? url : `/${url}`;
    return `${baseUrl}${cleanPath}`;
  }
  return url;
}

export function initMobileBridge(onHardwareBack?: () => boolean): void {
  if (Capacitor.isNativePlatform()) {
    if (Capacitor.isPluginAvailable('StatusBar')) {
      try {
        StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
        StatusBar.setBackgroundColor({ color: '#0f172a' }).catch(() => {});
      } catch (e) {
        console.warn('StatusBar config not available', e);
      }
    }

    // Sync status bar & navigation bar heights from Android bridge if present
    try {
      const androidBridge = (window as DriveGramWindow).DriveGramAndroidBridge;
      if (androidBridge) {
        if (typeof androidBridge.getStatusBarHeightDp === 'function') {
          const heightDp = Number(androidBridge.getStatusBarHeightDp()) || 0;
          if (heightDp > 0) {
            document.documentElement.style.setProperty('--safe-area-inset-top', `${heightDp}px`);
            document.documentElement.style.setProperty('--android-status-bar-height', `${heightDp}px`);
          }
        }
        if (typeof androidBridge.getNavigationBarHeightDp === 'function') {
          const navHeightDp = Number(androidBridge.getNavigationBarHeightDp()) || 0;
          if (navHeightDp > 0) {
            document.documentElement.style.setProperty('--safe-area-inset-bottom', `${navHeightDp}px`);
            document.documentElement.style.setProperty('--android-navigation-bar-height', `${navHeightDp}px`);
          }
        }
      }
    } catch (e) {
      console.warn('[DriveGram Mobile] Failed to read system bar insets from bridge:', e);
    }

    // Start Embedded Local Node.js Mobile Server if available
    try {
      const nodejs = (window as DriveGramWindow).nodejs;
      if (nodejs && typeof nodejs.start === 'function') {
        nodejs.start('main.js', (err: unknown) => {
          if (err) {
            console.error('[DriveGram Mobile] Node.js Mobile start error:', err);
          } else {
            console.log('[DriveGram Mobile] Embedded Node.js server started on 127.0.0.1:5000');
          }
        });
      }
    } catch (e) {
      console.warn('[DriveGram Mobile] Node.js bridge init exception:', e);
    }

    // Handle Android Hardware Back Button
    if (Capacitor.isPluginAvailable('App')) {
      try {
        CapApp.addListener('backButton', ({ canGoBack }) => {
          if (onHardwareBack && onHardwareBack()) {
            return; // Consumed by modal or custom handler
          }
          if (canGoBack) {
            window.history.back();
          } else {
            CapApp.exitApp().catch(() => {});
          }
        }).catch((err) => {
          console.warn('[DriveGram Mobile] backButton listener error:', err);
        });
      } catch (e) {
        console.warn('[DriveGram Mobile] CapApp addListener failed:', e);
      }
    }
  }

  // Intercept fetch calls if running natively (Mobile or Tauri Desktop)
  if (Capacitor.isNativePlatform() || isTauriPlatform()) {
    const originalFetch = window.fetch;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      let url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const baseUrl = getCustomServerUrl();

      if (baseUrl) {
        if (url.startsWith('/api') || url.startsWith('api/')) {
          const cleanPath = url.startsWith('/') ? url : `/${url}`;
          url = `${baseUrl}${cleanPath}`;
        } else if (url.includes('tauri.localhost/api/')) {
          url = url.replace(/https?:\/\/tauri\.localhost\/api\//, `${baseUrl}/api/`);
        }
        if (typeof input === 'string' || input instanceof URL) {
          input = url;
        } else {
          input = new Request(url, input);
        }
      }

      return originalFetch(input, init);
    };

    // Intercept media (Audio & Video) and Image element src setters so that
    // tags like <audio src="/api/stream/.."> and <img src="/api/comic/..">
    // load directly from the local backend server (127.0.0.1:5000)
    const baseUrl = getCustomServerUrl() || 'http://127.0.0.1:5000';

    try {
      const mediaProto = HTMLMediaElement.prototype;
      const originalMediaSrcDesc = Object.getOwnPropertyDescriptor(mediaProto, 'src');
      if (originalMediaSrcDesc && originalMediaSrcDesc.set) {
        Object.defineProperty(mediaProto, 'src', {
          set(value: string) {
            let nextVal = value;
            if (typeof nextVal === 'string') {
              if (nextVal.startsWith('/api') || nextVal.startsWith('api/')) {
                const clean = nextVal.startsWith('/') ? nextVal : `/${nextVal}`;
                nextVal = `${baseUrl}${clean}`;
              } else if (nextVal.includes('tauri.localhost/api/')) {
                nextVal = nextVal.replace(/https?:\/\/tauri\.localhost\/api\//, `${baseUrl}/api/`);
              }
            }
            return originalMediaSrcDesc.set!.call(this, nextVal);
          },
          get() {
            return originalMediaSrcDesc.get!.call(this);
          },
          configurable: true,
          enumerable: true,
        });
      }
    } catch (e) {
      console.warn('[DriveGram Bridge] MediaElement src hook notice:', e);
    }

    try {
      const imgProto = HTMLImageElement.prototype;
      const originalImgSrcDesc = Object.getOwnPropertyDescriptor(imgProto, 'src');
      if (originalImgSrcDesc && originalImgSrcDesc.set) {
        Object.defineProperty(imgProto, 'src', {
          set(value: string) {
            let nextVal = value;
            if (typeof nextVal === 'string') {
              if (nextVal.startsWith('/api') || nextVal.startsWith('api/')) {
                const clean = nextVal.startsWith('/') ? nextVal : `/${nextVal}`;
                nextVal = `${baseUrl}${clean}`;
              } else if (nextVal.includes('tauri.localhost/api/')) {
                nextVal = nextVal.replace(/https?:\/\/tauri\.localhost\/api\//, `${baseUrl}/api/`);
              }
            }
            return originalImgSrcDesc.set!.call(this, nextVal);
          },
          get() {
            return originalImgSrcDesc.get!.call(this);
          },
          configurable: true,
          enumerable: true,
        });
      }
    } catch (e) {
      console.warn('[DriveGram Bridge] ImageElement src hook notice:', e);
    }
  }

  // Setup F12 and Ctrl+Shift+I shortcut for Desktop DevTools
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'F12' || (e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'i'))) {
        if (isTauriPlatform()) {
          e.preventDefault();
          toggleDevTools();
        }
      }
    });
  }
}

export async function toggleDevTools(): Promise<void> {
  if (isTauriPlatform()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_devtools');
      return;
    } catch (e) {
      console.warn('[DriveGram Desktop] Failed to toggle DevTools via open_devtools:', e);
    }

    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('plugin:webview|internal_toggle_devtools');
      return;
    } catch (e2) {
      console.warn('[DriveGram Desktop] Failed to toggle DevTools via plugin:webview:', e2);
    }
  }
}

export async function openLogsFolder(): Promise<string | null> {
  // 1. Try Tauri native invoke
  if (isTauriPlatform()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const res = await invoke<string>('open_logs_folder');
      if (res) return res;
    } catch (e) {
      console.warn('[DriveGram Desktop] Tauri invoke failed, falling back to local server:', e);
    }
  }

  // 2. Try backend endpoint
  try {
    const res = await fetch(resolveApiUrl('/api/system/open-logs-folder'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    if (res.ok) {
      const data = await res.json();
      return data.path || null;
    }
  } catch (err) {
    console.warn('[DriveGram Desktop] Failed to open logs folder via backend:', err);
  }

  return null;
}
