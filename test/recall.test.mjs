import test, { after } from 'node:test';

const state = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-state-'));
process.env.DSH_KB_STATE_DIR = state;
after(() => fs.rmSync(state, { recursive: true, force: true }));
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { apply } from '../index.js';
import { saveVaultNote } from '../vault.js';
import { noteKind, recall } from '../recall.js';

function fixture(t, overrides = {}) {
  const vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-recall-'));
  t.after(() => fs.rmSync(vaultPath, { recursive: true, force: true }));
  const cwd = path.join(vaultPath, 'repo');
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  const cfg = { vaultPath, indexLimit: 8, indexMaxChars: 2600, ...overrides };
  const add = (title, content, opts = {}) => saveVaultNote({ vaultPath, args: { title, content, ...opts } });
  return { cfg, cwd, add };
}

test('recall prefers this repository and excludes different or unknown project contexts', t => {
  const { cfg, cwd, add } = fixture(t);
  add('接口字段兼容规则', '原有字段仅增不改', { project: cwd });
  add('接口字段兼容规则（B）', '其他项目的约定', { project: path.join(cfg.vaultPath, 'elsewhere') });
  add('接口字段兼容规则（共享）', '通用资料');
  const query = '帮我查一下接口字段兼容规则';
  const local = recall(cfg, query, cwd);
  assert.match(local, /原有字段仅增不改/);
  assert.ok(local.indexOf('原有字段') < local.indexOf('通用资料'));
  assert.doesNotMatch(local, /其他项目/);
  assert.match(recall(cfg, query), /通用资料/);
  assert.doesNotMatch(recall(cfg, query), /原有字段|其他项目/);
});

test('only eligible notes within the knowledge folder are recalled; limits and opt-out hold', t => {
  const { cfg, add } = fixture(t);
  for (const status of ['candidate', 'archived']) add('灰度发布' + status, '不应出现', { status });
  fs.writeFileSync(path.join(cfg.vaultPath, '灰度发布.md'), '不应出现');
  const dir = path.join(cfg.vaultPath, 'DSH-Knowledge');
  fs.writeFileSync(path.join(dir, '灰度发布隐私.md'), '---\nrecall: false\n---\n不应出现');
  add('灰度发布账号', 'password: example-value');
  assert.equal(recall(cfg, '怎么灰度发布？'), '');
  for (let i = 0; i < 8; i++) add('灰度发布' + i, '原文'.repeat(500));
  const context = recall(cfg, '怎么灰度发布？');
  assert.doesNotMatch(context, /不应出现|example-value/);
  assert.equal(context.split('\n').length, 4);
  assert.ok(context.length <= 1500);
  assert.ok(recall({ ...cfg, indexMaxChars: 500 }, '灰度发布').length <= 500);
  for (const q of ['继续', '你好', '不用知识库，怎么灰度发布', 'no-recall 灰度发布', '']) {
    assert.equal(recall(cfg, q), '');
  }
});

test('recallScope=vault extends recall to notes outside the knowledge folder without relaxing eligibility', t => {
  const { cfg } = fixture(t);
  const outsideDir = path.join(cfg.vaultPath, '参考资料');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, '外部规则.md'), '---\nstatus: verified\n---\n外部目录的唯一兼容规则');
  fs.writeFileSync(path.join(outsideDir, '外部候选.md'), '---\nstatus: candidate\n---\n不应被自动召回');
  fs.writeFileSync(path.join(outsideDir, '外部排除.md'), '---\nrecall: false\n---\n也不应被自动召回');
  const folderCfg = { ...cfg, recallScope: 'folder' };
  const vaultCfg = { ...cfg, recallScope: 'vault' };
  assert.equal(recall(folderCfg, '外部目录的唯一兼容规则'), '');
  assert.match(recall(vaultCfg, '外部目录的唯一兼容规则'), /外部目录的唯一兼容规则/);
  assert.doesNotMatch(recall(vaultCfg, '不应被自动召回'), /不应被自动召回/);
  assert.doesNotMatch(recall(vaultCfg, '也不应被自动召回'), /也不应被自动召回/);
});

test('virtual categories need no frontmatter and long notes return relevant passages', t => {
  const { cfg, add } = fixture(t);
  for (const [title, kind] of [['个人偏好', '个人偏好'], ['重试规则', '规则与决策'],
    ['发布流程', '操作流程'], ['连接超时', '排障经验'], ['术语表', '概念与资料']]) {
    assert.equal(noteKind({ title, tags: [], aliases: [], content: '' }), kind);
  }
  add('开发杂记', '铺垫'.repeat(500) + '事务回滚时必须释放锁。');
  assert.match(recall(cfg, '事务回滚'), /释放锁/);
});

test('pre-step uses only a fresh user message in the active agent scope', async t => {
  const { cfg, cwd, add } = fixture(t);
  const note = add('接口字段兼容规则', '只追加字段', { project: cwd });
  const agent = { session: {} };
  const execution = { agent, signal: new AbortController().signal };
  const file = path.join(cfg.vaultPath, note.path);
  const before = fs.readFileSync(file);
  let hook;
  const ctx = {
    get: key => key === 'workingDirectory' ? { get: () => cwd } : undefined,
    on(name, fn) { assert.equal(name, 'agent/pre-step'); hook = fn; },
    tools: { register() {}, get: (name, scope) => scope === agent && name === 'obsidian_kb_search' },
    systemPrompt: { section() {} },
  };
  apply(ctx, { ...cfg, autoRecall: false });
  assert.equal(hook, undefined);
  apply(ctx, cfg);
  const input = { source: { kind: 'user' }, content: [{ type: 'text', text: '这个接口能把旧字段改名吗？' }] };
  const step = { kind: 'enter', messages: [input] };
  const run = (decision, extra = {}) => hook({ ...execution, ...extra }, async () => decision);
  const result = await run(step);
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[1].source.kind, 'obsidian-kb-recall');
  assert.match(result.messages[1].content[0].text, /只追加字段/);
  assert.equal(step.messages.length, 1);
  assert.equal(await run(result), result);
  assert.equal(await run(step, { agent: {} }), step);
  assert.equal(await run(step, { signal: AbortSignal.abort() }), step);
  for (const decision of [
    { kind: 'reject' }, { kind: 'enter', messages: [] },
    { kind: 'enter', messages: [{ ...input, source: { kind: 'runtime-context' } }] },
  ]) assert.equal(await run(decision), decision);
  assert.deepEqual(fs.readFileSync(file), before);
  fs.unlinkSync(file);
  assert.equal(await run(step), step);
});

test('exact error identifiers in the body and short aliases work without manual categories', t => {
  const { cfg, add } = fixture(t);
  add('编译记录', '遇到 CS0246 时要检查引用。');
  assert.match(recall(cfg, 'CS0246 怎么修复？'), /检查引用/);
  fs.writeFileSync(path.join(cfg.vaultPath, 'DSH-Knowledge', '旧记录.md'), '---\naliases: [SAML]\n---\n检查证书到期时间');
  assert.match(recall(cfg, 'SAML 登录'), /证书到期/);
});
