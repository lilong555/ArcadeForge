# ArcadeForge

ArcadeForge 是一个对话式 Web 游戏创作平台。玩家可直接打开游戏大厅试玩，创作者可上传图片和规则文档，向主创说出创意，试玩生成的草稿，再显式发布版本。主创按当前目标召集专家并接收实际检查反馈。「创作现场」由隐藏的 side 模型根据真实事件持续制作分工协作影片，呈现成员职责、任务委托、成果交接与检查反馈，自主编排角色、布局、镜头与动作，并把新内容接到已有时间轴。影片默认 1.5× 播放，支持暂停、最高 4× 调速、回看和点击成员详情；模型制作期间显示缓冲状态。作者每次加载项目视觉指导，并结合实际游戏主题设计；独立浏览器在追加前检查文字对比、遮挡、越界和主体尺寸。

历史要求支持「编辑」，主创回复支持「从这里继续」。点击编辑可修改当时的要求和附件，再选择「取消」或「保存并重新生成」。保存后生成新的对话分支，任务历史可随时打开原分支。编辑中的文字和起点随当前标签页保存，取消可恢复此前未发送的草稿与舞台版本。

首页的游戏预览和作品卡片可直接试玩。创作台按「描述玩法、试玩调整、发布分享」引导操作；灵感按钮可填入玩法，图片和文档支持拖放、预览及上传校验。Enter 换行，Ctrl/⌘ + Enter 发送。手机端可通过「编写玩法 / 查看草稿」切换阅读位置，页面支持键盘跳过导航与可见焦点。

生成的草稿经过真实浏览器试玩，按设计的操作路径核对分数或胜负，再重新开始复测。主创根据具体失败步骤安排自动调整；「创作现场」中的试玩成员可展开查看操作和结果。

[完整交付与演示视频](https://arcade.liyinlong.me/delivery/) · [公开源码](https://github.com/lilong555/ArcadeForge) · [最终提交说明](templates/submission.md)

在线 Demo：[https://arcade.liyinlong.me](https://arcade.liyinlong.me)。访客可直接试玩三款种子游戏及云端发布作品，创作由获准的账户登录使用。游戏资源通过独立的 `https://games.liyinlong.me` 加载。

## 本地启动

需要 Docker、Docker Compose v2 和支持 Chromium 非特权用户命名空间的 Linux 环境。先复制 `.env.example`，按注释设置独立的本地数据库、对象存储和预览签名值。创作需要题面授权的 `LLM_BASE_URL` 和 `LLM_API_KEY`。默认模型是 `gpt-6.2-sol`；`LLM_SIDE_MODEL` 可单独指定影片模型，留空沿用主模型。影片使用独立预算。

```bash
cp .env.example .env
chmod 600 .env
docker compose up --build -d --wait
docker compose ps
```

主站为 [http://localhost:3000](http://localhost:3000)，游戏 Runtime 使用 `http://127.0.0.1:4100`。首次启动完成 PostgreSQL 迁移和 RustFS 对象导入后，首页显示下列游戏。`docker compose down` 停止服务并保留数据卷。

| 游戏 | 操作 | 来源 |
|---|---|---|
| 星轨花园 | Enter 开始，方向键选格，空格或点击翻转花灯 | `fixture` |
| 霓虹快递 | Enter 开始，方向键、WASD 或拖动飞船 | `fixture` |
| 月壤温室 | Enter 开始，方向键或指针驾驶采集器 | `imported_live`，由真实 Create 导出 |

模型未配置时 Worker 保持空闲，可正常启动和停止整套服务；注册、登录、浏览和示例试玩均可使用。启用本地 OAuth 时，使用 `.env` 中对应服务商的配置。真实示例的请求、验证报告和对象摘要见 [生成来源](examples/imported-live/provenance.json)。

## 云端部署

云主机运行同一套服务，并由 Caddy 提供主站和游戏 Runtime 的 HTTPS 入口。将两个域名解析到主机，开放 TCP 80/443，按 [云端部署配置](docs/05-execution-and-delivery.md#云端-demo-部署) 创建独立的 `.env.cloud`，然后启动：

```bash
docker compose --env-file .env.cloud -f compose.yml -f compose.cloud.yml up --build -d --wait
```

GitHub 出站连接受部署网络影响时，可按[部署配置](docs/05-execution-and-delivery.md#云端-demo-部署)叠加 `compose.oauth-network.yml`，使用该主机已验证可达的 GitHub DNS 地址。

`compose.cloud.yml` 启用自动证书、持久化证书存储、Secure Cookie 和服务重启。公开试玩读取内置的三款游戏及显式发布作品，创作权限由 `CREATE_ALLOWED_EMAILS` 指定。游戏 Runtime 使用单独的域名和监听器。

## 验证

使用 Node.js 22.15+ 和 Corepack。运行浏览器验收前保持本地 Compose 服务在线。

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install --only-shell chromium
pnpm test:e2e
pnpm test:verifier
```

`pnpm probe:model` 验证文本、图片、原生函数和结构化返回。`pnpm probe:storage` 使用显式 `DATABASE_URL`、`S3_ENDPOINT` 与 S3 凭证环境变量检查迁移和对象读写。`PLAYWRIGHT_BASE_URL` 可指向另一组本地验收端口。

[本地验收记录](docs/evidence/local-validation.md) 汇总实际完成度。可直接观看 [完整交付演示](https://arcade.liyinlong.me/delivery/)，对照 [公开游戏与草稿](docs/evidence/local-demo/capture.json) 和 [远端文件网络记录](docs/evidence/local-demo/network.har)。

## 工程文档

| 文档 | 内容 |
|---|---|
| [01 产品与架构](docs/01-product-and-architecture.md) | 用户流程、六服务拓扑、系统不变量 |
| [02 Agent Harness](docs/02-agent-harness.md) | 角色、工具、预算、验证与修复 |
| [03 Runtime 与安全](docs/03-runtime-and-security.md) | SDK、隔离、清单和对象协议 |
| [04 数据、API 与遥测](docs/04-data-api-and-telemetry.md) | 数据库、REST、SSE、发布事务 |
| [05 实施与交付](docs/05-execution-and-delivery.md) | 验收、启动、演示和复现 |
| [06 AI 协作与提交](docs/06-ai-collaboration-and-submission.md) | 协作方式、文档同步与证据 |

维护约束见 [AGENTS.md](AGENTS.md)。清单校验使用 [共享契约](packages/contracts/src/index.ts) 与 [JSON Schema](packages/contracts/game-manifest.schema.json)。
