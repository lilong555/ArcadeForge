# 04 数据、REST/SSE 与遥测

## 1. 十二张核心表

PostgreSQL 16 使用 `packages/db/migrations/001_initial.sql` 初始化，`002_coordinator_role.sql` 扩展主创角色，`003_conversation_branches.sql` 建立消息父链和分支来源，`004_crew_films.sql` 建立影片任务与追加片段。Drizzle 运行固定迁移，参数化 `pg` 查询处理事务。UUID 为主键，时间用 UTC timestamptz，边界 JSON 数据使用共享运行时校验。下表列核心字段，常规 created_at/updated_at 省略；索引以核心查询为准。

| 表 | 核心字段 | 约束与语义 |
|---|---|---|
| users | id, email_norm, password_hash nullable, display_name | email_norm unique；仅 OAuth 用户可无密码。 |
| sessions | id, user_id, token_hash, expires_at, revoked_at | token_hash unique；cookie 原始随机 token，不写日志。 |
| oauth_accounts | id, user_id, provider, provider_subject, provider_email, email_verified | unique(provider, provider_subject)；不按邮箱自动绑定。 |
| games | id, owner_id, title, description, tags, status, published_version_id, revision, seed_key, published_at | draft/published/archived；seed_key unique，owner 索引、published_at 索引；发布指针与 version 归属一致。 |
| game_versions | id, game_id, version_no, base_version_id, status, artifact_prefix, manifest_sha256, manifest_json, game_spec, verification_summary, provenance_kind/json, released_at, revoked_at | unique(game_id,version_no)；building/ready/failed；ready 产物不可变；fixture/live/imported_live/mock 明确区分。 |
| chat_messages | id, game_id, role, text, attachments_json, job_id nullable, version_id nullable, parent_message_id nullable, history_source_id nullable, history_mode nullable | user/assistant；按父链读取分支；同游戏父引用/来源外键；unique(job_id,role)；history_source_id 与 edit/continue 模式同时保存。 |
| assets | id, owner_id, kind, status, object_key, original_name, mime, bytes, sha256, width/height nullable, usage, error_code | image/document；ready 后不改内容；owner、object_key 索引；原文件名不构造路径。 |
| generation_jobs | id, owner_id, game_id, version_id, base_version_id, client_request_id, retry_of_job_id, input_json, status, stage, cancel_requested, deadline_at, started_at, finished_at, model_calls, repair_count, usage_json, error_code/summary | unique(owner_id,client_request_id)、unique(version_id)；输入含附件用途和历史快照；status/created_at 索引。 |
| agent_runs | id, job_id, role, status, model, prompt_version, output_json, usage_json, duration_ms | 四种角色；独立上下文/真实执行记录，失败亦保留。 |
| agent_events | seq bigserial, job_id, run_id nullable, kind, stage, summary, payload_json, created_at | seq 为 SSE event id；索引(job_id,seq)；持久动作/报告/终态，密钥不入库。 |
| crew_film_jobs | job_id PK/FK, status, last_source_seq, model, model_calls, reported_tokens, failures, retries, error_code, deadline_at, next_attempt_at | 隐藏影片任务，独立预算、有限恢复与重试；随源任务删除。 |
| crew_film_clips | id identity, job_id FK, source_seq, start_seconds, clip_json, model_request_json | unique(job_id,source_seq)，校验后追加；模型记录保留请求编号、耗时与用量；紧凑编排附带 format=compact-v3、视觉指导内容 SHA-256、本批实际参与者、原始事件数、摘要数与每次浏览器审片结果。 |
| play_sessions | id, game_id, version_id, user_id nullable, client_token_hash, started_at, expires_at, first_ready_at | 固定启动时的已发布版本；匿名用户可玩。 |
| play_events | id, play_session_id, seq, event_type, elapsed_ms, payload_json, received_at | unique(play_session_id,seq)，重复不计数；游戏分数非可信。 |

`generation_jobs.input_json` 冻结素材引用，P0 不提供永久删除素材接口，附件移除仅修改未提交表单，避免另建关联表和 GC 复杂度。游戏发布必须验证所属版本，可用复合外键 `(game_id,id)`；发布版本 ready 且未撤销。版本号分配锁 game 行；每用户活跃额度检查锁 user 行。JSON 中的权限关联仍由事务校验。

## 2. 任务、版本与发布事务

**提交：** Session/Origin/Schema → user 行锁 → 查同一 `clientRequestId`（同一次逻辑提交返回原 Job；输入不一致 409）→ 检查活动 Job 数 → 新建 Game 或验证 owner、baseVersion、资产 → 分配 versionNo → 写 user chat、building Version、pending Job、accepted 事件 → 提交。无需规范化 request_hash。HTTP 202 仅表示受理。

**领取：** 单 Worker 剩余槽位时在短事务使用：

```sql
WITH picked AS (
  SELECT id FROM generation_jobs
  WHERE status='pending' AND deadline_at>now()
  ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
)
UPDATE generation_jobs j SET status='running', started_at=now(), stage='ingesting'
FROM picked WHERE j.id=picked.id RETURNING j.*;
```

事务提交后执行模型，不持长锁。只有一个 Worker 副本；启动先处理遗留 running，不能并行启动第二个 Worker 或滚动重叠。周期扫描 pending 过期。running 取消由 API 置 flag；Worker 单写者负责后续取消终态，检查总预算、deadline、cancel_requested。API pending 取消与领取竞争通过同一行事务解决。上传完成后 finalizing 事务锁 job，重新检查 status、取消、deadline；写 Version ready、artifact/manifest/verification、Job succeeded、assistant chat、terminal 事件。任何失败仅 building→failed；用户重试新 Job/Version。无自动重领，避免旧执行者覆盖新任务。DB/S3 没有共同事务，上传成功 DB 失败留下未引用对象，不能公开半包。

**发布：** owner、game、version 归属、ready/未撤销、expectedRevision 校验 → game 行短锁 → 原子更新元数据、published_version_id、revision++、published_at；首次发布设置 released_at。相同版本和元数据重复请求返回当前结果；其他过期 revision 返回 409。草稿不进 Home；Play 固定启动版本，历史公开版本仍可读取。撤销仅影响新请求。

## 3. REST API

主站同源 `/api`。写接口检查 Session（注册/登录与匿名 Play 除外）、Origin、输入 Schema、owner；错误 `{error:{code,message,retryable},requestId}`。返回 401 未登录、404 资源不可见、409 状态/版本/幂等冲突、413/415 上传限制、429 活跃任务/限流、503 依赖不可用。前端错误态明确，禁止用本地模板掩盖存储或模型失败。

邮箱按浏览器 `type="email"` 的格式校验，服务端移除首尾空白并转为小写。注册需要 1–48 字符的昵称和 8–128 字符的密码。登录接受 1–128 字符的密码并核对账户凭据。账户字段不符合要求时，API 返回对应字段的提示。

大厅客户端一次执行一个分页请求，追加时按游戏 ID 去重；翻页失败保留已有结果和失败 offset，重试从该页继续；离开页面取消在途读取。创作素材按文件顺序上传并逐项保存引用，界面展示进度、缩略图和用途；失败后已保存的素材引用与玩法草稿继续保留。快捷发送复用表单提交与既有幂等请求 ID。

| 方法与路径 | 请求/响应要点 |
|---|---|
| POST /api/auth/register | email,password,displayName → user + Cookie |
| POST /api/auth/login | email,password → user + 轮换 Cookie |
| GET /api/auth/session | user / 401 |
| GET /api/auth/providers | 返回已启用的 OAuth 服务商 |
| GET /api/config | 返回当前环境是否开放创作 |
| POST /api/auth/logout | 撤销当前 session，204 |
| POST /api/assets | multipart file,usage → assetId/kind/status/previewUrl；私有 GET /api/assets/:id/content |
| GET /api/games | 仅公开已发布游戏，分页：title,description,coverUrl,author,tags,publishedAt,playUrl |
| GET /api/games/:id | 公开游戏或 owner 草稿、revision/当前公开版本 |
| GET /api/games/:id/chat?jobId=&offset=0 | owner，指定任务祖先对话，省略 jobId 取最新任务；每页 100 条及 nextOffset；消息含附件、jobId/versionId/baseVersionId/versionNo/parentMessageId/historyFrom/createdAt |
| GET /api/games/:id/versions | owner，版本列表与状态/来源 |
| POST /api/jobs | `{clientRequestId,gameId?,baseVersionId?,message,assets:[{assetId,usage}],retryOfJobId?,historyFrom?:{messageId,mode:"edit"\|"continue"}}` → 202 `{jobId,gameId,versionId,status}`；首轮 gameId/baseVersionId 空 |
| GET /api/jobs | owner，任务历史，每页 50 条及 nextOffset；含版本号、基础版本号、historyFrom、游戏名称、请求摘要及创建时间 |
| GET /api/jobs/:id | owner，状态/阶段/取消标志/预算计数/输出/错误 |
| POST /api/jobs/:id/film | owner + Origin；按需创建/复用影片，`{retry:true}` 对失败影片有界重试，202。 |
| GET /api/jobs/:id/film?afterId=0 | owner；返回 status、errorCode、按 ID 递增的 clips（最多32项）；片段含 id、sourceSeq、start、clip，供前端追加。 |
| GET /api/jobs/:id/events?afterSeq=0 | owner，分页历史事件（断线补读及诊断） |
| GET /api/jobs/:id/stream?afterSeq=0 | owner，SSE，见下节 |
| POST /api/jobs/:id/cancel | pending 直接取消；running 进入取消中，最终由 Worker 提交 canceled |
| POST /api/games/:id/versions/:vid/preview-token | owner + ready；runtimeUrl,manifestUrl,manifestSha256,expiresAt |
| POST /api/games/:id/publish | `{versionId,expectedRevision,title,description,tags}` → `{gameId,publishedVersionId,revision,publishedAt,playUrl}` |
| POST /api/games/:id/play-sessions | 允许匿名，限流；返回固定 versionId/runtimeUrl/manifestUrl/manifestSha256/playSessionId/clientToken/controlsHint |
| POST /api/play-sessions/:id/events | Bearer clientToken；批量或单 `{seq,eventType,elapsedMs,payload}`，返回去重确认 |

`historyFrom` 要求同时提供 gameId，并与 retryOfJobId 互斥。edit 选择用户消息，基础版本取原任务，父消息取原消息的父引用；continue 选择主创回复，基础版本取该回复产物，父消息取该回复。显式 baseVersionId 冲突返回 409，来源不可见或基础版本不可用返回 404。每次追加一条新用户消息，历史来源独立保存；Worker 完成后将主创回复接在本次用户消息之后。API 用递归查询冻结最近十二条祖先消息，按根到叶排序。

`retryOfJobId` 指终态失败/取消的同 owner 同 Game 任务。重试继承原任务的基础版本、父消息和分支来源，沿原父链提取上下文，并复用原文与附件（可显式提供新文案和附件）。旧任务重试也采用迁移后的父链。baseVersionId 表示实际源码来源，须同游戏 ready 且有效。消息和附件均保存；模型输出的游戏元数据为发布表单默认值，用户确认后保存。日志只写脱敏摘要。

Runtime 第二监听器仅 `GET/HEAD /g/:gameId/v/:versionId/:path` 和 `/preview/:token/g/:gameId/v/:versionId/:path`；按 DB 版本映射 RustFS，固定 manifest 自举，其他文件必须在 files 中；已发布/短期预览校验、MIME/CORS/CSP 见 03。不提供任意 URL 代理或目录枚举。

## 4. SSE 持久进度

`GameSpec.testActions` 支持 `key_press`、`key_hold`、`pointer_click`、`wait`、`expect_score` 和 `expect_game_over`，最多 12 项。`wait` 的 durationMs 为 50–2000；`expect_score.minimum` 为有限正数且最大 1e9；`expect_game_over.outcome` 为 win/lose，并位于计划末尾。旧 GameSpec 的基础操作记录保持可读；新设计与旧设计首次补充使用更严格的 `gameplayTestSchema`，要求至少一项输入和结果断言，持续按键及等待累计最多 12 秒。

Verifier 报告保留既有 `checks` 与 `errors` 字段，每条检查含 name、passed、summary。检查覆盖 ready、逐步操作与断言、interaction、restart_ready、restart_reset 和 restart。结果以 `verification_passed/verification_failed` 的 `payload.checks` 持久化并推送，创作现场的试玩成员显示对应检查与错误。成功版本的 verification_summary 保存同一检查报告。结果断言失败返回 `gameplay_expectation_failed`，包含具体步骤、期望值与观测值；主创和调整专家获得相同反馈。

`SSEEvent` 类型见共享契约；每条包含 seq/jobId/runId?/kind/stage?/summary/payload?/createdAt。事件 kind: `job_accepted/stage_started/agent_started/agent_finished/crew_spawned/crew_handoff/tool_completed/verification_failed/verification_passed/visual_reviewed/repair_started/artifact_committed/job_succeeded/job_failed/job_canceled`。payload 保存限长的工具、角色、改动路径、错误码、截图 ID、修复轮数、交接产物及可读摘要。`crew_spawned` 记录任务内唯一的 `agent-N` 身份、名称、职责、验收条件、工具能力和前序任务 ID。角色事件中的 `agentId` 关联具体专家实例，`agent_runs.output_json.agent` 保留完整委托。`crew_handoff` 记录发出方、接收方、实际交接内容的简述及可选证据引用。创作现场通过已有的任务事件查询和 SSE 恢复记录，历史任务按实际存在的角色事件展示。协作直播按 `createdAt` 和有序 `seq` 还原同一画面的历史状态，任务终态以持久终态事件更新；已有序号用于去重。播放器通过受限数据通道原地接收状态，暂停持续接收后续记录。成员详情只使用播放位置已出现的事件，工具失败的 `detail` 和静态检查 `errors` 提供具体反馈。

```text
id: 42
event: agent_event
data: {"seq":42,"jobId":"...","kind":"verification_failed","stage":"browser_check","summary":"初始化失败：未定义变量","createdAt":"..."}

```

- Fastify SSE `Content-Type: text/event-stream`、no-cache、保持连接；Web 反代禁缓冲/压缩，定期发送 comment heartbeat。EventSource 同源带 session；不把登录 token 拼到 URL。
- 服务端先按 `(job_id,seq>cursor)` 查询持久历史，再持续查询新事件并送出，或 DB 通知唤醒查询；通知不是真相源。终态后读完 terminal event 再关闭。`Last-Event-ID` 与 afterSeq 取实际已接收边界；重连继续补齐，前端按 jobId+seq 去重。创作台刷新或返回时重新读取任务状态，运行中的任务从持久 SSE 补读，界面阶段只向前更新。终态到达后重新读取对话和版本。
- seq 用数据库自增 ID，而非每任务行锁计数器。**保证同一 Job 事件只由一个活跃写者顺序提交**：创建事务先写 accepted；pending 取消在领取前由 API 终止；领取后只有 Worker 写事件，运行中 API 仅置 cancel_requested；Worker 启动处理旧任务时旧进程已经退出。跨 Job seq 的间隔无关。所有终态更新与最后事件同事务，避免同 Job 乱序提交导致 afterSeq 漏读。
- 网络中断保留对话/最后草稿，提示重连；不将传输失败标成 Job failed。诊断报告与截图通过 owner 授权的 `/api/jobs/:id/evidence/:evidenceId` 读取，SSE 只传 ID/摘要。

协作画面分别记录角色首次出现时间、每次交接时间和镜头目标变化；连线测量在接收数据时完成，各帧按时间计算插值。角色入场为 550 ms，交接光点为 950 ms，镜头为 650 ms。后续状态事件保留已有过渡的进度，同批多个交接各自显示光点；直播时钟保留 1 秒缓冲，暂停、回看与成员详情共用同一游标。减少动态效果时直接展示对应时刻的状态。

## 5. Play 加载优化与诊断抽屉

从 Home 进入 Play 时由 API 返回固定版本的 manifest 与 runtime URL。根据 manifest 立即并行预取入口及声明图片（同版本、无凭据、CORS），浏览器缓存复用；SDK 加载图片并报告真实 READY。主站显示「元信息 / 游戏文件 / 初始化 / 可玩」四阶段，不用虚构百分比。公开静态 payload 使用版本化 immutable 缓存，入口和 manifest 重校验；预览不缓存。资源失败显示重试与返回，重启换 loadId。结算后的 Enter 与画布点击通过受校验的 RESTART 消息触发同一重开流程，清空宿主分数与结算并开始新一局。

| 指标/事件 | 计算或语义 |
|---|---|
| load_started / ready | 宿主开始加载、收到合法 READY；`performance.now()` 差为首帧耗时 |
| load_failed / runtime_error | manifest/资源/READY 超时或 SDK ERROR，保留 versionId 与 error code |
| score / game_over / exit | 来自合法消息或宿主操作；仅展示/诊断，不用于可信计费/排名 |
| play_ready_count | 每 playSession 首次 READY 去重；不是 UV |
| 生成成功率 | succeeded/(succeeded+failed)，按真实 Job 终态，取消单列 |
| 首验/修复成功率 | 首候选通过比例；进入修复后 succeeded 比例，真实/故障注入分开 |
| 阶段耗时/首帧 P50/P95 | 服务端阶段记录；客户端首帧按样本数统计，冷/热缓存分开 |

Play 抽屉展示 `versionId`、真实公开 manifestUrl、首帧 ms、实时事件列表和失败原因；预览 URL/token 不直接暴露。服务端日志关联 requestId/jobId/runId/versionId/playSessionId/loadId、时延与 S3 object_key（内部脱敏）。演示用浏览器 Network、DB 查询、存储对象与 UI 指标相互对账。客户端埋点通过每 session 独立 token、seq 去重、限制事件 payload/速率，禁止泄露业务 session。真实测量后填数据，不预设加速百分比。

## 6. Google 与 GitHub OAuth（设计 + 一个真实接通目标）

| 项目 | Google | GitHub |
|---|---|---|
| scope | openid email profile | read:user，确需时 user:email |
| 稳定主体 | 验证后的 OIDC `sub` | 官方 `/user` 返回的稳定用户 id |
| 验证 | 官方库/JWKS 检查签名、iss/aud/exp/nonce，检查 email_verified | access token 调官方 user API；必要时查 verified emails |
| token | 仅登录使用，不长期存 refresh token | 不申请 repo scope，不长期保留 token |

路径 `GET /api/auth/oauth/:provider/start` 和 `/callback`，绑定由已登录用户 POST `/api/auth/oauth/:provider/link` 发起。start 验证 provider/redirectURI/本站 next，生成随机 state、PKCE S256、短期 HttpOnly 浏览器绑定 Cookie；Google 另设 nonce。单 API 实例可用服务端 TTL Map 保存授权事务（10 分钟，一次性消费；重启后重新登录），生产迁移共享存储。callback 核验 state/浏览器/期限/一次消费，服务端交换 code、核验身份，按 `(provider,provider_subject)` 查询/创建账户、轮换 Session，安全跳转本站。未关联且邮箱已存在时，先登录原账号主动绑定，不自动合并；无可验证邮箱且不支持邮件验证时明确阻止新账户创建。解绑保留至少一种有效登录方式。启动时校验已启用服务商的凭证与本站回调地址。只有显式启用的服务商出现在登录页。实际授权与回调以服务商响应为准。当前本地实接状态见 [验收记录](evidence/local-validation.md)。

OAuth 回调的出站请求保持 12 秒上限。网络超时或中断返回 `oauth_provider_unreachable`，HTTP 失败返回 `oauth_provider_error`，无效 JSON 返回 `oauth_provider_response_invalid`，失效授权码返回 `oauth_code_invalid`；提供方拒绝换取 Token 与身份结构校验分别返回 `oauth_token_rejected` 和 `oauth_identity_invalid`。回调失败消费本次 state 并清理绑定 Cookie，用户从登录页发起新的授权。日志仅记录 provider、token_exchange/identity 阶段、错误码和 requestId；授权码、Token、凭据和提供方原始响应保留在内存请求中。

参考：[Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)、[GitHub OAuth](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)。

云端已启用 GitHub OAuth，使用主站 `/api/auth/oauth/github/callback` 完成授权回调。用户确认登录成功，数据库记录已验证邮箱的 GitHub 身份及有效 Session；公开证据保留提供方和会话计数。[实接记录](evidence/delivery/oauth.json) · [网络恢复与登录复验](evidence/oauth-recovery/validation.json)

独立 Verifier 的内部 `POST /verify-film` 接收 `{clips,requiredMembers}`（requiredMembers 缺省为空），返回 passed、durationMs、samples 和有限 issues（code、元素 ids、测量 detail、片段内 at）。服务忙时返回 429，输入结构错误返回 400。requiredMembers 包含真实成员 id、name、bornSeq，最多 16 项；缺失可辨认角色或姓名时报告 participant_missing。该端点位于验证网络，主站无公开代理。首段 clip.design 保存 background、ink、accent、treatment，旧影片缺省沿用播放器原背景。
