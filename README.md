# AIDriveNote

独立 AI 笔记与智能知识库应用：**富文本 / Markdown / 思维导图 / 流程图 / 原生文档（PDF · Word · Excel · PPT · HTML）** 五种笔记形态与 **JSON Canvas 空间白板**，配合 **块级双链与知识图谱、Yjs CRDT 实时协作与协作空间、今日工作台与统一捕获、Inline AI 局部改写与 Ghost Text 续写、研究笔记本与自动化知识 Agent、中文全文检索、版本历史、文档加密、录音转写、离线 PWA、本机文件夹双向同步、知识蒸馏、pgvector 语义检索与 MCP 开放集成**。

从 AIIgnite PLM 的 NOTE 模块独立拆分，可单独部署运行。

---

## 目录

- [功能概览](#功能概览)
- [技术栈](#技术栈)
- [快速开始](#快速开始)
- [核心功能详解](#核心功能详解)
- [知识库与蒸馏](#知识库与蒸馏)
- [AI 助手](#ai-助手)
- [录音与语音转写](#录音与语音转写)
- [离线使用与本地同步](#离线使用与本地同步)
- [导出与邮件](#导出与邮件)
- [账号、权限与集成](#账号权限与集成)
- [MCP 接入（外部 Agent 写入笔记）](#mcp-接入外部-agent-写入笔记)
- [API 一览](#api-一览)
- [前端路由](#前端路由)
- [部署](#部署)
- [配置项](#配置项)
- [项目结构](#项目结构)
- [测试](#测试)
- [更新日志](#更新日志)
- [路线图](#路线图)

---

## 功能概览

| 类别 | 能力 |
|------|------|
| 笔记与白板 | 富文本（BlockNote）、Markdown（GFM / 数学公式 / 代码高亮 / 目录锚点）、思维导图（simple-mind-map）、流程图（Draw.io 内嵌）、原生文档（PDF / DOCX / XLSX / PPTX / HTML 在线预览与抽取）、JSON Canvas 空间白板（`/canvas`） |
| 今日与捕获 | `/today` 今日工作台（默认入口，支持日/周/月日志）、统一捕获框（`⌘⇧K` 收件 → AI 建议 → 归档）、正文中 Markdown / 富文本待办双向勾选索引 |
| 知识图谱与双链 | `[[Wiki 链接]]`、`((block_id))` 块级引用与块嵌入、笔记别名、未链接提及推荐、Cytoscape 交互式知识图谱（`/graph`） |
| 搜索 | 三级降级检索：zhparser 分词 → pg_trgm 三元组 → ILIKE 模糊；标题 / 描述 / 正文 + 知识卡摘要高亮 |
| 知识库与笔记本 | 多源入库 → 解析 → 蒸馏知识卡 → 人工审核 → 编译知识笔记；研究笔记本（`/notebooks` 多源问答 + Studio 简报/FAQ/思维导图生成）与自动化知识 Agent（`/agents` 定时或事件触发，动作需人工确认） |
| 语义检索 | pgvector 分块向量 + 中文全文 RRF 融合（RAG v2）；未装 pgvector 自动回退整篇向量（v1）；支持引用块级跳转定位 |
| 加密 | 单篇笔记与整个文件夹加密（密码 ≥ 4 位），解锁票据仅存内存，忘记密码不可恢复 |
| 实时协作与空间 | Yjs CRDT WebSocket 实时多人协同编辑（防抖持久化）、块锚点评论线程与 `@` 实时通知 SSE、团队协作空间（`/spaces`）、交互式用户搜索分享与公开只读链接 |
| 版本 | 自动保存修订、严格递增序号、版本 Diff 对比、置位快照不淘汰、一键恢复 |
| 录音与语音 | 浏览器录音 / 上传音频、Whisper 转写、章节化、说话人分离、AI 整理润色与结构化会议纪要、音频概览（TTS 口播稿） |
| Inline AI | 选区浮动 AI 工具栏（改写 / 扩写 / 缩写 / 润色 / 翻译 / 解释）、行内 Diff 预览确认、Ghost Text 智能续写 |
| 安全与限流 | 只读/读写作用域 PAT 全写接口强制校验、模板用户归属隔离、MCP `stdio` 管理员专属与子进程密钥剥离、登录防爆破锁定、匿名创建与邮件发送滑动窗口限流 |

---

## 技术栈

| 层 | 技术 |
|----|------|
| 后端 | Python 3.12 · FastAPI · SQLAlchemy 2（async）· Alembic · Pydantic v2 · JWT |
| 前端 | React 19 · Vite 6 · TypeScript 5.8 · Tailwind CSS 4 · React Router 7 |
| 编辑器 | BlockNote（富文本）· @uiw/react-md-editor（Markdown）· simple-mind-map（导图）· Draw.io embed（流程图） |
| 渲染 | KaTeX（公式）· rehype-highlight（代码）· Mermaid（AI 回复中的图表） |
| 数据库 | PostgreSQL 16+（生产镜像内置 pgvector；RAG v2 需要该扩展） |
| 语音 | faster-whisper · ffmpeg（本地或独立 asr_gateway 网关） |
| AI | Ollama（默认）· OpenAI · Anthropic · MiniMax · LM Studio（OpenAI 兼容） |
| 邮件 | QQ SMTP（`smtplib`，465 隐式 SSL） |
| 部署 | Docker Compose（4 服务）· nginx · 可选子路径部署（`/note/`） |

---

## 快速开始

### 环境要求

- Python 3.12+
- Node.js 20+
- PostgreSQL 16+（默认 `localhost:5432`；本地未装 pgvector 时 RAG v2 自动降级为整篇向量）
- Ollama（可选，AI 与默认向量服务；默认 `http://localhost:11434`）

### 初始化数据库

```bash
psql -U postgres -c "CREATE DATABASE ai_drive_note;"
cd backend
cp .env.example .env      # 按需修改 DATABASE_URL、SECRET_KEY
alembic upgrade head      # 也可依赖 app.main lifespan 自动建表
```

### 一键启动（推荐）

```bash
./start.sh
```

| 服务 | 地址 |
|------|------|
| 前端 | http://localhost:3270 |
| 后端 | http://localhost:3275 |
| API 文档 | http://localhost:3275/docs |

`start.sh` 会检查依赖、清理残留进程、释放 3270 / 3275 端口、自动补齐 `.env` 与 `node_modules`，最后轮询 `/health` 确认就绪。日志写入 `.runtime-logs/`。首次运行请确保已创建数据库并执行迁移。

### 手动启动

```bash
# 后端 :3275
cd backend && pip install -r requirements.txt
uvicorn app.main:app --reload --port 3275

# 前端 :3270
cd frontend && npm install && npm run dev
```

浏览器打开 http://localhost:3270 ，注册账号后使用（`SELF_REGISTRATION_ENABLED=false` 时注册入口隐藏，账号需管理员创建）。

---

## 核心功能详解

### 五种笔记与空间白板

| 类型 | `note_type` | 存储结构 | 能力 |
|------|-------------|----------|------|
| 富文本 | `rich_text` | `{blocks: [...]}` | 标题 1–6、列表/待办/引用/代码块/表格/图片、色板与高亮、Yjs 实时协同编辑、Inline AI Diff 改写、块级引用与评论、录音转写插入、大纲 |
| Markdown | `markdown` | `{text: "..."}` | GFM 表格与任务列表、KaTeX 数学公式、代码高亮、标题锚点、Ghost Text 续写与 Inline AI 改写、图片上传与拍照、编辑/实时预览/纯预览三态 |
| 思维导图 | `mindmap` | simple-mind-map JSON | 7 种形状、图标/图片/超链接/备注/标签/概要、关联线、6 种布局、4 种主题、小地图、节点搜索 |
| 流程图 | `flowchart` | `{xml: "<mxGraphModel…"}` | Draw.io 全功能编辑、模板对话框、只读查看器、导出 PNG/SVG/PDF/XML |
| 原生文档 | `document` | `note_documents` 附表 + 磁盘原件 | PDF（pdfjs 分页渲染）、DOCX、XLSX、PPTX、沙箱 HTML 在线只读预览、正文自动抽取检索与知识入库 |
| 空间白板 | `canvas`（独立画布） | JSON Canvas 1.0 | 支持文本卡、笔记卡、分组框与有向连线，自由拖拽编排知识空间（`/canvas`） |

### 图片上传

富文本与 Markdown 编辑器的图片一律走**资源化上传**：`POST /notes/assets` 保存到磁盘并返回稳定 URL（同内容按哈希去重），正文只存 URL 而非 base64。

- 允许类型：`image/*`；大小上限 `USER_MAX_UPLOAD_BYTES`（默认 **2MB**）。
- 入口：粘贴、拖拽、本地选择、以及**拍照**（移动端调用 `capture: environment`，拍完直接上传并插入光标处）。
- 断网或请求失败时降级为本地 base64 内联，保证离线编辑不丢图。
- 资源地址在子路径部署下会按部署前缀解析（`resolveAssetUrl`），避免 `/note/` 场景 404。

### 知识链接

在 Markdown 或富文本正文中写 `[[笔记标题]]` 或 `[[NT2026000001]]` 即可建立双链。笔记页的反向链接面板列出所有引用了当前笔记的来源。

> 链接在笔记**创建后**或**正文变更后**全量重建；仅改标题不会重新解析历史链接。

### 版本历史

更新正文或标题时自动留存修订（快照的是变更**前**的内容）：

- 每条修订有**严格递增的 `seq`**，同一秒内的多次修改也能正确排序（不再依赖 `created_at`）。
- 保留最近 `NOTE_REVISION_KEEP`（默认 **50**）条，超出后淘汰最旧的**未置位**修订。
- 点击历史版本恢复时，会先为当前状态再存一条**置位的**「恢复前快照」，该快照**不参与淘汰**，因此恢复操作本身永远可回退。

### 笔记与文件夹加密

除账号体系外，笔记内容可选择单独加密（AES，密钥由笔记密码派生）：

- **加密范围**：单篇笔记（`/notes/{id}/encrypt`）或整个文件夹（`/notes/folders/{id}/encrypt`，会同时加密其下笔记）。
- **解锁票据**：解锁后服务端签发一次性票据，前端仅保存在**内存**（`unlockStore`），通过 `X-Note-Unlock` 请求头传递；刷新页面或退出登录即失效，需重新输入密码。
- **可执行操作**：加密 / 解锁 / 解密（永久取消加密）/ 修改文档密码。
- **密码要求**：至少 4 位；**忘记密码将无法恢复文档内容**，界面会明确提示。

### 搜索与组织

- **三级检索降级**（启动时探测并缓存，`/notes` 搜索接口）：
  1. **zhparser**：真正的中文分词，召回质量最好（PG 已装该扩展时启用）；
  2. **pg_trgm**：三元组相似度，对中日韩同样有效，无需额外词典（默认走这一层）；
  3. **ILIKE**：上述都不可用时全表模糊匹配兜底。
- 文件夹支持多级嵌套，删除文件夹时其下笔记回落根目录、子文件夹级联软删。
- 列表支持全部 / 最近 / 置顶 / 收藏 / 回收站分类页签，按类型与标签筛选，并按修改时间 / 创建时间 / 标题排序；长列表虚拟滚动。

### 命令面板

`⌘K` 打开统一命令面板，聚合全局命令与当前编辑器的全部命令：保存、导入、导出、另存为模板、复制、移动、删除，以及视图（大纲、全屏、反向链接、版本历史、分享）与各编辑器专属操作。

### 键盘快捷键

| 作用域 | 快捷键 |
|--------|--------|
| 全局 | `⌘/Ctrl+S` 保存 · `⌘/Ctrl+K` 命令面板 · `⌘/Ctrl+J` AI 助手 · `⌘/Ctrl+N` 新建笔记 · `⌘/Ctrl+⇧F` 聚焦搜索 · `Esc` 关闭弹层 |
| 富文本 | `⌘Z` 撤销 · `⌘⇧Z` 重做 · `⌘B/I/U` 粗体/斜体/下划线 · `⌘⇧S` 删除线 · `⌘E` 行内代码 · `⌘⌥1–6` 标题 · `⌘⇧7/8/9` 有序/无序/待办列表 |
| 思维导图 | `Tab` 子节点 · `Enter` 兄弟节点 · `Space` 编辑 · `Del` 删除 · `⌘F` 搜索节点 · `⌘=/-` 缩放 |

### 主题与移动端

深色 / 浅色主题随偏好持久化；移动端为单列前进/返回布局（列表与编辑器互斥全宽），适配刘海屏安全区，输入框字号提至 16px 防止 iOS 自动缩放，支持相机拍照录入，并可直接安装到桌面/主屏。

---

## 知识库与蒸馏

把零散来源加工成**可审核、可检索、可追溯**的知识笔记。

```
上传文档 / 自写笔记 / 邮件 / 剪藏 / Agent 推送
        │  入库（source_type + external_id + 内容哈希 去重）
        ▼
ingest_documents ──解析──▶ ingest_jobs ──蒸馏──▶ knowledge_cards
                                                    │ 人工审核
                                                    ▼
                                  知识笔记（Note） ◀── 编译（NoteSource 记录来源）
```

### 入口

- **知识收件箱 `/inbox`**：顶部「上传并蒸馏」「蒸馏已有笔记」「用模型重跑」，以及批量批准 / 忽略。
- **文档笔记**：上传后正文可用时自动入库；文档工具栏与命令面板也可手动「抽取知识」。
- **知识库笔记**：带 `kb:` 标签的笔记可被「蒸馏已有笔记」批量送入管线；单篇笔记走命令面板 / 笔记菜单。
- **外部来源**：邮件同步、网页剪藏、MCP `ingest_document` 推送。
- **幂等**：同一来源只入库一次；**失败文档重新提交视为重试**，不会静默去重。

### 知识卡与编译

| 知识类型 | 说明 | 编译落点 |
|----------|------|----------|
| `concept` | 概念 | `concepts/`，标签 `kb:concept` |
| `entity` | 实体 | `entities/`，标签 `kb:entity` |
| `topic` | 主题 | `topics/`，标签 `kb:topic` |
| `decision` | 决策 | `decisions/`，标签 `kb:decision` |
| `note` | 一般笔记 | `topics/` |

- 卡片包含摘要、要点、关键词、实体、论断与置信度；模型不可用时回退规则抽取，**推理模型 token 预算不足会退回低置信度规则卡**（已把 `KNOWLEDGE_DISTILL_MAX_TOKENS` 默认提到 8192、超时 180s）。
- 批准后编译成知识笔记；「忽略」只丢弃卡片。可对单张卡重跑，也可「用模型重跑」所有仍由规则兜底的待审文档。
- 编译产物统一归档到根级「蒸馏产出」目录，按类型分子目录（`concepts` / `entities` / `topics` / `decisions`），不再散落在笔记树根；实体页同样归档。存量散落笔记用 `python -m scripts.move_distilled_notes --apply` 一次性整理。
- 模型调用失败、超时或 token 预算不足会静默回退规则抽取（`extractor=rule`，置信度固定 low）；可用 `python -m scripts.redistill_rule_cards --apply` 用大模型原地重做已批准的规则卡，单张批准时 UI 也会二次确认。
- `GET /knowledge/notes/{note_id}/sources` 可追溯知识笔记由哪些文档与卡片编译而来。
- 编译产物带 `title` / `tags` / `type` / `topic` / `confidence` / `sources` / `related` frontmatter，可经「知识库管理模式」写回本地 Markdown。

### 检索

- `GET /knowledge/search` 只返回已审核（`approved` / `merged`）的卡片，支持关键词、知识类型与来源类型过滤。
- AI 助手内置 `search_knowledge` 工具，回答「之前整理过什么结论 / 有哪些决策」时优先查卡片，再用 `get_note` 打开对应知识笔记。
- MCP 客户端同样暴露 `search_knowledge`，外部 Agent 可直接读取蒸馏结果。

### 用户设置（`/settings/knowledge`）

按用户配置蒸馏开关、是否允许发送到商用模型（默认关闭，需显式授权）、每日次数上限与所用模型；模型解析链为「用户选择 → 环境变量 `KNOWLEDGE_DISTILL_MODEL` → 用户默认模型 → Ollama」。出站前默认对邮箱 / 手机号脱敏。

---

## AI 助手

### 对话

侧栏 AI 抽屉（宽度可拖拽）支持选择助手、查看历史会话、**SSE 流式对话**。流式事件包含正文增量、推理过程、工具执行与结果、技能激活、结束与错误；单次对话最多 5 轮工具调用，历史上下文取最近 20 条消息。

回复以 Markdown 渲染，**Mermaid 代码块会实时渲染为图表**（失败时回退展示源码）。

笔记页还提供总结 / 续写 / 优化等快捷操作，对应四种笔记类型均有适配。

### 模型管理（`/settings/models`）

| Provider | 鉴权 | 默认地址 | 推荐模型 |
|----------|------|----------|----------|
| Ollama | 免 Key | `http://localhost:11434` | `qwen2.5` |
| LM Studio | 免 Key | `http://localhost:1234` | `local-model` |
| OpenCode Zen | **免 Key**（匿名公共通道） | `https://opencode.ai/zen/v1` | `ling-3.1-flash-free` |
| OpenAI | API Key | `https://api.openai.com/v1` | `gpt-4o`（支持图片） |
| Anthropic | API Key | 原生 `api.anthropic.com` | `claude-3-5-sonnet-latest`（支持图片） |
| MiniMax | API Key | `https://api.minimax.chat/v1` | `abab6.5s-chat` |

支持新增 / 编辑 / 删除模型与**连通性测试**（按 provider 分别调用真实接口并返回延迟）。API Key 采用加密存储，接口只返回 `hasApiKey` 布尔值，留空即不修改。

**系统预置模型**（`user_id IS NULL`，由种子创建）对全站共享：普通用户只读，**管理员可编辑与删除**；改名时会同步引用该模型的助手与用户默认模型，避免静默回退。种子缺失的管理员删除后，服务启动会按需补回。

模型解析优先级：请求指定 → 助手绑定 → 用户默认 → 数据库首个 → 兜底 Ollama（环境变量）。

#### 添加 OpenCode Zen 免费公共模型

OpenCode Zen 是 OpenCode 的匿名免费通道，**不需要任何 API Key**（固定 `Bearer public`），适合作为免费公共 / 备用模型：

1. 进入 `/settings/models` → 「新增模型」；
2. Provider 选 **OpenCode Zen（免费公共）**，表单会自动填入默认地址 `https://opencode.ai/zen/v1`，API Key 留空即可；
3. 模型 ID 填 Zen 免费名单中的任意一个（以 `-free` 结尾，完整已验证名单见 `backend/app/services/ai_providers/opencode.py` 的 `get_opencode_free_models()`），如 `ling-3.1-flash-free`、`mimo-v2.6-flash-free`、`step-5-preview-free`；
4. 保存后点「测试连接」，走 Zen `/models` 真实验证并返回延迟。

> 公共部署已由系统种子内置 5 个 `OpenCode/*` 公共模型，全站用户（含匿名）开箱可用，无需重复添加；自行添加仅用于扩大名单。
>
> 限制：匿名通道**按 IP 限流**（服务端所有用户共享同一出口 IP 额度，429 自动退避重试），仅支持免费模型（服务端自动补齐 free-lane 请求形状），不适合作为高并发主力渠道。

### 助手与技能（`/settings/assistants`、`/settings/skills`）

**3 个内置助手**：📝 笔记助手（默认）· 🧠 思维导图设计助手 · 🔀 流程图设计助手，支持克隆。

**13 个内置技能**：

| 技能 | 说明 |
|------|------|
| 读取并总结 / 续写 / 优化润色 / 创建笔记 | 通用笔记能力 |
| 行内编辑 | 对选区做润色、翻译、改写 |
| 扩展导图 / 扩展流程图 | 在既有图上补充节点或步骤 |
| 思维导图框架设计 / 流程图规范设计 | 从自然语言设计结构 |
| 文本转思维导图 / 文本转流程图 | 大纲转图 |
| 联网查询 | 调用 `web_search`（需开启 `AI_WEB_SEARCH_ENABLED`） |
| 整理成笔记 | 把对话内容整理成文档并存入笔记 |

**技能路由**：按页面绑定权重、助手绑定权重、笔记类型匹配、命中关键词、负向关键词与优先级加权打分，取分数最高的 3 个技能激活并注入提示词；也可在对话中手动指定技能强制命中。

### 工具（18 个）

| 工具 | 功能 | 需确认 |
|------|------|--------|
| `list_notes` / `get_note` | 查询笔记列表 / 详情 | 否 |
| `create_note` | 创建笔记 | 否 |
| `update_note` | 更新笔记 | **是** |
| `append_to_note` | 末尾追加（Markdown / 富文本） | **是** |
| `append_to_mindmap` | 导图追加子节点 | **是** |
| `delete_note` | 删除笔记 | **是**（二次确认） |
| `list_note_folders` / `list_note_tags` / `list_note_templates` | 列出文件夹 / 标签 / 模板 | 否 |
| `move_note_to_folder` | 移动到文件夹 | 否 |
| `create_note_from_template` | 从模板创建笔记 | 否 |
| `add_tags_to_note` / `batch_add_tags` | 打标签（不存在自动创建） | 否 |
| `batch_summarize_notes` | 批量摘要 | 否 |
| `generate_note_title` | 依据正文生成标题并保存 | 否 |
| `search_knowledge` | 检索已审核知识卡（摘要 / 要点 / 关键词 / 来源） | 否 |
| `web_search` | 联网搜索（Bing，免 Key） | 否 |

写入类工具返回变更预览卡片，用户确认后才真正落库。

### RAG

检索分两级，默认优先走分块语义检索：

- **RAG v2**：pgvector 分块索引 + PostgreSQL 全文检索 + RRF 融合排序，块级命中更精准；引用芯片同时展示知识类型与来源类型。PostgreSQL 未装 pgvector 时自动降级 v1。
- **RAG v1**：整篇向量（JSONB）余弦相似度（权重 0.6）与全文检索（权重 0.4）融合，取 **Top-5**。

向量服务由 `EMBEDDING_PROVIDER` 选择：`ollama`（本地 `/api/embeddings`）或 `openai`（任意兼容 `/embeddings` 的云服务，含 MiniMax 等）；`EMBEDDING_MODEL_REF` 可复用「模型管理」里某个模型的 endpoint 与 Key，**密钥只存数据库一份**。分块索引按批（默认 16 块）生成向量，遇 429 自动退避重试；查询侧区分 `query` / `db` 语义，适配非对称向量模型。

> 换向量模型必须同步调整 `EMBEDDING_DIM` 并重建索引（`backend/scripts/reindex_embeddings.py`）；维度超过 2000 时不建 HNSW 索引，退回精确扫描。

当前打开的笔记以预览单独置顶。上下文以「引用格式 `[标题](note_id=...)`」注入系统提示词，并要求回答中标注来源。

### 附件

对话支持上传图片、PDF、Word、Excel、文本与 JSON：图片在支持视觉的模型上以多模态注入，文档正文抽取后并入提问。限制：单文件 `USER_MAX_UPLOAD_BYTES`（默认 2MB），视觉图片 10MB，抽取文本 5 万字符。

---

## 录音与语音转写

### 录音转写流程

录音（浏览器 `MediaRecorder`，最长 60 分钟）或上传音频（mp3 / wav / m4a / aac / flac / ogg / opus / webm / mp4，单文件 ≤ `NOTE_MAX_RECORDING_BYTES`，默认 **25MB**）→ **Whisper 转写** → **章节化**（每 60 秒一章）→ **说话人分离**（可选）→ **AI 整理润色**（去重、修正同音字、补标点、按停顿重组段落、简繁转换）→ 按章节生成标题与正文块插入笔记，并附带带签名的音频块。

- 转写在后台任务中串行执行（并发上限默认 1），前端每 2 秒轮询进度（远程模式有 15 秒心跳）。
- 若上传时携带浏览器 Web Speech 识别结果，则直接入库并跳过服务端转写。
- 工具栏提供「**AI 整理润色**」（单一入口）与「重新转写」两个操作；AI 整理润色**使用当前笔记对应助手所绑定的模型**（思维导图 / 流程图笔记用对应设计助手，其余用笔记助手，优先取当前用户自建的助手），助手缺失或未配置模型时回退系统默认模型。
- 音频存放在 `backend/uploads/note_recordings/{年}/{月}/`，访问需签名或属主校验；删除为软删并清理磁盘文件。

### ASR 引擎

- **远程模式**（默认）：调用独立的 [asr_gateway](asr_gateway/README.md)，后端镜像无需安装 ffmpeg 与模型。compose 内 `NOTE_ASR_REMOTE_URL` 默认指向 `http://asr_gateway:8090/api/v1/transcribe`。
- **本地模式**：本机 faster-whisper，远程失败时可自动降级（`NOTE_ASR_FALLBACK_LOCAL`）。

ASR 设置（`/settings/asr`）以数据库为准、覆盖环境变量；网关 API Key 使用 Fernet 加密（密钥派生自 `SECRET_KEY`），接口只回掩码。网关连通性可一键测试。

**章节化**为纯规则实现；**说话人分离**按 通义听悟 → pyannote → 能量 VAD 降级（默认关闭）；**专有名词词表**（`/settings/common-terms`）按使用频次注入提示词以提升专有词识别率。

### 语音输入

编辑器与 **AI 助手输入框**使用同一套语音入口，按可用性自动切换：

1. **实时识别**（Web Speech API）：逐句出字，零延迟；
2. **录音转写**：Web Speech 不可用、被浏览器限制（移动端常见 `not-allowed` / `service-not-allowed`）或权限被拒时自动降级为 `MediaRecorder` 录音 → 上传 `/note-recordings` → 轮询转写结果回填，随后清理临时录音。

> 移动端浏览器普遍限制 Web Speech API，因此手机上的语音输入实际走的是录音转写通道；两条链路都不依赖付费服务。

---

## 离线使用与本地同步

### 离线（`/settings/offline`）

应用可安装为 PWA，断网后仍可阅读与编辑：

- **缓存**：IndexedDB 按账号隔离存储笔记正文、列表快照与元数据；
- **预缓存分包**：关键壳（HTML / 入口 JS / CSS / 图标）在 SW 安装时缓存，惰性页面与编辑器、字体、导出模块在空闲时段预热；
- **写队列**：离线的新建 / 修改 / 删除入队，恢复联网后按时间顺序自动回传；
- **冲突处理**：与云端同时修改时，本地另存为「（冲突副本 时间戳）」新笔记，**不覆盖**远端；删除冲突则跳过并保留本地副本待人工处理；
- 离线队列有批量删除保护与重试上限，Service Worker **刻意不缓存任何 API 响应**以避免跨账号串数据。

### 本机文件夹同步（`/settings/sync`）

基于 File System Access API（Chromium 桌面浏览器），与本机选定文件夹做双向同步：

- 以 `.aidrivenote/sync.json` 记录同步基线，文件内容 SHA-256 与服务端 `updated_at` 三方比对；
- 文件夹树以服务端为权威，远端删除的文件移入 `.aidrivenote/trash/`，本地删除会软删除服务端笔记；
- 同步前可先执行**只读对比**，生成差异报告后再决定是否写入；
- Markdown 文件带 YAML frontmatter（`adn_id` / title / tags / folder，兼容历史 `id`），导图与流程图分别为 `.json` 与 `.drawio`。

### 知识库管理模式

把 AIDriveNote 当作**本地 Markdown 知识库的管理软件**（阅读 / 查询 / 新增）时启用。
典型对象是那种带 `AGENTS.md`、`index.md`、`log.md`、`raw/`、`wiki/`、`templates/` 的纯文件知识库。
设计方案与源码核实记录见 [docs/plans/AIDriveNote-知识库管理模式方案.md](docs/plans/AIDriveNote-知识库管理模式方案.md)。

**启用方式**：设置 → 本地同步 → 同步模式选「知识库管理模式」→ 指定**知识库根文件夹**（笔记树里的一个文件夹），并把本地目录绑定为知识库根目录。

**与通用镜像的语义差异**：

| 维度 | 通用镜像 | 知识库管理模式 |
|---|---|---|
| 身份键 | frontmatter 里的 `adn_id` | **本地文件相对路径**（随 manifest 持久化） |
| 事实源 | 服务端 | **本地文件** |
| 删除本地文件 | 移入 `.aidrivenote/trash/` | **永不删除**（含目录） |
| 覆盖本地文件 | 冲突时另存副本再覆盖 | **仅当本地未改动时**才写回 |
| 双改 | 生成冲突副本 | **本地为准**，远端变更记入报告 |
| 远端标题变化 | 重命名本地文件 | **原地更新**，不重命名 |
| frontmatter | 写入 `adn_id` 等字段 | 不注入 ID；`folder`/`updated_at` 也不写 |
| 未知 frontmatter 键 | 保留 | 保留（`type`/`sources`/`related`/`confidence` 等） |
| 非文本文件 | 全部扫描 | 只处理 `.md`/`.json`/`.drawio`，其余计数跳过 |

**五条硬规则**：

1. 引擎在知识库模式下不调用 `removeEntry`，也不调用 `noteApi.delete`；
2. 只有 `localHash === base.contentHash`（本地未改）时才写回；
3. 保护目录（默认 `raw`、`templates`）只导入，写回动作降级为报告；
4. 执行前先跑一次只读对比并弹确认框，列出计划；
5. 文件被改名/搬走后按**内容指纹**认领，不会重复导入。

**忽略清单**（一行一条，相对知识库根，可在设置页编辑）：

- `/AGENTS.md` —— 首斜杠表示只匹配根目录；
- `archive/2025` —— 含斜杠表示该子树；
- `templates` —— 不含斜杠表示任意层级的同名文件或目录。

内置预设：`AGENTS.md`、`CLAUDE.md`、`MEMORY.md`、`README.md`、`index.md`、`log.md`、`archive`、`templates`。
点开头的项（`.git/`、`.obsidian/`、`.gitkeep`）由扫描层自动跳过，无需写进清单。

**frontmatter 映射**：`title` → 笔记标题，`tags` → 标签，`type` → 标签 `kb:concept`，`topic` → 标签 `topic:产品开发`，
`confidence`/`sources`/`related` → 写入笔记描述（不注入正文，避免与磁盘文件不一致导致同步震荡）。

---

## 导出与邮件

### 导出

单篇导出入口：编辑器「文件 → 导出为…」菜单、命令面板，或导图 / 流程图各自的工具条。

| 笔记类型 | 可导出格式 | 批量原格式 |
|----------|-----------|-----------|
| 富文本 / Markdown | PDF、Word（.docx）、HTML、Markdown | `.md` |
| 思维导图 | PNG、SVG、PDF、XMind、JSON | `.json` |
| 流程图 | PNG、SVG、PDF、XML | `.drawio` |

**全部笔记批量导出**：列表头的导出按钮会把所有笔记按原格式导出到本机目录（`AIDriveNote-export-YYYY-MM-DD`，保留文件夹层级，重名自动编号）；浏览器不支持目录写入时自动回退为 ZIP 下载。

> 导出全部在前端完成（jspdf / docx / html2canvas / jszip），后端不提供导出接口。

### 发送到邮箱

编辑器「文件 → 发送到邮箱…」或列表右键菜单可把当前笔记发送到指定邮箱（`POST /notes/email/send`）。依赖根目录 `.env` 的 `EMAIL_*` 配置（QQ SMTP）；`EMAIL_MOCK=true` 时只记日志不发信，用于本地验证。未配置 `EMAIL_USER` / `EMAIL_PASS` 时前端会提示功能不可用。

同一套 SMTP 配置也用于**注册验证码**邮件的投递。

---

## 账号、权限与集成

### 认证

- 登录 / 刷新令牌（access 30 分钟，refresh 14 天），密码 bcrypt 加密。
- **SSO 单点登录**：对接 AIDriveAll 门户，校验签名与 `iss`；`SSO_AUTO_CREATE_USERS=false` 时仅允许管理员预建的账号登录（公网测试部署的默认值）。`scripts/enable-sso.sh` 可一键开启。
- **API 访问令牌（PAT）**：在 `/settings/tokens` 生成 `adn_` 前缀令牌，服务端只存 SHA-256 摘要，明文仅显示一次，可设置有效期与撤销。令牌权限等同于本人全部权限（唯一限制：不能用令牌管理访问令牌）。

### 自助注册与邮箱验证

`SELF_REGISTRATION_ENABLED`（默认 `true`；compose 生产默认 `false`）控制是否开放自助注册。开放时为**三步验证码流程**（提交邮箱 → 收取验证码 → 完成注册），验证码有效期 `EMAIL_CODE_TTL_MINUTES`、重发冷却 `EMAIL_CODE_SEND_COOLDOWN_SECONDS`、最大错误尝试 `EMAIL_CODE_MAX_VERIFY_ATTEMPTS`（超限作废需重新获取）。关闭时前端隐藏注册入口，账号一律由管理员在 `/settings/users` 创建。

### 角色与管理员

角色分为 `user` 与 `admin`。`ADMIN_EMAIL` 指定的首个注册用户自动成为管理员。管理员可在 `/settings/users` 按关键字 / 角色 / 状态筛选用户，并修改其名称、状态与角色；**删除用户为软删除**（保留笔记数据归属），系统禁止停用或降级自己，也禁止降级最后一名管理员。

### 匿名登录（免注册试用）

登录页提供「匿名使用」入口，无需邮箱密码即可体验完整的笔记与知识工作流。

- **每个匿名会话一个独立账号**：这是隐私硬要求。笔记按 `created_by` 隔离，若所有匿名访客共用一个账号，所有人将互相看到对方的笔记。
- **数据不长期保存**：匿名账号超过 `GUEST_IDLE_TIMEOUT_MINUTES`（默认 120 分钟）无任何请求后，后台定时任务会**物理删除**其笔记、文件夹、标签、AI 会话与附件、**自建的模型/助手/技能**、文档与知识库上传文件乃至账号行。主动点击「退出」则立即清除，无需等待宽限期。
- **可用**：笔记全功能（富文本 / Markdown / 思维导图 / 流程图）、离线缓存、AI 对话与工具调用、AI 生成标题、AI 偏好设置；**文档笔记上传 / 预览 / 抽取知识**；**知识入库、知识收件箱、审核、单篇/批量蒸馏、重跑、体检、统计、知识设置、重建索引、实体页**；**本地同步**；以及**创建和使用自己的** AI 模型 / 助手 / 技能。
- **不可用**：录音转写、访问令牌（PAT）、MCP、用户分享与公开链接、发送到邮箱、语音转写与常用词库设置（后两者是全局配置，匿名写入无法按用户回收）。前端隐藏入口，后端以 `require_not_guest` 拦截。
- **资源可见性**：匿名只能看到「本人创建 + 系统内置只读」资源；系统内置包括 OPENCODE 免费模型、内置技能与系统助手，其他用户创建的模型/助手/技能不可见。
- **成本与容量保护**：文档 + 知识库/知识入库上传合计 100MB；自定义技能最多 10 个；知识蒸馏每日最多 20 次（设置页不能调高）。存储按内容哈希去重统计。
- **匿名登录事件**：管理员可在 `/settings/guest-events` 查看匿名用户的登录信息与会话生命周期（类型、时间、IP、User-Agent、存活时长、笔记数）与汇总统计，并可点击「立即清除超时账号」。事件**仅记录元数据**，绝不包含笔记标题或正文；`guest_events` 表刻意不设 `users` 外键，因此账号被清除后事件仍保留，便于统计与审计。

### AI 模型与助手的归属

模型与助手**归属于创建它们的用户**，彼此隔离：

| 对象 | 可见范围 | 可写范围 |
|------|----------|----------|
| 系统预置模型（`user_id IS NULL`，由种子创建） | 所有用户 | **仅管理员可写**——改动会全站生效 |
| 系统预置助手（`user_id IS NULL`） | 所有用户 | **不可写**——请先克隆或新建 |
| 系统预置 **OPENCODE 公共免费模型** | 所有用户（**含匿名**） | 不可写；走免 Key 匿名通道，不携带任何站点 Key |
| 本人创建的 | 本人 | 本人 |
| 其他用户创建的 | **不可见** | 不可写（返回 404） |

匿名用户的可见范围收紧为「**本人创建 + 系统 OPENCODE 公共免费模型**」：其余系统预置（可能携带站点 Key）与他人的模型一律不可见。若匿名用户没有任何可用模型，AI 对话会明确提示「请先添加模型」——**不会**回退到站点管理员配置的环境变量模型或付费 API Key。

> 早期版本的 `ai_models.user_id` / `ai_assistants.user_id` 是「只写不读」字段，所有查询都不按归属过滤，`LLMRouter` 甚至从全库随机取一行兜底，导致任何用户都可能用上他人的付费 Key。上述隔离口径由 `backend/app/services/ai/ownership.py` 统一提供，回归测试见 `backend/tests/test_ai_ownership.py`。

### 配额与上传限制（公网部署防护）

| 限制 | 变量 | 默认值 |
|------|------|--------|
| 单用户笔记数（含回收站，0 = 不限） | `USER_MAX_NOTES` | 100 |
| 单个上传文件大小（图片资产 / AI 附件） | `USER_MAX_UPLOAD_BYTES` | 2MB |
| 单条录音大小 | `NOTE_MAX_RECORDING_BYTES` | 25MB |
| 匿名用户笔记数 | `GUEST_MAX_NOTES` | 50 |
| 匿名文档 + 知识库/入库总存储 | `GUEST_MAX_STORAGE_BYTES` | 100MB |
| 匿名自定义技能数 | `GUEST_MAX_SKILLS` | 10 |
| 匿名知识蒸馏每日次数 | `GUEST_KNOWLEDGE_DAILY_LIMIT` | 20 |
| 生产接口文档 | `API_DOCS_ENABLED` | compose 中 `false` |

> 知识库/知识入库单文件上限 50MB，文档笔记 25MB，录音 25MB；nginx 各层 `client_max_body_size` 统一为 64m。

### MCP 集成

详见下一节 [MCP 接入](#mcp-接入外部-agent-写入笔记)。

---

## MCP 接入（外部 Agent 写入笔记）

内置 [mcp-server](mcp-server/README.md)，让 Claude Desktop / Cursor / Trae 等外部 Agent 把检索到的文档直接写入笔记，并检索已蒸馏的知识卡。

调用链路：

```
Claude Desktop / Cursor / Trae
        │  stdio（MCP 协议）
        ▼
aidrivenote-mcp          ← 在你本机运行
        │  HTTPS + Bearer 访问令牌
        ▼
AIDriveNote 后端 /api/v1
```

### 第 1 步：获取访问令牌

在笔记应用进入 **设置 → 访问令牌**，点击「新建令牌」，填写名称（如 `Claude Desktop`）并选择有效期，然后复制 `adn_` 开头的明文令牌。

> 令牌等同账号的长期通行证：只粘贴到本机 MCP 配置，不要提交到公开仓库；怀疑泄露时回到同一页面撤销即可。服务端仅保存 SHA-256 摘要，明文只显示这一次。

### 第 2 步：安装 MCP Server

**方式一：uvx 免安装（推荐）**

已安装 [uv](https://docs.astral.sh/uv/) 时无需手动安装，客户端会在启动时自动拉取并运行。国内网络建议先设置镜像：

```bash
export UV_DEFAULT_INDEX=https://pypi.tuna.tsinghua.edu.cn/simple
```

**方式二：pipx 安装**（适合私有仓库 / 离线环境）

```bash
pipx install --pip-args "-i https://pypi.tuna.tsinghua.edu.cn/simple" ./mcp-server
```

**方式三：本地虚拟环境**（开发调试）

```bash
cd mcp-server
uv venv && uv pip install -i https://pypi.tuna.tsinghua.edu.cn/simple -e .
```

**方式四：安装到当前解释器**

```bash
pip install -i https://pypi.tuna.tsinghua.edu.cn/simple -e ./mcp-server
```

安装后可手动执行验证（未配置令牌时会打印中文配置指引）：

```bash
aidrivenote-mcp
```

### 第 3 步：配置客户端

**Claude Desktop** —— 编辑 `~/Library/Application Support/Claude/claude_desktop_config.json`：

```json
{
  "mcpServers": {
    "aidrivenote": {
      "command": "uvx",
      "args": [
        "--from",
        "git+https://github.com/aiignite/AIDriveNote.git@main#subdirectory=mcp-server",
        "aidrivenote-mcp"
      ],
      "env": {
        "AIDRIVENOTE_BASE_URL": "https://www.aiignite.com.cn/note/api/v1",
        "AIDRIVENOTE_API_TOKEN": "adn_替换为你的令牌"
      }
    }
  }
}
```

**Cursor** —— 编辑项目内 `.cursor/mcp.json` 或全局 `~/.cursor/mcp.json`，内容同上。

**用 pipx / 方式四安装后的配置** —— 把 `command` 换成已安装的可执行文件，省去 `args`：

```json
{
  "mcpServers": {
    "aidrivenote": {
      "command": "aidrivenote-mcp",
      "env": {
        "AIDRIVENOTE_BASE_URL": "https://www.aiignite.com.cn/note/api/v1",
        "AIDRIVENOTE_API_TOKEN": "adn_替换为你的令牌"
      }
    }
  }
}
```

**开发调试（免安装，直接跑源码）**：

```json
{
  "mcpServers": {
    "aidrivenote": {
      "command": "uv",
      "args": ["run", "--directory", "/绝对路径/AIDriveNote/mcp-server", "aidrivenote-mcp"],
      "env": {
        "AIDRIVENOTE_API_TOKEN": "adn_替换为你的令牌"
      }
    }
  }
}
```

**连接本地开发的后端**：把地址指向本机服务即可，根路径部署时无需额外配置：

```json
"AIDRIVENOTE_BASE_URL": "http://localhost:3275/api/v1"
```

> 子路径部署（如 `/note/`）时地址须带子路径，且后端 `CORS_ORIGINS` 需包含客户端来源。

### 第 4 步：验证连通性

在 Agent 中让它调用 `list_folders`，能返回文件夹列表即表示地址与令牌配置正确。

也可使用官方 Inspector 逐个调试工具：

```bash
npx -y @modelcontextprotocol/inspector aidrivenote-mcp
```

### 环境变量

| 变量 | 必填 | 默认值 | 说明 |
|------|------|--------|------|
| `AIDRIVENOTE_API_TOKEN` | 是 | — | 设置 → 访问令牌 生成的 `adn_…` 令牌 |
| `AIDRIVENOTE_BASE_URL` | 否 | `https://www.aiignite.com.cn/note/api/v1` | 后端 API 根地址 |
| `AIDRIVENOTE_TIMEOUT` | 否 | `30` | 单次请求超时（秒） |

### 可用工具

| 工具 | 说明 |
|------|------|
| `create_note` | 把文档写入为新笔记；支持指定文件夹、标签、类型（`markdown` / `rich_text`） |
| `ingest_document` | 把文档送入知识收件箱（解析 + 蒸馏，人工审核后落库） |
| `append_to_note` | 向已有笔记末尾追加内容（`markdown` / `rich_text` 类型） |
| `search_notes` | 全文检索，定位要追加的笔记 |
| `search_knowledge` | 检索已审核入库的知识卡（摘要 / 要点 / 关键词 / 来源） |
| `list_folders` | 列出文件夹层级路径，确认归档位置 |
| `list_tags` | 列出已有标签，避免重复创建 |

行为约定：

- 正文一律用 Markdown 传入。`markdown` 类型保留源码；`rich_text` 类型会做行级转换（标题 / 列表 / 待办 / 引用 / 代码块），复杂排版建议用 `markdown`。
- `folder_name` 只做匹配、**不会自动创建文件夹**：找不到或匹配到多个时，会返回可用文件夹列表请 Agent 向你确认，避免误建目录。
- `tags` 中不存在的标签会**自动创建**并挂到笔记上。
- 每次追加都会生成笔记修订记录，可在版本历史中回滚。
- `search_knowledge` 只返回已审核卡片，返回的 `noteId` 可直接在应用内打开对应知识笔记。

### 常见问题

| 现象 | 原因与处理 |
|------|-----------|
| 启动即退出，stderr 提示未配置 `AIDRIVENOTE_API_TOKEN` | 令牌没有写进 MCP 配置的 `env` 段 |
| 提示「令牌无效或已撤销」 | 令牌填错、已被撤销或已过期；到设置页重新生成 |
| 提示「无法连接 …，请检查地址与网络」 | `AIDRIVENOTE_BASE_URL` 写错（含子路径时最常见），或本机网络不可达 |
| 工具列表为空 | 客户端未重启，或 `command` 路径不可用（可先用 `aidrivenote-mcp` 手动执行验证） |
| 追加提示「仅支持 markdown/rich_text」 | 目标笔记是思维导图或流程图，改用 `create_note` 新建 |

---

## API 一览

开发环境文档：http://localhost:3275/docs （生产默认关闭，见 `API_DOCS_ENABLED`）

所有业务接口统一前缀 `/api/v1`：

| 前缀 | 说明 |
|------|------|
| `/auth` | 登录、刷新令牌、当前用户、匿名登录、注册与邮箱验证码 |
| `/users/search` | 分享时搜索用户 |
| `/admin/users` | 管理员用户管理（仅 admin，含软删除） |
| `/admin` | 匿名登录事件与统计、手动清除超时账号（仅 admin） |
| `/notes` | 笔记 CRUD、文件夹、标签、模板、搜索、版本、分享、双链、**加密 / 解锁 / 解密 / 改密**、图片资源 `/notes/assets` |
| `/notes/email` | 发送笔记到邮箱 |
| `/notes/title` | AI 生成 / 派生标题 |
| `/knowledge` | 知识收件箱、知识卡审核 / 重跑、批量蒸馏、知识卡检索、来源追溯、会话设置与体检 |
| `/note-recordings` | 录音上传、列表、详情、转写文本、音频流、重新转写 / AI 整理润色、删除 |
| `/note-asr` | ASR 设置读写、网关连通性测试、常用词库 CRUD |
| `/ai` | 模型 / 助手 / 技能 / 会话 / 附件 / SSE 流式对话（匿名可用，按归属隔离） |
| `/api-tokens` | 访问令牌签发、列表、撤销 |

健康检查：`GET /health` → `{ "status": "ok", "app": "AIDriveNote" }`

---

## 前端路由

| 路径 | 页面 | 说明 |
|------|------|------|
| `/login` | 登录 | 含「匿名使用」入口与防爆破速率保护 |
| `/register` | 注册 | 三步邮箱验证码；`SELF_REGISTRATION_ENABLED=false` 时入口隐藏 |
| `/` → `/today` | 默认入口 | 登录后默认重定向至今日工作台 `/today` |
| `/today` | 今日工作台 | 日 / 周 / 月日志、统一捕获收件处理与跨笔记待办勾选 |
| `/notes` | 笔记工作区 | 文件夹树 + 列表 + 五态编辑器 + Inline AI + AI 侧栏 |
| `/p/:token` | 公开分享页 | 免登录只读浏览已开启公开链接的笔记或原生文档 |
| `/canvas` / `/canvas/:canvasId` | 空间白板 | JSON Canvas 可视化知识白板管理与编排 |
| `/graph` | 知识图谱 | Cytoscape 双链与块引用拓扑可视化、孤儿节点与关联发现 |
| `/spaces` | 协作空间 | 团队共享空间、成员角色管理与空间归属笔记浏览 |
| `/notebooks` | 研究笔记本 | 多源资料聚合问答与 Studio 简报 / FAQ / 思维导图生成 |
| `/agents` | 知识 Agent | 定时 / 事件触发自动化整理 Agent，生成动作经人工确认后执行 |
| `/inbox` | 知识收件箱 | 上传 / 批量蒸馏、知识卡审核与重跑、来源查看；匿名可用 |
| `/settings` | 设置 | 匿名与普通用户默认落到 `models` |
| `/settings/models` | AI 模型 | 匿名可用（自建 + OPENCODE 免费模型） |
| `/settings/assistants` | AI 助手 | 匿名可用（自建 + 系统助手只读） |
| `/settings/skills` | AI 技能 | 匿名可用（自建 + 系统技能只读） |
| `/settings/asr` | 语音转写 | 匿名禁用 |
| `/settings/common-terms` | 专有名词词表 | 匿名禁用 |
| `/settings/sync` | 本机同步 | 匿名可用（配置与目录句柄按用户隔离） |
| `/settings/knowledge` | 知识入库 | 蒸馏开关 / 模型授权 / 日限额；匿名可用（日限额封顶 20） |
| `/settings/mcp` | MCP 工具 | MCP 服务器与调用审计（`stdio` 默认仅管理员可配置）；匿名禁用 |
| `/settings/offline` | 离线缓存 | 匿名可用（重型渲染/导出包按需缓存，不挤占空闲预热带宽） |
| `/settings/tokens` | 访问令牌 | 支持 `read` / `read,write` 作用域控制；匿名禁用 |
| `/settings/users` | 用户管理 | 仅管理员 |
| `/settings/guest-events` | 匿名登录事件 | 仅管理员 |

旧路径 `/settings/ai/*` 与 `/admin/users` 会重定向到新地址。

---

## 部署

### Docker Compose

`docker-compose.prod.yml` 定义 4 个服务：

| 服务 | 端口 | 说明 |
|------|------|------|
| frontend | `3270:80` | nginx 托管构建产物，对外入口 |
| backend | `127.0.0.1:3275` | FastAPI，仅本机，不对外暴露 |
| postgres | 内部 | `pgvector/pgvector:pg16`（RAG v2 需要），数据卷 `postgres_data` |
| asr_gateway | `127.0.0.1:8091` | 语音转写网关（默认 CPU `small + int8`，`mem_limit 1536m`、`cpus 1.5`） |

```bash
# 1. 配置根目录 .env（参考 backend/.env.example，额外需要 POSTGRES_PASSWORD）
cp backend/.env.example .env

# 2. 构建并启动
docker compose -f docker-compose.prod.yml up -d --build

# 3. 数据库迁移
docker compose -f docker-compose.prod.yml exec backend alembic upgrade head
```

也可省略 compose 中的 postgres 服务，将 `DATABASE_URL` 指向外置 PostgreSQL。

> 前端镜像构建需要 `NODE_OPTIONS=--max-old-space-size=3072`（已写入 `frontend/Dockerfile`），否则在 4GB 内存以下的小机上 `vite build` 会堆溢出。

### 服务器端脚本

```bash
./deploy.sh                # 服务器 ~/AIDriveNote 目录执行
./scripts/deploy-remote.sh # 本地一键 rsync + 远程部署（发布前校验 .env 漂移）
./scripts/backup-remote.sh # 备份数据库、上传文件、nginx 配置与证书
```

`backup-remote.sh` 备份 5 类产物：数据库转储、上传目录归档、服务器 `.env`、compose 文件、nginx 与 Let's Encrypt 配置，并在本地校验完整性、输出恢复顺序。

### nginx 与子路径部署

前端容器内 nginx 按 `NGINX_SUBPATH` 构建参数在根路径与 `/note/` 子路径两套配置间二选一；`deploy/nginx/aiignite-note.conf` 提供域名入口（TLS、安全响应头、SSE 长连接配置）。`scripts/setup-note-domain.sh` 可一键安装该站点配置。

### 数据库迁移

`backend/alembic/versions/` 目前 **32 个**迁移（`001`–`032`）：初始表 → AI 平台 → 模型扩展字段 → 用户角色 → 技能扩展与笔记向量 → AI 附件 → 笔记性能索引 → 访问令牌 → 录音 → P0 可靠性（修订置位/序号、`note_type` 约束、中文检索扩展）→ 笔记加密 → 邮箱验证码 → 匿名用户 → 匿名事件 → RAG v2 → MCP 客户端 → 知识库资产 → 公开链接 → 令牌范围 → MCP stdio → 知识入库 → RAG 块元数据 → 知识 P2 → 蒸馏模型 → 文档笔记 → 文件夹系统标记 → 技能归属 → 录音 ASR 增强管线 → 智能笔记底座（块引用/白板/笔记本/Agent/捕获）→ MCP 工具注解 → 实时协作与协作空间 → 白板多画布管理。

---

## 配置项

### 必填

| 变量 | 说明 |
|------|------|
| `DATABASE_URL` | 异步连接串（`postgresql+asyncpg://…`） |
| `DATABASE_URL_SYNC` | 同步连接串，供 Alembic 使用 |
| `SECRET_KEY` | JWT 与加密密钥，长度 ≥ 32 |
| `POSTGRES_PASSWORD` | 仅 compose 模式需要 |
| `NOTE_ASR_REMOTE_API_KEY` | 仅 compose 模式需要（backend 与 asr_gateway 共用） |

### 应用与安全

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `ADMIN_EMAIL` | — | 首个管理员邮箱 |
| `ACCESS_TOKEN_EXPIRE_MINUTES` / `REFRESH_TOKEN_EXPIRE_DAYS` | 30 / 14 | 令牌有效期 |
| `CORS_ORIGINS` | `http://localhost:3270` | 允许来源，逗号分隔 |
| `API_DOCS_ENABLED` | `true`（compose 为 `false`） | 是否开放 `/docs` |
| `SELF_REGISTRATION_ENABLED` | `true`（compose 为 `false`） | 是否开放自助注册 |
| `USER_MAX_NOTES` | 100 | 单用户笔记数上限，0 = 不限 |
| `USER_MAX_UPLOAD_BYTES` | 2097152 | 单文件上传上限（2MB） |
| `MCP_STDIO_ADMIN_ONLY` | `true` | 仅允许管理员创建/修改服务端 `stdio` MCP 子进程（生产 compose 默认清空 `MCP_STDIO_ALLOWED_COMMANDS`） |
| `AUTH_GUEST_RATE_LIMIT_PER_HOUR` | 20 | 单 IP 每小时匿名账号创建上限 |
| `AUTH_LOGIN_MAX_FAILURES` / `AUTH_LOGIN_LOCKOUT_SECONDS` | 8 / 60 | 登录连续失败锁定阈值与冷却秒数 |
| `EMAIL_MAX_RECIPIENTS` / `EMAIL_DAILY_LIMIT_PER_USER` | 5 / 20 | 笔记邮件单次收件人上限与单用户 24 小时发送上限 |
| `SSO_ENABLED` / `SSO_SECRET_KEY` / `SSO_ISSUER` / `SSO_COOKIE_NAME` | `false` / — / `aidriveall` / `aidrive_token` | 门户单点登录 |
| `SSO_AUTO_CREATE_USERS` | `true`（compose 为 `false`） | SSO 首次登录是否自动建号 |

### 匿名登录

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `GUEST_LOGIN_ENABLED` | `true` | 是否开放匿名登录 |
| `GUEST_IDLE_TIMEOUT_MINUTES` | 120 | 离线宽限期，超时即物理清除 |
| `GUEST_PURGE_INTERVAL_SECONDS` | 300 | 清除任务扫描间隔（兼作心跳节流） |
| `GUEST_MAX_NOTES` | 50 | 匿名用户笔记配额 |
| `GUEST_MAX_STORAGE_BYTES` | 104857600 | 匿名文档 + KB/入库总存储（100MB） |
| `GUEST_MAX_SKILLS` | 10 | 匿名自定义技能数 |
| `GUEST_KNOWLEDGE_DAILY_LIMIT` | 20 | 匿名知识蒸馏每日上限 |
| `GUEST_EVENTS_ENABLED` | `true` | 是否记录匿名登录事件 |

### 笔记与 AI

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `NOTE_REVISION_KEEP` | 50 | 每篇笔记保留的修订条数（置位快照不参与淘汰） |
| `NOTE_AI_MODEL` | 空 | 语音整理 / 润色默认模型；留空走模型解析链 |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | `http://localhost:11434` / `qwen2.5` | 默认模型服务 |
| `AI_PROVIDER` | `ollama` | 默认供应商 |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `MINIMAX_API_KEY` | — | 云端模型兜底密钥 |
| `AI_WEB_SEARCH_ENABLED` / `_TIMEOUT` / `_MAX_RESULTS` | `false` / 10 / 5 | AI 联网搜索（免 Key 网页抓取） |

### 知识入库与向量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `EMBEDDING_PROVIDER` | `ollama` | `ollama` / `openai`（任意兼容 `/embeddings`）/ `minimax` |
| `EMBEDDING_MODEL_REF` | 空 | 复用「模型管理」中的模型名取 endpoint 与 Key；显式 `EMBEDDING_*` 优先 |
| `EMBEDDING_MODEL` | 空 | 向量模型名；ollama 留空时用 `OLLAMA_EMBED_MODEL`（默认 `nomic-embed-text`） |
| `EMBEDDING_BASE_URL` / `EMBEDDING_API_KEY` | 空 | 直接指定向量服务地址与密钥 |
| `EMBEDDING_DIM` | 768 | 向量维度；换模型必须同步重建索引 |
| `RAG_V2_ENABLED` | `true` | 关闭则固定走 v1 整篇向量 |
| `KNOWLEDGE_INGEST_ENABLED` | `true` | 知识入库总开关（上传文档 / 知识库笔记自动入库） |
| `KNOWLEDGE_DISTILL_ENABLED` | `true` | 用户默认的蒸馏开关 |
| `KNOWLEDGE_DISTILL_MODEL` | 空 | 默认蒸馏模型引用，留空走模型解析链 |
| `KNOWLEDGE_DISTILL_ALLOW_EXTERNAL` | `false` | 是否允许把内容发送到商用模型 |
| `KNOWLEDGE_DISTILL_REDACT` | `true` | 出站前脱敏邮箱 / 手机号 |
| `KNOWLEDGE_DISTILL_DAILY_LIMIT` | 100 | 每用户每日蒸馏次数，0 = 不限 |
| `KNOWLEDGE_DISTILL_MAX_INPUT_CHARS` | 12000 | 送入模型原文上限（头 8k + 均分采样） |
| `KNOWLEDGE_DISTILL_MAX_TOKENS` | 8192 | 蒸馏输出预算（推理模型需留足思考空间） |
| `KNOWLEDGE_DISTILL_TIMEOUT` | 180 | 单次蒸馏超时（秒） |
| `KNOWLEDGE_MAX_CARDS` | 3 | 单个源文档最多生成的卡片数 |
| `KNOWLEDGE_MERGE_THRESHOLD` | 0.82 | 合并建议阈值（默认动作仍是新建） |

### 录音与转写

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `NOTE_ASR_MODE` | `remote` | `remote` 或 `local` |
| `NOTE_ASR_REMOTE_URL` / `_API_KEY` / `_TIMEOUT` | 空 / 空 / 3600 | 远程转写网关 |
| `NOTE_ASR_FALLBACK_LOCAL` | `false` | 远程失败是否降级本机 |
| `NOTE_WHISPER_MODEL` / `_LANGUAGE` / `_DEVICE` / `_COMPUTE_TYPE` | `medium` / `zh` / `cpu` / `int8`（compose 模型为 `small`） | 本地转写 |
| `NOTE_WHISPER_MAX_CONCURRENT` | 1 | 并发转写上限（串行避免 CPU 峰值） |
| `NOTE_MAX_RECORDING_BYTES` | 26214400 | 单条录音上限（25MB） |
| `NOTE_ENABLE_SPEAKER_DIARIZATION` | `false` | 说话人分离 |
| `NOTE_SPLIT_SILENCE_DB` / `_DURATION` / `NOTE_SPLIT_MAX_SEGMENT_SECONDS` / `NOTE_SPLIT_MIN_SEGMENT_SECONDS` | -40 / 0.5 / 60 / 3.0 | 静音切分参数 |
| `NOTE_MERGE_MIN_PARAGRAPH_CHARS` / `_MAX_PARAGRAPH_CHARS` / `_SOFT_PAUSE_SECONDS` / `_HARD_PAUSE_SECONDS` | 80 / 400 / 3.0 / 4.0 | 段落合并规则 |
| `ASR_MODEL` / `ASR_DEVICE` / `ASR_COMPUTE_TYPE` / `ASR_PRELOAD` / `ASR_MEM_LIMIT` / `ASR_CPUS` | `small` / `cpu` / `int8` / 1 / 1536m / 1.5 | asr_gateway 侧 |

### 邮件

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `EMAIL_HOST` / `EMAIL_PORT` | `smtp.qq.com` / 465 | SMTP 服务 |
| `EMAIL_USER` / `EMAIL_PASS` / `EMAIL_FROM` | 空 | 留空则「发送到邮箱」与验证码邮件不可用 |
| `EMAIL_USE_SSL` | `true` | 465 走隐式 SSL，否则按 starttls |
| `EMAIL_MOCK` | `true` | 只记日志不发信，用于本地验证 |
| `EMAIL_CODE_TTL_MINUTES` / `_LENGTH` / `_SEND_COOLDOWN_SECONDS` / `_MAX_VERIFY_ATTEMPTS` | 10 / 6 / 60 / 5 | 注册验证码策略 |

### 前端构建

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `VITE_BASE_PATH` / `VITE_API_URL` / `NGINX_SUBPATH` | `/` / `/api/v1` / `0` | 子路径部署 |

---

## 项目结构

```
AIDriveNote/
├── backend/                  FastAPI + SQLAlchemy + Alembic
│   ├── app/
│   │   ├── routers/          auth、api_tokens、users、admin/{users,guest_events}、
│   │   │                     note/{note,email,title,recordings,asr}、ai、knowledge
│   │   ├── services/         note（含加密、资源、检索、增强）、AI 平台与供应商、录音转写、
│   │   │                     knowledge（入库 / 蒸馏 / 编译 / 卡片检索）
│   │   ├── models/           用户、笔记、AI、知识库、录音、匿名事件数据模型
│   │   └── ai_tools/         18 个 AI 工具（note_tools 16 + knowledge_tools 1 + web_tools 1）
│   └── alembic/versions/     27 次迁移
├── frontend/                 React 19 + Vite + 四种编辑器
│   ├── src/pages/            笔记页、知识收件箱、登录、注册、settings/ 12 个设置页
│   ├── src/components/       笔记组件、AI 组件、录音组件、通用组件
│   ├── src/services/         API 客户端、离线缓存与队列、本机同步、解锁票据
│   ├── src/hooks/            语音输入、取图拍照、移动端判定、持久化状态
│   └── public/sw.js          Service Worker（离线与分包预缓存）
├── asr_gateway/              独立语音转写网关（GPU 可选）
├── mcp-server/               MCP Server（stdio，外部 Agent 集成）
├── nginx/、deploy/nginx/     nginx 站点配置
├── scripts/                  部署、备份、SSO、域名脚本
├── docs/plans/               设计方案与实施记录
├── start.sh                  本地一键启动
└── deploy.sh                 生产部署脚本
```

---

## 测试

```bash
cd backend  && pytest --asyncio-mode=auto      # 316 个用例
cd frontend && npm run type-check
cd frontend && npm run build                   # tsc + vite build + gzip
```

后端测试基于内存 SQLite 运行，覆盖认证、管理员、笔记接口、双链解析、加密锁定、中文检索策略、修订治理、图片资产、录音与 ASR 设置、AI 平台、AI 供应商、会话历史、工具注册表、技能路由、匿名登录、附件抽取、文档笔记上传、知识入库 / 蒸馏流水线、向量服务与 RAG 索引。

---

## 更新日志

### 2026-11-01

- **匿名体验补齐**：匿名账号开放文档笔记上传/预览/抽取知识、知识入库 / 收件箱 / 审核 / 蒸馏 / 体检 / 统计 / 知识设置、本地同步，以及 AI 技能自定义；录音转写、邮件、PAT、MCP、用户分享与公开链接仍为登录专属。
- **匿名资源与成本隔离**：技能与页面绑定增加 `user_id`（`027_skill_ownership`），匿名只可见「本人创建 + 系统内置只读」；文档 + KB/入库总存储 100MB、技能最多 10 个、知识蒸馏每日 20 次；LLM 调用补齐 `is_guest`，匿名不会回退到站点付费模型。
- **数据生命周期**：匿名闲置清除从 30 分钟延长到 120 分钟；清除任务补上知识库/知识入库磁盘原件、ingest 临时文件、知识卡/来源关系、自定义技能与 RAG job。
- **前端**：新增匿名横幅（到期与配额提示）、登录页能力说明、设置侧栏匿名说明；邮箱/分享入口对匿名隐藏；AI 语音仅保留浏览器实时识别；知识日限额对匿名封顶；无模型时显示「去设置添加」。
- **部署**：nginx 各层上传上限 26m → 64m，支持 50MB 知识库/知识入库文件；本地同步配置与目录句柄按用户隔离；rsync 排除运行日志与上传目录。

### 2026-10-31

- **向量服务可配置**：新增 `EMBEDDING_PROVIDER` / `EMBEDDING_MODEL_REF` / `EMBEDDING_MODEL` / `EMBEDDING_DIM`，可复用「模型管理」中的 endpoint 与 Key（密钥只存一份），支持 Ollama 与任意 OpenAI 兼容 `/embeddings` 服务（含 MiniMax）；查询侧区分 `query` / `db` 语义。
- **批量嵌入与索引健壮性**：分块索引按批（16 块）生成向量，429 自动退避重试；索引记录实际向量模型名；无归属笔记不进入检索；v2 可用时重建脚本不再重复生成 v1 向量；生产 PostgreSQL 镜像换成 `pgvector/pgvector:pg16`，维度超过 2000 时自动跳过 HNSW。
- **知识入库闭环**：上传文档笔记与 `kb:` 知识库笔记可直接送入蒸馏；新增 `POST /knowledge/distill/notes`（批量、幂等）、`GET /knowledge/search`（知识卡检索）、`GET /knowledge/notes/{id}/sources`（来源追溯）与「用模型重跑」；失败文档重新提交视为重试，worker 启动时回收残留 `running` 任务。
- **蒸馏预算修复**：`KNOWLEDGE_DISTILL_MAX_TOKENS`（默认 8192）与 `KNOWLEDGE_DISTILL_TIMEOUT`（默认 180s）改为可配置，避免推理模型思考耗尽 token 导致正文为空、卡片降级为规则抽取。
- **AI / MCP 检索知识卡**：笔记助手默认挂载 `search_knowledge` 工具；MCP Server 新增同名工具，并可经 `ingest_document` 把文档送入知识收件箱。
- **管理员可维护系统预置模型**：系统模型（`user_id IS NULL`）对普通用户仍只读，管理员可编辑 / 删除；模型改名会同步助手与用户默认模型引用，避免静默回退。
- **前端**：知识收件箱新增「上传并蒸馏」「蒸馏已有笔记」「用模型重跑」；文档笔记工具栏与命令面板支持「抽取知识」；引用芯片展示知识类型与来源类型；导入文档时提示自动入库。

### 2026-10-26

- **知识库管理模式（本地同步第二方向）**：在笔记树中指定一个「知识库根文件夹」，把本地 Markdown 知识库目录挂载给它，即可把 AIDriveNote 当作该知识库的管理软件（阅读 / 查询 / 新增）。
  - 新增 `SyncDirection = 'two-way' | 'kb'`，默认 `two-way`，**不开模式零行为变化**；
  - **本地文件永不被删**：知识库模式下引擎不再调用 `moveToTrash` / `noteApi.delete`；本地目录也不会被移入回收站；
  - **本地文件永不被覆盖**：只有「本地未改动」（`localHash === base.contentHash`）时才写回；双改时以本地为准，远端变更记入报告，不生成冲突副本；
  - **身份键改为路径**：不再依赖 frontmatter 里的笔记 ID；文件被改名/搬走后按内容指纹认领，不重复导入；远端标题变化不重命名本地文件；
  - **忽略清单 + 保护目录**：支持 `/根锚定`、`子/路径`、`同名任意层级` 三种写法；保护目录（默认 `raw`、`templates`）只导入，写回降级为报告；
  - **frontmatter 保真（修复两处数据丢失）**：`parseFrontmatter` 改为保序解析，未知键不再被丢弃；写回时保留已存在文件的未知键、注释与顺序 —— 知识页的 `type` / `sources` / `related` / `confidence` 不再被抹掉；
  - **命名空间隔离**：`id` 改为 `adn_id`（读取兼容历史 `id`），避免撞上外部工具的裸 `id`；
  - 报告新增 `imported` / `missingLocal` / `unlinkedLocal` / `blockedByProtection` / `skippedRemoteChanges` / `skippedUnsupported` 六项计数；
  - 设置页新增同步模式选择、知识库根文件夹选择、忽略清单与保护目录编辑；笔记树对知识库根文件夹显示 `Database` 徽标。
  - 设计方案与验收标准见 [docs/plans/AIDriveNote-知识库管理模式方案.md](docs/plans/AIDriveNote-知识库管理模式方案.md)。

### 2026-10-13

- **OpenCode Zen 免 Key 公共模型通道**：新增 `OPENCODE` provider——固定 `Bearer public` 免 API Key、OpenCode CLI 同形请求头、free-lane 请求形状自动补齐（`bash`/`read` 占位工具 + `tool_choice: none`）、会话 id 确定性规范化（`ses_<12hex><14base62>`）、429 静默退避重试。系统种子内置 5 个免费公共模型（ling-3.1-flash / mimo-v2.6-flash / step-5-preview / nemotron-3.5-lightning / space-bunny），全站用户开箱可用；设置页可按免费名单自行追加，步骤见「模型管理」。
- **匿名用户可见口径调整**：由「仅本人创建」放宽为「本人创建 + 系统 OPENCODE 公共免费模型」；付费系统种子对其仍不可见、不可用，不泄露站点 Key。
- **连通性测试修复**：`POST /ai/models/{id}/test-connection` 由「可写」口径（仅本人创建）改为「可见」口径（本人 + 系统种子），修复系统公共模型对所有人返回 404 的问题；他人私有模型仍不可探测。
- 测试：新增 `test_ai_ownership.py`（归属与可见口径回归）与 `test_opencode_provider.py`（free-lane 形状 / 会话 id 规范化 / Key 解析），后端用例 187 → 214。

### 2026-10-12

- **匿名免注册试用**：每个匿名会话独立账号，超过宽限期自动物理清除（笔记、附件、自建模型 / 助手、账号行），主动退出立即清除；管理员可在 `/settings/guest-events` 查看匿名登录事件与统计，匿名登录支持整体开关。
- **公网部署加固**：自助注册默认关闭（可选开启三步验证码流程）、单用户笔记配额与 2MB 上传上限、生产关闭 `/docs` 接口文档、部署文档剥离真实服务器 IP。

---

## 路线图

- 知识图谱 UI
- 编辑器内 Slash 唤起 AI
- 块级双链、画布视图与协作编辑（CRDT）

设计方案与实施记录见 [docs/plans/](docs/plans/README.md)。