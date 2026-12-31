import crypto from 'crypto';
import type express from 'express';
import type { db as dbInstance } from '../database.js';
import { getErrorMessage } from '../utils/errors.js';

const ADULT_VAULT_SESSION_TTL_MS = 30 * 60 * 1000; // 30 min (sliding)
const ADULT_VAULT_COOKIE_NAME = 'drivegram_vault_session';
const adultVaultSessions = new Map<string, number>();
const adultVaultAttempts = new Map<string, { count: number; lockedUntil: number }>();

function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function extractAdultVaultToken(req: express.Request, allowQueryToken = false): string | null {
  const headerToken = req.headers['x-adult-vault-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  if (allowQueryToken && typeof req.query.vaultToken === 'string' && req.query.vaultToken.trim()) {
    return req.query.vaultToken.trim();
  }
  return parseCookieHeader(req.headers.cookie, ADULT_VAULT_COOKIE_NAME);
}

export function isValidAdultVaultRequest(req: express.Request, allowQueryToken = false): boolean {
  const token = extractAdultVaultToken(req, allowQueryToken);
  if (!token) return false;
  const expiresAt = adultVaultSessions.get(token);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    adultVaultSessions.delete(token);
    return false;
  }
  // Renova TTL deslizante em uso
  adultVaultSessions.set(token, Date.now() + ADULT_VAULT_SESSION_TTL_MS);
  return true;
}

function createAdultVaultSession(res: express.Response): string {
  // Limpa sessões expiradas
  const now = Date.now();
  for (const [t, exp] of adultVaultSessions.entries()) {
    if (now > exp) adultVaultSessions.delete(t);
  }
  const token = crypto.randomBytes(32).toString('hex');
  adultVaultSessions.set(token, now + ADULT_VAULT_SESSION_TTL_MS);
  res.setHeader(
    'Set-Cookie',
    `${ADULT_VAULT_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(ADULT_VAULT_SESSION_TTL_MS / 1000)}`
  );
  return token;
}

function clearAdultVaultSession(req: express.Request, res: express.Response): void {
  const token = extractAdultVaultToken(req);
  if (token) adultVaultSessions.delete(token);
  res.setHeader(
    'Set-Cookie',
    `${ADULT_VAULT_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
  );
}

function getClientAttemptKey(req: express.Request): string {
  return req.socket.remoteAddress || 'local';
}

function checkVaultLockout(req: express.Request): { locked: boolean; retryAfterSec: number } {
  const key = getClientAttemptKey(req);
  const entry = adultVaultAttempts.get(key);
  if (!entry || entry.lockedUntil <= Date.now()) {
    return { locked: false, retryAfterSec: 0 };
  }
  return { locked: true, retryAfterSec: Math.ceil((entry.lockedUntil - Date.now()) / 1000) };
}

function recordVaultFailure(req: express.Request): void {
  const key = getClientAttemptKey(req);
  const entry = adultVaultAttempts.get(key) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= 5) {
    entry.lockedUntil = Date.now() + 30 * 1000; // 30s lockout após 5 falhas
    entry.count = 0;
  }
  adultVaultAttempts.set(key, entry);
}

function clearVaultFailures(req: express.Request): void {
  adultVaultAttempts.delete(getClientAttemptKey(req));
}

export function requireAdultVaultSession(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!isValidAdultVaultRequest(req)) {
    return res.status(401).json({ error: 'Cofre Red Locker bloqueado. Faça login com sua senha.', locked: true });
  }
  next();
}

export interface AdultVaultRouteDeps {
  db: typeof dbInstance;
  authRateLimiter: express.RequestHandler;
}

export function registerAdultVaultRoutes(app: express.Express, { db, authRateLimiter }: AdultVaultRouteDeps): void {
  // ---------------- COFRE (+18) AUTH ----------------
  app.get('/api/adult-vault/status', (req, res) => {
    res.json({
      ...db.getAdultVaultStatus(),
      isUnlocked: isValidAdultVaultRequest(req)
    });
  });

  app.post('/api/adult-vault/setup', authRateLimiter, (req, res) => {
    const currentStatus = db.getAdultVaultStatus();
    if (currentStatus.isConfigured) {
      return res.status(409).json({ error: 'O cofre já está configurado. Use alterar senha ou recuperação.' });
    }
    const { password, recoveryQuestion, recoveryAnswer, hint } = req.body;
    if (!password || !recoveryQuestion || !recoveryAnswer) {
      return res.status(400).json({ error: 'Senha, pergunta e resposta de segurança são obrigatórias' });
    }
    const success = db.setupAdultVault(password, recoveryQuestion, recoveryAnswer, hint);
    if (success) {
      const token = createAdultVaultSession(res);
      res.json({ success: true, unlocked: true, token, message: 'Cofre configurado com sucesso' });
    } else {
      res.status(500).json({ error: 'Erro ao configurar cofre' });
    }
  });

  app.post('/api/adult-vault/verify', authRateLimiter, (req, res) => {
    const lockout = checkVaultLockout(req);
    if (lockout.locked) {
      return res.status(429).json({
        error: `Muitas tentativas incorretas. Aguarde ${lockout.retryAfterSec}s.`,
        unlocked: false,
        retryAfterSec: lockout.retryAfterSec
      });
    }
    const { password } = req.body;
    if (!password) {
      return res.status(400).json({ error: 'Senha é obrigatória' });
    }
    const isValid = db.verifyAdultPassword(password);
    if (isValid) {
      clearVaultFailures(req);
      const token = createAdultVaultSession(res);
      res.json({ success: true, unlocked: true, token });
    } else {
      recordVaultFailure(req);
      res.status(401).json({ error: 'Senha incorreta', unlocked: false });
    }
  });

  app.post('/api/adult-vault/lock', (req, res) => {
    clearAdultVaultSession(req, res);
    res.json({ success: true, unlocked: false });
  });

  app.post('/api/adult-vault/recover', authRateLimiter, (req, res) => {
    const lockout = checkVaultLockout(req);
    if (lockout.locked) {
      return res.status(429).json({
        error: `Muitas tentativas incorretas. Aguarde ${lockout.retryAfterSec}s.`,
        unlocked: false,
        retryAfterSec: lockout.retryAfterSec
      });
    }
    const { recoveryAnswer, newPassword } = req.body;
    if (!recoveryAnswer || !newPassword) {
      return res.status(400).json({ error: 'Resposta de recuperação e nova senha são obrigatórias' });
    }
    const success = db.verifyAndResetAdultPassword(recoveryAnswer, newPassword);
    if (success) {
      clearVaultFailures(req);
      adultVaultSessions.clear(); // Revoga sessões anteriores ao trocar a senha
      const token = createAdultVaultSession(res);
      res.json({ success: true, unlocked: true, token, message: 'Senha redefinida com sucesso' });
    } else {
      recordVaultFailure(req);
      res.status(400).json({ error: 'Resposta de segurança incorreta ou dados inválidos' });
    }
  });

  app.post('/api/adult-vault/change-password', authRateLimiter, (req, res) => {
    const lockout = checkVaultLockout(req);
    if (lockout.locked) {
      return res.status(429).json({
        error: `Muitas tentativas incorretas. Aguarde ${lockout.retryAfterSec}s.`,
        unlocked: false,
        retryAfterSec: lockout.retryAfterSec
      });
    }
    const { currentPassword, newPassword, recoveryQuestion, recoveryAnswer, hint } = req.body;
    if (!currentPassword) {
      return res.status(400).json({ error: 'Senha atual é obrigatória' });
    }
    const success = db.changeAdultVaultSettings(currentPassword, newPassword, recoveryQuestion, recoveryAnswer, hint);
    if (success) {
      clearVaultFailures(req);
      adultVaultSessions.clear();
      const token = createAdultVaultSession(res);
      res.json({ success: true, unlocked: true, token, message: 'Configurações atualizadas com sucesso' });
    } else {
      recordVaultFailure(req);
      res.status(401).json({ error: 'Senha atual incorreta' });
    }
  });

  // ---------------- ADULT VIDEOS ROUTES ----------------
  app.get('/api/adult-videos', requireAdultVaultSession, (_req, res) => {
    db.syncAdultVideosWithFolderStructure();
    res.json(db.getAdultVideos());
  });

  app.get('/api/adult-videos/:id', requireAdultVaultSession, (req, res) => {
    const video = db.getAdultVideoById(req.params.id);
    if (!video) return res.status(404).json({ error: 'Vídeo não encontrado' });
    res.json(video);
  });

  app.post('/api/adult-videos', requireAdultVaultSession, (req, res) => {
    const video = db.createAdultVideo(req.body);
    res.status(201).json(video);
  });

  app.post('/api/adult-videos/from-folder', requireAdultVaultSession, (req, res) => {
    try {
      const { folderId, title, description, category, studio, performers, aka, year, coverImage } = req.body;
      if (!folderId) return res.status(400).json({ error: 'folderId é obrigatório' });

      const folder = db.getFolderById(folderId);
      if (!folder) return res.status(404).json({ error: 'Pasta não encontrada' });

      const createdVideos = db.createAdultVideosFromFolder({
        title: title ? title.trim() : undefined,
        description: description ? description.trim() : undefined,
        category: category || 'Longas-Metragens',
        studio: studio ? studio.trim() : undefined,
        performers: performers ? performers.trim() : undefined,
        aka: aka ? aka.trim() : undefined,
        year: year ? parseInt(year, 10) || undefined : undefined,
        coverImage,
        folderId
      });

      res.status(201).json(createdVideos);
    } catch (e: unknown) {
      console.error('Error creating adult videos from folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao criar vídeos da pasta') });
    }
  });

  app.post('/api/adult-videos/sync-root', requireAdultVaultSession, (_req, res) => {
    try {
      const result = db.syncAdultVideosFromRootFolder();
      res.json(result);
    } catch (e: unknown) {
      console.error('Error syncing adult videos from root folder:', e);
      res.status(500).json({ error: getErrorMessage(e, 'Erro ao sincronizar pastas do Red Locker') });
    }
  });

  app.patch('/api/adult-videos/:id', requireAdultVaultSession, (req, res) => {
    const updated = db.updateAdultVideo({ ...req.body, id: req.params.id });
    res.json(updated);
  });

  app.delete('/api/adult-videos/:id', requireAdultVaultSession, (req, res) => {
    db.deleteAdultVideo(req.params.id);
    res.status(204).end();
  });

  app.patch('/api/adult-videos/:id/progress', requireAdultVaultSession, (req, res) => {
    const { seconds, isCompleted } = req.body;
    const ok = db.updateAdultVideoProgress(req.params.id, seconds, isCompleted);
    if (ok) {
      res.json({ success: true });
    } else {
      res.status(404).json({ error: 'Vídeo não encontrado' });
    }
  });

  app.post('/api/adult-videos/:id/favorite', requireAdultVaultSession, (req, res) => {
    const isFavorite = db.toggleAdultVideoFavorite(req.params.id);
    res.json({ success: true, isFavorite });
  });

  // ---------------- ADULT CATEGORIES ROUTES ----------------
  app.get('/api/adult-categories', requireAdultVaultSession, (_req, res) => {
    res.json(db.getAdultCategories());
  });

  app.post('/api/adult-categories', requireAdultVaultSession, (req, res) => {
    const { category } = req.body;
    if (!category) return res.status(400).json({ error: 'Categoria é obrigatória' });
    const updated = db.addAdultCategory(category);
    res.json(updated);
  });

  app.put('/api/adult-categories', requireAdultVaultSession, (req, res) => {
    const { oldCategory, newCategory } = req.body;
    if (!oldCategory || !newCategory) return res.status(400).json({ error: 'Categorias são obrigatórias' });
    const updated = db.updateAdultCategory(oldCategory, newCategory);
    res.json(updated);
  });

  app.delete('/api/adult-categories/:category', requireAdultVaultSession, (req, res) => {
    const updated = db.deleteAdultCategory(decodeURIComponent(req.params.category));
    res.json(updated);
  });

  // ---------------- ADULT PERFORMERS ROUTES ----------------
  app.get('/api/adult-performers', requireAdultVaultSession, (_req, res) => {
    res.json(db.getAdultPerformers());
  });

  app.get('/api/adult-performers/:id', requireAdultVaultSession, (req, res) => {
    const performer = db.getAdultPerformerById(req.params.id);
    if (!performer) return res.status(404).json({ error: 'Performer não encontrado' });
    res.json(performer);
  });

  app.post('/api/adult-performers', requireAdultVaultSession, (req, res) => {
    const { name } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Nome é obrigatório' });
    const performer = db.createAdultPerformer(req.body);
    res.status(201).json(performer);
  });

  app.put('/api/adult-performers/:id', requireAdultVaultSession, (req, res) => {
    const updated = db.updateAdultPerformer({ ...req.body, id: req.params.id });
    res.json(updated);
  });

  app.delete('/api/adult-performers/:id', requireAdultVaultSession, (req, res) => {
    db.deleteAdultPerformer(req.params.id);
    res.json({ success: true });
  });

  app.post('/api/adult-performers/:id/favorite', requireAdultVaultSession, (req, res) => {
    const isFavorite = db.toggleAdultPerformerFavorite(req.params.id);
    res.json({ success: true, isFavorite });
  });
}
