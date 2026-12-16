// Host plugins write outside DSH's shell sandbox. Use the per-call approval service.
export async function authorizeWrite(ctx, exec, toolName, reason) {
  exec?.signal?.throwIfAborted();
  const agent = exec?.agent;
  const policy = ctx.get?.('sandboxPolicy')?.resolve(agent ? { session: agent.session } : {});
  if (policy?.mode === 'danger-full-access') return;
  const approval = ctx.get?.('approval');
  if (!agent || !approval?.request) {
    throw new Error('当前会话无法请求 DSH 单次授权，未执行写入。请在支持审批的会话中重试。');
  }
  const outcome = await approval.request({
    agent, toolName, callId: exec.callId, reason, signal: exec.signal,
  });
  exec.signal?.throwIfAborted();
  if (outcome !== 'allowed-once') throw new Error('本次操作未获批准，未执行写入。');
}

export function visible(ctx, context, name) {
  if (typeof ctx.tools.get !== 'function') return true;
  try { return !!ctx.tools.get(name, context?.scope); }
  catch { return false; } // No native/PTC registry selected for this scope.
}

// Persist only this bundle's fields through DSH's configuration editor.
export function registerConfiguration(ctx, name, description, properties, prepare) {
  ctx.tools.register({
    name, description, host: 'independent',
    parameters: {
      type: 'object', additionalProperties: false, required: [],
      properties: {
        ...properties,
        apply: { type: 'boolean', description: '默认仅预览。用户明确确认配置后传 true，影响当前 profile 的所有会话。' },
      },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(args = {}, exec) {
      const change = prepare(args);
      if (!Object.keys(change).length) throw new Error('请至少指定一个配置项。');
      const entry = ctx.fiber?.entry;
      const editor = ctx.get?.('configEditor');
      const notice = change.autoCapture === 'model'
        ? '。影响当前 profile 所有会话。候选原句会单独发给各会话的当前模型，可能产生额外费用；完全访问时可自动写入笔记'
        : change.autoCapture === 'local'
          ? '。影响当前 profile 所有会话。本地规则筛选，完全访问时可自动写入笔记，不额外调用模型' : '';
      const summary = JSON.stringify(change) + notice;
      const unsupported = '当前 profile 未提供可编辑的插件条目或 configEditor，无法保存。';
      if (args.apply !== true) {
        return '配置预览（未写入）：' + summary + (entry && editor ? '。确认后按原参数传 apply=true。' : '。' + unsupported);
      }
      if (!entry || !editor) throw new Error(unsupported);
      await authorizeWrite(ctx, exec, name, '为当前 profile 的所有会话保存插件配置：' + summary);
      await editor.edit(entry, current => ({ ...current, ...change }));
      return '配置已保存：' + summary + '。请重新调用状态或巡检工具验证生效情况。';
    },
  });
}
