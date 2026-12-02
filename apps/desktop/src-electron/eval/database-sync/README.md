# 通用数据库增量与原位更新 spike

目标：相同数据库结构与协议下，普通业务 SQL 自动产生增量；传输插件不理解表和字段；接收保持数据库与页面实例，局部呈现数据变化。只使用临时数据库，不接入生产同步。

## 进度

- [x] Investigate/Triage/Understand the problem：确认本机 Node 原生 Session 可用、触发器重复执行风险与现有缓存／正文绑定；既有待办 UI 测试 2 项通过。
- [x] 验证通用捕获、事务、同结构门禁和可靠恢复。
- [x] 验证不认识业务的真实传输，以及列表／正文原位更新；完整 runner 21 项按预期完成。
- [x] 汇总产品缺口；已完成类型、lint／格式、架构边界、文档检查与可复现结果报告。

## 运行与证据

从 worktree 根目录执行，需要已安装的项目依赖与实测支持原生 Session 的 Node 24+：

```powershell
node scripts/spikes/run-database-sync.mjs
```

结果保存在 `output/database-sync-spike/`。`verified` 是指定范围的验证通过，`observed-gap` 是成功复现一个缺口，不能当作对应能力已经实现。原型源码不进入生产入口，eval 也不进入常规单测收集。

## 实验边界

本机 Node 24.4.1 内置 SQLite 有原生 Session API；此前 Node 测试用 better-sqlite3 构建未提供该能力。本轮用原生 API 验证通用复制，不能据此声称 Electron／移动适配已接入。

- `Replica.write` 是实验统一事务入口；裸写和其他连接不会自动被它捕获。
- 接收用事务性 DDL 暂停触发器，临时关闭重复级联并在提交前完整检查外键。这是实验手段，生产应有适合高频接纳的驱动能力。
- 同字段、物化派生计数和已落库协同 BLOB 冲突保持阻塞，未定义最终自动合并规则。
- UI 使用实际 React／TanStack Query 和 Slate／NodeTree，未接入所有现有产品页面。

只做行为测试，不做截图或浏览器视觉验收。实验被正式方案替代后，删除本目录与对应 runner。
