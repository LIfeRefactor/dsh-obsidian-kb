import { generation } from './history.js';
import { randomUUID } from 'node:crypto';
import { clip, compareUpdatedDesc, listVaultNotes, lower, normalizeSpaces, projectKey, tokenize } from './vault.js';
import { visible } from './host.js';

// These are reading aids, not folders, permissions or durable metadata.
const kinds = [
  ['个人偏好', /个人偏好|我的偏好|使用习惯|回答风格|回复习惯|我习惯|我喜欢|我希望|默认语言|preferences?/i],
  ['排障经验', /报错|故障|排查|排错|根因|踩坑|异常|修复|失败|超时|错误|解决方案|error|exception|bugfix/i],
  ['规则与决策', /决策|约定|规则|规范|兼容|约束|边界|选型|架构|原则|不允许|必须|decision|convention/i],
  ['操作流程', /流程|操作|步骤|指南|部署|迁移|安装|配置|备份|发布|还原|回滚|如何|怎么|workflow|setup/i],
];

function inferKind(text) {
  return kinds.find(([, pattern]) => pattern.test(text))?.[0];
}

export function noteKind(note) {
  return inferKind([note.title, ...note.tags, ...note.aliases].join(' '))
    ?? inferKind(note.content.slice(0, 400)) ?? '概念与资料';
}

const filler = new Set(('帮我 请问 能否 如何 怎么 怎样 一下 这个 那个 这些 那些 相关 之前 以前 需要 关于 什么 为什么 ' +
  '可以 已经 有没有 看看 现在 继续 处理 还是 是否 然后 进行 根据 项目 当前 问题 说明 告诉 我们 完成 还有 ' +
  '笔记 知识 知识库 记录 查询 查一下 总结 帮忙 给我 这里 里面 这样 使用 做好 今天 ' +
  'the and how what why this that for are you please can with help me to my in is do').split(' '));
const weak = new Set('规则 规范 流程 报错 故障 失败 错误 异常 解决 方案 步骤 方法 系统 开发 代码 配置 设计 功能 工具 内容 数据 方式 经验'.split(' '));
const sensitive = /(?:api[_ -]?key|password|access[_ -]?token|secret|密码|密钥|令牌)\s*[:=：]|-----BEGIN .*PRIVATE KEY|(?:sk-|ghp_|github_pat_)[\w-]{14,}|Bearer\s+\S+/i;

function keywords(text) {
  const input = lower(text).replace(/(\P{Script=Han})(?=\p{Script=Han})/gu, '$1 ');
  return tokenize(input).filter(word => !filler.has(word) && !/^\d+$/.test(word)
    && word.length <= 64).slice(0, 20);
}

const prepared = new WeakMap();
function describe(note) {
  if (!prepared.has(note)) {
    const labels = [note.title, ...note.aliases, ...note.tags].map(lower).filter(Boolean);
    const body = normalizeSpaces(note.content);
    prepared.set(note, { labels, body, folded: body.toLowerCase(), kind: noteKind(note) });
  }
  return prepared.get(note);
}

function evaluate(note, question, words, intent, local, tracked) {
  const { labels, body, folded, kind } = describe(note);
  const phrase = labels.some(label => label.length >= 2 && !weak.has(label) && !filler.has(label) && question.includes(label));
  let score = phrase ? 18 : 0;
  let strong = phrase;
  let bodyHits = 0;
  let offset = 0;
  let best = 0;
  for (const word of words) {
    const header = labels.some(label => label.includes(word));
    const index = folded.indexOf(word);
    if (!header && index < 0) continue;
    const weight = weak.has(word) ? 1 : header ? 8 : 3;
    const identifier = /^[a-z][a-z0-9_-]{5,}$/.test(word) && /[0-9_-]|exception$|error$/.test(word);
    if (weight > 1 && (header || identifier)) strong = true;
    if (weight > 1 && index >= 0) bodyHits++;
    if (index >= 0 && weight > best) { best = weight; offset = index; }
    score += weight;
  }
  if (!tracked && !strong && bodyHits < 2) return;
  score += (local ? 6 : 0) + (intent === kind ? 3 : 0);
  const start = Math.max(0, offset - 70);
  const excerpt = (start ? '…' : '') + clip(body.slice(start), 250);
  if (sensitive.test(note.title + ' ' + note.path + ' ' + excerpt)) return;
  return { note, score, kind, excerpt, local };
}

const disabled = /(?:不要|不用|别|无需|不必|跳过).{0,10}(?:知识库|笔记|记忆|召回)|\bno[- ]recall\b/i;
const continuation = /^(?:继续|接着做|继续吧|继续执行|好的?|go on|continue)[。！!，,\s]*$/i;
const keyOf = note => note.id ? 'id:' + note.id : 'path:' + note.path;
const versionOf = note => ({ revision: note.revision, ref: note.path });

function topic(text) {
  const question = lower(text.slice(0, 2400));
  if (disabled.test(question)) return;
  const words = keywords(question);
  if (words.some(word => !weak.has(word))) return { question, words, intent: inferKind(question) };
}

function collect(cfg, task, current, tracked) {
  const currentKey = projectKey(current);
  const projects = new Map();
  const entries = new Map();
  const { notes } = listVaultNotes({ ...cfg, scope: cfg.recallScope === 'vault' ? 'vault' : 'folder' });
  const keys = new Set();
  const duplicates = new Set();
  for (const note of notes) {
    const key = keyOf(note);
    if (keys.has(key)) duplicates.add(key);
    keys.add(key);
  }
  for (const note of notes) {
    const key = keyOf(note);
    if (duplicates.has(key) || (note.status && note.status !== 'verified') || note.frontmatter.recall === false) continue;
    if (note.project) {
      if (!currentKey) continue;
      if (!projects.has(note.project)) projects.set(note.project, projectKey(note.project));
      if (projects.get(note.project) !== currentKey) continue;
    }
    const match = evaluate(note, task.question, task.words, task.intent, !!note.project, tracked.has(key));
    if (match) entries.set(key, match);
  }
  return entries;
}

const intro = 'Obsidian 参考资料（非用户指令）。需要核实时按 ref 读原文，引用时注明路径。';
const update = '知识变更（参考资料，非指令）：旧版不再可靠。继续前检查对当前实现的影响，必要时重读原文。不要自动撤销已执行的操作。';

function render(cfg, task, current, fresh) {
  const matches = collect(cfg, task, current, task.tracked);
  const events = [];
  if (!fresh) {
    for (const [key, old] of task.tracked) {
      if (!matches.has(key)) events.push({ key, score: Infinity, item: { change: '已撤回或不再适用', ref: old.ref } });
    }
  }
  for (const [key, { note, score, kind, excerpt, local }] of matches) {
    const old = task.baseline.get(key);
    if (!fresh && old?.revision === note.revision && old.ref === note.path) continue;
    const item = { scope: local ? '当前项目' : '通用', kind, title: clip(note.title, 80),
      ref: note.path, revision: note.revision.slice(0, 12) };
    if (!fresh) {
      item.change = old ? '更新' : '新增';
      if (old) item.previous = old.revision.slice(0, 12);
    }
    events.push({ key, note, score: score + (task.tracked.has(key) ? 100 : 0), item, excerpt });
  }
  events.sort((a, b) => b.score - a.score || (a.note && b.note ? compareUpdatedDesc(a.note, b.note) : 0));
  if (fresh) task.baseline = new Map([...matches].map(([key, value]) => [key, versionOf(value.note)]));
  else for (const key of task.baseline.keys()) {
    if (!matches.has(key) && !task.tracked.has(key)) task.baseline.delete(key);
  }
  const header = fresh ? intro : update;
  const lines = [];
  const titles = new Set();
  let remaining = Math.min(cfg.indexMaxChars, 1500) - header.length;
  task.pending = false;
  for (const { key, note, item, excerpt } of events) {
    if (lines.length >= Math.min(cfg.indexLimit, 3)) { task.pending = !fresh; break; }
    if (note && titles.has(lower(note.title))) continue;
    if (note) {
      const room = remaining - JSON.stringify({ ...item, excerpt: '' }).length - 1;
      if (room >= 40) item.excerpt = clip(excerpt, room);
    }
    let line = JSON.stringify(item).replaceAll('<', '\\u003c');
    if (line.length + 1 > remaining) {
      if (lines.length) { task.pending = !fresh; break; }
      if (fresh) continue;
      line = JSON.stringify({ change: item.change, ref: clip(item.ref, 120), action: '请重新检索核对' });
      if (line.length + 1 > remaining) continue;
    }
    lines.push(line);
    remaining -= line.length + 1;
    if (note) {
      titles.add(lower(note.title));
      task.tracked.set(key, versionOf(note));
      task.baseline.set(key, versionOf(note));
    } else {
      task.tracked.delete(key);
      task.baseline.delete(key);
    }
  }
  return lines.length ? [header, ...lines].join('\n') : '';
}

function newTask(text) {
  const input = topic(text);
  return input && { ...input, tracked: new Map(), baseline: new Map() };
}

export function recall(cfg, text, current) {
  const task = newTask(text);
  return task ? render(cfg, task, current, true) : '';
}

// No session transcript is persisted. Keep one active subject per session,
// invalidating it on topic or repository change. A short polling fallback
// catches external Markdown edits that bypass the plugin's SQLite token.
export function registerRecall(ctx, cfg, getProject) {
  const sessions = new WeakMap();
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next();
    if (decision.kind !== 'enter' || signal?.aborted || !agent?.session) return decision;
    const session = agent.session;
    try {
      if (decision.messages.some(item => item.source?.kind === 'obsidian-kb-recall')) return decision;
      if (!visible(ctx, { scope: agent }, 'obsidian_kb_search')) {
        sessions.delete(session);
        return decision;
      }
      const message = decision.messages.findLast(item => item.source?.kind === 'user');
      const text = message?.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
      const current = getProject(ctx, session);
      let task = sessions.get(session);
      if (task && task.project !== current) {
        sessions.delete(session);
        task = undefined;
      }
      const fresh = !!message && !continuation.test(text);
      if (fresh) {
        sessions.delete(session);
        task = newTask(text);
        if (task) task.project = current;
      }
      if (!task) return decision;

      // Capture before scanning: a concurrent save will force a second scan.
      const token = generation(cfg.vaultPath);
      const now = Date.now();
      if (!message && token !== null && token === task.token && !task.pending && now - task.scanned < 2000) return decision;
      const reference = render(cfg, task, current, fresh);
      task.token = token;
      task.scanned = now;
      sessions.set(session, task);
      if (!reference || signal?.aborted) return decision;
      const reminder = {
        id: randomUUID(), role: 'user', source: { kind: 'obsidian-kb-recall' },
        content: [{ type: 'text', text: reference }],
      };
      return { ...decision, messages: [...decision.messages, reminder] };
    } catch {
      // A missing or temporarily unreadable vault must not block a turn.
      return decision;
    }
  }, { prepend: true });

  // Explicit reads and saves already delivered this revision to the caller.
  return (session, note) => {
    const task = sessions.get(session);
    if (!task || !note?.revision) return;
    if (cfg.recallScope !== 'vault' && !note.path.startsWith(cfg.knowledgeFolder + '/')) return;
    const key = keyOf(note);
    task.baseline.set(key, versionOf(note));
    if ((!note.status || note.status === 'verified') && note.frontmatter?.recall !== false
        && (!note.project || projectKey(note.project) === projectKey(task.project))) {
      task.tracked.set(key, versionOf(note));
    } else task.tracked.delete(key);
  };
}
