# 03 Game Runtime 与安全

## 1. 交付产物：Canvas 2D v1

游戏拥有独立规则和画面，平台提供薄外壳、资源加载、输入、HUD、音效与事件。允许本地 ES Modules、HUD 样式及多个本地玩法模块，不需要生成任意 HTML 页面或安装依赖。

```text
versions/{gameId}/{versionId}/
  index.html           # 平台外壳，不由模型修改
  runtime-sdk.js       # 平台 SDK，统一加载/输入/音效/消息
  style.css            # 基础布局
  game.js              # 模型生成，ES module
  hud.css              # 可选，模型生成
  src/*.js             # 可选，本地静态 import
  assets/*.png         # 净化且授权的图片
  cover.png            # 实际验证运行截图
  manifest.json        # 可信打包器生成
```

固定画布逻辑分辨率默认 960×600，按舞台比例缩放（可在 GameSpec 中选择合约允许尺寸）；指针由 SDK 转换为逻辑坐标。模块只能静态导入该候选中的相对路径，SDK 以 `import('./game.js')` 加载入口；不允许远端模块、动态导入或任意依赖。`hud.css` 可控制 SDK 生成的 HUD，不开放生成 HTML 包装器。通过 Canvas 绘制或 SDK HUD 表现个性化布局。文件白名单：固定平台文件、game.js、hud.css、单层 src/*.js、单层 assets/*.png。最多 32 个 payload、全包 10 MiB，单生成 JS/CSS 512 KiB，manifest 128 KiB；每个候选均核验真实大小、路径和 MIME。

图片上传支持 PNG/JPEG/WebP；单文件 5 MiB、最多 5 张、16MP、每任务净化图片总量 8 MiB。文本/JSON 每份 256 KiB、最多 3 份、总计 512 KiB，UTF-8 且不得为可执行文件。用户文件名只展示，路径由系统生成，素材原文私有。总包限制含游戏代码和图片，超限给明确错误。

创作台通过共享 `limits` 在上传前校验扩展名、空文件、单文件大小和图片/文档数量；一批选择超限时就地提示，用户调整后重新上传。图片缩略图读取同源私有素材接口。服务端继续核验真实格式、像素、编码、权限及任务素材总量，公开游戏使用净化后的版本化对象。

## 2. SDK 轻量接口

`game.js` 导出 `createGame(sdk)`，返回 `update(dt, input)`, `render()`，可选 `dispose()`；不要自己编写启动 HTML 或帧循环。SDK 初始化、加载 manifest 声明图片、建立 Canvas、安装错误捕获；初始 render 成功发送 READY；控制 dt，暂停/恢复后避免异常大步长。SDK 读取可信外壳嵌入的版本/资产配置，不从 game.js 提供的地址请求资源。

| SDK | 使用方式 |
|---|---|
| `sdk.canvas / ctx / width / height` | Canvas 和 2D context；逻辑坐标与响应式缩放。 |
| `sdk.images[assetId]` | 已加载、CORS-safe 的图片；与 spec 绑定一致；manifest 的 id=sourceAssetId=assetId。 |
| `sdk.hud.set({title, body, score, hint})` | SDK 安全 textContent 渲染；可选 hud.css 样式。 |
| `sdk.sfx.play('jump' / 'coin' / 'hit' / 'win' / 'lose')` | Web Audio 振荡器合成，无需外部音频，用户首次操作后解锁 AudioContext；提供音量/静音，背景音可用 SDK 合成循环。 |
| `sdk.score(value)` | SCORE 更新，有限数值、节流；仅展示。 |
| `sdk.gameOver({outcome, score})` | 停止玩法帧循环，发送 GAME_OVER；结算后 Enter 或主键点击发送 RESTART，宿主创建并开始新实例。 |
| `input.keysDown / keysPressed / pointer` | 持续按键、边沿触发、逻辑坐标/点击；SDK 在每帧清理边沿状态。 |

TypeScript 定义见 `packages/contracts/src/index.ts`；完整可参考示例 `examples/reference-game.js`（Builder 质量标杆）。游戏应有开始画面、规则与操作提示、反馈（粒子/震动/音效）、明确结束条件和结算；不同玩法不需强求固定帧变化。

## 3. 清单、冻结和不可变版本

历史消息编辑经过同一 Session、Origin、Game owner 与资产所有权校验。服务端根据来源消息推导基础版本：用户消息采用原任务的 `base_version_id`，主创回复采用其产物版本，并验证 ready 与撤销状态。请求中另带基础版本时必须与推导结果一致。消息父引用和历史来源引用使用同游戏复合外键；新分支以追加消息、任务和版本保存。读取指定任务的对话同时校验任务所有者及游戏归属，模型上下文只沿祖先链提取。原消息、旧版本与发布指针保持完整。

`GameManifest` 包含 schemaVersion=1、runtimeContract=`arcadeforge.canvas2d.v1`、gameId/versionId、entrypoint、cover、viewport、controls、assets、files、totalBytes、bundleSha256。JSON Schema 见 `packages/contracts/game-manifest.schema.json`；平台检查文件路径、唯一性、必需文件、资产引用、MIME/字节与哈希。

冻结候选并计算 `candidateHash`（排序后的文件清单哈希，不含尚未产生的 cover/manifest）；Verifier 回传匹配 candidateHash 的报告。通过全部门禁后加入实际运行截图 cover，计算每个 payload 文件 SHA-256，按 ASCII path 排序，用固定字段 `path, bytes, mime, sha256` 的紧凑 JSON 数组计算 bundleSha256。manifest 本身不进入 files；对 manifest 原始字节计算 manifestSha256 存 DB。对象前缀 `games/{gameId}/versions/{versionId}/{bundleSha256}/`，先上传 payload，再上传 manifest；确认齐全（Head + 小包读回校验），再提交 DB。Gateway 从 DB 获取前缀和清单，不接受客户端任意 key；校验 manifest 与文件清单，禁止覆盖已 ready 的字节。取消/失败的无引用对象可延迟回收。

## 4. 运行与加载

宿主请求 `POST /api/games/:id/play-sessions` 获得固定版本、远端 manifest/runtime URL、manifestSha256、遥测 token。预览走同一 SDK/协议，使用短期单版本签名 URL。两者的 URL 都指向 Runtime 监听器，入口由它从 RustFS 读取。宿主先检查 manifest 的版本、契约和摘要，按声明预加载图片（并行、无凭据）并挂载 iframe；SDK 自己完成必要资源加载/初始化。利用版本化 URL 的 immutable 缓存减少重复下载；不能为了提速省略错误状态。具体埋点见 04。

Canvas 2D 以 `sdk.width`、`sdk.height` 为游戏逻辑坐标。SDK 根据舞台可用尺寸和设备像素比设置 Canvas 绘图像素，画布上限为 3840×2160，保持原宽高比。舞台大小与像素比变化时更新画布，指针坐标始终映射到逻辑坐标。游戏在 `render()` 设置绘制样式，SDK 管理实际画布尺寸。画布接受指针与键盘焦点，舞台右下角的扬声器图标用声波和叉号区分声音状态。

试玩和草稿预览的全屏由宿主页面控制。舞台按比例放大，当前 iframe 实例保留。浏览器原生全屏不可用时，舞台铺满当前页面的可视区域。

Runtime 消息：`READY / SCORE / GAME_OVER / RESTART / ERROR`，携带 protocol/schemaVersion/gameId/versionId/loadId。宿主每次挂载在 URL fragment 中传递随机 loadId 和自己的 Origin。CSP `frame-ancestors` 限制可嵌入主站，SDK 依据明确的目标 Origin 发消息；宿主检查 current iframe window、opaque origin `null`、game/version/loadId、消息 schema、大小和频率。只影响游戏 UI/非可信遥测，不授予权限。重启销毁 iframe 并重新挂载，旧 loadId 消息拒绝。RESTART 仅在当前实例已经就绪并结算后生效，每个实例接收一次；SDK 保持结算帧静止，主键点击或 Enter 触发新实例，并在新实例首帧注入一次开始输入。

## 5. 浏览器隔离与 HTTP 边界

主站与 Runtime 使用不同主机名（本地 localhost / 127.0.0.1，线上独立 HTTPS host），Runtime 监听器只支持产物 GET/HEAD，无 Auth/业务 API；不接收/转发 Cookie、Authorization 或 S3 凭据。iframe 使用 `sandbox="allow-scripts"`，不开放 same-origin、顶层导航、弹窗、下载和表单。Runtime 响应设置 `Content-Security-Policy`，由可信配置生成版本 URL 前缀：

```text
default-src 'none'; script-src VERSION_BASE; style-src VERSION_BASE;
img-src VERSION_BASE; connect-src 'none'; worker-src 'none';
frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';
frame-ancestors APP_ORIGIN; sandbox allow-scripts
```

`VERSION_BASE` 为完整的当前版本（或预览 token）路径并以 `/` 结尾。可信外壳使用外链 module SDK、外链 CSS；预览/公开资源 CORS `Access-Control-Allow-Origin: *`、无 credentials，保证 opaque iframe 的 ES module 和图片可加载。配置 nosniff、no-referrer、权限策略（camera/mic/geo/payment 禁用）。静态文件以正确 MIME 返回，公开 index/manifest no-cache、内容 immutable；预览 no-store。预览 token 由简短的到期时间和 HMAC 组成，签名覆盖 game/version 和到期时间，TTL 默认 15 分钟；路径前缀覆盖相对资源，签发前 owner 校验，日志脱敏，泄露只授予该版本短期读取。

账户密码使用 Node.js scrypt（N=32768、r=8、p=1）、随机 session token 摘要存库，Cookie Host-only/HttpOnly/SameSite=Lax/线上 Secure；浏览器写接口严格校验 `Origin == APP_ORIGIN`、JSON 或预期 multipart、服务端授权；拒绝缺失/外站 Origin 的浏览器写请求。无需复杂 CSRF 派生协议。OAuth 使用独立 state/PKCE/浏览器绑定。上传、工具调用、私有版本和发布均查 owner，避免跨用户访问。输入、模型输出、生成 JS、消息、视觉评价都是不可信数据；不要把原始用户文本当作指令权限。

## 6. Verifier：轻量内网 HTTP

仅 Worker 与 Verifier 加入 `verify_net: internal: true`；Verifier 无 app_net、无主机映射、无 DB/S3/LLM 凭证、无 Docker socket。Worker 仅作为 HTTP 客户端，不在 verify_net 监听业务服务。独立 `POST /verify` 接收有界 JSON bundle、视口、动作和候选摘要。服务验证 Base64 编码、唯一白名单路径、文件数、解码字节和候选摘要。候选在内存中由专用 loopback 静态服务读取，Chromium 使用新临时目录。Verifier 进程为可信服务，不把上传内容导入 Node。

Verifier 在 loopback 上启动临时可信 Host 与 Runtime 静态服务，使用正式外壳、SDK、CSP/CORS 与 iframe 逻辑。Playwright context 路由只允许该次 loopback 的 Host/Runtime URL，其他请求 abort（禁 service workers）；禁止跨站跳转并记录失败，网络配置作为额外边界。浏览器执行生成代码，收集 console/pageerror、资源失败、READY 与输入动作、首帧和操作后截图。验证器通过 Playwright Clock 统一推进动画帧与计时器，原生键盘和鼠标输入交给正式 SDK 处理；渲染与控制指令耗时独立于游戏时间。首局和新实例按相同时间步长执行，宿主 45 秒总超时继续覆盖加载、渲染、输入和清理。报告是 JSON + 两张有界 PNG base64；验证结束销毁 context/browser、服务和临时目录。超时由 supervisor 终止浏览器子进程，返回结构化错误。

试玩结果使用共享 Runtime 消息 Schema 校验，并核对 source window、opaque origin、gameId/versionId/loadId。分数断言检查有限正数下限，胜负断言检查明确 outcome；游戏在实际操作前提前结算时返回检查失败。重开分配新的 loadId，重新加载游戏实例、核对初始状态并复测既定路径，旧消息与新实例隔离。模型可补充缺少结果检查的旧试玩计划，补充完成后和调整期间保持固定，平台始终保留启动、资源、错误和重开检查。

默认 `VERIFIER_CHROMIUM_SANDBOX=true`。Compose 使用非 root、`cap_drop: ALL`、`no-new-privileges`、只读根文件系统与 tmpfs，限制为 1 CPU、1.5 GiB RAM、256 pids 和 256 MiB shm。`docker/chromium-seccomp.json` 允许 Chromium 创建用户命名空间并在其中 chroot，启动时实测浏览器沙箱。配置基于 [Playwright seccomp profile](https://github.com/microsoft/playwright/blob/v1.64.1/utils/docker/seccomp_profile.json)。宿主确实不支持 sandbox 时可**显式**设 false，记录该模式；此时仅在本机隔离开发环境、受控自备输入/人工审核候选下使用，不向不可信公众开放 Create。禁止因失败静默降级。内网网络和路由拦截不是 Chromium sandbox 的等价替代。

## 7. 生产演进与已知边界（集中）

云端入口由 `compose.cloud.yml` 与 `docker/Caddyfile` 提供。Caddy 分别将主站和 Runtime 域名代理到 Web 与 Runtime 监听器，Runtime 路由移除请求中的 Cookie/Authorization。主站保持 SSE 即时刷新，证书状态持久保存在独立卷。云端覆盖配置固定启用 Secure Cookie 和 Chromium 沙箱，各服务配置自动重启。

本地 48h 原型不等于生产级隔离。生成代码在浏览器中仍有逃逸漏洞、资源耗尽、可能的网络旁路/自导航风险；CSP、静态检查、截图、`READY` 和哈希不能证明安全或可玩性。Verifier 的 `internal` 网络隔绝常规外部路由，但仍连接 Worker；浏览器请求拦截不等于内核级隔离。浏览器沙箱关闭时不能承载不可信公共生成。部署云端 demo 使用 TLS、独立 Runtime hostname、限制创作账号/邀请、先人工审查发布内容、强密钥、服务无公网直连；线上模式若未配置创作者 allowlist，则拒绝开放 Create；无法满足则只部署受限试玩，报告公网 Create 限制。

单 Worker 崩溃只做失败标记与用户重试，不做自动重领、分布式租约/fencing；模型请求可能在取消后仍产生消耗。SSE 按 Job 单写者顺序输出。预览 capability 可转发、已下载代码无法即时召回。模型/视觉/工具能力、成本与耗时以实际探针/证据为准；未启用的能力不伪装。图片解码、HTML/JS 内容审核、账号邮件验证、找回密码、长期 GC、备份和滥用治理属于上线前工作。

生产扩展优先级：独立 API/Worker/Runtime 凭证与最小 IAM、独立 Runtime 服务和只读 DB role；真正网络隔离（防外部和横向访问）、独立容器/微虚拟机执行、资源硬配额、恶意内容审核；分布式队列租约/epoch/持久阶段检查点；更严格 CSRF、速率/成本限制、访问审计和撤回、版本化缓存治理。浏览器 SRI 可作为后续强化，本原型保留 manifest/hash 和固定外壳的完整性检查。

参考：[Playwright Docker](https://playwright.dev/docs/docker)、[MDN iframe sandbox](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe)、[CSP3](https://www.w3.org/TR/CSP3/)、[RFC 6265](https://www.rfc-editor.org/rfc/rfc6265.html#section-8.5)。

协作影片的模型输出仅包含经过共享 schema 校验的 SVG 几何、文本和有限关键帧。紧凑输出在服务端补全通用绘图属性，并从已验证的上一末态生成起始关键帧，再完成展开格式的完整校验。文本通过 `textContent`/`tspan` 绘制，SVG path 限制为路径命令与数字，颜色为十六进制或 none；渲染器通过固定属性赋值创建元素。模型输入包含游戏设定、最近对话、真实事件摘要、成员职责、状态与交接关系和上一段末态，模型输出始终作为数据处理。影片脚本、HyperFrames Player、运行库和 GSAP 随 Web 镜像本地打包。

影片 API 校验 owner，POST 同时校验 Origin，GET 返回 `private, no-store`。API 只返回影片内容与制作状态，模型请求记录留在后台。播放 iframe 内执行可信绘制器；成员选择消息校验来源窗口、任务 ID、可见成员及当前事件序号。成员组的整体包围区域响应指针，图形与姓名之间的空隙同样可打开详情。宿主时钟传递精确播放时间，时间轴追加保持暂停画面稳定。游戏产物继续使用独立 Runtime 与沙箱。
影片审片复用独立 Verifier 的沙箱与单请求锁，在浏览器中加载固定绘制脚本，关闭全部网络请求；模型几何和关键帧只通过结构化数据传入。审片页面与浏览器随请求清理，服务端保存有限测量结果。影片审片与游戏验证在 Worker 端共享串行队列。
