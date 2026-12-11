# Page 协议与服务层

页面 `label` 接受字面字符串或应用词典 `appMessages` 的可序列化消息引用；栈机保留描述，标题栏使用应用词典在展示边界解析。页面正文继续使用所属功能词典，见 [国际化](/docs/architecture/i18n.md)。

> 声明式页面、导航与服务接线、文档会话和宿主边界。开发步骤见 [桌面页面与 UI 开发](/docs/guides/dev-desktop-ui.md)。

## Page 导航入口与服务层接线

- 已迁移功能禁止再调用 `useTabStore` 或 `utils/navigation`。组件使用 `usePage().navigator`；共享编辑器入口与非 React 服务使用 `services/page-navigation.ts` 的 `openPage`，由 AppShell 内的 `PageNavigationBridge` 注入真实 navigator 和当前栈，卸载／切库时注销，不创建旧 Tab 兼容层。未就绪、目标未注册／仍为占位、参数无效时明确报错。
- “新 Tab 打开”入口现为“在应用内打开”，不再尝试旧分栏。网页由 `features/web` 的 `webview` 页面承载（按 URL 去重）；内嵌白板由 `features/whiteboards` 的 `whiteboard-content` 页面承载（按内容 ID 去重，返回由 Page 栈负责）。白板数据使用 react-query，托管内容通过文档会话与耐久日志保存，离页冲刷未确认增量，切库拒绝旧写入；旧快照不执行防抖写回。
- 正文内容链接和项目文档列表共用 `services/open-content.ts`：卡片、文章、项目文档进入对应 Page；多项目共享文档优先保留当前所属项目。异步查找期间切库则取消打开，不跳空占位页。
- 音视频笔记以 `video-note-item` / `audio-note-item` 与笔记条目 ID 定位：当前项目页已打开同一条媒体时就地切换笔记，否则进入独立媒体详情页。`noteItemRequestId` 区分重复的定位请求，先选中笔记，再于正文就绪后应用 `at`；新请求或离开发起页面会使在途查找失效，过期建议不再更新焦点。
- MCP 页面查询以真实 Page 栈为源，现有内容序列化器只用于取正文，不读取旧 panes。编辑目标以显式 contentId 或当前 Page 为准，不再回退到后台旧编辑会话。工具协议名称暂保留，响应中的页面类型为 Page key；不提供正文的页面返回明确说明。创建内容后的响应使用 `activatedPage`；若内容已落库但页面打开失败，保留创建成功结果并单独返回 `navigationError`，避免调用方重试造成重复创建。
- 结构化分析通过 `sql_query` 只读工具执行，当前主库表结构由内置 `database-schema` Skill（`/packages/ai/src/skills/internal/database-schema.md`，桌面与移动共用）描述，事实来源为 `packages/db-schema/schema/main.sql`，表结构变化时须同步更新该 Skill。工具只允许单条 SELECT/WITH/EXPLAIN 和受限结构探查 PRAGMA，默认限制返回行数、响应大小与执行时间。任务交互例外：`query_todos` 统一查询独立、周期和正文待办，`query_calendar_events` 查询日程及周期投影，结果带身份、版本和专用卡片；复杂聚合继续使用 SQL。正文 Markdown、编辑快照、语义索引、PDF/视频检索和 Page 上下文继续使用专用工具；不提供通用 SQL 写入。
- 知识库搜索结果卡片（KnowledgeSearchRenderer）的预览消费工具输出快照做纯渲染，不按 contentId 回源拉实时内容——搜索后内容被编辑时预览不更新；点进详情弹窗才按需取实时内容。
- AI RPC 服务随 PageNavigationBridge 启停。桌面与扩展统一使用 `content.open` 打开卡片／文章／项目引用（type/id），不注册旧 `tab.open`；块预览只走 `block.preview.open`，进入 `features/previews` 的 `block-preview` 页面。尚无承载的类型（如日记）返回明确错误，不伪报打开成功。

## 页面展示与阅读位置恢复

`PageProvider` 在离开守卫通过、实际提交导航前调用当前实例注册的 `registerPageCapture`。`PageHost` 用 `PageViewport` 为后退栈和前进缓冲中的每个实例保存阅读位置，参数改变时清除旧定位意图，条目离开两个栈后释放记录。切库仍由壳层整体重建隔离。

文章、卡片与项目正文通过 `useContentViewport` 注册真实滚动容器，保存可见顶层正文块的身份与相对偏移，并以像素滚动值回退。后台目标页和加载期间的归零不覆盖原位置；原始 `at` 跳转锚点不覆盖已经保存的阅读位置，显式改变页面参数时重新定位。

返回有保存位置的文档页时，目标 Activity 先激活以恢复订阅，包装保持不可见并禁用交互；当前展示页按离开前的尺寸保留，准备期间同样禁止交互。`data-page-preparing` 表示准备目标，`data-page-active` 只标记实际展示页，导航状态仍以栈顶为准。当前文档订阅、编辑器和正文 DOM 均就绪、字体可用且阅读位置恢复后，才一次交接展示。正文块删除或折叠时回退到合法像素位置，恢复完成后不继续追踪或拉回用户滚动。

`ContentEditor.onReady` 只报告当前有效订阅，不能用旧绑定或 `onInit` 代替就绪；正文 hook 还会等待 Slate 模型对应的 DOM 提交。订阅延迟时保留原画面，正文或元数据加载失败时解除准备并展示错误，可通过原页面错误边界重试。新导航优先，已取消的字体等待和异步读取不得调整新页面。会话仍按原规则冲刷、注销和释放。

正文恢复需要异步准备时跳过本次形变，原生转场不等待准备结束。准备期间壳层的侧栏和辅助栏宽度直接到目标值，定位不依赖固定延时或暂停中的动画帧；不支持原生转场或减少动态效果时，也由同一展示交接保证首帧保位。

## DeepLink 唤起

桌面安装包在 `electron-builder.yml` 声明 `tau` 协议供 macOS 生成 Info.plist；Windows 的 `build/installer.nsh` 在安装时写入协议关联，命令行以 `--` 隔开 URL，未手动运行应用也能唤起。主进程通过 `setAsDefaultProtocolClient` 注册当前用户关联；卸载仅清理仍指向本安装目录的记录。开发态携带 Electron 可执行文件与应用入口参数，macOS 的系统关联仍需要应用包的 Info.plist 声明。

`services/deep-link.ts` 只接受 `tau://browser-companion`（可带末尾 `/`），拒绝凭据、端口、其他路径、查询参数和片段。主入口在 ready 前监听 macOS `open-url`，Windows 从初始 argv 与 `second-instance` 获取协议请求；窗口管理器就绪前暂存显示主窗口的意图，读取后台启动偏好期间到达的请求也不会丢失。有效请求创建或前置已有主窗口，优先于登录时隐藏启动；普通 Dock 激活、文件关联与托盘入口继续沿原窗口协议运行。

DeepLink 不授予权限或转发业务命令，浏览器连接继续经过既有的 Origin、token 和一次性校验码授权。插件侧的启动等待与失败提示见[浏览器伴读](/docs/architecture/browser-companion.md#唤起与启动等待)。

## 页面身份与数据

页面通过 `definePage` 声明身份、参数与组件，文件由 glob 收集。`single` 页面复用实例，参数身份页面按声明的 getId 去重；重复 push 的参数更新、前进缓冲复活和参数省略语义由栈机统一处理，调用方不自行判断页面是否激活。

实例通过 `usePageParams` 读取自己的参数，保活页面不读取全局栈顶参数。服务端数据归功能域 queries，查询键包含资料库身份；输入、筛选、作答会话与计时镜像分别管理，不将它们视为可任意删除的查询缓存。

Page 元数据和组件注册表分离，导航核心保持纯函数；重复注册在开发环境警告并覆盖，在生产环境拒绝冲突。页面经 Activity 保活，隐藏期间 effect 停驻；最终释放与隐藏清理按所属资源协议区分。

新增页面和数据接线步骤见 [桌面页面与 UI 开发](/docs/guides/dev-desktop-ui.md#新增页面)，移动端独立协议见 [移动架构](/docs/architecture/mobile.md)。两端共享声明式与纯核心的分层方式，具体导航与宿主能力各自实现。

## 主题与字体

主题族、明暗、首帧与局部作用域统一由 [设计系统](/docs/architecture/design-system.md)承载。AppShell 初始化公共主题运行时并释放监听；业务不自行操作全局主题属性。编辑器使用 `EditorThemeOverride` 和 ThemeService 接入局部明暗，演示等 Portal 内容继承所在舞台的作用域。

应用设置通过 `useSyncFont` 与 `useSyncPageMargin` 将字体、字号和正文留白映射为根变量，内容宿主保留正文自己的排版尺度；变量与派生方式以对应 hook 和 `utils/pageMargin.ts` 为准。运行时可覆盖的尺度通过变量桥接进入 Tailwind，不把动态值编译成不可覆盖的字面值。

## 编辑器与正文视图

内核、扩展、EditorKit 与宿主服务的分层以 [编辑器架构](/packages/editor/docs/architecture.md)为准。宿主显式装配场景扩展并加载样式，插件节点不回灌到内核默认数组。跨端资源、网络等能力经宿主服务注入，业务不依赖编辑器内部渲染器。

`ContentEditor` 只承载有身份的实时文档，正文更新由文档绑定接管；静态列表摘要使用 `ContentPreivew`，不创建编辑器或读取引用全文。表单重建使用新会话身份，不按数组下标复用旧编辑状态。整篇替换携带当前修订，在原 Y.Doc 上原子提交；跨文档复制经节点转换，不复制原生 Yjs 结构身份。

异步写入使用 `/api` 的 `capture*Submission` 守卫，提交回调同步执行。只读、Activity 隐藏、卸载、换源或整篇重设会永久废弃旧操作；恢复可编辑不会复活旧请求。上传忙态归实例运行时，不为清理状态写入只读文档。

### Markdown 文件会话

Markdown 文件使用 `editor-collab/local` 的本地 Y.Doc，会话负责磁盘冲突、源码草稿与富文本转换。保存先冲刷待提交输入，再读取当前文本快照；局部变化复用未变块的投影与纯 codec 缓存，脚注、未知插件和快照变化保留完整转换语义。导出需要可修改数据时读取独立副本。

源码视图首次使用时创建，此后保持同一实例；切换视图先结算输入，并映射源码位置、模型位置和浏览器选区。外部版本替换废弃旧草稿，迟到读取不回写已关闭视图。连接所需的空文本落点仅准备编辑器投影，不改变 Y.Doc 或用户历史。

长文的视口挂载只裁剪展示，不裁剪完整 Slate/Y.Doc 会话。选区端点、聚焦控件及定位目标优先挂载；跨占位复制使用完整模型选区。辅助支持启用时，同一会话挂载全文并恢复选区。查找查询完整模型，只在定位当前命中时保留目标块，不移动编辑选区。

正文大纲和字数由当前投影增量派生，布局变化不重挂正文或源码编辑器；位置恢复在用户主动滚动、输入或转移焦点时让位。具体接口见 [本地文档](/packages/editor-collab/README.md)与 [Markdown 处理器](/packages/markdown/README.md)。

### 跨端源码与编辑历史

源码编辑与预览归 `@tau/editor-source-view`；宿主通过交互服务选择桌面原位或触屏独立视图，不改变节点类型和正文身份。输入、提交守卫与返回仲裁沿用公共契约。

文章、卡片、项目及共享正文的编辑历史通过伴随面板展示，实时编辑器持续订阅当前文档。预览旧版和标记不替换活文档；恢复与撤销按当前权限和修订提交。持久化与历史协议以 [正文持久化](/docs/architecture/content-storage.md#正文编辑历史)为准。

## 组件归属

单域业务件归 `features/<域>/components`，跨域业务件归应用共享 components，纯视觉件归 `packages/ui`。页面框架和公共 UI 不引用业务域，功能域之间不互引 store。数据查询、内容会话与展示摘要保持独立的职责边界。
