/* 侧栏层级标签树 + 一整张纸库视图（继续观看条 / 浏览卡片 / 高密度列表 / 异常空态） */
(function () {
  const MM = (window.MM = window.MM || {});

  /* 构建侧栏层级标签树 */
  MM.buildTagTree = function () {
    const root = { children: {} };
    MM.state.items.forEach(function (it) {
      if (it.status === "archived") return;
      const seenPrefix = new Set();
      it.tags.forEach(function (full) {
        const parts = full.split("/").filter(Boolean);
        let cur = root;
        let acc = "";
        parts.forEach(function (seg) {
          acc = acc ? acc + "/" + seg : seg;
          if (!cur.children[seg]) {
            cur.children[seg] = { name: seg, path: acc, count: 0, children: {} };
          }
          if (!seenPrefix.has(acc)) {
            cur.children[seg].count += 1;
            seenPrefix.add(acc);
          }
          cur = cur.children[seg];
        });
      });
    });
    return root.children;
  };

  /* 筛选与排序 */
  MM.getFilteredItems = function () {
    const f = MM.state.filter;
    const q = (f.q || "").trim().toLowerCase();
    const list = MM.state.items.filter(function (it) {
      if (f.status === "all") {
        if (it.status === "archived") return false;
      } else if (it.status !== f.status) {
        return false;
      }
      if (f.kind !== "all" && it.kind !== f.kind) return false;
      if (f.onlyNoNotes && it.notes.length > 0) return false;
      if (f.tag) {
        const hit = it.tags.some(function (t) {
          return t === f.tag || t.indexOf(f.tag + "/") === 0;
        });
        if (!hit) return false;
      }
      if (q) {
        const hay = [it.title, it.author, it.venue, it.memo, it.tags.join(" ")]
          .join(" ")
          .toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });

    list.sort(function (a, b) {
      if (f.sort === "duration") return (b.duration || 0) - (a.duration || 0);
      if (f.sort === "notes") return b.notes.length - a.notes.length;
      if (f.sort === "title") return a.title.localeCompare(b.title, "zh-CN");
      return (b.lastOpen || 0) - (a.lastOpen || 0);
    });
    return list;
  };

  /* 音频真实峰值波形 SVG */
  MM.renderWaveSvg = function (peaks, progressRatio, height) {
    const arr =
      peaks && peaks.length ? peaks : [0.3, 0.5, 0.7, 0.4, 0.8, 0.5, 0.35, 0.6, 0.45, 0.75];
    const h = height || 48;
    const step = 100 / arr.length;
    const bars = arr
      .map(function (v, idx) {
        const bh = Math.max(4, Math.round(v * (h - 6)));
        const y = Math.round((h - bh) / 2);
        const x = (idx * step + step * 0.18).toFixed(2);
        const w = Math.max(0.6, step * 0.62).toFixed(2);
        const passed = progressRatio > 0 && idx / arr.length <= progressRatio;
        const fill = passed ? "var(--accent)" : "var(--ink3)";
        const op = passed ? "0.92" : "0.42";
        return (
          '<rect x="' +
          x +
          '%" y="' +
          y +
          '" width="' +
          w +
          '%" height="' +
          bh +
          '" rx="1.5" fill="' +
          fill +
          '" opacity="' +
          op +
          '"/>'
        );
      })
      .join("");
    return (
      '<svg class="wave-preview" viewBox="0 0 100 ' +
      h +
      '" preserveAspectRatio="none">' +
      bars +
      "</svg>"
    );
  };

  /* 侧栏渲染 */
  MM.renderSidebar = function () {
    const s = MM.state;
    const activeCount = s.items.filter(function (i) {
      return i.status !== "archived";
    }).length;
    const tree = MM.buildTagTree();

    function renderNodes(map, depth) {
      return Object.keys(map)
        .sort(function (a, b) {
          return a.localeCompare(b, "zh-CN");
        })
        .map(function (k) {
          const node = map[k];
          const hasKids = Object.keys(node.children).length > 0;
          const expanded = s.expandedTags.has(node.path);
          const active = s.route === "library" && s.filter.tag === node.path;
          return (
            '<div class="tag-row' +
            (active ? " on" : "") +
            '" style="padding-left:' +
            (6 + depth * 12) +
            'px" ' +
            'data-tag-select="' +
            MM.esc(node.path) +
            '" data-tag-drop="' +
            MM.esc(node.path) +
            '">' +
            '<span class="twisty" data-tag-toggle="' +
            MM.esc(node.path) +
            '">' +
            (hasKids ? MM.ic(expanded ? "chevD" : "chevR", "sm") : "") +
            "</span>" +
            MM.ic("tag", "sm") +
            '<span class="tag-label">' +
            MM.esc(node.name) +
            "</span>" +
            '<span class="nav-cnt">' +
            node.count +
            "</span>" +
            '<button class="icon-btn sm tag-more" type="button" data-tag-menu="' +
            MM.esc(node.path) +
            '" title="管理标签">' +
            MM.ic("more", "sm") +
            "</button>" +
            "</div>" +
            (hasKids && expanded ? renderNodes(node.children, depth + 1) : "")
          );
        })
        .join("");
    }

    return (
      '<aside class="side' +
      (s.sideCollapsed ? " collapsed" : "") +
      '">' +
      '<div class="side-brand">' +
      '<div class="brand-name"><span class="brand-dot">T</span><span>Tau 知识库</span></div>' +
      '<button class="icon-btn sm" type="button" data-act="toggle-side" title="折叠侧栏">' +
      MM.ic("sidebar", "sm") +
      "</button>" +
      "</div>" +
      '<div class="nav-sec">' +
      '<button class="nav-item" type="button" data-act="fake-nav" data-label="全部笔记">' +
      MM.ic("note") +
      '<span>全部笔记</span><span class="nav-cnt">128</span></button>' +
      '<button class="nav-item" type="button" data-act="fake-nav" data-label="项目">' +
      MM.ic("project") +
      '<span>项目</span><span class="nav-cnt">3</span></button>' +
      "</div>" +
      '<div class="nav-sec">' +
      '<div class="nav-sec-title">学习资料</div>' +
      '<button class="nav-item" type="button" data-act="fake-nav" data-label="PDF 文献库">' +
      MM.ic("pdf") +
      '<span>PDF 文献</span><span class="nav-cnt">42</span></button>' +
      '<button class="nav-item' +
      (s.filter.tag === "" ? " on" : "") +
      '" type="button" data-act="go-library">' +
      MM.ic("video") +
      '<span>音视频</span><span class="nav-cnt">' +
      activeCount +
      "</span>" +
      "</button>" +
      '<div class="tag-tree">' +
      renderNodes(tree, 0) +
      '<button class="tag-add-btn" type="button" data-act="new-sidebar-tag">' +
      MM.ic("plus", "sm") +
      "<span>新建标签</span></button>" +
      "</div>" +
      "</div>" +
      "</aside>"
    );
  };

  /* 浏览卡片 */
  function renderCard(it, selected) {
    const pct = it.duration ? Math.min(100, Math.round((it.position / it.duration) * 100)) : 0;
    const isVideo = it.kind === "video";
    const srcIco =
      it.sourceKind === "plugin"
        ? "plugin"
        : it.sourceKind === "remote"
          ? "globe"
          : it.sourceKind === "recording"
            ? "mic"
            : "folder";
    const statusFlag = it.sourceMissing
      ? '<span class="cover-status-flag" style="background:var(--danger-soft);color:var(--danger)">源文件缺失</span>'
      : it.pluginDisabled
        ? '<span class="cover-status-flag" style="background:var(--warn-soft);color:var(--warn)">插件未启用</span>'
        : it.transcriptStatus === "transcribing"
          ? '<span class="cover-status-flag" style="background:var(--info-soft);color:var(--info)">转写中 ' +
            (it.transcribePct || 50) +
            "%</span>"
          : it.status === "done"
            ? '<span class="cover-status-flag" style="background:var(--ok-soft);color:var(--ok)">' +
              MM.statusLabel("done", it.kind) +
              "</span>"
            : "";

    const coverContent = isVideo
      ? '<div class="m-cover-art" style="background:linear-gradient(135deg,hsl(' +
        (it.hue || 24) +
        " 34% 25%),hsl(" +
        ((it.hue || 24) + 18) +
        ' 28% 16%));color:#f5ede0">' +
        '<div style="font-size:10px;opacity:.68;letter-spacing:.04em">' +
        MM.esc(it.venue || "VIDEO") +
        "</div>" +
        '<div style="font-size:12px;font-weight:600;line-height:1.35;opacity:.92;padding-bottom:14px">' +
        MM.esc(it.title.slice(0, 26)) +
        "</div>" +
        "</div>"
      : '<div class="m-cover-art">' +
        '<div style="font-size:10.5px;color:var(--ink3);display:flex;justify-content:space-between">' +
        "<span>" +
        MM.esc(it.venue || "音频") +
        "</span>" +
        "<span>" +
        (it.speakers && it.speakers.length ? it.speakers.length + " 位说话人" : "单轨") +
        "</span>" +
        "</div>" +
        MM.renderWaveSvg(it.peaks, it.duration ? it.position / it.duration : 0, 44) +
        '<div style="height:10px"></div>' +
        "</div>";

    return (
      '<article class="m-card' +
      (selected ? " sel" : "") +
      '" draggable="true" data-card-id="' +
      it.id +
      '">' +
      '<div class="m-cover' +
      (isVideo ? "" : " audio-face") +
      '">' +
      coverContent +
      statusFlag +
      '<span class="cover-src">' +
      MM.ic(srcIco, "sm") +
      MM.esc(it.sourceLabel) +
      "</span>" +
      '<span class="cover-pill">' +
      MM.fmtTime(it.duration) +
      "</span>" +
      '<div class="card-chk-wrap"><button class="chk' +
      (selected ? " on" : "") +
      '" type="button" data-check-id="' +
      it.id +
      '" title="选择">' +
      (selected ? MM.ic("check", "sm") : "") +
      "</button></div>" +
      '<button class="card-menu-btn" type="button" data-item-menu="' +
      it.id +
      '" title="更多操作">' +
      MM.ic("more", "sm") +
      "</button>" +
      (pct > 0 ? '<div class="cover-prog"><i style="width:' + pct + '%"></i></div>' : "") +
      "</div>" +
      '<div class="m-card-body">' +
      '<h4 class="m-card-title">' +
      MM.esc(it.title) +
      "</h4>" +
      '<div class="m-card-foot">' +
      '<span class="m-card-sub">' +
      MM.esc(it.author || it.venue || "未填讲者") +
      "</span>" +
      '<span class="m-card-stats">' +
      (it.linkedProjects.length
        ? '<span class="stat-pair" title="已关联项目">' +
          MM.ic("project", "sm") +
          it.linkedProjects.length +
          "</span>"
        : "") +
      '<span class="stat-pair" title="笔记数">' +
      MM.ic("note", "sm") +
      it.notes.length +
      "</span>" +
      "</span>" +
      "</div>" +
      "</div>" +
      "</article>"
    );
  }

  /* 高密度列表视图 */
  function renderListTable(items) {
    const allSel =
      items.length > 0 &&
      items.every(function (i) {
        return MM.state.selected.has(i.id);
      });
    const rows = items
      .map(function (it) {
        const sel = MM.state.selected.has(it.id);
        const pct = it.duration ? Math.min(100, Math.round((it.position / it.duration) * 100)) : 0;
        const tagsHtml =
          it.tags
            .slice(0, 2)
            .map(function (t) {
              return '<span class="tag-chip ' + MM.tagColor(t) + '">' + MM.esc(t) + "</span>";
            })
            .join("") +
          (it.tags.length > 2
            ? '<span class="tag-chip" style="background:var(--hover);color:var(--ink2)">+' +
              (it.tags.length - 2) +
              "</span>"
            : "");
        const hint = it.sourceMissing
          ? '<span class="stat-warn">源文件缺失</span>'
          : it.pluginDisabled
            ? '<span style="color:var(--warn)">插件未启用</span>'
            : it.transcriptStatus === "transcribing"
              ? '<span style="color:var(--info)">转写中 ' + (it.transcribePct || 50) + "%</span>"
              : MM.esc(it.author || it.venue || "");

        return (
          '<tr class="row-item' +
          (sel ? " sel" : "") +
          '" data-card-id="' +
          it.id +
          '">' +
          '<td><button class="chk' +
          (sel ? " on" : "") +
          '" type="button" data-check-id="' +
          it.id +
          '">' +
          (sel ? MM.ic("check", "sm") : "") +
          "</button></td>" +
          '<td><div class="list-title-cell">' +
          '<span class="kind-ico">' +
          MM.ic(it.kind === "video" ? "video" : "wave", "sm") +
          "</span>" +
          '<div><div class="list-title-main">' +
          MM.esc(it.title) +
          "</div>" +
          '<div class="list-title-sub">' +
          hint +
          (it.linkedProjects.length ? " · 关联 " + it.linkedProjects.length + " 个项目" : "") +
          "</div></div>" +
          "</div></td>" +
          '<td style="color:var(--ink2);white-space:nowrap">' +
          MM.esc(it.sourceLabel) +
          "</td>" +
          '<td style="font-variant-numeric:tabular-nums;white-space:nowrap">' +
          MM.fmtTime(it.duration) +
          "</td>" +
          '<td class="prog-cell"><div class="prog-pct">' +
          pct +
          '%</div><div class="mini-prog"><i style="width:' +
          pct +
          '%"></i></div></td>' +
          '<td><div class="tag-list">' +
          (tagsHtml || '<span style="color:var(--ink3)">—</span>') +
          "</div></td>" +
          '<td><span class="status-badge st-' +
          it.status +
          '"><span class="dot"></span>' +
          MM.statusLabel(it.status, it.kind) +
          "</span></td>" +
          '<td style="font-variant-numeric:tabular-nums">' +
          it.notes.length +
          "</td>" +
          '<td style="color:var(--ink3);white-space:nowrap">' +
          MM.esc(it.updated) +
          "</td>" +
          '<td><button class="icon-btn sm" type="button" data-item-menu="' +
          it.id +
          '">' +
          MM.ic("more", "sm") +
          "</button></td>" +
          "</tr>"
        );
      })
      .join("");

    return (
      '<table class="list-table">' +
      "<thead><tr>" +
      '<th style="width:28px"><button class="chk' +
      (allSel ? " on" : "") +
      '" type="button" data-act="toggle-all">' +
      (allSel ? MM.ic("check", "sm") : "") +
      "</button></th>" +
      '<th>标题</th><th>来源</th><th>时长</th><th>进度</th><th>标签</th><th>状态</th><th>笔记</th><th>更新</th><th style="width:32px"></th>' +
      "</tr></thead><tbody>" +
      rows +
      "</tbody></table>"
    );
  }

  /* 渲染整个库页 */
  MM.renderLibrary = function () {
    const s = MM.state;
    const f = s.filter;
    const items = MM.getFilteredItems();
    const selCount = s.selected.size;

    const counts = { all: 0, unwatched: 0, watching: 0, done: 0, archived: 0 };
    s.items.forEach(function (it) {
      counts[it.status] = (counts[it.status] || 0) + 1;
      if (it.status !== "archived") counts.all += 1;
    });

    const title = f.tag ? "标签 · " + f.tag : "音视频笔记";
    const showContinue =
      !f.tag &&
      f.status === "all" &&
      f.kind === "all" &&
      !f.q &&
      !f.onlyNoNotes &&
      selCount === 0 &&
      s.edgeDemo === "none";
    const contItems = s.items
      .filter(function (i) {
        return i.status === "watching" && !i.sourceMissing;
      })
      .slice(0, 3);

    const toolbarInner =
      selCount > 0
        ? '<div class="batch-bar">' +
          '<div class="batch-left">' +
          '<button class="chk on" type="button" data-act="clear-sel">' +
          MM.ic("minus", "sm") +
          "</button>" +
          '<span class="batch-count">已选 ' +
          selCount +
          " 项</span>" +
          '<button class="btn xs ghost" type="button" data-act="toggle-all">全选当前 (' +
          items.length +
          ")</button>" +
          "</div>" +
          '<div class="batch-right">' +
          '<button class="btn xs" type="button" data-act="batch-tags">' +
          MM.ic("tag", "sm") +
          "改标签</button>" +
          '<button class="btn xs" type="button" data-act="batch-status">' +
          MM.ic("clock", "sm") +
          "改状态</button>" +
          '<button class="btn xs" type="button" data-act="batch-transcribe">' +
          MM.ic("spark", "sm") +
          "批量转写</button>" +
          '<button class="btn xs" type="button" data-act="batch-link">' +
          MM.ic("project", "sm") +
          "加入项目</button>" +
          '<button class="btn xs danger-soft" type="button" data-act="batch-delete">' +
          MM.ic("trash", "sm") +
          "删除</button>" +
          "</div></div>"
        : '<div class="filter-left">' +
          '<div class="seg">' +
          ["all", "video", "audio"]
            .map(function (k) {
              const lb = k === "all" ? "全部" : k === "video" ? "视频" : "音频";
              return (
                '<button class="seg-btn' +
                (f.kind === k ? " on" : "") +
                '" type="button" data-filter-kind="' +
                k +
                '">' +
                lb +
                "</button>"
              );
            })
            .join("") +
          "</div>" +
          [
            ["all", "全部", counts.all],
            ["unwatched", "未看/未听", counts.unwatched],
            ["watching", "在看/在听", counts.watching],
            ["done", "已完成", counts.done],
            ["archived", "归档", counts.archived],
          ]
            .map(function (pair) {
              return (
                '<button class="chip' +
                (f.status === pair[0] ? " on" : "") +
                '" type="button" data-filter-status="' +
                pair[0] +
                '">' +
                pair[1] +
                '<span class="cnt">' +
                pair[2] +
                "</span></button>"
              );
            })
            .join("") +
          '<button class="chip' +
          (f.onlyNoNotes ? " on" : "") +
          '" type="button" data-act="toggle-no-notes">无笔记</button>' +
          "</div>" +
          '<div class="filter-right">' +
          '<div class="search-box">' +
          MM.ic("search", "sm") +
          '<input class="inp sm" id="lib-search" placeholder="搜索标题、讲者、标签…" value="' +
          MM.esc(f.q) +
          '">' +
          "</div>" +
          MM.renderSelect({
            key: "lib-sort",
            sizeCls: "sm",
            ariaLabel: "排序",
            value: f.sort,
            options: [
              { value: "recent", label: "最近打开" },
              { value: "notes", label: "笔记最多" },
              { value: "duration", label: "时长最长" },
              { value: "title", label: "标题 A–Z" },
            ],
          }) +
          '<div class="seg">' +
          '<button class="seg-btn' +
          (s.viewMode === "grid" ? " on" : "") +
          '" type="button" data-view-mode="grid" title="浏览视图">' +
          MM.ic("grid", "sm") +
          "</button>" +
          '<button class="seg-btn' +
          (s.viewMode === "list" ? " on" : "") +
          '" type="button" data-view-mode="list" title="列表视图">' +
          MM.ic("list", "sm") +
          "</button>" +
          "</div></div>";

    /* 异常与空态演示提示条 */
    let edgeBanner = "";
    if (s.edgeDemo === "states") {
      edgeBanner =
        '<div class="banner danger">' +
        "<span>" +
        MM.ic("warn", "sm") +
        " 检测到 1 条本地音视频源文件已移动、1 条在线插件已禁用。原有笔记与转写稿仍完整保留，可直接进入详情页阅读或就地重连。</span>" +
        '<div style="display:flex;gap:6px;flex-shrink:0">' +
        '<button class="btn xs" type="button" data-open-id="v4">查看缺失文件详情</button>' +
        '<button class="btn xs" type="button" data-act="demo-empty-filter">模拟筛选空态</button>' +
        "</div></div>";
    }

    let bodyHtml = "";
    if (items.length === 0) {
      const archivedInTag =
        f.tag &&
        s.items.filter(function (i) {
          return (
            i.status === "archived" &&
            i.tags.some(function (t) {
              return t === f.tag || t.indexOf(f.tag + "/") === 0;
            })
          );
        }).length;
      bodyHtml =
        '<div class="empty-box">' +
        '<div class="empty-ico">' +
        MM.ic("video", "lg") +
        "</div>" +
        "<h4>" +
        (archivedInTag ? "当前未归档条目为空" : "没有匹配的音视频笔记") +
        "</h4>" +
        "<p>" +
        (archivedInTag
          ? "该标签下还有 " + archivedInTag + " 条已归档音视频，可一键切换查看归档内容。"
          : "试试清除筛选条件，或导入本地音视频、添加在线合集、发起一段新的实时录音。") +
        "</p>" +
        '<div class="empty-acts">' +
        (archivedInTag
          ? '<button class="btn sm pri" type="button" data-filter-status="archived">查看已归档 (' +
            archivedInTag +
            ")</button>"
          : '<button class="btn sm pri" type="button" data-act="clear-filters">重置筛选条件</button>') +
        '<button class="btn sm" type="button" data-act="open-add-dlg">添加音视频</button>' +
        "</div></div>";
    } else {
      const contHtml =
        showContinue && contItems.length
          ? '<section class="continue-sec"><h3 class="sec-label"><span>继续观看 / 收听</span><span>一键回到上次位置</span></h3><div class="continue-row">' +
            contItems
              .map(function (it) {
                const pct = it.duration ? Math.round((it.position / it.duration) * 100) : 0;
                const bg =
                  it.kind === "video"
                    ? "background:hsl(" + (it.hue || 24) + " 34% 26%)"
                    : "background:var(--accent-soft);color:var(--accent-text)";
                return (
                  '<div class="cont-card" data-open-id="' +
                  it.id +
                  '">' +
                  '<div class="cont-thumb" style="' +
                  bg +
                  '">' +
                  MM.ic(it.kind === "video" ? "play" : "wave", "sm") +
                  "</div>" +
                  '<div class="cont-info">' +
                  '<div class="cont-title">' +
                  MM.esc(it.title) +
                  "</div>" +
                  '<div class="cont-sub"><span>' +
                  MM.fmtTime(it.position) +
                  " / " +
                  MM.fmtTime(it.duration) +
                  "</span><span>· " +
                  pct +
                  "%</span></div>" +
                  '<div class="mini-prog"><i style="width:' +
                  pct +
                  '%"></i></div>' +
                  "</div></div>"
                );
              })
              .join("") +
            "</div></section>"
          : "";

      bodyHtml =
        contHtml +
        (s.viewMode === "grid"
          ? '<div class="card-grid' +
            (selCount > 0 ? " selecting" : "") +
            '">' +
            items
              .map(function (it) {
                return renderCard(it, s.selected.has(it.id));
              })
              .join("") +
            "</div>"
          : renderListTable(items));
    }

    return (
      '<section class="paper">' +
      '<header class="lib-head">' +
      '<div class="lib-title-wrap">' +
      (s.sideCollapsed
        ? '<button class="icon-btn sm" type="button" data-act="toggle-side" title="展开侧栏">' +
          MM.ic("sidebar", "sm") +
          "</button>"
        : "") +
      '<h2 class="lib-title">' +
      MM.esc(title) +
      "</h2>" +
      '<span class="lib-meta">共 ' +
      items.length +
      " 项</span>" +
      "</div>" +
      '<div class="cta-split">' +
      '<button class="btn sm" type="button" data-act="start-recording">' +
      MM.ic("mic", "sm") +
      "立即录音</button>" +
      '<button class="btn sm pri" type="button" data-act="open-add-dlg">' +
      MM.ic("plus", "sm") +
      "添加音视频</button>" +
      "</div>" +
      "</header>" +
      '<div class="toolbar">' +
      toolbarInner +
      "</div>" +
      '<div class="lib-body">' +
      edgeBanner +
      bodyHtml +
      "</div>" +
      "</section>"
    );
  };
})();
