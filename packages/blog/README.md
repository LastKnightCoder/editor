# Tau Blog

博客模板的公共能力：数据读取、搜索和发布正文渲染。模板负责自己的页面、路由、搜索界面、主题和预览布局；正文怎么显示由本包负责，模板不需要了解编辑器、节点类型或宿主设置。

```sh
pnpm add @tau/blog@npm:@xiongtao.xt/tau-blog@0.7.2
```

`project-card-list` 保留项目内的网格卡片、图标、标题、两行摘要及悬停样式，整张卡片通过 `hrefFor` 跳转到对应文档；无需模板注册扩展。

`bookmark` 从 0.7.2 起随默认正文运行时提供，保留横向卡、封面卡、紧凑行、用户修改的标题与描述及图片回退；只读时点击整卡打开网页，不显示编辑与重试操作。渲染使用正文中的网页信息快照，不重新抓取网页，也不需要额外安装内容插件。

`chat-ref` 与 `chat-quote`（正文里引用的 AI 对话）随默认正文运行时提供：对话只在作者本机，行内引用显示为「对话标题 · 第 N 轮」的出处文字，摘录块显示引用原文和来源行，都不可点击。

```tsx
import { createRoot } from "react-dom/client";
import { createClient, ContentRenderer } from "@tau/blog";
import "@tau/blog/styles.css";

async function main() {
  const client = createClient({ manifestUrl: "/data/site.实际摘要.json" });
  const content = await client.readData({ key: "实际正文的 key" });
  createRoot(document.getElementById("root")!).render(
    <ContentRenderer content={content} hrefFor={target => `/?content=${target.key}`} />
  );
}
void main();
```

## ContentRenderer

宿主能发布的内容都会完整显示：内置节点、内容插件、网页嵌入、源码预览、音视频播放器、发布设置里的图片外观和站内链接。模板只回答属于自己的问题。

| 参数                  | 说明                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `content`             | `readData` 的返回值                                                                                                                   |
| `nodes`               | 改为渲染同一份数据里的其他正文段；默认渲染主正文                                                                                      |
| `hrefFor(target)`     | 站内链接目标对应的页面地址；不传或返回空时链接只显示文字                                                                              |
| `renderLink(props)`   | 自定义站内链接的展示，如悬停预览。props 为 `identity`、`target`、`href`、`title`、`text`、`children`，`children` 必须放进返回的元素里 |
| `onOutline(headings)` | 正文就绪后回调顶层标题 `{ level, title }[]`，供目录使用                                                                               |
| `fallback`            | 正文可以显示前的内容；默认不显示                                                                                                      |
| `progressive`         | 开启后正文样式就绪即显示正文，内容插件各自加载，未加载完的块先显示加载中占位；默认关闭，等全部插件就绪后整篇一次显示                  |
| `renderPlaceholder`   | 自定义插件块的局部占位，`state` 为 `loading`（加载中）、`failed`（失败，带 `retry`）或 `missing`（未随正文发布）；不传时显示默认说明  |
| `className` / `style` | 正文容器的样式                                                                                                                        |

加载失败交给调用方的 React 错误边界。正文、预览和引用答案可以同时挂载多个渲染器，各自维护状态，卸载时清理插件样式。`hrefFor`、`renderLink` 请传稳定的引用，避免每次渲染都重建链接。

格式 3 内容包需要声明 desktop 目标，编辑器贡献与节点归属按插件实际定义校验；格式 2 后台包仍校验 `editor` 声明。格式 1 不再支持，旧文章需更新内容插件并重新发布。渲染器只读取静态贡献，不调用插件的 create/activate 生命周期。

代码块支持父节点 `code` 与版本 2 的 `code-step.code`。模板必须升级并重新构建才能使用新版正文运行时；只升级客户端不会更新已部署站点。

书签适配需使用包含 0.7.2 或更高版本运行时的模板包，更新应用中安装的博客模板后重新发布站点；只重新发布正文数据不会替换旧模板内的渲染代码。

## 样式与主题

`styles.css` 的内容都在级联层里：主题变量在 `theme` 层，编辑器样式在 `components` 层。模板自己的 Tailwind 工具类可以覆盖编辑器样式，preflight 不会盖掉它们。

内容插件的样式在正文渲染时注入，排在模板样式之后。官方插件的 Tailwind 类名都带插件前缀（如图册的 `ig:`），不会覆盖模板的同名工具类；第三方插件若带出通用类名，会影响含该插件内容的页面。

编辑器颜色取 `--tau-*` 变量。模板可以自己定义这些变量，也可以在 `<html>` 上写 `data-theme="paper" data-mode="light"`，使用包内的 Tau 主题（另有 ocean、mint、matcha、celadon、wisteria、sakura、mono、ink）。`/theme/tailwind.css` 与 `/theme/scale.css` 提供同一套 Tailwind 语义类和尺度变量，供模板自己的页面使用。

## 其他

公开入口只有根入口、`/styles.css`、`/theme/tailwind.css` 和 `/theme/scale.css`。React、Slate 和 DnD 使用声明的共享 peer 版本。

内容插件在浏览器里经 `new Function` 求值（求值前校验 SHA-256），站点如设置 CSP 需允许 `unsafe-eval`。PlantUML 图表由 plantuml.com 渲染，源码会发往该服务。

源码在 packages/blog，在仓库根目录验证并构建 npm 归档：

```sh
pnpm --filter @tau/blog check
pnpm --filter @tau/blog test
node --test scripts/__tests__/blog-runtime-boundary.test.mjs
node scripts/blog/package-blog.mjs
```

构建校验运行时代码边界、CSS 资源引用与声明依赖闭包；允许的跨端正文协议由 [构建边界](/scripts/blog/runtime-boundary.mjs) 显式列出，数据库实现和宿主代码仍禁止进入产物。输出在 `output/blog-package/`，生成归档不代表已经发布。
