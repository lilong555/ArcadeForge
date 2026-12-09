# ArcadeForge 最终提交说明

ArcadeForge 提供对话式 Web 游戏创作、真实 Agent 协作、独立浏览器检查与修复、草稿试玩、显式发布和多轮版本迭代。云端运行六个应用服务与 Caddy，玩家可以直接试玩，创作采用账户许可。

## 交付链接

- [在线 Demo](https://arcade.liyinlong.me/) · [交付与视频入口](https://arcade.liyinlong.me/delivery/)
- [公开源码仓库](https://github.com/lilong555/ArcadeForge) · [固定交付版本 delivery-v2](https://github.com/lilong555/ArcadeForge/tree/delivery-v2)
- [完整演示 MP4](https://arcade.liyinlong.me/delivery/arcadeforge-demo.mp4)：230.04 秒（3 分 50.04 秒），含中文章节字幕与实际录屏倍速标记。
- [最终 commit 与视频摘要](https://arcade.liyinlong.me/delivery/release.json)；应用源码冷启动验证提交为 `ff31622ff1c8a25ef717888fae77cfd0b7e41253`。`git rev-parse delivery-v2` 可解析固定交付版本的完整 commit。
- [README](../README.md) · [.env.example](../.env.example) · [六篇系统文档](../docs/01-product-and-architecture.md) · [sync-docs Skill](../.agents/skills/sync-docs/SKILL.md)

主站为 `https://arcade.liyinlong.me`，独立游戏 Runtime 为 `https://games.liyinlong.me`。访客可匿名试玩；GitHub OAuth 已接通，交付方的 GitHub 账户已获创作许可。评审需要生成游戏时，由交付方单独提供创作者账户，或将已登录评审账户的验证邮箱加入 `CREATE_ALLOWED_EMAILS`。普通注册账户保持试玩权限，创作凭据单独交付。

## 本地复现

需要 Linux/WSL2、Docker Engine、Compose v2，以及支持 Chromium 非特权用户命名空间的环境。模型使用授权的 Responses API；默认模型 `gpt-6.2-sol`。

```bash
git clone https://github.com/lilong555/ArcadeForge.git
cd ArcadeForge
git checkout delivery-v2
cp .env.example .env
chmod 600 .env
# 按 .env.example 配置独立数据库、对象存储、签名密钥与模型访问参数。
docker compose up --build -d --wait
```

主站 `http://localhost:3000`，Runtime `http://127.0.0.1:4100`。首次启动完成四条数据库迁移、建桶与三示例导入；模型调用数为零。`docker compose down` 保留数据卷。开发检查需要 Node.js 22.15+、Corepack 与 pnpm 10.34.9。

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install --with-deps --only-shell chromium
pnpm test:e2e
pnpm test:verifier
docker compose exec -T api pnpm test:integration
```

[清洁检出与重启记录](../docs/evidence/final-submission/cold-start.json) · [最终检查命令及输出](../docs/evidence/final-submission/checks.json) · [云端复核](../docs/evidence/final-submission/public-access.json)

## A01–A12 验收

| ID | 真实结果 | 证据 |
|---|---|---|
| A01 | 邮箱注册、登录、刷新、退出及越权拒绝通过；GitHub 真实授权登录成功，身份与会话已核验；Google 接入实现保留。 | [OAuth](../docs/evidence/delivery/oauth.json)、[浏览器回归](../docs/evidence/delivery/e2e.txt) |
| A02 | 三个种子游戏由 API、数据库与 RustFS 提供，来源为 2 fixture + 1 imported_live；云端额外公开《星晶信使》。 | [游戏 ID、来源与 hash](../docs/evidence/delivery/seed-games.json) |
| A03 | PNG/JPEG/WebP/md/txt/json 六格式实际上传和读回；WebP＋TXT＋JSON 进入真实生成并绑定游戏贴图；非法文件拒绝已有实证。 | [格式覆盖](../docs/evidence/delivery/formats.json)、[生成清单](../docs/evidence/delivery/create-manifest.json) |
| A04 | 主创、Architect、Builder、Visual Critic 均实际调用模型；真实产物、请求次数、usage 与交接事件可查。 | [真实任务](../docs/evidence/delivery/create-validation.json)、[事件](../docs/evidence/delivery/create-events.jsonl) |
| A05 | 实时 SSE、持久化恢复、事件去重与协作回放通过；录屏使用同一真实任务的事件。 | [恢复对账](../docs/evidence/local-demo/capture.json)、[分工协作](../docs/evidence/film-team/validation.json)、[本次线上任务](../docs/evidence/final-submission/live.json) |
| A06 | 硬门禁、两张截图、视觉审查、Repairer 修改与复验有实际记录；故障注入单独标注。 | [修复 diff](../docs/evidence/fault-injection/repair.diff)、[真实错误修复](../docs/evidence/gameplay/validation.json) |
| A07 | 云端以已发布 v1 为基础修改船身配色生成 v2，实际代码变化、版本切换和旧版摘要一致均通过；历史分支保留。 | [云端迭代](../docs/evidence/delivery/iterate-validation.json)、[源码 diff](../docs/evidence/delivery/iteration.diff)、[分支](../docs/evidence/history/validation.json) |
| A08 | 完整上传后预览、显式发布、重复发布幂等通过；v2 草稿期间公开指针保持 v1；陈旧发布与半包访问拒绝有记录。 | [发布](../docs/evidence/delivery/create-validation.json)、[断流](../docs/evidence/local-demo/storage-upload-failure.json) |
| A09 | 远端 JS、图片及清单实际加载；草稿、重开、匿名公开试玩均获胜；《月壤温室》连续三局并获用户确认。 | [云端试玩](../docs/evidence/delivery/terminal-restart.json)、[人工反馈](../docs/evidence/delivery/manual-review.json) |
| A10 | 独立 Runtime、iframe sandbox、CSP、内部 Verifier、越权、取消与 Worker 恢复通过；受限账户创作。 | [云端访问](../docs/evidence/cloud/access.json)、[恢复](../docs/evidence/local-demo/worker-recovery.json) |
| A11 | 版本缓存、预加载、诊断抽屉及前后端事件可查；三款游戏各三对冷/热加载，共 18 样本。 | [计时原始值](../docs/evidence/delivery/performance.json) |
| A12 | 公开仓库、有意义提交、清洁检出构建、迁移/桶/三示例、重启幂等、文档 Skill、完整视频与提交材料齐备。 | [冷启动](../docs/evidence/final-submission/cold-start.json)、[视频剪辑清单](../docs/evidence/delivery/video.json)、[协作记录](../docs/evidence/ai-collaboration-log.md) |

自动化结果为 22 项单测、17 项浏览器回归、9 项 Verifier 回归、20 项数据库检查及 2 项 Worker 测试通过；清洁检出另通过同一套 17 项浏览器回归。人工签收覆盖真实 GitHub 登录与《月壤温室》的胜利、鼠标开始和两种结算重开。其他游戏保留自动化试玩结果，当前人工记录未逐款签收。

## 游戏来源与真实任务

| 游戏 | Game ID | 当前种子 Version ID | 来源 |
|---|---|---|---|
| 月壤温室 | `e89decc9-3624-42c3-9274-a52876e40566` | `3912da5f-db7b-48c2-b310-4b4c3e5ed9f9` | `imported_live` |
| 星轨花园 | `0bdff515-95ee-43b0-8e20-546ec747529a` | `f947c000-e41e-4b03-9fb6-ad4cf26d362a` | `fixture` |
| 霓虹快递 | `775e04de-4fd2-43ec-8394-759961af535f` | `2e14e743-7459-426a-bbf4-5e647e77f041` | `fixture` |

完整 manifest、bundle 与 game.js SHA-256 见 [seed-games.json](../docs/evidence/delivery/seed-games.json)。真实导入作品的原始 job、模型、规则与资产来源见 [provenance.json](../examples/imported-live/provenance.json)。内置示例使用当前 SDK 发布独立版本，原始代码和清单仍可核验。

云端《星晶信使》：[匿名试玩](https://arcade.liyinlong.me/play/742b4b71-7e55-4ed8-9881-4c99d60fffef)。

| 任务 | Job ID | Version ID | 模型请求 | Reported tokens | 实际耗时 |
|---|---|---|---|---|---|
| WebP＋TXT＋JSON 首次生成并发布 | `042b589d-beaa-4315-ad12-a290ff2b06ac` | `01f94c3c-ec92-47d0-b671-7935aa4b8527` | 11 | 36897 | 120.634 秒 |
| 基于公开 v1 配色迭代并发布 | `ace85412-7f35-4a8b-801f-29d1ad64b563` | `4fde6831-7df6-4068-af69-95a769fc629d` | 8 | 27444 | 45.184 秒 |

两次任务均完成草稿胜利、重开胜利、显式发布和匿名胜利。v2 草稿阶段保持公开 v1；发布 v2 后，v1 的 manifest 与 game.js 摘要保持一致。失败任务保留在数据库与证据目录，未覆盖可玩版本。

## 加载观测

研发机独立容器 Chromium，经 SSH 转发访问正式 HTTPS 源站并校验证书；冷样本使用新浏览器上下文，热样本沿用同一上下文再次导航。首帧计时从 Scene 开始读取清单到收到当前版本 READY；样本用于展示本次环境，完整导航计时另列于原始记录。

| 游戏 | 冷加载中位数（3 样本） | 热加载中位数（3 样本） |
|---|---|---|
| 月壤温室 | 415 ms | 125 ms |
| 星轨花园 | 470 ms | 147 ms |
| 霓虹快递 | 363 ms | 168 ms |

## 完成度与真实失败

已完成核心创作、发布、迭代、分工协作影片、历史分支、真实 GitHub OAuth、云端 HTTPS 部署与上述交付材料。Google OAuth 实现已具备，当前配置启用 GitHub；短视频输入、第二提供方实接、3D/多人、分布式调度属于后续范围。

- 两个内置游戏为人工/AI 研发阶段编写的 fixture，第三个为真实生成导入；浏览器协作状态回归使用明确 Mock 事件，数据库集成使用临时 schema 合成记录。
- 故障注入用于验证浏览器错误、自动修复和对象上传中断，记录分别位于 fault-injection 与 local-demo，来源标签保留。
- 多附件设计曾连续重复读取，任务 `8136691e-2cf9-4a9e-bfdf-c6caab8ca5bc` 和 `4ef6dc76-67ff-447f-95e3-4bbe76987938` 以 role_budget 结束。保留附件上下文并让设计直接使用完整嵌入内容后，同一组输入真实生成成功。
- 录制任务 `0a4ec6d9-ed37-4ca2-9f04-54f46db507b1` 与 Worker 更新重叠，以 worker_stopping 正常终止；随后任务在服务就绪后重新执行。
- 创作现场由隐藏模型按真实事件制作连续影片，呈现成员职责、任务委托、成果交接和检查反馈。支持成员点击、暂停、回看与调速，成员可见性和文字经过独立浏览器审查。[协作验收](../docs/evidence/film-team/validation.json)
- 影片首段实测约 38–44 秒，复杂片段和超时重试会增加等待；影片失败保留已有内容。游戏生成与影片使用各自的预算和状态。
- 云主机为 2 vCPU、约 1.6 GiB RAM 与 4 GiB swap，服务面向受限演示。模型输出质量与时延存在波动；生成采用预算、验证和有限修复。网络/依赖错误与真实失败按记录呈现。

## AI 协作与人工 Review

研发工具为 Codex，产品运行时使用真实 `gpt-6.2-sol`。贡献按工作包归属：设计、代码、自动化验收、部署执行和文档编制由 Codex 完成；用户负责需求与交互审阅、资源授权、DNS 配置、OAuth 身份授权及人工试玩。应用代码和交付脚本由 AI 编写，人工贡献以需求、审阅、配置和试玩记录列示。具体请求、文件、检查、修复与 Skill 调用见 [协作日志](../docs/evidence/ai-collaboration-log.md)。

人工反馈直接推动结算重开修复。检查覆盖 SDK 停帧、输入监听、宿主销毁、新 loadId、分数/结算清空及旧版保留；源码与工具上下文检查覆盖成功写入失效、失败读取保留、分页、调用预算与任务停止。sync-docs 对照源码、迁移、契约、配置和真实证据同步六篇文档。

## 未来一周

| 时间 | 目标 | 可验结果 |
|---|---|---|
| 第 1–2 天 | 扩大玩法与人工试玩覆盖，跟踪生成失败与修复成功率 | 固定创意集的运行记录、人工问题清单及结果统计 |
| 第 3–4 天 | 改善影片生成时延、游戏操作反馈和复杂规则理解 | 同一任务集的前后版本、源码 diff 与浏览器复验 |
| 第 5 天 | 扩展公共网络加载、模型成本与失败监控 | 多地点加载样本、请求与 token 分布 |
| 第 6–7 天 | 按实际需求补第二 OAuth、更多素材与安全回归 | 可复现授权及隔离测试；更新固定交付版本 |
