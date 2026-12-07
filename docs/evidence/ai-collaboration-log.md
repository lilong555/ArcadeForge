# AI 协作记录

研发使用 Codex 及本地 Docker、TypeScript、PostgreSQL、RustFS 和 Playwright。用户确认按工程文档推进，提供模型访问参数，并明确本轮先完成本地交付。研发工具负责实现与复核，产品运行时调用 `gpt-6.2-sol` 执行 Architect、Builder、Visual Critic 和 Repairer。

| 工作包 | 实现与验收证据 |
|---|---|
| 基础与公开试玩 | pnpm workspace、12 张表的迁移、RustFS Put/Get、独立 Runtime、两款 fixture。实现提交 `a83f569`。 |
| 真实创作、发布与迭代 | 验证模型函数、图片及结构化输出。真实生成 v1，读取 v1 代码形成 v3，注入启动错误后由 Repairer 修复，并完成对象校验及预览。样例与端到端验收提交 `821c0f1`。 |
| 交付同步 | 使用仓库 `sync-docs` Skill 核对六篇系统文档、README、路由、存储和实际命令；补测 RustFS 上传断流时的预览和发布状态，复验 API 容器更换 IP 后原 Nginx 容器自动恢复。 |

## 真实提示与审查

- 研发输入是用户指定目录内的 `AGENTS.md` 和六篇工程文档。
- 真实创作请求为「创作一款原创月面温室采集小游戏，标题『月壤温室』。严格按附件规则，用绿色菱形贴图画出真正可收集的种晶。中文界面，聚焦收集与躲避。」附件为实际使用的 [种晶图](../../examples/live-input/seed-crystal.png) 与 [规则文档](../../examples/live-input/rules.md)。
- 增量创作要求从现有代码调整为 8 颗种晶与 50 秒，保留贴图、控制与陨石。故障验收在请求中包含 `[fault-injection]`，修复轨迹与一般创作记录独立。 [版本源码差异](fault-injection/iteration.diff)
- 复核覆盖版本指针、用户权限、容器网络、浏览器沙箱、请求预算与取消恢复。浏览器截图和测试为自动化实测，人与研发工具的贡献按工作包记录。[本地验收记录](local-validation.md)
