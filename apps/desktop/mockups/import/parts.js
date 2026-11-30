const paths = {
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  folder:
    '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  archive:
    '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  alert:
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
  table:
    '<path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18M3 15h18"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  import: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/>',
  plug: '<path d="M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
};
export const icon = (name, size = 15) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;

export const n = value => value.toLocaleString("zh-CN");

const sidebarItems = ["首页", "卡片", "文章", "项目", "白板", "日记", "待办"];
export const appWindow = ({
  active = "卡片",
  paper = "",
  over = "",
  narrow = false,
  crumb = "",
}) => `
  <div class="window${narrow ? " narrow" : ""}">
    <div class="titlebar"><div class="dots"><i></i><i></i><i></i></div>‹ › &nbsp; ${crumb || active}</div>
    <nav class="sidebar">${sidebarItems
      .map(item => `<div class="it${item === active ? " on" : ""}">${item}</div>`)
      .join("")}</nav>
    <main class="paper">${paper}</main>
    ${over}
  </div>`;

export const cardsPaper = `
  <div class="toolbar"><h2>卡片</h2><span style="flex:1"></span>
    <button class="btn secondary sm">${icon("import", 14)}导入</button>
    <button class="btn primary sm">新建卡片</button></div>
  <div class="grid">${'<div class="ghostcard"></div>'.repeat(9)}</div>`;

/** 导入窗口骨架：标题、路线句、正文、应答区 */
export const dialog = ({
  title = "导入笔记",
  route = "",
  body,
  foot,
  impact = "",
  impactDanger = false,
  locked = false,
  compact = false,
  narrow = false,
  extra = "",
}) => `
  <div class="overlay">
    <section class="dlg${compact ? " compact" : ""}${narrow ? " narrow" : ""}" role="dialog" aria-label="${title}">
      <header class="dlg-head"><h3>${title}</h3>${
        locked
          ? `<span class="lockhint">导入进行中，窗口暂时不能关闭</span>`
          : `<button class="x" aria-label="关闭">${icon("x")}</button>`
      }</header>
      <div>${route ? `<div class="route">${route}</div>` : `<div style="height:8px"></div>`}</div>
      <div class="dlg-body">${body}</div>
      <footer class="dlg-foot"><span class="impact${impactDanger ? " danger" : ""}">${impact}</span>${foot}</footer>
    </section>
    ${extra}
  </div>`;

/** 路线句片段：可改的段是按钮，锁定的段是文本 */
export const seg = (label, value, { locked = false, go = "" } = {}) =>
  locked
    ? `<span class="seg"><span class="k">${label}</span><span class="t">${value}</span>${icon("lock", 12)}</span>`
    : `<button class="seg" ${go ? `data-go="${go}"` : ""} aria-label="更改${label}：${value}"><span class="k">${label}</span><span class="t">${value}</span></button>`;
export const arrow = `<span class="arrow">→</span>`;

export const routeObsidian = (dest = "新项目「读书笔记」", opts = {}) =>
  `${seg("来源", "读书笔记", { go: "source-empty" })}<span class="fmt">${seg("格式", "Obsidian", { go: "review-format" })}</span>${arrow}${seg("导入到", dest, opts)}`;

export const check = state =>
  `<span class="check ${state === "on" ? "on" : state === "mix" ? "mix" : state === "dis" ? "off-dis" : ""}" role="checkbox" aria-checked="${state === "on" ? "true" : state === "mix" ? "mixed" : "false"}">${state === "on" ? icon("check", 11) : ""}</span>`;
