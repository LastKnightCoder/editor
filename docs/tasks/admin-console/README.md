# 统一管理后台

目标：把公开分享运营、埋点统计和用户反馈处理集中到 `admin.taunote.app`，只有白名单中的 GitHub 账号能登录；各服务的数据与迁移仍归各自所有。

本文自含本任务的需求、方案、用户决策、执行顺序与验证要求。

## 1. 需求与用户决策

- 用户决定：分享运营、埋点后台、用户反馈三块放在同一个域名，只有管理员能看；登录方式参照插件中心的 GitHub 登录，白名单只有用户本人的 GitHub 账号。
- 用户反馈的管理界面不再放在插件门户里。桌面端提交反馈与查看回复的接口（`/v1/app-feedback`、`/v1/app-feedback/mine`）留在插件中心服务，数据不迁移。
- 插件审核与评论管理默认留在插件门户，它们与插件提交记录、发布者会话绑定；用户要求时再迁入。
- 埋点后台迁入后，`analytics.taunote.app` 只保留公开的事件采集、版本与下载接口，删除 `ADMIN_TOKEN` 登录与管理页面。

## 2. 现状

| 板块     | 现在的位置                                                                                                         | 认证                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| 用户反馈 | `apps/plugin-portal/api/app-feedback.ts` 的 `appFeedbackModerationRoute`；页面 `web/src/pages/AppFeedbackPage.tsx` | 插件门户 GitHub 会话 + `REVIEWER_GITHUB_IDS`（`api/platform.ts`） |
| 埋点     | `apps/analytics/api/queries.ts` 的 `/v1/admin/overview`、`timeseries`、`breakdown`；页面 `apps/analytics/web/`     | `ADMIN_TOKEN` 登录后发 HMAC 会话 cookie（`api/auth.ts`）          |
| 分享运营 | 尚未实现，见 [公开分享](/docs/tasks/public-sharing/README.md) 第 5.5 节                                            | —                                                                 |

插件门户的 GitHub 登录做法（`apps/plugin-portal/api/auth.ts`）：PKCE + state cookie，会话 token 只存哈希，写请求校验 `Origin` 与 `X-CSRF-Token`。

## 3. 方案

### 3.1 模块

| 模块        | 位置                                      | 职责                                                                                                                                   |
| ----------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 后台 Worker | 新建 `apps/admin/api`                     | GitHub 登录、会话、白名单校验、把板块请求转成对各服务 `AdminApi` 的调用；D1 `tau-admin` 只存会话与 OAuth state。                       |
| 后台前端    | 新建 `apps/admin/web`（Vite + React）     | 侧栏三个板块：分享、埋点、反馈；布局沿用 [分享运营设计稿](/apps/desktop/mockups/public-sharing/admin.html)，埋点与反馈页面从原处迁入。 |
| 服务接口    | 各服务导出 `AdminApi`（WorkerEntrypoint） | 分享服务、`tau-analytics`、`tau-plugin-portal-api` 各自实现管理方法，只经服务绑定可达，无公网路由。                                    |

### 3.2 认证

- GitHub OAuth App 的 scope 为 `read:user`，只读取用户 id 与 login，不保存 GitHub token。
- 白名单为环境变量 `ADMIN_GITHUB_IDS`（GitHub 数字 id，逗号分隔）。每个请求都重新核对白名单，移出白名单的账号已有会话立即失效。
- 会话 cookie `HttpOnly; Secure; SameSite=Strict`，只作用于 `admin.taunote.app`，有效期 8 小时；非 GET 请求校验 `Origin` 与 CSRF token。
- 后台调用各服务时传入管理员 login，供各服务写审计记录。服务端信任服务绑定来源，不再接受请求头中的自报身份。

```text
浏览器 → admin.taunote.app/v1/*
  → 校验会话与白名单（失败 401/403）
  → 非 GET 校验 Origin + CSRF
  → env.SHARE / env.ANALYTICS / env.FEEDBACK 的 AdminApi 方法(actor, 参数)
  → 各服务在自己的 D1/R2 内执行并记录审计
  → 返回结构化结果
```

### 3.3 预览隔离

后台源不渲染分享正文中的插件或 HTML；分享的完整交互页只以新标签打开 `share.taunote.app`。反馈附件以下载或 `Content-Security-Policy: sandbox` 响应查看。

## 4. 执行顺序

1. **壳层与登录**：`apps/admin` Worker、D1 迁移、GitHub 登录与白名单、会话与 CSRF、前端侧栏与空板块。测试覆盖白名单外账号被拒、移出白名单后会话失效、跨源写请求被拒。
2. **埋点迁入**：`tau-analytics` 导出 `AdminApi`（overview、timeseries、breakdown），后台页面从 `apps/analytics/web` 迁入；`rg` 确认无其他消费者后删除 `ADMIN_TOKEN` 登录、`/v1/admin/*` 路由与旧页面，更新 `apps/analytics/docs/DEPLOYMENT.md`。
3. **反馈迁入**：`tau-plugin-portal-api` 导出 `AdminApi`（列表、详情、状态更新、回复、附件），页面从插件门户迁入；删除门户中的反馈页面、侧栏入口与 `appFeedbackModerationRoute`，更新 `apps/plugin-portal/docs/协议.md`。
4. **分享板块**：接入公开分享第 5 批的 `AdminApi`（检索、预览、停止公开、恢复许可、封禁空间、举报队列、处置记录）。

第 1 至 3 批不依赖公开分享，可先交付；第 4 批依赖公开分享第 1 批的服务存在。

## 5. 部署前置（用户操作）

- 新建 GitHub OAuth App，回调地址 `https://admin.taunote.app/v1/auth/github/callback`，提供 Client ID / Secret。
- 提供本人 GitHub 数字 id 作为 `ADMIN_GITHUB_IDS`。
- Cloudflare 上为 `admin.taunote.app` 配置自定义域名，创建 D1 `tau-admin`。

实现只提供 wrangler 配置与默认预览的运维脚本，不代为部署；Secrets 通过 `wrangler secret put` 配置，不进仓库。

## 6. 验证

- 每批：`tsc`、Worker 构建、本批相关测试；删除旧实现前后各 `rg` 一次消费者。
- 埋点与反馈迁移后对照旧页面的查询结果，确认数据一致。
- 视觉验收由用户完成。

## 7. 进度

- [x] 需求与方案确认。
- [x] 第 1 批 壳层与登录：Worker `apps/admin/api`（`auth.ts` 登录与会话、`boards.ts` 板块转发、`index.ts` 入口），D1 迁移 `apps/admin/infra/migrations/0001_admin.sql`，协议 `apps/admin/contracts/index.ts`；前端入口 `web/src/main.tsx`、路由 `web/src/app/router.tsx`、侧栏与会话守卫 `web/src/app/Shell.tsx`、登录页 `web/src/app/LoginPage.tsx`、请求与 CSRF `web/src/api.ts`；测试 `apps/admin/api/index.test.ts`。
- [x] 第 2 批 埋点迁入：服务入口 `apps/analytics/api/admin-api.ts`、`api/worker.ts`；页面 `apps/admin/web/src/features/analytics/AnalyticsPage.tsx`（应用版本、下载统计）；`apps/analytics/web/`、`ADMIN_TOKEN` 登录与 `/v1/admin/*` 路由已删除。
- [x] 第 3 批 反馈迁入：服务入口 `apps/plugin-portal/api/admin-api.ts`、`api/worker.ts`；页面 `apps/admin/web/src/features/feedback/`；插件门户的反馈页面、侧栏入口与 `appFeedbackModerationRoute` 已删除。
- [x] 第 4 批 分享板块：页面 `apps/admin/web/src/features/share/`（`SharesPage.tsx` 检索与列表、`ShareDetail.tsx` 详情、`OtherPages.tsx` 举报队列 / 空间详情 / 处置记录 / 限流与容量、`dialogs.tsx` 处置弹窗），调用分享服务 `AdminApi`（`apps/share-cloudflare/api/admin-entry.ts`）。
- [ ] 线上部署与第 5 节前置配置；埋点与反馈对照旧页面核对数据。
- [ ] 收尾：后台架构事实沉淀到 `docs/architecture/`，删除本目录并更新索引。

本文属于进行中任务，按 90 天期限维护。
