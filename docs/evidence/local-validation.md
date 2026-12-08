# 本地验收记录

2026 年 12 月 7 日，ArcadeForge 在 WSL2 完成本地六服务验收。首次六服务验收使用新数据卷，导入两款 fixture 和一款真实 Create 导出的游戏，重启后维持三款公开游戏和当时的一条已应用迁移。Playwright 与 Chromium 版本锁定在 1.64.1 对应的浏览器；容器内启用了 Chromium 沙箱。[Compose 检查](local-demo/compose-restart.txt)

## 真实生成与版本

| 结果 | 记录 |
|---|---|
| 《月壤温室》v1 | 真实模型 `gpt-6.2-sol`，8 次请求，28,699 个已报告 Token。图片贴图进入产物，规则文档进入 Architect 与 Builder，完成草稿、显式发布和公开 Play。版本 `cbc855f6-b7ef-4343-9971-c37e746fa051`。 |
| 下一份可玩草稿 | 从公开 v1 读取源码并增量编辑，将胜利条件从 6 颗种晶改为 8 颗，时限从 40 秒改为 50 秒。10 次真实模型请求，38,600 个已报告 Token。界面编号 v3，v2 为前一次失败记录。公开指针保留在 v1。 |
| 实际修复 | 受控测试在候选中注入明确标记的运行错误。Chromium 捕获异常后，Repairer 读取文件、删除故障语句并成功复验。最终两张截图交由 Visual Critic 检查。 |

[真实生成来源](../../examples/imported-live/provenance.json) · [v1 运行事件](real-create/agent-events.jsonl) · [v3 与故障注入事件](fault-injection/agent-events.jsonl) · [版本源码差异](fault-injection/iteration.diff) · [数据库快照](local-demo/database-snapshot.json) · [RustFS 对象清单](local-demo/object-list.json)

## 主创与创作现场验收

默认 Compose 环境应用 `001_initial.sql` 和 `002_coordinator_role.sql`。真实创作《云上拾光》（任务 `af5f1576-964a-455a-ac95-b3ab78ff543f`）完成两次主创调用及玩法设计、游戏制作、画面检查，持久化七次交接。Playwright 在创作现场选择设计委托、跟随最新交接、加载真实运行截图，并在试玩和刷新后回看交付记录。390 px 宽度下协作面板无横向溢出，320 px 宽度下创意示例可填入、编辑且由创作者主动发送。默认环境与独立空数据卷各通过六项浏览器回归。独立环境首次启动应用两条迁移，导入三款公开游戏。

新版协作图使用真实任务《云上拾光》（`92d62964-36a4-4433-b011-e038a2976f99`）验证七条交接连线、运行截图、草稿试玩与刷新回看。Playwright 回归用模拟事件覆盖实时状态、窄屏调优与复验连线和逐次回看。

## 动态团队与协作影片

2026 年 12 月 8 日，在本地默认 Compose 环境执行真实任务《星灯邮差》（`a2aa6a3a-6328-4003-b400-a0f5fea8d83d`）。主创使用 `delegate_task` 召集「星灯玩法设计」「星灯网页实现」「星灯画面验收」，共 9 次物理模型请求、14 次交接，生成可试玩草稿。

小幅换色任务 `a5b220d3-9f20-4b37-9b1e-730c0f832823` 复用原设计，召集「飞船换色」和「换色视觉验收」，共 8 次物理模型请求。浏览器验证读取原版本代码、实际文件变化、生成新草稿以及公开版本指针仍为空。

HyperFrames 协作影片实测播放、暂停、时间轴定位、调速、390 px 布局与实际试玩截图。完整播放录像保存在本地 `.local/superagent-collaboration-demo.webm`。浏览器回归覆盖动态专家生成、双向交接选择、文本转义和定位同一时刻的稳定画面。`pnpm lint`、`pnpm typecheck`、`pnpm test`（6 项）、`pnpm build`、`pnpm test:e2e`（7 项）通过，默认 Compose 全部服务就绪。依赖安装后的浏览器测试曾在旧 Web 容器上启动，动态节点断言失败；Web 重建后同项通过。

## 实时影片验收

真实任务 `01fff178-ee6d-497a-bb42-b20b0b071eca` 完成 8 次物理模型请求，持久化 44 条事件。浏览器在任务启动后打开影片，使用原生 SSE 自动接收角色工作和交接事件；播放器 iframe 始终保持同一实例。暂停回看时持续接收新记录并保留回看位置，点击「回到实时」跟上当前状态。结束时影片事件序号与持久记录一致，工作高亮停止，显示「草稿已交付」及实际试玩截图。390 px 布局通过检查。

`pnpm lint`、`pnpm typecheck`、`pnpm test`（6 项）、`pnpm build` 与 `pnpm test:e2e`（10 项）通过。浏览器回归使用模拟事件覆盖成功、失败、取消和连接恢复；真实模型任务验证实际 SSE 与完整生成流程。影片测试阻断外部 HTTPS，验证本地运行库与官方更新回执，并在连续 11 秒无任务事件后检查状态和操作仍然可用。真实任务回看额外经过 12.5 秒空闲检查，运行库实例为一份，待确认交付为零，桌面与 390 px 画面通过检查。

## 交互直播与生成可靠性验收

协作直播按事件发生时间回放同一画面。浏览器回归覆盖暂停冻结、时间轴继续增长、倍速追上后自动直播、节点鼠标与键盘操作、成员详情随新事件更新、历史位置过滤后续活动、断线恢复、三种终态和 320/390 px 布局。真实任务 `233c45e2-9e25-4c39-983f-afea613d857a` 通过原生 SSE 接收 44 条事件，在同一 iframe 中查看成员操作、暂停、接收后续进度、返回最新并确认交付，8 次模型请求完成。

“增强动效”的原失败记录分别出现三次 90 秒模型请求超时和累计 103,944 Token 耗尽；其基础版本为 v1，聊天中包含 v2 的其他题材。复测进一步记录了读取源码后丢失静态反馈的循环。执行器以选定版本为依据，持续保留检查结果，在实际代码修改且静态检查通过后进入成果提交；浏览器检查通过后进入画面审查。

真实任务 `0320888d-718a-44ef-9aa5-73f4cf15ba36` 基于 v2《鹈鹕骑士：王冠邮路》完成“增强动效”，生成 v8 草稿。15 次模型请求、48,943 个已报告 Token、73 秒完成。独立试玩发现 `roll is not defined` 后，主创委托一次定向调整并成功复验，画面审查通过。公开版本指针为空，产物保留为私有草稿。[真实生成与验收记录](broadcast/validation.json)

`pnpm lint`、`pnpm typecheck`、`pnpm test`（10 项）、`pnpm build`、`pnpm test:e2e`（10 项）通过。受控本地 HTTP 测试覆盖输出未完成的整段丢弃、缩小工具请求、单次超时后的有界恢复和取消停止重发。真实任务与受控网络测试各自记录其验证范围。

## 试玩结果与重新开始

2026 年 12 月 8 日，使用真实产物《星灯邮差》v6 复验「向右移动并触星获胜」。画布已经显示送达成功，Runtime 缺少胜利事件，验证器返回 `gameplay_expectation_failed`，保留第 2 步的预期值、实际值和操作后截图。[原产物复验](gameplay/baseline.json) · [原产物画面](gameplay/baseline-after.png)

真实任务 `eec2ca6f-e0a1-464d-9718-0d1dcd034106` 从 v6 生成独立 v8 草稿，用时 54.284 秒，12 次物理模型请求、58,956 reported tokens。新草稿在触星后上报胜利和分数 1，结束画面提示使用舞台「重新开始」。独立验证器的九项检查全部通过，覆盖启动、操作、胜利断言、初始状态复原和重开后的相同路径。创作台使用该产物连续完成两局，舞台显示「挑战成功 · 分数 1」；重新开始后清空分数和结算状态。创作现场的试玩成员详情可查看各步结果，390 px 布局通过检查。基础版本清单摘要、公开指针与 revision 核对一致。[真实任务与浏览器验收](gameplay/validation.json) · [结算画面](gameplay/result.png) · [现场检查记录](gameplay/observation.png)

同一创作要求的前次任务 `593849ee-94ba-4650-81b9-caf1d820854a` 在源码与 SDK 示例之间反复读取，19 次模型请求后以 `role_budget` 结束。角色上下文现保存最多 40,000 字符的已读片段，按路径和 offset 区分，成功修改后清除该文件的旧片段。上述成功任务沿用同一要求与基础版本。[原读取循环](gameplay/failed-read-loop.json)

浏览器操作在开始键和后续输入之间等待动画帧，按持久化的 `testActions` 执行。首次创作台复测曾在同一帧送入 Enter 和方向键，触发游戏已有的开始输入屏蔽；按验证器相同的逐步输入节奏复测后连续两局通过。公开示例回归同时覆盖高分屏缩放、结算清空和重开后再次通关。

`pnpm lint`、`pnpm typecheck`、`pnpm test`（14 项）、`pnpm build`、`pnpm test:verifier`（4 项）及 `pnpm test:e2e`（12 项）通过。数据库集成验收通过 7 个场景（含父测试共 8 项），使用临时 schema 并在结束后清理。Verifier 回归使用明确标注的 fixture，覆盖缺失胜负、错误胜负、得分、连续输入、开始前结算、运行错误及后续候选恢复。真实模型、真实产物复验和 fixture 记录分别保留。

## 十二项本地验收

| 项目 | 实测结果 |
|---|---|
| A01 账户与权限 | 注册、登录、刷新、退出通过。跨用户素材、任务、聊天、预览和发布访问均返回 404。Google 和 GitHub 接入代码完整；GitHub 在云端完成真实授权，用户确认登录成功，服务端身份与有效会话已核验。[OAuth 实证](delivery/oauth.json) |
| A02 三款游戏 | 清洁数据卷产生 2 个 fixture 和 1 个 `imported_live`；首页显示三款，星轨花园通关，月壤温室实际产生收集分数。 |
| A03 图片和规则文档 | PNG＋Markdown 真实链路通过；云端另完成 PNG/JPEG/WebP/md/txt/json 六格式上传与读回，并以 WebP＋TXT＋JSON 真实生成已发布游戏。伪装 PNG 和无效 JSON 返回 415。[六格式记录](delivery/formats.json) |
| A04 Multi-Agent | Architect、Builder 与 Visual Critic 均有真实调用与工具回执。角色、请求 ID、耗时和 usage 载于生成来源与数据库快照。 |
| A05 SSE | 从事件 93 恢复，收到 94–109，与 REST 持久记录一致。创作台显示真实验证和修复事件。 |
| A06 视觉与自愈 | 故障注入的浏览器报告、修复前后截图、Repairer 工具调用、文件摘要及复验结果完整。 |
| A07 版本迭代 | v1 持续在线，v3 草稿可独立切换试玩。v2 失败记录保留，发布指针经数据库复查仍在 v1。 |
| A08 发布与对象 | 完整包上传后逐文件读回，发布重试幂等，陈旧发布请求返回 409。独立验收环境在封面写入成功后两次中断 `game.js` 上传。任务和版本标记为 `failed`，数据库未记录产物前缀，预览与 Runtime 返回 404，发布返回 409。RustFS 留有一个未引用的封面对象。 [上传故障证据](local-demo/storage-upload-failure.json) |
| A09 远端试玩 | Playwright 验证远端清单、JS、PNG、输入、计分、重开与结算。Runtime 源站拦截非清单文件和业务路由。 |
| A10 异常和隔离 | Verifier 独立内网且缺少业务凭证。静态检查、响应头、Chromium 沙箱及跨账号拒绝通过。排队取消、运行中取消及强制停止 Worker 后的恢复均实测。 |
| A11 遥测 | 公开 Play 的网络和数据库事件可查。一次首次打开与一次同上下文重启分别测得 85 ms 和 85 ms。两个样本用于验证计时链路。最终另采集三款游戏各三对冷/热加载，共 18 个样本，测试路径与原始计时见 [加载实测](delivery/performance.json)。 |
| A12 复现和交付 | 15 项单测、13 项浏览器验收、4 项 Verifier 与 7 个数据库场景通过。提交 `526036e` 的全新检出独立构建、清洁数据卷启动及重启幂等通过；公开仓库与最终材料见 [提交说明](../../templates/submission.md)。 |

[模型能力探针](local-demo/model-probe.json) · [浏览器验收与 SSE](local-demo/capture.json) · [浏览器网络记录](local-demo/network.har) · [Worker 恢复](local-demo/worker-recovery.json)

## 云端部署验收

2026 年 12 月 8 日，ArcadeForge 部署到用户指定的阿里云主机，目录为 `/opt/arcadeforge`。主站 [https://arcade.liyinlong.me](https://arcade.liyinlong.me)，游戏 Runtime 为 `https://games.liyinlong.me`。两个 DNS A 记录指向部署主机，Caddy 已取得各自的 Let's Encrypt 证书，并将证书保存在持久卷。HTTP 自动重定向到 HTTPS。六个应用服务与 Caddy 全部运行，远端七个镜像 ID 与本地验收镜像一致。[服务与证书](cloud/runtime.json)

主机提供 2 vCPU、约 1.6 GiB 内存和 4 GiB swap。镜像在研发机构建，通过校验后的归档导入云端；服务使用 `compose.yml` 与 `compose.cloud.yml` 启动。PostgreSQL、RustFS 和证书使用独立持久卷，数据库、存储与验证器经内部网络访问。已有 `agentcloud-runtime` 继续运行。创作者账户预先创建，凭据只保存在本机和服务器的私有文件中，公开记录保留验证结论。

公网浏览器通过四个场景：注册/登录/退出、匿名游戏加载与输入/全屏/重开、真实导入素材加载、高分屏缩放和两局解谜胜利。本机网络采用代理连接，API 请求上下文和新浏览器上下文使用相同代理设置；网络切换与默认等待时间引起的初次失败在配置统一后复测通过。额外检查确认普通注册账户创建任务返回 `403 create_restricted`，Runtime 业务路由返回 404，跨来源写请求返回 403。[访问验证](cloud/access.json) · [桌面首页](cloud/home.png) · [手机首页](cloud/mobile.png)

真实模型任务 `f211d068-d063-4845-b0ab-ef40b3b33b61` 在云端创建《星灯启航》，9 次模型请求、26,423 reported tokens、55 条持久事件，164.538 秒完成。独立试玩的九项检查通过。公网创作台连续两局验证胜利、分数 1、重新开始以及创作现场记录；生成结果保留为创作者私有草稿。生产 Cookie 的 Secure/HttpOnly/SameSite=Lax 属性已核对。[云端真实生成](cloud/validation.json) · [草稿试玩](cloud/create-result.png) · [协作现场](cloud/crew.png)

API、Worker、Verifier、Web 和网关重启后恢复就绪，模型请求数仍为 9。部署主机的独立 Chromium 使用正式 HTTPS 域名复核三款示例、全部封面、账户登录与已有草稿，再次触星胜利并显示分数 1。该次浏览器验证结束后清理临时容器。[重启后验证](cloud/restart.json)

本次 `pnpm lint`、`pnpm typecheck`、`pnpm test`（14 项）、`pnpm build`、云端 Compose 配置检查和 Caddy 配置检查通过。部署执行 `docker compose --env-file .env.cloud -f compose.yml -f compose.cloud.yml up -d --no-build --pull never --wait`，使用实际 Docker 服务、数据库、对象存储、浏览器验证器和模型接口。

## 执行命令与演示

### 历史消息编辑与分支

历史消息的「编辑」打开草稿，底部提供「取消」与「保存并重新生成」。真实页面验收记录编辑及取消期间生成请求为 0，任务列表一致，取消后恢复原草稿与舞台版本；390 px 布局正常。对应浏览器回归检查提交前请求数为 0、显式保存后创建分支。`pnpm lint/typecheck/test/build` 和 12 项浏览器测试通过，本地 Web 已更新。

2026 年 12 月 8 日，本地任务 `257382ca-0db6-470a-a24f-8a8e47c477de` 从《星灯邮差》第二条用户要求发起编辑，将飞船配色改为暖橙色。任务实际基于 v1，生成独立 v6，8 次模型请求、24,884 reported tokens，耗时 44.055 秒。新分支包含 v1 的两条祖先消息及 v6 的请求和回复。原 v5 分支完整保留，v1 与 v5 源码摘要、公开版本指针及 revision 核对一致。生成代码保留 v1 的「送达成功！」，采用要求中的船身、船窗和尾焰颜色。[真实验收数据](history/validation.json)

Playwright 实测历史入口、原文恢复、编辑后刷新恢复、390 px 布局、真实提交、新草稿加载、方向键触星得分、胜利画面以及切回原分支后刷新。v1 的游戏代码通过画布显示胜利并上报分数，沿用此版本的 v6 同样如此；宿主工具栏显示「可玩 · 分数 1」，胜利验收读取实际 Canvas 的「送达成功！」。[桌面编辑](history/edit-desktop.png) · [手机编辑](history/edit-mobile.png) · [新分支试玩](history/branch-play.png)

`pnpm lint`、`pnpm typecheck`、`pnpm test`（11 项）、`pnpm build` 和 `pnpm test:e2e`（12 项）通过。`docker compose run --rm --no-deps -T api node --test tests/integration/history.test.mjs` 在真实 PostgreSQL 临时 schema 中通过 7 个场景（含父测试共 8 项）：既有记录迁移、空结构迁移、编辑祖先与附件、重试及旧快照隔离、回复继续和首条消息、权限与基础版本冲突、104 条消息分页。合成记录均标注 Mock，结束清理临时 schema。默认 Compose 已应用三条迁移，API、Web、Worker 与验证服务就绪。

验收过程中发现长起点摘要会扩大 CSS Grid 隐式列，加入明确列宽后通过桌面与手机检查；浏览器回归同时校正关闭任务历史中的文本匹配范围及滑块小数序列化。真实模型仅提交上述一次历史编辑任务，试玩复核沿用该任务产物。

`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm test:e2e`、`docker compose config --quiet` 和 `docker compose up --build -d --wait` 均在本地执行。浏览器测试在独立清洁数据卷和默认端口均通过。独立环境重建 API 并更换容器 IP 后，原 Nginx 容器返回 HTTP 200，三款公开游戏照常加载。PostgreSQL 16.16 迁移生成 12 张核心表，RustFS Put/Get/Head/List 实测通过。[Compose 检查](local-demo/compose-restart.txt)

[本地录屏](local-demo/demo.webm) 时长 14.12 秒，展示三款游戏、解谜胜利、公开 Play 及可玩草稿切换。创作台片段记录了早期版本的界面。附件、产物校验和发布状态分别见任务事件、清单和数据库快照。[修复截图与草稿](local-demo/draft-v3.png) · [公开 v1](local-demo/public-v1.png)

环境实接状态为本地与云端模型已验证，云端 HTTPS Demo 已运行；GitHub OAuth 已完成真实登录验证，Google 保留为第二提供方接入选项。生产隔离与长期运营边界见 [Runtime 与安全](../03-runtime-and-security.md)。

## 交付范围

本地环境提供两款 `fixture` 和一款 `imported_live`。真实生成、迭代与修复使用实际模型、浏览器和 RustFS。上传断流由独立验收环境的代理注入。试玩、解谜通关和草稿切换由 Playwright 实测。用户已人工完成《月壤温室》6/6 采集并反馈结算重开问题；Enter 与鼠标重开的连续三局回归已通过，用户刷新后回复「ok了」，确认修复；其他游戏的人工签收按实际反馈记录。[示例与启动方式](../../README.md) · [AI 协作记录](ai-collaboration-log.md)

公开源码仓库为 [lilong555/ArcadeForge](https://github.com/lilong555/ArcadeForge)，云端 Demo 为 [arcade.liyinlong.me](https://arcade.liyinlong.me)。最终版本、演示视频、完成度与复现入口统一列于 [提交说明](../../templates/submission.md)。

后续一周优先按失败任务复核 Builder 的预算消耗与 Repairer 的成功率，扩大人工试玩覆盖、复核第二 OAuth 提供方接入的必要性。云端使用已验证的 HTTPS、独立 Runtime 源站和创作者访问限制。[Runtime 部署条件](../03-runtime-and-security.md)

## 最终云端交付

《星晶信使》以 WebP、TXT、JSON 实际生成，首次任务 `042b589d-beaa-4315-ad12-a290ff2b06ac` 共 11 次模型请求、36,897 reported tokens、120.634 秒；基于公开 v1 的配色迭代 `ace85412-7f35-4a8b-801f-29d1ad64b563` 共 8 次模型请求、27,444 reported tokens、45.184 秒。两次任务均完成草稿与重开胜利、显式发布、发布幂等和匿名试玩；v2 发布后旧版清单与源码 hash 一致。云端共四款公开作品。[首次生成](delivery/create-validation.json) · [迭代](delivery/iterate-validation.json) · [数据库与调用记录](delivery/cloud-database.json)

GitHub 真实登录获用户确认；《月壤温室》人工反馈后的鼠标与 Enter 重开获用户回复「ok了」。六种附件格式真实上传与读回通过。冷启动基于提交 `526036e`；15 项单测、13 项浏览器、4 项 Verifier 和 7 个数据库场景通过。完整视频 206.6 秒，包含实际录屏与明确标注的加速及故障证据。[交付入口](https://arcade.liyinlong.me/delivery/) · [提交说明](../../templates/submission.md)
