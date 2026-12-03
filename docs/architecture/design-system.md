# UI 设计系统

本篇记录主题、样式和公共组件的跨包职责。视觉偏好见 [个人偏好](/docs/preferences.md#设计语言)，页面与组件的开发步骤见 [桌面页面与 UI 开发](/docs/guides/dev-desktop-ui.md)。

## 职责与依赖

| 位置          | 职责                                                        | 边界                                      |
| ------------- | ----------------------------------------------------------- | ----------------------------------------- |
| `@tau/themes` | token 契约、主题族、偏好解析、首帧脚本、DOM 与 React 运行时 | 不依赖业务模块；纯数据入口可在 Node 使用  |
| `@tau/ui`     | 公共组件、浮层定位与关闭、Portal、焦点与滚动行为            | 不依赖桌面 Page、移动 router 或业务数据   |
| 应用宿主      | 壳层布局、主题初始化、语言和平台服务接线                    | 使用公共主题与组件，端差异由宿主承载      |
| 业务域        | 页面、业务组件和交互状态                                    | 通过公共入口消费主题与 UI，不另建主题体系 |

入口和 API 分别以 [主题包](/packages/themes/README.md)与 [UI 包](/packages/ui/README.md)为准；编辑器的装配边界见 [编辑器架构](/packages/editor/docs/architecture.md)。

## Token 契约

`packages/themes/src/tokenContract.ts` 是颜色语义词汇与类型的事实源。主题通过 `defineTheme` 声明一个主题族，每个主题族同时提供 `light`、`dark` 两套 palette 和完整 `SemanticTokens`。色板到语义色的派生在主题映射函数中完成，业务组件不读取 palette。

主题族和明暗偏好相互独立：`theme` 为主题族 key，`appearance` 为 `light | dark | system`，`mode` 为解析系统偏好后的生效明暗。主题文件由 `packages/themes/src/register.ts` 导入注册；注册表在开发环境允许 HMR 覆盖并警告，生产环境拒绝同 key 冲突。

颜色数据位于 `tokens.css` 的 `[data-theme][data-mode]` 块，尺度位于根变量；`tailwind.css` 使用 `@theme inline` 将变量映射为语义工具类。主题声明与 CSS 数据块共同维护，由 `theme-parity.test.ts` 对账。完整词汇和具体取值直接查契约与 CSS，不在文档复制。

组件消费 `--tau-*` 或对应语义类；编辑器在自己的作用域中使用 `--ed-*` 桥接。组件私有变量不扩展公共 token 词汇。

## 主题运行时

`@tau/themes/react` 的 `createThemeRuntime` 提供可隔离的 store、存储、DOM 根和系统媒体查询。宿主显式初始化并在退出时清理；导入包不启动 DOM 监听或读写用户偏好。

构建入口注入 `createThemeBootstrapScript()`，与运行时共用主题清单和偏好解析，保证首帧与应用接管后使用相同主题。DOM 应用统一写入 `data-theme`、`data-mode`、深色类与 `color-scheme`，业务不自行维护这些属性。

局部舞台可固定明暗，主题族仍由运行时提供。插件和局部 Portal 继承所属宿主的主题作用域；发布站使用自己的主题时，通过完整 token 桥接和覆盖测试接入，不加载会覆盖站点变量的主题数据块。

## 组件与样式边界

公共原语和纯视觉模式位于 `packages/ui`；单域业务件归功能域，跨域业务件归应用共享组件。组件、hooks 与 `cn` 经 `@tau/ui` 根入口使用，主题经 `@tau/themes` 对应入口使用。

图表经 `@tau/ui/charts` 独立入口使用，插件作者 SDK 与各内容宿主提供相同子入口。ECharts 运行时仅在画布挂载后加载，纯 SVG 消费者与无界面模块求值不启动图表实例；公共 API 见 [UI 包](/packages/ui/README.md#图表)。

Tailwind 工具类是组件样式载体。根 reset、动画、主题数据块和工具类不能表达的复杂伪元素或全局状态使用手写 CSS。需要让调用方覆盖默认类时使用 `cn()`；自定义尺度与类合并规则需要保持一致。

颜色、字体、字号、圆角和动效的取值由主题包维护。字体设置、正文留白和局部编辑器主题由宿主桥接，见 [Page 协议](./desktop/page-protocol.md)。公共组件的焦点、关闭与 Portal 契约见 [桌面交互](./desktop/ui-interaction.md#浮层与焦点)。

## 可访问性与一致性

主题对账覆盖每个主题族的两种明暗：主文字对页面和表面不低于 7:1，次要文字及强调文字不低于 4.5:1；强调实底上的反色文字、凹陷底上的正文及侧栏背景同样纳入检查。组合与阈值以 `theme-parity.test.ts` 为准。

交互组件保留可见焦点、语义名称和键盘路径；动效尊重减少动态效果偏好。主题切换改变显示，不重建页面或编辑会话，不改变用户数据。
