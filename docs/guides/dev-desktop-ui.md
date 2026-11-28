# 桌面页面与 UI 开发

按本篇接入页面、公共组件和浮层。架构边界见 [Page 协议](/docs/architecture/desktop/page-protocol.md)、[桌面交互](/docs/architecture/desktop/ui-interaction.md)和[设计系统](/docs/architecture/design-system.md)。

## 新增页面

1. 参考 `apps/desktop/src/features/home/` 的 pages、views、queries、types 结构，在功能域内声明 `*.page.tsx`，使用现有参数 schema 与 `definePage`；页面由 glob 注册。
2. 按实例身份选择 match，页面内用 `usePageParams` 读取参数；不要读取全局栈顶参数来驱动保活中的实例。
3. 页面默认标题引用应用词典 `appMessages`，正文使用功能词典。侧栏入口在 `app/navigation.ts` 声明，设置分区在 `features/settings/sections.tsx` 声明。
4. 服务端数据接功能域 queries，查询键包含所属资料库和必要参数；输入、筛选与编辑会话保留各自状态。无数据源时展示真实空态，不生成示例记录。
5. 跨页面打开使用 navigator 或 `services/page-navigation.ts`；正文来源统一交给 `services/open-content.ts`。确认切库、停驻和迟到响应不会修改其他实例。

## 组件归属与样式

1. 先查 `@tau/ui`；单域业务件放功能域，跨域业务件放应用共享 components，纯视觉公共件放 `packages/ui`。
2. 从公共根入口导入组件、hooks 与 `cn`，不复制原语或深引包内文件。需要让调用方覆盖默认样式时用 `cn()` 合并，新增尺度词同步类合并规则。
3. 使用主题语义类和 tau 尺度。动态几何值可以用内联样式，颜色仍取 token；手写 CSS 按根规则的白名单使用。
4. 新增公共组件时补充桌面样板间的实际状态标本和 API。是否新增行为测试按根 [测试投入规则](/AGENTS.md)判断，不因新增组件而机械创建测试。
5. 新增主题按 [主题包说明](/packages/themes/README.md)同时维护声明、注册与 CSS 数据块，并执行主题对账；具体色值和尺度不复制到文档。

## 选择动作与反馈容器

- 普通动作使用 Button，纯图标动作使用 IconButton 并提供无障碍名称；表单提交明确使用 submit。异步按钮使用内建 loading 状态，避免重复拼装 Spinner 和禁用逻辑。
- 命令和选择使用 Menu；触发器优先使用原生 button，保证 ref 与事件透传。需要 type-ahead 时直接提供可见文本标签，不依赖解析自定义组件。
- 模态决策使用 Dialog，危险确认使用 ConfirmDialog；伴随浏览与编辑使用非模态 Drawer，锚定内容使用 Popover，非交互说明使用 Tooltip。
- 危险与取消动作按现有组件语义设置初始焦点；一次动作的主按钮遵循根规则与视觉偏好。

## 接入浮层

1. 使用组件已有的 open / onOpenChange 和内容保留能力；在退场结束回调清理草稿，避免关闭时正文提前消失。
2. Dialog 的初始焦点用 `data-autofocus` 声明；异步内容通过 `contentReady` 控制就绪，错误状态也要放行展示。
3. 内部菜单或选择器继承 `PortalScope`，不要为遮挡问题自行提高业务 z-index 或把所有内容直接挂到 body。
4. 非模态抽屉和页面级浮层接 `useOverlayDismiss`；设计系统内部的 Esc 沿焦点链处理，业务不重复注册全局按键。
5. 浮层暂停或隐藏时核对键盘、焦点、指针和窗口拖拽区域均已让位。嵌套浮层、输入法组合和快速关闭重开应遵循组件现有契约。
6. 自定义 Dialog header 时保留可访问标题和关闭入口；焦点圈闭、Portal 与退场仍由原容器负责。

## 滚动与正文布局

1. 为实际滚动容器设置 overflow，使用 `edge-fade-scroll`、`useEdgeFade(el)` 和可响应挂载的 ref 接线；公共滚动条委托由宿主初始化，不在每个组件重复安装。
2. 长内容放在容器自己的滚动正文区，固定操作区留在滚动区外。按相邻实现保留滚动条与圆角、内容的间隔，不复制页面专用宽度或负边距。
3. 正文布局复用共享的页面留白和 `ContentOutline`；让目录按可用空间自动常驻或收纳，不另设一套版心开关。
4. 标题栏拖拽区域内的按钮加 `app-region-no-drag`，隐藏整窗浮层时撤掉 `app-region-drag`。

## 接入共享元素形变

1. 给同一对象的卡片和目标纸面提供稳定 `data-morph-key`，使用领域的 morph key helper。
2. 调用 `morph({ from, update, to })`，update 只同步修改状态，to 返回已就绪目标。查找元素优先限制在活动页或指定容器。
3. 后退与前进交给 PageProvider；慢资源先按正常 Loading 和页面恢复协议处理，不在捕获阶段等待编辑器或网络。
4. 使用入场过渡的浮层识别根 `data-morph`，在捕获期间直接显示终态；不自行写持久化的 view-transition-name。

## 验证

按变更范围执行类型、静态检查和直接相关的现有行为测试。主题、导航或包边界变化时执行对应的对账与架构检查；构建与启动变化时按 [客户端构建与安装](./ops-client-build-install.md)核验。视觉验收由用户完成。
