// 事件分发、场景预设、键盘、深浅色
const PRISTINE = { pdfs: JSON.stringify(PDFS), tags: [...TAG_PATHS] };
const visibleIds = () => visible().map(p => p.id);

function toggleSel(id, e) {
  const ids = visibleIds();
  if (e.shiftKey && S.anchor) {
    const [a, b] = [ids.indexOf(S.anchor), ids.indexOf(id)].sort((x, y) => x - y);
    ids.slice(a, b + 1).forEach(x => S.sel.add(x));
  } else {
    S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id);
    S.anchor = id;
  }
  render();
}

function pickMenu(anchor, map, cur, set) {
  openPop(anchor, menu(Object.entries(map).map(([k, label]) => ({ k, label, on: k === cur }))), {
    width: 180,
    onClick: (e, k) => {
      if (!k) return;
      closePop();
      set(k);
      render();
    },
  });
}

function tagMenu(anchor, path) {
  openPop(
    anchor,
    menu([
      { k: "rename", label: "重命名", icon: "note" },
      { k: "child", label: "新建子标签", icon: "plus" },
      "-",
      { k: "del", label: "删除标签", icon: "trash", danger: true },
    ]),
    {
      width: 180,
      onClick: (e, k) => {
        if (!k) return;
        closePop();
        k === "del"
          ? deleteTag(path)
          : nameTag(k === "rename" ? path : null, k === "child" ? path : null);
      },
    }
  );
}

function nameTag(path, parent) {
  const init = path ? leafName(path) : "";
  openDialog(
    `<div class="dlg-h"><h2>${path ? "重命名标签" : parent ? `在「${esc(leafName(parent))}」下新建` : "新建标签"}</h2></div>
    <div class="dlg-b"><input class="inp" id="tn" value="${esc(init)}" placeholder="标签名，/ 分层" autofocus />
    ${path && childrenOf(path).length ? `<p style="font-size:12.5px">子标签会跟着改名。</p>` : ""}</div>
    <div class="dlg-f"><span class="sp"></span><button class="btn" data-close>取消</button><button class="btn primary" data-d="ok">${path ? "重命名" : "新建"}</button></div>`,
    {
      size: "sm",
      onClick: (e, act) => {
        if (act !== "ok") return;
        const v = document.getElementById("tn").value.trim();
        if (!v) return;
        if (path) {
          const np = [...path.split("/").slice(0, -1), v].join("/");
          const mv = t => (t === path || t.startsWith(path + "/") ? np + t.slice(path.length) : t);
          TAG_PATHS.splice(0, TAG_PATHS.length, ...new Set(TAG_PATHS.map(mv)));
          PDFS.forEach(p => {
            p.tags = [...new Set(p.tags.map(mv))];
          });
          if (S.tag) S.tag = mv(S.tag);
        } else ensureTag(parent ? `${parent}/${v}` : v);
        if (parent) S.expanded.add(parent);
        closeDialog();
        render();
      },
    }
  );
}

function deleteTag(path) {
  const n = PDFS.filter(p => hasTagUnder(p, path)).length;
  const kids = TAG_PATHS.filter(t => t.startsWith(path + "/")).length;
  openDialog(
    `<div class="dlg-h"><h2>删除标签「${esc(leafName(path))}」？</h2></div>
    <div class="dlg-b"><p>${kids ? `连同 ${kids} 个子标签一起删除。` : ""}${n} 份 PDF 会去掉这个标签，文件本身不受影响。</p></div>
    <div class="dlg-f"><span class="sp"></span><button class="btn" data-close autofocus>取消</button><button class="btn danger" data-d="ok">删除标签</button></div>`,
    {
      size: "sm",
      onClick: (e, act) => {
        if (act !== "ok") return;
        const hit = t => t === path || t.startsWith(path + "/");
        TAG_PATHS.splice(0, TAG_PATHS.length, ...TAG_PATHS.filter(t => !hit(t)));
        PDFS.forEach(p => {
          p.tags = p.tags.filter(t => !hit(t));
        });
        if (S.tag && hit(S.tag)) S.tag = null;
        closeDialog();
        render();
      },
    }
  );
}

$app.addEventListener("click", e => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const { act, id, tag, k } = el.dataset;
  e.stopPropagation();
  const sel = [...S.sel];
  switch (act) {
    case "nav-pdf":
      Object.assign(S, { route: "library", tag: null, status: "all", includeArchived: false });
      S.sel.clear();
      break;
    case "tag-pick":
      S.route = "library";
      S.tag = S.tag === tag ? null : tag;
      S.status = "all";
      S.includeArchived = false;
      S.sel.clear();
      break;
    case "tag-fold":
      S.expanded.has(tag) ? S.expanded.delete(tag) : S.expanded.add(tag);
      break;
    case "tag-menu":
      return tagMenu(el, tag);
    case "tag-new":
      return nameTag(null, null);
    case "tag-clear":
      S.tag = null;
      break;
    case "status":
      S.status = k;
      S.sel.clear();
      break;
    case "incl-arch":
      S.includeArchived = !S.includeArchived;
      break;
    case "view":
      S.view = k;
      break;
    case "source":
      return pickMenu(el, SOURCES, S.source, v => {
        S.source = v;
      });
    case "sort":
      return pickMenu(el, SORTS, S.sort, v => {
        S.sort = v;
      });
    case "add":
      return openImport();
    case "check":
      return toggleSel(id, e);
    case "item":
      return e.metaKey || e.ctrlKey || e.shiftKey || S.sel.size ? toggleSel(id, e) : openReader(id);
    case "open":
      return openReader(id);
    case "item-menu":
      return itemMenu(el, id);
    case "row-tags":
      return openTagPicker(el, [id]);
    case "b-tag":
      return openTagPicker(el, sel);
    case "b-status":
      return openPop(
        el,
        menu(
          Object.entries(STATUS)
            .filter(([s]) => s !== "archived")
            .map(([s, v]) => ({ k: s, label: `标为${v.label}` }))
        ),
        {
          width: 170,
          onClick: (ev, s) => {
            if (s) {
              closePop();
              setStatus(sel, s);
            }
          },
        }
      );
    case "b-archive":
      return setStatus(
        sel,
        sel.every(x => byId(x).status === "archived") ? "unarchive" : "archived"
      );
    case "b-index":
      return batchIndex(sel);
    case "b-bib":
      return toast(`已复制 ${sel.length} 条 BibTeX`);
    case "b-del":
      return confirmDelete(sel);
    case "b-cancel":
      S.sel.clear();
      break;
    case "back":
      S.route = "library";
      break;
    case "rd-info":
      return openReaderPop(el);
    case "rd-edit":
      return openInfo(S.readerId);
    case "rd-prev":
      return gotoPage(byId(S.readerId).page - 1);
    case "rd-next":
      return gotoPage(byId(S.readerId).page + 1);
    case "rd-last":
      return gotoPage(byId(S.readerId).pages);
    default:
      return;
  }
  render();
});

$app.addEventListener("input", e => {
  if (e.target.id !== "q") return;
  S.query = e.target.value;
  document.getElementById("scroll").innerHTML = renderBody();
  const chips = document.querySelector(".chips");
  const tmp = document.createElement("div");
  tmp.innerHTML = renderChips();
  chips.replaceWith(tmp.querySelector(".chips"));
});

document.addEventListener("keydown", e => {
  const typing = e.target.matches?.("input,textarea");
  if (e.key === "Escape") {
    if (closePop() || closeDialog()) return;
    if (S.sel.size) {
      S.sel.clear();
      render();
    }
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "a" && !typing && S.route === "library" && !OV.dlg) {
    e.preventDefault();
    visibleIds().forEach(id => S.sel.add(id));
    render();
  }
});

function reset() {
  closePop();
  closeDialog();
  PDFS.splice(0, PDFS.length, ...JSON.parse(PRISTINE.pdfs));
  TAG_PATHS.splice(0, TAG_PATHS.length, ...PRISTINE.tags);
  Object.assign(S, {
    route: "library",
    readerId: null,
    tag: null,
    status: "all",
    query: "",
    view: "cover",
    source: "all",
    sort: "opened",
    includeArchived: false,
    anchor: null,
  });
  S.sel.clear();
  S.expanded = new Set(["课程", "课程/机器学习", "论文"]);
}

const SCENES = {
  browse: () => {},
  tag: () => {
    S.tag = "课程/操作系统";
  },
  archived: () => {
    S.tag = "课程/编译原理";
  },
  batch: () => {
    S.tag = "论文";
    ["p16", "p17", "p19", "p22"].forEach(id => S.sel.add(id));
  },
  list: () => {
    S.view = "list";
  },
  info: () => {
    S.tag = "论文";
    S.view = "list";
    render();
    openInfo("p16", { lookup: "arXiv:2305.10601" });
    return true;
  },
  import: () => {
    S.tag = "课程";
    render();
    openImport();
    return true;
  },
  reader: () => {
    S.route = "reader";
    S.readerId = "p16";
  },
};

document.getElementById("scenes").addEventListener("click", e => {
  const b = e.target.closest("[data-scene]");
  if (!b) return;
  document.querySelectorAll("#scenes button").forEach(x => x.classList.toggle("on", x === b));
  reset();
  if (!SCENES[b.dataset.scene]()) render();
});

document.getElementById("mode").addEventListener("click", e => {
  const dark = document.documentElement.dataset.mode !== "dark";
  document.documentElement.dataset.mode = dark ? "dark" : "light";
  e.currentTarget.textContent = dark ? "浅色" : "深色";
});

render();
