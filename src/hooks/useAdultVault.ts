import { useState, useEffect, useCallback, useRef } from 'react';
import { AdultVideo, AdultPerformer } from '../types/index.js';
import { captureVideoMidFrame } from '../utils/videoFrameCapture.js';
import { resolveApiUrl } from '../utils/mobileBridge.js';

interface VaultStatus {
  isConfigured: boolean;
  recoveryQuestion?: string;
  hint?: string;
}

const VAULT_UNLOCKED_KEY = 'drivegram_adult_vault_unlocked';
const VAULT_TOKEN_KEY = 'drivegram_adult_vault_token';
export const ADULT_VAULT_INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000; // 15 min
const ACTIVITY_THROTTLE_MS = 1000;
const INACTIVITY_CHECK_INTERVAL_MS = 30 * 1000;

export interface UseAdultVaultOptions {
  inactivityTimeoutMs?: number;
  onAutoLock?: () => void;
}

function isAdultVideoActivelyPlaying(): boolean {
  try {
    const el = document.querySelector<HTMLVideoElement>('video[data-adult-vault-video="true"]');
    return !!el && !el.paused && !el.ended && el.readyState >= 2;
  } catch {
    return false;
  }
}

export function getAdultVaultToken(): string | null {
  try {
    return sessionStorage.getItem(VAULT_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function appendAdultVaultToken(url: string): string {
  if (!url) return url;
  const token = getAdultVaultToken();
  if (!token || /[?&]vaultToken=/.test(url)) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}vaultToken=${encodeURIComponent(token)}`;
}

export function useAdultVault(options: UseAdultVaultOptions = {}) {
  const [isUnlocked, setIsUnlocked] = useState<boolean>(false);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus>({ isConfigured: false });
  const [videos, setVideos] = useState<AdultVideo[]>([]);
  const [performers, setPerformers] = useState<AdultPerformer[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [activeVideo, setActiveVideo] = useState<AdultVideo | null>(null);
  const [loading, setLoading] = useState(false);

  const inactivityTimeoutMs = options.inactivityTimeoutMs ?? ADULT_VAULT_INACTIVITY_TIMEOUT_MS;
  const onAutoLockRef = useRef(options.onAutoLock);
  onAutoLockRef.current = options.onAutoLock;
  const lastActivityAtRef = useRef<number>(Date.now());

  const getVaultHeaders = useCallback((extra?: Record<string, string>): Record<string, string> => {
    const token = sessionStorage.getItem(VAULT_TOKEN_KEY);
    return {
      ...(extra || {}),
      ...(token ? { 'X-Adult-Vault-Token': token } : {})
    };
  }, []);

  const clearLocalVaultState = useCallback(() => {
    setIsUnlocked(false);
    sessionStorage.removeItem(VAULT_UNLOCKED_KEY);
    sessionStorage.removeItem(VAULT_TOKEN_KEY);
    setActiveVideo(null);
    setVideos([]);
    setPerformers([]);
    setCategories([]);
  }, []);

  const vaultFetch = useCallback(async (input: string, init: RequestInit = {}) => {
    const res = await fetch(input, {
      ...init,
      credentials: 'include',
      headers: getVaultHeaders(init.headers as Record<string, string> | undefined),
    });
    if (res.status === 401) {
      clearLocalVaultState();
    }
    return res;
  }, [getVaultHeaders, clearLocalVaultState]);

  const fetchVaultStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/adult-vault/status', {
        credentials: 'include',
        headers: getVaultHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        setVaultStatus({
          isConfigured: !!data.isConfigured,
          recoveryQuestion: data.recoveryQuestion,
          hint: data.hint,
        });
        if (data.isUnlocked) {
          setIsUnlocked(true);
          sessionStorage.setItem(VAULT_UNLOCKED_KEY, 'true');
        } else {
          setIsUnlocked(false);
          sessionStorage.removeItem(VAULT_UNLOCKED_KEY);
          sessionStorage.removeItem(VAULT_TOKEN_KEY);
        }
      }
    } catch (e) {
      console.error('Error fetching vault status:', e);
    }
  }, [getVaultHeaders]);

  const fetchPerformers = useCallback(async () => {
    try {
      const res = await vaultFetch('/api/adult-performers');
      if (res.ok) {
        const data = await res.json();
        setPerformers(data);
      }
    } catch (e) {
      console.error('Error fetching adult performers:', e);
    }
  }, [vaultFetch]);

  const fetchVideos = useCallback(async () => {
    try {
      const res = await vaultFetch('/api/adult-videos');
      if (res.ok) {
        const data = await res.json();
        setVideos(data);
      }
    } catch (e) {
      console.error('Error fetching adult videos:', e);
    }
  }, [vaultFetch]);

  const fetchCategories = useCallback(async () => {
    try {
      const res = await vaultFetch('/api/adult-categories');
      if (res.ok) {
        const data = await res.json();
        setCategories(data);
      }
    } catch (e) {
      console.error('Error fetching adult categories:', e);
    }
  }, [vaultFetch]);

  useEffect(() => {
    fetchVaultStatus();
  }, [fetchVaultStatus]);

  useEffect(() => {
    if (isUnlocked) {
      fetchCategories();
      fetchVideos();
      fetchPerformers();
    }
  }, [isUnlocked, fetchCategories, fetchVideos, fetchPerformers]);

  const verifyPassword = async (password: string): Promise<boolean> => {
    try {
      setLoading(true);
      const res = await fetch('/api/adult-vault/verify', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.token) {
          sessionStorage.setItem(VAULT_TOKEN_KEY, data.token);
        }
        setIsUnlocked(true);
        sessionStorage.setItem(VAULT_UNLOCKED_KEY, 'true');
        await fetchCategories();
        await fetchVideos();
        await fetchPerformers();
        return true;
      }
      return false;
    } catch (e) {
      console.error('Error verifying vault password:', e);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const setupVault = async (
    password: string,
    recoveryQuestion: string,
    recoveryAnswer: string,
    hint?: string
  ): Promise<boolean> => {
    try {
      setLoading(true);
      const res = await fetch('/api/adult-vault/setup', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, recoveryQuestion, recoveryAnswer, hint })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.token) {
          sessionStorage.setItem(VAULT_TOKEN_KEY, data.token);
        }
        setIsUnlocked(true);
        sessionStorage.setItem(VAULT_UNLOCKED_KEY, 'true');
        await fetchVaultStatus();
        await fetchCategories();
        await fetchVideos();
        await fetchPerformers();
        return true;
      }
      return false;
    } catch (e) {
      console.error('Error setting up vault:', e);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const recoverPassword = async (recoveryAnswer: string, newPassword: string): Promise<boolean> => {
    try {
      setLoading(true);
      const res = await fetch('/api/adult-vault/recover', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recoveryAnswer, newPassword })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.token) {
          sessionStorage.setItem(VAULT_TOKEN_KEY, data.token);
        }
        setIsUnlocked(true);
        sessionStorage.setItem(VAULT_UNLOCKED_KEY, 'true');
        await fetchVaultStatus();
        await fetchCategories();
        await fetchVideos();
        await fetchPerformers();
        return true;
      }
      return false;
    } catch (e) {
      console.error('Error recovering vault password:', e);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const changePassword = async (
    currentPassword: string,
    newPassword?: string,
    recoveryQuestion?: string,
    recoveryAnswer?: string,
    hint?: string
  ): Promise<boolean> => {
    try {
      setLoading(true);
      const res = await fetch('/api/adult-vault/change-password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword, recoveryQuestion, recoveryAnswer, hint })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.token) {
          sessionStorage.setItem(VAULT_TOKEN_KEY, data.token);
        }
        await fetchVaultStatus();
        return true;
      }
      return false;
    } catch (e) {
      console.error('Error changing vault password:', e);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const lockVault = useCallback(() => {
    fetch('/api/adult-vault/lock', {
      method: 'POST',
      credentials: 'include',
      headers: getVaultHeaders(),
    }).catch(() => {});
    clearLocalVaultState();
  }, [getVaultHeaders, clearLocalVaultState]);

  useEffect(() => {
    if (!isUnlocked || inactivityTimeoutMs <= 0) return;

    let lockedByTimer = false;
    let lastRecorded = Date.now();
    lastActivityAtRef.current = lastRecorded;

    const markActivity = () => {
      const now = Date.now();
      if (now - lastRecorded >= ACTIVITY_THROTTLE_MS) {
        lastRecorded = now;
        lastActivityAtRef.current = now;
      }
    };

    const checkInactivity = () => {
      if (lockedByTimer) return;
      if (isAdultVideoActivelyPlaying()) {
        const now = Date.now();
        lastRecorded = now;
        lastActivityAtRef.current = now;
        return;
      }
      if (Date.now() - lastActivityAtRef.current >= inactivityTimeoutMs) {
        lockedByTimer = true;
        lockVault();
        onAutoLockRef.current?.();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkInactivity();
      }
    };

    const activityEvents: (keyof WindowEventMap)[] = [
      'pointerdown',
      'keydown',
      'wheel',
      'touchstart',
      'scroll',
      'mousemove',
    ];
    activityEvents.forEach((evt) => {
      window.addEventListener(evt, markActivity, { passive: true });
    });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const intervalId = window.setInterval(checkInactivity, INACTIVITY_CHECK_INTERVAL_MS);

    return () => {
      activityEvents.forEach((evt) => {
        window.removeEventListener(evt, markActivity);
      });
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(intervalId);
    };
  }, [isUnlocked, inactivityTimeoutMs, lockVault]);

  const createAdultVideoFromFolder = async (params: {
    folderId: string;
    title?: string;
    description?: string;
    category?: string;
    studio?: string;
    performers?: string;
    aka?: string;
    year?: string | number;
    coverImage?: string;
  }): Promise<AdultVideo | null> => {
    try {
      const res = await vaultFetch('/api/adult-videos/from-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
      });
      if (res.ok) {
        const data = await res.json();
        const createdList: AdultVideo[] = Array.isArray(data) ? data : [data];
        setVideos((prev: AdultVideo[]) => {
          const newIds = new Set(createdList.map(v => v.id));
          const filteredPrev = prev.filter(v => !newIds.has(v.id));
          return [...createdList, ...filteredPrev];
        });
        return createdList[0] || null;
      }
    } catch (e) {
      console.error('Error creating adult video from folder:', e);
    }
    return null;
  };

  const syncFromDriveRoot = async (): Promise<{ importedCount: number; updatedCount: number; totalVideos: number }> => {
    try {
      setLoading(true);
      const res = await vaultFetch('/api/adult-videos/sync-root', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.videos)) {
          setVideos(data.videos);
        } else {
          await fetchVideos();
        }

        // Extração em segundo plano de capas via frame aos 50% para vídeos sem capa customizada
        setTimeout(async () => {
          const vids: AdultVideo[] = Array.isArray(data.videos) ? data.videos : [];
          const defaultUnsplash = 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23';
          const candidates = vids.filter((v: AdultVideo) => 
            v.fileId && 
            (!v.coverImage || v.coverImage.includes(defaultUnsplash))
          );

          for (const cand of candidates.slice(0, 10)) {
            try {
              const streamUrl = appendAdultVaultToken(resolveApiUrl(`/api/stream/${cand.fileId}`));
              const midFrame = await captureVideoMidFrame(streamUrl, 0.5);
              if (midFrame && midFrame.startsWith('data:image/')) {
                await updateAdultVideo({ ...cand, coverImage: midFrame });
              }
            } catch (_) {
              // Silently ignore if video frame cannot be extracted
            }
          }
        }, 600);

        return {
          importedCount: data.importedCount || 0,
          updatedCount: data.updatedCount || 0,
          totalVideos: data.totalVideos || 0
        };
      }
    } catch (e) {
      console.error('Error syncing adult videos from root folder:', e);
    } finally {
      setLoading(false);
    }
    return { importedCount: 0, updatedCount: 0, totalVideos: 0 };
  };

  const updateAdultVideo = async (video: AdultVideo): Promise<void> => {
    try {
      const res = await vaultFetch(`/api/adult-videos/${video.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(video)
      });
      if (res.ok) {
        const updated: AdultVideo = await res.json();
        setVideos((prev: AdultVideo[]) => prev.map((v: AdultVideo) => v.id === updated.id ? updated : v));
        if (activeVideo?.id === updated.id) {
          setActiveVideo(updated);
        }
      }
    } catch (e) {
      console.error('Error updating adult video:', e);
    }
  };

  const deleteAdultVideo = async (id: string): Promise<void> => {
    try {
      const res = await vaultFetch(`/api/adult-videos/${id}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        setVideos((prev: AdultVideo[]) => prev.filter((v: AdultVideo) => v.id !== id));
        if (activeVideo?.id === id) {
          setActiveVideo(null);
        }
      }
    } catch (e) {
      console.error('Error deleting adult video:', e);
    }
  };

  const updateAdultVideoProgress = async (videoId: string, seconds: number, isCompleted?: boolean): Promise<void> => {
    if (!isUnlocked && !getAdultVaultToken()) return;
    try {
      await vaultFetch(`/api/adult-videos/${videoId}/progress`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seconds, isCompleted })
      });
      setVideos((prev: AdultVideo[]) => prev.map((v: AdultVideo) => {
        if (v.id === videoId) {
          return {
            ...v,
            lastPositionSeconds: seconds,
            isCompleted: isCompleted !== undefined ? isCompleted : v.isCompleted
          };
        }
        return v;
      }));
    } catch (e) {
      console.error('Error updating adult video progress:', e);
    }
  };

  const addCategory = async (category: string): Promise<void> => {
    try {
      const res = await vaultFetch('/api/adult-categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category })
      });
      if (res.ok) {
        const cats = await res.json();
        setCategories(cats);
      }
    } catch (e) {
      console.error('Error adding adult category:', e);
    }
  };

  const toggleFavorite = async (videoId: string): Promise<boolean> => {
    // Optimistic update
    let newFavState = false;
    setVideos((prev: AdultVideo[]) => prev.map((v: AdultVideo) => {
      if (v.id === videoId) {
        newFavState = !v.isFavorite;
        return { ...v, isFavorite: newFavState };
      }
      return v;
    }));

    if (activeVideo?.id === videoId) {
      setActiveVideo((prev: AdultVideo | null) => prev ? { ...prev, isFavorite: !prev.isFavorite } : null);
    }

    try {
      const res = await vaultFetch(`/api/adult-videos/${videoId}/favorite`, {
        method: 'POST'
      });
      if (res.ok) {
        const data = await res.json();
        return !!data.isFavorite;
      }
    } catch (e) {
      console.error('Error toggling adult video favorite:', e);
    }
    return newFavState;
  };

  const createPerformer = async (data: Partial<AdultPerformer> & { name: string }): Promise<AdultPerformer | null> => {
    try {
      const res = await vaultFetch('/api/adult-performers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (res.ok) {
        const newPerf: AdultPerformer = await res.json();
        setPerformers((prev: AdultPerformer[]) => [newPerf, ...prev]);
        return newPerf;
      }
    } catch (e) {
      console.error('Error creating performer:', e);
    }
    return null;
  };

  const updatePerformer = async (performer: AdultPerformer): Promise<void> => {
    try {
      const res = await vaultFetch(`/api/adult-performers/${performer.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(performer)
      });
      if (res.ok) {
        const updated: AdultPerformer = await res.json();
        setPerformers((prev: AdultPerformer[]) => prev.map((p: AdultPerformer) => p.id === updated.id ? updated : p));
      }
    } catch (e) {
      console.error('Error updating performer:', e);
    }
  };

  const deletePerformer = async (id: string): Promise<void> => {
    try {
      const res = await vaultFetch(`/api/adult-performers/${id}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        setPerformers((prev: AdultPerformer[]) => prev.filter((p: AdultPerformer) => p.id !== id));
      }
    } catch (e) {
      console.error('Error deleting performer:', e);
    }
  };

  const togglePerformerFavorite = async (id: string): Promise<boolean> => {
    let nextState = false;
    setPerformers((prev: AdultPerformer[]) => prev.map((p: AdultPerformer) => {
      if (p.id === id) {
        nextState = !p.isFavorite;
        return { ...p, isFavorite: nextState };
      }
      return p;
    }));

    try {
      const res = await vaultFetch(`/api/adult-performers/${id}/favorite`, {
        method: 'POST'
      });
      if (res.ok) {
        const data = await res.json();
        return !!data.isFavorite;
      }
    } catch (e) {
      console.error('Error toggling performer favorite:', e);
    }
    return nextState;
  };

  const addPerformerToVideo = async (videoId: string, performerName: string): Promise<AdultVideo | null> => {
    const trimmed = performerName.trim();
    if (!trimmed) return null;
    let targetVideo = videos.find((v: AdultVideo) => v.id === videoId);
    if (!targetVideo && activeVideo?.id === videoId) {
      targetVideo = activeVideo;
    }
    if (!targetVideo) return null;

    const currentPerformers = targetVideo.performers 
      ? targetVideo.performers.split(',').map((s: string) => s.trim()).filter(Boolean)
      : [];

    if (!currentPerformers.some((p: string) => p.toLowerCase() === trimmed.toLowerCase())) {
      currentPerformers.push(trimmed);
      const updatedVideo: AdultVideo = {
        ...targetVideo,
        performers: currentPerformers.join(', ')
      };

      // If performer doesn't exist yet, auto-create a profile card
      const exists = performers.some(
        p => p.name.toLowerCase() === trimmed.toLowerCase() || (p.aka && p.aka.toLowerCase() === trimmed.toLowerCase())
      );
      if (!exists) {
        await createPerformer({
          name: trimmed,
          gender: 'female'
        });
      }

      await updateAdultVideo(updatedVideo);
      return updatedVideo;
    }
    return targetVideo;
  };

  const removePerformerFromVideo = async (videoId: string, performerName: string): Promise<AdultVideo | null> => {
    const trimmed = performerName.trim();
    if (!trimmed) return null;
    let targetVideo = videos.find((v: AdultVideo) => v.id === videoId);
    if (!targetVideo && activeVideo?.id === videoId) {
      targetVideo = activeVideo;
    }
    if (!targetVideo || !targetVideo.performers) return null;

    const currentPerformers = targetVideo.performers
      .split(',')
      .map((s: string) => s.trim())
      .filter((s: string) => s.toLowerCase() !== trimmed.toLowerCase());

    const updatedVideo: AdultVideo = {
      ...targetVideo,
      performers: currentPerformers.join(', ')
    };
    await updateAdultVideo(updatedVideo);
    return updatedVideo;
  };

  return {
    isUnlocked,
    vaultStatus,
    videos,
    performers,
    categories,
    activeVideo,
    loading,
    setActiveVideo,
    verifyPassword,
    setupVault,
    recoverPassword,
    changePassword,
    lockVault,
    fetchVideos,
    fetchPerformers,
    fetchCategories,
    fetchVaultStatus,
    createAdultVideoFromFolder,
    syncFromDriveRoot,
    updateAdultVideo,
    deleteAdultVideo,
    updateAdultVideoProgress,
    toggleFavorite,
    createPerformer,
    updatePerformer,
    deletePerformer,
    togglePerformerFavorite,
    addPerformerToVideo,
    removePerformerFromVideo,
    addCategory
  };
}
