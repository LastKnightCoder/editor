# Tau 自动同步技术 spike

一次性工程实验，验证稳定正文状态、真实持久化、最小创建导入和传输边界。全部使用自动创建的临时资料库；新增表和导入器只属于实验，没有接入产品或公开 SDK。实验退役时连同本目录、Rust 桥和对应 runner 一起删除。

## 进度

- [x] Investigate/Triage/Understand the problem：核对真实入口；既有日志、正文和持有测试基线为 4 文件、29 项通过。
- [x] 验证正文、创建导入、故障恢复和移动 Rust 核心：12 项观察已记录，区分原型与产品路径。
- [x] 验证存储发布与重复确认：2 项传输观察，完整 runner 14/14 项通过。
- [x] 完成 TypeScript、lint／格式、Rust 构建／格式、架构边界与文档检查，并形成结果报告和宿主最小接口建议。

## 运行

从仓库根目录执行，需 Node、pnpm、Rust 与本仓库依赖：

```powershell
node scripts/spikes/run-tau-auto-sync.mjs
```

runner 使用锁定的 Rust 依赖构建移动核心桥，再运行独立 eval 探针。离线构建要求本机 Cargo 缓存已有锁定依赖；首次缺失时先按 Cargo 的缺依赖错误准备缓存，再运行。常规产品测试不会自动收集这些实验。

`output/tau-auto-sync-spike/` 保存机器可读观察结果。`observed-gap` 表示实验成功复现一个现有缺口，不是该功能已实现；`verified` 表示指定实验范围通过。

## 验证边界

- `nativeOpen` 使用现有宿主路径，复现本机身份／随机基线与跨设备需求的差距。
- `canonicalOpen` 是实验接线，使用稳定正文 ID 及主库中的可搬运 Yjs 状态。正文接纳、日志和投影使用真实生产模块。
- `card-import.ts` 是原型导入用例；复用正式正文校验、编号分配和卡片持有，补充现阶段缺少的远端身份和回执接线。
- Rust 桥直接编译移动端 `content_contracts.rs` 与 `contract_storage.rs`。快照与不透明状态的组合保存由实验封装；没有覆盖完整 Tauri 命令、任务联动或手机 WebView 生命周期。
- 文件系统对象存储替代远端传输边界，分块与现有数据库版本协议使用生产代码。未连接实际 S3／WebDAV 供应商。
