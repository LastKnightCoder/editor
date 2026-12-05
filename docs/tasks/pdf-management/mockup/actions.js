// 状态转换、批量操作、标签选择器、菜单。
function unarchivedStatus(p) {
  if (p.opened == null && !p.page) return "unread";
  return p.page >= p.pages && p.pages > 1 ? "done" : "reading";
}

function setStatus(ids, k) {
  const snap = ids.map(id => [byId(id), byId(id).status]);
  snap.forEach(([p]) => {
    p.status = k === "unarchive" ? unarchivedStatus(p) : k;
  });
  const text =
    k === "unarchive" ? `已取消归档 ${ids.length} 份` : `${ids.length} 份标为${STATUS[k].label}`;
  render();
  toast(text, {
    label: "撤销",
    run: () => {
      snap.forEach(([p, s]) => {
        p.status = s;
      });
      render();
    },
  });
}

// 三态：全有 / 部分有 / 无。点一次：部分或无 → 全加；全有 → 全移除
function openTagPicker(anchor, ids, align = "left") {
  let q = "";
  const html = () => {
    const list = TAG_PATHS.filter(t => !q || t.toLowerCase().includes(q.toLowerCase()));
    const rows = list
      .map(t => {
        const n = ids.filter(id => byId(id).tags.includes(t)).length;
        const st = n === 0 ? false : n === ids.length ? true : "mix";
        const depth = t.split("/").length - 1;
        return `<button class="mi" data-mi="t:${esc(t)}" style="padding-left:${10 + depth * 14}px">${ckBox(st)}<span>${esc(leafName(t))}</span>${st === "mix" ? `<em>${n}/${ids.length}</em>` : ""}</button>`;
      })
      .join("");
    const create =
      q && !TAG_PATHS.includes(q)
        ? `<div class="sep"></div><button class="mi" data-mi="new">${icon("plus", 15)}<span>新建「${esc(q)}」</span></button>`
        : "";
    return `<input class="inp" id="tp-q" placeholder="搜索或新建，/ 分层" value="${esc(q)}" /><div class="pop-scroll">${rows || '<div class="pt">没有匹配的标签</div>'}</div>${create}`;
  };
  const refresh = () => {
    const el = $pop.querySelector(".pop");
    el.innerHTML = html();
    const inp = el.querySelector("#tp-q");
    inp.focus();
    inp.setSelectionRange(q.length, q.length);
  };
  const toggle = t => {
    const all = ids.every(id => byId(id).tags.includes(t));
    ids.forEach(id => {
      const p = byId(id);
      if (all) p.tags = p.tags.filter(x => x !== t);
      else if (!p.tags.includes(t)) p.tags.push(t);
    });
  };
  openPop(anchor, html(), {
    width: 260,
    align,
    onClick: (e, k) => {
      if (!k) return;
      if (k === "new") {
        ensureTag(q);
        toggle(q);
        q = "";
      } else toggle(k.slice(2));
      const keep = OV.pop.anchor;
      render();
      // 重新渲染后锚点被替换，挂到新节点上保持弹层不跳
      OV.pop.anchor =
        document.querySelector(
          `[data-act="${keep.dataset.act}"]${keep.dataset.id ? `[data-id="${keep.dataset.id}"]` : ""}`
        ) || keep;
      OV.pop.anchor.classList.add("open");
      refresh();
    },
    onInput: e => {
      q = e.target.value.trim();
      refresh();
    },
  });
  $pop.querySelector("#tp-q").focus();
}

function confirmDelete(ids) {
  const ann = ids.reduce((s, id) => s + byId(id).ann, 0);
  const one = ids.length === 1 ? `「${esc(titleOf(byId(ids[0])))}」` : `${ids.length} 份 PDF`;
  openDialog(
    `<div class="dlg-h"><h2>删除 ${one}？</h2></div>
    <div class="dlg-b"><p>${ann ? `连同 <b>${ann}</b> 条批注和高亮一起删除，` : ""}本地文件移到废纸篓。这一步不能撤销。</p></div>
    <div class="dlg-f"><span class="sp"></span><button class="btn" data-close autofocus>取消</button><button class="btn danger" data-d="del">删除</button></div>`,
    {
      size: "sm",
      onClick: (e, act) => {
        if (act !== "del") return;
        ids.forEach(id => PDFS.splice(PDFS.indexOf(byId(id)), 1));
        S.sel.clear();
        closeDialog();
        render();
        toast(`已删除 ${ids.length} 份`);
      },
    }
  );
}

function batchIndex(ids) {
  const todo = ids.filter(id => byId(id).index === "no" && !byId(id).missing);
  todo.forEach(id => {
    byId(id).index = "ing";
  });
  const skip = ids.length - todo.length;
  render();
  toast(
    todo.length
      ? `${todo.length} 份加入索引队列${skip ? ` · 跳过 ${skip} 份（已就绪或缺失）` : ""}`
      : "选中的都已就绪或文件缺失，没有要建的"
  );
}

function itemMenu(anchor, id) {
  const p = byId(id);
  const st = ["unread", "reading", "done"].map(k => ({
    k: `s:${k}`,
    label: `标为${STATUS[k].label}`,
    on: p.status === k,
  }));
  openPop(
    anchor,
    menu([
      { k: "open", label: "打开", icon: "book" },
      { k: "info", label: "PDF 信息…", icon: "info" },
      { k: "tags", label: "打标签", icon: "tag" },
      "-",
      ...st,
      { k: "arch", label: p.status === "archived" ? "取消归档" : "归档", icon: "archive" },
      "-",
      { k: "bib", label: "复制 BibTeX", icon: "copy" },
      { k: "del", label: "删除", icon: "trash", danger: true },
    ]),
    {
      align: "right",
      width: 200,
      onClick: (e, k) => {
        if (!k) return;
        if (k === "tags") return openTagPicker(anchor, [id], "right");
        closePop();
        if (k === "open") openReader(id);
        else if (k === "info") openInfo(id);
        else if (k.startsWith("s:")) setStatus([id], k.slice(2));
        else if (k === "arch") setStatus([id], p.status === "archived" ? "unarchive" : "archived");
        else if (k === "bib") toast("已复制 1 条 BibTeX");
        else if (k === "del") confirmDelete([id]);
      },
    }
  );
}
