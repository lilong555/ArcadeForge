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

内置示例更新 Canvas 播放器时，API 可从原公开版本读取已核验的游戏文件，打包并发布独立的示例版本。原版本文件及清单继续按原地址提供，用户作品沿用各自的显式发布流程。

### 云端 Demo 部署

云主机使用 Docker Engine 与 Compose v2，建议预留 4 vCPU、8 GiB 内存和 30 GiB 可用磁盘，供镜像构建和浏览器试玩使用。主机应支持 Chromium 非特权用户命名空间，并能访问模型服务和镜像仓库。两个独立域名分别作为主站和 Runtime，A/AAAA 记录指向该主机。TCP 80/443 提供证书验证及 HTTPS 访问。

复制 `.env.example` 为 `.env.cloud`，设置权限 `chmod 600 .env.cloud`。部署环境使用独立的数据库密码、对象存储密钥和预览签名密钥；密码可采用 `openssl rand -hex 32` 生成，保持 PostgreSQL URL 可用。配置如下：

| 变量 | 配置 |
|---|---|
| `APP_ORIGIN` | 主站 HTTPS origin，例如 `https://arcade.example.com` |
| `RUNTIME_ORIGIN` | 独立游戏 HTTPS origin，例如 `https://games.example.com` |
| `NODE_ENV` / `COOKIE_SECURE` | `production` / `true`，云端 Compose 同时固定这两个值 |
| `POSTGRES_PASSWORD` | 本次部署独立的随机密码 |
| `RUSTFS_ACCESS_KEY` / `RUSTFS_SECRET_KEY` | 本次部署独立的对象存储凭据 |
| `PREVIEW_SIGNING_KEY` | 至少 32 字节的独立随机密钥 |
| `LLM_BASE_URL` / `LLM_API_KEY` | 已授权模型地址及服务端凭据 |
| `LLM_SIDE_MODEL` | 隐藏影片模型，留空沿用 `LLM_MODEL`，使用独立预算 |
| `CREATE_ALLOWED_EMAILS` | 获准创作的账户邮箱，多个邮箱使用逗号分隔 |
| OAuth `*_REDIRECT_URI` | 使用主站域名的实际回调地址，启用对应 provider 时配置 |

```bash
docker compose --env-file .env.cloud -f compose.yml -f compose.cloud.yml config --quiet
docker compose --env-file .env.cloud -f compose.yml -f compose.cloud.yml up --build -d --wait
docker compose --env-file .env.cloud -f compose.yml -f compose.cloud.yml ps
```

Caddy 从 `docker/Caddyfile` 加载两条域名路由，自动申请并续签 TLS 证书，证书保存在 `caddy_data`。主站代理到 `web:3000`，保持 SSE 即时传输；Runtime 代理到 `api:4100`，在入口移除 Cookie 与 Authorization。数据库、对象存储和验证服务使用内部网络。已有的主站 3000 和 Runtime 4100 端口仅绑定主机 loopback。服务使用 `unless-stopped` 自动恢复，Worker 维持单实例并沿用启动时的遗留任务处理。

首次启动由 API 完成迁移、建桶和三款示例导入。更新部署前确认生成队列空闲，再执行相同命令；保留同一 Compose 项目名、`.env.cloud`、`pgdata`、`s3data` 和证书卷。数据库和对象存储凭据随持久数据保留。公开验收检查 HTTPS、注册登录、三款游戏、独立 Runtime、实际生成、SSE、重新开始和显式发布，并将真实 URL 与结果写入验收记录。

云主机访问 GitHub 授权接口时，若默认解析地址持续连接超时，可使用 `compose.oauth-network.yml` 为 API 容器配置专用地址。在部署机通过 DNS 查询 `github.com`，验证该地址的 HTTPS 连接和证书后，将地址填入私有 `.env.cloud` 的 `GITHUB_OAUTH_ADDRESS`。所有后续部署继续叠加相同文件：

```bash
docker compose --env-file .env.cloud -f compose.yml -f compose.cloud.yml -f compose.oauth-network.yml up -d --no-build --pull never --wait
```

该覆盖仅影响 API 容器到 `github.com` 的域名解析，HTTPS Host、SNI 和证书验证仍使用原域名。地址固定在部署配置中；GitHub 地址或网络路由变化时，重新查询并验证地址后更新配置、重建 API 容器。当前阿里云部署启用此覆盖。

当前阿里云 Demo 部署在 `/opt/arcadeforge`，主站 `https://arcade.liyinlong.me`，Runtime `https://games.liyinlong.me`。主机为 2 vCPU、约 1.6 GiB RAM，配有 4 GiB swap；镜像在研发机完成构建并传输，服务器使用 `up -d --no-build --pull never --wait` 启动。该主机适合受限演示，实际浏览器和模型任务结果记录在验收证据中。七个服务使用独立的 Compose 项目及数据卷，既有 `agentcloud-runtime` 服务同时运行。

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

界面设计验收记录包括 15 项单测和 17 项 Playwright 测试，lint、typecheck、build 与 Web Compose 构建均通过。浏览器覆盖分页防重复与原页重试、密码显示和错误焦点、附件真实上传与草稿恢复、输入法组字与快捷发送、320 px 布局，以及既有分支编辑、协作直播、全屏和结算重开。320、390、768、1024、1440 px 的创作页面实测无横向溢出；触控浏览器检查登录布局。分页故障、OAuth 入口和提交失败使用明确标注的 Mock；附件读写使用真实 API、数据库和 RustFS。[检查输出](evidence/interaction-design/checks.json) · [浏览器输出](evidence/interaction-design/e2e.txt) · [截图与视口](evidence/interaction-design/screenshots.json)

协作交接与生成修复验收包含 16 项单测、18 项界面浏览器回归和 6 项独立 Verifier 浏览器测试。毫秒级委托事件测试在过渡中采样透明度、光点位置与镜头矩阵，核对暂停、重复定位、成员详情及减少动态效果；真实生成同时记录 SSE 驱动的过渡帧。使用相同「跳跃收集 10 颗星星」要求生成的本地草稿，通过空格和鼠标两局完整胜利及重开。阿里云同文案任务经 12 次真实模型调用交付 v4 草稿，首局与重开得分检查通过；公网原生时钟下，空格与鼠标各完成一局 10 星胜利，Enter 重开、点击重开与漏星失败均通过。原始失败、云端尝试、实际模型结果与验证类型见 [验收记录](evidence/crew-handoff/validation.json)。

## 4. 4 分 50 秒演示脚本

| 时间 | 展示 | 可验证点 |
|---|---|---|
| 0:00–0:35 | 首页、登录、三款游戏及 Play | 真实首页数据、远端加载、首帧诊断 |
| 0:35–1:15 | 登录 Create，对话输入创意，上传图片与规则文档 | 附件、素材使用、Vision 和需求进入链路 |
| 1:15–2:15 | 创作对话的实时进度及可玩结果 | 阶段与持久事件对账，验证与修复证据单独查看；长过程使用有明确时间标记的真实录屏剪辑 |
| 2:15–2:55 | 试玩草稿、发布；Home 出现并 Play | 草稿和公开分离、远端入口 |
| 2:55–3:35 | 再发一句修改请求，展示 v2 和旧 v1 | 实际基于旧代码迭代、显式新发布 |
| 3:35–4:25 | 诊断抽屉、Network、DB job/version/events、S3 文件与 worker 日志 | 真实遥测、文件/元信息/版本对账 |
| 4:25–4:50 | Compose、仓库 commit、Skill、完成度与边界 | 可复现、AI 协作、真实 OAuth/云端实际状态与一周计划 |

不要求生成一定在视频段落的秒数内完成；用真实同一 job 的录屏或清楚标记的剪辑展示，不用静态模拟进度。截图/视频需脱敏 token、邮箱与模型配置中的秘密。

创作现场的影片依赖固定版本 `@hyperframes/player@0.10.22` 与 `gsap@3.14.2`，按需加载播放器。Web 构建包含本地运行库，正常播放无需外部 CDN。首次安装依赖后按现有 Compose 流程构建。

影片验收覆盖跨片段动作连续、同一播放器追加、暂停后画面与详情冻结、任意时间回看、缓冲后续播、失败保留、减少动态效果和窄屏操作。`docker compose exec -T worker pnpm test:film` 使用真实临时 PostgreSQL schema 与明确标注的合成模型输出，验证追加持久化、独立预算、故障停止、重启恢复和退出取消。`docker compose exec -T api pnpm test:integration` 覆盖 owner/Origin、幂等请求、片段分页与有界重试。数据库迁移 `004_crew_films.sql` 由 API 幂等执行。真实模型影片与运行结果见 [影片验收记录](evidence/side-film/validation.json)。当前节奏、紧凑输出和积压事件合并的真实测速见 [影片速度验收](evidence/film-speed/validation.json)；浏览器同时验证旧长影片的时间映射、1.5× 默认速度、4× 播放及追加后暂停稳定。

历史对话分支由 `003_conversation_branches.sql` 建立，旧用户消息根据原任务基础版本对应的回复回填父引用，主创回复接回同任务用户消息。迁移随 API 初始化执行，Worker 在 API 就绪后启动。

`docker compose exec -T api pnpm test:integration` 在临时 PostgreSQL schema 中验证迁移、消息分支、权限、幂等、重试和分页；结束清理该 schema。该套测试使用明确标注的合成记录，覆盖真实数据库和路由。浏览器回归覆盖旧消息编辑、附件复用、取消、首条消息空起点、刷新与导航恢复、失败重发及原分支切换。真实模型验收从已有历史要求创建新版本，核对基础源码、持久父链、产物及旧版本摘要，实测结果见本地验收记录。

构建后运行 `pnpm test:verifier`，使用本地 Chromium 实测连续输入、胜负与得分断言、缺失结算、错误目标、开始前结算、运行异常及后续候选恢复，并核对渲染负载下的跳跃时机、长按和鼠标时序。该测试使用明确标注的 fixture 游戏；真实产物复现和真实模型草稿分别记录。Compose 中可使用 `docker compose exec -T verifier node --test tests/verifier/gameplay.test.mjs` 在正式隔离容器复验。新增断言与重开路径同时受原 45 秒验证总时限约束。

交付复现使用提交 `526036e` 的全新检出与独立数据卷，实际构建六服务，应用三条迁移并导入三示例；13 项浏览器验收通过，重启后游戏、版本与迁移一致，生成任务和模型调用均为零。[冷启动记录](evidence/delivery/cold-start.json) · [检查输出](evidence/delivery/checks.json)。主站 `/delivery/` 由 Caddy 提供交付视频和资料，内容来自只读挂载的 `delivery/` 目录。

影片设计验收使用真实《星跃跑酷》创作事件重放和真实作者模型，检查首段、续段、末态及桌面/手机截图。独立浏览器测试覆盖低对比、文本持续重叠、遮挡、越界与后续恢复；Worker 生命周期测试覆盖审片修正完成后追加。`pnpm test:verifier` 包含影片审片测试；隔离容器内执行 `docker compose exec -T verifier node --test tests/verifier/film.test.mjs tests/verifier/gameplay.test.mjs`。实际画面、时延和验收类型见 [影片设计验收](evidence/film-design/validation.json)。

分工影片验收覆盖动态专家身份、职责与交接素材、成员首次出现时刻、可见形体和姓名。以真实委托记录重放的连续影片与浏览器检查见 [分工协作验收](evidence/film-team/validation.json)。

最终提交版本的应用源码为 `ff31622ff1c8a25ef717888fae77cfd0b7e41253`。清洁检出使用全新独立数据卷，四条迁移、三个示例、零任务和零模型调用完成初始化；六个服务均运行，重启后版本与计数一致。未配置模型时 Worker 保持空闲，响应停止信号。最终验收覆盖 22 项单测、17 项浏览器回归、9 项 Verifier、20 项数据库检查及 2 项 Worker 生命周期测试；清洁检出另完成 17 项浏览器回归。[最终检查](evidence/final-submission/checks.json) · [冷启动](evidence/final-submission/cold-start.json)
