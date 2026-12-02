# Agent 扩展接口调研与设计草案

调研日期：2026-11-28（Asia/Shanghai）。本文是一次性调研与接口草案，不代表 SDK 已实现；本轮只更新文档与运行临时探针，不修改产品代码。

目标：TauNote 定义稳定、完整的宿主接口，官方或第三方插件可以下载并原生运行 pi extensions；作者也可以直接按 TauNote 规范编写扩展。以真实运行与端到端闭环作为完成标准。

文档类型：一次性调研，唯一位置为本文件；90 天后复核或删除。进入实施时形成自含的任务方案，落地事实更新权威架构和作者文档，活文档不依赖此快照。

## 1. 已确认的设计方向

本节记录本任务用户已确认的方向，替换此前以裁剪能力为前提的方案。

- **能力优先**：宿主现有能力完整开放，不以安全为由只提供一个功能子集。
- **真实运行 pi**：使用真正的 pi AgentSession、ExtensionRuntime 和资源加载器。不能用几个同名方法模拟 pi，然后宣称生态兼容。
- **生态适配归插件**：主程序不解释 npm、Git 或 pi 包声明；适配插件负责安装、资源解析和接线。
- **协议稳定**：把宿主服务、会话控制、事件、数据流和版本协商定义清楚，避免插件随内部重构一起改。
- **不新增安全方案**：本阶段不设计沙箱、逐扩展逐版本审批、来源信任等级、新的能力授权白名单，也不因这些机制禁止安装脚本、模型注册、工具覆盖或上下文修改。
- **运行正确性必须完成**：并发、串库、串写、竞态、取消、版本绑定、迟到结果和错误执行属于基本正确性，需要与能力同时交付。
- **未实现不等于禁止**：某项能力尚未接好，标记为工程缺口并补齐，不能写成永久不支持来缩小验收范围。

现有产品已经存在的工具权限模式、账号设置和业务数据校验保持既有行为；不借此新增重复审批，也不顺手移除既有产品控制。本方案的版本描述用于解释兼容性，不是新增授权开关。

## 2. 关键结论：协议放在运行时外面，原生 pi API 留在里面

此前“pi 在一个进程、扩展在另一个进程，每个 API 都转 RPC”的结构，会把同步方法变成异步代理，也迫使宿主复制 pi 的整个扩展 API。它会主动制造兼容问题，不适合当前目标。

推荐结构是：**一个会话运行容器里放完整 pi 运行时及其原生扩展；容器外才是 TauNote 的稳定控制协议与服务协议。**

```mermaid
flowchart TB
    UI[TauNote 聊天与插件界面] <-->|稳定的会话与展示协议| C[宿主会话协调器]
    M[普通插件后台：下载与配置] -->|资源描述与确定版本| C
    C <-->|会话控制、宿主服务、事件与数据流| R
    subgraph R[会话运行容器：同一 Node 执行环境]
        P[真实 pi AgentSession / AgentSessionRuntime]
        E[pi 原生 ExtensionRuntime]
        X[未改源码的 pi extensions]
        T[按 TauNote 规范编写的扩展]
        B[同进程宿主桥与原生绑定]
        P <--> E
        E <--> X
        T <--> B
        B <--> P
    end
    C <--> D[现有业务、模型、工具、存储和媒体服务]
    UI <-->|终端数据流与交互| V[插件原生展示通道]
    V <--> R
```

- Pi 工厂拿到的是真正的 ExtensionAPI；appendEntry、getBranch、setActiveTools 等同步语义保留，不逐方法模拟。
- 动态工具、原始生命周期、上下文修改、provider/MCP 注册、工具覆盖和嵌套调用由原生运行时执行。
- 公共宿主服务不把实现锁定为 pi；同时提供单独版本化的原生引擎绑定，使生态插件能使用完整原生能力。
- 原生引擎绑定不是安全逃生口，而是正式的兼容扩展点。稳定公共协议不要求所有引擎能力先被压平成同一份最小 API。
- 运行容器按会话建立，容器内引擎和扩展一起运行。不同会话不共享第三方模块全局状态；使用独立进程是为同步语义、模块状态和会话生命周期，不引入 Node 权限沙箱。
- 当前 AgentSession 在主进程。实施需要把会话与扩展作为整体迁移，而不是只把扩展搬走。迁移可以分批验证，但交付结构必须保持引擎与扩展同处一个执行环境。

这里“宿主会话协调器”是内部模块：定位会话、分派请求、关联结果、传播取消和管理租约。它不模拟 pi API，不重复实现工具审批，也不决定扩展可以使用哪些功能。

## 3. 调研事实与版本

### 3.1 版本基线

| 对象               | 核验结果                                                          |
| ------------------ | ----------------------------------------------------------------- |
| 本仓桌面依赖       | pi-ai / pi-coding-agent 固定 1.5.2，并有本仓补丁                  |
| 上游 1.5.2 标签    | v1.5.2 指向 b4afdddf44e059c67ccf5097e5317d913521b470              |
| 上游 main 调研快照 | 2126569de40d5595dd3f41f7af126001f04c1de0，package.json 标为 1.7.0 |
| 上游快照时间       | 2026-11-27 22:44:23 UTC，即 2026-11-28 06:44:23 中国标准时间      |

上游 main 包版本不是本轮核验的 npm 最新发布版本。本文的运行探针使用本机实际安装的 1.5.2，不能把对 1.7.0 源码的阅读当作运行验收。

### 3.2 真实代码约束

| 当前事实                                                   | 对新接口的要求                                                                                                                                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PluginContext 已有业务数据、UI、媒体、网络、存储等公共接口 | 复用这些领域契约并补齐运行环境接线，不另造缩水版；见 [作者契约](/packages/plugins/src/contract.ts)                                                       |
| 插件后台位于独立 utilityProcess，传输只支持 JSON           | 普通后台管理扩展资源，原生扩展工厂由会话容器本地加载；见 [后台契约](/packages/plugins/src/backend.ts)、[协议](/packages/plugins/src/backend-protocol.ts) |
| 带工具会话当前使用主进程 AgentSession                      | 迁移时保留现有会话事实源、归属和工具执行上下文；见 [会话架构](/docs/architecture/desktop/ai-chat.md)                                                     |
| createHostResourceLoader 已使用内联扩展                    | 资源贡献汇入同一个真实加载器，不建立第二套伪运行器；见 [会话装配](/apps/desktop/src-electron/main/modules/pi-session-host-core.ts)                       |
| 当前未关闭文件扩展发现                                     | 需统一列举和版本记录，避免同一扩展重复加载；不是增加来源禁令                                                                                             |
| 当前 prompt 关闭模板展开，展示 entry 按 modelText 认领     | 原生命令、模板、输入转换与输入身份都需要接通，不能沿用原配置后声称全能力                                                                                 |
| PiToolPermissions 保留既有钩子，再检查最终参数             | 动态替换工具仍要绑定正确执行器与参数；不额外叠加扩展专属审批；见 [工具审批](/apps/desktop/src-electron/main/modules/pi-tool-permissions.ts)              |
| JSONL 是会话事实源                                         | 每个文件保持一个写入者，展示 DTO 不反向构造模型上下文                                                                                                    |
| 工具已经有稳定身份与模型名称规则                           | 复用并扩展身份域，保留来源映射；见 [工具身份](/packages/ai/src/tool-identity.ts)                                                                         |
| 插件 UI 当前在渲染进程注册 React 组件                      | UI 组件留在 UI 环境，运行容器通过视图引用和数据流交互；不跨 IPC 序列化 React 或 TUI 函数                                                                 |

Pi 1.5.2 已公开 InteractiveMode，且其选项可注入 Terminal；完整 TUI 不必通过“把每个终端组件翻译成对话框”实现。该入口提供了原生展示通道的实际接线依据，仍需完成 TauNote 容器集成验证。[P7、P8]

## 4. 三个接口边界

### 4.1 插件管理与资源准备

普通 TauNote 插件负责安装、更新、发现、配置及解析生态资源。宿主只接收确定版本的资源与运行入口，不解析生态专属字段。

```ts
interface ProtocolVersion {
  major: number;
  minor: number;
}

interface ContractRef {
  id: string;
  major: number;
  minMinor: number;
}

interface RuntimeModuleRef {
  pluginId: string;
  entry: string;
  revision: string;
}

interface ExtensionResource {
  id: string;
  kind: string; // 版本化引擎契约定义含义，不是安全白名单
  path: string;
  metadata?: JsonValue;
}

interface PreparedExtensionBundle {
  providerId: string;
  extensionId: string;
  revision: string;
  configurationRevision: string;
  source: JsonValue; // 原始来源信息，宿主不解释 npm/Git 字段
  runtimeModule: RuntimeModuleRef;
  contracts: readonly ContractRef[];
  resources: readonly ExtensionResource[];
}

interface AgentExtensionProvider {
  id: string;
  list(context: ProviderContext): Promise<readonly PreparedExtensionBundle[]>;
  prepare(
    request: {
      extensionId: string;
      revision?: string;
      configuration: JsonValue;
    },
    context: ProviderContext
  ): Promise<PreparedExtensionBundle>;
}

interface ProviderContext {
  signal: AbortSignal;
  report(event: JsonValue): Promise<void>;
}
```

这些是拟新增的契约。JsonValue、Disposable 等基础类型复用现有 SDK；不另建一套插件 SDK。

- 后台通过统一 API 注册提供方，资源准备可以使用现有完整 Node 环境。
- npm/Git/本地目录、依赖安装和安装脚本由生态插件处理，不在宿主统一禁止。
- 不引入逐包逐版本审批。父适配插件可以管理和更新其生态扩展，UI 显示真实安装和生效状态。
- revision 用于固定正在执行的代码版本，不是授权令牌；旧版本有活动引用时不原地覆盖。
- list 只观察状态，prepare 产生候选版本；准备失败不修改原可用版本。
- 一个 Pi 包可能含 extensions、skills、prompts、themes 等，全部交给原生资源接线，不默认丢弃其中的能力。

### 4.2 同进程运行模块与原生绑定

```ts
interface NativeContract<T> {
  id: string;
  major: number;
  is(value: unknown): value is T;
}

interface LocalContractRegistry {
  use<T>(contract: NativeContract<T>): T;
}

interface RuntimeSessionIdentity {
  sessionId: string;
  workspaceId: string;
  generation: string;
  cwd: string;
}

interface AgentRuntimeModuleContext {
  session: RuntimeSessionIdentity;
  bundle: PreparedExtensionBundle;
  signal: AbortSignal;
  services: LocalContractRegistry; // 版本化的 TauNote 宿主领域接口
  native: LocalContractRegistry; // 同进程原生引擎契约
  register(resource: Disposable): Disposable;
}

interface AgentRuntimeModule {
  apiVersion: 1;
  configure(context: AgentRuntimeModuleContext): Promise<void>;
}
```

configure 在会话运行容器中执行，注册资源、宿主桥和生命周期回调。不是在渲染进程创建函数后发送到主进程。

LocalContractRegistry 返回 SDK 中有类型的领域接口。契约声明是兼容和类型边界，不用于人为拒绝本来存在的能力。引擎新增能力时可新增契约或 minor 字段，不把所有新能力都堵在一个固定枚举之外。

Pi 原生绑定单独定义在版本化引擎入口中。下面为结构草案，类型来自真正的 pi 包：

```ts
import type {
  AgentSession,
  AgentSessionRuntime,
  InlineExtension,
} from "@earendil-works/pi-coding-agent";

type PiSdkModule = typeof import("@earendil-works/pi-coding-agent");

interface PiResourceContribution {
  extensionPaths?: readonly string[];
  extensionFactories?: readonly InlineExtension[];
  skillPaths?: readonly string[];
  promptPaths?: readonly string[];
  themePaths?: readonly string[];
  contextPaths?: readonly string[];
}

interface PiNativePort {
  sdk: PiSdkModule;
  contributeResources(input: PiResourceContribution): Disposable;
  onSessionReady(
    handler: (input: {
      session: AgentSession;
      runtime: AgentSessionRuntime;
    }) => void | Promise<void>
  ): Disposable;
}
```

Pi 适配插件取得这个真实绑定，向同一个资源加载器贡献入口，由 pi 创建 ExtensionAPI 并绑定全部动作。实际引擎包由运行容器提供，避免同时加载两个互不匹配的 pi 对象图；新 pi 引擎版本由引擎绑定明确协商。

对外提供真实对象不等于放弃并发正确性：会话控制方法、文件写入和业务提交必须通过下文定义的会话操作上下文参与原生运行调度。它们完整可用，不靠删除方法避免竞态。

### 4.3 容器外的稳定控制协议

```ts
interface ExecutionStamp {
  workspaceId: string;
  sessionId: string;
  generation: string;
  requestId: string;
  runId?: string;
  parentCallId?: string;
  inputId?: string;
}

interface AgentProtocolMessage {
  version: ProtocolVersion;
  execution: ExecutionStamp;
  type: "request" | "result" | "event" | "cancel" | "stream";
  domain: string;
  method: string;
  payloadVersion: ProtocolVersion;
  sequence?: number;
  payload: JsonValue;
}

interface AgentProtocolError {
  code: string;
  message: string;
  retryable: boolean;
  executionState: "not-started" | "running" | "committed" | "unknown";
  details?: JsonValue;
}

interface Submission {
  requestId: string;
  inputId: string;
  disposition: "accepted" | "queued" | "handled";
  runId?: string;
}

interface AgentSessionControl {
  submit(
    input: {
      inputId: string;
      text: string;
      attachments: readonly JsonValue[];
      delivery: "normal" | "steer" | "followUp";
      targetRunId?: string;
    },
    context: ExecutionStamp
  ): Promise<Submission>;
  operate(
    command: {
      domain: string;
      method: string;
      payloadVersion: ProtocolVersion;
      payload: JsonValue;
      expectedRevision?: string;
    },
    context: ExecutionStamp
  ): Promise<JsonValue>;
  cancel(targetRequestId: string, context: ExecutionStamp): Promise<void>;
}
```

operate 不是任意内部 IPC 的透传。每个 domain/method 都有稳定的参数、结果、错误和类型化 SDK 包装；它允许按领域持续补全接口，避免一个顶层固定联合类型把宿主能力封死。

协议至少覆盖 sessions、history、models、tools、resources、views、terminal、host-services 等领域。新领域可独立演进；未知扩展事件保留原始载荷，不因当前 UI 不理解就丢弃数据。

## 5. 宿主能力完整开放的目录

下面各项都是接线与验收范围，不是以后才考虑的授权开关。“完整”指使用已有真实服务和业务语义，不是暴露一条绕过领域逻辑的任意 SQL/IPC 后门。

| 领域         | 应暴露的能力                                                                                              | 接线原则                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 会话控制     | prompt、命令、模板、steer、followUp、abort、空闲等待、新建、切换、分叉、导入、重载                        | 原生生命周期与宿主目录同步，单会话统一调度                        |
| 历史与上下文 | 完整当前会话/分支读取、系统提示修改、context 转换、标签、会话名、压缩与压缩自定义、历史编辑               | JSONL 为事实源；请求上下文变换与持久历史编辑分清，写入有 revision |
| 工具         | 静态和动态注册、注销、覆盖、启用集、嵌套调用、流式更新、结果修改、用量归集                                | 原生执行；快照执行器与真实来源，不能按名字错误接管                |
| 模型         | 目录、选择、推理级别、provider、virtual model、请求钩子、额外模型调用、配置和认证、用量                   | 复用真实模型服务，不以缺少代理接口为由禁用原生 provider           |
| MCP 与资源   | MCP 服务动态注册、发现与工具；extensions、skills、prompts、themes、context files                          | 使用原生解析和注册；适配插件负责生态包布局                        |
| 应用数据     | data、content、entities、records、links、transaction、flashcards、excerpts、materials、检索与既有业务工具 | 复用公共领域接口，始终绑定发起会话资料库；不直接改正文数据库投影  |
| 图形 UI      | pages、windows、navigation、commands、sidebar、home、actions、views、notebooks、settings、chat renderer   | React 留在渲染环境；引用、事件、数据和生命周期联通                |
| 原生 TUI     | custom 组件、终端输入、快捷键、Footer/Header、编辑器、主题、自定义工具与消息渲染                          | 真实 InteractiveMode + Terminal；插件提供原生展示通道             |
| 媒体与生成   | TTS、ASR、speech、images、embeddings、video、媒体编译转换与文件服务                                       | 与应用相同服务、取消和结果保存链路                                |
| 网络与文件   | fetch、websocket、文件、进程、上传、同步、发布、安装依赖及所需脚本                                        | 复用现有 Node/宿主能力；支持大数据流与取消                        |
| 基础设施     | environment、environmentChanges、i18n、storage、secrets、events、notifications、资源注册清理              | 原 SDK 语义与激活代次保持一致                                     |

运行环境的差别通过绑定实现：UI 注册在渲染环境执行，Node 操作在运行容器或插件后台执行，领域数据调用在绑定资料库的宿主执行。不能把跨进程不可序列化误解为该能力不对扩展开放。

公共 TauNote 作者可以直接使用这些领域接口；Pi 作者继续使用原生 API，由适配插件把 TauNote 业务工具、模型配置、UI 展示和资源接进真实 pi。两条作者路线都不要求重写业务能力。

## 6. 完整原生 UI 是运行闭环的一部分

只实现 RPC confirm/input 后，把 custom、Footer、快捷键和编辑器说成不支持，不符合本任务目标。

采用两种互通展示：

1. **TauNote 聊天展示**：继续显示结构化消息、工具状态、业务产物与基础交互。
2. **插件原生展示**：运行真正的 pi InteractiveMode，通过可注入 Terminal 把终端输出、输入和尺寸变化接到插件视图。

复杂 TUI 组件在 pi 原生环境中执行，跨边界传终端数据与输入，不传组件函数，也不强行改写成表单。原生视图与聊天展示指向同一个会话、同一份历史和同一运行，不各建一个可同时写文件的 pi 实例。

协议需要 terminal.open / data / input / resize / close 及视图挂载状态。数据通道有顺序、背压和断连处理；控制消息与终端数据分开，不让大量屏幕输出阻塞取消或状态确认。

同一时刻有一个主输入来源；切换聊天输入与终端输入时原子切换输入控制权。Pi 自己的 TUI 弹窗、工具交互可以在原生通道完成，不能因为焦点切换额外提交同一条输入。

InteractiveMode 会绑定自己的 UI 与命令上下文。宿主、图形桥和原生展示必须共用一个明确的绑定协调点，不能互相调用 bindExtensions 覆盖对方；切换展示也不能把 session_start 重发成另一次启动。

本机已确认公开 SDK 接口有 InteractiveMode 与 Terminal 注入点。原生终端到 TauNote 视图的真实接线尚未实施，是必须完成的工程项，不是已验证功能，也不是安全性限制。

## 7. 基本并发和数据正确性

### 7.1 一个会话一个事实源与写入者

- 宿主在异步装配前取得会话文件租约；每个 JSONL 文件只交给一个活跃运行容器写入。
- 不同会话使用独立实例、Node 模块状态、当前目录和业务执行上下文。
- 会话目录、列表等宿主元数据由原路径维护；Pi 原生新建、切换和分叉产生的变更必须回传并提交，不能只让 pi 换了文件而 TauNote 仍显示旧会话。
- 原生 SessionRuntime 可能在重建时先释放旧会话。失败状态必须如实回传并可恢复，不能承诺底层没有实现的无损回滚。
- 读取历史仍走已提交 revision 和 entry 身份，不从 UI 消息重建模型上下文。

### 7.2 调度不是禁止并发

| 操作类别                        | 正确语义                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| 普通提交与命令                  | 经原生输入/命令路由，返回 accepted、queued 或 handled，不能把 handled 当模型运行失败  |
| steer / followUp                | 保留目标 runId 和原生队列语义；原轮已结束时报告未送达，不投入下一轮                   |
| 嵌套 executeTool                | 继承根调用、库和取消上下文，作为子操作执行；不能持有同一互斥锁再等待自己获取它        |
| 动态工具注册/覆盖/选择          | 原生机制立即登记，在引擎规定的边界进入下一次请求；在途调用保留原执行器引用            |
| 模型/提示词/context 修改        | 按原生请求边界生效；与当前请求、重试和缓存版本关联，不能重复追加或改写已发网请求      |
| 切历史、新建/切会话、导入、重载 | 作为会话状态转换与当前执行协调，使用 revision；不删除能力，只明确何时提交、等待或取消 |
| 多个子 Agent                    | 每个子运行有自己的会话与状态，继承原业务上下文；互相等待与取消沿既有子 Agent 机制处理 |

会话控制所有入口都必须纳入同一生命周期，包括原生 pi 扩展命令和 TUI 操作。不能只保护 TauNote 发起的 RPC，而遗漏原生命令直接换会话的路径。

### 7.3 输入身份不能按文本猜

inputId 必须贯穿提交、原生 input 转换、排队、接受、entry 生成和展示认领。显示原始用户文本，模型使用转换后文本，两者通过身份关联。

不拒绝重复文本，不插入隐形字符，不靠文本相等猜测。若当前 pi SDK 缺少透传关联字段，实施时补齐私有引擎桥或维护最小、可回归的引擎适配补丁；这是正确接线的一部分，不能用削减输入转换能力回避。

Steer 附件或输入钩子准备期间目标运行可能结束，runId 复核放在原生接收点；迟到准备结果不能成为下一轮输入。

### 7.4 防串库、串写和迟到提交

- ExecutionStamp 在宿主入口捕获，运行容器和异步工具继承；异步完成时不读取当前全局选中资料库。
- 写入前检查该请求仍属原会话代次、原库租约和原业务对象；目标不存在或代次失效时返回明确冲突。
- 本次操作上下文由真实连接与原生运行继承，不用调用方提供的新 sessionId 随意认领在途结果。这是路由正确性，不是功能授权。
- 工具调用开始时捕获实际工具定义、参数和执行器。动态覆盖同名工具后，旧调用仍归旧执行器和旧来源，历史也保留该身份。
- 保留原有权限模式时，审批看到最终参数，之后不再偷偷更换执行器或参数；同一次调用不增加扩展层重复审批。
- UI 关闭、停止、切库和释放传播取消，迟到结果不再写入；已经提交的业务变化不假装撤销。

### 7.5 错误和重试

- 前置转换或钩子失败按原生语义返回并明确展示，不能静默丢失功能；涉及执行身份、参数或状态损坏时停止该次动作。
- 进程退出导致的未知副作用不能自动重放。外部操作已经完成但应答未送达时，返回 executionState=unknown；不能声称恰好一次。
- transport 重发通过 requestId 去重，只返回同一请求的已知处置，不把网络重连解释为重新执行工具。
- 取消有独立控制通道，等待用户交互不套普通后台 RPC 的 30 秒固定超时；真正断连和清理有明确状态。
- 清理先撤销在途请求，再使用有界清理上下文释放资源。超时如实标记需重建，不能报告已停用但旧实例仍继续提交。

### 7.6 跨会话共享资源也要有写入归属

- 资料库写入沿宿主既有事务和 revision 执行，不能因为 Agent 已移到独立进程就把原始数据库连接也交给每个容器自行维护。
- 账号、全局设置、OAuth 刷新与共享模型配置由原服务集中写入；容器使用配置快照和原服务接口，避免多个 ModelRuntime 同时覆盖同一认证或设置文件。
- 原生 provider 可以覆盖同名 provider，但用量与请求必须记录实际来源、配置版本和执行身份，不能仅按显示名称套用另一套账号的用量归属。
- 同一路径的标准文件编辑工具需要跨会话的修改队列与文件版本复核；进程内的文件队列不足以协调两个容器。原生 pi 文件工具通过 operations/工具执行接线参与同一修改协调，而不是靠禁止文件工具规避。
- 扩展直接调用 Node fs 或其他外部程序的能力保留；宿主无法在不引入拦截/沙箱的前提下保证任意未协作写入者的互斥。提供通用文件操作和资源租约接口，标准工具与适配插件使用它；文档不得承诺可自动防住所有外部文件写入竞态。

## 8. 稳定协议与升级

### 8.1 分开版本化

| 对象               | 版本规则                                              |
| ------------------ | ----------------------------------------------------- |
| 宿主传输 envelope  | major/minor；字段新增优先兼容扩展                     |
| 领域方法与数据     | 独立 payloadVersion，SDK 保持有类型包装与 schema      |
| 原生引擎绑定       | 独立契约 ID、major 和实际 pi 版本；不污染所有通用服务 |
| 扩展包             | 确定 revision，正常执行固定到该版本                   |
| 会话历史           | 保留格式与版本，沿既有读取、迁移与原始 entry 保真机制 |
| 配置和结果 details | 声明自身数据版本，未知字段保留；展示失败不丢原始结果  |

minor 只增加可兼容内容；必需参数、调用顺序或返回含义发生破坏性变化才提升 major。新客户端保留已发行 major 的适配路径，已有用户不必改插件配置才能继续使用；这属于确有消费者的协议兼容，不是保留死实现。

启动时交换可用契约与实际引擎版本，选择双方已实现的版本。缺少能力时返回具体版本缺口并补齐实现，不把协商表做成安全白名单。

引擎版本升级可能包含上游破坏性变化，稳定宿主协议的目的，是把适配限制在引擎绑定和生态插件内，不让所有用户插件跟随主程序内部重构。不能承诺任何未来变化都绝对零成本，但已支持的行为必须有回归保证和兼容路径。

### 8.2 更新不打断用户

- 安装和准备新版本可以与旧版本运行并行，不以会话忙碌为由一律拒绝下载。
- 活动请求固定旧代码和配置；新会话或原生重载的安全检查点使用新版本，不原地改写在途函数。
- 启停/重载返回真实状态：prepared、pending、active、disposing、failed 等。用户可等待检查点或主动停止，不能先显示生效后继续执行旧代码。
- 不新增逐扩展逐版本信任弹窗；普通更新沿插件管理体验完成。
- 删除版本前检查活动引用；卸载会话资源与用户业务数据分开，不顺手删除会话历史。

### 8.3 可扩展数据通道

控制、事件、文件、模型流与终端流可以使用同一连接下不同逻辑通道；都具备 sequence、结束、取消与背压。跨进程不传函数或组件对象，不表示不能支持这些能力，而是让它们在正确运行环境执行。

大图片、文件和输出不能靠固定小 JSON 消息预算直接拒绝。公开协议支持句柄或分块流，内部当前 1 MiB 后台消息限制不复制为新能力边界。传输上限协商用于选择分块方式，不静默截断业务结果。

事件包含已提交序号和 revision。观察到“生成了消息”与“该 entry 已落盘”必须区分，读取恢复状态只依赖后者；不能直接把 pi 的 message_end 当作持久提交确认。

## 9. Pi 适配插件的实际职责

1. 通过现有插件中心安装适配插件本身；在自己的页面管理 npm/Git/本地 pi 资源。
2. 下载和解析确定版本，安装其实际依赖与需要的脚本，保留包的原始结构。
3. 返回 PreparedExtensionBundle，声明使用的引擎绑定版本与资源。
4. 在会话容器取得真实 pi 绑定，将 extensions、skills、prompts、themes 和 context 贡献给同一个加载器。
5. 通过原生 inline extension 或 SDK 装配，把 TauNote 业务工具、模型、上下文、UI 和用量链路接到真实 pi。
6. 使用 createAgentSession / AgentSessionRuntime 和完整 bindExtensions 路径接通会话控制；对复杂 UI 绑定真正的 InteractiveMode + Terminal。
7. 原生 pi extension 继续拿到官方 ExtensionAPI，真实支持动态注册、覆盖、嵌套执行、模型和请求钩子；不重做一个受限 facade。
8. 处理生态包与实际 pi 版本的兼容变化。可提供迁移辅助库，但不强迫每个现有扩展改写成 TauNote 扩展。

同一会话只有一个 pi 资源加载与 ExtensionRuntime。内部动态提示、工具和 MCP 贡献与生态资源在这里组合；不能一边让原生 pi 运行，一边保留旧隐藏 Agent 继续写同一聊天。

宿主并不因此实现 pi 包格式：它只认识通用提供方、运行模块、引擎绑定和领域协议。真正的生态工作仍由插件负责。

## 10. 官方示例的全能力验收矩阵

下表列出的能力是交付目标。尚未完成的行是待接线项，不能改成永久不支持后宣称全生态已经跑通。

| 官方示例或能力                      | 必须跑通什么                                                       | 本轮证据                                             |
| ----------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| hello.ts                            | 原始工具工厂、schema、执行、details、结果入会话                    | 真实 AgentSession 探针通过                           |
| protected-paths.ts                  | 原生 tool_call 钩子、扩展自行 block、通知和工具错误回传            | 原生探针通过；是测试扩展自身的功能，不是宿主新增限制 |
| input-transform.ts                  | 原生输入来源、转换、handled、与展示的稳定关联                      | 原生转换通过；TauNote inputId 接线待实施             |
| dynamic-tools.ts                    | session_start 注册、命令后新增工具、后续模型真实调用               | 真实 AgentSession 探针通过                           |
| 工具覆盖                            | 同名覆盖原始工具，调用实际覆盖实现                                 | 原生探针通过                                         |
| 嵌套 executeTool                    | 原生工具调用另一工具，结果与调用链保留                             | 原生探针通过                                         |
| appendEntry / setActiveTools        | 原生同步语义、立即可读、JSONL 持久化                               | 原生探针通过                                         |
| todo.ts                             | 工具 details、分支恢复、自定义工具渲染和 /todos 交互               | 源码已读；完整原生 UI 与 TauNote 分支接线待实施      |
| custom-compaction.ts                | 自定义压缩、额外模型请求、原生 preparation 与历史提交              | 源码已读；完整验收待实施                             |
| questionnaire.ts / custom-footer.ts | 原始 TUI 组件、键盘、Footer、编辑器与主题                          | 已确认公开 Terminal 注入点；原生展示接线待实施       |
| provider / virtual model / MCP      | 原生注册、选择、请求变更、流式结果与用量归集                       | SDK 接口已核对；真实服务验收待实施                   |
| subagent/ 与 TauNote 子 Agent       | 原生派生与 UI 可运行，TauNote 业务工具继承正确，父子取消和并发正确 | 源码与现有架构已读；整合待实施                       |
| 完整宿主服务目录                    | 第 5 节全部已有能力有真实调用入口                                  | 当前契约已盘点；逐领域对账待实施                     |

完整并不意味着每种扩展都必须变成 TauNote 原生样式；必要时保留它真实的原生展示与执行方式，保证功能不丢。原生子 Agent 和宿主子 Agent 的关系也必须清楚标识，不把一个系统的结果冒充另一个系统的受管状态。

## 11. 本轮实际运行证据

### 11.1 前期注册表探针

前期用公共加载器读取 hello、protected-paths、input-transform 三个未改源码的官方示例，直接调用注册函数验证了工具与事件结果。它只证明注册结构可读取，不足以证明完整运行时。

### 11.2 新增真实原生运行时探针

本次改用真实 createAgentSession、ModelRuntime、SessionManager 和 bindExtensions，加载本仓 1.5.2 的四个未改源码官方示例，并增加一个只用于探针的内联扩展。

模型使用官方 faux provider，模拟工具调用与回答，不调用外部模型。会话、动态工具注册、同步动作、嵌套调用和 JSONL 写入都走真实 pi 代码，不是 mock 掉 Agent 后断言函数被调用。

| 检查                                     | 实际结果                           |
| ---------------------------------------- | ---------------------------------- |
| 官方 session_start 动态注册 echo_session | 成功                               |
| 原生 /add-echo-tool 命令注册 echo_late   | 成功                               |
| 后续模型轮实际调用 echo_late             | 成功                               |
| ?quick 输入原生转换                      | 成功                               |
| hello 工具原生执行                       | 成功                               |
| protected-paths 阻止写临时 .env          | 成功，文件未生成，工具结果标为错误 |
| 内联工具通过 ctx.executeTool 调用 hello  | 成功                               |
| 内联 read 定义覆盖内置 read              | 成功，实际执行覆盖实现             |
| pi.appendEntry 后同步 getBranch          | 立即可见                           |
| pi.setActiveTools 后同步 getActiveTools  | 立即可见                           |
| 打开实际会话 JSONL 再读状态              | 状态存在                           |

这说明原生运行模型可以保留此前被草案裁掉的多项能力。它没有证明 TauNote 应用已端到端接入，也没有完成真实供应商、全部官方扩展、原生终端视图或 1.7.0 的验收。临时会话和探针目录已清理，没有新增仓库测试文件。

## 12. 模块落点与实施顺序

### 12.1 建议模块

| 位置                                                  | 职责                                                        |
| ----------------------------------------------------- | ----------------------------------------------------------- |
| packages/plugins/src/agent.ts                         | 提供方、运行模块、会话控制与引擎绑定的公共纯契约            |
| packages/plugins/src/agent-protocol.ts                | envelope、领域版本、错误、流和 SDK 代理；不导入 Electron/pi |
| apps/desktop/src-electron/main/modules/agent-runtime/ | 会话协调器、运行容器管理、租约、请求关联与恢复              |
| 同目录 pi-host.ts / pi-services.ts                    | 真正的 pi 引擎装配、原生资源绑定、宿主服务接线与已提交事件  |
| 现有插件后台与管理模块                                | 提供方注册、安装配置与候选版本管理                          |
| 现有插件 UI 宿主                                      | 图形视图、原生终端呈现、工具 renderer 与生命周期            |
| 独立官方 Pi 适配插件                                  | 生态下载、版本、包解析、运行模块与 pi 专属集成逻辑          |

文件名是方案建议，不先创建空框架。保留现有业务 API、工具执行器、模型装配、JSONL 读写格式、审批模式、子 Agent 数据模型与稳定身份。宿主基础功能不经插件 ID 查找或依赖某个第三方插件才能启动。

### 12.2 按真实闭环交付，不按限制版交付

1. **运行纵切**：将完整 Pi 会话放入运行容器，原始扩展加载，TauNote 普通聊天、工具与取消闭环；保留现有历史。
2. **协议与全量服务接线**：补齐第 5 节接口目录，模型、数据、UI、媒体和网络均有真实调用入口，完成执行身份和跨库对账。
3. **原生扩展能力闭环**：动态注册、同步动作、工具覆盖、嵌套调用、会话切换、分叉、压缩、provider/MCP、请求钩子全部接通。
4. **完整展示与生态管理**：真实 Terminal/InteractiveMode、插件下载、依赖、安装脚本、资源和热重载，真实 pi 包可用。
5. **并发与升级验收**：重复输入、steer 失效、动态覆盖、双会话、切库、取消、崩溃恢复、协议双版本和旧历史回放全部验证。

每一步允许是内部中间态，但对外“支持 pi 生态”的验收按完整矩阵进行，不能把未接线项写成禁止项后提前结项。

## 13. 验证与升级完成定义

实施时沿仓库测试规则，只为复杂状态、外部协议和真实契约新增必要行为测试，不测文案、样式、常量清单或实现快照。

- 同一扩展两会话并行，顶层状态、cwd、资料库、工具和回调不串。
- 任意入口停止、切库、分叉和换会话后，旧代次不能继续提交；正常并发操作不被无故串成不可用。
- 输入转换前后及重复文本保持同一 inputId；queued、handled、未送达和失败有不同处置。
- 动态覆盖期间，在途调用执行原函数，新调用执行新函数，审批、结果和历史身份均正确。
- 嵌套工具不死锁，取消传到整棵调用树，子 Agent 等待与停止不互相错误接管。
- appendEntry、分支切换、压缩和历史编辑按真实 JSONL 行为对账，进程重启后恢复正确。
- 安装、更新、重载与执行并发时不原地换代码；新版本失败不污染旧版本及用户数据。
- 原生 TUI 的输入、尺寸、交互、状态和取消按行为验证；视觉验收仍由用户完成，不由 Agent 截图走查。
- 旧协议插件连接新宿主可继续运行；字段和事件新增不丢数据，明确破坏性变化有版本适配和回归样例。
- 实际模型、实际 TauNote 业务工具和实际 pi 包至少完成一条从安装到产物保存的端到端验收；faux 探针不能替代它。

修改时运行相关类型检查、现有会话/插件/工具/历史测试、必要构建、插件进程边界检查和 pnpm check:docs。只在架构或作者能力真正变化时更新权威说明，不把本调研当成已实现功能文档。

## 14. 本阶段明确不投入的工作

不设计或新增 Node 沙箱、细粒度系统权限、逐扩展信任等级、逐版本审批、代码来源准入策略、独立安全审查流水线和额外能力白名单。

保留一般的参数/结果校验、版本协商、请求归属、revision、取消和租约，因为它们服务于接口和执行正确性。未来如需增加安全策略，可在会话创建与服务分派处增加内部策略层，不改变领域接口、收窄已承诺的功能或破坏旧配置。

未来策略是否启用、如何默认和如何迁移，应另行决定；本方案不预埋默认拒绝，也不把额外确认强加给当前使用流程。

## 15. 来源与复核入口

### 15.1 上游一手资料

| 标号 | 内容                               | 固定来源                                                                                                                                             |
| ---- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1   | 扩展能力、事件与同步 API           | `https://github.com/earendil-works/pi/blob/2126569de40d5595dd3f41f7af126001f04c1de0/packages/coding-agent/docs/extensions.md`                        |
| P2   | SDK、资源与会话运行时              | `https://github.com/earendil-works/pi/blob/2126569de40d5595dd3f41f7af126001f04c1de0/packages/coding-agent/docs/sdk.md`                               |
| P3   | pi 包组成与安装                    | `https://github.com/earendil-works/pi/blob/2126569de40d5595dd3f41f7af126001f04c1de0/packages/coding-agent/docs/packages.md`                          |
| P4   | 扩展类型与运行器                   | `https://github.com/earendil-works/pi/tree/2126569de40d5595dd3f41f7af126001f04c1de0/packages/coding-agent/src/core/extensions`                       |
| P5   | RPC UI 与终端 UI 的区别            | `https://github.com/earendil-works/pi/blob/2126569de40d5595dd3f41f7af126001f04c1de0/packages/coding-agent/docs/rpc-extension-ui.md`                  |
| P6   | 逐个阅读的官方示例                 | `https://github.com/earendil-works/pi/tree/2126569de40d5595dd3f41f7af126001f04c1de0/packages/coding-agent/examples/extensions`                       |
| P7   | 运行探针对应 1.5.2 基线            | `https://github.com/earendil-works/pi/tree/b4afdddf44e059c67ccf5097e5317d913521b470/packages/coding-agent`                                           |
| P8   | InteractiveMode 与 Terminal 注入点 | `https://github.com/earendil-works/pi/blob/b4afdddf44e059c67ccf5097e5317d913521b470/packages/coding-agent/src/modes/interactive/interactive-mode.ts` |

探针使用本机 apps/desktop/node_modules 中实际安装的包与本仓补丁。P7 是公开对照，不代替本机真实实现。

### 15.2 本仓一手入口

- [公共插件契约](/packages/plugins/src/contract.ts)、[后台入口](/packages/plugins/src/backend.ts)、[后台协议](/packages/plugins/src/backend-protocol.ts)、[统一包读取](/packages/plugins/src/unified.ts)。
- [主会话宿主](/apps/desktop/src-electron/main/modules/pi-session-host.ts)、[会话装配](/apps/desktop/src-electron/main/modules/pi-session-host-core.ts)、[工具桥](/apps/desktop/src-electron/main/modules/pi-session-bridge.ts)、[审批实现](/apps/desktop/src-electron/main/modules/pi-tool-permissions.ts)。
- [会话架构](/docs/architecture/desktop/ai-chat.md)、[AI 入口与能力](/docs/architecture/ai-capabilities.md)、[子 Agent](/docs/architecture/subagents.md)、[插件宿主](/docs/architecture/plugin-portability.md)。
- [工具身份](/packages/ai/src/tool-identity.ts)、[公共 AI 核心](/packages/ai/README.md)、[现有 pi 补丁](/patches/@earendil-works__pi-coding-agent@1.5.2.patch)。
