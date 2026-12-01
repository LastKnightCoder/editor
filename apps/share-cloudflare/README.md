# @tau/share-cloudflare

公开分享服务（`share.taunote.app`）：单个 Worker 承载公开 API、受控读取、阅读页静态资源和定时回收。协议见 [contracts/index.ts](contracts/index.ts)，参数集中在 `SHARE_LIMITS`。

## 目录

| 路径                                        | 内容                                                                                                                             |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `api/router.ts`                             | `/api/v1` 路由、阅读页 CSP、静态资源转发                                                                                         |
| `api/prepare.ts`、`uploads.ts`、`commit.ts` | 准备（原子预占）→ 上传（流式校验）→ 提交（单批次切换修订）                                                                       |
| `api/public.ts`                             | 公开正文、资源、插件读取与举报；先验状态与归属再读字节，读取按 IP 限流                                                           |
| `api/center.ts`                             | 中心插件核验与派生：按发行摘要解包 main、styles 及 manifest 声明的浏览器运行时文件                                               |
| `api/admin.ts`、`admin-entry.ts`            | 运营方法与 `AdminApi`（WorkerEntrypoint），只经服务绑定可达；失败抛 `ShareAdminError`（带 `code`）                               |
| `api/reclaim.ts`                            | 定时维护：过期发布、上一版快照、复核保留与对象回收；作者取消后对释放的对象立即做一次小批量检查（同样受宽限期约束），定时任务补扫 |
| `infra/migrations/`                         | D1 `tau-share` 迁移                                                                                                              |
| `web/`                                      | 阅读页（Vite SPA），构建到 `web/dist` 作为 Worker assets                                                                         |

## 本地运行

```bash
pnpm --filter @tau/share-cloudflare db:local      # 本地 D1 应用迁移
pnpm --filter @tau/share-cloudflare build:web     # 阅读页产物 web/dist
pnpm --filter @tau/share-cloudflare dev           # wrangler dev，http://localhost:8787
```

本地的 `CENTER_DB` 是空库，中心插件会全部落入 `unresolvedPlugins`（"插件中心暂不可用"）；需要联调时可在本地 `plugin-portal` 库建表并导入发行记录。

## 验证

```bash
pnpm --filter @tau/share-cloudflare exec tsc --noEmit -p tsconfig.json
pnpm --filter @tau/share-cloudflare test
pnpm --filter @tau/share-cloudflare exec wrangler deploy --dry-run --config infra/wrangler.jsonc --outdir dist/worker
```

测试用 `node:sqlite` 执行真实迁移伪造 D1，R2 为内存实现。dry-run 需要 `web/dist` 存在（未构建阅读页时可建空目录，不要提交）。

## 绑定

| 绑定                                                                     | 资源                     | 说明                                                     |
| ------------------------------------------------------------------------ | ------------------------ | -------------------------------------------------------- |
| `DB`                                                                     | D1 `tau-share`           | 本服务元数据                                             |
| `OBJECTS`                                                                | R2 `tau-share-objects`   | 快照、图片、自定义插件、中心插件派生产物、暂存           |
| `CENTER_DB`                                                              | D1 `plugin-portal`       | 只读：核对中心发行与可分发状态                           |
| `CENTER_RELEASES`                                                        | R2 `tau-plugin-releases` | 只读：读取中心发行包                                     |
| `ASSETS`                                                                 | `../web/dist`            | 阅读页                                                   |
| `DEVICE_LIMITER` / `REPORT_LIMITER` / `PAIRING_LIMITER` / `READ_LIMITER` | Workers Rate Limiting    | 按 IP 限制设备注册、举报、配对请求与公开读取（超限 429） |

变量：`PUBLIC_ORIGIN`（分享链接前缀）、`TOTAL_STORAGE_CAP_BYTES`（全站存储上限，缺省 5 GB；准备发布时与空间额度在同一条件写入中预占，全站已落库对象 + 全部预占 + 本次新增不得超过上限，并发准备不会共同越过）。本服务没有 Secrets：设备秘密只存 SHA-256，运营身份由统一管理后台经服务绑定传入。

管理后台在自己的 wrangler 配置中声明：

```jsonc
"services": [{ "binding": "SHARE", "service": "tau-share", "entrypoint": "AdminApi" }]
```

`AdminApi` 方法失败时抛出 `name` 为 `ShareAdminError`、带 `code`（`ShareErrorCode`）与可选 `details` 的普通 Error；调用方用 contracts 的 `isShareAdminError` 判断并按 `code` 映射状态。自有属性跨服务绑定保留依赖增强错误序列化（双方 `compatibility_date` ≥ 2026-04-21）。

## 空间合并

`POST /api/v1/spaces/merge` 要求当前设备同时被源空间和目标空间授权，且两边都没有进行中的发布。分享、修订、对象与来源整体迁入目标空间，旧空间 ID 继续跳转到目标空间。

设备授权按「撤销优先」合并：

- 只在源空间有记录的设备，记录原样迁入：有效的仍有效，已撤销的仍撤销（访问返回 `GRANT_REVOKED`）。
- 两边都有记录时，任一边已撤销即为撤销；两边都有效才有效。
- 撤销后的设备需要重新配对才能恢复。

撤销往往针对设备本身（丢失、转手），只在一个空间撤销不代表另一个空间愿意继续信任它；合并后它能看到两边的内容，因此按更严格的一侧处理。代价最多是一次重新配对。发起合并的设备在两边都有效，合并后的空间至少保留一台已授权设备。

## 部署与更新

1. 正式配置已绑定 D1 `tau-share`。首次部署到其他环境时，先创建独立 D1 并更新 `infra/wrangler.production.jsonc` 中的 `database_id`。
2. `node infra/ops.mjs buckets --execute`：创建私有桶 `tau-share-objects` 并为 `staging/` 加 1 天生命周期兜底。确认桶不开 r2.dev 与公开域名；所有读取必须经 Worker 校验状态。
3. `node infra/ops.mjs migrate --execute`：备份后应用迁移。
4. 构建阅读页后 `node infra/ops.mjs deploy --execute`；`share.taunote.app` 由 `routes.custom_domain` 绑定。

运维脚本默认只打印计划，加 `--execute` 才执行；`migrate`、`deploy`、`rollback` 要求工作区无未提交改动。

统一管理后台依赖本服务导出的 `AdminApi`；先部署本服务，再部署 [管理后台](/apps/admin/README.md)。阅读页和 API 在同一个 Worker 中发布。
