# 02 Multi-Agent Harness：从对话到视觉自愈

## 1. 编排模型

外层是小型确定性状态机；内层是有明确职责、独立上下文和受限工具的 LLM 角色。默认使用题面提供的 `gpt-6.2-sol` Responses API，可共用同一模型。开发阶段用 Codex 等工具写代码，与产品运行时 Agent 完全分开。

```mermaid
flowchart TD
    I[聊天历史 + 图片 Vision + 规则文档 + BaseVersion] --> A[Architect: GameSpec]
    A --> B[Builder: 文件工具循环]
    B --> S{静态硬门禁}
    S -->|通过| V[Verifier: 真实浏览器 + 首帧/操作后截图]
    V --> H{运行硬门禁}
    H -->|通过| C[Visual Critic: 视觉缺陷报告]
    C -->|通过| P[冻结/打包/上传/ready]
    S -->|失败| R[Repairer: 根据错误定向修复]
    H -->|失败| R
    C -->|重大视觉缺陷| R
    R -->|有预算| S
    R -->|耗尽| F[failed + 诊断]
```

Job 状态 `pending/running/succeeded/failed/canceled`；stage 为 `ingesting/planning/building/static_check/browser_check/visual_review/repairing/uploading/finalizing`。角色执行和工具结果持久化为 AgentRun、AgentEvent，通过 SSE 展示。

| 角色 | 输入 | 输出/行为 |
|---|---|---|
| Architect | 聊天历史、用户最新要求、图片（真实 Vision 输入）、文档文本、已选版本 spec/摘要 | `GameSpec`：玩法循环、操作、胜负、画面/配色、素材用途、可执行测试动作；通过 `submit_design` 校验。 |
| Builder | GameSpec、SDK 精简说明、质量标杆、素材清单；迭代时复制旧代码工作区 | 用文件工具生成/增量修改 game.js、可选 hud.css、本地模块，绑定素材，静态检查，交接改动摘要。 |
| Visual Critic | 用户目标、GameSpec、首帧/操作后截图、验证摘要 | 结构化 `VisualReview`：黑屏/遮挡、贴图使用、可读性、操作变化、明确缺陷及修复建议；只评价截图，不能覆盖硬门禁。 |
| Repairer | 当前代码、spec、实际错误栈、截图和缺陷报告 | 定向修改文件，不重写无关功能，不改验证结论；再次提交硬门禁及视觉复验。 |

JobOrchestrator、StaticValidator、Verifier、Packager 为可信代码，不计作 Agent。正常路径至少运行 Architect/Builder/Critic；失败时运行 Repairer。验证成功不是发布成功，Agent 无 publish 工具。

## 2. 多模态与迭代上下文

- 图片：PNG/JPEG/WebP。API 检测真实类型、解码、限制像素/大小、去 EXIF 重编码；RustFS 保存净化后图片。Architect 同时获得图片本身（Responses `input_image`）与 assetId、用途；Builder 用 `bind_asset` 引用真实贴图。视觉参考图可标注仅供风格参考，用户要求作为贴图时必须在产物和画面验证其使用。
- 文档：`.md/.txt/.json`，UTF-8、限制长度，JSON 校验语法；文本作为不可信需求/数据注入 Architect 上下文（不执行、不当作系统指令）。保留 assetId 与引用，原文私有存储；游戏只带必要图片和经过代码实现的规则，不直接公开用户文档。
- P1 短视频：15 秒以内，ffmpeg 抽取 3–4 帧送 Vision；P0 不显示可用的视频入口。
- 历史：每个 Game 一条持久对话，用户消息和 Agent 结果关联 job/version。提交冻结最新消息、选定 baseVersionId、历史摘要和资产用途。首轮从空工作区开始；迭代下载已选 ready 版本中允许编辑的文件及资源，复制到新工作区，提供旧 spec/摘要，Builder 必须实际读取旧代码再编辑。原版本和发布指针不动。明确要求全新设计时才从空玩法重建。

GameSpec 包括 title/summary、genre、玩法循环、操作、胜负、配色/美术、素材绑定和约束测试动作；模型测试动作只是补充，平台固定检查不可删。完整类型见共享契约。

## 3. 工具与模型调用

工具参数严格 JSON Schema（Zod 负责运行时校验），仅允许任务工作区与本任务授权素材。工具实现负责白名单路径、类型、大小、错误摘要；工具循环按顺序等待执行，无需让模型传文件 hash。

| 工具 | 使用角色 | 语义 |
|---|---|---|
| `list_assets` / `inspect_asset` | A/B/R | 读取当前任务素材信息或文档文本 |
| `submit_design` | A | 结构化 GameSpec，通过校验才完成规划 |
| `list_files` / `read_file` | B/R | 查询或读取当前候选文件 |
| `write_file(path, content)` | B/R | 写允许的 game.js、src/*.js、hud.css |
| `replace_in_file(path, oldText, newText)` | B/R | 精确片段替换；零/多处匹配返回可修复错误 |
| `patch_file(path, edits)` | B/R | 依据同一原始文件检查多个唯一、互不重叠的片段，一次提交 |
| `read_reference()` | B | 按需读取 SDK 的参考游戏源码 |
| `bind_asset(assetId, targetPath)` | B/R | 将授权且净化的图片复制到 assets/ |
| `run_static_check()` | B/R | 返回实际解析与文件检查结果 |
| `finish_build(summary)` / `finish_repair(summary)` | 对应角色 | 交接；触发独立验证，不等于通过 |
| `submit_visual_review(review)` | C | 提交缺陷级别、具体证据与修复建议 |

每个 `AgentTool` 声明 name、description、parameters、run；返回 `{ok, code, summary, data?}`。真实工具调用和返回结果写事件，禁止 shell/exec、npm、任意 URL、SQL、对象存储任意 key、修改 SDK/外壳、改变测试结论或发布。路径解析后仍检查根目录、符号链接、目录穿越；文件数量和大小见 03。标准化输出截断并明确标记，错误栈保留关键位置。

角色循环：检查任务状态和总预算 → Responses 请求（带相应角色指令及 tools）→ 解析 `function_call` → 执行白名单工具 → 回传 `function_call_output` 并继续 → 合法终止工具完成 AgentRun。各角色保持独立上下文，交接结构化结果。模型请求保留最近一轮完整的原生函数往返，较早的工具结果以限长摘要供后续调用使用。每次物理请求均记录序号、耗时、模型/返回 request ID（若有）、usage（缺失记 unknown）。不记录隐藏思维链。

### H0 能力探针（真实接口优先）

使用 `pnpm probe:model` 请求题面授权的 Responses API，依次验证文本、原生函数调用与结果回传、图片识别、结构化输出及错误格式。实测请求 ID 与结果见 [本地验收记录](evidence/local-validation.md)。保留脱敏请求 ID、返回摘要。Builder 的生产路径直接采用原生工具调用；不预先实现第二套文本工具协议。若探针失败，优先修复 endpoint、凭证、模型和参数；若明确缺失能力，记录阻塞、向用户确认范围调整，不把视觉理解或工具循环伪装成成功。无密钥时仅 Home/Play 可用；明确的 fixture/fault-injection 用于测试。

## 4. 视觉自检与自愈

1. 静态硬门禁：合法文件、JS 解析、标准入口、相对模块与素材引用、禁止外部依赖及任意网络/执行能力。可信打包器形成候选快照。
2. Worker `POST /verify` 发送有界 JSON bundle，文件内容使用 Base64 编码。Verifier 校验候选摘要，使用独立临时浏览器配置与本地静态服务启动真实 sandbox iframe，检查 READY、pageerror、console.error、资源请求、键盘/鼠标操作不崩溃；截首帧和操作后约 1.5 秒运行画面。关闭浏览器并清理目录，返回有界报告、两张 PNG（base64）及候选 hash。
3. 硬门禁失败直接进入 Repairer。通过则由 Worker 发送两张真实截图和用户需求给 Visual Critic（Verifier 不持模型 key）。Critic 分辨初始静态画面与操作后合理响应，检查明显黑屏/重叠/缺图/不可读。严重缺陷触发定向修复；轻微建议展示但不阻塞。截帧并非玩法完全正确的证明；最后仍人工试玩。
4. Repairer 使用错误栈、截图、缺陷位置、当前源码修复，重新执行静态+浏览器+视觉门禁。只接受匹配当前 candidateHash 的报告。超限直接失败，保留最后一次诊断和证据。
5. 最后一份通过的运行截图作为 cover.png；冻结经过验证的所有候选文件，追加 cover 与 manifest 后上传。不得在验证之后修改游戏代码/SDK。

SSE 时间轴示例（每条来自真实事件）：「Architect 已确定玩法」→「Builder 写入 game.js / hud.css」→「运行检查发现异常」→「Repairer 修复错误位置」→「复验通过」→「草稿可试玩」。可展开两张截图和改动摘要。若自然生成未失败，用明确标记的受控故障注入触发真实 Repairer，展示修复前后，不伪造过程。

## 5. 统一执行预算（唯一设计出处）

| 维度 | 默认值/执行规则 |
|---|---|
| Worker / 全局活动生成 | 1 个 Worker 实例，最多 2 个运行 Job；Verifier 串行或至多 1 并发 |
| 每用户活动任务 | 1 个 pending/running（创建事务检查），防重复提交 |
| Job 总期限 | 创建起 600 秒（含排队），超时 terminal failed |
| 物理模型请求 | 每 Job 最多 40 次，包含所有角色、Visual Critic、重发；发前累计 |
| 角色请求软分配 | Architect 4、Builder 18、每次 Critic 1–2、每轮 Repairer 8；总限优先 |
| 自动修复 | 最多 2 轮，静态/运行/严重视觉缺陷均计入；初始构建不计 |
| 网络重发 | 429/可重试 5xx/网络异常最多 2 次，退避且受总期限/请求数限制；401/403 直接失败 |
| 单次模型请求 | 90 秒；输出上限 8192 tokens（按实际接口支持设置） |
| 累计已报告 tokens | 100,000 警戒值，达标不发下一请求；usage 缺失 unknown，不虚构价格 |
| 浏览器验证 | 45 秒，首帧 READY 8 秒；超时结束浏览器子进程 |

单 Worker 启动时把上一进程留下的 running 任务置为 failed（已请求取消的置 canceled），building 版本同步 failed；pending 未超时继续领取。无需心跳、分布式租约、epoch、自动重领或共享卷。API 取消 pending 直接结束；取消 running 设置 cancel_requested，Worker 每阶段/工具/调用前检查并尽力 AbortSignal 停止上游；最终状态提交条件检查 running、未取消及 deadline。已发送的模型请求可能仍发生消耗。用户 Retry 新 job/version，保留来源与错误；工作区清理，已上传但未引用对象后续回收。终态不回退。

## 6. Builder 质量要求

Builder 直接收到精简 Runtime 约定与玩法质量要求，可用 `read_reference` 读取 `examples/reference-game.js`。不要复制固定玩法；根据用户需求实现实质性规则和视觉变化。角色应优先选用 SDK 的输入、HUD、sfx 等通用能力，把工具预算花在游戏质量而非重复拼基础样板。真实迭代应保存前后 diff 与改动摘要。
