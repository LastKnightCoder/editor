/** 使用文档的目录：分组、顺序与标题都在这里，正文在 content/docs/<slug>.md（首篇为 index.md）。 */
import { createDocCollection, type DocGroup } from "./collection.ts";

/** 分组与软件侧栏一致（app/navigation.ts），用户在软件里看到什么，目录里就找得到什么 */
const DOC_GROUPS: DocGroup[] = [
  {
    title: "开始",
    items: [
      {
        slug: "",
        title: "Tau 是什么",
        summary: "认识 Tau：本地优先的个人知识工作台。",
      },
      {
        slug: "install",
        title: "下载与安装",
        summary: "在 macOS、Windows 与 Android 上安装 Tau。",
      },
      {
        slug: "quick-start",
        title: "五分钟上手",
        summary: "写下第一张卡片，再把它连进你的知识网。",
      },
      {
        slug: "import",
        title: "导入笔记",
        summary: "从其他笔记软件迁入正文、目录、标签与附件。",
      },
      {
        slug: "paths",
        title: "选一条路线",
        summary: "按你想做的事，挑三四篇先读。",
      },
    ],
  },
  {
    title: "日常",
    items: [
      {
        slug: "today",
        title: "今日",
        summary: "打开 Tau 的第一屏：今天要做的、要复习的、刚写过的。",
      },
      {
        slug: "todos",
        title: "待办与日程",
        summary: "记下要做的事，排进日历，到点提醒。",
      },
      {
        slug: "diary",
        title: "日记",
        summary: "每天一页，回头翻看某一天写了什么。",
      },
      {
        slug: "pomodoro",
        title: "番茄专注",
        summary: "一次专注一件事，计时、休息与专注记录。",
      },
    ],
  },
  {
    title: "知识",
    items: [
      {
        slug: "editor",
        title: "编辑器基础",
        summary: "所见即所得的 Markdown 编辑：语法、快捷键与常用块。",
      },
      {
        slug: "markdown-files",
        title: "Markdown 文件",
        summary: "把 Tau 当电脑上的 Markdown 编辑器：双击打开，所见即所得，保存回原文件。",
      },
      {
        slug: "cards",
        title: "卡片",
        summary: "随笔、短思考和一闪念，用标签和引用连起来。",
      },
      {
        slug: "articles",
        title: "文章",
        summary: "展开论述的长文，配合创作模式对照资料来写。",
      },
      {
        slug: "projects",
        title: "项目",
        summary: "用目录层级把一个主题系统地整理成一套文档。",
      },
      {
        slug: "whiteboard",
        title: "白板",
        summary: "在无限画布上摊开想法：思维导图、画框与演示。",
      },
      {
        slug: "database",
        title: "数据库",
        summary: "一份数据，表格、看板、画廊、日历多种视图。",
      },
      {
        slug: "query-database",
        title: "查询数据库",
        summary: "用 DSL 或 JavaScript 查询已有内容，按标签、日期和项目组织实时结果。",
      },
    ],
  },
  {
    title: "学习",
    items: [
      {
        slug: "ebooks",
        title: "电子书",
        summary:
          "阅读 EPUB、MOBI、AZW3 与 TXT 电子书：自定义纸色排版、TXT 智能分章、划线批注与问 AI。",
      },
      {
        slug: "pdf",
        title: "PDF 阅读",
        summary: "整理教材与论文、五色划线与页边批注、边读边写，还能就选区和图表问 AI。",
      },
      {
        slug: "browser-companion",
        title: "Tau 伴读",
        summary: "Chrome 与 Edge 浏览器扩展：网页划线、批注、整页剪藏、多标签页 AI 对比问答。",
      },
      {
        slug: "video-notes",
        title: "视频笔记",
        summary: "左边看、右边记：跟着字幕读，划一句摘进笔记，按章节跳着看。",
      },
      {
        slug: "audio-notes",
        title: "音频笔记",
        summary: "录下课堂和会议，边听边记：跟着转录读，打书签、摘原句，分出是谁在说。",
      },
      {
        slug: "notebook",
        title: "Notebook",
        summary: "围绕一组资料提问，把读懂的整理成大纲。",
      },
      {
        slug: "flashcards",
        title: "闪卡复习",
        summary: "把要记住的做成闪卡，按遗忘规律安排复习。",
      },
      {
        slug: "walk",
        title: "漫步与知识地图",
        summary: "和旧想法重逢，看见内容之间的关联。",
      },
    ],
  },
  {
    title: "AI",
    items: [
      {
        slug: "ai-setup",
        title: "接入模型与服务",
        summary: "添加模型服务商、分配给各项功能，并按需配置嵌入、语音与图片服务。",
      },
      {
        slug: "ai",
        title: "AI 对话",
        summary: "让 AI 读你的内容、查资料、整理笔记、安排待办，或派子 Agent 分头处理任务。",
      },
      {
        slug: "ai-writing",
        title: "AI 写作辅助",
        summary: "打字时实时续写、划词交给 Agent、逐条审阅改写建议，并按篇控制 AI 权限。",
      },
      {
        slug: "ai-insights",
        title: "AI 洞见与记忆",
        summary: "把当前笔记与旧内容对照着读，找出呼应和矛盾；让助手记住你的背景与偏好。",
      },
      {
        slug: "skills",
        title: "Skill",
        summary: "把常用的做法和输出格式存成 Skill，让 AI 按固定步骤帮你办事。",
      },
      {
        slug: "mcp",
        title: "MCP 服务器",
        summary: "接上 MCP 让 AI 用外部工具，读写目录、查 GitHub 或操作浏览器。",
      },
    ],
  },
  {
    title: "分享",
    items: [
      {
        slug: "publish",
        title: "发布",
        summary: "把内容发布成自己的静态网站。",
      },
      {
        slug: "public-share",
        title: "公开分享",
        summary: "把一篇笔记变成任何人都能打开的网页链接。",
      },
      {
        slug: "collaboration",
        title: "协作",
        summary: "邀请别人和你一起实时编辑同一份内容。",
      },
    ],
  },
  {
    title: "更多",
    items: [
      {
        slug: "mobile",
        title: "手机端",
        summary: "在手机上随手记、刷闪卡、录音转文字，通过云端与电脑同步。",
      },
      {
        slug: "plugins",
        title: "插件",
        summary: "在插件中心挑选、安装与管理插件。",
      },
      {
        slug: "data",
        title: "数据与同步",
        summary: "数据存在哪里，怎样在设备之间同步、备份和迁移。",
      },
      { slug: "shortcuts", title: "快捷键", summary: "常用操作的快捷键速查。" },
      {
        slug: "faq",
        title: "常见问题",
        summary: "使用 Tau 时常被问到的问题。",
      },
      {
        slug: "privacy",
        title: "Tau 隐私政策",
        summary: "说明 Tau 会处理哪些数据、存在哪里、系统权限用途以及如何管理自己的数据。",
        hidden: true,
      },
      {
        slug: "support",
        title: "技术支持",
        summary: "使用 Tau 时的问题排查、帮助文档入口与开发者联系渠道。",
        hidden: true,
      },
      {
        slug: "browser-companion-privacy",
        title: "Tau 伴读隐私政策",
        summary: "「Tau 伴读」浏览器扩展会处理哪些数据、存在哪里、交给谁。",
        hidden: true,
      },
    ],
  },
];

export const userDocs = createDocCollection({
  site: "docs",
  basePath: "/docs/",
  name: "Tau 使用文档",
  groups: DOC_GROUPS,
});

export const docHref = userDocs.href;
