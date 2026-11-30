# 应用插件契约与开发宿主

跨端公共 API、作者职责与校验规则见 [跨端契约](/plugins/tau-plugin-template/docs/portability.md)，逐项宿主支持和作者适配范围见 [API 支持矩阵](/plugins/tau-plugin-template/docs/portability.md#各平台可用的接口)。

生产边界：构建器生成格式 4，宿主按目标平台、最低客户端版本与实际运行 profile 选版；桌面、Android、iOS 通过固定插件中心安装。作者只使用公开插件 API 与平台声明，构建器自动生成白板装配信息；内部宿主入口不随作者 tarball 发布。当前边界见[跨端宿主架构](/docs/architecture/plugin-portability.md)。

同步插件从SDK0.10.0起通过渲染端context.sync.register注册，使用context.fetch访问宿主网络；不支持manifest.sync或Node后台执行，CLI不再提供同步。SDK0.11.0同时提供context.mcp，支持同一插件注册同步与多个MCP。内容codec的历史Node执行路径另记TODO，本轮不改其行为。同步插件的渲染进程边界见[跨端宿主架构](/docs/architecture/plugin-portability.md)与[桌面插件运行时](/docs/architecture/desktop/plugins.md)。

本包提供应用插件 API 和生命周期。渲染插件与应用在同一环境运行，业务数据接口通过 manifest 声明与运行时授权约束，但不提供安全隔离。格式 2 的本机后台在独立进程执行，需用户另行授权，本机系统权限不受沙箱限制。registerTrusted 是保留的宿主方法名。正式插件从插件中心安装。

白板协作作者的冻结数据接口、版本与权限边界见 [白板协作插件](/plugins/tau-plugin-template/docs/whiteboard.md)。

## 入口

核心与协议全部由 TypeScript 维护：`src/contract.ts` 是作者生命周期、命令和私有存储契约，`src/index.ts` 保留原公开导出；`src/host.ts` 是桌面和示例共用的正式宿主，`src/lifecycle.ts`、`src/storage.ts`、`src/file-storage.ts` 承担清理和存储。`scripts/` 只做构建/启动/验收编排，不维护第二套宿主。QuickJS/WASM 选型与权限隔离未采用，当前流程不依赖它们。

面向作者的产品/领域 API 从 `@tau/plugins` 根入口获取，UI 组件从 `@tau/ui` 获取（PS-015）；不直接依赖 `@tau/editor/api` 等内部包。当前 SDK 提供基础、页面、自定义设置、摘录提供方和静态编辑器扩展契约。

- `@tau/plugins`：definePlugin、插件实例、上下文、命令、JSON 和资源清理契约。
- `context.mcp.register`：注册多个 MCP，本地 tools 与外部 stdio / streamable-http 互斥；复用应用 MCP 页面、快捷面板及开关，激活成功才发布，停用自动回收。作者说明见 [mcp.md](../../plugins/tau-plugin-template/docs/mcp.md)。 MCP 显示名称与说明接受 `PluginMCPDeclaration` 的词典引用，运行时 `PluginMCPDefinition` 保留字符串视图；换语不重新登记，工具调用标识、AI 描述和参数不翻译。
- `context.notifications.send`（SDK 0.28.0）：发送应用内、独立窗口或按焦点自动分流的通知；返回单条撤销句柄，停用时自动回收。用法见 [通知与语音](/plugins/tau-plugin-template/docs/notifications-and-voice.md)。
- `@tau/plugins/host`：PluginHost、存储适配器及内存存储。插件代码不应导入此入口。
- `@tau/plugins/node`：Node 私有文件存储适配器，由宿主选择目录；不进入插件公开上下文。

后两项是当前内部宿主开发入口，不属于作者 SDK 契约；外部发布前收回或移至宿主包。不会通过根入口暴露宿主类或 Node 能力。统一入口只承诺受支持的公开能力，不是内部包导出的全集。

### Agent 运行模块

普通插件在 activate 中先通过 `await context.agentExtensions.runtime("agent/runtime.mjs", { signal })` 取得自己包内模块的不可变版本引用，再调用 `context.agentExtensions.register({ id, list, prepare })`。引用绑定登记时的完整 manifest/integrity 快照，不是可覆盖的安装目录路径；准备可以取消，完成后归本次插件激活实例持有。提供方在整个激活成功后发布，停用或激活失败时注销并取消在途准备；重新启用产生新 generation。list 返回当前资料库为新会话启用的已准备扩展快照，prepare 显式准备指定候选，不隐式启动运行模块或覆盖现有会话。下载、可选包目录与启用配置由提供方管理。

桌面会话创建在入口捕获资料库及其提供方代次，按 list 装配扩展；需要指定快照的内部调用方可显式传 extensions。主进程在首次异步操作前取得模块版本租约，将逻辑引用与缓存中的物理入口分别交给容器。插件更新、停用或卸载不会替换已运行实例的代码；父会话创建托管子 Agent 时继承这份快照，并分别持有到真实进程退出。准备失败或原版本已释放会明确报错，不猜测最新版本。

携带 Agent 代码的格式 4 包使用 `profile: "agent-v1"`，通过 `agent: { apiVersion: 1, runtime: "node", modules: ["agent/runtime.mjs"], assets: ["agent/options.json"] }` 声明模块与依赖文件，并为每个文件提供 integrity。modules 是独立 JavaScript 入口，assets 可包含其 JSON、WASM、相对导入等依赖。运行要求由 profile 协商，旧宿主明确拒绝不认识的 profile；这些文件不伪装成 Web 入口或 Skill Markdown。

`@tau/plugins/agent` 定义提供方、准备后的扩展包和 `defineAgentRuntimeModule`；`agent-protocol` / `agent-peer` 提供双向领域协议。运行模块在原生会话进程执行，函数和引擎对象通过同进程绑定取得，不跨 IPC 序列化。

`@tau/plugins/agent-submissions` 的 `agentSessionControl` 暴露会话上下文、提交、状态观察、定向取消和通用 operate。接收回执与原生执行完成分开；输入、请求、物理代次和逻辑代次贯穿真实 Pi 预检、命令、队列与完成事件。作者用法与取消语义见[提交与取消](/plugins/tau-plugin-template/docs/agents.md#提交与取消)。

`context.native` 与 `context.services` 使用 `AgentLocalContracts`：`describe()` 返回实际可用版本，`use({ id, major, minMinor, is })` 选择同一 major 下满足最低 minor 的最新对象，并执行调用方的类型校验。`agent-contracts` 是宿主注册表入口；注销仅移除后续发现，不销毁已经取得的对象。资源释放归运行模块的 `context.register()` 与 `context.signal` 管理。

Pi 引擎契约从公开 SDK 的 `@tau/plugins/agent-pi` 取得 `piNative`，返回当前容器真实 SDK。作者安装匹配的 `@earendil-works/pi-coding-agent` 类型依赖；绑定代码只引用其类型，不再打包第二份引擎。运行模块在 configure 阶段通过 `contributeResources` 贡献扩展路径、原生工厂、skills、prompts、themes 与上下文文件，也可通过 `configureResources` 使用完整原生资源加载选项。`onSessionReady` 得到真实 session/runtime；运行中的动态动作继续使用 Pi 原生 API。模块作用域的 session 属性在访问时给出当前原生绑定，异步操作应捕获本次身份。

`@tau/plugins/agent-services` 的 `agentRpc` 提供实际宿主领域协议的请求/事件入口，调用时绑定当前会话；载荷和错误仍按对应 domain/method 的版本协商。它不等同于未注册的业务领域服务，未知方法显式失败。

`agentHostServices` 提供宿主服务发现与调用：先用 `forSession(context.session)` 捕获完整会话身份，再调用 `describe()` 或 `request({ domain, method, payloadVersion, payload }, { signal, onProgress })`。旧身份不会跟随后续选中的资料库；过期调用在分派业务前失败。宿主注销方法不替换已分派执行器。当前桌面端提供 `tau.compiler` 的 `tailwind.compile` / `ffmpeg.run`、`tau.videoExtractor` 的 `probe` / `getCaptions` 与 `tau.git` 的 `publishSnapshot` / `selectCacheDirectory`；具体用法见[运行模块宿主服务](/plugins/tau-plugin-template/docs/agents.md#宿主服务)。

`@tau/plugins/agent-blobs` 的 `agentBlobs` 提供会话绑定的二进制资源。`put(Blob)`、`adopt(reference)` 和 `retain(reference)` 返回资源句柄，支持按需 `stream()`、生成含真实字节的原生 `Blob/File` 的 `toBlob()` 与显式 `dispose()`。资源引用含运行时和会话代次，跨作用域持有须 retain 新租约；释放一个租约不撤销其他持有者。分块传输不限制整个文件大小，应用关闭原生进程后回收剩余租约。

普通入口的 `context.agentExtensions.expose({ domain, method, payloadVersion, execute })` 将原上下文中的回调登记为不可变服务引用，激活成功后才发布。运行模块通过 `@tau/plugins/agent-plugin-services` 的 `agentPluginServices` 按会话捕获客户端，用 call(reference, payload, options) 调用原回调。回调保留同步函数和闭包；引用含原插件、工作区、方法版本与注册代次，注销或重建不会转交给同名新实现。桌面内置 Markdown 操作复用原窗口的真实服务，自定义 codec 可在 expose 回调中调用原 PluginContext。详见[同步函数的执行位置](/plugins/tau-plugin-template/docs/agents.md#保留同步函数和原插件上下文)。

每个宿主绑定一个工作区和一个共享存储适配器。宿主使用 `registerTrusted` 显式登记可信定义，再 `enable`；仅注册不会执行插件代码。每次启用调用 `create` 生成独立实例。命令全名是 `插件ID:局部命令ID`，重复注册报错。

## 包协议

`@tau/plugins/unified` 提供格式 4 的校验与构建，`kind`、`targets` 和运行声明分别表达类型、平台与执行要求。已发布格式 1/2/3 在读取边界保留原契约，安装、更新与恢复共用既有事务，不改写 ZIP、摘要或插件私有数据。清单和宿主边界见[跨端插件架构](/docs/architecture/plugin-portability.md)，作者用法见[多端适配](/plugins/tau-plugin-template/docs/portability.md)。

## 页面

`context.pages.register({ id, title, component, match?, getId? })` 返回可打开和注销的句柄，自动随插件回收。`open(params?)` 的参数只支持字符串、有限数字与布尔值，缺省为空；完成表示导航请求已交给宿主，不代表组件所有副作用已执行。组件从 PluginPageProps 取得自己的 context 与只读 params。单实例及参数实例由页面宿主处理，宿主不支持页面时注册明确报错。

页面组件还可通过 `PluginPageProps.pageContext.register(() => value)` 提供当前页面上下文。value 的 JSON 形状完全由作者决定；在组件 effect 中注册并注销，现有 `get_current_context` 将当前实例返回值原样放入 `page.pluginContext`。页面操作继续独立使用 `context.mcp.register`。需要包含此能力的 SDK 和客户端构建。

核心仅使用 React 的类型，根入口没有 React/DOM 运行时依赖。桌面页面承载见 [桌面插件运行时](/docs/architecture/desktop/plugins.md)。内部 host 入口还提供 createBrowserStorage，要求宿主显式注入 Storage，不在模块加载时访问 window。

宿主可通过 subscribe/getRevision 响应状态与命令变化，listPlugins/listCommands 供开发台和命令面板使用；这些不是作者的公共业务 API。

C08-A 为 activate 设置 10 秒期限；取消后最多再等 5 秒，不延长原期限。deactivate 和全部逆序资源清理共用 5 秒预算，超时后仍调用其余清理函数。激活超时或清理失败进入 restart-required，普通激活错误且清理成功仍可重试；listPlugins 的 error 保留失败原因。宿主重建时通过内部 restartRequired 集合共享隔离身份，不能通过注销/重新登记绕过；桌面在窗口内保留该集合，并等旧宿主收尾后建立新宿主。提前调用 dispose 的资源仍跟踪其 Promise，不把未决清理当成成功。生命周期与收口语义以 `packages/plugins` 实现为准。

插件只通过注入的 `PluginContext` 注册命令和使用自己的存储。`register` 管理订阅等资源；命令自动登记清理。`deactivate` 用于释放业务资源，调用时 signal 已取消，不能用它进行新的存储写入。应在正常操作期间完成保存。

停用立即取消旧实例信号，随后执行 deactivate 和逆序清理；一个清理失败不阻止其他清理。重新启用创建新上下文，旧回调无法通过上下文继续操作。激活失败也回收已有贡献，之后可以再次启用。unregister 删除定义但保留数据；dispose 停止整个工作区宿主。

## 自定义设置

`context.settings.register({ id, title, description?, component })` 注册设置分区，返回自动回收的 `PluginSettingsHandle`（id/open/dispose）。组件从 `PluginSettingsProps.context` 取得实例作用域，读写使用既有 context.storage；无需直接导入桌面设置 store，也没有重复的 settings.get/set。

同一插件内局部 id 不得重复；打开已注销/停用的句柄或在无适配器宿主注册会报错。桌面统一从「设置 → 插件」进入，每插件有宿主管理详情，注册的分区作为详情内分组；open 仍定位原分组，不进入 Page。停用后管理信息和启用按钮保留，自定义组件和 Portal 卸载；重新启用读取原值。每次挂载拥有独立查询缓存与局部错误边界，防止旧异步结果污染新分区。对象级配置与单次操作参数留在业务页面。

首个样本采用即时保存，保存成功后更新 UI，失败显示错误并可重试。这里只保存本机工作区偏好，没有通用未保存草稿守卫、同步或凭证服务。

## 编辑器

扩展通过根入口的 `defineEditorExtension`、`defineEditorElement` 与 `EditorElementRenderProps` 定义，在插件定义的 `editorExtensions` 中静态声明；Markdown 与字数规则分别放入 `editorCodecs`、`editorMetrics`。节点、命令、热键、节点菜单、块菜单与 `behaviorsFor` 沿用编辑器协议，另有插件专用的 `styleSources`、`htmlSerializers`；只提取公开字段，不开放原始 Slate 包装器，也不承诺内部扩展接口全集。Slate/React 仍是作者声明的生态依赖。

扩展 ID、节点 type、命令 ID 和 codec type 使用 `插件ID.` 前缀，避免碰撞内核及其他插件。自定义节点可增强根入口 `EditorElementMap`，行内类型同时登记 `EditorInlineElementMap`。纯 codec 的类型为 `EditorMarkdownCodec`，定义放在独立文件，避免执行端加载 UI。

SDK 不提供运行期动态注册编辑器扩展的接口。静态内容由 ContentPluginRegistry 统一校验和装配，启停与更新按宿主内容快照生效；已有命令、菜单和节点交互继续由编辑器内核执行。作者流程见[编辑器扩展](/plugins/tau-plugin-template/docs/editor.md)。

## 标准 fetch

context.fetch 的类型直接是 typeof globalThis.fetch，使用 RequestInit、Request、Headers、FormData、Response 与 AbortSignal。非 2xx 正常返回，正文通过 json/text/blob/arrayBuffer/formData 或 body 流读取；超时由调用方使用 AbortSignal.timeout。没有 PluginHttpMethod、JSON DTO、连接 ID 或额外传输限制。

宿主注入 fetch 执行器；SDK 只将激活期 signal 与调用方信号合并，停用取消请求及响应流。桌面底层使用主进程原生 fetch，通过内部 IPC 按需传输；旧 nodeFetch 及其选项/IPC/消费者已迁移，不保留兼容层。内部 hasBody 等元信息不导出为作者 API。

执行环境是宿主 Node，不自动继承页面 Cookie/CORS；认证由业务负责。微信读书样本通过业务依赖取得已有账号配置并以标准请求头认证，不在 SDK 增加全局凭证接口。支持二进制、multipart 与流。实际账号尚未联调。

## 摘录提供方与材料动作

`context.excerpts` 让插件成为 Tau 外部摘录的提供方：先 `register({ label, open? })`（每次激活一次，随停用回收），再用 `replace(source, items)` 以全集覆盖一个来源（缺席条目软删除），或 `patch(source, { upsert, remove })` 增量写入；`sources()` / `items(sourceKey)` 读回本插件的来源与条目（条目含写入字段、`ref` 与删除状态，可据此离线还原）。来源类型由宿主取插件 ID，插件只能读写自己的摘录；写入落到宿主绑定的工作区，停用后拒绝。

契约：`externalId` 在插件内唯一且稳定，它不变则 Tau 中的引用一直有效；摘录归用户，插件停用、卸载后照常可搜索、引用、展示（名称 `label` 持久化），只能软删除。`anchor` 是插件私有定位，宿主只存储、按键名规范化后比较；展示只用 `label`、来源 `title` 与条目 `location`。打开原处时先交给已启用提供方的 `open`，否则打开条目或来源的 `url`（仅 http(s)）。内容不变的重复同步返回 `updated: 0`。外链在桌面经 `window.open` 交给系统浏览器。

`context.materials.actions(ref)` 返回客户端对一条材料可执行的动作（目前为转为卡片；不含其他插件注册的对象动作），`ref` 来自 `items()`，对插件不透明。动作自带结果提示，客户端新增动作时插件自动获得。

## 数据和并发

存储只有异步 get/set/delete，数据是 JSON 副本，按工作区和插件隔离。当前不提供通用事务、SQL 或全局设置对象。get 后 set 不承诺原子读改写；如果将来需要并发计数等场景，再设计相应的版本检查或事务 API，不伪造保证。

存储适配器接收宿主产生的 scope，实际写入提交前必须校验其 signal。提交后的副作用不会因停用自动回滚；在途命令的旧结果会被宿主拒绝。操作异常正常返回调用方，不改变其他已启用插件。

此处的作用域约束防止正常代码意外串库和旧回调写入，不限制恶意同进程代码。未接入超时强杀、内存限额或跨进程 RPC，不用于不可信插件。

文件适配器按工作区与插件组合的摘要选择文件，默认每个命名空间最多 1 MiB；写入通过同目录临时文件、文件同步和原子替换完成，失败保留旧值。损坏或不兼容版本明确报错，不静默覆盖。每个数据目录只有一个写入适配器，同一进程的多个宿主应共享它；不支持多个进程同时写同一目录，也不承诺跨文件事务或整机掉电后的目录持久性。

每次读取从磁盘获取，因而重建适配器后可恢复；队列串行合并同命名空间的键写入，避免不同键相互覆盖。提交点前检查取消信号，提交发起后不声称停用能撤回已经开始的原子替换。

## 运行

```sh
pnpm --filter @tau/plugins check
pnpm --filter @tau/plugins test
pnpm --filter @tau/plugins build
pnpm --filter @example/plugin-workbench demo
```

示例插件在 [plugin-workbench](../../examples/plugin-workbench/README.md)，只依赖公开契约。工作区包保持 private，作者 npm 包由独立打包脚本生成，不直接发布工作区源码。

包内 `build` 使用 esbuild 生成内部 ESM 验证产物，workspace 包保持 external；类型由 `check` 单独验证，当前工作区 exports 仍指向源码，不把这里的 dist 当作独立 npm 包。

仓库根运行 `node scripts/plugins/package-sdk.mjs`，生成 `@xiongtao.xt/tau-plugins` 与 `@xiongtao.xt/tau-ui` 的可发布压缩包。作者通过 npm 别名安装为 `@tau/plugins` / `@tau/ui`，声明闭包随包交付，根入口运行实现由桌面宿主提供；白板、同步与发布数据子入口的用途见 [site-data.md](../../plugins/tau-plugin-template/docs/site-data.md)。

作者从 [公开模板](https://github.com/LastKnightCoder/tau-plugin-template) 开始，本仓库维护源为 `plugins/tau-plugin-template`。作者文档在模板的 `docs/` 目录（入口 [docs/README.md](../../plugins/tau-plugin-template/docs/README.md)），打包 SDK 时整目录复制进 npm 包；修改公开契约时同步更新对应文档。

编辑器节点的字段声明、源码输入、版本转换、资源与正文传递见[编辑器协作约定](/plugins/tau-plugin-template/docs/editor-collaboration.md)。

## 待办与日程数据

`context.data.todoLists`、`calendars` 提供目录 get/query/create/update；`todos.get`、`calendar.get` 按稳定身份读取。普通独立待办可写清单和提醒列表，日程可写提醒，备注通过 notesRef 接入 `context.content`；没有备注时用 `calendar.ensureNotes` 建立空正文。`calendar.query({ view: "stored" })` 只枚举持久日程，可省略日期窗口。创建的可选 `{ requestId }` 用于中断后重试，回执和原创建同事务保存，删除后请求失效。详细作者契约唯一维护在[读写用户数据](/plugins/tau-plugin-template/docs/task-data.md)。宿主实现 `DataAdapter.schedule` 才表示支持这套完整契约，缺失时新增读写明确拒绝；它不注册第三方同步协议。增量读取由独立的 `DataAdapter.readChanges` 接线，公开入口为 `context.data.changes.query`，不要求已有普通读写 API 改用增量。

`data.changes.query` 的游标状态机由 SDK 共用，两端数据层在短事务内返回身份页、水位和保留边界。首次全量补偿扫描期间的变化，之后固定增量上界；checkpoint 只在整轮结束返回。删除保留原身份，作用域/范围/历史失效返回 PluginSyncResetRequiredError。作者契约见[按游标读取变化](/plugins/tau-plugin-template/docs/task-data.md#按游标读取变化)。

重复与正文待办通过 `DataAdapter.todoRecurrence` 接线：规则创建/分段修改、原子实例状态补丁与持久状态分页；实例 CRUD 使用 `writeTodoOccurrence`，不会回退为整系列操作。普通正文待办可以设置多个绝对时刻。重复独立待办和重复正文待办可以设置多个偏移，以本地实例日零点为基准。`readChanges` 必须贯通 todoSource 并回传已支持来源；SDK 拒绝未完整支持正文来源的宿主结果。具体签名与边界见作者手册，宿主不实现远端协议。

目录写入由可选 `DataAdapter.directoryWrites` 接线，沿用 todos/calendar 的 write 权限、条件版本和创建防重。`editable` 表示目录元数据资格，`writable` 继续表示内容写入资格；归档用户目录可改名而不解除归档，系统目录不可改。目录领域入口负责局部更新、曾用名和事务，回执支持 todo-list/calendar，旧库保数据升级后继续保留已退役请求。作者用法见[创建和修改目录](/plugins/tau-plugin-template/docs/task-data.md#创建和修改待办项目日历)。

业务对象通知统一使用 `context.events.on` 的 `<对象>.created/updated/deleted`，待办、日程、待办项目与日历目录分别为 todo、event、todo-list、calendar。回调按订阅类型推导，对象 ID 必填；workspace.reset 是不带 ID 的资料库级通知。提交后送达、回滚不通知，跨拥有者不合并；旧的待办/日程集合事件已移除，不提供第二套订阅方式。同步仍用 changes.query 补读，作者契约见[订阅变化](/plugins/tau-plugin-template/docs/user-data.md#订阅变化)。
