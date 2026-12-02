# 桌面端架构

本目录记录桌面子系统的职责、协议、数据流和系统约束。更新条件以根 [文档维护规则](/AGENTS.md)为准；页面与 UI 的操作步骤见 [开发指南](/docs/guides/dev-desktop-ui.md)。

## 上手顺序

1. 读 [总览](./overview.md)，了解主窗口和公共包的边界。
2. 按任务读 [Page 协议](./page-protocol.md)、[交互规范](./ui-interaction.md)及对应数据或宿主分篇。
3. 从 `app/AppShell.tsx`、`app/navigation.ts` 和目标功能域查实际消费者；新增页面参考 `features/home/`。
4. 构建与验收按 [客户端构建与安装](/docs/guides/ops-client-build-install.md)执行，不以文档中的历史结果代替本次验证。

## 分篇索引

| 篇                                    | 覆盖                                                |
| ------------------------------------- | --------------------------------------------------- |
| [overview](./overview.md)             | 窗口组成、目录职责、跨包依赖                        |
| [page-protocol](./page-protocol.md)   | Page 身份与参数、导航、阅读恢复、DeepLink、文档视图 |
| [ui-interaction](./ui-interaction.md) | 壳层区域、键盘与返回、辅助栏、Portal、焦点与形变    |
| [data-baseline](./data-baseline.md)   | 库目录与迁移、开库与编号、连接隔离、正文与导入导出  |
| [plugins](./plugins.md)               | 桌面插件装配、内容与后台进程、服务、业务授权、发布  |
| [whiteboard](./whiteboard.md)         | 画布装配、文档会话、保存屏障、Agent 写入与引用      |
| [main-process](./main-process.md)     | 模块就绪、通知、索引与推理进程、构建产物边界        |
| [performance](./performance.md)       | 诊断事件、采集预算、异常片段、构建身份与源码映射    |
| [ai-chat](./ai-chat.md)               | 会话事实源、运行与审批、附件和正文引用、个人记忆    |
| [home-features](./home-features.md)   | 功能域数据来源、跨域命令、派生查询和引用回收        |

## 共同边界

Page 与公共 UI 不引用业务域，功能域之间不互引 store。跨端组件和主题消费公共包，应用只做宿主装配；主题与 token 的职责见 [设计系统](/docs/architecture/design-system.md)。

导航声明、模块就绪、通知分流、数据库上下文和正文写入分别只有一条正式路径。实际限制与验证方式见根规则及对应分篇，不在本索引复制接口或维护迁移计数。

语言运行时和跨窗口同步见 [国际化](/docs/architecture/i18n.md)，内容与节点内核见 [编辑器架构](/packages/editor/docs/architecture.md)。
