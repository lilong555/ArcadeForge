# ArcadeForge 开发约束

- 先读 `docs/01-product-and-architecture.md` 和当前阶段对应文档；按 `docs/05-execution-and-delivery.md` 的 Gate 推进。共享类型以 `packages/contracts/src/index.ts` 为准；修改契约同步 schema、消费者和测试。
- 目录分工：`apps/web`（React 页面/状态）；`apps/api`（Auth、资产、任务、发布、SSE 与独立 Runtime 监听器）；`apps/worker`（Harness、模型、打包）；`apps/verifier`（Playwright 验证）；`packages/db`（迁移与查询）、`packages/contracts`（共享类型）、`packages/runtime`（可信 SDK/外壳）、`packages/storage`（S3 adapter）。采用 pnpm workspace。
- 必须真实调用模型、真实上传对象存储、真实动态 Play；禁止在正式路径硬编码游戏或把 fixture、Mock 当作真实 AI 生成。模型产物只能经受限文件工具写入工作区，禁止在 Node/API/Worker 进程执行生成 JS。
- 游戏版本不可变；迭代基于已选版本代码和对话，产生新草稿；用户显式发布才切换指针。保持所有权校验、隔离 iframe、无凭证 Runtime 和独立 Verifier。不要新增 Redis、K8s、分布式租约、IAM 编排等 P2 基建。
- 优先完成当前垂直链路；不得自行砍掉 P0 或改变产品/信任边界。普通实现细节自行决策。遇到模型能力、凭证或公网环境阻塞，给出真实错误与替代路线。
- 每个工作包完成后执行本包检查，再运行 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`；阶段整合时运行 `pnpm test:e2e` 与 `docker compose up --build -d`。实现者须创建对应 workspace scripts，失败如实记录。不要提交秘密、原始认证日志或虚构测试结果。
- 实际运行记录、关键 prompt、人工 review/fix 与 commit 写入协作日志。接口或配置改变、里程碑收尾时调用 `sync-docs`（`.agents/skills/sync-docs/SKILL.md`；题面兼容路径见 `.codex/skills/`），同步六份 docs，不复制第二套总文档。
