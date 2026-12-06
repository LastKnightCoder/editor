# @tau/whiteboard 架构文档

详解 `packages/whiteboard/src` 的架构、插件体系、数据流、渲染与交互原理，以及扩展与调试指南。桌面业务扩展在 `features/shared/whiteboard`，独立示例在 `examples/whiteboard`；装配与生命周期见 [包说明](/packages/whiteboard/README.md)。本文的 IBoardPlugin 是内置扩展复用的私有策略，不是对外插件协议。通用容器来自 `@tau/ui`。

## 画框与嵌套分栏

创建画框只创建空容器，既有元素由同批 move_node 收纳，保留记录、正文和绑定身份。创建的目标路径属于新插入容器，附加移动使用规范化的逐步路径，撤销与创建合为一步。宿主路径删除与插件 ID 删除共用 `observeRemovals`：从完整模型子树展开观察集合，包含投影隐藏的笔迹分段，并按同批及手势待提交的创建、移动、删除修正归属。解散容器不会删除同批已移出的内容，先删孩子再删父级不会重复删除。

绑定层先尝试已验证基线上的结构草稿：支持页面根新建无正文容器、移动、删除完整观察集合、受限分栏升级和几何修改。创建预览按一次子树遍历读取全部高亮目标，新建收纳先按几何范围过滤再查询能力。新容器载荷及扩展资源在只含新节点的小候选校验，既有正文不复制；整批父子、锚点、环、深度与保守容量证明通过后单事务写入。观察者附加写入使证明失效，重新读取真实状态。恢复区、基线变化、不支持的命令或无法证明容量时，按命令数量和 JSON 字节选择 submit 或 submitChunks 完整预检；保守余量不足不等同于真实超限。单批和整文档预算、失败零写入与单步撤销保持一致。模型结构索引与失效边界见[协作包说明](/packages/collaboration/README.md#白板纯数据模型)。

活动画布在浏览器支持状态保留 DOM 移动时使用 `ElementLayer`：根元素与画框直接子元素共享稳定的 React 所有权，每个非画框节点的 portal 容器按 ID 复用；画框宿主在独立的 React 子列表中按稳定 ID 排序，内容插槽位于原显示组中。逻辑层级重排时，由元素层单独控制实际 DOM 顺序，维持已挂载的嵌入文档身份。提交后只按顺序移动容器，解散前先把存活容器移回根层，避免组件与 iframe 重载、丢失输入焦点。分栏与脑图内部仍由插件渲染；视口剔除会退役不再可见的容器。导出、捕获和不支持状态保留移动的浏览器使用内联树。显示服务支持额外绘制组共用位移与归位；默认元素层不注册额外组。

规范化操作使用一个私有副本游标重放中间结构，共享同批写时复制上下文；移动目的地直接由删除后的目标路径定位，不再为每条操作复制和扫描整树。增量模型快照只重建变化节点与祖先，未变化节点复用正文和字段引用。画布叶投影按模型节点、映射、测量、反馈与本机实体引用缓存；布局按不可变投影和父类型缓存，脑图布局保持现算。绑定销毁时释放这些缓存。

拖放遍历可见容器，内层优先；当前容器以直接父节点确定，分栏布局托管以最近的有序父节点确定。移动集合的整棵子树不参与目标判定。创建、拖入及扩大画框统一委托 canContain；分栏可入画框，分栏之间不声明 layout 准入，画框仍禁止同类嵌套。折叠内容不参与目标遍历。框内解散分栏将内容提升到所属父容器；退出布局时只恢复元素本身已有的尺寸字段。

内置分栏当前契约为 dataVersion 2。旧分栏仅按准备好的精确旧摘要映射，保留编辑与文字句柄，在移入容器的同次提交中执行 upgrade_column。物理记录、文字绑定和根身份不重建；模型校验的受限过渡见[协作架构](/docs/architecture/collaboration.md#白板文档与编辑回执)。

## 一、项目概述

### 1.1 技术栈

| 技术                          | 版本                                                       | 用途 |
| ----------------------------- | ---------------------------------------------------------- | ---- |
| React 19.2                    | UI 组件                                                    |
| TypeScript                    | 类型安全                                                   |
| ahooks                        | useCreation/useThrottleFn/useLocalStorageState 等高阶 Hook |
| eventemitter3                 | 事件总线                                                   |
| immer                         | Draft/finishDraft 管理不可变数据                           |
| lodash.curry                  | 事件处理绑定                                               |
| zustand（仅上下文外部组件用） | 侧边栏等其他状态                                           |

### 1.2 核心特性

1. **插件化架构**：IBoardPlugin 抽象事件处理/渲染/命中/吸附等能力，可自由组合。
2. **多元素类型**：几何形状、箭头、富文本、卡片、图片/视频/音频、思维导图、嵌入网页、Frame、Whiteboard 引用、列布局等。
3. **视口与吸附**：网格、缩放、平移、参考线与吸附（支持能力控制与子元素联动）。
4. **历史记录**：操作归并，undo/redo，预处理规范化操作。
5. **演示模式**：帧序列管理、只渲染当前帧元素。
6. **右键菜单 & 资源弹窗**：插件可扩展菜单项，触发选择器弹窗。
7. **性能优化**：视口内元素过滤、简化渲染阈值、事件节流、局部重绘参考线。

---

## 二、核心架构

### 2.1 组件分层

- **入口组件**：`Whiteboard.tsx`
  - 创建 `Board` 实例，注册插件列表。
  - 通过 Context 提供 board、selection、viewport、boardState。
  - 绑定全局/局部事件（鼠标、键盘、指针、粘贴、拖拽、滚轮、窗口 resize）。
  - 管理侧边栏、工具栏、属性面板、状态栏、右键菜单与资源选择弹窗。
  - 无 document 时监听 board `change` 事件回调 `onChange`，注入资源来源 `setResourceSource`。

- **核心引擎**：`Board.tsx`
  - 维护 `children/viewPort/selection/undos/redos` 与快照。
  - 事件总线 + 插件事件分发。
  - `apply` 在普通模式应用 Operation 并记录路径历史；文档模式将内容交给 document 绑定，预览与本机状态不写共享模型。
  - 渲染入口 `renderElement/renderVisibleElements`，按元素类型调用插件 render。

- **UI 组件**：`components/`
  - `BoardContent`：SVG 根，渲染网格、箭头 marker、元素、选区、参考线。
  - `Toolbar/AttributeSetter/Sidebar/StatusBar`：工具与信息面板。
  - 各元素组件（Arrow/Image/Video/Audio/Webview/Frame/Whiteboard/MindNode/Column 等）。
  - `ContextMenuLayer`：聚合插件菜单项并渲染。
  - 资源选择器：Card/Image/Video/Audio/Webview/Whiteboard。

- **服务与工具**：`utils/`、`services/`
  - `BoardOperations`、`BoardUtil/PathUtil/MindUtil/FrameUtil` 等操作工具。
  - `snap/SnapGeometry` 吸附纯几何、`snap/SnapGaps` 等距吸附、`snap/SnapManager` 吸附会话（`board.snap`）；`ViewportUtil` 视口判断。
  - `ResourceUsageTracker` 统计外部资源引用；`CapabilityService` 元素能力开关。
  - `PresentationManager` 管理演示序列。

### 2.2 初始化流程（入口 `Whiteboard.tsx`）

1. 渲染期通过 `useCreation` 构造 Board（纯对象，无外部副作用），注入初始数据/视口/选区/演示序列/只读标记；提交期（布局 effect，只执行一次）再连接文档绑定、装配显式 extensions 与可选的宿主服务注册表（`services`，D-134），完成后才挂载画布 `WhiteboardCanvas`。被丢弃的渲染（挂起、出错重试、StrictMode 双渲染）因此不残留扩展实例、不占用文档绑定；扩展集合与文档绑定在实例生命周期内固定。
2. 使用 `useSyncExternalStore` 订阅 `board.change`，获取 `children/viewPort/selection`，并订阅演示模式状态。
3. 绑定事件处理器 `useEventHandlers`（包装 board 事件分发）和节流指针移动。
4. 渲染各扩展注册的工具、属性面板和界面层；笔记与资源业务由各桌面扩展监听。
5. 隐藏时暂停交互与扩展副作用，真正卸载（容器脱离文档）时移除监听、释放扩展资源并销毁 Board；StrictMode 的模拟卸载与 Activity 隐藏不销毁。

---

### 交互内核（interactions/）

```
Board（数据内核：Operation / undo / 事件总线；阶段 A 未改动，后续阶段参考线与可见性过滤已接入 capabilityService 能力查询）
└─ interactions/InteractionManager（手势唯一裁决与路由层）
   ├─ SelectingState    点选/框选（组合内嵌拖拽阶段）   ← 原 SelectPlugin 指针部分
   │   └─ DraggingState 拖拽移动、吸附、容器拖入/拖出    ← 原 MovePlugin 指针部分
   ├─ PanningState      抓手或右键拖拽平移，右键点击打开菜单      ← 原 ViewPortPlugin 指针部分
   ├─ ArrowEditingState 箭头端点与正交线段手柄编辑
   ├─ KeyboardMoveState / ViewportMoveState（继承 ContinuousArrowMoveState）
   │                     方向键移动选中元素 / 平移视口    ← 原 MovePlugin + ViewPortPlugin 键盘部分
   └─ claimPointerGesture 声明的自定义手势
       └─ MindDragInteraction（思维导图拖拽）           ← 原 MindPlugin 的 return false 抢占
```

关键机制：

- **双轨过渡**：内核未接管的事件仍走原插件广播；广播被插件 `return false` 中断时内核同样不开新手势。
- **仲裁时序显式化**：pointerdown 广播前先询问命中元素插件的 `claimPointerGesture`（自定义手势）；广播后按 SelectingState → DraggingState → PanningState 顺序仲裁（原注册顺序的显式化，不再依赖插件数组顺序）。
- **指针焦点归属**：PanningState 接管右键 pointerdown 时阻止原生默认行为，让焦点保留在画布；导图折叠控件在 pointerdown 阻止冒泡及默认行为，保留当前焦点。两者避免随后的 mousedown 把焦点转给 SVG portal 宿主；未拖动的右键仍在 pointerup 打开菜单。
- **消费语义**：手势状态的处理器返回 `true` 表示事件已被处理，Board 跳过插件广播（原 `return false` 的内核化替代）。
- **浮层边界**：阅读纸内发起的操作不进入画布；已归属画布的指针手势由全局捕获收尾，即使在阅读纸内松手也直接分发给原画布，避免浮层过滤遗留活动手势。
- **插件瘦身**：MovePlugin 已删除；SelectPlugin 仅保留键盘命令（mod+a / delete）；ViewPortPlugin 仅保留滚轮与缩放快捷键；MindPlugin 保留拖拽状态机并通过 `claimPointerGesture` 声明接管。

箭头端点和正交线段手柄通过 `startArrowEdit` 发起手势，交互内核按稳定元素 ID 写入、合并撤销，并在取消、协作更新、失焦或卸载时回滚。正交箭头的 `points` 保持起终点两点，内部手动折点存于可选 `waypoints`，沿用原箭头契约身份；重置路由通过 unset 清除该字段。绑定两端整体同移时，预览平移内部折点，落点提交同步持久化端点和折点；有序布局内未发生的位移不写入。

### 文档绑定数据流

已匹配内置精确契约的笔迹分段只作为存储节点，不独立进入画布；与整笔删除并发追加的分段保留在模型恢复区，撤销主体删除后重新组成笔迹。未知或第三方契约仍保留正常的缺失扩展提示。

画布可接收稳定的 WhiteboardDocumentBinding。宿主通过 `@tau/whiteboard/collaboration` 将已验证的 WhiteboardModel 绑定到页面；模型是内容真源，Board.children 是渲染投影。普通值模式仍使用原路径历史和 onChange，两个模式不会同时维护同一份内容历史。

文档模式的路径命令经过 BoardOperations 路径跟踪后编译成 ID 命令；普通拖动与声明接管的指针手势按 50 毫秒合并提交当前增量，松手立即冲刷末帧；临时独立历史捕获整次拖动，完成时把一个撤销项交回视图历史。取消广播逆向增量并保留已有撤销/重做，隐藏前先取消再失活；冻结后保留已提交部分，不越过写入屏障补写。当容量预检拒绝回滚时，仍已保存的前缀及对应的撤销项一并保留；后续撤销、重做继续经过同一容量预检。无内容变化的耐久回执不取消手势，实际远端内容变化仍终止当前手势以免松手重放旧几何。缩放、创建及方向键手势保持预览后提交的边界。正式刷新与手势预览发布前共用绑定箭头端点计算，按当前投影中的目标位置更新固定或自定义连接点；派生端点不单独写共享模型或历史。富文本框、图形及脑图的公共 Editor 接入同一节点文档和历史；字符串输入复用 EditorTextField。候选预算预检和撤销守门在真实写入/栈弹出之前执行。

单个画框拖动由 `FramePresentation` 平移已挂载的 SVG 子树，逐次使用真实指针落点。本机合并模式先记录最新位移意图，移动通知按需展开子树并捕获发出时坐标；提交期限、松手及结构操作前由绑定的 `flushFramePosition` 生成整批几何与投影，模型提交仍在原事务中完成。本机文档增量在连续输入期间至多合并 500ms，共享手势维持 50ms 投影和提交。公开快照、单元素查询和命中读取当前位移的纯投影，不因读取提前提交；位移变化使旧提交许可失效，通知期间拒绝重入写入。视口裁剪使用移动后的边界，外部连线复用同一端点计算。松手后的 React 坐标更新可延后完成，坐标落地后的下一帧再绘制选区和编辑控件，公开选择状态保持同步；下一次指针交互前同步完成坐标归位并恢复控件，已删除的画框不参与延后绘制；取消、卸载和冻结清除显示状态。

同一本机整框手势连续两笔隔离几何提交各超过 12.5ms 时，显示服务在该画布的舞台上启用临时命中面，后续移动仍按真实指针坐标绘制。绑定为该手势的几何历史启用增量裁剪，沿用原同步周期和原子写入。松手、取消及销毁清除命中面，下一次手势重新计量。

几何编译整批规范化并复用按不可变快照建立的 ID 索引。已验证的模型基线允许在预算余量内以单事务更新现有几何；目标可见性、数值和完整批次在写入前检查，事务作用范围及实际 V1 增量大小用于维护预算上界。无法证明隔离或余量不足时沿用完整候选校验。画布根与静态绘制层各自维护稳定的选区订阅，提交时只通知读取对应选区的组件；捕获树和属性面板可以覆盖本地选区。空图形标签的 HTML 容器及编辑器只在进入编辑或出现正文后挂载；移动状态与选区布尔值按需订阅，不通过全树 Context 广播。

投影经 publishDocument 更新选择与渲染引用，并在选区引用变化时发布 selection:change，通知期间不接收重入的内容写入，不触发资源增减事件、旧整页保存或加载迁移。取消、只读、切页与远端变更清除未提交预览。创建预览尚未进入文档，当前预览对象不查询文档节点是否受支持，仍按已安装扩展定义检查版本；正式元素继续校验文档契约。绑定销毁不销毁宿主共享模型；主进程持有、保存和网络由宿主实现；内置类型字段由 prepareBuiltinWhiteboardTypes 明确映射。具体接入与类型映射见[包说明](/packages/whiteboard/README.md)。

元素文本句柄的创建只校验绑定与目标有效，读取和订阅不依赖画布激活或写权限；每次实际编辑、撤销和重做仍检查当前画布、文档冻结状态和元素契约。Activity 恢复时标题先恢复订阅，不向文档写入。

### 作者契约与作用域

作者入口使用 dataVersion/previousVersions，与编辑器共用 `@tau/db-schema/data-versions`；文本接口的唯一类型位于 editor/text-field-contract。纯数据宿主从 `@tau/whiteboard/contracts` 准备目录，不加载绑定或执行工厂；UI 绑定从 `./collaboration` 获取。目录不修改文档，首次创建用公共规范化器准备的不可变契约在同一事务中登记并创建节点，创建撤销只隐藏创建登记。

作者 API 是独立冻结对象，不继承宿主对象原型，不暴露路径 apply、Y.Doc 或字段根。普通载荷、文本与创建校验真实 owner、精确契约和 edit 权限；宿主通用外壳操作保留缺插件的移动/整体复制/删除/撤销能力。read 版本使用历史渲染定义与只读上下文，文本可以读取但不能修改。投影通知及工厂装配期间不允许作者写入，schema 不反向修复远端状态。

创建工具、预览、自定义手势与异步结束统一使用所属扩展 API；返回值限定本类型单个元素，不允许夹带路径操作。命令、工具与事件按真实插件归属仲裁，不能通过共享命名空间前缀调用其它插件。组件文本绑定复用宿主历史，字段冲刷接入保存/关闭屏障。完整作者用法见 [SDK 白板说明](/plugins/tau-plugin-template/docs/whiteboard.md)。

### 完整类型投影与历史

宿主契约覆盖 richtext、geometry、arrow、mind-node、column、frame、handwrite、image、video、audio、webview、document 和 whiteboard。每种类型显式区分 dataProperties、transientProperties 和固定正文槽；同名未知契约不能套用当前映射；只读示意图也从精确契约选择定义，不按类型名或 schemaVersion 猜测协作版本。正文用编辑器同一版本目录，新节点所需契约随用户写入登记，普通安装不转换已有正文。

精确匹配的宿主容器契约（free/layout）始终投影 `children` 数组，空容器保留 `[]`，供缩放、适应内容和解散等操作使用；叶子元素仍可省略该字段。

测量缓存按原始几何尺寸校验，尺寸变化后重测；列布局和脑图排布只改变投影。画布移动保存用户指定几何分量，自动布局拖出保存发起者所见几何，远端投影不调用写入。分段笔迹以内部稳定子记录保存采样点，父元素投影生成轮廓，拖动/缩放不改写已保存段。

引用独立正文的元素不把板内正文槽投影为内容快照，也不参与空文本失焦回收；正文由宿主加载。脑图与未手动定尺寸的富文本以最大可用宽度排版，文字容器按内容收缩；可用宽度不读取上次测量结果。编辑器挂载、替换与 Activity 恢复时立即测量，后续尺寸变化合并更新本机投影；测量取整不逐次累加，隐藏或断开的 DOM 不发布尺寸，清理时取消待执行测量。富文本非编辑时也恢复自动尺寸，手动定尺寸和固定宽度自适应高度分别保持原有约束，低缩放骨架使用投影尺寸。底板、连线与命中范围读取同一份尺寸投影。

演示序列和帧有独立身份、删除标记与位置引用。帧目标集合是一次选择意图，按整体竞争；不同帧独立更新。播放按文档页顺序定位第一个仍有目标的页面，只显示该页可见目标；空帧不改变视口。保存顺序引用不随撤销物理删除；公共历史对竞争导致无法还原的属性保守保留，一次 undo/redo 只处理当前步骤，不继续撤销较早的文字。

无损传输读取当前投影，重新分配页面、元素、正文及演示身份；普通 data、未知版本与固定外部引用保真。只有精确匹配的宿主契约才能解释 data 中的内部连线/分组；宿主保留外壳分组按通用元数据处理。候选分段执行受原命令预算约束，最终以一次增量进入历史，并转交初始化保护范围；初始化载荷不会随创建撤销消失。资源权限与字节读取由宿主完成，失败不部分写入目标。

### 可编辑文件包

`exportFile` 生成 `.tau-board.zip`，包含当前 transfer 数据 `board.json`、带格式身份与版本的 `manifest.json` 和 `assets/` 原始文件；ZIP 编解码仅在文件操作时加载。资源按不透明引用去重，清单记录引用到包内路径、原始名称、MIME 和字节数的映射，公网 URL 和外部实体仍保留引用。白板数据上限 32 MiB，清单上限 4 MiB，单个附件上限 1 GiB、合计 4 GiB，文件数至多 4096；预算由 `WHITEBOARD_FILE_LIMITS` 声明，与协作服务器附件配额分开。

宿主为文件导出提供大小和有界读取函数，资源以至多 1 MiB 的块进入 ZIP。`importFile` 识别 ZIP 和已有 JSON 包，先检查路径、重复项、资源清单、解压大小与 CRC，再预检完整候选；资源按目标文档重新登记后重写引用，最后一次提交页面。文件恢复不复用源文档资源，也不重新压缩图片。读取、存储、候选校验失败或目标失效均不提交页面；已保存的附件沿用宿主资源生命周期，不回滚或删除现有资源。

## 三、数据模型

### 3.1 BoardElement 与能力

- `types/board.ts` 定义 `BoardElement` 通用字段：`id/type/name/groupId/children`、能力控制 `resizable/autoHeight`，以及通用编辑字段 `locked/flipX/flipY`。这些字段登记在协作公共字段表（`collaboration/builtins.ts` 的 `common`），数据字段名单不参与契约摘要，新增字段不改变 contractId 与 dataVersion；旧版本客户端照常打开，只是不解释新字段。
- 作者元素的公共编辑字段通过外壳 `style` 的 `host.whiteboard.groupId/locked/flipX/flipY` 保留键持久化，不进入插件 `data/schema`。每个键独立合并；空值清除对应画布投影字段，撤销恢复原值。传输对该命名空间的分组与内置 `data.groupId` 统一重映射，不解释作者私有数据。
- 旋转与翻转：内置元素复用几何字段 `rotation`（度，绕中心），可旋转类型见 `utils/tilt.ts` 的 `ROTATABLE_TYPES`（画框、分栏、导图节点、连线不旋转），读取统一经 `builtinRotation`。`Board.renderPluginElement` 给旋转元素外包一层绕中心旋转的 `<g>`，元素自己画的选中框、缩放手柄与连接点随之转动；`CommonPlugin` 的 `getRotation`、`getBounds`（外接矩形）、`isHit`（指针转回局部坐标）、`getArrowBindPoint`（局部连接点再转出）与框选按角度换算，作者元素的倾斜沿用自己的同套算法。缩放在元素自身方向上计算（`CommonPlugin.rotatedResizeBox`，对角锚点在画布上不动），旋转时不做轴对齐吸附。翻转写 `flipX` / `flipY`，只对 `FLIPPABLE_TYPES`（形状、图片、手写）生效：形状只镜像轮廓、文字不镜像，图片镜像画面，手写镜像笔迹并在命中时镜像回去。示意图在内部图元上附加 `transform`，作者图元类型不变。
- 旋转手柄 `components/SelectionRotateHandle` 画在选区上方：单选沿元素自身方向，多选与整组画外接框；拖动复用 `startResize` 手势（预览写 `x/y/rotation`，松手合成一步撤销），⇧ 按 15° 步进，否则在直角附近 4° 内吸附。可旋转时浮动属性条多让出一段位置给手柄。有序容器的成员只支持单个原地旋转或翻转，不参与多选位置变换。
- `groupId` 对所有可组合元素通用：点选组内任一元素由 `expandSelectionByGroup` 扩成整组；连线、画框、分栏与导图节点不参与组合，组成员须同一父级，组合时已有组合并成新组、不嵌套。`locked` 是防误操作标记：删除、剪切、全选与排列命令跳过锁定元素，选中全部锁定元素时属性条只显示解锁；受控 API 与 AI 写入不受限。
- 富文本外观优先读取 `variant/tone`；没有时由旧版 `background/topColor` 只读换算（这两个字段随画布投影，不改写存量数据），都没有时使用透明样式。设置样式时不删除未知字段。渲染、尺寸测量与缩略图使用同一解析函数。脑图的旧主题 ID 读取时映射到当前 `MIND_PALETTES` 配色，未登记值回落默认配色。
- 脑图布局存在根节点的 `layout` 字段（缺省 `mind`，未登记值按 `mind` 排布），策略位于 `utils/mind-layout/`：每种布局给出排布、父子连线、折叠按钮位置、方向键语义与拖拽落点。`level` 与三级以下的 `direction` 继承是数据规范，与布局无关；单向布局不改写 `direction`，切回 `mind` 恢复原左右分配。单向布局下左右两个折叠标记合一读写。悬停布局卡片的预览坐标只进 `mindThemePreviewStore`，不写文档。拖拽预览与松手提交使用同一目标布局；升级和拖拽（同树换父、跨树、拖出、整图合并）通过 `move_node` 保留节点与正文身份，移动后再对同一结构生成布局与区间补丁。本机根拖动的合并提交补记预览前的属性，撤销同时恢复结构与拖前坐标。
- 脑图概要是带 `summaryRange { startId, endId }` 的子节点，外框是父节点上的 `boundaries[]`；区间只认非概要兄弟，双向布局下只在起点同侧连成一组。布局只排非概要兄弟（外框首尾留出内边距），概要随后贴在区间外侧的括号尖外；方向键、拖拽插入位置与大纲导出都跳过概要。删除先把端点向区间内收缩，整段删光时外框移除、概要节点连带删除；布局前的 `reconcileRanges` 兜住并发删除与跨文档粘贴造成的端点失效（端点退化为另一端，两端都失效时概要退回普通子节点）。同一区间再次添加概要时复用已有节点与正文；并发生成的重复概要按当前兄弟顺序保留首个概要，其余投影为普通节点，保留身份与正文并避免重叠。不同区间的概要在基础布局后用空间索引检查可见正文，以整棵概要子树向外侧避让；按父级复用范围查询批次，括号向避让后的正文补连线。外框写入由 codec 的 `recordProperties` 分类为记录差异，投影与导入导出仍是 `boundaries[]`；独立外框与同一外框的不同字段可以并发合并，记录存储与删除规则见[协作模型](/packages/collaboration/README.md#白板纯数据模型)。复制、粘贴与迁移导入同步重映射区间 id；transfer 转投影保留原 id，同批多子树统一分配副本身份。包围盒查询的缓存仅在同一批几何计算中有效，每个可见子树至多计算一次；同父节点的区间查询共享按方向分组的兄弟索引。布局放置概要与渲染概要/外框各自创建查询批次，坐标和折叠变化后的下一批重新计算。
- 脑图联系线是两端 `bindId` 都指向导图节点的顶层箭头（`utils/mindRelation.ts`）：`⌘L` 写入每块白板一份的联系线模式状态，`MindPlugin.claimPointerGesture` 在模式中点到节点时插入箭头，空白处或 Esc 取消。节点与最近可见祖先按不可变 `children` 快照索引，每个快照遍历一次；结构、折叠和坐标变化后的新树重建。`Board.getArrowBindPoint` 的可选快照参数供发布前投影使用，避免查询旧画布树；隐藏端点的预览副本按其相对快照的位移补偿可见祖先，画框位移不依赖导图类型。`MindPlugin.getArrowBindPoint` 在端点被收起时返回最近可见祖先的点，箭头随任一导图节点变化重算端点并变淡；本机 `Board.apply` 在发布新树前复用 `ArrowProjection` 一批计算绑定端点，派生几何随同一快照和元素事件发布，不另建历史；组件不订阅 `element:change` 逐线查路径或写回。删除节点时连同任一端在被删节点上的联系线一起删除，属于同一步撤销。升级和拖拽提交通过 `withMindRelationRemovals` 按最终结构差集清理连带消失的概要联系线，仍存活的移动节点保留绑定；整张容器删除按实际删除的当前子树收集导图身份，内外联系线一起删除和撤销。 并发新增联系线与端点删除通过公共 `inactiveMindRelationIds` 判定：只识别 `host.whiteboard` 的箭头和两端导图身份（含保留池中的已删身份），任一端不在同页活树时，该线退出画布与可编辑导出；底层记录和正文保留，恢复两端后复用原身份显示。读取和投影不追加共享删除，不依赖接收顺序或组件挂载；普通箭头和同名第三方元素保持原规则。
- Markdown 导入先按目标路径的剩余层级检查大纲，再构造节点；深度预算复用 `WHITEBOARD_LIMITS.payloadDepth`，超限整次拒绝并提示，不写文档和历史。行内代码序列化使用长于正文反引号串的分隔符，解析按相同长度配对。
- 旧值模式元素的 `schemaVersion` 仅参与版本识别与保护。加载、粘贴、插入均不转换数据，不再声明或校验升级函数；版本不匹配时保留原数据并按未知元素处理。
- 当前工具由 activeTool 模型表达：`tau.select` 为显式选择工具（非创建模式哨兵），创建型工具激活后在画布按元素声明的 `create` 规格手势创建；旧创建类型枚举与字段兼容层已删除。
- `IElementCapabilities`（`types/capabilities.ts`）由插件声明：是否吸附、是否参与参考线、是否可随子元素移动、箭头连接点策略、剪贴板（`clipboard.copyText` 选中同类元素时写入的纯文本，`clipboard.pasteInto` 只选中一个该类元素时把剪贴板内容收进去）等，`CapabilityService` 统一查询。

快捷键与剪贴板写入口通过 captureSubmission 检查当前文档冻结状态，不等待宿主 readonly 属性更新；输入框与可编辑区域保留自身按键和剪贴板行为。方向键持续移动在冻结时终止并回退未提交预览，焦点转入输入框后仍处理松键以结束已有手势。右键菜单在内容或选区变化时关闭，旧菜单动作同时检查生成时的上下文与菜单代次，不能对新状态执行旧操作。

### 3.2 ViewPort 与 Selection

- `ViewPort`：`minX/minY/width/height/zoom`，由 `ViewPortPlugin` 管理缩放和平移。适应选区只改变视口，不延迟写回旧选区；新动画或直接视口操作接管后，旧动画停止，销毁后不再提交动画帧。
- `Selection`：`selectArea`（框选锚点+焦点）与 `selectedElements` 列表，更新统一走 `SelectTransforms`（全选命令 `tau.selection.select-all` 亦然，见 4.5）。

### 3.3 Operation

- 操作类型集中在 `types/operation.ts`（插入/移动/设置属性/删除/视口/选区等）。`set_node` 只修改当前节点属性；`properties` 或 `newProperties` 携带 `children` 时，无论开发或生产环境均抛错，整批不提交。结构变化通过 insert/remove/move 表达；普通属性修改的 metadata 只记录当前节点。
- `Board.apply` 通过 `BoardOperations.applyOperations` 执行，记录 `metadata.changedElements/removedElements/insertedElements/hasChanges`。
- 无 document 时，操作在路径历史中按 1 秒窗口归并，最大 100 条；文档模式只使用宿主 NodeTreeHistory。撤销与重做命令的可用性统一经 Board.canUndo/canRedo 查询：文档模式读取绑定历史并检查冻结状态，普通模式读取画布本机历史；快捷键不直接访问本机历史栈。
- `set_sketch` 修改页级画风 `board.sketch`（进历史，变化时 emit `sketch:change`），见 5.1。
- 写入校验：扩展定义带 `schema`（Standard Schema v1，仅同步返回）时，`Board.apply` 在 applyOperations 产出新树之后、状态提交之前校验变化元素的 `element.data`（按旧/新树元素引用比较剪枝，未变子树不校验）；不合规抛 `WhiteboardValidationError` 且整批操作不应用。undo/redo 重放不校验（提交时已校验过）；加载不执行转换，原始数据保留；粘贴路径捕获校验错误后放弃本次粘贴。

### 文档安装边界

首次发布与退出共享由宿主从确认投影构建独立候选，保留页面、元素及正文节点的逻辑身份，重建共享根。首次发布只包含选定页面的当前内容，不携带删除历史或恢复区；旧增量不能套入新根。

安装候选、固定指纹、幂等回执与失败重试由宿主管理，白板绑定不转换历史格式或自动合并另一基线的草稿。协议与首次发布流程以[协作架构](/docs/architecture/collaboration.md)为准，本机日志与安装流程见[桌面架构](/docs/architecture/desktop/whiteboard.md)。

### 3.4 文档版本

- 快照 `WhiteboardSnapshot.version` 必填，保存永远写当前版本（`WHITEBOARD_DOCUMENT_VERSION`，现为 2）；旧数据缺失或非法由 `getDocumentVersion` 归一为 1。版本 1→2 结构相同，不做全表升级。
- 版本高于当前应用支持时画布强制只读、绝不触发 onChange（`api.readonlyReason = "document-too-new"`）；主进程写库兜底拒绝用旧版本数据覆盖库内更高版本（`white-board-content.ts` 内同名 `getDocumentVersion` 对账）。

---

## 四、插件体系

### 4.1 扩展声明与内部元素策略

对外使用 defineWhiteboardExtension，create(api) 返回 elements、commands、tools、inspectors、menus、hotkeys、ingest、layers 及生命周期回调。api 提供只读快照、受控提交与宿主服务访问：扩展在 `requires` / `optional` 中声明服务标识（`createServiceId` 产物），装配时 requires 缺失即拒绝该扩展（reason `missing-service`），扩展作用域内经 `api.getService` / `api.tryGetService` 获取（只能取声明过的 id，未声明抛错；主 API 不提供服务访问）；宿主经 `Whiteboard` 的 `services` prop 传入 `createServiceRegistry` 构建的注册表。组件通过 useWhiteboardAPI 获取同一接口。

下述 `types/board.ts` 中的 IBoardPlugin 仅供内置扩展复用既有交互实现，不从公共入口导出：

- 事件处理：鼠标/键盘/指针/粘贴/拖拽/滚轮等（Board 层按顺序分发）。
- 几何能力：`isHit`、`moveElement`、`getBounds`、`getArrowBindPoint`、`isElementSelected`。
- 渲染：`render(board,{element,children}) => ReactElement`。
- 菜单：`getContextMenu(context)` 返回 `PluginContextMenuItem[]`，先按分区 `section` 再按 `priority` 排序。
- 能力声明：`getCapabilities()`。

### 4.2 内置元素策略（由 `extensions/builtins.tsx` 与桌面装配组合）

| 插件                    | 作用                            | 关键点                                                                                                                                                         |
| ----------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ViewPortPlugin          | 视口滚轮缩放/平移、右键默认行为 | 缩放/全览快捷键与命令在 tau.interaction 扩展（`extensions/interactionCommands.ts`）；右键拖拽平移、方向键平移在交互内核 PanningState/ViewportMoveState         |
| CopyPastePlugin         | 复制/粘贴/剪切                  | 依赖选区，支持剪切删除；复制走原生 clipboard 事件，不进快捷键仲裁                                                                                              |
| CardPlugin              | 文本卡片元素                    | 基于 CommonPlugin 尺寸/命中/箭头连接点                                                                                                                         |
| GeometryPlugin          | 矩形/圆角/菱形/三角等           | 多形状绘制与 resize                                                                                                                                            |
| StickmanPlugin          | 人物（火柴人）                  | 只存姿态 key 与形体/着色/翻转，图形由 `utils/stickman` 现算；按比例缩放（四角手柄），跟随手绘，见 5.2                                                          |
| RichTextPlugin          | 富文本块                        | 编辑态控制，选择时禁止删除等                                                                                                                                   |
| ArrowPlugin             | 连线与中心连接                  | 处理箭头绑定点、marker                                                                                                                                         |
| Image/Video/AudioPlugin | 媒体渲染与资源选择              | 右键菜单触发选择器，beforeSave 清理无效资源                                                                                                                    |
| MindPlugin              | 思维导图节点                    | 按根节点布局排布与折叠、整体吸附 RootOnly；概要/外框菜单、联系线模式与绑定点；剪贴板能力：复制写缩进列表，粘贴到选中节点下挂子节点（`utils/mind-markdown.ts`） |
| PresentationPlugin      | 演示序列管理                    | 创建帧、进入演示模式过滤元素                                                                                                                                   |
| WebviewPlugin           | 网页 iframe/预览                | 右键插入/替换                                                                                                                                                  |
| FramePlugin             | 容器元素                        | 子元素移动与参考线联动                                                                                                                                         |
| WhiteboardPlugin        | 引用/嵌入其他白板               | 支持 reference/create                                                                                                                                          |
| ColumnPlugin            | 列布局元素                      | 子列容器/可重排                                                                                                                                                |
| FileDragDropPlugin      | 外部文件拖拽导入                | 处理图片/视频/音频/白板文件                                                                                                                                    |

> 备注：`CommonPlugin` 抽象了通用几何类元素的命中/resize/箭头连接点等逻辑，其子类直接复用。选中元素的拖拽/吸附/参考线手势不在插件中，由交互内核 `interactions/states/DraggingState` 承接（原 MovePlugin 已删除）；HistoryPlugin / SelectPlugin 已删除，撤销重做与全选/删除的快捷键硬编码迁入 `tau.interaction` 扩展的命令与快捷键。

### 4.3 插件事件分发与白板事件分层

Board 在各事件入口通过 `bindHandler(eventName)` 收集插件实现的 handler，过滤空值后按顺序执行 `executeSequence`。只读模式或演示模式部分事件会短路。

Board 的私有监听容器按事件保存有序注册集合，并按回调建立索引；移除监听只访问该回调的注册项，批量卸载不会反复扫描其它元素的监听。重复注册保持插入顺序，off 移除同一回调的全部注册；emit 使用分发开始时的快照，监听中的增删只影响后续通知。once 在回调执行前移除自身，重入通知不会再次触发；单个监听失败不阻断其它监听，销毁清空全部注册。

事件总线分三层：**内核事件**（以 `extensions/events.ts` 的 `WhiteboardKernelEvents` 为准）只有内核能发，扩展只能经 `api.on` 监听，数据类事件（value/selection/viewport/element:change/insert/remove）的载荷替换为冻结快照，`element:flash` 的公开触发入口是 `api.flashElement(id)`；**扩展事件**形如 `<命名空间>.<名称>`，扩展只能 emit 自己命名空间（扩展 id 第一段）下的事件，任何扩展都可以监听，`tau.*` 归内置扩展；**内部事件**带 `internal:` 前缀（creation-preview-change、create-gesture-start、create-gesture-cancel、context-menu），只在包内使用，订阅与发出都在运行时抛错。会触发界面操作的事件统一为 `tau.*` 扩展事件（如 `tau.modal.open`），驼峰旧名不保留。

选区删除在提交前发出 `element:delete-request`，载荷只有冻结的目标 ID 和 `defer()`。宿主可用返回的单次续操作确认或取消删除；确认时重新定位目标并复核原提交守卫，失活、只读或目标替换后旧确认不能复活。未延迟的删除保持同步；延迟删除成功后由内核清空选区。

### 4.4 右键菜单扩展

- 插件实现 `getContextMenu` 返回菜单项，Board 聚合排序后交给 `ContextMenuLayer`；右键浮层经包内 `internal:context-menu` 事件打开。
- 分区固定为 `MENU_SECTIONS`（`types/board.ts`）：clipboard（剪切 / 复制 / 粘贴 / 创建副本）→ style（复制 / 粘贴样式）→ arrange（「排列」子菜单：层级、对齐、匹配尺寸）→ structure（组合、锁定、移动到画板页）→ element（未声明分区的类型专属条目）→ output（导出、删除）。分区之间画分隔线；子菜单内用 `subgroup` 分组。通用分区由 `plugins/editMenu.ts` 的 `buildEditMenu` 生成，条目以显式目标 ID 执行已注册命令，置灰状态取相同目标的 `isCommandEnabled`，不可用原因 `disabledReason` 显示在快捷键位置。
- 浮动属性条最右的「⋯」（`AttributeSetter/EditActions.tsx`）以选区为目标发出同一 `internal:context-menu`，与右键是同一份菜单。
- 菜单项可 emit `tau.modal.open` 扩展事件，对应扩展的界面层（如导出、媒体 URL 弹窗）监听后弹出选择器（图片/视频/音频/Webview/白板）。文档不走弹窗：`/`、工具栏、右键与从文档卡连接点拖到空白处都发 `tau.document.insert`（`DOCUMENT_INSERT_EVENT`），宿主就地打开检索，选定后调 `placeDocuments` 一次提交插入、连线与选中（`keepSelection` 时不改选中）。

### 4.5 快捷键仲裁

- 快捷键是扩展贡献：`hotkeys: [{ key, command }]`（is-hotkey 键串，按 event.key 匹配）；内置的 shift+数字与 ⌥ 组合（mac 上 ⌥ 会改写 event.key）走包内键码通道（按 event.code 匹配，可带 `mod` / `alt` / `shift`，仅内置扩展可用，`extensions/hotkeys.ts` 的 InternalContributions.hotkeyCodes）。
- 仲裁在扩展运行时（`extensions/runtime.tsx` 的 onKeyDown）：按「tau 优先 + 装配顺序」收集全部键匹配条目，第一条 enabled 的命令拦截（preventDefault + stopPropagation）并执行；命令 enabled 不满足时不拦截按键，全部不可用则放行给后续事件链。输入法组合、编辑上下文、元素编辑中与演示态整体不响应——撤销/全选因此在编辑态让位给正文编辑器（编辑器自带 slate-history）。
- 宿主保留键不可声明（装配即拒绝）：mod+k / mod+p（命令面板）、mod+j（停靠栏）、mod+shift+j（快捷对话）、alt+left / alt+right（前进后退）、escape（浮层退场）。
- 内置清单见 `extensions/interactionCommands.ts`（tau.interaction）：撤销 mod+z、重做 mod+shift+z 与 mod+y、全选 mod+a、删除 delete/backspace、缩放 mod+= / mod+-、全览 mod+o / z、shift+1 全部 / shift+2 选中 / shift+0 复位缩放；回车打开文档（enter → `tau.document.open`）、空格速览（space → `tau.document.peek`，按住文档卡 250ms 也发同一事件）、PDF 卡翻页（`[` / `]` → `tau.document.page-prev` / `page-next`，发 `tau.document.turn-page`）、`/` 放入文档（→ `tau.document.insert-at-pointer`）与 R 长出相关（→ `tau.document.related`，发 `tau.document.related` 事件）在 `tau.document` 扩展，后两者装配了文档工具才登记。
- 通用编辑命令在 `extensions/editingCommands.ts`，随 tau.interaction 装配：组合 mod+g、取消组合 mod+shift+g、锁定 / 解锁 mod+shift+l、复制样式 mod+alt+c、粘贴样式 mod+alt+v、上移 / 下移一层 mod+] / mod+[、移至顶层 / 底层 mod+alt+] / mod+alt+[、对齐与匹配尺寸（无快捷键）、工具切换单键 v h t r o a f p m（`tau.tool.*`）；R 复用最近的形状创建参数，O 选择圆形。创建副本 mod+d（`tau.clipboard.duplicate`）在 tau.clipboard，选区含导图节点时不可用，交给导图自己的复制分支。单键与选中对象的同键命令按 enabled 让位：桌面装配中 tau.document 先于 tau.interaction，选中文档卡时 R 仍是「相关」。
- 快捷键显示文字只有一个来源：`api.getShortcut(commandId)`（`utils/hotkeyFormat.ts` 的 formatHotkey + detectHotkeyPlatform 按平台格式化）。
- 遗留：思维导图节点键盘导航仍靠 document 监听器抢先注册 + stopImmediatePropagation 阻断后续监听（`useMindNodeKeyboardNavigation`）；方向键移动与演示翻页是模式内交互，留在交互层。

---

## 五、渲染与视口

- `BoardContent` 按 100 屏幕像素对齐 SVG 原点，并向右、向下各多铺一格。格内平移由视口事件直接移动独立的 HTML 合成层，精确视口订阅留在需要定位的浮层。跨格、缩放或容器尺寸变化时更新 SVG 视图盒。指针换算始终使用画布容器和逻辑视口。导出使用目标视口的精确尺寸。
- 三个元素层分别保留上次提交的可见 ID。元素进入预加载范围时挂载，移出更宽的退出范围时卸载；格内平移复用已渲染的树。需要缩放数值的组件使用 `useZoom`，只区分简化状态的组件使用 `useIsLowZoom`，仅在跨越阈值时更新。
- **层级拆分**：箭头按是否中心连接拆分（`useElementsSorting`），避免遮挡。
- **网格/参考线**：`Grid` 按 `gridVisible` 渲染点阵（点距固定 `DEFAULT_GRID_SIZE` = 20，同为吸附步长）（两层 `<pattern>` 平铺、节点数恒定，缩小时按 `dotGridLevel` 翻倍点距，D-111）；`ReferenceLines` 显示吸附线，线条直接订阅 `board.snap`，只包含吸附后真正对齐的线；网格可见时吸附改为取整，不画参考线。
- **选区与标记**：`SelectArea` 绘制框选，箭头 Marker 由 `ArrowMarkers` 统一定义。
- **简化渲染**：`simplifiedRenderZoomThreshold = 0.3` 写入 `BoardStateContext`，低缩放时省略正文、标签和媒体细节，保留当前投影尺寸与几何命中范围；脑图暂停正文尺寸测量，恢复细节后重新测量。完整图片导出将阈值设为 0。
- **正交连线**：每块画布按元素版本与子树身份缓存可见障碍索引；同一版本内，按端点、绑定、连接点偏移与旋转复用路由结果，命中、边界、剔除和渲染读取同一条路径。元素投影或可见结构变化后重新建立索引。
- **图片导出主题**：预览与离屏画布按导出背景选择局部明暗主题，画布元素、手绘路径与嵌入正文共用局部主题；捕获容器携带对应主题属性，跟随当前主题配色。图片导出读取完整元素快照，不写入业务文档。

### 5.1 手绘模式

- **数据**：页级画风存在页数据 `data.sketch: PageSketch = { mode: "sketch" | "normal", level }`，缺省普通；元素可带 `sketch: ElementSketch`（`mode / level / seed` 覆盖，未设置跟随页面）。思维导图只读根节点的覆盖，整棵树共用。形状另有 `fillStyle`（`solid / hatch / cross / scribble`），普通模式一律按实色渲染。
- **状态**：`Board.sketch` 由构造参数 `initSketch` 传入，`SketchTransforms.setPageSketch` 生成 `set_sketch`；组件经 `usePageSketch()` / `useSketch(element, owner?)` 订阅并合成生效画风（`utils/sketch/resolve.ts`，除手写外的元素都跟随；手写本来就是墨迹）。
- **引擎**：`utils/sketch/` 纯函数，输入几何 + 样式 + seed，输出 `SketchPath[]`（`role: ink | wash | lines`，可带 `clip` 与 `dashMask`）。墨迹为 perfect-freehand 变宽填充多边形；摆动按弧长连续，端点移动不跳变；seed 缺省由元素 id 派生，同一元素永远同一笔。
- **渲染**：`components/SketchPaths` 把输出渲染为声明式 `<path>`；`SketchRect`（圆角矩形墨迹框）与 `SketchStroke`（无端点手绘线）供画框、分栏、文本底板、导图复用；形状走 `Geometry/SketchGeometry`，连线走 `Arrow/SketchArrow`。都按几何与样式 `useMemo`，平移不重算。
- **虚线与流动**：虚线 = 连续墨迹 × 沿中心线描的粗虚线遮罩；虚线流动只给遮罩的 `stroke-dashoffset` 加 SMIL 动画，墨迹不重算；实线流动沿摆动后的中心线跑流动点（画布底色描边，无滤镜）。
- **文字**：生效画风为手绘的元素，文字容器加 `handTextClass(sketch)`：`font-tau-hand` + 该档位的 Shantell Sans 随性度（INFM 0 / 40 / 90）。连线标签加在 Editor 自身上（尺寸测量克隆的是 Editor 节点）。
- **字体**：内置 Shantell Sans + 小赖 SC（`src/assets/fonts/hand/`，`scripts/build-hand-font.py` 生成，小赖按 unicode-range 分 43 片按需加载、每片独立 family）；导出时 `utils/bundled-font-embed.ts` 把已加载分片读成 data URL 经 snapdom `localFonts` 内嵌（`file://` 下 snapdom 自己 fetch 不到）。
- **媒体元素**：图片 / 视频 / 网页 / 音频 / 白板引用在内容之上叠一层墨迹框（不接收指针事件）。
- **多选**：`MultiSketchPopover` 经 `utils/sketch/batch.ts` 生成只改 `sketch` / `fillStyle` 的 `set_node`，导图归到根节点。
- **入口**：状态栏「画风」（页面模式 + 默认笔触）；属性条「笔触」（`AttributeSetter/SketchPopover`，视频 / 网页 / 音频 / 白板引用用只含笔触的 `MediaSetter`）。

### 5.2 人物（火柴人）

- **数据**：`StickmanElement = { type: "stickman", pose, body, tint, flip? }` + 通用 x/y/width/height/sketch。`pose` 是姿态 key，`body` 为 `classic`（经典）/ `bean`（豆豆）/ `glyph`（象形），`tint` 为 `mono` / `color`。不存 SVG，未知 pose（更高版本写入）保留数据、画虚线占位框。
- **姿态**：`utils/stickman/poses.ts` 的关节骨架（头 / 颈 / 髋 / 四肢）+ 道具图元（线 / 多边形 / 矩形 / 圆 / 点 / 文字），坐标为姿态局部画布；豆豆躯干占位大，个别姿态带 `bean` 关节覆盖。新增姿态只改这份数据，单测会遍历全部姿态 × 形体 × 画风。
- **引擎**：`buildStickStrokes`（姿态 + 形体 + 着色 + 翻转 → 中间笔画，与画风无关）→ `renderStickPrecise`（圆头圆角描边）或 `renderStickSketch`（墨迹，复用 `utils/sketch` 的 inkOutline / loopStroke / wobble，`wobble` 的 waveScale 缩短波长适配小尺寸）。翻转只镜像坐标，文字字形不镜像。
- **颜色**：墨色 `--tau-ink-1`；纸色填充（遮挡画板、气泡）取 `--tau-bg-surface`；着色为主色 / 标签色与纸色 `color-mix`（不透明），多人按序号轮换。全部是主题变量，深浅主题无需第二套素材。
- **入口**：工具栏「人物」（`Toolbar/Stickman`，分类 + 姿态图块，单击画布放置，自然尺寸居中）；属性条换姿态（保持缩放比例、底边中点不动）/ 形体 / 着色 / 水平翻转 / 笔触。形体与着色记在 localStorage（`StickmanUtil`），新建沿用。

---

## 六、交互与变换

### 6.1 选区与删除（交互内核 + tau.interaction）

- 点选/框选/拖拽手势由交互内核 `interactions/states/SelectingState` 处理；移动时框选匹配 `board.isElementSelected`；抬起时处理多选/单选并清空参考线。
- 全选（`tau.selection.select-all`，mod+a）与删除（`tau.selection.delete`，delete/backspace）是 `tau.interaction` 扩展的命令 + 快捷键（原 SelectPlugin 已删除）；演示态与编辑态由快捷键仲裁统一让位（见 4.5）。
- 选区更新通过 `SelectTransforms.updateSelectArea` 触发 `set_selection` Operation。

### 6.2 移动与吸附（交互内核 DraggingState）

- 锁定：画布上的锁定判断用 `isLockedOnBoard`（导图节点跟随所在导图的中心主题）。`SelectingState` 按下处最上层是锁定元素时按空白处开始框选，没移动就松手才选中它；框选结果去掉锁定元素。`DraggingState` 的移动集合去掉锁定元素，`KeyboardMoveState` 同样跳过。Board 渲染每个元素时提供 `ElementLockedContext`，`ResizeCircle` 据此不画缩放手柄；形状、文本与导图节点的文字编辑入口检查锁定；`MindPlugin.claimPointerGesture` 对锁定的导图不开启拖拽，导图键盘只保留无修饰的方向键。
- Alt 拖出副本：按下时按着 Alt 的拖动照常预览原元素，松手时先回退预览（值模式手动写回原位置，文档模式由取消手势回退），再以落点位移与容器位置执行 `tau.clipboard.duplicate`（载荷 `{ elementIds, offset, destinations }`）；容器收纳与复制同一步撤销。文档模式的创建副本是异步导入，不能在拖动中途生成。
- 进入组：`Board.enteredGroupId` 是本机状态，不进文档与历史。画布容器在捕获阶段把双击交给 `Board.enterGroupAt`：命中组内元素且未进入该组时进入并只选中它，元素自己的双击（编辑文字、展开文档）要等进入后再双击。`expandSelectionByGroup` 对已进入的组不扩展；`SelectingState` 点到组外时退出，`Esc` 退出并选回整组；`GroupSelectionBounds` 进入期间画出组范围。
- 临时抓手：`Board.onKeyDown` 在扩展快捷键与交互内核都不处理空格时，记下当前工具与参数并切到 `tau.hand`；`onKeyUp` 与窗口失焦时切回（期间工具被别处改掉则不切回）。
- 等距测距线（`ReferenceLines` 的 `GapGuide`）在线旁标出间距，按缩放换算字号。

### 6.2 移动与吸附（能力系统 + SnapManager）

- 判断命中元素并决定是否移动选中集（Frame 子元素容器移动时跳过避免双移；整体回放到全部运动元素含箭头；拖动中按住 ⌘ / Ctrl 跳过吸附；结束 board.snap.end()）。
- 副本收纳通过容器的纯 `layoutChildren` 与 `releaseChild` 能力计算排版和独立编辑属性，再与插入同批提交；文档导入把容器归属并入同一模型事务。
- **能力声明**：插件通过 `getCapabilities` 返回 `IElementCapabilities`，`CapabilityService` 查询：
  - `shouldParticipateInRefLines`：是否参与参考线显示/吸附。
  - `shouldElementSnap` & `getSnapCapability(type)`：吸附行为，支持 `SnapBehavior.RootOnly`（如 mind-node root）。
  - `shouldMoveWithChildren`：容器移动时是否携带子元素（Frame）。
- **吸附流程**：纯几何在 `utils/snap/SnapGeometry.ts`，会话在 `utils/snap/SnapManager.ts`（`board.snap`）。
  - 移动：DraggingState / Mind 根拖拽把运动包围盒（多选取并集）交给 `board.snap.move`，得到一次 `dx/dy` 后整体回放到全部运动元素。
  - 缩放：`board.snap.resize` 只吸附正在拖动的边；等比缩放只吸附主轴、另一维按比例回算；`axes` 可限定轴（固定高度元素只吸 x）。
  - 吸附点：x 取左/中/右，y 取上/中/下；每轴只取最近的偏移，阈值 `SNAP_THRESHOLD_PX / zoom`（8 屏幕像素）。
  - 等距（仅移动）：`SnapGaps` 先在候选中求相邻间距（每个候选只与该轴正方向、垂直方向有重叠的最近邻配对，按候选快照缓存）；运动包围盒可居中于间距内、或接在一对元素前/后复制间距。与对齐偏移一起比较取最近，相同时对齐优先。测距线只画吸附后真正等长的间距，并沿等长且首尾相连的间距扩展整条序列。
  - 参考线：只画吸附后真正重合的坐标，同坐标合并为一条线，跨度覆盖所有对齐点；`ReferenceLines` 直接订阅 `board.snap`。
  - 候选：首次调用时拍快照——视口内、参与参考线、排除运动元素及其子孙；视口变化时重拍。
  - 网格：网格可见时（`board.snap.setGridSize`）改为对网格取整，不画参考线，与对象吸附二选一。
  - 生命周期：交互结束调用 `board.snap.end()`；另有窗口级 pointerup/pointercancel/blur 兜底清空，参考线不会残留。
- **按键控制**：拖动中按 ⌘ / Ctrl 关闭吸附，缩放时按 Alt 关闭吸附。

---

### 6.3 缩放与视口（ViewPortPlugin + hooks）

- 创建工具待用时仍允许滚动平移与 Ctrl 缩放；仅实际创建手势进行中或演示模式下暂停视口滚轮操作。文本工具待用时空白画布显示文本光标，不代表正文或浮层覆盖。
- 鼠标滚轮缩放（阻止默认滚动）；按钮与快捷键缩放走 `tau.viewport.zoom-in/out` 等命令（tau.interaction 扩展，见 4.5），`ViewPortTransforms.fitAllElements` 计算包围盒并留白 `FIT_VIEW_PADDING`。
- 普通滚动由画布容器捕获阶段按起点锁定归属：从画布开始，途中经过正文仍平移；从正文开始，途中离开仍滚动原正文，顶部、底部、横向或无溢出也不切给画布。实际正文 DOM 在挂载时登记、重建或卸载时注销；起始节点失效即解除归属。`wheel` 无标准结束事件，以超过 200ms 无新事件划分下一轮，惯性事件持续刷新归属；Ctrl 滚轮解除普通手势归属并交给画布缩放。宿主浮层保持独立滚动，正文的 overscroll-contain 阻止原生滚动链扩散。画布平移累加每次滚动的屏幕像素位移，按当前缩放比例换算为画布坐标，100ms 限频仅用于固定步长缩放。
- `useViewPortControls` 提供 `handleZoomIn/Out/To` 与 `handleFitElements`，入口组件暴露 `fitAllElements` ref。

### 6.4 复制/粘贴/拖拽

- Copy/Cut/Paste 通过 `CopyPastePlugin`，监听按实例根节点仲裁；粘贴时克隆选中元素并偏移。菜单粘贴读取剪贴板 MIME 数据并进入同一 ingest 链，保留白板结构和媒体。创建副本独立平移子树，复制内部连线并重绑端点，排除外连线，副本不锁定；连续复制按源与副本的包围盒位移排列，不复制演示序列。复制时 `application/json` 总是白板 JSON，`text/plain` 先取元素类型的 `clipboard.copyText`，没有时也写白板 JSON。粘贴时只选中一个元素且不在编辑文字，先交给该类型的 `clipboard.pasteInto`，未处理再走白板 JSON 与文本框粘贴。
- `FileDragDropPlugin` 处理外部文件（图片/视频/音频/白板）拖拽导入，调用对应插件插入。

### 6.5 编辑与富文本

- RichText/MindNode 等插件在进入编辑态时会把元素 id 写入 `board.isEditingElements`，删除/移动等操作会被阻止。
- 属性面板 `AttributeSetter` 通过上下文读取选中元素并更新其属性。

### 6.5a 画布内查找

`createBoardFindSource` 将元素能力适配为宿主查找源。元素的 `search.getSearchText` 只提供文本事实，`search.reveal` 是返回展开后容器的纯函数；内核统一匹配、空间排序、显形、镜头和高亮。可编辑画布提交展开变化，只读画布使用实例内视图投影，原文档、协作与撤销历史保持不变，关闭查找后目标仍可见。

富文本经 `IWhiteboardRichText` 提取，文本字段沿用 `ContentMetricRule`，行内与块级边界读取当前 EditorKit 从节点声明装配的 `elementKinds`。宿主提供关联正文的最新快照与变更订阅，核心不加载编辑器或导出实现。命中保留文本段身份和字符偏移，只有能明确映射的 DOM 文本才创建字级高亮，其余使用元素外框。定位保持可读缩放，镜头完成与异步正文挂载后补齐框内滚动；取消定位会释放 DOM 观察。

### 6.5b 连接点归属仲裁

（`utils/ConnectPointOwner.ts`，store 经 `BoardStateContext.connectPointOwnerStore` 下发）：同一时刻只有一个元素显示悬停连接点、只有一个元素成为拖动箭头的落点目标（选中元素的连接点常显，不受仲裁）。

- 各元素经 `useDropArrow` 把包围盒注册为候选（悬停与落点共用）；规则：指针在元素内部优先于只落在外扩感应区；同为内部取面积最小（嵌套落到最内层），同为外部取距离最近。
- 悬停：指针变化时统一选出 owner，感应半径 `ARROW_CONNECT_PROXIMITY_RADIUS`；指针停在连接点上或从连接点拖出箭头时锁定 owner；owner 变为空时延迟 `ARROW_CONNECT_PROXIMITY_HIDE_DELAY` 清空，切换到其他元素则立即生效。
- 落点：`arrow:update` 时各元素调用 `resolveAt(currentPoint, ARROW_DROP_PROXIMITY_RADIUS)`（同一点结果缓存共享），只有归属元素显示落点并上报 closing。
- 从连接点拖出的箭头复用 `board.creationPreview`，不插入画布或文档；松手冲刷末位置后一次提交，取消或卸载清除预览。文档卡拖到空白处时保留预览供检索接手，释放句柄只清除对应预览。
- `useDropArrow(element, { container: true })`（Frame）：内部空白不参与，只在距边框 ≤ 感应半径时命中，且不提供 `center` 连接点（悬停与落点都不提供；已有的中心连接箭头不受影响）。

---

### 6.6 创建手势（元素 create 声明 + 交互内核 CreatingState）

- 创建方式由元素定义的 `create` 声明（`gesture: "click" | "drag" | 自定义手势`，附 constrain/defaultSize/minSize/build/after/stay/cursor/hint）；状态机、Shift/Alt 约束、预览与提交统一由交互内核的 `CreatingState` 驱动，插件不再各自监听指针。
- 创建预览走 `board.creationPreview`（`internal:creation-preview-change` 事件），不进入 children、快照、onChange 与历史；取消时播放 120ms 退场。
- 工具经 `api.setActiveTool(id, options)` 激活（参数即 `activeToolOptions`），未注册 id 抛错，只读画布忽略非 select 设置；订阅切换用 `onActiveToolChange`。
- Esc 依次取消进行中的创建手势、再退回选择工具；创建后默认选中并回到 `tau.select`（画笔与文本 stay 保持；框架/分栏松手时收纳候选）。
- `board.isCreating()` 判定创建工具。指针和文本模式通过 `allowsElementInteraction` 允许操作已有元素；文本模式只在空白处创建。抓手优先接管画布表面的主键平移。

---

### Board.apply 六步详解

1. **文档与预览边界**：有文档绑定时先交给绑定提交；本机路径在已有预览回退后，从当前节点重取旧属性。
2. **纯操作执行**：`BoardOperations.applyOperations` 预处理并执行操作，返回 `data`、`metadata` 和 `executedOps`，失败不发布候选。
3. **载荷校验**：扩展验证变更元素；无实际变化直接返回，历史重放复用已校验的数据。
4. **派生几何与状态发布**：本机顶层箭头按新树批量投影端点，事件里的变化与插入元素同步使用投影后的值；重绑选区引用后以不可变树更新状态与快照。
5. **历史记录**：`updateHistory=true` 时保存 `executedOps`；相同显式组归并，无显式组时一秒内归并，最多保留 100 条。箭头派生端点随重放重新计算，不单独入栈。
6. **事件广播**：新快照发布后通知 `value:change`、`viewport:change`、`selection:change`、`sketch:change`、`element:change`、`element:insert`、`element:remove` 和 `change`；观察者失败不截断已完成的提交。

---

## 七、历史、撤销与资源管理

- **历史记录**：`Board.apply` 在非只读且有变更时记录 `undos`，1 秒内操作归并到同一 entry，最多 100 条；`redo` 栈在新操作后清空。撤销/重做命令（`tau.history.undo/redo`，mod+z / mod+shift+z / mod+y）由 `tau.interaction` 扩展贡献（原 HistoryPlugin 已删除），编辑态让位给正文编辑器（见 4.5）。
- **Operation 预处理**：`BoardOperations.preprocessOperations` 进行过滤/排序/深拷贝并标记 normalized；执行后返回 `metadata`。
- **正文与资源**：正文与媒体的宿主能力经服务注册表注入——宿主用 `createServiceRegistry`（`@tau/shared/service-registry`，`@tau/whiteboard/extensions` 重导出）注册 `IWhiteboardRichText`、`IResourceService`、`IMediaInfoService`、`IDownloadService` 等服务并经 `services` prop 传入；内置扩展 optional 声明，缺失时回退嵌入式或浏览器实现。引擎不访问主库或应用 store；导出截图实现仍为扩展工厂参数。

---

## 八、演示模式

- `PresentationManager` 管理 `sequences`（帧序列）。入口订阅 `presentationModeChange` 等事件。
- 进入演示模式后，`Whiteboard.tsx` 中的 `filteredChildren` 仅保留当前帧包含的元素（递归过滤保留父链）。
- `PresentationCreator/PresentationMode/StatusBar` 提供创建、播放、删除帧的 UI；右键菜单由 `PresentationPlugin` 提供。
- 当前帧索引、序列 id 通过 `useSyncExternalStore` 订阅，切换时重新过滤元素。

---

## 九、对外 API 与上下文

### 9.1 Whiteboard Props

- `initData`：`BoardElement[]`，可带 `presentationSequences`。
- `initViewPort` / `initSelection` / `initPresentationSequences`：初始视口与选区/帧。
- `readonly`：只读模式（禁止写操作）。
- `version`：文档版本（当前为 `WHITEBOARD_DOCUMENT_VERSION = 2`）；高于当前支持时画布强制只读且不回调 onChange（`readonlyReason = "document-too-new"`），保存快照永远写当前版本。
- `initSketch`：页级画风，缺省普通。
- `onChange`：`{ children, viewPort, selection, presentationSequences, sketch }`。
- `extensions`：显式稳定的扩展集合，提供元素、命令、工具、属性面板、导入和界面层；旧的全局宿主服务/业务插槽集合不再恢复（改为下列 services 注册表，D-134）。
- `services`：宿主服务注册表，扩展经 requires/optional 声明后从扩展 api 获取；缺省为空注册表（声明了 requires 的扩展会被拒绝装配）。
- `outline`：画布左侧停靠栏的受控开关、宽度与实际占宽回调。默认显示元素树，宿主可经 `panel` 提供当前面板的名称和内容，共用同一个拖宽边缘。未提供受控值时宽度由实例保存。
- `className/style`：容器样式。

### 9.2 Ref 能力

`WhiteboardRef`（forwardRef 暴露）：

- `fitAllElements(padding = FIT_VIEW_PADDING, animate = true)`
- `getElements(): BoardElement[]`

### 9.3 Context

- 包外 useBoard/useWhiteboardAPI 返回受控接口，useSelection/useViewPort 返回不可写快照。受控接口提供 activeTool 相关（`activeTool`/`activeToolOptions`/`setActiveTool`/`onActiveToolChange`）、坐标转换（`screenToCanvas`/`canvasToScreen`）与容器能力查询（`canContain`）。包内 BoardContext 保留内核实例，SelectionContext/ViewPortContext 传递状态，BoardStateContext 提供运动状态与简化阈值，ArrowMoveContext 标识箭头移动中；这些私有上下文不直接公开。

---

## 十、扩展指南

### 10.1 新增元素插件

1. 用 defineWhiteboardExtension 声明带命名空间的 id，在 create(api) 内创建实例私有状态。
2. 在 elements 中声明元素 type、渲染组件与几何行为；一个扩展可以贡献多个类型。
3. 工具与菜单引用 commands 中的命令 ID，属性编辑器放 inspectors，浮层放 layers；渲染器不获取 Board 内核实例。
4. 宿主能力经扩展 `requires` / `optional` 声明的服务标识获取（`api.getService` / `api.tryGetService`，D-134）；选择器弹窗、媒体动作白名单、图片组件等纯 UI 配置仍可为工厂参数。操作经 API 提交，不改写只读快照。
5. 在宿主 extensions 集合中显式组合扩展，不修改 Whiteboard 入口或固定类型登记表。
6. 正文与资源宿主服务在扩展内经 tryGetService 获取并显式降级（缺失隐藏入口或回退内置实现）；异步写入前用 API.captureSubmission 固定有效期，提交前再验证。

### 10.2 新增右键菜单项

1. 在插件实现 `getContextMenu`，返回 `priority` 有序列表；使用 `ContextMenuContext` 获取命中元素与 board。
2. `onSelect` 中执行 `board.apply` 或发事件打开弹窗。
3. 如果需要二级菜单，填充 `children`。

### 10.3 扩展演示/视口能力

1. 扩展 `PresentationManager`（如动画/自动播放），需订阅/广播事件与 `change`。
2. 视口相关新增变换可添加到 `ViewPortTransforms` 并在 `ViewPortPlugin`/`useViewPortControls` 暴露。

---

## 十一、常见问题与调试建议

- **元素无法选中/吸附异常**：检查插件 `isHit/getBounds/getCapabilities` 是否实现；能力声明中 `shouldParticipateInRefLines/shouldElementSnap` 是否关闭。
- **参考线异常**：吸附逻辑集中在 `utils/snap`，可直接用单测复现；结束时机统一为 `board.snap.end()` + 窗口级兜底。
- **删除不生效**：确认不在演示模式/创建序列/编辑态 (`board.isEditingElements` 非空)。
- **历史记录缺失或过多**：`Board.apply` 仅在 `metadata.hasChanges` 时记录；必要时调整 1 秒归并逻辑或 100 条上限。
- **演示模式看不到元素**：检查帧数据 `currentSequence.frames[currentFrameIndex]` 是否包含目标元素 id；过滤逻辑在 `filteredChildren`（`index.tsx:711` 附近的 useMemo）。
- **资源未回收/上传未统计**：确保插件在 Operation 元数据中填充资源信息并设置 `resourceSource`。
- **性能问题**：开启 `simplifiedRenderZoomThreshold` 降级、检查重渲染点（`useThrottleFn` 的节流时间可调）。
- **只读模式仍可操作**：Board 事件入口在只读时直接返回，确保从入口层透传的 `readonly` 正确。

---

## 附录：核心文件索引

| 文件                                                        | 说明                                                                                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/whiteboard/src/index.tsx`                         | 入口组件，创建 Board、注册插件、绑定事件、渲染 UI                                                                                                                                                       |
| `packages/whiteboard/src/Board.tsx`                         | 核心引擎，插件分发、apply/历史、参考线、渲染入口                                                                                                                                                        |
| `packages/whiteboard/src/document-version.ts`               | 白板文档版本常量与归一/支持判断                                                                                                                                                                         |
| `packages/whiteboard/src/extensions/*`                      | 扩展声明（api）、运行时装配与冲突降级（runtime）、服务作用域与声明过滤（scope）、事件分层与快捷键仲裁（events / hotkeys / interactionCommands）、元素版本识别（elementVersion）、写入校验（validation） |
| `packages/whiteboard/src/types/*.ts`                        | 数据模型、Operation、能力声明、演示类型                                                                                                                                                                 |
| `packages/whiteboard/src/plugins/*`                         | 内置插件实现（视口、移动、复制、几何/媒体/导图/Frame/Webview/Whiteboard 等）                                                                                                                            |
| `packages/whiteboard/src/utils/BoardOperations.ts`          | Operation 预处理与纯函数执行，元数据收集                                                                                                                                                                |
| `packages/whiteboard/src/utils/snap/`                       | 吸附纯几何（SnapGeometry）、等距（SnapGaps）与吸附会话（SnapManager）                                                                                                                                   |
| `packages/whiteboard/src/utils/PresentationManager.ts`      | 演示模式序列管理                                                                                                                                                                                        |
| `packages/whiteboard/src/transforms/*`                      | 选区与视口变换工具                                                                                                                                                                                      |
| `packages/whiteboard/src/components/BoardContent/index.tsx` | SVG 渲染容器，过滤视口内元素                                                                                                                                                                            |
| `packages/whiteboard/src/components/ContextMenuLayer`       | 右键菜单聚合与渲染                                                                                                                                                                                      |
| `packages/whiteboard/src/components/*`                      | 各元素视图、工具栏、侧边栏、状态栏、资源选择器                                                                                                                                                          |

## 交互内核遗留注记

- `ArrowPlugin.onDblClick` 仍有 `return false`（双击进入描述编辑的抢占），属双击槽位，待后续切片收编
- 容器 onChildInserted/onChildRemoved 仍为交互期协议（由拖拽内核 DraggingState 与侧边栏树拖放在提交时调用）；
  若未来需要 undo/redo 也触发容器联动（如 Frame 边界收缩），再引入
  Board.apply 的 afterChange 数据钩子并做双轨合并
- MindDragOverlay 仍通过 `board.getPlugin("mind-node")` 拿插件实例当 store 订阅（绕过抽象，阶段 B/C 处理）
