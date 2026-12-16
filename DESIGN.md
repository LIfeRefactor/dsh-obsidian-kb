# 设计说明

## 目标

把本地 Obsidian vault 作为 DSH 的跨会话知识库，同时保持 Obsidian 作为人工编辑入口。知识是普通 Markdown 文件，不依赖数据库或云服务。

## 结构

- `index.js`：DSH Host 插件。注册 `tools` 与 `systemPrompt`，暴露 `obsidian_kb_search`、`obsidian_kb_read`、`obsidian_kb_save`，用静态提示说明工具边界。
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

v0.3 另提供 obsidian_kb_status 和 obsidian_kb_configure。host.js 通过 sandboxPolicy 与 approval 控制写入，使用 configEditor.edit 合并配置，并根据会话可见工具控制提示。

### `obsidian_kb_search`

- 参数：`query`、可选 `project` 或 `currentProjectOnly`、可选 `limit`。
- 使用 Intl.Segmenter 分词，连续单字补相邻双字词，每次最多 32 个词。保留完整短语，按标题、别名、标签、正文、项目、路径加权，并考虑命中词比例，最后以更新时间和路径打破平局。
- 进程内最多缓存 4 个扫描范围，每个最多 5000 篇、16 MiB 源文件。每轮重建文件列表，按设备、文件编号、大小、mtime、ctime 复用解析结果。元数据未变的外部修改可能暂时无法在搜索中体现。写入检查绕过缓存，按编号读取也会复读目标文件。
- 空 query 返回最近更新的笔记。
- 搜索范围由配置 `searchScope` 决定：`vault` 或 `folder`。

### `obsidian_kb_read`

- 参数：`ref`，即 `kb_id` 或 vault 相对路径。
- 返回元数据和 Markdown 分页正文，offset 起始为 0，limit 默认 6000。
- 读取不要求笔记位于知识目录，但写入只允许知识目录。

### `obsidian_kb_save`

- 新建：`title` + `content`；可选 `tags`、`sources`、`project`、`status`。
- 更新：必须同时提供 `id` + `expectedUpdatedAt` + `expectedRevision`，后两者来自之前一次读取；不一致时返回冲突，避免覆盖 Obsidian 中的手工修改。
- 新笔记拒绝重复标题；更新时也拒绝改成与另一篇笔记相同的标题。
- 文件采用临时文件 + rename 写入；限制写入路径在 vault 内。
- 省略 `project` 时自动关联当前工作目录的 Git 根，但 Git 根为主目录或盘符根时不写入 `project`。

## 自动提示

recall.js 在 agent/pre-step 处理用户提问及后续执行步。每个 Session 使用独立 WeakMap 条目，记录当前任务的关键词、项目、基线和已提供的笔记版本。比较摘要与路径，过滤其他项目、候选、归档和重复编号。知识变更以来源 obsidian-kb-recall 加入参考消息。没有新问题时读取 SQLite 变更标记，并在步骤间隔足够时重查外部编辑。

自动召回默认只扫描 `knowledgeFolder`；`recallScope: 'vault'` 时扫描整个 vault，但仍只允许写入 knowledgeFolder，并继续排除 candidate/archived、`recall: false`、项目不匹配、敏感词命中和重复编号的笔记。

history.js 基于 Vault 真实路径选择 SQLite 文件。BEGIN IMMEDIATE 串行化检查、记录旧内容和发布 Markdown，提交时变更随机标记。写入失败回滚 SQLite。Markdown 发布与 SQLite 提交并非跨存储原子事务，极端情况以文件为准。obsidian_kb_history 仅供显式读取，不参与召回。

## 边界与后续方向

- 当前检索为关键词/子串匹配，没有向量语义检索。
- 自动沉淀默认关闭。开启后由 DSH 事件驱动，模型没有写入权限，插件检查筛选结果、会话写权限和重复记录。
- 没有独立 UI；编辑与查看由 Obsidian 承担。
- 后续可加：语义检索、后台候选抽取与审核、删除/归档流程、Obsidian wikilink 图谱权重、独立设置面板。

## 参考

- `lemoncat7/dsh-knowledge`：审核、版本历史、冲突保护和知识项目管理。
- `sage-mem`：Markdown 文件即记忆，透明、可备份。
- `dsh-llmwiki`：本地 Markdown vault 与自动召回的 DSH 事件接入。
- `dsh-ai-for-memory`：项目范围、本地优先和冲突确认。

## v0.6 回合沉淀

capture.js 在 agent/pre-step 绑定 Agent、仓库和模型路由，在 session/event 接受 source.kind=user 的输入，忽略召回与运行时消息。仅在 turn/end 为 completed 时将初筛结果放入串行内存队列（每个实例最多 8 项）。不会等待整个 Session 结束，也不会把模型筛选请求追加到主对话。提取超时 25 秒。插件卸载或 Session 释放会取消任务。

extract.js 将候选限定为原文中 8–240 字符的独立句子。model 通过 ctx.get('llm').stream 发起无工具请求，按 block-end 优先的方式归并 text-delta，要求最终为 stop 且 JSON 只有合法 index。模型只选择序号，不接受模型指定的路径、权限、状态或正文。

写入前检查会话起始和当前权限。只有 danger-full-access 下的用户明确陈述允许自动新建；其余进入会话内候选。approval.request 不能在关闭的回合使用，候选必须在新的显式工具调用中获批。初筛前后分别检查重复；最终比对在 SQLite 的写锁内。相似性按字对重合估计，不视为语义等价，不静默合并。手动保存和自动保存复用相同的 Markdown、历史记录与增量召回路径。
