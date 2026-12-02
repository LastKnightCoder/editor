# SQLite 复制端口

`native-port-napi.cpp` 与 `native-port.hpp.inc` 为桌面正式 SQLite 补丁的源码。端口附着在已有 `better-sqlite3` 连接，提供 Session 捕获、变化检查、应用核验、只读依赖采集与快照令牌；合并规则归共用 TypeScript 内核。

内部事实捕获与设备事务增量使用两个独立 Session。设备边界可在事实捕获之前开启、在其结束之后取得净变化；保存点回滚不留下失败行，关闭其中一个不会提前关闭另一个。它用于同一设备规划缓存与原生 CAS 的变化提交，不是提供方可以调用的远端 SQL 接口。

`applyCaptured` 仅还原本机原始捕获，要求外层事务，在SQLite应用变化期间暂停SQL触发器并恢复原设置，包括应用失败的路径。来源触发器结果已在原changeset内，不能重复执行导致本机回执冲突；调用方须提供完整物理依赖。普通 `apply` 及远端逻辑事件的安装继续执行既有作用域和副作用核验。这一端口不接受提供方直接交付的变化包。

内部 `watchCommit` 使用 commit／rollback hook 唤醒事件循环，不在 SQLite 执行中运行 JavaScript，也不把 commit hook 视为成功证明。驱动在连接空闲且没有事务时读取 TEMP 通知回执，保存点和外层回滚自动撤回对应通知；通知只作本机派生失效，不参与复制或耐久恢复。回调由驱动保留，原生只持弱引用；唤醒句柄不阻止进程退出，关库取消回调并释放句柄。

## 开发

修改原生源码后，先按 `pnpm patch better-sqlite3@13.2.0 --ignore-existing` 取得干净的编辑目录，再执行：

```powershell
node scripts/sqlite-replication-source.mjs <编辑目录>
pnpm --config.ignoreScripts=true --config.verifyDepsBeforeRun=false patch-commit <编辑目录>
node scripts/ensure-desktop-sqlite.mjs --force --electron
```

提交 canonical 源码、生成的 `patches/better-sqlite3@13.2.0.patch`、workspace 补丁配置与 lockfile。`ensure-desktop-sqlite` 会核对已安装源码与 canonical 文件，编译 Node-API 二进制并经普通模块加载路径核验 Session、BLOB、有符号 64 位整数与提交唤醒；`--electron` 使用同一二进制检查 Electron。不能只改隔离实验输出或只改补丁副本。

桌面 `rebuild` 调用同一构建入口。协作服务器的独立 SQLite 版本不受此命令重编译。打包后的模块位置与可加载性由 `apps/desktop/scripts/verify-native-runtime.mjs` 另外核验，开发端通过不代表打包已通过。

接收必须经过正式复制存储核验和短事务提交，不能让提供方调用原生 apply 或在持有写锁时等待网络。事务、身份与传输边界见 [复制架构](/docs/architecture/database-replication.md)。
