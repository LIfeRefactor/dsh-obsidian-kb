import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const revisionOf = bytes => createHash('sha256').update(bytes).digest('hex');

// One lock per physical vault, shared by profiles and processes on this machine.
// Never put SQLite journals or former note contents in the synced Markdown tree.
export function historyFile(root) {
  const local = process.env.DSH_KB_STATE_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), '.dsh-obsidian-kb');
  const real = fs.realpathSync.native(root);
  const key = process.platform === 'win32' ? real.toLowerCase() : real;
  return path.resolve(local, revisionOf(key) + '.sqlite');
}

function query(root, fn) {
  const file = historyFile(root);
  if (!fs.existsSync(file)) return undefined;
  const db = new DatabaseSync(file, { readOnly: true });
  try { return fn(db); } finally { db.close(); }
}

export function generation(root) {
  try {
    return query(root, db => db.prepare('SELECT token FROM changes WHERE id = 1').get()?.token) ?? '';
  } catch { return null; } // Busy or unavailable: check Markdown directly.
}

export function versions(root, id, seq) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('Missing kb_id');
  if (seq !== undefined && (!Number.isSafeInteger(seq) || seq < 1)) throw new Error('Invalid version');
  return query(root, db => seq === undefined
    ? db.prepare('SELECT seq, saved, revision FROM history WHERE note = ? ORDER BY seq DESC LIMIT 30').all(id)
    : db.prepare('SELECT seq, saved, revision, raw FROM history WHERE note = ? AND seq = ?').get(id, seq)
  ) ?? (seq === undefined ? [] : undefined);
}

export function serializedSave(root, save) {
  const file = historyFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  let published = false;
  try {
    db.exec(`
      PRAGMA busy_timeout = 2000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS changes (id INTEGER PRIMARY KEY, token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT NOT NULL,
        saved TEXT NOT NULL, revision TEXT NOT NULL, raw TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS note_history ON history(note, seq DESC);
    `);
    // Validate against disk only after taking the writer lock. The callback
    // returns only once the atomic file replacement has succeeded.
    const result = save((existing, raw) => {
      if (existing) {
        db.prepare('INSERT INTO history(note, saved, revision, raw) VALUES(?,?,?,?)')
          .run(existing.id, new Date().toISOString(), existing.revision, raw);
        db.prepare('DELETE FROM history WHERE note = ? AND seq NOT IN (SELECT seq FROM history WHERE note = ? ORDER BY seq DESC LIMIT 30)')
          .run(existing.id, existing.id);
      }
      db.exec('INSERT OR REPLACE INTO changes(id, token) VALUES(1, hex(randomblob(16)))');
    });
    published = true;
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (published) throw new Error('Markdown 已保存，但历史记录提交失败。请重新读取，不要重复保存。', { cause: error });
    if (error.errcode === 5) throw new Error('conflict: 知识库正在写入，请重新读取后重试。');
    throw error;
  } finally {
    db.close(); // An uncommitted transaction rolls back, including on failure.
  }
}
