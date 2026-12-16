import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const state = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-state-'));
process.env.DSH_KB_STATE_DIR = state;
after(() => fs.rmSync(state, { recursive: true, force: true }));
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
  const revision = readVaultNote({ vaultPath, knowledgeFolder, ref: saved.id }).revision;
  fs.appendFileSync(filePath, 'manual edit');
  const args = { id: saved.id, title: '可更新笔记', content: 'v2', expectedUpdatedAt: saved.updatedAt };
  assert.throws(() => saveVaultNote({ vaultPath, knowledgeFolder, args: { ...args, expectedRevision: revision } }), /conflict/);
  assert.ok(fs.readFileSync(filePath, 'utf8').endsWith('manual edit'));
  const updated = saveVaultNote({
    vaultPath,
    knowledgeFolder,
    args: { id: saved.id, title: '可更新笔记', content: 'v2', expectedUpdatedAt: saved.updatedAt, expectedRevision: readVaultNote({ vaultPath, knowledgeFolder, ref: saved.id }).revision, tags: ['v2'] },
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

test('index refreshes only changed files, tracks membership and isolates scopes', t => {
  const vaultPath = makeVault(t);
  const options = { vaultPath, query: '' };
  const saved = saveVaultNote({ vaultPath, args: { title: '笔记', content: '原始内容' } });
  const file = path.join(vaultPath, 'Inbox.md');
  fs.writeFileSync(file, 'old');
  assert.deepEqual(searchVaultNotes(options).stats, { parsed: 2, reused: 0 });
  assert.equal(listVaultNotes({ ...options, scope: 'folder' }).notes.length, 1);
  assert.deepEqual(searchVaultNotes(options).stats, { parsed: 0, reused: 2 });
  fs.appendFileSync(file, ' new');
  const changed = searchVaultNotes({ ...options, query: 'new' });
  assert.deepEqual(changed.stats, { parsed: 1, reused: 1 });
  assert.equal(changed.shown[0].path, 'Inbox.md');
  fs.renameSync(file, path.join(vaultPath, 'Moved.md'));
  assert.equal(searchVaultNotes({ ...options, query: 'new' }).shown[0].path, 'Moved.md');
  fs.unlinkSync(path.join(vaultPath, 'Moved.md'));
  assert.equal(searchVaultNotes(options).totalInScope, 1);
  const note = readVaultNote({ vaultPath, ref: saved.id });
  saveVaultNote({ vaultPath, args: { ...saved, content: '最新内容', expectedUpdatedAt: note.updatedAt, expectedRevision: note.revision } });
  assert.equal(searchVaultNotes({ ...options, query: '最新内容' }).shown[0].id, saved.id);
});

test('Chinese search ranks exact titles, aliases and split terms; mixed identifiers work', t => {
  const vaultPath = makeVault(t);
  fs.writeFileSync(path.join(vaultPath, '灰度发布回滚.md'), '发布流程');
  fs.writeFileSync(path.join(vaultPath, '别名.md'), '---\naliases: [灰度发布回滚, BetaPlan]\n---\n备选方案');
  fs.writeFileSync(path.join(vaultPath, '分词.md'), '先灰度，再发布；异常就回滚。');
  fs.writeFileSync(path.join(vaultPath, '登录.md'), 'OAuth 认证');
  const search = query => searchVaultNotes({ vaultPath, query }).shown.map(note => note.title);
  assert.deepEqual(search('灰度发布回滚'), ['灰度发布回滚', '别名', '分词']);
  assert.deepEqual(search('betaplan'), ['别名']);
  assert.deepEqual(search('OAuth登录'), ['登录']);
  assert.deepEqual(search('无关词汇'), []);
});

test('plugin search and prompt honor folder scope', async t => {
  const { apply } = await import('../index.js');
  const vaultPath = makeVault(t);
  const tools = {};
  let prompt;
  apply({ on() {}, get: key => key === 'sandboxPolicy' ? { resolve: () => ({ mode: 'danger-full-access' }) } : undefined, tools: { register(tool) { tools[tool.name] = tool; } },
    systemPrompt: { section(section) { prompt = section; } } }, { vaultPath, searchScope: 'folder' });
  await tools.obsidian_kb_save.execute({ title: '发布说明', content: '灰度之后可以回滚' });
  fs.writeFileSync(path.join(vaultPath, '其他.md'), '灰度');
  const result = await tools.obsidian_kb_search.execute({ query: '灰度回滚' });
  assert.match(result, /知识目录 DSH-Knowledge/);
  assert.match(result, /发布说明/);
  assert.doesNotMatch(result, /其他.md/);
  assert.doesNotMatch(prompt.text({}), /发布说明/);
  assert.match(prompt.text({}), /自动召回/);
});

test('ambiguous ids and non-Markdown paths fail closed', t => {
  const vaultPath = makeVault(t);
  const args = { title: '重复编号', content: '原文' };
  const saved = saveVaultNote({ vaultPath, args });
  fs.copyFileSync(path.join(vaultPath, saved.path), path.join(vaultPath, 'DSH-Knowledge', 'copy.md'));
  assert.throws(() => readVaultNote({ vaultPath, ref: saved.id }), /Ambiguous/);
  assert.throws(() => saveVaultNote({ vaultPath, args: { ...args, id: saved.id } }), /Ambiguous/);
  assert.throws(() => readVaultNote({ vaultPath, ref: 'DSH-Knowledge/file.txt' }), /Markdown/);
});

test('DSH project resolution, approval, pagination and prompt scoping', async t => {
  const { apply } = await import('../index.js');
  const vaultPath = makeVault(t);
  const cwd = makeVault(t);
  fs.mkdirSync(path.join(cwd, '.git'));
  const exec = { agent: { session: {} }, callId: 'save-1' };
  const tools = {};
  let prompt;
  let decision = 'rejected';
  const services = {
    workingDirectory: { get: session => session === exec.agent.session ? cwd : undefined },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    approval: { request: request => {
      assert.equal(request.callId, exec.callId);
      assert.equal(request.toolName, 'obsidian_kb_save');
      return decision;
    } },
  };
  apply({ on() {}, get: key => services[key],
    tools: { register(tool) { tools[tool.name] = tool; }, get: (name, scope) => scope === 'hidden' ? undefined : tools[name] },
    systemPrompt: { section(section) { prompt = section; } },
  }, { vaultPath });
  const args = { title: '项目约定', content: 'a😀b' };
  await assert.rejects(tools.obsidian_kb_save.execute(args, exec), /未获批准/);
  assert.deepEqual(fs.readdirSync(vaultPath), []);
  decision = 'allowed-once';
  await tools.obsidian_kb_save.execute(args, exec);
  saveVaultNote({ vaultPath, args: { title: '候选条目', status: 'candidate', content: '未确认' } });
  assert.match(await tools.obsidian_kb_status.execute({}, exec), /关联 1 篇/);
  assert.equal(prompt.text({ scope: 'hidden' }), '');
  assert.doesNotMatch(prompt.text({ session: exec.agent.session }), /候选条目/);
  const search = { query: '', currentProjectOnly: true };
  const result = await tools.obsidian_kb_search.execute(search, exec);
  assert.match(result, /项目约定/);
  assert.doesNotMatch(result, /候选条目/);
  await assert.rejects(tools.obsidian_kb_search.execute(search), /Git 项目/);
  const ref = result.match(/\[(kb-\w+)\]/)[1];
  const first = await tools.obsidian_kb_read.execute({ ref, limit: 3 });
  assert.match(first, /a😀/);
  assert.doesNotMatch(first, /expectedRevision/);
  const offset = Number(first.match(/offset=(\d+)/)[1]);
  const last = await tools.obsidian_kb_read.execute({ ref, offset });
  assert.match(last, /b\n/);
  assert.match(last, /expectedRevision=/);
});

test('DSH configuration preview is read-only and apply merges through configEditor', async t => {
  const { apply } = await import('../index.js');
  const { name, change, invalid } = { name: 'obsidian_kb_configure', change: { vaultPath: makeVault(t), searchScope: 'folder' }, invalid: { knowledgeFolder: '../bad' } };
  const entry = {};
  const tools = {};
  let saved;
  const services = {
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    configEditor: { edit: async (target, update) => {
      assert.equal(target, entry);
      saved = update({ customField: 'keep' });
    } },
  };
  apply({ on() {}, fiber: { entry }, get: key => services[key], tools: { register(tool) { tools[tool.name] = tool; } },
    systemPrompt: { section() {} } }, {});
  const configure = tools[name];
  await assert.rejects(configure.execute(invalid));
  assert.match(await configure.execute(change), /预览/);
  assert.equal(saved, undefined);
  await configure.execute({ ...change, apply: true });
  assert.deepEqual(saved, { customField: 'keep', ...change });
  delete services.configEditor;
  await assert.rejects(configure.execute({ ...change, apply: true }), /无法保存/);
});
