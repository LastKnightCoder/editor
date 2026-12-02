/* 数据库存储样板间 · 挂载、场景切换、主题、说明、缩放与共用片段（视觉参考，非实现源） */

export const PLANS = [
  ["index.html", "总览"],
  ["create.html", "首次建库"],
  ["settings.html", "设置 · 数据库"],
  ["move.html", "更改位置"],
  ["startup.html", "启动迁移"],
  ["result.html", "迁移结果"],
  ["offline.html", "位置不可用"],
  ["model.html", "模型目录"],
];

export const ic = (name, cls = "") => `<i data-lucide="${name}" class="${cls}"></i>`;
export const anno = (text, style) => `<div class="anno" style="${style}">${text}</div>`;
export const esc = s =>
  String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// 路径最后一段加粗：一眼看到最终落在哪个文件夹
export const pathHtml = p => {
  const i = p.lastIndexOf("\\");
  return `<span class="pre">${esc(p.slice(0, i + 1))}</span><b>${esc(p.slice(i + 1))}</b>`;
};

export const LIB = { name: "工作资料", root: "E:\\TauData\\工作资料" };
export const TARGET_PARENT = "F:\\";
export const TARGET = "F:\\工作资料";
export const OTHERS = [
  { name: "读书笔记", root: "D:\\笔记\\读书笔记" },
  { name: "旧资料", root: "C:\\Users\\me\\.editor\\旧资料.db", legacy: true },
];
export const RETAINED = [
  "C:\\Users\\me\\.editor\\resources",
  "C:\\Users\\me\\.editor\\remote-resources",
  "C:\\Users\\me\\.editor\\models",
];

function mockBar(file, title, key, scenes) {
  const plans = PLANS.map(
    ([f, t]) => `<a href="${f}" class="${f === file ? "on" : ""}">${t}</a>`
  ).join(" · ");
  const sc = scenes
    .map(([k, t]) => `<button data-s="${k}" class="${k === key ? "on" : ""}">${t}</button>`)
    .join("");
  return `<div class="mock-bar"><b>${title}</b>${plans}<div class="seg" id="scenes">${sc}</div><span class="sp"></span>
  <button class="mb-btn" id="tg-anno">标注 A</button><button class="mb-btn" id="tg-note">说明 N</button><button class="mb-btn" id="tg-mode">深浅</button></div>`;
}

export function rail(active = "cards") {
  const items = [
    ["chat", "message-square"],
    ["cards", "layers"],
    ["notes", "book-open"],
    ["plugin", "puzzle"],
  ];
  return `<nav class="rail">${items.map(([k, i]) => `<span class="r ${k === active ? "on" : ""}">${ic(i)}</span>`).join("")}<span class="sp"></span><span class="r ${active === "settings" ? "on" : ""}">${ic("settings")}</span></nav>`;
}
export const titlebar = crumb =>
  `<div class="tb"><span class="dots"><i></i><i></i><i></i></span><span class="crumb">${crumb}</span></div>`;

/* 业务数据库打开之前的全窗口页：没有侧栏 */
export const gateWin = (crumb, body, { narrow = false } = {}) =>
  `<div class="win gate-win ${narrow ? "narrow" : ""}">${titlebar(crumb)}<div class="main">${body}</div></div>`;

const NAV = [
  ["通用", ["外观", "功能模块"]],
  ["数据", ["同步", "资源存储", "剪藏与缓存", "导入与导出"]],
  ["AI 服务", ["大语言模型", "嵌入模型", "图片生成", "语音"]],
];
export function settingsWin(active, body, overlay = "", { narrow = false } = {}) {
  const nav = NAV.map(
    ([g, items]) =>
      `<div class="grp">${g}</div>${items.map(l => `<div class="${l === active ? "on" : ""}">${l}</div>`).join("")}`
  ).join("");
  return `<div class="win ${narrow ? "narrow" : ""}">${titlebar("设置")}${rail("settings")}<div class="main"><div class="set">
    <div class="set-nav">${nav}</div><div class="set-scroll"><div class="set-body">${body}</div></div></div>${overlay}</div></div>`;
}

export function appWin(overlay = "") {
  const ghost =
    `<div class="ghost-card"><i style="width:60%"></i><i style="width:90%"></i><i style="width:75%"></i></div>`.repeat(
      6
    );
  return `<div class="win">${titlebar("卡片")}${rail("cards")}<div class="main"><div class="ghost-grid">${ghost}</div>${overlay}</div></div>`;
}

export const sheet = ({
  title,
  sub = "",
  body,
  foot,
  close = true,
  width = 600,
  closeHref = "",
  closeAct = "",
}) =>
  `<div class="scrim"><div class="sheet" style="width:min(${width}px,100%)" role="dialog" aria-modal="true">
    <header><div><h3>${title}</h3>${sub ? `<p>${sub}</p>` : ""}</div>${close ? `<button class="ib x" ${closeHref ? `data-href="${closeHref}"` : closeAct ? `data-act="${closeAct}"` : ""} aria-label="关闭">${ic("x")}</button>` : ""}</header>
    <div class="body">${body}</div><footer>${foot}</footer></div></div>`;

/* 首次建库表单：首启页与设置里的「新建数据库」共用 */
export function createForm(key, ui, { inDialog = false } = {}) {
  const name = ui.name ?? (key === "empty" ? "" : key === "dup" ? "读书笔记" : "工作资料");
  const base = name.trim().replace(/\.db$/i, "");
  const is = (...ids) => ids.includes(key);
  const dup = is("dup");
  const blocked = !base || is("dup", "dupdir", "unavail");
  const busy = is("busy");
  return `
    <div class="fsec"><div class="fh">数据库名称</div>
      <label class="input ${dup ? "bad" : "focus"}"><input id="libName" value="${esc(name)}" placeholder="例如：工作资料" spellcheck="false" ${busy ? "readonly" : ""}></label>
      ${dup ? `<p class="ferr">${ic("circle-alert")}这台电脑上已有同名的数据库，请换一个名称。</p>` : ""}
    </div>
    <div class="fsec"><div class="fh">存储位置</div>
      <div class="route">
        <div class="rp"><span>放在</span><div class="rr"><div class="path">${esc("D:\\我的资料")}<span class="dl">${is("unavail") ? "无法写入" : "所在磁盘剩余 412 GB"}</span></div>
          <button class="btn sm" ${busy ? "disabled" : ""}>${ic("folder-open")}更改…</button></div></div>
        ${base ? `<div class="rp"><span class="acc">将创建</span><div class="path">${pathHtml("D:\\我的资料\\" + base)}<span class="dl">笔记、附件、会话和历史记录都保存在这个文件夹</span></div></div>` : ""}
      </div>
      ${is("unavail") ? `<p class="ferr">${ic("circle-alert")}无法写入 D:\\我的资料。请检查磁盘是否连接、是否有写入权限，或选择其他位置。</p>` : ""}
      ${is("dupdir") ? `<p class="ferr">${ic("circle-alert")}D:\\我的资料\\${esc(base)} 已有其他内容，不会覆盖。换一个名称或位置。</p>` : ""}
    </div>
    ${
      is("fail")
        ? `<div class="banner danger" style="margin-top:16px">${ic("circle-alert")}<div class="bd"><b>没有创建成功</b>，已有数据没有任何改动。名称和位置不变时可以直接重试。<div class="err-raw">数据库完整性检查未通过，已保留原文件</div></div></div>`
        : `<p class="fnote">本地模型默认也放在这个文件夹，可以在模型设置里单独指定位置。</p>`
    }
    <div class="ffoot">
      ${inDialog ? "" : `<button class="btn ghost" ${busy ? "disabled" : ""}>${ic("folder-search")}打开已有数据库…</button>`}
      <span class="sp"></span>
      ${inDialog ? `<button class="btn ghost">${ic("folder-search")}打开已有…</button><button class="btn" data-href="settings.html#normal">取消</button>` : ""}
      <button class="btn primary" data-act="create" ${blocked || busy ? "disabled" : ""}>${busy ? ic("loader-circle", "spin") + "正在创建…" : is("fail") ? ic("rotate-ccw") + "重试" : "创建并打开"}</button>
    </div>`;
}

/* 设置 › 同步 › 本地数据库 */
export function databasePage(key, ui) {
  const is = (...ids) => ids.includes(key);
  const failBefore = is("failBefore"),
    failAfter = is("failAfter"),
    retained = is("retained");
  const banner = failBefore
    ? `<div class="banner danger">${ic("circle-alert")}<div class="bd"><b>上次更改位置没有完成，仍在使用原位置。</b><br>数据都在 <span class="mono">${esc(LIB.root)}</span>，没有任何改动。</div>
        <div class="ca"><button class="btn sm" data-href="result.html#before">查看原因</button><button class="btn sm primary" data-href="move.html#ready">重试…</button></div></div>`
    : failAfter
      ? `<div class="banner warn">${ic("triangle-alert")}<div class="bd"><b>已在使用新位置，还有收尾步骤没完成。</b><br>现在可以正常使用；完成剩余步骤需要再重启一次，不会切回原位置。</div>
        <div class="ca"><button class="btn sm" data-href="result.html#after">查看原因</button><button class="btn sm primary" data-href="startup.html#switching">完成剩余步骤…</button></div></div>`
      : "";
  const root = failAfter || retained ? TARGET : LIB.root;
  const changeLabel = failBefore ? "重试…" : failAfter ? "完成剩余步骤…" : "更改位置…";
  const changeHref = failAfter
    ? "startup.html#switching"
    : failBefore
      ? "move.html#ready"
      : "move.html#pick";
  const retainedLine = retained
    ? `<div class="line">${ic("info")}<span>原位置还保留了 ${RETAINED.length} 项早期版本的共用文件，可能也被其他数据库使用，所以迁移时没有删除；「${LIB.name}」已不再读取它们。
      <span class="lk" data-act="kept">${ui.kept ? "收起" : "查看保留的文件"}</span>
      ${ui.kept ? `<ul class="paths">${RETAINED.map(p => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}</span></div>`
    : "";
  const current = `<div class="lib">
      <span class="av">${ic("database")}</span>
      <div class="hd"><div class="lt">${esc(LIB.name)}<span class="tag accent">正在使用</span><span class="tag">仅本机</span></div><div class="path" title="${esc(root)}">${pathHtml(root)}</div></div>
      <div class="acts"><button class="btn ghost">${ic("folder-open")}打开文件夹</button><button class="btn" data-href="${changeHref}">${changeLabel}</button></div>
      <div class="meta">
        <p><span class="k">这里面有</span>笔记与附件、会话、正文和白板历史、学习资料、索引与缓存、备份</p>
        <p><span class="k">本地模型</span>语音模型、向量模型都跟随数据库 · <span class="lk" data-href="model.html#follow">在模型设置中查看</span></p>
        <p><span class="k">不在这里</span>应用设置、插件、设备凭据和日志，所有数据库共用</p>
      </div>
      ${retainedLine}
    </div>`;
  const rows = [{ ...LIB, root, current: true }, ...OTHERS]
    .map((d, n) => {
      const tag = d.current
        ? `<span class="tag accent">正在使用</span>`
        : d.legacy
          ? `<span class="tag">早期版本</span>`
          : "";
      const menu =
        n === 1 && ui.menu
          ? `<div class="popover menu">
        <button class="menu-i">${ic("folder-open")}在文件管理器中显示</button><div class="menu-sep"></div>
        <button class="menu-i" data-href="settings.html#detach">${ic("list-x")}移出列表…</button></div>`
          : "";
      const acts = d.current
        ? ""
        : `<div class="acts"><button class="btn sm">切换</button>
      <span class="more"><button class="ib ${n === 1 && ui.menu ? "on" : ""}" aria-label="更多操作" ${n === 1 ? 'data-act="menu"' : ""}>${ic("ellipsis")}</button>${menu}</span></div>`;
      return `<div class="item ${d.current ? "" : "off"}"><span class="av">${ic("database")}</span>
      <div class="nm"><b>${esc(d.name)}</b>${tag}</div>${acts}<div class="meta"><span class="src ell" title="${esc(d.root)}">${esc(d.root)}</span></div></div>`;
    })
    .join("");
  return `<h2>同步</h2><p class="sub">把数据库和本地资源文件同步到远端，全部手动触发</p>
    <div class="tabs"><span>云端存储</span><span class="on">本地数据库</span></div>
    ${banner}
    <div class="sec"><div class="sec-hd">当前数据库</div><div class="list">${current}</div></div>
    <div class="sec"><div class="sec-hd"><span>本机的数据库</span><span class="sp"></span>
      <button class="btn ghost sm">${ic("folder-search")}打开已有…</button><button class="btn sm" data-href="settings.html#create">${ic("plus")}新建…</button></div>
      <div class="list">${rows}</div>
      <div class="foot">${ic("info")}<span>切换后，所有窗口都会改用所选数据库。拉取远程数据库前，原文件会自动备份到数据库文件夹里的 backup。</span></div></div>`;
}

export function mount({ file, title, scenes, render }) {
  let key = (location.hash || "#" + scenes[0][0]).slice(1);
  let ui = {};
  const fit = () => {
    const s = document.getElementById("scaler");
    const win = s && s.querySelector(".win");
    if (!win) return;
    s.style.transform = "";
    s.style.height = "";
    const w = win.offsetWidth;
    const h = s.scrollHeight;
    const bar = document.querySelector(".mock-bar").offsetHeight;
    const k = Math.min(1, (window.innerWidth - 24) / w, (window.innerHeight - bar - 30) / h);
    s.style.transform = `scale(${k})`;
    s.style.height = h * k + "px";
    s.style.width = w * k + "px";
  };
  const draw = () => {
    const out = render(key, ui, { go, draw });
    document.getElementById("app").innerHTML =
      mockBar(file, title, key, scenes) +
      `<div class="stage"><div class="scaler" id="scaler">${out.html}</div></div><div class="mock-note">${out.note || ""}</div>`;
    window.lucide && window.lucide.createIcons();
    fit();
  };
  const go = next => {
    if (ui.timer) clearTimeout(ui.timer);
    key = next;
    ui = {};
    history.replaceState(null, "", "#" + key);
    draw();
  };
  document.addEventListener("click", e => {
    const sb = e.target.closest("#scenes button");
    if (sb) return go(sb.dataset.s);
    if (e.target.closest("#tg-mode")) {
      const h = document.documentElement;
      h.dataset.mode = h.dataset.mode === "dark" ? "light" : "dark";
      return draw();
    }
    if (e.target.closest("#tg-anno")) return document.body.classList.toggle("show-anno");
    if (e.target.closest("#tg-note")) return document.body.classList.toggle("show-note");
    const link = e.target.closest("[data-href]");
    if (link && !link.disabled) {
      const [f, h] = link.dataset.href.split("#");
      if (f === file) return go(h || scenes[0][0]);
      location.href = link.dataset.href;
      return;
    }
    const act = e.target.closest("[data-act]");
    if (act && !act.disabled) {
      const [name, arg] = act.dataset.act.split(":");
      ui[name] = arg ?? !ui[name];
      return draw();
    }
    if (ui.menu && !e.target.closest(".menu")) {
      ui.menu = false;
      draw();
    }
  });
  document.addEventListener("input", e => {
    if (e.target.id !== "libName") return;
    ui.name = e.target.value;
    const pos = e.target.selectionStart;
    draw();
    const input = document.getElementById("libName");
    input.focus();
    input.setSelectionRange(pos, pos);
  });
  document.addEventListener("keydown", e => {
    if (e.target.closest && e.target.closest("input")) return;
    if (e.key === "n" || e.key === "N") document.body.classList.toggle("show-note");
    if (e.key === "a" || e.key === "A") document.body.classList.toggle("show-anno");
  });
  window.addEventListener("resize", fit);
  draw();
}
