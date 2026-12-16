import { randomUUID } from 'node:crypto';
import { authorizeWrite, visible } from './host.js';
import { candidates, excluded, plain, selectWithModel, compareCandidate } from './extract.js';
import { clip, listVaultNotes, projectKey, saveVaultNote } from './vault.js';

function canWrite(ctx, session) {
  return ctx.get('sandboxPolicy')?.resolve({ session }).mode === 'danger-full-access';
}

function noteArgs(choice, project) {
  return {
    title: choice.kind + ' · ' + clip(choice.text, 48),
    content: choice.text,
    project: choice.kind === '个人偏好' ? '' : project,
    tags: [choice.kind],
    sources: [choice.source === 'user' ? 'DSH 用户明确陈述' : 'DSH 排障记录（人工确认）'],
    status: 'verified',
  };
}

function publish(cfg, args, reviewed = false) {
  return saveVaultNote({ vaultPath: cfg.vaultPath, knowledgeFolder: cfg.knowledgeFolder,
    args, capture: { reviewed } });
}

function registerPending(ctx, cfg, stateFor, observe) {
  ctx.tools.register({
    name: 'obsidian_kb_pending',
    host: 'independent',
    description: '仅查看当前会话的待核对知识。用户明确确认后才可保存或忽略。保存只新建笔记，旧规则冲突时应先查阅并决定如何合并。',
    parameters: {
      type: 'object', additionalProperties: false, required: [],
      properties: {
        action: { type: 'string', enum: ['list', 'save', 'dismiss'], description: '默认 list。' },
        id: { type: 'string', description: '保存或忽略时传候选编号。' },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    isConcurrencySafe: args => !args?.action || args.action === 'list',
    async execute({ action = 'list', id } = {}, exec) {
      const session = exec?.agent?.session;
      if (!session) throw new Error('缺少当前会话。');
      const state = stateFor(session);
      const items = state.pending;
      if (action === 'list') {
        return items.length ? items.map(item => JSON.stringify({
          id: item.id, reason: item.reason, project: item.args.project || '通用', text: item.args.content,
        })).join('\n') : '当前会话没有待核对的知识。';
      }
      const item = items.find(row => row.id === id);
      if (!item || !['save', 'dismiss'].includes(action)) throw new Error('无效操作或候选已过期。');
      if (action === 'save') {
        if (!visible(ctx, { scope: exec.agent }, 'obsidian_kb_save')) throw new Error('当前范围不可保存知识。');
        await authorizeWrite(ctx, exec, 'obsidian_kb_pending', '保存候选到 ' + cfg.knowledgeFolder + '：' + item.args.title);
        if (!items.includes(item)) throw new Error('候选已过期。');
        const saved = publish(cfg, item.args, true);
        if (saved.skipped === 'related') throw new Error('同名笔记已存在，请先读取并合并。');
        items.splice(items.indexOf(item), 1);
        if (saved.skipped) return '相同知识已存在，已跳过。';
        observe?.(session, saved);
        return '已保存：' + saved.path;
      }
      items.splice(items.indexOf(item), 1);
      return '已忽略。';
    },
  });
}

export function registerCapture(ctx, cfg, currentProject, observe) {
  if (cfg.autoCapture === 'off') return { status: () => '关闭' };
  const states = new WeakMap();
  const controllers = new Set();
  let disposed = false;
  let jobs = 0;
  let tail = Promise.resolve();
  function stateFor(session) {
    if (!states.has(session)) states.set(session, { pending: [], last: '尚无符合条件的内容', jobs: 0 });
    return states.get(session);
  }
  function live(turn) {
    return !disposed && !turn.signal.aborted && visible(ctx, { scope: turn.agent }, 'obsidian_kb_save');
  }
  async function processTurn(turn, choices, state) {
    const session = turn.agent.session;
    if (!live(turn)) return;
    const { notes } = listVaultNotes({ ...cfg, scope: 'folder' });
    const fresh = choices.filter(choice => {
      const args = noteArgs(choice, turn.project);
      const key = projectKey(args.project);
      return !state.pending.some(item => item.args.content === args.content && item.args.project === args.project)
        && !notes.some(note => projectKey(note.project) === key && compareCandidate(args.content, note) === 'duplicate');
    });
    if (!fresh.length) { state.last = '已跳过重复记录'; return; }

    let choice = fresh[0];
    if (cfg.autoCapture === 'model') {
      const llm = ctx.get('llm');
      if (!llm?.stream || !turn.route?.provider || !turn.route.model) {
        state.last = '当前会话无可用模型，未保存';
        return;
      }
      const signal = AbortSignal.any([turn.signal, AbortSignal.timeout(25000)]);
      // Limit queue blockage even if a provider ignores the abort signal.
      const stopped = new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      choice = await Promise.race([selectWithModel(llm, turn.route, fresh, signal), stopped]);
      signal.throwIfAborted();
    }
    if (!choice || !live(turn)) { state.last = '未选中长期知识'; return; }
    const args = noteArgs(choice, turn.project);
    if (args.project && projectKey(currentProject(ctx, session)) !== projectKey(args.project)) {
      state.last = '项目已切换，已跳过';
      return;
    }
    let reason;
    if (choice.source !== 'user') reason = '排障结论需确认';
    else if (!turn.writable || !canWrite(ctx, session)) reason = '当前会话需单次审批';
    else {
      const saved = publish(cfg, args);
      if (!saved.skipped) {
        observe?.(session, saved);
        state.last = '已写入 ' + saved.id;
        return;
      }
      if (saved.skipped === 'duplicate') { state.last = '已跳过重复记录'; return; }
      reason = '存在相似或同名记录';
    }
    state.pending.push({ id: randomUUID(), args, reason });
    if (state.pending.length > 10) state.pending.shift();
    state.last = reason;
  }

  function schedule(turn, state) {
    const choices = candidates(turn);
    if (!choices.length) return;
    if (jobs >= 8) { state.last = '后台队列已满，跳过本轮'; return; }
    const controller = new AbortController();
    controllers.add(controller);
    state.controllers ??= new Set();
    state.controllers.add(controller);
    jobs++;
    state.jobs++;
    // Do not retain the turn's messages or tool results in the job queue.
    const job = { writable: turn.writable, agent: turn.agent, route: turn.route, project: turn.project, signal: controller.signal };
    tail = tail.then(() => processTurn(job, choices, state)).catch(() => {
      state.last = '后台提取或保存失败，请检查模型与知识库配置';
    }).finally(() => {
      controllers.delete(controller);
      state.controllers.delete(controller);
      jobs--;
      state.jobs--;
    });
  }

  ctx.effect(() => () => {
    disposed = true;
    for (const controller of controllers) controller.abort();
  });
  ctx.on('session/disposed', session => {
    const state = states.get(session);
    if (!state) return;
    for (const controller of state.controllers ?? []) controller.abort();
    state.pending.length = 0;
    states.delete(session);
  });

  // Bind only admitted turns to their own agent, project and model route.
  ctx.on('agent/pre-step', async ({ agent, turn, modelSelection, signal }, next) => {
    const decision = await next();
    if (decision.kind !== 'enter' || signal?.aborted || !agent?.session) return decision;
    try {
      const session = agent.session;
      const state = stateFor(session);
      if (!visible(ctx, { scope: agent }, 'obsidian_kb_save')) {
        state.turn = undefined;
        return decision;
      }
      if (state.turn?.number !== turn) {
        state.turn = { number: turn, agent, writable: canWrite(ctx, session), project: currentProject(ctx, session) };
      }
      if (decision.messages.some(message => message.source?.kind === 'user')) {
        state.turn.route = { provider: modelSelection?.provider, model: modelSelection?.model, sessionId: session.id };
      }
    } catch { states.delete(agent.session); }
    return decision;
  }, { prepend: true });

  ctx.on('session/event', (session, { type, data }) => {
    const state = states.get(session);
    const turn = state?.turn;
    if (!turn || disposed) return;
    if (type === 'turn/start') { state.turn = undefined; return; }
    if (type === 'user/message' && data.source?.kind === 'user') {
      const text = plain(data);
      if (excluded(text) || turn.user) turn.skip = true;
      else turn.user = text;
      return;
    }
    if (data?.turn !== turn.number) return;
    if (type === 'tool/result') {
      if (data.message.isError || data.error) turn.failure = true;
      else turn.success = true;
    } else if (type === 'assistant/message' && !data.interrupted) {
      const text = plain(data.message);
      turn.answer = text.length <= 3500 ? text : '';
    } else if (type === 'turn/end') {
      state.turn = undefined;
      if (data.reason.kind === 'completed' && !turn.skip) schedule(turn, state);
    }
  });
  registerPending(ctx, cfg, stateFor, observe);
  return {
    status(session) {
      const state = states.get(session);
      return cfg.autoCapture + '，排队或处理中 ' + (state?.jobs ?? 0) + '，待核对 ' + (state?.pending.length ?? 0)
        + '，最近结果：' + (state?.last ?? '无');
    },
    manual(session) {
      const turn = states.get(session)?.turn;
      if (turn) turn.skip = true;
    },
  };
}
