# 桌面端总览

本篇说明主窗口组成、目录职责和跨包依赖。导航与文档会话见 [Page 协议](./page-protocol.md)，界面区域与退场仲裁见 [交互规范](./ui-interaction.md)。

## 结构现状

主窗口由 AppShell、PageProvider 和 Activity 保活视图组成。页面在 `features/**/pages/*.page.tsx` 声明，由 Vite glob 收集；侧栏与命令面板消费相同导航元数据。设置由壳层浮层承载，独立编辑、Markdown 文件和番茄等辅助窗口有各自宿主入口。

渲染入口先安装日志、性能观测、命令桥和全局样式，再显示启动界面并异步装配应用、编辑器与插件。扩展或插件失败通过启动错误界面呈现，不绕过准备阶段进入业务壳层。启动分层和生产检查见 [主进程](./main-process.md)。

设置初始化完成后才连接活动资料库。主窗口负责完整初始化和启动校验，辅助窗口通过设置快照与后续广播接入；快照不能覆盖已收到的新变更。开库失败保留明确错误与重试入口。

切库按资料库身份重建壳层与页面栈，连接代次、查询缓存和在途结果按原库隔离；旧连接回调不能清理或更新新库。跨窗口命令、维护与文档写入边界见 [数据基线](./data-baseline.md)。

## 目录结构与文件职责

| 位置                     | 职责                                                  |
| ------------------------ | ----------------------------------------------------- |
| `src/app/`               | 壳层、导航、设置与辅助栏装配、全局浮层                |
| `src/page/`              | 页面声明、参数、双注册表、纯函数栈机、Provider 与保活 |
| `src/features/`          | 各业务域的页面、视图、查询和会话状态                  |
| `src/components/`        | 应用内跨域业务共享组件                                |
| `src/services/`          | 导航、正文入口、运行时和宿主能力适配                  |
| `src/editor-extensions/` | 内容 kit 与宿主编辑器扩展                             |
| `src/pages.ts`           | 页面声明的 glob 收集入口                              |
| `src-electron/main/`     | 主进程模块、持久化、窗口与系统服务                    |

业务入口以 `app/navigation.ts`、`app/navSlots.tsx` 与 `features/settings/sections.tsx` 为准。各域的数据来源和跨域写入见 [业务域数据](./home-features.md)。

## 公共包与宿主边界

- `@tau/ui` 提供公共原语、浮层和滚动能力；`@tau/themes` 提供主题契约、数据、运行时与 CSS。宿主负责初始化及本端布局，见 [设计系统](/docs/architecture/design-system.md)。
- `@tau/editor` 及相关内容包负责编辑模型、扩展与转换，应用通过 EditorKit 和宿主服务接入，不复制公共内核，见 [编辑器架构](/packages/editor/docs/architecture.md)。
- `@tau/database` 管理多视图模型、投影和扩展。桌面统一通过 `features/shared/database/DesktopDatabase` 接入；包内行为见 [Database 架构](/packages/database/docs/architecture.md)，宿主写入与引用回收见 [Database 共享层接入](./home-features.md#database-共享层接入)。
- `@tau/whiteboard` 管理画布模型与交互，桌面负责资源、文档和协作装配，见 [桌面白板](./whiteboard.md)。
- 主题、编辑器、UI 与通用数据包不反向依赖桌面功能域。业务功能、插件提供方和宿主能力各自保持清晰的权限与生命周期。

主库的已有业务记录、未知节点和历史格式按各自的数据协议保留；功能退役不自动删除用户数据，不在总览维护功能删除史。
