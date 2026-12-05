// 文件夹导入：子目录 → 层级标签，SHA-256 去重，继承当前侧栏标签
const IMPORT_FILES = [
  { path: "机器学习/讲义/lec01.pdf", dup: "p28" },
  { path: "机器学习/讲义/lec04.pdf", dup: "p01" },
  { path: "机器学习/讲义/lec06.pdf" },
  { path: "机器学习/讲义/lec07.pdf" },
  { path: "机器学习/作业/ps3.pdf" },
  { path: "机器学习/syllabus.pdf" },
  { path: "机器学习/参考/bishop-ch3.pdf" },
];
let IMP = null;

function openImport() {
  IMP = { mode: S.tag ? "under" : "root", inherit: S.tag };
  openDialog(importHtml(), { onClick: importClick });
}

function tagFor(path) {
  const dirs = path.split("/").slice(0, -1);
  const rel = IMP.mode === "root" ? dirs : dirs.slice(1);
  if (IMP.mode === "under" && IMP.inherit) return [IMP.inherit, ...rel].join("/");
  return rel.join("/") || IMP.inherit || "";
}

function importHtml() {
  const dupN = IMPORT_FILES.filter(f => f.dup).length;
  const rows = IMPORT_FILES.map(f => {
    const dirs = f.path.split("/");
    const name = dirs.pop();
    const t = tagFor(f.path);
    const mark = f.dup
      ? `<span class="mark dup">已存在 · 追加标签</span>`
      : `<span class="mark new">新增</span>`;
    return `<div class="pv"><span class="p"><span class="dir">${esc(dirs.join("/"))}/</span>${esc(name)}</span><span style="display:flex;gap:6px;align-items:center">${t ? `<span class="pill ${toneOf(t)}">${esc(t)}</span>` : '<span style="color:var(--ink3);font-size:12px">无标签</span>'}${mark}</span></div>`;
  }).join("");
  const opt = (k, title, sub) =>
    `<button class="opt ${IMP.mode === k ? "on" : ""}" data-d="mode" data-k="${k}"><span class="rd"></span><span><div class="ot">${title}</div><div class="os">${sub}</div></span></button>`;
  return `<div class="dlg-h"><h2>导入文件夹</h2><button class="icon-btn" data-close>${icon("x")}</button></div>
  <div class="dlg-b">
    <div class="drop-zone"><span class="fi">${icon("folder", 18)}</span><div><b>机器学习</b><div class="sub">~/Downloads/机器学习 · ${IMPORT_FILES.length} 个 PDF，含 3 个子文件夹</div></div><span class="sp"></span><button class="btn sm outline">换一个…</button></div>
    <div class="opts">
      ${IMP.inherit ? opt("under", `接在「${esc(IMP.inherit)}」下`, "侧栏当前选中的标签作为前缀，子文件夹往下接") : ""}
      ${opt("root", "以文件夹名为起点", `生成「机器学习/讲义」这样的标签${IMP.inherit ? `，不带「${esc(IMP.inherit)}」` : ""}`)}
      ${opt("flat", IMP.inherit ? `全部只打「${esc(IMP.inherit)}」` : "不按文件夹打标签", "忽略子文件夹结构")}
    </div>
    <div class="preview">${rows}</div>
    <div class="sum"><span>新增 <b>${IMPORT_FILES.length - dupN}</b> 份</span><span>已存在 <b>${dupN}</b> 份（内容相同，不重复建，标签追加到已有条目）</span></div>
  </div>
  <div class="dlg-f"><span class="sp"></span><button class="btn" data-close>取消</button><button class="btn primary" data-d="go">导入 ${IMPORT_FILES.length} 份</button></div>`;
}

function importClick(e, act, el) {
  if (act === "mode") {
    IMP.mode = el.dataset.k;
    setDialog(importHtml());
    return;
  }
  if (act !== "go") return;
  if (IMP.mode === "flat") IMP.mode = "flatx";
  let added = 0,
    merged = 0;
  const ids = [],
    undoTags = [];
  IMPORT_FILES.forEach((f, i) => {
    const t = IMP.mode === "flatx" ? IMP.inherit || "" : tagFor(f.path);
    if (t) ensureTag(t);
    if (f.dup) {
      const p = byId(f.dup);
      if (t && !p.tags.includes(t)) {
        p.tags.push(t);
        undoTags.push([p, t]);
      }
      merged++;
      return;
    }
    const id = `n${Date.now() % 1e6}${i}`;
    PDFS.push({
      id,
      title: "",
      file: f.path.split("/").pop(),
      tags: t ? [t] : [],
      status: "unread",
      pages: 12 + i * 5,
      page: 0,
      ann: 0,
      author: "",
      year: null,
      venue: "",
      source: "local",
      opened: null,
      index: "ing",
      missing: false,
      added: PDFS.length,
      note: "",
    });
    ids.push(id);
    added++;
  });
  IMP = null;
  closeDialog();
  render();
  toast(`新增 ${added} 份 · 合并 ${merged} 份`, {
    label: "撤销",
    run: () => {
      ids.forEach(id => PDFS.splice(PDFS.indexOf(byId(id)), 1));
      undoTags.forEach(([p, t]) => p.tags.splice(p.tags.indexOf(t), 1));
      render();
    },
  });
}
