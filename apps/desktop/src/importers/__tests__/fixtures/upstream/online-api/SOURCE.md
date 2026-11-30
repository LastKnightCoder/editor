# 在线 API 协议夹具

原文件来自 obsidianmd/obsidian-importer 固定提交 `fa9444a188459f227b07ec121ad03d26bd6b301a`，MIT 许可随附。

| 文件 | 原路径 | SHA-256 |
| --- | --- | --- |
| airtable-example-base.json | tests/airtable/example-base.json | 4d987554c35ef92759ae66a271f50e6bb46ff0a16115c0842573d11247f3698f |
| notion-example-page.json | tests/notion-api/example-page.json | cd11dfb9f20fd0cd537085c510be8e7c8c6a0f7b912a2719c07e936c4c35ffea |
| notion-example-database.json | tests/notion-api/example-database.json | 4ec0ded515f52ea269294e15a51786b0fc3c5415ed8d0f9222c8b6834ecd21fb |

上游明确注明三份文件都是按 API 形状手写的复杂数据，不是实际用户 Base 或工作区的网络抓包。这里保持原始字节；测试的分页、限流、权限、媒体与大容量变化均另外构造，不冒充真实账号验证。

客户端协议对照 Airtable Web API 的表结构 / 记录接口，以及 Notion 官方 `2026-03-11` 版本的页面、数据库、数据源、属性与块分页接口。真实账号验收需要在桌面导入窗口输入仅有读取权限的令牌并共享指定来源；令牌不得提交到仓库。
