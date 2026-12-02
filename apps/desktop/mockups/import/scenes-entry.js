import { appWindow, cardsPaper, icon } from "./parts.js";

const settingsPage = ({ history = true, over = "" } = {}) => `
  <div class="settings"><div class="setwin">
    <nav class="setnav">${["通用", "外观", "编辑器", "资源存储", "导入与导出", "同步", "插件"]
      .map(item => `<div class="it${item === "导入与导出" ? " on" : ""}">${item}</div>`)
      .join("")}</nav>
    <div class="setmain">
      <h2>导入与导出</h2>
      <div class="sgroup"><h5>导入</h5>
        <div class="srow"><div class="lbl"><div class="t">导入笔记</div>
          <div class="d">从 Obsidian、Notion、Bear、Evernote 等迁入，先检查再导入，导入后可整批撤销</div></div>
          <button class="btn secondary sm">选择来源…</button></div>
      </div>
      ${
        history
          ? `<div class="sgroup"><h5>导入记录</h5><div class="gd">当前资料库最近 30 次导入</div>
        <div class="srow"><div class="lbl"><div class="t">读书笔记 → 新项目「读书笔记」</div>
          <div class="d num">今天 14:20 · 1,204 篇 · 386 个附件 · Obsidian<span class="pill warn">12 条提醒</span></div></div>
          <button class="btn ghost sm" data-go="history-detail">详情</button></div>
        <div class="srow"><div class="lbl"><div class="t">Notion 工作区 → 卡片</div>
          <div class="d num">昨天 21:03 · 318 / 540 张 · Notion HTML<span class="pill warn">已停止</span></div></div>
          <button class="btn ghost sm" data-go="history-detail">详情</button></div>
        <div class="srow"><div class="lbl"><div class="t">Keep Takeout → 文章</div>
          <div class="d num">11月26日 · 撤销时 3 项未能删除<span class="pill danger">撤销未完成</span></div></div>
          <button class="btn ghost sm" data-go="undo-partial">详情</button></div>
      </div>`
          : ""
      }
      <div class="sgroup"><h5>导出</h5>
        <div class="srow"><div class="lbl"><div class="t">导出为 Markdown 压缩包</div><div class="d">（导出部分不在本次范围，保持原样）</div></div>
          <button class="btn secondary sm">选择范围…</button></div>
      </div>
    </div></div>${over}</div>`;

export const entryScenes = {
  "entry-settings": {
    title: "设置 › 导入与导出",
    notes: [
      "导入区只留一个动作「导入笔记」，删掉没有按钮、只解释另一处入口的说明行。",
      "导入记录每行一句话说清<b>从哪来 → 到哪去</b>，元信息里写数量、格式和状态；状态只用三种药丸：<b>N 条提醒 / 已停止 / 撤销未完成</b>。",
      "行内只有「详情」。撤销是破坏性动作，放进详情里看清影响后再做，避免列表里一排红按钮。",
      "点击「选择来源…」关闭设置，打开导入窗口（与现状一致，设置不承载流程）。",
    ],
    html: () => appWindow({ active: "首页", paper: "", over: settingsPage() }),
  },
  "entry-page": {
    title: "卡片 / 文章页的导入",
    notes: [
      "工具栏的「导入」直接打开导入窗口，去向锁定为卡片（文章页同理）。现在的下拉里两项都打开同一个窗口，删掉这层菜单。",
      "命令面板保留「导入笔记」，不锁去向。",
      "导入窗口的路线句里，锁定的去向显示锁形，悬停说明“从卡片页打开，导入为卡片”；想换去向就从设置或命令面板进入。",
    ],
    html: () =>
      appWindow({
        active: "卡片",
        paper: cardsPaper,
        over: `<div class="toast" style="bottom:auto;top:62px;left:auto;right:150px;transform:none;background:var(--tau-bg-surface);color:var(--tau-ink-1)">点击「导入」→ 打开导入窗口，去向：卡片 ${icon("lock", 12)}</div>`,
      }),
  },
  "entry-project": {
    title: "项目文档树：导入到这里",
    notes: [
      "文档树条目的 ⋯ 菜单里叫「导入到这里…」，项目根的菜单叫「导入到项目…」。菜单名直接说明落点。",
      "进入后路线句写成：<b>导入到 项目「论文」› 第 3 章</b>（锁定）。检查页右栏只显示这一个位置，不出现新项目名输入框。",
    ],
    html: () =>
      appWindow({
        active: "项目",
        crumb: "项目 › 论文",
        paper: `<div class="toolbar"><h2>论文</h2></div>
          <div class="ptree">
            <div class="n">${icon("file", 14)}摘要</div>
            <div class="n">${icon("folder", 14)}第 2 章</div>
            <div class="n on">${icon("folder", 14)}第 3 章</div>
            <div class="n" style="padding-left:28px">${icon("file", 14)}3.1 实验设计</div>
          </div>
          <div class="menu" style="left:300px;top:146px">
            <div class="mi">新建文档</div><div class="mi">添加 PDF</div><div class="mi">关联卡片…</div><hr>
            <div class="mi on">${icon("import", 14)}导入到这里…</div><hr>
            <div class="mi">重命名</div><div class="mi">删除</div>
          </div>`,
      }),
  },
  "entry-drop": {
    title: "拖入文件、文件夹或 ZIP",
    notes: [
      "拖拽经过纸面时出现整张纸的虚线遮罩，主句说动作，副句说去向：<b>松开导入为卡片</b>。",
      "松开后直接打开导入窗口并开始扫描，不经过来源选择。",
      "一次拖入多个文件时一并作为来源（现在只取第一个，属于小修正）；混合文件夹和文件时提示只能拖入一个文件夹或多个文件。",
      "不支持的文件：轻提示「这些文件不能导入。支持的格式见导入窗口」，附「查看格式」按钮。",
    ],
    html: () =>
      appWindow({
        active: "卡片",
        paper: cardsPaper,
        over: `<div class="dropmask" style="left:224px;top:40px"><div>${icon("import", 30)}<div class="big" style="margin-top:8px">松开导入为卡片</div>
          <div class="ink2">支持文件夹、ZIP 和笔记文件，下一步先检查内容</div></div></div>`,
      }),
  },
  "entry-drop-bad": {
    title: "拖入不支持的文件",
    notes: [
      "提示说明原因和去处，不打开窗口。文件类型判断沿用注册的导入器扩展名，插件新增格式后自动支持。",
    ],
    html: () =>
      appWindow({
        active: "卡片",
        paper: cardsPaper,
        over: `<div class="toast">report.xlsx 不能导入。支持的格式可在导入窗口查看 <button class="link">查看格式</button></div>`,
      }),
  },
};

export { settingsPage };
