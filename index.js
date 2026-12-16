/**
 * Obsidian vault knowledge base for DeepSeek Harness.
 *
 * Knowledge lives as ordinary Markdown notes inside a local Obsidian vault.
 * DSH reads the vault, searches it, and can create/update notes in a dedicated
 * knowledge folder. Nothing leaves the machine.
 */
import path from 'node:path';
import z from '@deepseek-ai/schemastery';
import {
  DEFAULT_KNOWLEDGE_FOLDER,
  DEFAULT_VAULT_PATH,
  clip,
  compareUpdatedDesc,
  dateOnly,
  findGitRoot,
  listVaultNotes,
  normalizeKnowledgeFolder,
  normalizeProjectPath,
  normalizeSpaces,
  projectKey,
  readVaultNote,
  resolveVaultPath,
  saveVaultNote,
  searchVaultNotes,
  snippetForNote,
} from './vault.js';

export const name = 'obsidian-kb';
export const inject = ['tools', 'systemPrompt'];

export const Config = z.object({
  vaultPath: z.string().default(DEFAULT_VAULT_PATH),
  knowledgeFolder: z.string().default(DEFAULT_KNOWLEDGE_FOLDER),
  searchScope: z.string().default('vault'),
  indexLimit: z.number().default(8),
  indexMaxChars: z.number().default(2600),
});

const SECTION_NAME = 'obsidian-kb:index';
const SECTION_ORDER = 9600;
const SEARCH_DEFAULT_LIMIT = 5;

function normalizeConfig(config) {
  const raw = config && typeof config === 'object' ? config : {};
  return {
    vaultPath: resolveVaultPath(raw.vaultPath),
    knowledgeFolder: normalizeKnowledgeFolder(raw.knowledgeFolder),
    searchScope: raw.searchScope === 'folder' ? 'folder' : 'vault',
    indexLimit: Number.isInteger(raw.indexLimit) ? Math.max(1, Math.min(50, raw.indexLimit)) : 8,
    indexMaxChars: Number.isInteger(raw.indexMaxChars) ? Math.max(500, Math.min(12000, raw.indexMaxChars)) : 2600,
  };
}

function getWorkingDirectory(ctx, session) {
  if (!session) return undefined;
  try {
    const workingDirectory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined;
    if (!workingDirectory || typeof workingDirectory.get !== 'function') return undefined;
    const dir = workingDirectory.get(session);
    return typeof dir === 'string' && dir.trim() ? dir : undefined;
  } catch {
    return undefined;
  }
}

function currentProject(ctx, session) {
  const cwd = getWorkingDirectory(ctx, session);
  if (!cwd) return undefined;
  return findGitRoot(cwd);
}

function formatSearchOutput(result) {
  const meta = [];
  if (result.query) meta.push(`query: ${clip(result.query, 80)}`);
  if (result.project) meta.push(`project: ${result.project}`);
  const metaText = meta.length > 0 ? `（${meta.join('；')}）` : '';
  const scopeName = result.scope === 'folder' ? `知识目录 ${result.knowledgeFolder}` : '整个 vault';
  if (result.shown.length === 0) {
    return `没有找到匹配的笔记${metaText}。${scopeName} 内共 ${result.totalInScope} 篇笔记。`;
  }
  const lines = [`找到 ${result.matches.length} 篇匹配的笔记${metaText}，显示 ${result.shown.length} 篇（${scopeName} 内共 ${result.totalInScope} 篇）：`];
  result.shown.forEach((note, index) => {
    lines.push('');
    lines.push(`${index + 1}. [${note.id || note.path}] ${clip(normalizeSpaces(note.title), 100)}`);
    if (note.tags.length > 0) lines.push(`   标签: ${note.tags.join(', ')}`);
    if (note.project) lines.push(`   项目: ${path.basename(note.project)}`);
    if (note.status) lines.push(`   状态: ${note.status}`);
    if (note.updatedAt) lines.push(`   更新: ${dateOnly(note.updatedAt)}`);
    lines.push(`   路径: ${note.path}`);
    lines.push(`   摘要: ${snippetForNote(note, result.query)}`);
  });
  if (result.matches.length > result.shown.length) {
    lines.push('');
    lines.push(`……另有 ${result.matches.length - result.shown.length} 篇未显示，请细化关键词或增大 limit。`);
  }
  lines.push('');
  lines.push('用 obsidian_kb_read 按 ref（方括号里的 id 或路径）读取完整笔记。');
  return lines.join('\n');
}

function formatReadOutput(note) {
  const lines = [`[${note.id || note.path}] ${note.title}`];
  const meta = [`路径: ${note.path}`];
  if (note.tags.length > 0) meta.push(`标签: ${note.tags.join(', ')}`);
  if (note.project) meta.push(`项目: ${note.project}`);
  if (note.status) meta.push(`状态: ${note.status}`);
  if (note.sources.length > 0) meta.push(`来源: ${note.sources.join(', ')}`);
  if (note.createdAt) meta.push(`创建: ${note.createdAt}`);
  if (note.updatedAt) meta.push(`更新: ${note.updatedAt}`);
  lines.push(meta.join(' | '));
  lines.push('');
  lines.push(String(note.content ?? ''));
  if (note.id) {
    lines.push('');
    lines.push(`更新这条笔记时请传 id=${note.id}，expectedUpdatedAt=${note.updatedAt}。`);
  }
  return lines.join('\n');
}

function formatSaveOutput(result) {
  const verb = result.created ? '已创建' : '已更新';
  const meta = [`路径: ${result.path}`, `状态: ${result.status}`];
  if (result.project) meta.push(`项目: ${result.project}`);
  meta.push(`更新: ${result.updatedAt}`);
  return `${verb}知识笔记 [${result.id}] "${result.title}"\n${meta.join(' | ')}`;
}

function buildPrompt(cfg, ctx, context) {
  const base = [
    '# Obsidian 知识库',
    '',
    `本机 Obsidian vault 位于 \`${cfg.vaultPath}\`；知识写入目录为 \`${cfg.knowledgeFolder}\`。本插件只读取/写入这些本地 Markdown 文件。`,
    '- `obsidian_kb_search`：开始非平凡的开发/设计任务前，先用任务里的业务名词、规则或模块关系检索；空 query 列出最近笔记。搜索范围：' + (cfg.searchScope === 'folder' ? '知识目录' : '整个 vault') + '。',
    '- `obsidian_kb_read`：用返回结果里的 ref（kb_id 或 vault 相对路径）读取完整笔记；笔记里可能有用户手工整理的内容和 wikilinks。',
    '- `obsidian_kb_save`：只有当用户确认了可复用的业务规则、术语、对象关系、字段/接口映射、兼容约束或设计决策后再保存；不要保存临时日志、凭据、密钥或未经验证的猜测。更新已有笔记必须同时传 `id` 和 `expectedUpdatedAt`（来自刚才的 read 结果），不要覆盖用户在 Obsidian 里的手工修改。',
    '- 只写 `' + cfg.knowledgeFolder + '` 下的知识笔记；不要改动 vault 里的其他笔记。引用知识时写出标题/路径或来源；找不到就明确说没有记录。',
  ];
  const session = context && (context.session ?? (context.agent && context.agent.session));
  const current = currentProject(ctx, session);
  const listing = listVaultNotes({ vaultPath: cfg.vaultPath, knowledgeFolder: cfg.knowledgeFolder, scope: 'folder' });
  if (!listing.exists) {
    return [...base, '', `当前没有找到 vault：\`${cfg.vaultPath}\`。请先安装/打开 Obsidian vault，或在插件配置里改 vaultPath。`].join('\n');
  }
  const entries = [...listing.notes].sort(compareUpdatedDesc);
  if (entries.length === 0) {
    return [...base, '', `知识目录目前为空。开发过程中确认了可复用知识时，请在用户确认后用 obsidian_kb_save 记录。`].join('\n');
  }
  let ordered = entries;
  if (current) {
    const currentKey = projectKey(current);
    ordered = [
      ...entries.filter(entry => projectKey(entry.project) === currentKey),
      ...entries.filter(entry => projectKey(entry.project) !== currentKey),
    ];
  }
  const lines = [...base, '', `知识目录中共 ${entries.length} 篇；下面是最近/相关的索引（详情用 obsidian_kb_read 或 obsidian_kb_search）：`];
  const header = lines.join('\n');
  let totalChars = header.length;
  let displayed = 0;
  for (const entry of ordered.slice(0, cfg.indexLimit)) {
    const tags = entry.tags.length > 0 ? `；标签：${clip(entry.tags.slice(0, 4).join('、'), 120)}` : '';
    const project = entry.project ? `；项目：${path.basename(entry.project)}` : '';
    const status = entry.status ? `；状态：${entry.status}` : '';
    const date = entry.updatedAt ? `；更新：${dateOnly(entry.updatedAt)}` : '';
    const line = `- [${entry.id || entry.path}] ${clip(normalizeSpaces(entry.title), 80)}${tags}${project}${status}${date}`;
    if (totalChars + line.length + 1 > cfg.indexMaxChars) break;
    lines.push(line);
    totalChars += line.length + 1;
    displayed += 1;
  }
  if (entries.length > displayed) {
    lines.push(`- ……另有 ${entries.length - displayed} 篇未列出，请用 obsidian_kb_search 查找。`);
  }
  return lines.join('\n');
}

function registerTools(ctx, cfg) {
  ctx.tools.register({
    name: 'obsidian_kb_search',
    host: 'independent',
    description: '检索本地 Obsidian vault 知识库。开始非平凡的开发/设计任务前，先用任务里的业务名词、规则或模块关键词检索；遇到不熟悉的业务名词、模块关系时也先检索。返回匹配笔记的 ref（kb_id 或 vault 相对路径）、标题、标签、路径和摘要。query 用空格分隔关键词；空字符串列出最近更新的笔记。project 可选，填代码仓路径可只搜该项目；limit 默认 5，最大 20。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '任务相关的业务关键词（空格分隔）；空字符串列出最近笔记。' },
        project: { type: 'string', description: '可选，代码仓库/项目绝对路径；只搜索该项目关联的笔记。' },
        limit: { type: 'integer', description: '返回最大条数，默认 5，最大 20。' },
      },
      required: ['query'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const session = exec && exec.agent ? exec.agent.session : undefined;
      const cwd = getWorkingDirectory(ctx, session);
      const project = typeof args.project === 'string' && args.project.trim()
        ? normalizeProjectPath(args.project, cwd)
        : undefined;
      const result = searchVaultNotes({
        vaultPath: cfg.vaultPath,
        knowledgeFolder: cfg.knowledgeFolder,
        scope: cfg.searchScope,
        query: args.query,
        project,
        limit: typeof args.limit === 'number' ? args.limit : SEARCH_DEFAULT_LIMIT,
      });
      return formatSearchOutput(result);
    },
  });

  ctx.tools.register({
    name: 'obsidian_kb_read',
    host: 'independent',
    description: '按 ref 读取 Obsidian vault 中的一篇笔记。ref 可以是知识笔记的 kb_id（kb-xxxx），也可以是 vault 相对路径；搜索和索引结果里的方括号内容就是 ref。返回标题、路径、标签、来源、时间戳和完整正文。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ref: { type: 'string', description: '笔记的 kb_id 或 vault 相对路径，例如 kb-1a2b3c4d 或 DSH-Knowledge/某主题.md。' },
      },
      required: ['ref'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      return formatReadOutput(readVaultNote({
        vaultPath: cfg.vaultPath,
        knowledgeFolder: cfg.knowledgeFolder,
        ref: args.ref,
      }));
    },
  });

  ctx.tools.register({
    name: 'obsidian_kb_save',
    host: 'independent',
    description: '保存或更新一条可复用的已验证知识到 Obsidian vault 的知识目录（Markdown + YAML frontmatter）。用户确认了业务规则、术语、对象关系、字段/接口映射、兼容约束或设计决策后立刻调用；不要保存密钥、凭据、临时调试日志或未经验证的猜测。title、content 必填；tags、sources、project、status 可选（status 默认 verified）；传 id + expectedUpdatedAt 表示安全更新已有笔记（expectedUpdatedAt 来自 obsidian_kb_read）；不传 id 则新建，重复标题会被拒绝。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: '一句话标题，同时用作新笔记的文件名。' },
        content: { type: 'string', description: '已验证的知识正文，写清规则、边界、数据落点和来源。' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选，Obsidian 标签。' },
        sources: { type: 'array', items: { type: 'string' }, description: '可选，文件路径、wiki 链接或其它来源。' },
        project: { type: 'string', description: '可选，代码仓库/项目绝对路径；省略时新建笔记会尝试关联当前 Git 仓库。' },
        status: { type: 'string', enum: ['verified', 'candidate', 'archived'], description: '可选，默认 verified。' },
        id: { type: 'string', description: '可选，已有笔记的 kb_id；传了表示更新。' },
        expectedUpdatedAt: { type: 'string', description: '更新已有笔记时必填，来自 obsidian_kb_read 返回的 updatedAt；不一致时会拒绝并提示重新读取。' },
      },
      required: ['title', 'content'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const session = exec && exec.agent ? exec.agent.session : undefined;
      const cwd = getWorkingDirectory(ctx, session);
      return formatSaveOutput(saveVaultNote({
        vaultPath: cfg.vaultPath,
        knowledgeFolder: cfg.knowledgeFolder,
        args,
        cwd,
      }));
    },
  });
}

export function apply(ctx, config) {
  const cfg = normalizeConfig(config);
  registerTools(ctx, cfg);
  ctx.systemPrompt.section({
    name: SECTION_NAME,
    order: SECTION_ORDER,
    interpolate: false,
    retirement: 'Obsidian 知识库说明已停用。',
    text: context => buildPrompt(cfg, ctx, context),
  });
}
