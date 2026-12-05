// PDF 信息弹窗（DOI / arXiv 识别、BibTeX）、删除确认、三态标签选择器
const LOOKUP = {
  2305.10601: {
    title: "Tree of Thoughts: Deliberate Problem Solving with Large Language Models",
    author:
      "Shunyu Yao, Dian Yu, Jeffrey Zhao, Izhak Shafran, Thomas L. Griffiths, Yuan Cao, Karthik Narasimhan",
    year: 2023,
    venue: "NeurIPS",
    doi: "10.48550/arXiv.2305.10601",
  },
};
const FIELDS = [
  ["title", "标题"],
  ["author", "作者"],
  ["year", "年份"],
  ["venue", "出处"],
];
let INFO = null;

function bibOf(p) {
  const key = `${(p.author || "anon").split(/[ ,]/)[0].toLowerCase()}${p.year || ""}${(titleOf(p).match(/[A-Za-z]+/) || ["doc"])[0].toLowerCase()}`;
  const lines = [
    `  title = {${titleOf(p)}}`,
    p.author && `  author = {${p.author.replace(/,\s*/g, " and ").replace(/ 等$/, " and others")}}`,
    p.year && `  year = {${p.year}}`,
    p.venue && `  booktitle = {${p.venue}}`,
    p.doi && `  doi = {${p.doi}}`,
  ].filter(Boolean);
  return `@inproceedings{${key},\n${lines.join(",\n")}\n}`;
}

function parseBib(text) {
  const out = {};
  const get = k => (text.match(new RegExp(`${k}\\s*=\\s*[{"]([^}"]+)`, "i")) || [])[1];
  if (get("title")) out.title = get("title");
  if (get("author"))
    out.author = get("author")
      .split(/\s+and\s+/)
      .join(", ");
  if (get("year")) out.year = Number(get("year"));
  const v = get("booktitle") || get("journal") || get("publisher");
  if (v) out.venue = v;
  return out;
}

function openInfo(id, { lookup = "" } = {}) {
  const p = byId(id);
  INFO = {
    id,
    draft: {
      title: p.title,
      author: p.author,
      year: p.year ?? "",
      venue: p.venue,
      note: p.note,
      status: p.status,
      tags: [...p.tags],
      doi: p.doi || "",
    },
    lookup,
    phase: "idle",
    diff: null,
    overwrite: false,
    picks: {},
  };
  openDialog(infoHtml(), { onClick: infoClick, onInput: infoInput });
}

function infoHtml() {
  const p = byId(INFO.id),
    d = INFO.draft;
  const tagPills = d.tags
    .map(
      (t, i) =>
        `<span class="pill ${toneOf(t)}">${esc(t)}<span class="x" data-d="tag-x" data-i="${i}">${icon("x", 11)}</span></span>`
    )
    .join("");
  const sugg = TAG_PATHS.filter(t => !d.tags.includes(t) && childrenOf(t).length === 0)
    .slice(0, 6)
    .map(t => `<button data-d="tag-add" data-t="${esc(t)}">${esc(t)}</button>`)
    .join("");
  const st = Object.entries(STATUS)
    .map(
      ([k, v]) =>
        `<button class="${d.status === k ? "on" : ""}" data-d="st" data-k="${k}"><span class="sd ${k}"></span>${v.label}</button>`
    )
    .join("");
  return `<div class="dlg-h"><h2>PDF 信息</h2><span class="sub">${esc(p.file)}</span><button class="icon-btn" data-close>${icon("x")}</button></div>
  <div class="dlg-b">
    <div class="fld"><label>DOI / arXiv</label><div class="lookup">
      <input class="inp mono" id="lk" placeholder="10.xxxx/… 或 arXiv:2305.10601" value="${esc(INFO.lookup)}" />
      <button class="btn outline" data-d="lookup" ${INFO.phase === "loading" ? "disabled" : ""}>${INFO.phase === "loading" ? '<span class="spin"></span>识别中' : icon("wand", 14) + "识别补全"}</button>
      <button class="btn" data-d="scan" title="扫描前 2 页文本">${icon("doc", 14)}从首页提取</button></div></div>
    ${INFO.phase === "err" ? `<div class="fld"><span></span><span class="err">没识别出来：网络不可用或编号不存在。已填的内容照常保存。</span></div>` : ""}
    ${INFO.diff ? diffHtml() : ""}
    <div class="fld"><label>标题</label><input class="inp" data-f="title" placeholder="${esc(p.file.replace(/\.pdf$/i, ""))}" value="${esc(d.title)}" /></div>
    <div class="fld top"><label>标签</label><div><div class="tag-inp">${tagPills}<input id="tagq" placeholder="${d.tags.length ? "" : "输入标签，/ 分层"}" /></div><div class="sugg">${sugg}</div></div></div>
    <div class="fld"><label>阅读状态</label><div class="seg">${st}</div></div>
    <div class="fld"><label>作者</label><input class="inp" data-f="author" value="${esc(d.author)}" /></div>
    <div class="row2"><div class="fld"><label>年份</label><input class="inp" data-f="year" value="${esc(d.year)}" /></div>
      <div class="fld" style="grid-template-columns:44px 1fr"><label>出处</label><input class="inp" data-f="venue" placeholder="会议 / 期刊 / 课程" value="${esc(d.venue)}" /></div></div>
    <div class="fld top"><label>备注</label><textarea class="inp" data-f="note" rows="2" placeholder="一句话记下为什么读它">${esc(d.note)}</textarea></div>
    <dl class="facts"><dt>原文件名</dt><dd class="mono">${esc(p.file)}</dd><dt>页数</dt><dd>${p.pages} 页</dd>
      <dt>位置</dt><dd class="mono">${p.source === "remote" ? "https://arxiv.org/pdf/" + esc(p.file) : "~/Library/Tau/pdfs/" + esc(p.file)}</dd>
      <dt>AI 索引</dt><dd><span class="idx ${p.index}"></span>${{ ok: "已就绪", ing: "建立中", no: "未建立" }[p.index]}</dd></dl>
  </div>
  <div class="dlg-f"><button class="btn sm" data-d="bib-copy">${icon("copy", 14)}复制 BibTeX</button><button class="btn sm" data-d="bib-paste">${icon("paste", 14)}粘贴 BibTeX 填充</button>
    <span class="sp"></span><button class="btn" data-close>取消</button><button class="btn primary" data-d="save">保存</button></div>`;
}

function diffHtml() {
  const rows = INFO.diff
    .map(({ k, label, old, val }) => {
      const same = String(old) === String(val);
      const on = !same && INFO.picks[k];
      return `<div class="dr ${same ? "same" : on ? "" : "off"}" data-d="${same ? "" : "pick"}" data-k="${k}">${same ? `<span style="color:var(--ink3)">${icon("check", 13)}</span>` : ckBox(on)}
      <span class="k">${label}</span><span class="old ${old === "" ? "empty-v" : ""}">${old === "" ? "空" : esc(old)}</span><span class="new">${esc(val)}</span></div>`;
    })
    .join("");
  return `<div class="diff"><div class="diff-h">${icon("check", 14)}<b>识别到 arXiv:2305.10601</b><span>勾选要填入的字段</span><span class="sp"></span>
    <button class="drop" data-d="ow">${ckBox(INFO.overwrite)}<span style="margin-left:4px">覆盖已填字段</span></button></div>${rows}
    <div class="pop-f" style="padding:6px 10px 10px"><button class="btn sm" data-d="diff-x">忽略</button><button class="btn sm primary" data-d="apply">填入勾选项</button></div></div>`;
}

function buildDiff(found) {
  const d = INFO.draft;
  INFO.diff = FIELDS.map(([k, label]) => ({ k, label, old: d[k] ?? "", val: found[k] }));
  INFO.found = found;
  INFO.picks = {};
  INFO.diff.forEach(({ k, old, val }) => {
    INFO.picks[k] = String(old) !== String(val) && (INFO.overwrite || old === "");
  });
}

function infoClick(e, act, el) {
  const d = INFO.draft;
  if (act === "lookup" || act === "scan") {
    if (act === "scan") INFO.lookup = "arXiv:2305.10601";
    const id = (INFO.lookup.match(/\d{4}\.\d{4,5}/) || [])[0];
    INFO.phase = "loading";
    setDialog(infoHtml());
    setTimeout(() => {
      if (!INFO) return;
      const f = LOOKUP[id];
      INFO.phase = f ? "idle" : "err";
      if (f) buildDiff(f);
      setDialog(infoHtml());
    }, 700);
    return;
  }
  if (act === "pick") INFO.picks[el.dataset.k] = !INFO.picks[el.dataset.k];
  else if (act === "ow") {
    INFO.overwrite = !INFO.overwrite;
    buildDiff(INFO.found);
  } else if (act === "diff-x") INFO.diff = null;
  else if (act === "apply") {
    INFO.diff.forEach(({ k, val }) => {
      if (INFO.picks[k]) d[k] = val;
    });
    d.doi = INFO.found.doi;
    INFO.diff = null;
  } else if (act === "st") d.status = el.dataset.k;
  else if (act === "tag-x") d.tags.splice(Number(el.dataset.i), 1);
  else if (act === "tag-add") d.tags.push(el.dataset.t);
  else if (act === "bib-copy") return toast("已复制 1 条 BibTeX");
  else if (act === "bib-paste") {
    Object.assign(d, parseBib(bibOf({ ...LOOKUP["2305.10601"], file: "" })));
    toast("已从剪贴板 BibTeX 填入 4 个字段");
  } else if (act === "save") return saveInfo();
  else return;
  setDialog(infoHtml());
}

function infoInput(e) {
  if (e.target.dataset.f) INFO.draft[e.target.dataset.f] = e.target.value;
  if (e.target.id === "lk") INFO.lookup = e.target.value;
}

function saveInfo() {
  const p = byId(INFO.id),
    d = INFO.draft;
  d.tags.forEach(ensureTag);
  Object.assign(p, {
    title: d.title.trim(),
    author: d.author,
    year: d.year === "" ? null : Number(d.year) || d.year,
    venue: d.venue,
    note: d.note,
    status: d.status,
    tags: d.tags,
    doi: d.doi,
  });
  INFO = null;
  closeDialog();
  render();
  toast("已保存 · 不改动更新时间");
}
