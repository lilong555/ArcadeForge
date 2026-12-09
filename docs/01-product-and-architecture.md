# 01 产品与总体架构

## 1. 产品主张与交付边界

把一句创意变成可玩、可改、可分享的游戏。ArcadeForge 不是模板换皮生成器，也不是通用 Coding IDE。玩家打开首页即可游玩；创作者用对话与附件给出想法，直接在舞台上试玩并连续迭代，无需写代码。

| 优先级 | 范围 |
|---|---|
| P0 核心 | 邮箱注册/登录/退出；匿名 Home/Play；Chat + Live Stage；文字+图片 Vision+文本/规则文档；主创按目标委托动态专家并接收真实检查反馈；静态/浏览器门禁、视觉自检、后台自动修复；SSE；多轮增量编辑、预览、显式发布、版本不覆盖；三款可玩示例（2 fixture + 1 真实 Create 导出）；真实 RustFS/DB 动态加载；Play 性能与遥测；文档 Skill；Compose、源码与交付证据。Google/GitHub 双方完整接入设计。 |
| P0 扩展目标（人工审核页已提升） | 至少一个 OAuth provider 真实接通；任务历史及版本选择 UI；实际云端 Demo（环境及凭证可用时）。优先保证核心，遇外部阻塞如实报告，不做假 OAuth 或假部署。 |
| P1 | 15 秒以内短视频关键帧、第二个 OAuth provider、更多游戏与 Remix、更多视觉回归。 |
| P2 | 3D/多人联网、排行榜和商业化、复杂推荐/运营、分布式队列和调度、Kubernetes、生产级敌对多租户隔离。 |

题面允许明确标注的局部 Mock；本项目以实际 Create 和真正可玩结果为核心，不能将 Mock 算作真实生成或发布。两天中先交付垂直闭环，而非搭建全套基础设施。

本地六服务交付包含公开试玩、注册登录、对话创作、版本历史和任务历史。默认导入两款 fixture 与一款真实 Create 导出。Google 和 GitHub 的登录回调由 `apps/api/src/oauth.ts` 处理，GitHub 已在云端启用并完成用户真实授权登录，Google 的配置和回调实现保留。实际状态见验收记录。

## 2. 用户旅程与界面

**玩家：** 访客 → Home 游戏画廊 → 点击游戏 → Play 从数据库指定的对象存储版本动态加载 → 操作/结算/再来一局 → 返回首页。

**创作者：** 登录 → 向主创提交创意（可选参考图与玩法文档）→ 查看创作进度或打开创作现场 → 右侧可玩草稿 → 聊天修改 → 新版本草稿 → 确认标题/简介/封面 → 显式发布 → Home 与 Play。

| 页面 | 产品体验与必须状态 |
|---|---|
| Auth | 同一登录/注册容器；已启用的 OAuth 入口位于邮箱表单上方；密码可显示/隐藏，切换注册模式后恢复遮挡；登录后回到原目标页，刷新保持 session；错误出现时聚焦提示。 |
| Home | 深色游戏画廊；首页主视觉使用真实游戏封面，整张预览与游戏卡片可点击试玩；封面、标题、简介、作者、标签、发布时间来自 API。分页加载有忙碌状态，失败保留已有卡片并重试原页；空态提供创作入口；访客直接 Play。 |
| Create | 左栏是持续聊天记录、可编辑输入框、拖放/上传附件及用途；右栏是支持全屏的可玩舞台和版本切换；主创对话接受一句话创意并给出可试玩结果。「创作现场」打开由隐藏的 side 模型实时制作的连续动画影片。模型根据真实事件编排角色、布局、镜头和动作，按顺序追加到同一条时间轴。暂停保留当前帧，拖动回看，点击角色查看当前叙事位置对应的任务与通信记录；最新按钮从已生成内容末尾三秒继续播放。输入框上方显示本轮基础版本，可一键选用最新草稿。对话区支持停止和重试，舞台支持显式发布。任务历史显示游戏名、版本号、状态、请求摘要和时间，选择可玩的历史任务会切换舞台。 |
| Play | 大舞台、玩法提示、开始/结束/重启/全屏/返回。点击画布可使用键盘，扬声器图标切换音效。舞台工具栏的信息按钮打开浮层，显示版本、远端 manifest、首帧耗时和遥测。 |

桌面优先，深色背景、清晰高亮、可读的状态和键盘焦点；画面与操作是主要视觉，不用工程日志占据游戏区。小屏布局纵向缩放；键盘游戏提示桌面优先。附件保留在对应聊天消息中，上传完成才提交。

界面以真实游戏画面作为主视觉，使用 `#101019` 背景、`#181724` 内容面、`#383348` 分隔线、`#b6a4ff` 操作色、`#b3afc6` 辅助文字和 `#91e8ba` 成功状态。中文使用系统无衬线字体栈；大标题、作品名与辅助说明分别承担入口、识别和操作解释。图片声明尺寸，首页预览优先加载，作品列表图片延迟加载。

创作台展示「描述玩法 → 试玩调整 → 发布分享」三步流程。灵感按钮填入可继续修改的玩法说明并聚焦输入框。Enter 换行，Ctrl/⌘ + Enter 发送；中文输入法组字期间保留编辑状态。附件展示图片缩略图、文件名与用途，支持打开原素材、移除、拖放提示、逐文件上传状态和就地错误说明。聊天在接近底部时跟随新回复，查看旧消息时保留阅读位置。发布表单打开后聚焦标题，成功提示提供公开游戏入口。

创作现场采用持续的 SVG 场景和绝对时间关键帧。片段之间继承元素与末态，画面按时间连续绘制；后台模型完全隐藏。首段就绪后以 1.5× 开始播放，后续内容追加时保留播放位置；缓冲耗尽显示「正在续接影片」，生成到达后接续播放。新动作以短镜头编排；旧长片段按比例加快播放，提供最高 4× 倍速。影片时间由实际事件的叙事编排决定，成员详情按对应事件序号筛选。影片失败保留已完成内容，并独立于游戏生成结果。作者结合当前请求、所选游戏设定与最近对话确定主题，首段定义背景、正文色、强调色和视觉手法；后续沿用该视觉语言。创作现场以真实成员分工与成果交接为叙事主线。每位本批参与者有可辨认的角色或工作组、真实姓名和负责事项；游戏主题提供配色与工作道具。位置、角色形象和连续交接动作由模型实时设计。

小屏导航分为品牌/账户和页面入口两行，创作台提供随滚动保留的「编写玩法 / 查看草稿」入口；主要按钮的触控区域至少 44 px。各页提供跳到正文的键盘入口和可见焦点，路由切换后聚焦正文。交互动效遵循减少动态效果偏好。设计方法来自 [Anthropic frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md) 的主题视觉、内容层级和截图复核，以及 [Vercel Web Interface Guidelines](https://github.com/vercel-labs/agent-skills/blob/main/skills/web-design-guidelines/SKILL.md) 的键盘、表单、图片尺寸和响应式规则。[交互验收](evidence/interaction-design/validation.json)

草稿交付前会在独立浏览器执行实际试玩步骤，核对所声明的得分或胜负结果，并重新开始复测同一路径。简单的短目标优先验证结算，较长玩法可验证可达成的得分。主创依据具体失败步骤安排调整，创作者在「创作现场」点击试玩成员即可查看各步结果。游戏通过 SDK 上报胜负时，舞台同步显示「挑战成功」或「挑战结束」，舞台的「重新开始」创建新的游戏实例。结算后按 Enter 或点击画面会创建并开始新一局，清空分数和结算状态。

### 多轮创作示例

1. 用户：「做一款赛博朋克飞船躲避激光的游戏」，附主角图和 `rules.md`。Architect 理解图像和规则，Builder 编写游戏，Verifier 和 Visual Critic 检查实际画面，Repairer 定向修复。
2. v1 通过后右侧试玩，用户发布 v1。
3. 用户在同一对话发「速度提高 20%，加护盾道具和背景音效」。系统选中 v1，读取其真实代码、素材和 spec，在工作区增量编辑，生成 v2 草稿。运行中继续展示可玩 v1，成功后切换到 v2 预览，可手动切回旧版本。
4. 用户试玩 v2 并明确发布；公开指针从 v1 切换到 v2。已打开的 v1 会话不被打断。

### 从历史消息继续

每条用户要求提供「编辑」，点击后进入可修改的草稿状态，原文和附件带入输入框，舞台展示该要求发送前的基础版本。输入框底部并列提供「取消」和「保存并重新生成」：取消恢复此前未发送的文字、附件和舞台版本，保存后发起生成任务。修改首条要求时从空工作区开始。每条可玩结果提供「从这里继续」，以该回复对应的游戏版本作为起点，输入新的要求即可继续。起点在对话中高亮，输入框显示来源与基础版本。

提交创建新的任务、版本与对话分支。模型上下文沿起点的父消息链读取，对话显示当前任务的祖先记录及当前结果。任务历史显示「改写分支 / 继续分支」和基础版本，选择原任务可打开完整原分支。消息、任务和版本分页加载，较早的消息也可选用。编辑草稿及起点在当前标签页按账户和游戏保存，刷新或从大厅返回后恢复。当前游戏另有任务生成时可先准备编辑，完成后提交。

聊天不是静态表单；消息、附件和生成任务在服务端持久化。每轮都选定 baseVersionId（首轮为空）；Agent 必须读取旧代码并保留未要求变更的功能。用户也可明确要求全新玩法；仍在同一 Game 下生成新 Version。离开创作台再从导航返回时，恢复当前标签页上次打开的游戏、任务和试玩版本。首次打开创作台时，优先进入进行中的任务，其次进入最近任务。「新建游戏」打开单独的创作草稿。未发送的玩法说明与已上传的附件引用按账户和游戏保存在当前标签页。只有 owner 可查看草稿、修改和发布；普通玩家只能玩公开版本。历史已发布版本可由明确版本地址读取；撤销后拒绝新源站请求。

## 3. 六容器架构

单 TypeScript monorepo；API 与 Runtime Gateway 合并进程、分监听端口和路由权限。Verifier 独立。无需单独 init、Redis 或微服务治理。

```mermaid
flowchart LR
    U[浏览器] --> W[web: React + 反代]
    W --> A[api: Auth/Create/Publish/SSE]
    U --> F[隔离 iframe]
    F --> R[api 内的 Runtime 监听器]
    A --> P[(postgres)]
    R --> P
    A --> S[(rustfs)]
    R --> S
    P --> K[worker: Agent Harness]
    K --> M[Responses API]
    K --> S
    K -->|内部 HTTP 提交候选| V[verifier: Playwright]
    V -->|JSON + 截图| K
```

| 服务 | 责任 | 不负责 |
|---|---|---|
| web | React/Vite 构建，静态站、反代 `/api`、SSE 不缓冲 | 执行生成任务或持模型密钥 |
| api | 账户、素材、聊天、任务入库、SSE、发布；第二端口 Runtime 读取 | 模型长请求、执行 game.js |
| worker | 唯一实例，异步领取、Agent 循环、验证调用、打包和提交 | 直接执行生成 JS 或自动发布 |
| verifier | 仅内部 HTTP；临时目录、浏览器、结构化报告和两张截图 | 模型/数据库/对象存储凭证、业务 API |
| postgres | 账户、聊天、Job、版本、事件、发布指针 | 游戏文件字节 |
| rustfs | 真实上传素材、不可变 bundle、报告截图 | 决定业务权限与发布状态 |

Compose 启动：API 负责幂等迁移、建桶、seed 后健康就绪；Worker 等 API 就绪后启动。Postgres/RustFS 使用持久卷。`app_net` 用于 API/Worker/存储/Web；`verify_net` 为 `internal: true`，仅 Worker 和 Verifier 加入，Verifier 不连接 app_net、不发布端口，Worker 不在验证网提供业务监听器。Worker 双网卡只用于发起受控验证请求。验证器 HTTP 接收候选字节，不共享 volume。

本地主站 `localhost:3000`，Runtime `127.0.0.1:4100`；两种主机名防止主站 Host-only Cookie 混入游戏入口。云端用 HTTPS 主站和独立 Runtime 主机名；不得将业务 API 路由挂到 Runtime 监听器。具体隔离见 03。

云端 Compose 使用 `compose.cloud.yml` 为六项服务增加 Caddy 入口，分别代理主站和 Runtime 域名，并管理 HTTPS 证书。当前 Demo 主站为 `https://arcade.liyinlong.me`，Runtime 为 `https://games.liyinlong.me`。数据库、对象存储和验证器保留内部网络连接，创作账户由部署配置指定。启动方式见 [云端 Demo 部署](05-execution-and-delivery.md#云端-demo-部署)。

## 4. 核心数据流与不变量

```mermaid
sequenceDiagram
    participant C as 创作者
    participant A as API
    participant D as PostgreSQL
    participant W as Worker
    participant V as Verifier
    participant S as RustFS
    C->>A: 上传图片/文档，提交对话消息+baseVersion
    A->>D: 事务创建 ChatMessage/Job/Version
    A-->>C: 202 jobId
    W->>D: SKIP LOCKED 领取
    W->>W: 主创决策→动态专家→实际检查反馈
    W->>V: 候选 bundle
    V-->>W: 运行报告+截图
    W->>W: Visual Critic；必要时 Repairer 后复验
    W->>S: 上传通过的完整不可变版本
    W->>D: 事务 ready+succeeded+事件
    D-->>A: 持久事件
    A-->>C: SSE 进度/草稿入口
    C->>A: Publish(versionId, expectedRevision)
    A->>D: 原子切换公开指针
    A-->>C: Home / Play 可见
```

- 业务真相在 PostgreSQL，字节在 RustFS。上传完整且验证成功后才提交 `ready`；允许未引用对象，不允许 ready 指向半包。
- `Game` 与不可变 `GameVersion` 分离。每次生成/重试使用新版本；发布只切指针与元信息。Play 固定启动时的公开 versionId。
- Worker 持有 PostgreSQL advisory lock 保证单实例，使用短事务 `FOR UPDATE SKIP LOCKED` 领取任务。状态提交校验取消和期限。重启时处理遗留任务，用户可发起新任务重试。
- SSE 读数据库持久事件。创作台按实际阶段显示「正在构思玩法」「正在制作游戏」「正在准备试玩」，任务详情保留模型操作与验证证据。
- 生成代码仅在隔离浏览器执行；固定外壳和 SDK，不允许后端 eval；资产和草稿均校验 owner。

## 5. 技术选型（ADR）

| 选择 | 本次理由与取舍 |
|---|---|
| React/Vite、Fastify、TypeScript、Zod | 共享契约、快速联调；Web 与 API 同源。 |
| PostgreSQL 16、Drizzle | 用户/任务/版本事务；短事务队列够用，避免额外 Redis 双写。 |
| RustFS + AWS S3 SDK adapter | 本地真实对象存储、简单 Compose；支持本项目所需 Put/Get/Head/List/Delete，先做兼容探针，不绑定存储内部路径。 |
| 轻量自研 Harness | 主创逐步决定专家任务、职责及输入依赖，Worker 限定工具能力并执行固定质量门禁；比引入通用多 Agent 平台更易控权限和证据。LangGraph JS 有成熟状态/持久化功能，可后续替换角色执行层；OpenClaw/Hermes/Pi/Codex 优先用于研发协作，不把研发工具当产品 Agent。 |
| Canvas 2D + SDK + 可选 HUD/本地模块 | 降低运行门槛同时开放完整玩法、音效、粒子、界面表现；比任意 HTML/依赖更易安全验证，未来可扩展 Phaser 等固定引擎。 |
| Playwright + 独立内部 HTTP Verifier | 无共享卷与多角色 IAM 调试；得到可复现错误和截图反馈。 |
| SSE + 持久事件 | 实时更新创作进度，断线后补读；不引入 WebSocket 消息系统。 |

参考：[RustFS Docker](https://docs.rustfs.com/en/installation/container/docker)、[PostgreSQL SELECT/locking](https://www.postgresql.org/docs/16/sql-select.html)、[LangGraph JS](https://docs.langchain.com/oss/javascript/langgraph/overview)、[MinIO 仓库](https://github.com/minio/minio)。
