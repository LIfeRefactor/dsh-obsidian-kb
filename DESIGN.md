# 设计说明

## 目标

把本地 Obsidian vault 作为 DSH 的跨会话知识库，同时保持 Obsidian 作为人工编辑入口。知识是普通 Markdown 文件，不依赖数据库或云服务。

## 结构

- `index.js`：DSH Host 插件。注册 `tools` 与 `systemPrompt`，暴露 `obsidian_kb_search`、`obsidian_kb_read`、`obsidian_kb_save`，并在每轮会话注入知识索引。
- `vault.js`：纯 Node 函数。负责扫描 Markdown、解析/序列化 frontmatter、全文搜索、读取、保存、冲突检查和路径安全。
- `test/vault.test.mjs`：Node 内置测试，使用临时 vault 验证核心行为。
- `cordis.patch.yml`：把插件作为 bundle 安装到 DSH profile。

## 数据格式

新建笔记位于 `{vaultPath}/{knowledgeFolder}/{标题}.md`，frontmatter：

```yaml
kb_id: kb-1a2b3c4d
title: ...
tags: [...]
project: ...
status: verified
sources: [...]
created: ISO time
updated: ISO time
```

- `kb_id` 是稳定标识，用于在 Obsidian 中重命名/移动后继续读取和更新。
- `status` 支持 `verified` / `candidate` / `archived`。
- 未识别用户手工添加的 frontmatter 字段在更新时会保留。

## 工具契约

### `obsidian_kb_search`

- 参数：`query`、可选 `project`、可选 `limit`。
- 搜索标题、标签、路径、正文；关键词匹配后按分数与更新时间排序。
- 空 query 返回最近更新的笔记。
- 搜索范围由配置 `searchScope` 决定：`vault` 或 `folder`。

### `obsidian_kb_read`

- 参数：`ref`，即 `kb_id` 或 vault 相对路径。
- 返回元数据和完整 Markdown 正文。
- 读取不要求笔记位于知识目录，但写入只允许知识目录。

### `obsidian_kb_save`

- 新建：`title` + `content`；可选 `tags`、`sources`、`project`、`status`。
- 更新：必须同时提供 `id` + `expectedUpdatedAt`，后者来自之前一次读取；不一致时返回冲突，避免覆盖 Obsidian 中的手工修改。
- 新笔记拒绝重复标题；更新时也拒绝改成与另一篇笔记相同的标题。
- 文件采用临时文件 + rename 写入；限制写入路径在 vault 内。
- 省略 `project` 时自动关联当前工作目录的 Git 根，但 Git 根为主目录或盘符根时不写入 `project`。

## 自动提示

`apply()` 通过 `ctx.systemPrompt.section()` 注入知识索引：列出最近更新的笔记（标题、kb_id/路径、标签、项目、状态、日期），并提示模型先查再答、只在用户确认后保存。索引仅扫描知识目录，避免把整个 vault 中无关笔记塞进上下文。

## 边界与后续方向

- 当前检索为关键词/子串匹配，没有向量语义检索。
- 没有自动采集后台流程；保存由模型在用户确认后显式调用。
- 没有独立 UI；编辑与查看由 Obsidian 承担。
- 后续可加：语义检索、后台候选抽取与审核、删除/归档流程、Obsidian wikilink 图谱权重、独立设置面板。

## 参考

- `lemoncat7/dsh-knowledge`：审核、版本历史、冲突保护和知识项目管理。
- `sage-mem`：Markdown 文件即记忆，透明、可备份。
- `dsh-llmwiki`：本地 Markdown vault 与自动召回的 DSH 事件接入。
- `dsh-ai-for-memory`：项目范围、本地优先和冲突确认。
