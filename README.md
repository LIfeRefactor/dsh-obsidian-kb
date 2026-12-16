# Obsidian 知识库

知识保存在本地 Obsidian Markdown 文件中。可选用 DSH 的当前模型筛选长期知识。

## v0.6 按回合自动沉淀

默认关闭。安装后可以直接对 DSH 说：

> 用 obsidian_kb_configure 预览 autoCapture=local，保留其他配置。确认后保存，再用 obsidian_kb_status 核对。

配置保存在当前 profile，对其所有会话生效。关闭时传 off，不影响手动保存和自动召回。

| autoCapture | 如何筛选 | 额外模型请求 |
|---|---|---|
| off | 不监听沉淀事件 | 无 |
| local | 本地规则取第一条符合条件的原句 | 无 |
| model | 先本地筛选和查重，再请当前会话模型从最多四条候选中选一条，允许全部放弃 | 每个通过初筛的回合最多一次 |

**可以直接试用**。在同一 Git 根目录打开 A、B 两个会话。B 先问“这个项目的用户状态字段怎么处理？”，A 说“以后这个项目的用户状态字段必须统一使用数字枚举。”A 的回合正常完成后可查状态。若已保存，B 的下一次相关执行步或“继续”可得到更新。无需关闭任何窗口。

- 已开启且 DSH 会话为完全访问时，插件可把明确的个人偏好（通用）和当前 Git 项目约定（项目内）自动写入。没有 Git 根时跳过项目规则。每轮至多一条，不重写已有笔记。
- 受限会话、可能相似的结论、以及有成功工具结果支撑的 AI 排障陈述只留作候选。说“查看本会话待核对的知识”即可用 obsidian_kb_pending。确认后用 action=save 或 dismiss 和 id 保存或忽略。候选仅在该会话内存中保存，最多十条，关闭会话或重载插件会丢失。保存仅新建笔记，冲突请先核对旧规则。无需为此更改权限模式。
- 只处理正常完成且有一条真实用户输入的回合。失败、取消、工具报错、主动保存、明确要求不记或疑似敏感输入均跳过。说“这次不要记录”或加 no-capture 可跳过该回合。不会回扫历史对话。
- model 使用 DSH 当前模型服务与已有登录，不额外配置 API Key。候选含原句、类别及来源，可能包含助手排障原句，不附整段对话、原始工具日志或笔记库。模型只能选择编号，不能生成正文。此调用会消耗模型额度，受所选服务商的数据处理政策约束；失败时跳过，不切换服务商。敏感过滤、规则识别和相似判断都是启发式，可能漏判或误记。处理机密会话时请关闭自动沉淀。
- 通过 obsidian_kb_status 查看模式、队列、待核对数量和最近一次处理结果。后台队列在内存中运行，重载、退出、超时或队列满时可能跳过。自动保存的内容与手写知识使用同一个目录、写锁和召回规则。


## v0.5 多窗口共享知识

同一台电脑、同一系统用户的 DSH 窗口使用同一个本地 Vault 和知识目录即可。关联项目的笔记只发给同一个 Git 根目录下的相关任务，通用笔记按主题匹配。不同 Git 工作树按不同路径处理。无需设定窗口组或启动同步服务。

**试用方法**

1. 在两个会话里运行 obsidian_kb_status，确认 Vault、知识目录、项目和自动召回一致。
2. 在窗口 B 开始处理用户状态字段，窗口 A 确认并用 obsidian_kb_save 保存这条规则。修改旧规则时先读原文，沿用已有 id。
3. B 正在执行任务时，下一次 agent/pre-step 会检查更新。B 如果处于空闲，可以说“继续”，或直接问“用户状态字段的最新约定是什么”。没有新步骤时不会唤醒 B。
4. 需要核对旧规则时，告诉 AI “列出这条笔记的历史版本，读一下上一个版本，对比差异，先不要改动”。

每个会话在内存里跟踪当前问题、匹配版本和已接收的引用。任务中只补充相关变更，积压时分批提供最新版本。已使用的规则被删除、归档或退出自动召回范围时，会提示旧资料可能失效，不发送被撤回的内容。新话题重新召回，切换仓库、插件重载或重启会丢弃临时跟踪状态。“不用知识库”会停止本次跟踪。

**边界**

- 更新源是已保存的 Markdown。只有启用自动沉淀或明确保存后，讨论中的结论才可能成为共享笔记。提醒不保证 AI 修正已完成的操作，也不会中断正在运行的工具。
- v0.5 插件写入使用 SQLite 写锁和 SHA-256 校验。两个窗口基于同一旧版本保存时最多一个成功。冲突后先重新读当前正文、检查差异，再合并。外部编辑器与旧版插件不遵守此锁，不能保证跨设备或外部并发写入安全。手工编辑在下一次提问或距上次扫描至少 2 秒的后续步骤中复查，没有后台轮询。
- 历史库位于 Windows 的 %LOCALAPPDATA%/.dsh-obsidian-kb 或其他平台的 ~/.dsh-obsidian-kb，可用 DSH_KB_STATE_DIR 指定，所有进程需一致。按真实 Vault 路径隔离。每个 id 最多保留 30 份更新前的原始 Markdown，含 frontmatter，未加密。仅记录本插件更新前的版本，不记录外部编辑的每个中间状态。删除笔记不会清除历史。不要把历史目录放进共享仓库。
- 运行时需要 node:sqlite，已在 DSH 0.3.0-rc.2 桌面版验证。新建笔记使用硬链接防止意外覆盖，需要本地文件系统支持硬链接（例如 NTFS）。历史记录与 Markdown 位于不同文件，异常断电等情况下可能不一致，当前正文始终以 Markdown 为准。

## 直接提问就能用

安装并连接知识库后，自动召回默认开启。假设知识目录里有一条《接口字段兼容规则》，你只要问“这个接口能把旧字段改名吗？”。相关片段会随当前问题一起提供给 AI，无需先要求它搜索。

- 所有笔记仍放在一个知识目录里。插件按标题、别名、标签和正文开头推断用途，分为个人偏好、规则与决策、排障经验、操作流程、概念与资料。不必选分类、整理目录或补标签，判断结果也不会写回文件。
- 项目是单独的范围。自动召回只取当前 Git 项目和未绑定项目的通用笔记。找不到 Git 根时只取通用笔记。项目关联取自 project，不要求每个项目各建一个文件夹。
- 每次有新提问时做本地关键词匹配，最多 3 条、合计 1500 字符，优先标题与别名、当前项目和匹配用途。不是向量检索，换一种说法可能漏掉。没有可靠命中时不填充最近笔记。召回范围由 `recallScope` 控制：默认只读知识目录，设为 `vault` 后覆盖整个 Obsidian 库（包括整理到其他目录的参考资料），写入仍只发生在知识目录。
- 自动召回默认只读取 knowledgeFolder 内 verified 或无状态的笔记；把 `recallScope` 设为 `vault` 后扩大到整个 vault（仍排除 candidate/archived、标记 `recall: false` 的笔记和无项目笔记在项目会话中的不匹配项）。一次跳过可在问题中写“不用知识库”或 no-recall。单篇排除可在 YAML 写 recall: false。全局关闭可让 DSH 用 obsidian_kb_configure 预览并确认保存 autoRecall=false。这些开关只影响自动召回，不清除已进入上下文的内容，也不限制显式读取。
- 节选可能随 DSH 会话保存并发送给所用模型。请把私密内容放在知识目录之外，敏感词过滤不能保证识别所有秘密。插件不会在对话结束时自动总结或存档。

## 在 DSH 里使用 v0.6

在「插件」页面添加解压后的目录（包含 package.json），保留该目录。也可以让 DSH 执行下面的操作，按自己的路径替换示例。

1. “用 plugin_manager 列出当前插件和 bundle。若尚未安装，用 install_bundle 安装 D:/Plugins/dsh-obsidian-kb 这个本地目录，检查 application 和 nextStep。”
2. “用 obsidian_kb_status 看当前知识库和项目。我想连接 D:/Notes/MyVault，知识目录 DSH-Knowledge，只搜这个目录。先用 obsidian_kb_configure 预览。”
3. 核对路径后说“确认上述配置，传 apply=true 保存，再查状态。”配置对当前 profile 全部会话生效。需要宿主提供 configEditor，切换目录不移动旧笔记。
4. 在项目目录的会话中试试“只查当前项目，找出灰度回滚的约定并附路径。找不到就告诉我。”找不到 Git 根时可改用明确的 project。
5. “我确认这条项目规则，新增笔记《接口兼容原则》，内容为旧字段不得改名，加上接口标签。保存后再查一次。”

升级本地链接时保留原安装路径和已有配置。可先让 DSH 列出插件，用实际条目 ID 执行 set_plugin enabled=true 重新组合，再试用状态工具。若工具不可见，检查条目启用状态、版本要求和当前 Agent 的工具范围。

### 行为说明

- 默认搜索整个库。searchScope=folder 只限制搜索，不限制通过相对路径读取其他 Markdown。除可选的模型筛选外，召回片段和被调用的搜索、读取结果会进入模型上下文，请注意资料范围。
- 自动召回只提供已验证或没有状态的笔记。candidate、archived 仍可显式搜索。长文默认每页 6000 字符，按结果中的 offset 续读。超过 20000 字符的正文请在 Obsidian 内编辑。
- 写文件及保存配置会检查 DSH 权限。非完全访问模式需要宿主单次批准，无法获得授权时不会写入。不要为了跳过审批而调整会话权限。

## 搜索和更新

- 支持中文连续输入和中英文混合查询。搜“灰度发布回滚”也能召回正文中分散出现的词。完整标题和 Obsidian 的 `aliases` / `alias` 优先，命中更多关键词的笔记通常排在前面。
- 每次检索仍会列目录并核对文件属性，仅重新读取和解析新增、变化或超出缓存容量的 Markdown。更名和删除会在下次检索反映。缓存只在当前进程内有效，无需建立数据库。
- 更新笔记时先调用 `obsidian_kb_read`，把返回的 `id`、`expectedUpdatedAt`、`expectedRevision` 原样传给保存工具。旧调用方需补上最后一项。重复编号会阻止按编号读取或更新，需先在 Obsidian 中修正。

## 安装（DSH 本地目录）

1. 把本目录放到本机任意路径。
2. 在目录内运行 `npm install --omit=dev`（或 `pnpm install --prod`），安装依赖。
3. 在 DSH 的 Plugins 页面选择添加本地目录，或让 agent 用 `plugin_manager install_bundle` 指向该目录。
4. 设置 `vaultPath`（见下文“配置”），然后新建会话或重载插件。

插件不保存模型凭据。当前笔记写入知识目录，历史版本保存在本机 SQLite。

## 功能

- 在你指定的 Obsidian vault 中检索笔记；默认搜索整个 vault，也可以把范围限制到知识目录。
- 默认提供六个工具，开启自动沉淀后另有 `obsidian_kb_pending`：
  - `obsidian_kb_history`：传 id 列历史，另传 version 和可选 offset 查看历史正文。
  - `obsidian_kb_status`：检查配置、当前项目和重复编号。
  - `obsidian_kb_configure`：预览或持久化当前插件配置。
  - `obsidian_kb_search`：按关键词检索；空 query 列出最近笔记；可按项目过滤。
  - `obsidian_kb_read`：按 `kb_id` 或 vault 相对路径读取笔记。
  - `obsidian_kb_save`：把已验证知识保存为 Markdown + YAML frontmatter 笔记；更新时要求 `id` + `expectedUpdatedAt` + `expectedRevision`，避免覆盖你在 Obsidian 里的手工修改。
- 按当前提问和项目自动提供相关节选和来源。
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
| `autoCapture` | `off` | 关闭、本地筛选 local 或当前模型筛选 model |
| `autoRecall` | `true` | 新提问自动召回 |
| `recallScope` | `folder` | `folder` 只从知识目录召回；`vault` 从整个 vault 召回（写入仍限知识目录） |
| `indexLimit` | `3` | 每次最多 1–3 条 |
| `indexMaxChars` | `1500` | 每次召回预算 500–1500 字符 |

示例：

```yaml
- id: obsidian-kb
  config:
    vaultPath: D:/Obsidian/MyVault
    knowledgeFolder: DSH-Knowledge
    searchScope: vault
```

## 安全与边界

- local 模式不额外调用模型；model 模式通过 DSH 发送候选句。
- 写入限 `knowledgeFolder` 内；路径穿越会被拒绝。
- 新建同名标题会被拒绝，避免重复知识。
- 更新已有知识必须从最新的 read 结果传入 `expectedUpdatedAt` 和 `expectedRevision`（文件内容的 SHA-256，旧调用方需升级）；如果你在 Obsidian 中改过笔记，插件会报冲突并要求重新读取后再改。
- 新建笔记时 `project` 省略会尝试关联当前工作目录的 Git 仓库；如果 Git 根目录正好是用户主目录（或盘符根），不会自动写入 `project`，避免把所有笔记都归到主目录。
- 默认只在明确确认后保存；主动启用自动沉淀后按上述策略处理。
- 不替代 Obsidian Sync/Obsidian 自身的版本历史；需要多端同步时在 Obsidian 里开 Sync。

## 测试

```bash
npm test
```

测试覆盖新建、重复标题拒绝、更新冲突保护、frontmatter 自定义字段保留、路径穿越防护和无 frontmatter 笔记检索。

## 限制

- 检索是标题/标签/路径/正文的关键词匹配，不是语义向量检索。
- 没有独立 UI；进入 Obsidian 查看和编辑笔记。
- 没有自动覆盖、删除或回滚旧知识的流程。
- `obsidian_kb_read` 能读取 vault 中任意 Markdown 笔记；`obsidian_kb_save` 只写知识目录。

## 迁移

如果你之前在旧的 JSON 知识库插件（`~/.dsh/knowledge/knowledge.json`）里存过知识，本插件不会读取那个文件；把内容整理到 `{vaultPath}/{knowledgeFolder}/` 下的 Markdown 即可，或让 agent 用 `obsidian_kb_save` 逐条写入。

更详细的技术说明见 [DESIGN.md](DESIGN.md)。

## 参考

- [lemoncat7/dsh-knowledge](https://github.com/lemoncat7/dsh-knowledge)：知识库/笔记/审核/版本/冲突保护的管理思路。
- [sage-mem](https://github.com/gezi-wen/sage-mem)：一条知识一个 Markdown 文件、文件透明、无数据库。
- [dsh-llmwiki](https://github.com/chancelu/dsh-llmwiki)：Obsidian Markdown vault + 自动召回的思路。
- [dsh-ai-for-memory](https://github.com/kuugakw/dsh-ai-for-memory)：项目级记忆、本地优先和冲突确认。
