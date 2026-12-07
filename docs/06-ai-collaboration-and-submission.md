# 06 AI 协作、文档 Skill 与提交

## 1. 研发与产品 Agent 分开

研发工具（Codex、Claude Code、Gemini、Cursor、Open Design、OpenClaw、Hermes、Pi Agent 等按实际使用）负责设计、编码、review、测试、视觉打磨和文档同步。产品运行时 Architect、Builder、Visual Critic、Repairer 由 Worker 真实调用模型。记录研发工具的贡献不能替代产品内 Agent 协作证据。

### 分工

| 工作包 | 范围 | 合并门槛 |
|---|---|---|
| Web | Auth/Home/Create 聊天与 SSE/Play 及诊断 | 实际 API、真实事件和错误态；响应式、可操作 |
| API + DB | 用户、资产、消息、Job、发布、SSE、Runtime 路由 | 权限、事务、发布与历史版本测试 |
| Harness + Verifier | Responses、角色工具、迭代、截图/Critic/Repairer | 真实模型、错误反馈、不可变产物、无后端 JS 执行 |
| Runtime + 集成 | SDK、S3、Compose、fixtures、E2E | 远端加载、冷启动、隔离、三示例、证据 |

共享契约、DB migration、Compose 由一个集成人负责合并。不同 Agent 尽量编辑不相交路径；接口变更先同步 `packages/contracts` 和 schema，再同步各调用方。人工主要审核产品方向、架构、安全边界和演示真实性，不逐行决定实现。

## 2. 可直接发给编码 Agent 的分阶段 Prompt

### H0–H6：基础与远端 Play

> 阅读 AGENTS.md、docs/01、03、04、05 及 packages/contracts。实现 workspace、六服务骨架、PG/RustFS、API 幂等 init、Auth、Home、Runtime 第二监听器与 SDK。先跑题面授权 Responses 文本/Vision/原生 tool probe，记录脱敏结果。参照 examples/reference-game.js 写真实 fixture，经对象存储、DB、独立 origin iframe 动态加载；不要在 React 内硬编码游戏。完成后跑 typecheck/test/build、真实 Network 和人工试玩，报告可复现命令、输出、失败项与 commit。

### H6–H13：真实 Create 与视觉自愈

> 阅读 docs/02、03、04。实现图片+文本/规则文档上传、持久 ChatMessage/Job/Version、单 Worker 队列、SSE 断线补读、Architect+Builder+独立 HTTP Verifier+Visual Critic+Repairer。使用实际 Responses API 和工具结果；Builder 使用 SDK 及参考游戏质量示例，禁止模板换皮或后端执行 JS。真实创建、验证、上传、预览、发布一个可玩游戏，记录两帧截图、错误/修复 diff 和 DB/S3 证据。不得为隐藏失败自动放松硬门禁。

### H13–H23：迭代、产品体验与验收

> 实现对话式基于 baseVersion 实际代码编辑、版本切换/任务历史、不可变发布 CAS；导出真实 Create 产物作为第 3 个 seed，确保冷启动不调用模型。完善 Play 预取/缓存/遥测抽屉；做 12 项验收和明确标注的故障注入。并行准备一个 OAuth provider 的真实回调和受限云端部署（需实际凭证）。Review 权限、非法上传、取消/超时、远端资源错误。提交实际测试证据；禁止伪造成功或部署 URL。

### H23–H28：复核与提交

> 进入冻结，只修阻断项。调用 sync-docs 同步实际 Schema/路由/Compose/contracts、记录 Skill 调用。用 clean-volume 启动验证三示例；收集脱敏 DB/日志/Network/截图，填写 templates 下协作和提交清单。按 docs/05 录不超过五分钟真实演示。总结已完成、未完成、Mock、真实失败与一周计划，所有成功结论附实证。

## 3. 文档自动同步 Skill

仓库内置 `.agents/skills/sync-docs/SKILL.md`（当前 Codex 仓库级发现目录），并保留题面要求的 `.codex/skills/sync-docs/SKILL.md` 兼容副本，内容完全一致。它从实际 `packages/db`、API 注册路由、Compose、contracts、SDK/Worker/Verifier、测试和 git diff 提取事实，更新六篇 docs 和 README，不重新生成一份重复大合订本。

运行方式：在编码 Agent 中明确要求「使用 sync-docs Skill，扫描本次变更并同步 docs」，或直接引用 `SKILL.md`。真实执行后保留 prompt、修改文件、验证结果和 commit；未实际运行不能填成功。项目代码尚不存在的章节只作为计划，不根据文档推断已经实现。

## 4. AI 协作日志与人工 Review

本地交付的研发协作、真实模型请求和测试索引见 [AI 协作记录](evidence/ai-collaboration-log.md) 与 [本地验收记录](evidence/local-validation.md)。本地演示视频保存在仓库证据目录。

每一阶段记录工具/模型、任务、真实 prompt 或路径、实际代码文件与测试、AI 生成/人工修改的贡献描述、commit 和阻塞。比例是有口径的估算（例如按功能工作包/代码改动与 review 记录），不要用虚构精确百分比。优先审查：

- 需求：真实多模态、对话迭代、用户发布、三示例来源、SSE 与修复轨迹。
- 架构：无后端生成 JS 执行，Verifier 与业务凭证隔离，Runtime 不暴露业务接口，单 Worker 无重叠副本。
- 证据：真实模型/工具请求，artifact hash、版本与任务一致，测试日志与代码对应；严禁假成功、隐藏 Mock 或模拟计时。
- 人工：真正试玩不同游戏、基于已发布版本完成一次迭代，检查视觉和控制；记录人工修复的原因与文件。

## 5. 最终提交材料

- GitHub 仓库 URL、最终 commit、至少三次有意义历史；可访问源码，不含 `.env`、真实 API key、数据库密码、Session/预览 token。
- Demo 地址（实际部署才填写）、本地启动命令、README、.env.example、六篇系统设计文档、SDK/contracts、Skill；Google/GitHub 设计及实接结果。
- 三个已发布游戏 ID、来源标签和至少一份真实 Create 的导出证据；一次多轮迭代和实际自动修复证据。
- ≤5 分钟视频 URL/实际时长；前后端日志、DB、RustFS、Play Network 及诊断抽屉。
- 已完成/未完成/Mock 与已知限制、真实测试结果、研发 AI 工具/prompt/贡献估算方法、人工 review/fix、未来一周计划。

证据建议放 `docs/evidence/<run_id>/`：`summary.md`、`commands.txt`、`agent-events.jsonl`、`verification.json`、`generation-provenance.json`、`database-snapshot.json`、`object-list.json`、`network.har`、`screenshots/`。按 run_id 关联任务、版本、代码 commit 和模型，过滤 Authorization、Cookie、预览 URL token、模型密钥和隐私内容。保存真实输出，不填模拟数据。使用 `templates/ai-collaboration-log.md` 与 `templates/submission.md`。

## 6. 再给一周

优先依据实际失败报告提高生成质量与视觉 Critic 可靠性；扩展更多玩法/素材（短视频、固定引擎）、安全回归与隔离；补第二 OAuth、错误恢复/成本观测、缓存与稳定性；若真实负载需要，再实现分布式队列、独立 IAM 与更强执行沙箱。以可测结果决定是否扩展，而非先建通用平台。

参考：[Codex 仓库级 Skills 目录](https://developers.openai.com/api/reference/cli)、[OpenAI 使用 Skills 维护开源项目](https://developers.openai.com/blog/skills-agents-sdk)。
