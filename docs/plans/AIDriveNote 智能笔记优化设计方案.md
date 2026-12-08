# AIDriveNote 智能笔记优化设计方案

> 适用对象：AIDriveNote（FastAPI + PostgreSQL/pgvector + React 19 + BlockNote）。本方案只设计现有能力之外的增量部分。标注"设计推断"的内容没有找到可引用的一手资料，请当作设计建议看待。
>
> **本文档已按当前代码核实过现状描述**，核实结论见[附录 A](#附录-a现状代码核实对照表)。核实中发现的三处偏差已在正文中直接修正并标注：笔记形态实为五种而非四种；编辑器内**已有**选区 AI 浮条（但只把指令转发侧栏、不回写正文）；AI 能力并非"只在侧栏"。

## 一、总览：现状、差距与设计原则

AIDriveNote 的底座已经很扎实：有多种笔记形态，有 `[[双链]]` 和反向链接，有中文全文检索、RAG v2 分块语义检索和知识蒸馏审核闭环，还有 18 个 AI 工具、MCP、离线和本地同步。和 2026 年的主流产品相比，短板主要不在"有没有 AI"，而在下面四点：

1. **AI 没有真正写入正文**。侧栏对话之外，编辑器内虽已挂载选区 AI 浮条（润色/翻译/总结/续写/问 AI），但它只把"选区 + 指令"转发给侧栏，不回写正文；没有空格/Slash 唤起，没有块级 diff，也没有接受/放弃/重试的编辑事务。Notion 和 BlockNote 官方都已把 AI 做成编辑器内的一等公民。
2. **缺少"今天"这个入口和统一的捕获入口**。现有每日回顾只作为笔记列表里的一个按钮触发（`POST /notes/daily/review`），不是默认首页；Logseq、Reflect 都以当天的日志为默认首页。捕获入口已有 Share Target、剪藏扩展、邮件入库、MCP `ingest_document`、录音转写、拍照等，但**各自落在不同地方**。
3. **知识只能靠用户自己去找**。系统不会主动推荐关联内容、提示没加链接的提及，也不会让旧笔记重新出现。
4. **AI 只在被提问时才工作**。没有定时或事件触发的 Agent，也没有执行审计和撤销。

六个方向的设计遵循四条共同原则：

- **先建议、后应用**：所有 AI 产出都以建议、diff 或待确认项的形式出现，并记录用户反馈，用来调整阈值。
- **可审计、可撤销**：编辑器 AI、后台 Agent、MCP 外部写入和协作中的 AI 写入，都走同一套"动作日志 + 笔记修订"的撤销机制。
- **复用已有索引**：`rag_chunks` 向量、zhparser 全文索引、知识卡、修订历史和工具确认机制都是现成资产。新功能尽量在这些资产上加查询，不另建一套。
- **隐私优先**：嵌入和 LLM 都支持本地模型；加密笔记不参与检索、AI 写入和协作。

## 二、智能组织与知识发现

**未链接提及**。Obsidian 会在反向链接面板里列出"其他笔记正文中出现了本笔记标题，但没加链接"的地方，点一下就能转成链接 [[1](https://forum.obsidian.md/t/finding-connections-in-unlinked-notes/83999)]；社区插件还支持一次性批量链接 [[2](https://community.obsidian.md/plugins/link-unlinked-mentions)]。AIDriveNote 已经有 zhparser 和 pg_trgm，实现成本很低。中文有个特殊的坑：中文没有空格分词，"AI""方案"这类短标题会大量误匹配。所以需要设最短长度、支持别名、过滤停用词（设计推断）。

**编辑时推荐相似片段**。Smart Connections 会根据"你此刻正在写的内容"推荐语义相关的笔记 [[3](https://github.com/brianpetro/obsidian-smart-connections/blob/main/README.md)]，而且推荐的是片段而不只是整篇 [[4](https://community.obsidian.md/plugins/smart-connections)]。AIDriveNote 已经有 `related_service`（`backend/app/services/ai/related_service.py`），可直接在其上增加 chunk 模式：拿当前段落的嵌入去 `rag_chunks` 做 kNN 查询，排除已链接的笔记和自身，按笔记聚合后设阈值输出。

**受控标签与自动归类**。Mem 的做法是在用户输入时推荐已有的 Collection，一键加入 [[5](https://get.mem.ai/blog/automatic-organization-with-collections)]；Notion AI Autofill 则把 AI 填充做到了数据库属性一级 [[6](https://www.eesel.ai/blog/notion-ai-autofill)]。如果让 LLM 随意新造标签，标签数量会膨胀，还会出现"机器学习/ML"这类同义标签。AIDriveNote 现有的 `_enrich_tags`（`knowledge_extract_service.py`）已经会优先复用已有标签、总数截断 8 个，下一步应改成"只从已有词表里选，新标签需要确认"，再补一个标签健康页，负责合并同义标签、清理低频标签。

**回顾与旧笔记浮现**。Readwise 的规则是一条内容每展示一次，下次再浮现的概率就明显下降 [[7](https://docs.readwise.io/readwise/docs/faqs/reviewing-highlights)]；它还能把内容转成问答卡或填空卡 [[8](https://docs.readwise.io/highlights/guides/mastery)]。AIDriveNote 里已审核的知识卡天然适合作为回顾单元。另外，单纯的随机推送很容易被用户忽略，建议补充"上下文浮现"：在当前笔记的相关结果里，优先展示 30 天以上没打开过的旧笔记。

| 优先级 | 功能 | 关键实现 | 工作量 |
|---|---|---|---|
| P0 | 未链接提及（入链和出链两个方向） | `note_aliases` 表；`mention_service`；`GET /notes/{id}/unlinked-mentions` | 3–5 人日 |
| P0 | 编辑时推荐相似片段 | `related_service` 增加 chunk 模式；`POST /related/live`（2 秒防抖）；`suggestion_feedback` 表 | 4–6 人日 |
| P0 | 受控标签与标签健康页 | `tag_synonyms` 表；`GET /tags/health` | 4 人日 |
| P1 | 自动归类到文件夹 | 用笔记嵌入与各文件夹嵌入中心的相似度，加上知识卡 topic，推荐 1–3 个目标 | 3 人日 |
| P1 | 每日回顾与上下文浮现 | `review_items` 表（SM-2 或衰减权重）；首页 `DailyReviewWidget` | 5–7 人日 |
| P1 | 近重复检测 | 余弦相似度 > 0.92 的聚为一组，交给现有的 `suggest_merge`（`knowledge/merge_service.py`） | 3 人日 |
| P2 | 过期内容提示 | 规则 + LLM 生成 `stale_flags`；decisions 类笔记加"复核日" | 3 人日 |

## 三、编辑器内的 AI 体验

各产品的主流做法已经趋同：用空格或 Slash 唤起，选区上有浮动 AI 按钮，结果提供"接受、放弃、重试"三个按钮，再用 @ 引入上下文。Notion 支持在空行按空格输入提示，也支持选中文本后点 Edit with AI，并且可以 @ 提及页面 [[9](https://www.lilachbullock.com/how-to-use-notion-ai/)]；改写结果出来后，用户可以接受、放弃或重试 [[10](https://affiliate.notion.so/Notion_AI_Guide)]。Obsidian 的 In-place Diff 插件把每次 AI 修改做成一个可撤销的编辑事务 [[11](https://forum.obsidian.md/t/in-place-diff-view/118103)]。

**AIDriveNote 已有的基础**：编辑器内已存在选区 AI 浮条 `frontend/src/components/note/AISelectionToolbar.tsx`，提供润色/翻译/总结/续写/问 AI 五个动作，挂载在 `NoteEditorPanel.tsx`。它的问题不是"没有入口"，而是**只调用 `openAI({ presetMessage })` 把指令转发给侧栏，结果落在侧栏对话里，不回写正文**，因此没有 diff、没有接受/放弃、没有事务、也不进修订历史。本章的增量应围绕"让 AI 产出真正落到正文"这一条主线，而不是重造入口。

**BlockNote 官方 AI 扩展 `@blocknote/xl-ai` 是关键变量**。它提供 AI 菜单，用户可以输入自由提示，也可以选预置命令，命令支持自定义 [[12](https://www.blocknotejs.org/docs/features/ai/custom-commands)]。后端不一定要用 JS，只要按 Data Stream Protocol 返回 SSE 流就能接入，官方还提供了 FastAPI 示例 [[13](https://www.blocknotejs.org/docs/features/ai/backend-integration)]。不过，xl 系列包采用 GPL-3.0 与商业许可双许可 [[14](https://www.blocknotejs.org/pricing)]，而 BlockNote 主库是 MPL-2.0，可以用于闭源项目 [[15](https://github.com/TypeCellOS/BlockNote/blob/main/README.md)]。**做决策前要先确认 AIDriveNote 自己的分发许可**：如果以 GPL 兼容方式开源，可以直接用 xl-ai，节省一半以上的工作量；如果闭源分发，就基于 MPL 主库自研下面这些组件。

前端组件：

- `AIInlineMenu`：输入 `/ai` 或在空行按空格时弹出，包含预置命令（续写、总结、翻译、改为列表或表格、生成 Mermaid）和用户自定义模板。
- `SelectionAIToolbar`（**改造现有组件**）：保留已有五个动作，但结果改为直接作用于选区，走下面的 diff 事务，而不是转发侧栏。
- `InlineDiffView`：用 ProseMirror decoration 显示块级 diff，删除标红、新增标绿。接受、拒绝、重试各是一次编辑事务，⌘Z 可整体撤销。
- `MentionNotePicker`：在 AI 输入框里 @ 笔记，复用 ⌘K 的检索。
- `GhostTextPlugin`：灰字补全，Tab 接受、Esc 放弃（同类做法见 [[16](https://community.obsidian.md/plugins/github-copilot)]），默认关闭。

后端接口：`POST /api/ai/inline` 以 SSE 返回块级 JSON patch，由技能路由分发；`POST /api/ai/complete` 用于灰字补全，使用小模型，限制 `max_tokens≈40`，并支持取消上一次请求；`POST /api/ai/diagram` 生成导图 JSON 或 drawio XML，先校验 schema，再预览确认。

**中文输入法是最容易翻车的地方**（设计推断）：必须监听 `compositionstart` 和 `compositionend`，组字期间不触发补全，也不处理 Tab 和空格快捷键；空格唤起只在空块、非组字状态下生效；补全只补到中文句末标点（。！？；）为止。

**落笔必须进修订历史**：现成的 `note_revisions`（`models/note/note.py`）与整篇恢复接口（`routers/note/note.py`）已经就位，AI 回写正文应复用这条链，才能保证"接受 AI 改写"与"撤销 AI 改写"同构。

优先级：P0 是 Slash 和空格唤起、选区 ✨ 菜单回写正文、块级 diff，以及 `/api/ai/inline`，约 2–3 人周；P1 是 @ 上下文、自定义模板、AI 生成和扩展导图与流程图，约 2–3 人周；P2 是灰字补全和 Markdown 编辑器适配，约 2 人周。

## 四、捕获与日常流程

**以"今天"为默认入口**。Logseq 每次打开都会新建当天的日志页，作为当天的草稿区 [[17](https://github.com/logseq/handbooks/blob/master/docs/1.Getting-Started/4.organize-with-journals-and-pages.md)]；Reflect 打开就是今天的笔记，再用双链连接人、项目和想法 [[18](https://github.com/team-reflect/reflect-open/blob/main/README.md)]；Obsidian 的 Periodic Notes 插件把日记扩展到周记和月记 [[19](https://community.obsidian.md/plugins/periodic-notes)]。

**先捕获，再整理**。Tana 的 Global Clipper 可以在任何应用之上弹出一个小捕获框 [[20](https://outliner.tana.inc/blog/global-clipper-capture-to-tana-from-anywhere-on-your-desktop)]；Drafts 则把还没处理的内容留在收件箱，等每日或每周回顾时再整理 [[21](https://colterreed.com/blog/how-to-capture-ideas-before-they-disappear-with-drafts/)]。移动端可以在 PWA manifest 的 `shortcuts` 里声明快捷方式，长按图标直达 [[22](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/How_to_Expose_common_actions_as_shortcuts)]。

AIDriveNote 的捕获入口其实很多：Share Target、剪藏扩展、邮件入库、MCP `ingest_document`、录音转写、拍照。问题是它们**各自落在不同地方**。核心改造是统一入口，把所有捕获挂到当天的日志上：

- **数据模型**：`daily_notes(user_id, date, period, note_id, template_id)`，日志本身就是普通笔记，复用编辑器、同步和离线能力（现有 `DailyNoteService` 产出的每日回顾已是一条普通笔记，沿用同一模型即可）；`captures(source, raw_text, url, attachments, status[inbox|suggested|filed|dismissed], daily_date, target_note_id, ai_suggestion)`；`tasks(note_id, block_id, text, done, due_at)` 以 Markdown `- [ ]` 为唯一事实来源，只额外建索引，从而与本机文件夹同步保持纯文本兼容。
- **接口**：`GET/POST /api/daily/{date}` 幂等创建当天日志；`POST /api/captures` 作为统一入口，现有各入口都改成调用它；`POST /api/captures/{id}/process` 由 AI 抽取待办、要点和标签，并用向量检索给出建议归属的笔记；`POST /api/captures/{id}/file` 在用户确认后归档。
- **前端**：`/today` 页面，可设为 PWA 的 start_url（现无该路由，路由表见 `frontend/src/App.tsx`）；`QuickCaptureModal`（现为 `QuickCaptureDialog.tsx`，⌘⇧N 触发，改造为 ⌘⇧K 并带语音和拍照，离线时进 IndexedDB 写队列）；manifest 快捷方式；`/inbox` 新增"捕获"页签，与知识卡审核放在同一页。长文继续走"蒸馏→知识卡"，短捕获走 captures。

优先级：P0 是 Daily Note、`/today` 和模板（3–4 人日），统一捕获入口和全局捕获框（4–5 人日），待办解析与"今日待办"（3 人日）；P1 是 AI 抽取与归档建议（5–6 人日）和 PWA 快捷方式（1–2 人日）；P2 是周记、月记和截图 OCR。

## 五、AI 问答与 Agent 化

**可信问答：限定范围、引用、拒答**。NotebookLM 只根据用户提供的文档回答 [[23](https://practicetestgeeks.com/artificial-intelligence/notebooklm-tutorial)]，提问时可以勾选相关来源、核对行内引用 [[24](https://rottenwifi.com/google-notebooklm-guide-sources-citations-and-output-tools-now-gemini-notebook/)]，核实过的答案还能转成学习指南、思维导图等产物 [[25](https://www.itechguides.com/how-to-use-google-notebooklm-in-2026-a-practical-first-look-at-gemini-notebook/)]。AIDriveNote 的 RAG v2 已经能输出引用芯片，`_resolve_scope_note_ids`（`rag_v2_service.py`）也支持按 note、folder、tag 限定范围，**最小增量**只需三步：把范围做成可保存的"笔记本"（`qa_scope`），前端提供范围选择器，再加一个严格模式（关闭联网和模型的通用知识，检索相关度低于阈值时明确拒答）。

**后台 Agent**。Notion Custom Agents 按计划或触发器自动运行，不用等用户发起 [[26](https://www.notion.com/help/guides/build-your-first-custom-agent)]。它的权限独立于用户本人 [[27](https://www.notion.com/help/custom-agents-security-features)]，并且每个 Agent 都有 Activity 页签可查运行记录 [[28](https://www.notion.com/help/category/custom-agents)]。Saner.ai 的方向是主动出击，每天早上告诉用户该关注什么 [[29](https://www.saner.ai/blogs/best-app-for-overwhelm)]。

**用 MCP 工具注解统一风险分级**。MCP 从 2025-03-26 版规范起引入工具注解 [[30](https://parthdevai.medium.com/mcp-tool-annotations-how-to-control-claudes-permission-ui-from-your-server-024997defd16)]，共四类：readOnly、destructive、idempotent、openWorld [[31](https://blog.marcnuri.com/mcp-tool-annotations-introduction)]。建议给 AIDriveNote 的 18 个内部工具（`note_tools.py` 16 个 + `knowledge_tools.py` 1 个 + `web_tools.py` 1 个）都补上这四类注解，并据此分三级：只读工具直接执行；可逆写入（新建笔记、加标签）可以设成自动执行；破坏性操作（删除、覆盖）必须经人确认。MCP Server 对外暴露的 7 个工具也补上这些注解，外部 Agent 的写入同样记入审计。

**数据模型与执行**：`agent(instructions, skill_ids, tool_allowlist, scope_id, write_policy[none|reversible_auto|confirm_all], budget_json)`、`agent_trigger(kind[cron|note_created|clip_saved|…], cron_expr, tz, debounce_s)`、`agent_run(status[…|awaiting_confirm|reverted], tokens)`、`agent_action(seq, tool, args, annotations, note_revision_id, reverted_at)`。worker 复用项目里现成的 `FOR UPDATE SKIP LOCKED` 队列模式（`knowledge/ingest_worker.py` 已经在用），事件触发用 LISTEN/NOTIFY。安全上有三条要求：设预算上限，连续失败自动暂停；Agent 自己的写入不能再触发自己；剪藏等外部内容一律视为数据，不当作指令执行（与蒸馏 prompt 已有的 `<source>` 隔离做法一致）。

优先级：P0 是限定范围问答（1.5 人周）、`agent_run`/`agent_action` 审计加基于修订的撤销（2 人周）、调度 worker 加每日/每周回顾模板（2 人周），合计约 5.5 人周；P1 是笔记本页面和产物生成、事件触发和收件箱自动整理、MCP 注解；P2 是音频概览（TTS）和预算仪表盘。

## 六、块级双链与可视化

**BlockNote 原生提供稳定的块 ID，这是最大的先天优势**：每个块的 ID 唯一，从创建到删除保持不变 [[32](https://www.blocknotejs.org/docs/foundations/document-structure)]。作为对照，Logseq 要用 `id::` 属性把块 UUID 写回文件，再用 `((uuid))` 语法引用 [[33](https://skillsmp.com/zh/creators/codekiln/logseq-encode-garden/agents-skills-logseq-block-ids)]；Obsidian 用 `#^id` 语法链接到块 [[34](https://forum.obsidian.md/t/is-there-a-way-to-link-to-a-range-of-blocks/94578)]；Notion 则用 Synced Block 实现跨页面的内容同步 [[35](https://www.notion.com/en-us/help/synced-blocks)]。

> 项目内已有 `docs/plans/AIDriveNote-块引用技术验证.md` 给出 BlockNote 块锚点 vs 自定义内联节点的 Go/Hold/No-Go 结论，本节方案应与该验证结论对齐后再开工，避免重复踩坑。

落地设计：

- **块表与引用索引（P0，1.5–2 周）**：`note_blocks(block_id, note_id, parent_block_id, type, plain_text, position)` 在保存时做增量 upsert；`block_refs(src_note_id, src_block_id, target_note_id, target_block_id, ref_type[wiki|block_ref|embed|related|sources])`，现有笔记级 `[[链接]]`（`note_links` 表）迁入这张表，`target_block_id` 留空。复制粘贴和模板生成可能带来重复的块 ID，服务端要校验唯一性，重复的重新生成。引用只存 ID，不存文本，渲染时实时读取内容；嵌入块里的编辑写回源块；目标块被删时显示"悬空引用"，不要静默丢失。
- **块级反链面板（P0，3–5 天）**：按来源笔记分组，展示引用所在块的上下文，并合并第二章的"未链接提及"。**未链接提及在两个方向里都出现了，应只做一份**，统一放在反链面板。
- **图谱（P1，1.5–2 周）**：默认展示当前笔记 1–2 跳的局部图谱。全局图谱要按类型（笔记、concept、entity、topic、decision）、标签和度数过滤，隐藏孤立节点，避免变成一团乱线。边的数据来自 `block_refs` 和知识笔记的 `related`/`sources` 属性，最终形成"笔记 + 知识实体"的混合图谱。
- **画布（P1，2–3 周）**：采用 JSON Canvas 格式存储。这是一种纯 JSON 文件，描述无限画布上的节点和连线 [[36](https://github.com/sergeypugin/obsidian-guide/blob/main/guides_for_ai/json-canvas.md)]，规范采用 MIT 许可，任何应用都能使用 [[37](https://dev.to/benriemer/json-canvas-how-to-build-interoperable-infinite-canvas-apps-with-an-open-format-1187)]。画布上可以放笔记卡片、导图和流程图缩略图、文本卡和分组，并支持与 Obsidian 互相导入导出。
- **结构化属性与查询（P2，2 周）**：`note_properties` 加上 `tag_schemas`，实现 Tana 式的"标签即类型" [[38](https://tana.inc/articles/importing-your-notion-workspace-into-tana-how-to-move-your-knowledge-into-a-more-flexible-connected-system)]；再加一个查询块 `tag:decision status:open`，用表格或看板渲染结果。这里的 `note_properties` 与第二章的"AI 属性填充"是同一张表。

前端库选型（自部署开源项目）：

| 库 | 用途 | 许可证 | 结论 |
|---|---|---|---|
| JSON Canvas | 画布文件格式 | MIT（见上） | 采用 |
| tldraw | 白板 SDK | 自 4.0 起改为 tldraw license，不再是 MIT [[39](https://tldraw.dev/blog/20-things-i-wish-ai-chatbots-knew-about-tldraw)]；Hobby 许可必须显示水印 [[40](https://github.com/tldraw/tldraw/blob/main/apps/docs/content/community/license.mdx)] | 避开 |
| Cytoscape.js | 局部图谱 | MIT [[41](https://js.cytoscape.org/)] | 采用 |
| React Flow（xyflow） | 画布节点与连线 | MIT（待核实） | 推荐，接入前确认许可 |
| sigma.js + graphology | 全局大图（WebGL） | MIT（待核实） | 推荐，接入前确认许可 |

## 七、协作

**先做评论，再做实时协作**。BlockNote 的评论功能用 ThreadStore 存储，而且与后端无关 [[42](https://www.blocknotejs.org/docs/features/collaboration/comments)]。这意味着评论可以**先于**实时协作上线，直接存进 PostgreSQL。从 v0.26.0 起还提供侧栏评论视图 ThreadsSidebar [[43](https://github.com/TypeCellOS/BlockNote/releases/tag/v0.26.0)]。

- **阶段 1（P0，2–3 人周）**：建 `comment_threads`、`comments`、`mentions`、`notifications`、`audit_logs` 五张表；实现自定义 REST ThreadStore；@ 用户补全只列出有权限的人，@ 了没权限的人时提示"同时分享"；站内通知用 SSE `/notifications/stream` 推送，比 WebSocket 更适合 NAS 部署；加密笔记禁用评论。

**实时协作基于 Yjs**。用户编辑时会产生增量 update，由 Yjs Provider 分发给其他协作者 [[44](https://www.blocknotejs.org/docs/features/collaboration)]。服务端有两个选择：Python 的 pycrdt-websocket 可以构建同步共享文档的 WebSocket 服务 [[45](https://github.com/y-crdt/pycrdt-websocket)]，能直接嵌进 FastAPI；Node 的 Hocuspocus 只要返回 Promise 就能把数据存进 PostgreSQL [[46](https://tiptap.dev/docs/hocuspocus/server/extensions/database)]，Outline 就是这样把 Yjs 快照写回 Postgres 的 [[47](https://pyshine.com/outline/)]。建议优先用 pycrdt，不用新增服务；但 Python 端无法原生把 Yjs 文档转成 BlockNote JSON（设计推断），所以可能需要一个 Hocuspocus 边车，或者由客户端回写 JSON。

- **阶段 2（P1，4–6 人周）**：启用协作的笔记以 Yjs 二进制为唯一事实来源，JSON `content` 降为派生数据，由服务端防抖回写（用于检索、AI、导出和本地同步），客户端禁止两路同时写入。按笔记的 `collab_enabled` 开关逐步灰度。
- **与现有能力并存**：版本恢复时，把 JSON 转成新的 Yjs 变更应用进去，而不是替换整个 Yjs 文档，否则在线客户端会分叉；GC 保持开启，版本历史继续用现有修订机制；协作笔记的离线存储改用 y-indexeddb，非协作笔记保留原来的写队列；本地 Markdown 的改动当作"外部协作者"的事务应用；WebSocket 握手时校验权限，view 权限的连接只能收到 awareness 信息，权限被撤销时服务端主动断开。
- **阶段 3（P1–P2）**：AI 以"带身份的协作者"写入，用一个服务端 Yjs 客户端提交事务，在光标列表里显示为"AI 助手"，默认先以建议或评论的形式出现；再加空间、成员、角色和完整审计。

## 八、统一架构与分阶段路线图

六个方向里有不少重叠的设计。合并后，整体只需建四个**共享底座**：

1. **建议与反馈层**（`suggestion_feedback`）：相似推荐、未链接提及、标签建议、归类建议、捕获归档建议都用它记录"采纳/忽略"，以便调整阈值。
2. **动作审计与撤销层**（`agent_action` + 笔记修订）：编辑器内的 AI 修改、后台 Agent、MCP 外部写入、协作中的 AI 写入共用这一层，按 MCP 注解分级确认。
3. **块与引用索引**（`note_blocks` + `block_refs`）：块引用、反链、图谱、待办的 `block_id`、评论锚点都依赖它。
4. **属性表**（`note_properties`）：AI 属性填充、标签模板和查询块共用这张表。

另有三处应当合并，各只做一份：**未链接提及**（第二章和第六章）、**周回顾**（第四章的 WeeklyReview 和第五章的 Agent 回顾模板，统一由 Agent 实现，产物写进周记）、**导图生成**（第三章的 `/api/ai/diagram` 和第五章的笔记本产物共用一个接口）。

| 阶段 | 周期（1 名全栈，估算） | 内容 | 用户能感知到的变化 |
|---|---|---|---|
| 阶段 1：日常好用 | 约 6–8 周 | Daily Note 与统一捕获、待办索引；Slash/选区 AI 与块级 diff；未链接提及与相似片段推荐；限定范围问答与严格模式；受控标签 | 打开就是今天，AI 直接在正文里工作，写作时自动出现相关笔记 |
| 阶段 2：知识成网 | 约 6–8 周 | 块表与块引用、块级反链；动作审计与撤销加调度 worker，每日/每周回顾 Agent；局部和全局图谱；评论、@ 提及与通知；捕获的 AI 归档建议 | 系统会主动做回顾和整理，知识之间能看到关联 |
| 阶段 3：可视化与协作 | 约 8–10 周 | JSON Canvas 画布；Yjs 实时协作与离线合并；AI 作为协作者；属性与查询块；灰字补全；近重复与过期检测 | 可以多人同时编辑，有白板，有轻量数据库能力 |

**主要风险**：

- **许可**：xl-ai 是 GPL 或商业许可，tldraw 4.0 起不再是 MIT，需尽早确认 AIDriveNote 自身的分发方式。
- **成本**：灰字补全和实时推荐的调用频率很高，要做防抖、用小模型，并设每日上限（参照知识蒸馏现有的日限额）。
- **推荐噪声**：先上线反馈记录，再逐步调低阈值。
- **CRDT 改造面大**：只对开启协作的笔记生效，不碰加密笔记，按开关灰度上线。

**下一步建议**：先确认许可问题，然后从阶段 1 里最依赖现有资产的两项入手：未链接提及（复用 zhparser 和 pg_trgm）和相似片段推荐（复用 `rag_chunks` 与 `related_service`）。这两项都不用改数据结构的主体，大约 1.5 周就能见到效果。

---

## 附录 A：现状代码核实对照表

核实时间：2026-11-26，核实范围：`backend/app`、`backend/alembic/versions`、`frontend/src`、`mcp-server/src`。

| # | 方案中的断言 | 核实结论 | 证据 |
|---|---|---|---|
| 1 | 笔记形态有四种 | **修正为五种**：`rich_text` / `markdown` / `mindmap` / `flowchart` / `document`。`note_type` 是 `String(20)`，无 Python Enum；前端 label 硬编码 | `backend/alembic/versions/025_note_documents.py:20-24`、`backend/app/models/note/note.py:68-70`、`frontend/src/components/note/NoteEditorPanel.tsx:72-75` |
| 2 | 有 `[[双链]]` 与反向链接 | 成立。后端仅解析 markdown/rich_text；前端渲染仅覆盖 Markdown | `backend/app/services/note/link_parser.py:10,18-24`、`frontend/src/components/note/noteWikiLinks.ts:30,36`、`backend/app/routers/note/note.py:1446-1456` |
| 3 | 有中文全文检索（zhparser + pg_trgm） | 成立。三级降级 zhparser→pg_trgm→ILIKE，相似度阈值 0.12 | `backend/app/services/note/search_config.py:94`、`backend/app/services/note/note_enhance_service.py:511-648` |
| 4 | 有 RAG v2 分块语义检索与引用芯片 | 成立，但 `rag_chunks` 为原生 DDL 而非 ORM 模型；非 PG 部署整体降级 v1 | `backend/app/services/ai/rag_v2_schema.py:44-66`、`backend/alembic/versions/015_rag_v2.py:47-71`、`backend/app/services/ai/rag_v2_service.py:289-324`、`frontend/src/components/ai/CitationChips.tsx:43-66` |
| 5 | 有知识蒸馏 + 审核闭环 | 成立。LLM 蒸馏 + 规则兜底；卡片默认 `pending_review`，approve/ignore 接口齐全 | `backend/app/services/knowledge/knowledge_extract_service.py:294-304`、`rule_extractor.py:78,100`、`backend/app/models/knowledge.py:104-154`、`backend/app/routers/knowledge.py:239-265` |
| 6 | 18 个 AI 工具 | 成立。`note_tools.py` 16 + `knowledge_tools.py` 1 + `web_tools.py` 1 | `backend/app/services/ai/note_tools.py:603-772`、`knowledge_tools.py:46`、`web_tools.py:226` |
| 7 | 有 MCP / 访问令牌 / 离线 / 本地同步 | 成立。MCP Server 对外 7 个工具 | `mcp-server/src/aidrivenote_mcp/server.py:189-445`、`backend/app/models/api_token.py:22`、`frontend/src/services/offline/`、`frontend/src/services/sync/` |
| 8 | 有模板 / 状态流转 / 每日回顾 / AI 回复另存 | 成立。回顾产出的是一条普通笔记 | `backend/app/services/note/note_service.py:507,531,560`、`frontend/src/services/note/note.ts:10-17`、`backend/app/services/note/daily_service.py:61,70-135`、`frontend/src/components/ai/aiReplyNote.ts` |
| 9 | AI 只在侧栏，没有进编辑流 | **修正**：编辑器内已有选区 AI 浮条（润色/翻译/总结/续写/问 AI），但仅转发侧栏、不回写正文；无 slash 命令、无 inline diff | `frontend/src/components/note/AISelectionToolbar.tsx`、`frontend/src/components/note/NoteEditorPanel.tsx:2279`、`AISelectionToolbar.tsx:263-266` |
| 10 | `daily_notes` / `captures` / `note_blocks` / `block_refs` / `suggestion_feedback` / `agent_action` / `comment_threads` 表 | 全部**不存在**（models 与全部迁移零匹配）。现有近似物：`note_links`（笔记级双链）、`note_notes`（回顾即普通笔记）、`knowledge_cards` | `backend/app/models/`、`backend/alembic/versions/` |
| 11 | `/today` / `DailyReviewWidget` / `QuickCaptureModal` | 名称均不符：无 `/today` 路由（`App.tsx` 路由表），是 `DailyReviewButton.tsx` 与 `QuickCaptureDialog.tsx`；回顾走 `POST /notes/daily/review` | `frontend/src/App.tsx:98-157`、`frontend/src/components/note/DailyReviewButton.tsx`、`frontend/src/components/note/QuickCaptureDialog.tsx`、`backend/app/routers/note/note.py:1595-1603` |
| 12 | 有笔记修订机制 | 成立。`note_revisions` 含 seq/is_pinned；整篇 restore 与 revision 级恢复接口都有 | `backend/app/models/note/note.py:277-305`、`backend/app/routers/note/note.py:1356-1366,1623-1634` |

**命名一致性核对**（全部与代码一致）：`related_service` → `backend/app/services/ai/related_service.py:17`；`_resolve_scope_note_ids` → `rag_v2_service.py:21`；`suggest_merge` → `knowledge/merge_service.py:23`；`ingest_worker` → `knowledge/ingest_worker.py`，确实使用 `FOR UPDATE SKIP LOCKED`（`:64`）；`_enrich_tags` → `knowledge_extract_service.py:258-267`，确实优先复用已有标签并截断 8 个。

**结论**：方案的主体设计（六个方向、四个共享底座、三处合并项、路线图）可直接作为实施依据；需在开工前落实三处修正——① 笔记形态按五种计；② 第三章的选区 AI 由"新建"改为"改造现有 `AISelectionToolbar`"，工作量相应下调；③ 第四章的 `QuickCaptureModal`/`/today`/`DailyReviewWidget` 需按现有 `QuickCaptureDialog`、路由表和 `DailyReviewButton` 落地，避免与既有命名冲突。

## 参考资料

\[1\] [https://forum.obsidian.md/t/finding-connections-in-unlinked-notes/83999](https://forum.obsidian.md/t/finding-connections-in-unlinked-notes/83999)

\[2\] [https://community.obsidian.md/plugins/link-unlinked-mentions](https://community.obsidian.md/plugins/link-unlinked-mentions)

\[3\] [https://github.com/brianpetro/obsidian-smart-connections/blob/main/README.md](https://github.com/brianpetro/obsidian-smart-connections/blob/main/README.md)

\[4\] [https://community.obsidian.md/plugins/smart-connections](https://community.obsidian.md/plugins/smart-connections)

\[5\] [https://get.mem.ai/blog/automatic-organization-with-collections](https://get.mem.ai/blog/automatic-organization-with-collections)

\[6\] [https://www.eesel.ai/blog/notion-ai-autofill](https://www.eesel.ai/blog/notion-ai-autofill)

\[7\] [https://docs.readwise.io/readwise/docs/faqs/reviewing-highlights](https://docs.readwise.io/readwise/docs/faqs/reviewing-highlights)

\[8\] [https://docs.readwise.io/highlights/guides/mastery](https://docs.readwise.io/highlights/guides/mastery)

\[9\] [https://www.lilachbullock.com/how-to-use-notion-ai/](https://www.lilachbullock.com/how-to-use-notion-ai/)

\[10\] [https://affiliate.notion.so/Notion_AI_Guide](https://affiliate.notion.so/Notion_AI_Guide)

\[11\] [https://forum.obsidian.md/t/in-place-diff-view/118103](https://forum.obsidian.md/t/in-place-diff-view/118103)

\[12\] [https://www.blocknotejs.org/docs/features/ai/custom-commands](https://www.blocknotejs.org/docs/features/ai/custom-commands)

\[13\] [https://www.blocknotejs.org/docs/features/ai/backend-integration](https://www.blocknotejs.org/docs/features/ai/backend-integration)

\[14\] [https://www.blocknotejs.org/pricing](https://www.blocknotejs.org/pricing)

\[15\] [https://github.com/TypeCellOS/BlockNote/blob/main/README.md](https://github.com/TypeCellOS/BlockNote/blob/main/README.md)

\[16\] [https://community.obsidian.md/plugins/github-copilot](https://community.obsidian.md/plugins/github-copilot)

\[17\] [https://github.com/logseq/handbooks/blob/master/docs/1.Getting-Started/4.organize-with-journals-and-pages.md](https://github.com/logseq/handbooks/blob/master/docs/1.Getting-Started/4.organize-with-journals-and-pages.md)

\[18\] [https://github.com/team-reflect/reflect-open/blob/main/README.md](https://github.com/team-reflect/reflect-open/blob/main/README.md)

\[19\] [https://community.obsidian.md/plugins/periodic-notes](https://community.obsidian.md/plugins/periodic-notes)

\[20\] [https://outliner.tana.inc/blog/global-clipper-capture-to-tana-from-anywhere-on-your-desktop](https://outliner.tana.inc/blog/global-clipper-capture-to-tana-from-anywhere-on-your-desktop)

\[21\] [https://colterreed.com/blog/how-to-capture-ideas-before-they-disappear-with-drafts/](https://colterreed.com/blog/how-to-capture-ideas-before-they-disappear-with-drafts/)

\[22\] [https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/How_to_Expose_common_actions_as_shortcuts](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/How_to_Expose_common_actions_as_shortcuts)

\[23\] [https://practicetestgeeks.com/artificial-intelligence/notebooklm-tutorial](https://practicetestgeeks.com/artificial-intelligence/notebooklm-tutorial)

\[24\] [https://rottenwifi.com/google-notebooklm-guide-sources-citations-and-output-tools-now-gemini-notebook/](https://rottenwifi.com/google-notebooklm-guide-sources-citations-and-output-tools-now-gemini-notebook/)

\[25\] [https://www.itechguides.com/how-to-use-google-notebooklm-in-2026-a-practical-first-look-at-gemini-notebook/](https://www.itechguides.com/how-to-use-google-notebooklm-in-2026-a-practical-first-look-at-gemini-notebook/)

\[26\] [https://www.notion.com/help/guides/build-your-first-custom-agent](https://www.notion.com/help/guides/build-your-first-custom-agent)

\[27\] [https://www.notion.com/help/custom-agents-security-features](https://www.notion.com/help/custom-agents-security-features)

\[28\] [https://www.notion.com/help/category/custom-agents](https://www.notion.com/help/category/custom-agents)

\[29\] [https://www.saner.ai/blogs/best-app-for-overwhelm](https://www.saner.ai/blogs/best-app-for-overwhelm)

\[30\] [https://parthdevai.medium.com/mcp-tool-annotations-how-to-control-claudes-permission-ui-from-your-server-024997defd16](https://parthdevai.medium.com/mcp-tool-annotations-how-to-control-claudes-permission-ui-from-your-server-024997defd16)

\[31\] [https://blog.marcnuri.com/mcp-tool-annotations-introduction](https://blog.marcnuri.com/mcp-tool-annotations-introduction)

\[32\] [https://www.blocknotejs.org/docs/foundations/document-structure](https://www.blocknotejs.org/docs/foundations/document-structure)

\[33\] [https://skillsmp.com/zh/creators/codekiln/logseq-encode-garden/agents-skills-logseq-block-ids](https://skillsmp.com/zh/creators/codekiln/logseq-encode-garden/agents-skills-logseq-block-ids)

\[34\] [https://forum.obsidian.md/t/is-there-a-way-to-link-to-a-range-of-blocks/94578](https://forum.obsidian.md/t/is-there-a-way-to-link-to-a-range-of-blocks/94578)

\[35\] [https://www.notion.com/en-us/help/synced-blocks](https://www.notion.com/en-us/help/synced-blocks)

\[36\] [https://github.com/sergeypugin/obsidian-guide/blob/main/guides_for_ai/json-canvas.md](https://github.com/sergeypugin/obsidian-guide/blob/main/guides_for_ai/json-canvas.md)

\[37\] [https://dev.to/benriemer/json-canvas-how-to-build-interoperable-infinite-canvas-apps-with-an-open-format-1187](https://dev.to/benriemer/json-canvas-how-to-build-interoperable-infinite-canvas-apps-with-an-open-format-1187)

\[38\] [https://tana.inc/articles/importing-your-notion-workspace-into-tana-how-to-move-your-knowledge-into-a-more-flexible-connected-system](https://tana.inc/articles/importing-your-notion-workspace-into-tana-how-to-move-your-knowledge-into-a-more-flexible-connected-system)

\[39\] [https://tldraw.dev/blog/20-things-i-wish-ai-chatbots-knew-about-tldraw](https://tldraw.dev/blog/20-things-i-wish-ai-chatbots-knew-about-tldraw)

\[40\] [https://github.com/tldraw/tldraw/blob/main/apps/docs/content/community/license.mdx](https://github.com/tldraw/tldraw/blob/main/apps/docs/content/community/license.mdx)

\[41\] [https://js.cytoscape.org/](https://js.cytoscape.org/)

\[42\] [https://www.blocknotejs.org/docs/features/collaboration/comments](https://www.blocknotejs.org/docs/features/collaboration/comments)

\[43\] [https://github.com/TypeCellOS/BlockNote/releases/tag/v0.26.0](https://github.com/TypeCellOS/BlockNote/releases/tag/v0.26.0)

\[44\] [https://www.blocknotejs.org/docs/features/collaboration](https://www.blocknotejs.org/docs/features/collaboration)

\[45\] [https://github.com/y-crdt/pycrdt-websocket](https://github.com/y-crdt/pycrdt-websocket)

\[46\] [https://tiptap.dev/docs/hocuspocus/server/extensions/database](https://tiptap.dev/docs/hocuspocus/server/extensions/database)

\[47\] [https://pyshine.com/outline/](https://pyshine.com/outline/)

## 附录 B：实施差异与验收记录

核实时间：2026-11-27。本节记录**代码已落地但与正文设计存在实现差异**的部分，避免把"替代实现"误读为"未实现"。

| # | 设计表述 | 实际实现 | 差异与原因 | 验证证据 |
|---|---|---|---|---|
| B1 | Agent 事件触发用 PostgreSQL `LISTEN/NOTIFY` | `agent_worker` 以 cursor 轮询 `note_created` / `clip_saved`，空闲间隔 `WORKER_INTERVAL_SECONDS = 1.0s`，有待处理任务时 0.1s | 部署目标含 SQLite/单进程 NAS，`LISTEN/NOTIFY` 不可移植；轮询上限 1s，且带 1s cursor 容差防丢事件 | `backend/app/services/ai/agent_service.py` `schedule_due_triggers`；`backend/tests/test_agent_runs.py` |
| B2 | Slash/空格唤起编辑器 AI 菜单 | 只在**空块起点**按 `/` 或空格唤起，非空块走选区浮条 | 避免打断既有输入；与 Notion 空行行为一致 | `NoteRichTextEditor.handleInlineShortcut`；`AIInlineMenu.test.tsx` |
| B3 | 选区 AI 支持任意偏移并回写 | 富文本用块内 `from/to`，Markdown 用 `range:A-B` 字符锚点，服务端只替换选区 | 两套编辑器坐标不同，统一为"选区锚点"抽象 | `test_inline_ai.py` 的 `test_markdown_range_*` |
| B4 | 块级 diff 用 ProseMirror decoration | 富文本正文内 `Decoration.inline`（删除标红）+ `Decoration.widget`（新增标绿）；同时保留底部预览面板 | 两处并存：正文给就地反馈，面板给整段对照 | `noteInlineDiffDecoration.ts` / `NoteRichTextEditor.tsx` |
| B5 | 灰字补全 Markdown/rich_text | 两者均已接入；富文本取光标前文本，Markdown 取 textarea `selectionStart` 前缀 | — | `useGhostText.ts`、`services/ai/completion.py` |
| B6 | 评论用 BlockNote ThreadStore | 采用自建 REST + 线程模型 + SSE，编辑器侧栏 `NoteCommentsPanel` | 项目未引入 BlockNote 评论依赖；自建可与既有权限/审计统一 | `comment_service.py`、`test_note_comments.py` |
| B7 | 实时协作用 `@blocknote/xl-ai` | 自研 `YjsProvider` + `createBlockNoteCollabBridge`，服务端权威值为 `Y.Map("content")` | 规避 xl 系列 GPL/商业双许可 | `test_note_collab.py` 双编辑者传播 |
| B8 | AI 作为带身份协作者 | 写入前注册 awareness `{name:"AI 助手", kind:"ai"}`，编辑期间以 `CancelScope` 保活（60s 上限），结束后立即淡出 | 保活随写入结束销毁，不做闲置常驻 | `test_ai_collaborator_appears_in_awareness_and_is_cleared`、`..._keepalive_and_cleanup_without_task_leak` |
| B9 | 查询块为独立块类型 | Markdown ```query / ```query:board 围栏 + 结果面板 | 保留纯文本可同步；rich_text 暂无对应块 | `noteQueryBlocks.ts` / `NoteQueryBlocks.tsx` |
| B10 | 空间、成员、角色 | 已实现 `spaces` / `space_members`，负责人管理、编辑者可写、只读者只读；成员变更写 `audit_logs` | 角色仅三档，未做自定义权限 | 迁移 031；`test_note_spaces.py` 3 项；前端 `/spaces` 端到端 |

| B11 | 音频概览（TTS） | `POST /notes/{id}/audio-overview` 生成口播稿，`/audio` 调 OpenAI 兼容 `/audio/speech`，编辑器菜单可播放 | 需要模型带语音端点，否则显式 503 `tts_unavailable` | `test_note_audio_overview.py` 4 项 |
| B12 | 前端协作开关 | 分享侧栏「实时协作」开关仅负责人可见；开启时若 Y.Doc fragment 为空，用 REST 正文播种，避免首屏空白 | 只读成员不播种 | `collabApi.test.ts`、浏览器实测 |

| B13 | 灰字补全失败降级（含界面文案） | 上游把 `OpenAI 请求失败…` 当正文返回、或 dispatch 抛错时，补全返回空建议并置 `degraded=provider_error/model_unavailable`，绝不把错误文本显示为灰字 | 降级而非重试 | `test_ai_completion.py` 5 项；真机复验返回 `text:"", degraded:"provider_error"` |

| B14 | 18 个内部工具注解 | `search_knowledge` 原先未声明，会 fail-closed 被当成 destructive；现已显式四类注解，18 个工具全覆盖 | 无 | `test_tool_registry.py::test_every_internal_tool_declares_all_four_annotation_hints` |

| B15 | 测试重复定义 | `test_agent_runs.py` 中 `test_agent_scope_rejects_other_users_notes` 定义了两次，后者静默覆盖前者；已删除重复并全量扫描确认无其他重复 | 无 | AST 扫描 tests/*.py 输出 `none` |

| B16 | YjsProvider 单测覆盖 | 原无单测；新增 4 项：编辑端发送 sync、view 端只发 awareness 且不发送文档帧、自身 origin 不回声、主动断开不重连 | 跨实例 `applyUpdate` 在 vitest 下无法解码（模块实例差异），远端落地改由真实浏览器双端实测覆盖 | `yjsProvider.test.ts` |

| B17 | 崩溃恢复与导出覆盖 | worker 卡死恢复（有写入→失败并暂停、无写入→重入队）新增专项测试；导出按五种笔记类型断言（rich_text/markdown 文档类、mindmap/flowchart 图类、document 仅下载） | 无 | `test_agent_runs.py::test_stale_running_runs_recover_without_replaying_writes`、`noteExportOptions.test.ts` |

| B18 | `tasks` 表 | 实现为 `task_index(note_id, block_id, text, done, due_at, completed_at, position)`，并以 Markdown `- [ ]` 为唯一事实来源 | 表名不同，字段与职责一致 | `capture_service.sync_note_tasks`；`test_note_capture.py` 12 项 |

| B19 | 导图生成“只做一份” | **未合并**（保留两套实现）。尝试复用后实测：笔记本校验要求 mindmap ≥2 个节点，编辑器允许单根，合并会把 `/ai/qa-scopes/{id}/diagram` 的非法输出从 400 放宽为 200；flowchart 输入也不同（裸 XML vs `{"xml"}`）。两次尝试均回退，36 项相关测试恢复通过 | 合并会降低校验强度，属行为退化，故保留 | `test_qa_scope.py::test_diagram_rejects_invalid_model_output` |

**本地验收基线**：后端 `pytest -q` 539 项通过；前端 `vitest run` 218 项通过；`tsc --noEmit` 与 `vite build` 通过；本地 PostgreSQL 已执行迁移 028–031；浏览器全量页面回归（`/today /notebooks /agents /properties /tags/health /insights /spaces /graph /canvas /inbox?view=captures` 均 200，捕获收件箱空态与 ⌘⇧K 提示正常）；浏览器验证 `/today`、`/insights`、`/spaces`（创建与列表回显）、`/canvas`（后端持久化）、`/graph`、查询块、编辑器侧栏、富文本协作开关（开启后正文不再空白）；双端协作实测（另一写入方经 Yjs 事务后，已打开编辑器实时显示新文本、旧文本消失）；WebSocket 握手收到 sync 帧。
