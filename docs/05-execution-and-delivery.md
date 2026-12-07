# 05 两天执行计划与交付

## 1. 48h 墙钟 / 28h 有效工时：先垂直闭环

| 有效工时 | 实施内容 | 里程碑 Gate |
|---|---|---|
| H0–H2 | Responses 文本、Vision、Tool Calling 探针；pnpm workspace、共享 contracts；启动 postgres/rustfs；落地 sync-docs Skill | 模型实际返回、S3 Put/Get、PG 迁移基础通过。 |
| H2–H6 | 可信外壳/SDK（音效/HUD/消息）、Runtime 监听器、首个高质量 fixture 从 RustFS 加载；Auth、Home、Play | H6 前真实可玩画面；Network 显示远端 game.js/asset。 |
| H6–H13 | 图片+文档上传、Chat UI/SSE、任务表、Architect/Builder、Verifier HTTP、Visual Critic、Repairer；发布 | 当天结束前完成一次真实 Create → 预览 → 显式发布 → Home → Play。 |
| H13–H18 | 多轮迭代 v2、版本/任务历史、第二个 fixture、导出真实生成第 3 个 seed；加载优化与诊断抽屉 | v1 在线、v2 草稿同时可玩；空环境可导入三例。 |
| H18–H23 | 越权/非法上传/坏产物/取消与重启测试；真实修复演示；视觉打磨；一个 OAuth provider 实际接入与云端受限部署（尽早 H0 准备凭证）；clean-volume Compose | P0 核心 12 项验收，扩展目标记录实际完成情况；浏览器启动与真实部署地址核对。 |
| H23–H28 | 冻结新增功能；sync-docs；脱敏日志/截图/DB；完成度/Mock/一周计划、AI 协作记录、4:50 视频、提交复核 | 评委按 README 能冷启动、按视频能复现；资料与代码一致。 |

H2 前模型能力或基础依赖阻塞就直接定位，不预建兼容分支。H6 仍无远端游戏时停止做 UI 装饰；H13 仍无真实生成时优先缩减非核心视觉细节，集中修复工具、SDK 和验证。H18 仍无多轮演示时暂停视频/第二 OAuth 等 P1。最后五小时不引入新功能。H18–H23 的 OAuth 和云端交付依赖用户提供凭证/可用环境，提前获取；不能伪造，若阻塞先保证本地核心链路并公开说明。

## 2. Compose 实施说明

6 个服务：postgres、rustfs、web、api（含 Runtime 第二监听器）、worker、verifier。`compose.yml` 定义实际部署与四个应用构建。RustFS 镜像使用已验证的 digest。Verifier 使用 Node.js 22 构建镜像，安装锁定的 Playwright 1.64.1 及同版本 Chromium headless shell。

| 服务 | 端口/依赖 | 初始化/持久化 |
|---|---|---|
| postgres | 5432（内网） | PG 数据卷、pg_isready |
| rustfs | 9000（内网） | `/data` 命名卷、独立本地凭证；S3 adapter 探针 |
| api | 8080 内部、4100 Runtime | 启动重试 DB/S3；执行迁移、确保 bucket 存在、幂等 seed，再 ready |
| web | 3000 → 主站 | Vite 构建，Nginx 通过 Docker DNS 解析 `api:8080` 并转发 `/api`，SSE 禁缓冲 |
| worker | 无映射 | 仅单副本，等 API ready，处理遗留任务；访问模型与内部 verifier |
| verifier | 4200 仅内部网 | Playwright 同版本镜像/包；无外网、密钥和共享卷，临时目录 |

API 迁移与 seed 串行启动，不另设 init 容器。数据库和 RustFS 共用单一应用凭证，服务端 ObjectStore 封装前缀。Verifier 单独列出必要非秘密配置，禁止 `env_file: .env` 整体注入。主站本地端口不等于线上 origin；云端由域名/TLS/反代重新配置。环境隔离与公开限制按 03。

```bash
cp .env.example .env
# 填入本地独有凭证、题面授权 LLM_BASE_URL / LLM_API_KEY、OAuth（如可用）
docker compose up --build -d
docker compose ps
docker compose logs api worker verifier
```

`/readyz` 由主 API 提供，迁移、建桶和示例导入完成后就绪；Verifier 的 `/healthz` 在浏览器启动探针通过后可用。`docker compose down` 保留数据；只在专门测试环境 `down -v` 做冷启动。重复启动不生成新 seed、不重复迁移、不重新调用模型。冷启动第三个示例从此前真实 Create 的导出产物导入，保留来源标识 `imported_live`。开发前期允许仅有 fixture，但最终验收必须三例，其中至少一例真实 Create；不把人工参考游戏当真实生成证据。

## 3. 十二条硬验收（实际执行后填写）

| ID | 验收通过条件 | 证据 |
|---|---|---|
| A01 Auth/权限 | 注册、登录、刷新、退出真实；B 无权查看/修改 A 的私有素材、任务、预览、发布；Google/GitHub 双方设计齐全 | UI/API 测试、脱敏 DB；一个真实 OAuth provider 的回调结果单列 |
| A02 Home/3 例 | 公开数据来自 API，六项卡片字段齐全；3 个不同可玩示例、2 fixture + 1 真实 Create 来源可核验 | Home、seed、provenance、对应对象与版本 |
| A03 多模态 Chat | 上传 PNG/JPEG/WebP + md/txt/json，Vision 理解图片、文档规则真实进入 spec/代码；需作为贴图的图片实际出现 | 输入/附件/模型请求摘要、画面与 manifest；非法文件拒绝 |
| A04 真实 Multi-Agent | Architect/Builder/Critic 独立角色，真实工具调用和可玩代码；无写死游戏 | 真实模型请求 ID/摘要、AgentRun、代码与产物 |
| A05 SSE | 实时事件与数据库一致；刷新/断线补读、去重，终态补齐 | 录屏、SSE/DB event seq 对账 |
| A06 视觉自愈 | 两张真实截图；硬门禁发现错误、Critic 给出视觉结果、Repairer 实际修改后复验；有限失败终止 | 修复前后报告、diff、截图、真实 role run；故障注入明确标注 |
| A07 版本迭代 | 对话选择 v1，基于旧源码实际修改并生成 v2；v1 仍在线；失败/取消不覆盖 | 两个版本、diff、ChatMessage/Job/发布指针 |
| A08 上传/发布 | 完整对象存储后 ready；草稿预览、用户确认发布；重复幂等、过期 revision 拒绝；上传失败的半包无公开或预览入口 | RustFS 对象清单、manifest/hash、DB 前后状态 |
| A09 远端 Play | Play 从 DB 固定版本经 Runtime 加载真实远端 JS/模块/素材；可玩、重启、结束、异常和失败无白屏 | Network/HAR、实际操作录像、Gateway 日志 |
| A10 安全/失败 | 非法路径、越权、脚本不在后端执行；iframe/响应头/Verifier 网络实际验证；Worker 停止或取消后不得提交旧任务 | 负向测试、配置、状态与日志；明确 sandbox 模式 |
| A11 遥测与加载 | 版本缓存、预加载、诊断抽屉；首帧 ms、真实前后端事件及加载失败可观察 | cold/warm 样本、Play panel、DB play_events；不预设收益 |
| A12 复现与提交 | 清洁环境启动迁移/桶/三示例，重启幂等；README/env、六 docs、Skill、至少 3 个真实 commit、完成度、AI 协作、≤5min 视频 | Compose 日志、实际仓库及视频 URL、Skill 调用记录、最终 commit |

[本地验收记录](evidence/local-validation.md) 给出实测材料、部分覆盖和环境依赖。以上 12 项是核心验收映射；题面允许的局部 Mock 必须独立标注。任务历史、版本切换、真实 OAuth 和云端部署按 01 的 P0 扩展目标核验，不以设计或空链接替代。若进行公开 Demo，按 03 的安全前置条件限制 Create；否则仅受限演示并说明。测试分为 real_model、fixture、fault_injection、mock，证据分别标注。至少保留一次真实生成与一次真实 Repairer 处理真实或明确注入的故障。自动验证通过后还需人工确认操作、胜负、重启和画面。

### 最小验证命令与提交节奏

`pnpm lint && pnpm typecheck && pnpm test && pnpm build`；`pnpm test:e2e`；clean-volume Compose E2E。测试实现后补实际命令输出。建议五次里程碑 commit：骨架/远端 Play、Create/Agent/SSE、迭代/版本/发布、失败/遥测/扩展部署、文档/演示；至少三次真实有意义提交，不补造历史。完成度说明和证据模板见 06。

## 4. 4 分 50 秒演示脚本

| 时间 | 展示 | 可验证点 |
|---|---|---|
| 0:00–0:35 | 首页、登录、三款游戏及 Play | 真实首页数据、远端加载、首帧诊断 |
| 0:35–1:15 | 登录 Create，对话输入创意，上传图片与规则文档 | 附件、素材使用、Vision 和需求进入链路 |
| 1:15–2:15 | SSE 生成、验证、Critic 两张截图、Repairer 修复前后 | 真实 Agent 轨迹、修复 diff、报告；长过程使用有明确时间标记的真实录屏剪辑 |
| 2:15–2:55 | 试玩草稿、发布；Home 出现并 Play | 草稿和公开分离、远端入口 |
| 2:55–3:35 | 再发一句修改请求，展示 v2 和旧 v1 | 实际基于旧代码迭代、显式新发布 |
| 3:35–4:25 | 诊断抽屉、Network、DB job/version/events、S3 文件与 worker 日志 | 真实遥测、文件/元信息/版本对账 |
| 4:25–4:50 | Compose、仓库 commit、Skill、完成度与边界 | 可复现、AI 协作、真实 OAuth/云端实际状态与一周计划 |

不要求生成一定在视频段落的秒数内完成；用真实同一 job 的录屏或清楚标记的剪辑展示，不用静态模拟进度。截图/视频需脱敏 token、邮箱与模型配置中的秘密。
