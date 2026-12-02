# 真实驱动增量同步准入验证

使用产品实际声明的 better-sqlite3 和 rusqlite，在临时库验证原生能力。不会打开 Tau 用户资料库，不向同步服务发布数据，不进行视觉验收。

## 运行

```powershell
node D:/coding/editor-worktrees/tau-auto-sync/scripts/spikes/run-native-database-sync.mjs
```

其他 checkout 使用对应路径。入口根据脚本位置定位仓库，不依赖当前目录；先安装工作区依赖。需要受支持的 Node、Electron 二进制、Rust、平台 C/C++ 构建工具与 libclang。Windows 可从现有 Android NDK 发现 libclang，并从 Visual Studio 发现 CMake；其他环境通过 LIBCLANG_PATH 与 PATH 配置工具。

入口依次构建隔离的 Node／Electron 原生模块、构建产品同源 Rust 端口、运行三种宿主，再交叉交换真实 changeset。报告包含本轮 runId，旧报告或空集合不能通过完整性检查。断言失败返回非零；观测到能力缺口时，汇总拒绝本机准入并返回 2。

主入口完成后，可顺序编译 Android arm64 原生样本：

```powershell
node D:/coding/editor-worktrees/tau-auto-sync/scripts/spikes/check-native-database-sync-android.mjs
```

它依赖主入口生成的 Cargo manifest／lock，需要 Android NDK 与 aarch64-linux-android Rust target。结果仅表示原生代码与依赖交叉编译，不能表示 Android 设备运行。

## 文件职责

| 文件                                                                  | 职责                                                                                               |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [桌面原生源码](/apps/desktop/native/sqlite-replication/README.md)     | 同一 better-sqlite3 句柄上的 Session、类型迭代、apply、读依赖与生命周期；正式补丁与隔离探针同源    |
| [桌面构建入口](/scripts/spikes/build-native-database-sync.mjs)        | 复制产品依赖源码到 output，校验唯一补丁锚点，保留上游选项并启用 Session／preupdate；不改已安装模块 |
| replica.mjs                                                           | 临时库事务包装、pending／inbox／receipt、版本复核、事实副作用核验与提交后通知探针                  |
| desktop.mjs                                                           | Node／Electron 真实驱动行为；另检查不叠加实验绑定的已安装产品驱动可加载                            |
| [移动原生端口](/apps/mobile/src-tauri/src/database/replica_native.rs) | rusqlite 同事务捕获／耐久、完整类型迭代、外键动作控制，以及带调用方授权规则的查询依赖作用域        |
| mobile.rs                                                             | 直接包含上述源文件，依赖从产品 manifest 生成；不使用 Tauri／WebView mock                           |
| cross.mjs                                                             | 对账两端类型化迭代，完成 JS → Rust → JS 的真实修改与级联删除                                       |

隔离目录为 output/native-database-sync。二进制、临时库、Cargo 目标目录与报告不提交；源码和断言保留在仓库。

## 验证契约

- 最外层事务、savepoint、提交失败与 pending 写失败不留下半套数据或失败通知。
- 保留 NULL、缺少更新字段、64 位整数、实数、Unicode／内嵌 NUL、空／非空 BLOB 与复合键。
- 回放不重建触发器，不关闭外键；事实只产生一次，保护触发器继续执行，派生计数正确。
- 已记录的 CASCADE 不执行两次；循环引用、UNIQUE 互换及带引用／计数的互换保持有效。
- 非计划事实副作用整组回滚；重复接收不再写活动／outbox；过期计划拒绝覆盖新输入。
- 宿主准入层拒绝未知表／结构和损坏输入；不能依赖 SQLite 对不匹配表的静默跳过。
- 查询依赖包含缓存语句和视图底表；Rust 仍执行调用方授权规则，失败查询清理作用域。
- 真正退出子进程验证本机与接收中断，重开检查数据库完整性并用原输入恢复。
- 运行实际 Tau DDL、FTS 与各端现有 sqlite-vec 扩展，进行跨运行时逐值对账。

## 边界

这是内部原语和准入样本，不是生产同步器。fixture 固定，原始 changeset 尚未解决全局身份、通用冲突、跨版本事件转换和全部写连接接管。

桌面端口已经进入正式依赖补丁，但用户库连接工厂尚未默认启用复制；移动端口未注册 Tauri 命令。读 observer 需要由宿主统一拥有连接并装配，不能绕过其他授权回调；准入探针不替代产品授权策略，Rust 端口显式要求传入授权规则。

53 项通过不表示 53 个业务功能完成同步。其他平台、设备运行、真实资料库、传输和页面原位更新仍需各自验收。
