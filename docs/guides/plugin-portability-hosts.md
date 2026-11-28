# 跨端插件真实宿主校验

## 隔离验证模式

使用 plugin-validation 模式时，保留正式 AppShell 和原生安装服务，仅注入行为验证器。以独立应用标识和测试资料库运行，从实际功能入口核对插件页面与正文；报告写入隔离库的 validation.host/report。普通构建不得包含验证器或固定包来源，验证模式的结果不替代真实设备交互验收。

## 正式包功能验收

1. 安装与插件最低版本匹配的正式客户端，用测试卡片验证；桌面从侧栏「插件」进入，Android 从「我的 → 插件中心」进入。
2. 下载或更新计数器、ABC、HTML、自定义组件块、TikZ、Typst、图册；桌面主动启用后完全退出重启。核对本机目录选择的是兼容版本，页面入口与编辑器插入项恢复。
3. 计数器增加并保存；各编辑器分别验证插入、源码编辑、预览、保存、再次修改后取消。React 检查按钮交互，图册检查本地图片授权、添加、排序、删除与取消。
4. Android 检查长源码、中文输入、键盘与保存/取消按钮，以及系统返回对浮层的处理。检查下载取消、切页、断网后重试；失败不得替换仍有效的旧包。
5. 完全退出重开，核对计数、正文、源码和图片顺序。按平台、插件版本、复现步骤、实际与期望结果反馈问题。

判据：操作与恢复结果符合预期。功能清单通过不等于覆盖最低系统、全部桌面架构、平板、长文性能或真实云同步冲突；这些专项分别验收。下文的本地包、开发来源和专用验证构建用于开发诊断，不替代正式中心安装。

## 准备同一插件包

先按 [SDK 与模板指南](/docs/guides/plugin-portability-sdk.md)生成本地 tarball 并完成仓库外构建。再在仓库根运行：

```sh
node scripts/plugins/prepare-portability-validation.mjs output/plugin-phase-a/author-frozen-report.json
node scripts/plugins/serve-portability-validation.mjs
```

判据：output/plugin-portability-validation 生成计数器/ABC ZIP、sources.json、artifacts.json 与 desktop 目录；服务仅监听 127.0.0.1:2430。计数器使用作者报告中的 ZIP；ABC 固定测试版本只补跨端清单，JS/CSS 不改。重新生成产物后重新核对摘要，不混用旧报告。

## 桌面

桌面 0.59.1 的正式构建可直接在插件中心选择兼容的格式 3 版本：下载后在已安装页启用，内容插件完全退出并重开生效。检查 v2 返回的是 desktop 目标，包内格式与清单保持原样；更新/恢复沿用同一来源并保留启用意图。非固定中心来源的格式 3 在正式扫描/启用/启动时拒绝。以下显式目录只用于开发验证。

退出开发应用，再以 TAU_PORTABLE_PLUGIN_DIR 指向上一步 desktop 的绝对路径启动未打包 Electron。该目录只用于本地验证；不要复制到真实用户的生产 plugins 目录。修改 .enabled.json 选择加载的插件后完整重启。

判据：真实侧栏出现计数器入口，点击进入 plugin-page；增加计数后重新打开保留；说明 Dialog 可关闭，离开守卫返回 false 时不能导航；停用后入口失效。ABC 进入普通正文，与独立内容转换使用同一快照。控制台有包错误时排除重复 ID、摘要和能力不兼容，不能改格式号绕过。

可用同一构建产物执行真实桌面 Page 集成测试：

```sh
TAU_PORTABLE_VALIDATION_ARTIFACTS=/绝对路径/output/plugin-portability-validation/artifacts.json pnpm --filter desktop exec vitest run src/features/plugins/__tests__/desktop-plugins.test.tsx
```

## Android 与 iOS

原生验证使用专用应用标识，不覆盖正常 Tau。先检查 SDK/JDK/Xcode 与目标模拟器可用，再在 apps/mobile 依次构建，避免两个 Tauri CLI 共用开发通信状态：

```sh
pnpm exec tauri android build --config src-tauri/tauri.validation.conf.json --apk --debug -t aarch64 --split-per-abi --ci
pnpm exec tauri ios build --config src-tauri/tauri.validation.conf.json --debug --target aarch64-sim --ci
```

Android 安装前执行 adb reverse tcp:2430 tcp:2430，再安装构建报告中的 APK。iOS 使用 simctl install/launch 安装构建报告中的 simulator .app；IPA 导出与签名不是该项判据。只清理专用验证应用的数据，不清用户主应用或其他模拟器数据。

验证构建保留正常 AppShell。首次运行经原生服务下载、暂存、提交并启用两个包，重新加载后依次验证“我的”入口、计数持久化、Dialog 返回、正常卡片正文中的 ABC 源码编辑与保存。结果保存在测试库 plugin_kv 的 validation.host/report，可通过调试通道或只读 SQLite 查询取出到 output；不得把旧报告当作本次结果。

Android 自动正文验证完成后，可执行真实系统返回补测：

```sh
node apps/mobile/scripts/plugin-portability-android-back.mjs
```

判据：report.status 为 passed，两端 sources 的 ZIP 摘要完全相同。完整杀进程再打开后再次查询计数与正文；报告只能证明列出的行为，不能代替真机手感、系统最低版本或商店审核。

## 移动业务数据插件设备验收

移动业务授权与数据（卡片 / 文章 / 项目 / 项目文档 / 待办 / 日程 / 选择与打开 / 自有数据 / 检索与 @ / 公共正文组件）在 Android / iOS 用同一测试插件按「授权 → 读取 → 创建 → 编辑 → 删除 → 恢复 → 撤销」走查：

- 授权排队时切库 / 停用 / 撤回，旧请求取消；拒绝、始终允许、撤销、阻止与重启语义一致；权限损坏不放行，卸载清理，不同工作区与设备不继承。
- 分页稳定、查询条件绑定；未授权不返回业务数据；并发修改抛 `PluginConflictError` 不覆盖用户草稿；相同库名被同步替换后旧会话失效。
- 未知节点、契约与资源的复制 / 追加 / 恢复完整；协作写入走投影；删除与快照原子，恢复不覆盖后来数据，共享正文保留。
- 应用与插件能观察用户编辑、插件写入、协作与恢复的变化；撤权停止事件投递。
- 自有数据追加：停用 / 切库期间的在途关联与事务、双插件事件隔离、跨设备认领孤立数据、共享正文一处删除后另一处继续编辑、恢复冲突与七天保留。

## 安装、更新与失败恢复

在普通开发模式的“我的 → 插件管理”粘贴 id/version/url/size/sha256 描述。新包默认停用；启用意图、更新、备份恢复均在下一完整会话生效。待生效更新可以取消。恢复代码不恢复私有数据，作者有不兼容数据迁移时先停止回退并另行处理数据。

检查以下故障判据：

- 摘要、大小、平台或必需能力不符：不求值、不替换 current。
- ZIP 越界、重复条目、链接或超额：拒绝并清 staging。
- 同 ID 并发下载：拒绝第二个任务，不重置第一个任务的取消状态。
- 文件切换中断：switch 日志恢复 current/backup，保留设备启用意图。
- 切库：旧 signal 立即失活，迟到读取/写入不能落到新库。
- 上次模块初始化未完成：下次跳过插件，仍可进入管理停用问题包。运行期同步死循环不能由同线程抢占；开发恢复时用 adb run-as 或 simctl 的应用容器访问，将问题包的 enabled.json 改为 false 后重新启动。

## 自动检查与发行边界

运行 SDK、桌面插件/Page、移动端、公共 UI、编辑器提交守卫、源码组件及博客测试，并执行各包类型检查、Rust 测试、普通 Vite 构建、plugin-process-boundaries 与 check:docs。普通移动产物不得包含自动验证入口、2430/8787 固定测试来源或 spike 入口。模拟器测试包只写本机中心；生产发布另按门户运维手册先备份迁移、再 Worker、最后网页，并保留发行开关。

## 本机中心与移动数据接线

1. 在仓库根执行 `pnpm --filter @tau/plugin-portal db:local`，只迁移本地 D1，包含 0012；不得使用 remote 参数。
2. 本机 API 的开发配置中设置 PORTABLE_PUBLISH_ENABLED=true、PORTABLE_PLATFORMS=desktop,android,ios；生产开放平台单独按运维手册核对，不从本机测试配置复制。API_ORIGIN 必须是移动设备可访问的完整 origin，不带路径或尾随斜杠。
3. 执行 `pnpm --filter @tau/plugin-portal dev:api`。格式 3 测试包经本机上传、人工审核后发布到本地 R2；使用隔离测试身份，不把测试提交写入生产中心。
4. 移动调试构建前设置 TAU_PLUGIN_CENTER_API 为该 origin。Android 使用本机 HTTP 时，通过 `adb reverse tcp:8787 tcp:8787` 连接本机 8787 端口；iOS 模拟器可使用本机地址。0.2.1 release 构建忽略此来源覆盖，只接受固定正式中心的安装，拒绝开发 URL 与旧调试来源。原生具备安装能力仍须中心开放对应平台、存在已审核兼容版本。
5. 通过 services/pluginCenter 或 data/center-queries 读取目录/详情/历史、resolve 与 status。确认原生 config 返回正确平台/应用版本；页面提供的 host 不能覆盖原生宿主声明。
6. 安装只传 pluginId/releaseId。判据：暂存记录来源匹配、清单与审批一致、重新核验后提交；下载取消、清单不符或撤回后不能替换当前包。重启生效后原文与 KV 保留。
7. 通过本机中心撤回测试版本，切应用到后台再回前台。判据：页面停用、正文禁止继续写入、原数据保留；断网重启仍拦截已确认撤回版本，不能靠恢复备份解除拦截。

自动验证使用门户 API 测试的内存 D1/R2 与模拟认证、Rust 本机 HTTP 测试以及移动 services/hooks 测试。验收时分别记录自动测试、真机、商店审核和 IPA 归档结果，不得用自动测试替代设备与发行验收。

最低系统/WebView、真实软键盘与中文输入、iOS 边缘返回、长按拖拽、平板和长文资源预算由实际设备单独验收。移动搜索只抽取子文本，插件内部源码不纳入索引；这不影响原正文与 Markdown 保真。

## 中心完整模拟器联调

1. 先生成上文的计数器和 ABC ZIP，在仓库根运行 `node scripts/plugins/build-center-validation.mjs`，再运行 `node output/plugin-center-validation/server.mjs "$PWD"`。服务只监听本机，8787 执行真实 API 处理器，8788 控制隔离夹具；不得将其暴露到外网。夹具不持有生产身份。
2. 在 apps/mobile 设置 `TAU_PLUGIN_CENTER_API=http://127.0.0.1:8787`，串行执行 Android/iOS 的 debug 构建，配置改为 `src-tauri/tauri.center-validation.conf.json`；安装本次构建的专用 APK 或 simulator .app。该模式由 Vite 条件分支加载，普通构建必须移除。
3. 专用模拟器与应用 ID 见 `scripts/plugins/run-center-validation.mjs`。分别从仓库根执行 `node scripts/plugins/run-center-validation.mjs android --reset-center` 与 `node scripts/plugins/run-center-validation.mjs ios --reset-center`；不得并行，两端共享本机中心。每端重置中心但生成相同 ZIP 字节。
4. 脚本读取专用应用的 validation.center/report，按阶段真正停止/启动进程、切后台/前台和断开服务 TCP 监听。首次运行只清两个测试插件及其 KV，保留测试工作区；复跑前将该专用应用的 tau-center-validation-phase/checks 与 validation.center/report 清空，不操作正式 Tau 数据。
5. 判据：两端 `output/plugin-center-validation/<平台>/result.json` 为 passed，8 组行为均通过，artifacts 中各 ZIP 的 sha256/size 相同。覆盖商店/详情/权限、安装重启、计数/ABC、跨页更新、损坏包失败、重试/取消、断网重启和撤回持久禁用。报告保留具体平台及时间，不把 HTTP 夹具等同于生产云端端到端验收。
6. 完成后停止本机服务、移除 adb reverse tcp:8787，并关闭本次启动的专用模拟器。真机、视觉、最低系统与 IPA 仍分别验收。
