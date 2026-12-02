# Tau 统一管理后台

`admin.taunote.app` 提供公开分享运营、应用版本与下载统计、用户反馈管理。只允许 `ADMIN_GITHUB_IDS` 中的 GitHub 数字账号登录。

## 部署顺序

1. 核对正式账号与配置；从干净的已提交源码构建。
2. 创建或核对 D1 `tau-share`、D1 `tau-admin` 和私有 R2 `tau-share-objects`。既有插件中心、统计数据库与资源桶继续复用。
3. 备份需要迁移的数据库，应用各服务的待执行迁移。
4. 部署 `tau-share`、`tau-analytics`、`tau-plugin-portal-api`，确保三个服务都导出 `AdminApi`。
5. 部署 `tau-admin`，绑定上述三个服务；GitHub 登录配置和白名单就绪后核对管理接口。
6. 部署插件门户前端，移除原用户反馈管理入口；插件审核仍留在门户。

分享阅读页随 `tau-share` 发布，管理界面随 `tau-admin` 发布，无需创建额外 Pages 项目。插件门户仍使用现有 Pages 项目。

## 配置

正式目标见 `infra/wrangler.production.jsonc`：D1 只保存后台会话和 OAuth state，板块业务数据仍由各服务管理。

GitHub OAuth 回调地址为 `https://admin.taunote.app/v1/auth/github/callback`。Worker Secrets 为 `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`；通过 Wrangler 的标准输入或仓库外的私有 Secrets 文件配置，不写入仓库。日常部署保留已有 Secrets，不重新生成或轮换。

## 发布

在本包目录执行：

```sh
pnpm exec wrangler d1 migrations list tau-admin --remote --config infra/wrangler.production.jsonc
# 如有待执行迁移，先导出备份，再应用迁移。
pnpm exec wrangler d1 migrations apply tau-admin --remote --config infra/wrangler.production.jsonc
pnpm deploy:worker
```

首次发布可使用 `wrangler deploy --secrets-file <仓库外私有文件> --config infra/wrangler.production.jsonc`，将 Secrets 与 Worker 版本一起上传；上传前同样完成 `check`、`test` 和 `build:web`。

发布后核对 `/login` 返回页面、`/v1/session` 正常响应、未登录的板块接口返回 401；登录后核对三个板块的数据读取。公开 API 不接受自报管理员身份。

回滚只切换 Worker 版本，不恢复旧数据库覆盖当前数据；已有数据迁移不随代码回滚。
