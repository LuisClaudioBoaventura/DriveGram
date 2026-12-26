import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function runDbSnippet(dataDir: string, uploadsDir: string, code: string): string {
  return execFileSync(
    process.execPath,
    ['--import', 'tsx', '-e', code],
    {
      env: {
        ...process.env,
        DRIVEGRAM_DATA_DIR: dataDir,
        DRIVEGRAM_UPLOADS_DIR: uploadsDir,
      },
      encoding: 'utf8',
    }
  );
}

describe('server/database persistence & recovery', () => {
  it('preserves corrupt JSON as .corrupt-<ts> backup and recovers cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-db-corrupt-'));
    const dataDir = path.join(tmpDir, 'data');
    const uploadsDir = path.join(tmpDir, 'uploads');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(uploadsDir, { recursive: true });
    const dbFile = path.join(dataDir, 'drivegram_data.json');
    fs.writeFileSync(dbFile, '{corrupted-json', 'utf8');

    try {
      const out = runDbSnippet(
        dataDir,
        uploadsDir,
        `import('./server/database.ts').then(({ db }) => {
          console.log(JSON.stringify({
            foldersCount: db.getAllFolders().length,
            collisions: db.getTelegramMessageIdCollisions().length
          }));
        });`
      );
      const files = fs.readdirSync(dataDir);
      const corruptBackup = files.find((f) => f.startsWith('drivegram_data.json.corrupt-'));
      assert.ok(corruptBackup, 'Expected a .corrupt-<ts> backup file to be created');
      assert.equal(fs.readFileSync(path.join(dataDir, corruptBackup), 'utf8'), '{corrupted-json');

      const lastLine = out.trim().split(/\r?\n/).pop() || '{}';
      const parsed = JSON.parse(lastLine);
      assert.ok(parsed.foldersCount >= 0);
      assert.equal(parsed.collisions, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('writes atomically without leaving .tmp files behind', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-db-atomic-'));
    const dataDir = path.join(tmpDir, 'data');
    const uploadsDir = path.join(tmpDir, 'uploads');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(uploadsDir, { recursive: true });

    try {
      const out = runDbSnippet(
        dataDir,
        uploadsDir,
        `import('./server/database.ts').then(({ db }) => {
          const folder = db.createFolder('Atomic Test Folder');
          console.log(JSON.stringify({ id: folder.id, name: folder.name }));
        });`
      );
      const files = fs.readdirSync(dataDir);
      assert.equal(files.some((f) => f.endsWith('.tmp')), false, 'No .tmp files should remain');
      const dbFile = path.join(dataDir, 'drivegram_data.json');
      assert.ok(fs.existsSync(dbFile), 'drivegram_data.json should exist');

      const persisted = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
      const lastLine = out.trim().split(/\r?\n/).pop() || '{}';
      const created = JSON.parse(lastLine);
      assert.ok(
        persisted.folders.some((f: { id: string; name: string }) => f.id === created.id && f.name === 'Atomic Test Folder')
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
