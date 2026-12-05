import { createHashRouter, Navigate } from "react-router-dom";
import loadable from "@loadable/component";
import { RouteErrorPage } from "@/components/ErrorState/RouteErrorPage";

const QuickCardWindow = loadable(() => import("@/features/cards/windows/QuickCardWindow"));
const QuickTodoWindow = loadable(() => import("@/features/todos/windows/QuickTodoWindow"));
const EditorWindowPage = loadable(() => import("@/features/editor-window/EditorWindowPage"));
const MarkdownWindowPage = loadable(() => import("@/features/markdown-window/MarkdownWindowPage"));

const NotificationHostWindow = loadable(
  () => import("@/features/notifications/windows/NotificationHostWindow")
);

// 主窗口壳层
const AppShell = loadable(() => import("@/app/AppShell"));

const routes = [
  {
    // 根路径转到主窗口壳层
    path: "/",
    element: <Navigate to="/shell" replace />,
  },
  {
    // 快捷卡片窗口（全局快捷键唤起；自带标题栏与主题，下同）
    path: "/quick-card",
    element: <QuickCardWindow />,
  },
  {
    // 全局快录待办辅助窗（Cmd/Ctrl+Shift+T）
    path: "/quick-todo",
    element: <QuickTodoWindow />,
  },
  {
    // 卡片 / 文章 / 项目文档的独立编辑窗口
    path: "/editor-window",
    element: <EditorWindowPage />,
  },
  {
    // 磁盘 Markdown 文件 / 文件夹窗口
    path: "/markdown-window",
    element: <MarkdownWindowPage />,
  },
  {
    // 系统通知窗口：透明置顶常驻窗（主进程 notification-window 创建），承载失焦通知
    path: "/notification-host",
    element: <NotificationHostWindow />,
  },
  {
    path: "/shell",
    element: <AppShell />,
  },
];

// 每个顶层路由都挂兜底错误页：未被页面 / 局部边界接住的渲染错误不再露出 react-router 默认堆栈页
export const router = createHashRouter(
  routes.map(route => ({ ...route, errorElement: <RouteErrorPage /> }))
);
