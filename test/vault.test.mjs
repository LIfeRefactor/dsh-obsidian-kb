import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  autoProjectForCwd,
  listVaultNotes,
  normalizeKnowledgeFolder,
  parseFrontmatter,
  readVaultNote,
  resolveInside,
  saveVaultNote,
  searchVaultNotes,
} from '../vault.js';

function realPath(target) {
  try { return fs.realpathSync.native(target); } catch { return path.resolve(target); }
}

function makeVault(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-obsidian-kb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('save writes Markdown with YAML frontmatter and can be found again', (t) => {
  const vaultPath = makeVault(t);
  const knowledgeFolder = 'DSH-Knowledge';
  const saved = saveVaultNote({
    vaultPath,
    knowledgeFolder,
    args: {
      title: '接口规则',
      content: '所有接口字段只增不改。',
      tags: ['接口', '规则'],
      sources: ['src/api.ts'],
      project: 'D:/work/AIInterview',
    },
  });
  assert.equal(saved.created, true);
  assert.match(saved.id, /^kb-[0-9a-f]{8}$/);
  assert.equal(saved.path, 'DSH-Knowledge/接口规则.md');
  assert.equal(saved.status, 'verified');
  const raw = fs.readFileSync(path.join(vaultPath, saved.path), 'utf8');
  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.data.kb_id, saved.id);
  assert.equal(parsed.data.title, '接口规则');
  assert.deepEqual(parsed.data.tags, ['接口', '规则']);
  assert.equal(parsed.content.trim(), '所有接口字段只增不改。');
  const listing = listVaultNotes({ vaultPath, knowledgeFolder, scope: 'folder' });
  assert.equal(listing.notes.length, 1);
  assert.equal(listing.notes[0].id, saved.id);
  const reading = readVaultNote({ vaultPath, knowledgeFolder, ref: saved.id });
  assert.equal(reading.title, '接口规则');
  assert.equal(reading.sources[0], 'src/api.ts');
});

test('search covers the whole vault and can filter by project', (t) => {
  const vaultPath = makeVault(t);
  const knowledgeFolder = 'DSH-Knowledge';
  const saved = saveVaultNote({
    vaultPath,
    knowledgeFolder,
    args: {
      title: '疤痕检测规则',
      content: '疤痕检测结果分为高风险和低风险。',
      tags: ['疤痕检测'],
      project: 'D:/work/AIInterview',
    },
  });
  fs.mkdirSync(path.join(vaultPath, 'Other'), { recursive: true });
  fs.writeFileSync(path.join(vaultPath, 'Other', '架构笔记.md'), '# 架构笔记\n\n这里讨论灰度发布和回滚。\n', 'utf8');
  const inVault = searchVaultNotes({
    vaultPath,
    knowledgeFolder,
    scope: 'vault',
    query: '灰度 回滚',
  });
  assert.equal(inVault.matches.some(note => note.path === 'Other/架构笔记.md'), true);
  const inFolder = searchVaultNotes({
    vaultPath,
    knowledgeFolder,
    scope: 'folder',
    query: '灰度',
  });
  assert.equal(inFolder.matches.length, 0);
  const filtered = searchVaultNotes({
    vaultPath,
    knowledgeFolder,
    scope: 'vault',
    query: '',
    project: 'D:/work/AIInterview',
  });
  assert.deepEqual(filtered.shown.map(note => note.id), [saved.id]);
});

test('duplicate title is rejected', (t) => {
  const vaultPath = makeVault(t);
  const args = { title: '同标题', content: 'first' };
  saveVaultNote({ vaultPath, knowledgeFolder: 'DSH-Knowledge', args });
  assert.throws(
    () => saveVaultNote({ vaultPath, knowledgeFolder: 'DSH-Knowledge', args: { ...args, content: 'second' } }),
    /same title already exists/,
  );
});

test('updates require the matching expectedUpdatedAt and preserve custom frontmatter', (t) => {
  const vaultPath = makeVault(t);
  const knowledgeFolder = 'DSH-Knowledge';
  const saved = saveVaultNote({
    vaultPath,
    knowledgeFolder,
    args: { title: '可更新笔记', content: 'v1', tags: ['v1'] },
  });
  const filePath = path.join(vaultPath, saved.path);
  const original = parseFrontmatter(fs.readFileSync(filePath, 'utf8'));
  fs.writeFileSync(filePath, `---\nkb_id: ${saved.id}\ntitle: 可更新笔记\ntags: [v1]\nstatus: verified\ncreated: ${saved.createdAt}\nupdated: ${saved.updatedAt}\ncustom: keep-me\n---\n\nv1\n`, 'utf8');
  fs.appendFileSync(filePath, '');
  assert.throws(
    () => saveVaultNote({ vaultPath, knowledgeFolder, args: { id: saved.id, title: '可更新笔记', content: 'v2' } }),
    /expectedUpdatedAt is required/,
  );
  assert.throws(
    () => saveVaultNote({ vaultPath, knowledgeFolder, args: { id: saved.id, title: '可更新笔记', content: 'v2', expectedUpdatedAt: 'stale' } }),
    /conflict: note/,
  );
  const updated = saveVaultNote({
    vaultPath,
    knowledgeFolder,
    args: { id: saved.id, title: '可更新笔记', content: 'v2', expectedUpdatedAt: saved.updatedAt, tags: ['v2'] },
  });
  assert.equal(updated.created, false);
  assert.equal(updated.path, saved.path);
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.data.custom, 'keep-me');
  assert.deepEqual(parsed.data.tags, ['v2']);
  assert.equal(parsed.content.trim(), 'v2');
  assert.ok(original.data.updated);
});

test('paths cannot escape the vault or knowledge folder', (t) => {
  const vaultPath = makeVault(t);
  assert.throws(() => normalizeKnowledgeFolder('../outside'), /inside the vault/);
  assert.throws(() => resolveInside(vaultPath, '../outside.md'), /path escapes/);
  assert.throws(
    () => readVaultNote({ vaultPath, knowledgeFolder: 'DSH-Knowledge', ref: '../outside.md' }),
    /path escapes/,
  );
});

test('a vault note without frontmatter is still searchable', (t) => {
  const vaultPath = makeVault(t);
  fs.mkdirSync(path.join(vaultPath, 'Inbox'), { recursive: true });
  fs.writeFileSync(path.join(vaultPath, 'Inbox', '随手记.md'), '幂等重试要使用同一个幂等键。', 'utf8');
  const result = searchVaultNotes({
    vaultPath,
    knowledgeFolder: 'DSH-Knowledge',
    scope: 'vault',
    query: '幂等键',
  });
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].path, 'Inbox/随手记.md');
  assert.equal(result.matches[0].title, '随手记');
});

test('auto project uses a nested git root but not a parent home-like directory', (t) => {
  const root = makeVault(t);
  fs.mkdirSync(path.join(root, '.git'));
  const nested = path.join(root, 'project', 'subdir');
  fs.mkdirSync(nested, { recursive: true });
  assert.equal(autoProjectForCwd(nested), realPath(root));
  const noGit = makeVault(t);
  assert.equal(autoProjectForCwd(path.join(noGit, 'plain')), undefined);
});
