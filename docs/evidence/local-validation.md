# 本地验收记录

2026 年 12 月 7 日，ArcadeForge 在 WSL2 完成本地六服务验收。新数据卷导入两款 fixture 和一款真实 Create 导出的游戏，重启后维持三款公开游戏和一条已应用迁移。Playwright 与 Chromium 版本锁定在 1.64.1 对应的浏览器；容器内启用了 Chromium 沙箱。[Compose 检查](local-demo/compose-restart.txt)

## 真实生成与版本

| 结果 | 记录 |
|---|---|
| 《月壤温室》v1 | 真实模型 `gpt-6.2-sol`，8 次请求，28,699 个已报告 Token。图片贴图进入产物，规则文档进入 Architect 与 Builder，完成草稿、显式发布和公开 Play。版本 `cbc855f6-b7ef-4343-9971-c37e746fa051`。 |
| 下一份可玩草稿 | 从公开 v1 读取源码并增量编辑，将胜利条件从 6 颗种晶改为 8 颗，时限从 40 秒改为 50 秒。10 次真实模型请求，38,600 个已报告 Token。界面编号 v3，v2 为前一次失败记录。公开指针保留在 v1。 |
| 实际修复 | 受控测试在候选中注入明确标记的运行错误。Chromium 捕获异常后，Repairer 读取文件、删除故障语句并成功复验。最终两张截图交由 Visual Critic 检查。 |

[真实生成来源](../../examples/imported-live/provenance.json) · [v1 运行事件](real-create/agent-events.jsonl) · [v3 与故障注入事件](fault-injection/agent-events.jsonl) · [版本源码差异](fault-injection/iteration.diff) · [数据库快照](local-demo/database-snapshot.json) · [RustFS 对象清单](local-demo/object-list.json)

## 十二项本地验收

| 项目 | 实测结果 |
|---|---|
| A01 账户与权限 | 注册、登录、刷新、退出通过。跨用户素材、任务、聊天、预览和发布访问均返回 404。Google 和 GitHub 已接入配置流程，实际授权回调待有可用 OAuth App 凭证后验证。 |
| A02 三款游戏 | 清洁数据卷产生 2 个 fixture 和 1 个 `imported_live`；首页显示三款，星轨花园通关，月壤温室实际产生收集分数。 |
| A03 图片和规则文档 | 实际上传 PNG 和 Markdown，Responses 识别图片，Builder 绑定贴图，浏览器加载 PNG。伪装 PNG 和无效 JSON 返回 415。 |
| A04 Multi-Agent | Architect、Builder 与 Visual Critic 均有真实调用与工具回执。角色、请求 ID、耗时和 usage 载于生成来源与数据库快照。 |
| A05 SSE | 从事件 93 恢复，收到 94–109，与 REST 持久记录一致。创作台显示真实验证和修复事件。 |
| A06 视觉与自愈 | 故障注入的浏览器报告、修复前后截图、Repairer 工具调用、文件摘要及复验结果完整。 |
| A07 版本迭代 | v1 持续在线，v3 草稿可独立切换试玩。v2 失败记录保留，发布指针经数据库复查仍在 v1。 |
| A08 发布与对象 | 完整包上传后逐文件读回，发布重试幂等，陈旧发布请求返回 409。独立验收环境在封面写入成功后两次中断 `game.js` 上传。任务和版本标记为 `failed`，数据库未记录产物前缀，预览与 Runtime 返回 404，发布返回 409。RustFS 留有一个未引用的封面对象。 [上传故障证据](local-demo/storage-upload-failure.json) |
| A09 远端试玩 | Playwright 验证远端清单、JS、PNG、输入、计分、重开与结算。Runtime 源站拦截非清单文件和业务路由。 |
| A10 异常和隔离 | Verifier 独立内网且缺少业务凭证。静态检查、响应头、Chromium 沙箱及跨账号拒绝通过。排队取消、运行中取消及强制停止 Worker 后的恢复均实测。 |
| A11 遥测 | 公开 Play 的网络和数据库事件可查。一次首次打开与一次同上下文重启分别测得 85 ms 和 85 ms。两个样本用于验证计时链路。 |
| A12 复现和交付 | 配置、镜像构建、清洁启动、重启、四项单测、四项浏览器验收、录屏、文档与本地 Git 历史齐全。范围为本地环境。 |

[模型能力探针](local-demo/model-probe.json) · [浏览器验收与 SSE](local-demo/capture.json) · [浏览器网络记录](local-demo/network.har) · [Worker 恢复](local-demo/worker-recovery.json)

## 执行命令与演示

`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm test:e2e`、`docker compose config --quiet` 和 `docker compose up --build -d --wait` 均在本地执行。浏览器测试在独立清洁数据卷和默认端口均通过。独立环境重建 API 并更换容器 IP 后，原 Nginx 容器返回 HTTP 200，三款公开游戏照常加载。 [Compose 检查](local-demo/compose-restart.txt)PostgreSQL 16.16 迁移生成 12 张核心表，RustFS Put/Get/Head/List 实测通过。

[本地录屏](local-demo/demo.webm) 时长 14.12 秒，展示三款游戏、解谜胜利、公开 Play 及可玩草稿切换。创作台片段回放已完成任务的持久事件。附件、产物校验和发布状态分别见任务事件、清单和数据库快照。[修复截图与草稿](local-demo/draft-v3.png) · [公开 v1](local-demo/public-v1.png)

环境实接状态为本地模型已验证、真实 OAuth 提供方凭证待配置、云端部署暂缓。生产隔离与长期运营边界见 [Runtime 与安全](../03-runtime-and-security.md)。

## 交付范围

本地环境提供两款 `fixture` 和一款 `imported_live`。真实生成、迭代与修复使用实际模型、浏览器和 RustFS。上传断流由独立验收环境的代理注入。试玩、解谜通关和草稿切换由 Playwright 实测，人工试玩签收待完成。[示例与启动方式](../../README.md) · [AI 协作记录](ai-collaboration-log.md)

本地 Git 历史记录实现、真实产物导入与验收交付。演示视频保存在本地仓库。远程仓库、云端 Demo 和外部视频地址暂缺。实际 OAuth 登录回调待配置可用的 Google 或 GitHub OAuth App。

后续一周优先按失败任务复核 Builder 的预算消耗与 Repairer 的成功率，补齐人工试玩和真实 OAuth 回调。在云端环境可用后，按 Runtime 部署条件验证 HTTPS、独立 Runtime 源站和创作者访问限制。[Runtime 部署条件](../03-runtime-and-security.md)
