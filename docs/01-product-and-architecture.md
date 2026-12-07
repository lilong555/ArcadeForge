# 01 产品与总体架构

## 1. 产品主张与交付边界

把一句创意变成可玩、可改、可分享的游戏。ArcadeForge 不是模板换皮生成器，也不是通用 Coding IDE。玩家打开首页即可游玩；创作者用对话与附件给出想法，直接在舞台上试玩并连续迭代，无需写代码。

| 优先级 | 范围 |
|---|---|
| P0 核心 | 邮箱注册/登录/退出；匿名 Home/Play；Chat + Live Stage；文字+图片 Vision+文本/规则文档；真实多 Agent（Architect、Builder、Visual Critic、Repairer）；静态/浏览器门禁、视觉自检、自动修复展示；SSE；多轮增量编辑、预览、显式发布、版本不覆盖；三款可玩示例（2 fixture + 1 真实 Create 导出）；真实 RustFS/DB 动态加载；Play 性能与遥测；文档 Skill；Compose、源码与交付证据。Google/GitHub 双方完整接入设计。 |
| P0 扩展目标（人工审核页已提升） | 至少一个 OAuth provider 真实接通；任务历史及版本选择 UI；实际云端 Demo（环境及凭证可用时）。优先保证核心，遇外部阻塞如实报告，不做假 OAuth 或假部署。 |
| P1 | 15 秒以内短视频关键帧、第二个 OAuth provider、更多游戏与 Remix、更多视觉回归。 |
| P2 | 3D/多人联网、排行榜和商业化、复杂推荐/运营、分布式队列和调度、Kubernetes、生产级敌对多租户隔离。 |

题面允许明确标注的局部 Mock；本项目以实际 Create 和真正可玩结果为核心，不能将 Mock 算作真实生成或发布。两天中先交付垂直闭环，而非搭建全套基础设施。

本地六服务交付包含公开试玩、注册登录、对话创作、版本历史和任务历史。默认导入两款 fixture 与一款真实 Create 导出。Google 和 GitHub 的登录回调由 `apps/api/src/oauth.ts` 处理，启用条件和真实回调状态见验收记录。

## 2. 用户旅程与界面

**玩家：** 访客 → Home 游戏画廊 → 点击游戏 → Play 从数据库指定的对象存储版本动态加载 → 操作/结算/再来一局 → 返回首页。

**创作者：** 登录 → Create 对话输入（文字、参考图片、玩法文档）→ SSE 观察 Agent 动作、验证和修复 → 右侧可玩草稿 → 聊天修改 → 新版本草稿 → 确认标题/简介/封面 → 显式发布 → Home 与 Play。

| 页面 | 产品体验与必须状态 |
|---|---|
| Auth | 同一登录/注册容器；登录后回到原目标页；刷新保持 session；退出；错误清晰；实际启用的 OAuth 才展示入口。 |
| Home | 深色游戏画廊；卡片封面、标题、简介、作者、标签、发布时间来自 API；加载骨架、空态、错误重试；访客直接 Play。 |
| Create | 左栏是持续聊天记录、可编辑输入框、拖放/上传附件及用途；右栏是响应式可玩舞台和版本切换；Agent 轨迹、截图、改动摘要、日志折叠展开；有取消、失败重试、发布、历史。 |
| Play | 大舞台、玩法提示、控制焦点、开始/结束/重启/返回；显示元信息、文件加载、首帧、异常；诊断抽屉展示版本、远端 manifest、首帧耗时和遥测。 |

桌面优先，深色背景、清晰高亮、可读的状态和键盘焦点；画面与操作是主要视觉，不用工程日志占据游戏区。小屏布局纵向缩放；键盘游戏提示桌面优先。附件保留在对应聊天消息中，上传完成才提交。

### 多轮创作示例

1. 用户：「做一款赛博朋克飞船躲避激光的游戏」，附主角图和 `rules.md`。Architect 理解图像和规则，Builder 编写游戏，Verifier 和 Visual Critic 检查实际画面，Repairer 定向修复。
2. v1 通过后右侧试玩，用户发布 v1。
3. 用户在同一对话发「速度提高 20%，加护盾道具和背景音效」。系统选中 v1，读取其真实代码、素材和 spec，在工作区增量编辑，生成 v2 草稿。运行中继续展示可玩 v1，成功后切换到 v2 预览，可手动切回旧版本。
4. 用户试玩 v2 并明确发布；公开指针从 v1 切换到 v2。已打开的 v1 会话不被打断。

聊天不是静态表单；消息、附件和生成任务在服务端持久化。每轮都选定 baseVersionId（首轮为空）；Agent 必须读取旧代码并保留未要求变更的功能。用户也可明确要求全新玩法；仍在同一 Game 下生成新 Version。任务刷新后恢复，取消不自动发布。只有 owner 可查看草稿、修改和发布；普通玩家只能玩公开版本。历史已发布版本可由明确版本地址读取；撤销后拒绝新源站请求。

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
    W->>W: Architect→Builder→静态检查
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
- SSE 读数据库持久事件；模型操作、截图和修复来自真实执行，不使用伪百分比。
- 生成代码仅在隔离浏览器执行；固定外壳和 SDK，不允许后端 eval；资产和草稿均校验 owner。

## 5. 技术选型（ADR）

| 选择 | 本次理由与取舍 |
|---|---|
| React/Vite、Fastify、TypeScript、Zod | 共享契约、快速联调；Web 与 API 同源。 |
| PostgreSQL 16、Drizzle | 用户/任务/版本事务；短事务队列够用，避免额外 Redis 双写。 |
| RustFS + AWS S3 SDK adapter | 本地真实对象存储、简单 Compose；支持本项目所需 Put/Get/Head/List/Delete，先做兼容探针，不绑定存储内部路径。 |
| 轻量自研 Harness | 四个明确角色和有限修复，代码驱动阶段、模型决定工具；比引入通用多 Agent 平台更易控权限和证据。LangGraph JS 有成熟状态/持久化功能，可后续替换角色执行层；OpenClaw/Hermes/Pi/Codex 优先用于研发协作，不把研发工具当产品 Agent。 |
| Canvas 2D + SDK + 可选 HUD/本地模块 | 降低运行门槛同时开放完整玩法、音效、粒子、界面表现；比任意 HTML/依赖更易安全验证，未来可扩展 Phaser 等固定引擎。 |
| Playwright + 独立内部 HTTP Verifier | 无共享卷与多角色 IAM 调试；得到可复现错误和截图反馈。 |
| SSE + 持久事件 | 低成本、实时呈现 Agent 行为，断线后补读；不引入 WebSocket 消息系统。 |

参考：[RustFS Docker](https://docs.rustfs.com/en/installation/container/docker)、[PostgreSQL SELECT/locking](https://www.postgresql.org/docs/16/sql-select.html)、[LangGraph JS](https://docs.langchain.com/oss/javascript/langgraph/overview)、[MinIO 仓库](https://github.com/minio/minio)。
