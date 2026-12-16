# Obsidian 知识库

把本地 Obsidian vault 当作 DeepSeek Harness 的知识库。它不是云端服务：知识就是你电脑上的普通 Markdown 文件，DSH 只读写本机文件，不发网络请求。

## 安装（DSH 本地目录）

1. 把本目录放到本机任意路径。
2. 在目录内运行 `npm install --omit=dev`（或 `pnpm install --prod`），安装唯一的运行依赖 `yaml`。
3. 在 DSH 的 Plugins 页面选择添加本地目录，或让 agent 用 `plugin_manager install_bundle` 指向该目录。
4. 设置 `vaultPath`（见下文“配置”），然后新建会话或重载插件。

插件本身不含账号、Token 或网络请求；它只读写 `vaultPath` 下的本地文件。

## 功能

- 在你指定的 Obsidian vault 中检索笔记；默认搜索整个 vault，也可以把范围限制到知识目录。
- 提供三个工具：
  - `obsidian_kb_search`：按关键词检索；空 query 列出最近笔记；可按项目过滤。
  - `obsidian_kb_read`：按 `kb_id` 或 vault 相对路径读取笔记。
  - `obsidian_kb_save`：把已验证知识保存为 Markdown + YAML frontmatter 笔记；更新时要求 `id` + `expectedUpdatedAt`，避免覆盖你在 Obsidian 里的手工修改。
- 每个会话的系统提示里注入一段精简的 Obsidian 知识索引，让模型不用先问“我之前记过什么”。
- 默认只写 `知识目录`（默认 `DSH-Knowledge`）下的笔记，不改 vault 里的其他笔记。

## 笔记格式

新建笔记默认存到 `{vaultPath}/DSH-Knowledge/{标题}.md`。frontmatter 示例：

```yaml
---
kb_id: kb-1a2b3c4d
title: 接口字段兼容规则
tags:
  - 接口
  - 兼容
project: D:/work/AIInterview
status: verified
sources:
  - AIInterview/.../XxxHandler.cs
created: 2026-12-16T...
updated: 2026-12-16T...
---

这里写知识正文，支持 Obsidian wikilinks、代码块和普通 Markdown。
```

`status` 允许 `verified` / `candidate` / `archived`，默认 `verified`。`kb_id` 是稳定标识；你在 Obsidian 里重命名或移动笔记后，`obsidian_kb_read` 仍可按 `kb_id` 找到它。

## 配置

默认配置（可在插件配置或 profile 里覆盖）：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `vaultPath` | `~/ObsidianVault` | Obsidian vault 的绝对路径；也支持 `~` |
| `knowledgeFolder` | `DSH-Knowledge` | 知识笔记目录，必须是 vault 内的相对路径 |
| `searchScope` | `vault` | `vault` 搜索整个库；`folder` 只搜知识目录 |
| `indexLimit` | `8` | 系统提示里最多列出的知识条数 |
| `indexMaxChars` | `2600` | 系统提示索引最大字符数 |

示例：

```yaml
- id: obsidian-kb
  config:
    vaultPath: D:/Obsidian/MyVault
    knowledgeFolder: DSH-Knowledge
    searchScope: vault
```

## 安全与边界

- 纯本地：不联网、不上传；依赖只有 `yaml` 解析 frontmatter。
- 写入限 `knowledgeFolder` 内；路径穿越会被拒绝。
- 新建同名标题会被拒绝，避免重复知识。
- 更新已有知识必须带 `expectedUpdatedAt`；如果你在 Obsidian 中改过笔记，插件会报冲突并要求重新读取后再改。
- 新建笔记时 `project` 省略会尝试关联当前工作目录的 Git 仓库；如果 Git 根目录正好是用户主目录（或盘符根），不会自动写入 `project`，避免把所有笔记都归到主目录。
- 不会自动采集对话，也不会自动把临时内容写进你的 vault；只有模型显式调用 `obsidian_kb_save` 且用户已确认时才保存。
- 不替代 Obsidian Sync/Obsidian 自身的版本历史；需要多端同步时在 Obsidian 里开 Sync。

## 测试

```bash
npm test
```

测试覆盖新建、重复标题拒绝、更新冲突保护、frontmatter 自定义字段保留、路径穿越防护和无 frontmatter 笔记检索。

## 限制

- 检索是标题/标签/路径/正文的关键词匹配，不是语义向量检索。
- 没有独立 UI；进入 Obsidian 查看和编辑笔记。
- v0.1 不支持删除/归档工作流、后台自动抽取、审批队列；这些可以后续基于 Obsidian 笔记和 DSH 事件再补。
- `obsidian_kb_read` 能读取 vault 中任意 Markdown 笔记；`obsidian_kb_save` 只写知识目录。

## 迁移

如果你之前在旧的 JSON 知识库插件（`~/.dsh/knowledge/knowledge.json`）里存过知识，本插件不会读取那个文件；把内容整理到 `{vaultPath}/{knowledgeFolder}/` 下的 Markdown 即可，或让 agent 用 `obsidian_kb_save` 逐条写入。

更详细的技术说明见 [DESIGN.md](DESIGN.md)。

## 参考

- [lemoncat7/dsh-knowledge](https://github.com/lemoncat7/dsh-knowledge)：知识库/笔记/审核/版本/冲突保护的管理思路。
- [sage-mem](https://github.com/gezi-wen/sage-mem)：一条知识一个 Markdown 文件、文件透明、无数据库。
- [dsh-llmwiki](https://github.com/chancelu/dsh-llmwiki)：Obsidian Markdown vault + 自动召回的思路。
- [dsh-ai-for-memory](https://github.com/kuugakw/dsh-ai-for-memory)：项目级记忆、本地优先和冲突确认。
