import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import { candidates, selectWithModel } from '../extract.js';
import { listVaultNotes } from '../vault.js';

const rule = '以后这个项目的用户状态字段必须统一使用数字枚举';
const preference = '我个人偏好在代码审查时先列出严重问题';
const wait = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, { mode = 'local', restricted = false, model, root } = {}) {
  if (!root) {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-capture-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, '.git'));
  }
  process.env.DSH_KB_STATE_DIR = path.join(root, 'state');
  const hooks = {};
  const tools = {};
  const calls = [];
  const cleanup = [];
  const agent = { session: { id: 'fixture' } };
  const services = {
    workingDirectory: { get: () => root },
    sandboxPolicy: { resolve: () => ({ mode: restricted ? 'workspace-write' : 'danger-full-access' }) },
    approval: { request: async () => 'allowed-once' },
    llm: { async *stream(opts) {
      calls.push(opts);
      if (model) return yield* model(opts);
      yield { type: 'reasoning-delta', index: 0, text: 'ignore me' };
      yield { type: 'text-delta', index: 1, text: '{"index":' };
      yield { type: 'block-end', index: 1, block: { type: 'text', text: '{"index":0}' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } },
  };
  apply({
    on(event, fn) { (hooks[event] ??= []).push(fn); },
    effect(fn) { cleanup.push(fn()); },
    get: key => services[key],
    systemPrompt: { section() {} },
    tools: { register(tool) { tools[tool.name] = tool; }, get: name => tools[name] },
  }, { vaultPath: root, autoCapture: mode });
  const emit = (type, data) => {
    for (const fn of hooks['session/event'] ?? []) fn(agent.session, { type, data });
  };
  let n = 0;
  async function turn(text, { reason = 'completed', answer, failure, source = 'user', manual } = {}) {
    const turn = ++n;
    const message = { source: { kind: source }, content: [{ type: 'text', text }] };
    const payload = { agent, turn, modelSelection: { provider: 'test-provider', model: 'test-model' } };
    emit('turn/start', { turn });
    let next = async () => ({ kind: 'enter', messages: [message] });
    for (const fn of hooks['agent/pre-step'] ?? []) {
      const inner = next;
      next = () => fn(payload, inner);
    }
    const decision = await next();
    for (const entry of decision.messages) emit('user/message', entry);
    if (manual) await tools.obsidian_kb_save.execute(manual, { agent });
    if (answer) {
      emit('tool/result', { turn, message: { isError: !!failure, content: [{ type: 'text', text: 'raw log' }] } });
      emit('assistant/message', { turn, message: { content: [{ type: 'text', text: answer }] } });
    }
    emit('turn/end', { turn, reason: { kind: reason } });
    await wait();
  }
  return { root, calls, turn, services, tools,
    run: (name, args = {}) => tools['obsidian_kb_' + name].execute(args, { agent }),
    notes: () => listVaultNotes({ vaultPath: root, scope: 'folder' }).notes,
    dispose: () => cleanup.forEach(fn => fn()),
  };
}

test('off has no model side effects; local captures original text with project isolation', async t => {
  const disabled = fixture(t, { mode: 'off' });
  await disabled.turn(rule);
  assert.deepEqual(disabled.notes(), []);
  assert.ok(!disabled.tools.obsidian_kb_pending);
  const f = fixture(t);
  await f.turn(rule);
  await f.turn(preference);
  assert.equal(f.notes().length, 2);
  assert.equal(f.calls.length, 0);
  const project = f.notes().find(n => n.project);
  assert.equal(project.content.trim(), rule);
  assert.equal(project.project, fs.realpathSync.native(f.root));
  assert.equal(f.notes().find(n => !n.project).content.trim(), preference);
});

test('filter rejects chat, questions, opt-outs, secrets, synthetic sources and incomplete turns', async t => {
  const f = fixture(t, { mode: 'model' });
  for (const text of ['继续', rule + '？', '例如，' + rule, '不用记录。' + rule,
    '不要记住。' + rule, rule + '。密码是 abc', rule + '。API_KEY=abc', '临时要求：' + rule,
    rule + ' no-capture', '以后可能会使用这套规则', '我在这里贴一段日志']) await f.turn(text);
  for (const reason of ['aborted', 'error', 'interrupted', 'max-tokens', 'blocked']) await f.turn(rule, { reason });
  await f.turn(rule, { source: 'obsidian-kb-recall' });
  await f.turn(rule, { answer: '错误', failure: true });
  assert.equal(f.calls.length, 0);
  assert.equal(f.notes().length, 0);
});

test('independent model receives only selected sentences, and repeated conclusions are free', async t => {
  const f = fixture(t, { mode: 'model' });
  await f.turn('其他无关对话。' + rule, { answer: 'irrelevant reply' });
  const opts = f.calls[0];
  assert.equal(opts.model, 'test-model');
  assert.equal(opts.provider, 'test-provider');
  assert.equal(opts.tools, undefined);
  assert.equal(opts.sessionId, 'fixture');
  assert.equal(opts.messages.length, 1);
  assert.doesNotMatch(JSON.stringify(opts), /其他无关|raw log|irrelevant reply/);
  assert.equal(f.notes()[0].content.trim(), rule);
  await f.turn(rule);
  assert.equal(f.calls.length, 1);
  await f.turn('以后这个项目的用户状态字段必须统一使用文本枚举');
  assert.equal(f.notes().length, 1);
  assert.match(await f.run('pending'), /相似/);
});

test('untrusted model content cannot create a note or supply a different fact', async t => {
  for (const output of ['{"index":-1}', '{"index":9}', '{"index":0,"text":"invented"}', 'not-json']) {
    const llm = { async *stream() {
      yield { type: 'text-delta', index: 0, text: output };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } };
    const result = selectWithModel(llm, {}, [{ text: rule }], new AbortController().signal);
    if (output.includes('-1')) assert.equal(await result, undefined);
    else await assert.rejects(result);
  }
  const f = fixture(t, { mode: 'model', async *model() {
    yield { type: 'text-delta', text: '{"index":0}', index: 0 };
    yield { type: 'finish', reason: { kind: 'error' } };
  } });
  await f.turn(rule);
  assert.match(await f.run('status'), /失败/);
  assert.equal(f.notes().length, 0);
});

test('restricted mode defers approval until an explicit save; rejection does not write', async t => {
  const f = fixture(t, { restricted: true });
  await f.turn(rule);
  assert.equal(f.notes().length, 0);
  const { id } = JSON.parse(await f.run('pending'));
  f.services.approval.request = async () => 'rejected';
  await assert.rejects(f.run('pending', { action: 'save', id }), /未获批准/);
  assert.equal(f.notes().length, 0);
  f.services.approval.request = async () => 'allowed-once';
  assert.match(await f.run('pending', { action: 'save', id }), /已保存/);
  assert.equal(f.notes().length, 1);
  assert.match(await f.run('pending'), /没有/);
});

test('tool-backed repair is a candidate only, and failure is not evidence', async t => {
  const f = fixture(t);
  const answer = '故障原因是迁移后缺失数据库索引';
  await f.turn('请定位故障', { answer, failure: true });
  assert.match(await f.run('pending'), /没有/);
  await f.turn('请定位故障', { answer });
  const item = JSON.parse(await f.run('pending'));
  assert.equal(item.text, answer);
  assert.equal(f.notes().length, 0);
  await f.run('pending', { action: 'dismiss', id: item.id });
  assert.match(await f.run('pending'), /没有/);
});

test('manual tool save suppresses second extraction, disabled project scope never becomes global', async t => {
  const f = fixture(t, { mode: 'model' });
  await f.turn(rule, { manual: { title: '用户状态', content: '使用枚举' } });
  assert.equal(f.calls.length, 0);
  assert.equal(f.notes().length, 1);
  assert.deepEqual(candidates({ user: rule }), []);
});

test('model job does not block the turn and unload cancels a late response', async t => {
  let release;
  const block = new Promise(resolve => { release = resolve; });
  const f = fixture(t, { mode: 'model', async *model() {
    await block;
    yield { type: 'text-delta', index: 0, text: '{"index":0}' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } });
  await f.turn(rule);
  assert.equal(f.calls.length, 1);
  assert.equal(f.notes().length, 0);
  f.dispose();
  assert.equal(f.calls[0].signal.aborted, true);
  release();
  await wait();
  assert.equal(f.notes().length, 0);
});

test('two simultaneous extractions are deduplicated inside the vault writer lock', async t => {
  let release;
  const block = new Promise(resolve => { release = resolve; });
  const model = async function* () {
    await block;
    yield { type: 'text-delta', index: 0, text: '{"index":0}' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  };
  const a = fixture(t, { mode: 'model', model });
  const b = fixture(t, { mode: 'model', model, root: a.root });
  await Promise.all([a.turn(rule), b.turn(rule)]);
  release();
  await wait();
  assert.equal(a.notes().length, 1);
  assert.match([await a.run('status'), await b.run('status')].join(' '), /跳过重复/);
});
