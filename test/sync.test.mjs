import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { apply } from '../index.js';
import { readVaultNote, saveVaultNote } from '../vault.js';
import { versions, generation } from '../history.js';

function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-windows-'));
  const vaultPath = path.join(root, 'notes');
  fs.mkdirSync(vaultPath);
  process.env.DSH_KB_STATE_DIR = path.join(root, 'state');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  const tools = {};
  let hook;
  apply({
    get: key => ({
      workingDirectory: { get: session => session.cwd },
      sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) },
    })[key],
    on(name, fn) { if (name === 'agent/pre-step') hook = fn; },
    tools: { register(tool) { tools[tool.name] = tool; }, get: name => tools[name] },
    systemPrompt: { section() {} },
  }, { vaultPath, ...options });
  const window = (cwd = repo) => {
    const agent = { session: { cwd } };
    return {
      async step(text) {
        const messages = text ? [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }] : [];
        const result = await hook({ agent }, async () => ({ kind: 'enter', messages }));
        return result.messages.find(m => m.source.kind === 'obsidian-kb-recall')?.content[0].text ?? '';
      },
      run(name, args) { return tools['obsidian_kb_' + name].execute(args, { agent }); },
    };
  };
  const save = args => saveVaultNote({ vaultPath, args, cwd: repo });
  const read = id => readVaultNote({ vaultPath, ref: id });
  return { window, repo, vaultPath, save, read };
}

const initial = { title: '用户状态字段规则', content: '原来使用零和一' };
const question = '用户状态字段应该怎么处理？';
function update(note, content, extra = {}) {
  return { id: note.id, title: note.title, content, expectedUpdatedAt: note.updatedAt,
    expectedRevision: note.revision, ...extra };
}

// Both writers have loaded the same stale revision before either is released.
async function race(vaultPath, changes) {
  const children = changes.map(() => fork(new URL('./writer.mjs', import.meta.url), [], { execArgv: [] }));
  try {
    await Promise.all(children.map(child => once(child, 'message', { signal: AbortSignal.timeout(10000) })));
    return await Promise.all(children.map(async (child, i) => {
      const response = once(child, 'message', { signal: AbortSignal.timeout(10000) });
      child.send({ vaultPath, args: changes[i] });
      return (await response)[0];
    }));
  } finally {
    for (const child of children) if (child.connected) child.disconnect();
  }
}

test('two processes update the same revision: one wins, history and the other window agree', async t => {
  const { window, save, read, vaultPath } = setup(t);
  const note = save(initial);
  const b = window();
  assert.match(await b.step(question), /原来使用/);
  const results = await race(vaultPath, [update(note, '改成三个状态'), update(note, '改成四个状态')]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.match(results.find(r => !r.ok).error, /conflict/);
  const latest = read(note.id);
  assert.equal(latest.revision, results.find(r => r.ok).revision);
  const notification = await b.step();
  assert.match(notification, /知识变更/);
  assert.ok(notification.includes(latest.content.trim()));
  assert.equal(await b.step(), '');
  const history = versions(vaultPath, note.id);
  assert.equal(history.length, 1);
  assert.equal(history[0].revision, note.revision);
  const id = note.id;
  const version = history[0].seq;
  assert.match(await b.run('history', { id }), /version=/);
  assert.match(await b.run('history', { id, version }), /原来使用/);
  await assert.rejects(b.run('history', { id: 'another', version }), /找不到/);
});

test('a new conclusion reaches only related windows and can be withdrawn', async t => {
  const { window, save, read } = setup(t);
  const a = window(), b = window(), c = window(), other = window(''), unrelated = window();
  for (const win of [a, b, c, other]) assert.equal(await win.step(question), '');
  await unrelated.step('灰度回滚策略');
  await a.run('save', initial);
  assert.equal(await a.step(), '');
  assert.match(await b.step(), /新增/);
  assert.match(await c.step('继续'), /原来使用/);
  assert.equal(await other.step(), '');
  assert.equal(await unrelated.step(), '');
  const listing = await a.run('search', { query: question });
  const id = listing.match(/\[(kb-\w+)\]/)[1];
  await a.run('save', update(read(id), '撤回的私密内容', { status: 'archived' }));
  const alert = await b.step();
  assert.match(alert, /已撤回/);
  assert.doesNotMatch(alert, /私密内容/);
  assert.equal(await b.step(), '');
  save(update(read(id), '使用新枚举', { status: 'verified' }));
  assert.match(await b.step(), /使用新枚举/);
  assert.match(await c.step(), /使用新枚举/);
  assert.equal(await b.step('不用知识库，用户状态字段'), '');
  save(update(read(id), '第三套规则'));
  assert.equal(await b.step(), '');
  assert.match(await c.step(), /第三套规则/);
});

test('changes drain in bounded batches and superseded versions are skipped', async t => {
  const { window, save, read } = setup(t, { indexLimit: 1 });
  const b = window();
  await b.step(question);
  const first = save(initial);
  save({ title: '用户状态展示', content: '展示标签' });
  save(update(read(first.id), '只接受最新版'));
  const changes = [await b.step(), await b.step()];
  assert.ok(changes.every(text => text.includes('知识变更')));
  assert.match(changes.join(''), /只接受最新版/);
  assert.doesNotMatch(changes.join(''), /原来使用/);
  assert.match(changes.join(''), /展示标签/);
  assert.equal(await b.step(), '');
});

test('manual edits, explicit reads, failed writes and retention', async t => {
  const { window, save, read, vaultPath } = setup(t);
  const b = window();
  const note = save(initial);
  await b.step('灰度发布');
  await b.run('read', { ref: note.id });
  fs.appendFileSync(path.join(vaultPath, note.path), '手改后的内容');
  assert.match(await b.step('继续'), /手改后的内容/);
  const token = generation(vaultPath);
  assert.throws(() => save(update(note, '错误覆盖')), /conflict/);
  assert.equal(generation(vaultPath), token);
  assert.deepEqual(versions(vaultPath, note.id), []);
  for (let n = 0; n < 31; n++) save(update(read(note.id), '第' + n + '版'));
  const rows = versions(vaultPath, note.id);
  assert.equal(rows.length, 30);
  assert.match(versions(vaultPath, note.id, rows[0].seq).raw, /第29版/);
  assert.equal(versions(vaultPath, note.id, 1), undefined);
  assert.match(await b.step(), /第30版/);
});

test('two first-time creators cannot silently replace one another', async t => {
  const { vaultPath } = setup(t);
  const results = await race(vaultPath, [initial, { ...initial, content: '第二个窗口' }]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.match(results.find(r => !r.ok).error, /same title/);
});
