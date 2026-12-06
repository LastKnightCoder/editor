/* 6 项进阶增强场景渲染模块 */
(function () {
  const MM = (window.MM = window.MM || {});
  const ENH = (window.ENH = window.ENH || {});

  function renderRealWave(peaks, ratio) {
    const arr = peaks || [0.3, 0.7, 0.5, 0.85, 0.4, 0.6, 0.2, 0.75];
    const step = 100 / arr.length;
    const bars = arr
      .map(function (v, idx) {
        const h = Math.max(4, Math.round(v * 44));
        const y = Math.round((52 - h) / 2);
        const passed = ratio > 0 && idx / arr.length <= ratio;
        return (
          '<rect x="' +
          (idx * step + step * 0.16).toFixed(2) +
          '%" y="' +
          y +
          '" width="' +
          Math.max(0.5, step * 0.66).toFixed(2) +
          '%" height="' +
          h +
          '" rx="1" fill="' +
          (passed ? "var(--accent)" : "var(--ink3)") +
          '" opacity="' +
          (passed ? "0.92" : "0.42") +
          '"/>'
        );
      })
      .join("");
    return (
      '<svg class="real-wave-svg" viewBox="0 0 100 52" preserveAspectRatio="none">' +
      bars +
      "</svg>"
    );
  }

  function renderMiniSidebar(activeKey) {
    return (
      '<aside class="side">' +
      '<div class="side-brand"><div class="brand-name"><span class="brand-dot">T</span><span>Tau 知识库</span></div></div>' +
      '<div class="nav-sec">' +
      '<button class="nav-item' +
      (activeKey === "projects" ? " on" : "") +
      '" type="button" data-escene="project-link">' +
      MM.ic("project") +
      '<span>项目</span><span class="nav-cnt">3</span></button>' +
      "</div>" +
      '<div class="nav-sec">' +
      '<div class="nav-sec-title">学习</div>' +
      '<button class="nav-item" type="button" data-eact="noop-pdf">' +
      MM.ic("pdf") +
      '<span>PDF</span><span class="nav-cnt">42</span></button>' +
      '<button class="nav-item' +
      (activeKey === "media" ? " on" : "") +
      '" type="button" data-escene="visual-covers">' +
      MM.ic("video") +
      '<span>音视频</span><span class="nav-cnt">' +
      ENH.state.items.length +
      "</span></button>" +
      "</div>" +
      '<div class="nav-sec" style="margin-top:auto">' +
      '<button class="nav-item' +
      (activeKey === "cmdk" ? " on" : "") +
      '" type="button" data-escene="global-search">' +
      MM.ic("search") +
      '<span>全局搜索</span><span class="cmdk-kbd">⌘K</span></button>' +
      "</div></aside>"
    );
  }

  /* 场景 1：项目内反向引用音视频（同构 SelectPdfDialog） */
  ENH.renderProjectLinkScene = function () {
    const p = ENH.state.project;
    const inProjIds = new Set(
      p.tree
        .map(function (t) {
          return t.mediaId;
        })
        .filter(Boolean)
    );
    const treeRows = p.tree
      .map(function (node) {
        const isMedia = node.kind === "video" || node.kind === "audio";
        const ico = node.kind === "video" ? "video" : node.kind === "audio" ? "wave" : "note";
        return (
          '<div class="pt-row' +
          (isMedia ? " on" : "") +
          '">' +
          MM.ic(ico, "sm") +
          '<span class="pt-label" title="' +
          MM.esc(node.title) +
          '">' +
          MM.esc(node.title) +
          "</span>" +
          (isMedia
            ? '<button class="icon-btn sm pt-rm" type="button" data-proj-unlink="' +
              node.id +
              '" title="从项目移出（仅解绑，库内仍保留）">' +
              MM.ic("close", "sm") +
              "</button>"
            : "") +
          "</div>"
        );
      })
      .join("");

    return (
      renderMiniSidebar("projects") +
      '<section class="proj-shell">' +
      '<div class="proj-tree">' +
      '<div class="proj-tree-head">' +
      '<span class="proj-tree-title">' +
      MM.esc(p.name) +
      "</span>" +
      '<button class="btn xs pri" type="button" data-eact="open-proj-picker">' +
      MM.ic("plus", "sm") +
      "关联音视频</button>" +
      "</div>" +
      '<div class="proj-tree-list">' +
      treeRows +
      "</div>" +
      "</div>" +
      '<div class="proj-main">' +
      '<div class="banner info" style="margin:0">' +
      "<span>在项目目录树 <code>+</code> 菜单中点击「关联已有音视频」可从音视频库反向挂载；悬停左侧已挂载条目点 <code>×</code> 可演示<strong>仅解绑引用、保留库内资产</strong>。</span>" +
      '<button class="btn xs pri" type="button" data-eact="open-proj-picker">打开选取弹窗</button>' +
      "</div>" +
      '<div style="border:1px solid var(--line1);border-radius:12px;padding:18px;background:var(--surface)">' +
      '<h3 style="margin:0 0 8px;font-size:15px">项目内已挂载音视频引用（' +
      inProjIds.size +
      " 条）</h3>" +
      '<p style="margin:0;color:var(--ink2);font-size:12.5px;line-height:1.7">与「关联已有 PDF」（<code>SelectPdfDialog</code>）保持完全一致的交互契约：项目目录树只保存 <code>project_item</code> 引用记录，底层视频/音频、转写稿、标签、观看进度与多篇笔记统一归口音视频库维护。</p>' +
      "</div></div></section>"
    );
  };

  ENH.openProjectPickerDialog = function () {
    const p = ENH.state.project;
    const inProjIds = new Set(
      p.tree
        .map(function (t) {
          return t.mediaId;
        })
        .filter(Boolean)
    );
    const q = (p.pickerQuery || "").trim().toLowerCase();
    const candidates = ENH.state.items.filter(function (it) {
      if (p.pickerKind !== "all" && it.kind !== p.pickerKind) return false;
      if (p.pickerTag !== "all" && it.tags.indexOf(p.pickerTag) < 0) return false;
      if (q && (it.title + " " + it.author + " " + it.tags.join(" ")).toLowerCase().indexOf(q) < 0)
        return false;
      return true;
    });

    const tagsSet = new Set();
    ENH.state.items.forEach(function (i) {
      i.tags.forEach(function (t) {
        tagsSet.add(t);
      });
    });
    const tagOpts = [{ value: "all", label: "全部标签" }].concat(
      Array.from(tagsSet).map(function (t) {
        return { value: t, label: t };
      })
    );

    const rowsHtml = candidates
      .map(function (it) {
        const already = inProjIds.has(it.id);
        const sel = !already && p.pickerSelected.has(it.id);
        return (
          '<div class="picker-row' +
          (already ? " disabled" : sel ? " sel" : "") +
          '" data-pick-media="' +
          it.id +
          '">' +
          '<span class="chk' +
          (sel ? " on" : "") +
          '">' +
          (sel ? MM.ic("check", "sm") : "") +
          "</span>" +
          '<span class="kind-ico">' +
          MM.ic(it.kind === "video" ? "video" : "wave", "sm") +
          "</span>" +
          '<div style="flex:1;min-width:0">' +
          '<div style="font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' +
          MM.esc(it.title) +
          "</div>" +
          '<div class="picker-meta">' +
          MM.esc(it.author) +
          " · " +
          MM.fmtTime(it.duration) +
          " · " +
          it.noteCount +
          " 篇笔记</div>" +
          "</div>" +
          (already
            ? '<span class="status-badge st-archived">已在项目中</span>'
            : '<span class="status-badge st-' +
              it.status +
              '">' +
              MM.statusLabel(it.status, it.kind) +
              "</span>") +
          "</div>"
        );
      })
      .join("");

    MM.openDialog(
      '<div class="dlg-head"><h3>关联已有音视频到「' +
        MM.esc(p.name) +
        '」</h3><button class="icon-btn sm" type="button" data-dlg-close>' +
        MM.ic("close", "sm") +
        "</button></div>" +
        '<div class="dlg-body">' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
        '<div class="seg">' +
        [
          ["all", "全部"],
          ["video", "视频"],
          ["audio", "音频"],
        ]
          .map(function (k) {
            return (
              '<button class="seg-btn' +
              (p.pickerKind === k[0] ? " on" : "") +
              '" type="button" data-pk-kind="' +
              k[0] +
              '">' +
              k[1] +
              "</button>"
            );
          })
          .join("") +
        "</div>" +
        MM.renderSelect({
          key: "pk-tag",
          sizeCls: "sm",
          value: p.pickerTag,
          options: tagOpts,
          ariaLabel: "按标签筛选",
        }) +
        '<div class="search-box" style="flex:1;min-width:150px">' +
        MM.ic("search", "sm") +
        '<input class="inp sm" id="pk-search" style="width:100%" placeholder="搜索标题、讲者、标签…" value="' +
        MM.esc(p.pickerQuery) +
        '"></div>' +
        "</div>" +
        '<div class="picker-list">' +
        (rowsHtml ||
          '<div style="padding:24px;text-align:center;color:var(--ink3)">无匹配条目</div>') +
        "</div>" +
        "</div>" +
        '<div class="dlg-foot">' +
        '<span style="font-size:11.5px;color:var(--ink3)">以引用挂载，移出项目不影响音视频库</span>' +
        '<div class="dlg-foot-right">' +
        '<button class="btn sm" type="button" data-dlg-close>取消</button>' +
        '<button class="btn sm pri" type="button" data-eact="confirm-proj-pick"' +
        (p.pickerSelected.size === 0 ? " disabled" : "") +
        ">挂载已选 " +
        p.pickerSelected.size +
        " 项</button>" +
        "</div></div>",
      "lg"
    );
  };

  /* 场景 2：在线插件单集与合集批量添加（复用 useOnlineVideoBatch 三态） */
  ENH.renderPluginBatchScene = function () {
    return (
      renderMiniSidebar("media") +
      '<section class="paper">' +
      '<header class="lib-head"><div class="lib-title-wrap"><h2 class="lib-title">音视频笔记</h2><span class="lib-meta">在线插件合集批量添加演示</span></div>' +
      '<button class="btn sm pri" type="button" data-eact="open-plugin-dlg">' +
      MM.ic("plugin", "sm") +
      "打开插件合集弹窗</button></header>" +
      '<div class="lib-body"><div class="banner info" style="margin:0"><span>复用现有 <code>useOnlineVideoBatch</code> 三态协议：<strong>勾选态 → 批量进行态 → 部分失败可重试态</strong>。下方弹窗已默认展开，可真实勾选并点击「批量添加」体验全流程。</span>' +
      '<button class="btn xs pri" type="button" data-eact="open-plugin-dlg">重新打开弹窗</button></div></div></section>'
    );
  };

  ENH.openPluginBatchDialog = function () {
    const pb = ENH.state.pluginBatch;
    const picked = pb.episodes.filter(function (e) {
      return e.selected && !e.dup;
    });
    const doneCnt = pb.episodes.filter(function (e) {
      return e.status === "done";
    }).length;
    const failCnt = pb.episodes.filter(function (e) {
      return e.status === "failed";
    }).length;

    const headTitle =
      pb.phase === "running"
        ? "正在批量添加合集（已完成 " + doneCnt + " / " + picked.length + "）"
        : pb.phase === "partial"
          ? "批量添加完成：成功 " + doneCnt + " 集，失败 " + failCnt + " 集"
          : "添加音视频 · 在线插件 / 合集批量";

    const pluginBar = pb.plugins
      .map(function (pl) {
        const cls = !pl.enabled ? " off" : pb.activePlugin === pl.id ? " on" : "";
        return (
          '<button class="plugin-chip' +
          cls +
          '" type="button" data-pick-plugin="' +
          pl.id +
          '">' +
          MM.ic("plugin", "sm") +
          "<span>" +
          MM.esc(pl.name) +
          "</span>" +
          (!pl.enabled
            ? '<span style="color:var(--warn);font-size:11px">已禁用 · 点击启用</span>'
            : "") +
          "</button>"
        );
      })
      .join("");

    const epRows = pb.episodes
      .map(function (ep) {
        const rowCls = ep.dup ? " dup" : ep.status !== "idle" ? " " + ep.status : "";
        const badge = ep.dup
          ? '<span class="status-badge st-unwatched">库内已存在 · 跳过</span>'
          : ep.status === "done"
            ? '<span class="status-badge st-done">已入库</span>'
            : ep.status === "running"
              ? '<span class="status-badge st-watching">解析入库中…</span>'
              : ep.status === "failed"
                ? '<span class="status-badge st-recording">' +
                  MM.esc(ep.err || "拉取超时") +
                  "</span>"
                : '<span style="color:var(--ink3);font-variant-numeric:tabular-nums">' +
                  MM.fmtTime(ep.dur) +
                  "</span>";

        return (
          '<div class="ep-row' +
          rowCls +
          '" data-toggle-ep="' +
          ep.idx +
          '" style="cursor:' +
          (ep.dup || pb.phase !== "picking" ? "default" : "pointer") +
          '">' +
          '<span class="chk' +
          (ep.selected && !ep.dup ? " on" : "") +
          '">' +
          (ep.selected && !ep.dup ? MM.ic("check", "sm") : "") +
          "</span>" +
          '<span class="ep-idx">P' +
          ep.idx +
          "</span>" +
          '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          MM.esc(ep.title) +
          "</span>" +
          badge +
          "</div>"
        );
      })
      .join("");

    let footerCta = "";
    if (pb.phase === "picking") {
      footerCta =
        '<button class="btn sm" type="button" data-eact="ep-select-all">全选未导入</button>' +
        '<button class="btn sm pri" type="button" data-eact="run-plugin-batch"' +
        (picked.length === 0 ? " disabled" : "") +
        ">批量添加 " +
        picked.length +
        " 集（演示部分失败）</button>";
    } else if (pb.phase === "running") {
      footerCta = '<button class="btn sm" type="button" disabled>正在并发拉取元数据…</button>';
    } else {
      footerCta =
        '<button class="btn sm" type="button" data-eact="reset-plugin-batch">返回重新勾选</button>' +
        (failCnt > 0
          ? '<button class="btn sm pri" type="button" data-eact="retry-plugin-failed">重试失败的 ' +
            failCnt +
            " 集</button>"
          : '<button class="btn sm pri" type="button" data-dlg-close>全部完成 · 关闭</button>');
    }

    MM.openDialog(
      '<div class="dlg-head"><h3>' +
        MM.esc(headTitle) +
        '</h3><button class="icon-btn sm" type="button" data-dlg-close>' +
        MM.ic("close", "sm") +
        "</button></div>" +
        '<div class="dlg-body">' +
        '<div class="field"><span class="field-label">已安装在线音视频插件</span><div class="plugin-pills">' +
        pluginBar +
        "</div></div>" +
        '<div class="field-row">' +
        '<div class="field"><span class="field-label">视频 / 合集链接（自动识别单集与分 P）</span><input class="inp sm" value="' +
        MM.esc(pb.url) +
        '" readonly></div>' +
        '<div class="field"><span class="field-label">统一赋予层级标签</span><input class="inp sm" id="pb-tag-inp" value="' +
        MM.esc(pb.tag) +
        '"></div>' +
        "</div>" +
        '<div class="import-list">' +
        epRows +
        "</div>" +
        "</div>" +
        '<div class="dlg-foot">' +
        '<span style="font-size:11.5px;color:var(--ink3)">支持 Shift 连选 · 自动按来源 ID 去重</span>' +
        '<div class="dlg-foot-right">' +
        footerCta +
        "</div></div>",
      "lg"
    );
  };

  /* 场景 3：批量转写与实时队列进度 */
  ENH.renderBatchTranscribeScene = function () {
    const items = ENH.state.items;
    const sel = ENH.state.batchSelected;
    const running = items.filter(function (i) {
      return i.trState === "running";
    }).length;
    const queued = items.filter(function (i) {
      return i.trState === "queued";
    }).length;
    const failed = items.filter(function (i) {
      return i.trState === "failed";
    }).length;

    const queueBadge =
      running + queued + failed > 0
        ? '<button class="queue-pill" type="button" data-eact="toggle-tr-queue">' +
          (running > 0 ? '<span class="queue-dot"></span>' : MM.ic("spark", "sm")) +
          "<span>转写队列：" +
          (running ? "进行中 " + running : "空闲") +
          (queued ? " · 等待 " + queued : "") +
          (failed ? " · 失败 " + failed : "") +
          "</span></button>"
        : "";

    const selItems = items.filter(function (i) {
      return sel.has(i.id);
    });
    const needTr = selItems.filter(function (i) {
      return i.trState === "none" || i.trState === "failed";
    }).length;

    const cards = items
      .map(function (it) {
        const isSel = sel.has(it.id);
        const pct = it.duration ? Math.round((it.position / it.duration) * 100) : 0;
        let trOverlay = "";
        if (it.trState === "running") {
          trOverlay =
            '<div class="tr-progress-overlay">' +
            '<div class="tr-progress-top"><span style="color:var(--info);font-weight:600">本地转写中 · ' +
            it.trPct +
            "%</span>" +
            '<button class="btn xs ghost" type="button" data-tr-cancel="' +
            it.id +
            '">取消</button></div>' +
            '<div class="mini-prog" style="margin:0"><i style="width:' +
            it.trPct +
            '%;background:var(--info)"></i></div></div>';
        } else if (it.trState === "queued") {
          trOverlay =
            '<div class="tr-progress-overlay"><div class="tr-progress-top"><span style="color:var(--ink2)">排队等待转写…</span>' +
            '<button class="btn xs ghost" type="button" data-tr-cancel="' +
            it.id +
            '">移除</button></div></div>';
        } else if (it.trState === "failed") {
          trOverlay =
            '<div class="tr-progress-overlay" style="border-color:var(--danger)"><div class="tr-progress-top"><span style="color:var(--danger);font-weight:600">转写失败</span>' +
            '<button class="btn xs" type="button" data-tr-retry="' +
            it.id +
            '">重试</button></div>' +
            '<div style="color:var(--ink2);font-size:10.5px">' +
            MM.esc(it.trErr || "请检查模型或源文件") +
            "</div></div>";
        }
        const trTag =
          it.trState === "done"
            ? '<span style="color:var(--ok)">已转写</span>'
            : it.trState === "running"
              ? '<span style="color:var(--info)">转写中 ' + it.trPct + "%</span>"
              : it.trState === "failed"
                ? '<span style="color:var(--danger)">转写失败</span>'
                : '<span style="color:var(--ink3)">未转写</span>';

        return (
          '<article class="m-card' +
          (isSel ? " sel" : "") +
          '" data-bt-toggle="' +
          it.id +
          '">' +
          '<div class="m-cover' +
          (it.kind === "audio" ? " audio-face" : "") +
          '">' +
          (it.kind === "audio"
            ? '<div class="m-cover-art"><div style="height:12px"></div>' +
              renderRealWave(it.peaks, it.position / it.duration) +
              '<div style="height:26px"></div></div>'
            : '<div class="m-cover-art" style="background:linear-gradient(135deg,#43382c,#262019);color:#f4ecdf;justify-content:center">' +
              (trOverlay
                ? ""
                : '<div style="font-size:12px;font-weight:600;line-height:1.45;padding-bottom:26px;opacity:.92">' +
                  MM.esc(it.title.slice(0, 26)) +
                  "</div>") +
              "</div>") +
          trOverlay +
          '<span class="cover-pill">' +
          MM.fmtTime(it.duration) +
          "</span>" +
          '<div class="card-chk-wrap" style="opacity:1;top:auto;bottom:9px;left:9px"><span class="chk' +
          (isSel ? " on" : "") +
          '">' +
          (isSel ? MM.ic("check", "sm") : "") +
          "</span></div>" +
          (pct > 0 ? '<div class="cover-prog"><i style="width:' + pct + '%"></i></div>' : "") +
          "</div>" +
          '<div class="m-card-body"><h4 class="m-card-title">' +
          MM.esc(it.title) +
          "</h4>" +
          '<div class="m-card-foot"><span>' +
          MM.esc(it.author) +
          "</span>" +
          trTag +
          "</div></div></article>"
        );
      })
      .join("");

    return (
      renderMiniSidebar("media") +
      '<section class="paper">' +
      '<header class="lib-head"><div class="lib-title-wrap"><h2 class="lib-title">音视频笔记</h2><span class="lib-meta">批量转写与实时队列进度</span></div>' +
      "<div>" +
      queueBadge +
      "</div></header>" +
      '<div class="toolbar"><div class="batch-bar">' +
      '<div class="batch-left"><span class="chk on">' +
      MM.ic("minus", "sm") +
      "</span>" +
      '<span class="batch-count">已选 ' +
      selItems.length +
      " 项（其中 " +
      needTr +
      " 项待转写）</span></div>" +
      '<div class="batch-right">' +
      '<button class="btn xs pri" type="button" data-eact="open-tr-opts"' +
      (needTr === 0 ? " disabled" : "") +
      ">" +
      MM.ic("spark", "sm") +
      "批量转写 (" +
      needTr +
      ")</button>" +
      '<button class="btn xs" type="button" data-eact="bt-select-all">全选</button>' +
      "</div></div></div>" +
      '<div class="lib-body"><div class="card-grid selecting">' +
      cards +
      "</div></div></section>"
    );
  };

  /* 场景 4：视频真实抽帧封面 + 音频 64 段真实峰值波形 + 插件禁用 / 文件缺失恢复 */
  ENH.renderVisualCoversScene = function () {
    const cards = ENH.state.items
      .map(function (it) {
        const ratio = it.duration ? it.position / it.duration : 0;
        const pct = Math.round(ratio * 100);
        let face = "";
        if (it.kind === "audio") {
          face =
            '<div class="m-cover-art">' +
            '<div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--ink3)">' +
            "<span>真实 audio-peaks 64 段峰值</span><span>" +
            (it.speakers || 1) +
            " 位说话人</span></div>" +
            renderRealWave(it.peaks, ratio) +
            '<div style="height:10px"></div></div>';
        } else if (it.coverState === "extracting") {
          face =
            '<div class="frame-skel">' +
            MM.ic("video", "lg") +
            "<span>后台异步抽帧中…（不阻塞首屏）</span>" +
            '<button class="btn xs" type="button" data-finish-cover="' +
            it.id +
            '">模拟抽帧完成</button></div>';
        } else if (it.coverState === "fallback" || it.sourceMissing) {
          face =
            '<div class="frame-skel" style="background:var(--danger-soft);color:var(--danger)">' +
            MM.ic("warn", "lg") +
            "<span>本地源文件缺失 · 回退安全占位</span></div>";
        } else {
          face =
            '<div class="frame-thumb" style="background:linear-gradient(135deg,#2f2820,#1a1611);color:#f5ede0">' +
            '<div style="display:flex;justify-content:space-between;font-size:10px;opacity:.76"><span>已缓存关键帧封面</span><span>16:9</span></div>' +
            '<div class="frame-mockup-slide">' +
            '<div style="font-size:11px;font-weight:600">' +
            MM.esc(it.frameSlide || it.title.slice(0, 20)) +
            "</div>" +
            '<div class="frame-chart-bars"><span style="height:40%"></span><span style="height:76%"></span><span style="height:58%"></span><span style="height:92%"></span><span style="height:34%"></span></div>' +
            '</div><div style="height:8px"></div></div>';
        }

        const recover = it.pluginDisabled
          ? '<div class="card-recover-row"><span style="color:var(--warn);font-size:11px">插件已禁用（笔记仍可读）</span>' +
            '<button class="btn xs pri" type="button" data-recover-plugin="' +
            it.id +
            '">启用插件</button></div>'
          : it.sourceMissing
            ? '<div class="card-recover-row"><span style="color:var(--danger);font-size:11px">源文件已移动</span>' +
              '<button class="btn xs pri" type="button" data-recover-file="' +
              it.id +
              '">重连文件</button></div>'
            : it.kind === "video" && it.coverState === "ready"
              ? '<div class="card-recover-row"><span style="color:var(--ink3);font-size:11px">封面缓存命中</span>' +
                '<button class="btn xs ghost" type="button" data-reextract-cover="' +
                it.id +
                '">重新抽帧</button></div>'
              : "";

        return (
          '<article class="m-card">' +
          '<div class="m-cover' +
          (it.kind === "audio" ? " audio-face" : "") +
          '">' +
          face +
          '<span class="cover-src">' +
          MM.esc(it.sourceLabel) +
          "</span>" +
          '<span class="cover-pill">' +
          MM.fmtTime(it.duration) +
          "</span>" +
          (pct > 0 ? '<div class="cover-prog"><i style="width:' + pct + '%"></i></div>' : "") +
          "</div>" +
          '<div class="m-card-body"><h4 class="m-card-title">' +
          MM.esc(it.title) +
          "</h4>" +
          '<div class="m-card-foot"><span>' +
          MM.esc(it.author) +
          "</span><span>" +
          it.noteCount +
          " 篇笔记</span></div>" +
          recover +
          "</div></article>"
        );
      })
      .join("");

    return (
      renderMiniSidebar("media") +
      '<section class="paper">' +
      '<header class="lib-head"><div class="lib-title-wrap"><h2 class="lib-title">封面抽帧 · 真实波形 · 异常就地恢复</h2><span class="lib-meta">四类卡片状态并列验收</span></div></header>' +
      '<div class="lib-body"><div class="card-grid">' +
      cards +
      "</div></div></section>"
    );
  };

  /* 场景 5：⌘K 全局搜索直达音视频 */
  ENH.getCmdkHits = function () {
    const ck = ENH.state.cmdk;
    const q = (ck.query || "").trim().toLowerCase();
    const mediaHits = ENH.state.items.map(function (it) {
      return {
        group: "media",
        kind: it.kind,
        id: it.id,
        title: it.title,
        sub: it.author + " · " + it.venue + " · " + it.tags.join(" / "),
        meta:
          MM.fmtTime(it.duration) +
          " · " +
          MM.statusLabel(it.status, it.kind) +
          " · " +
          it.noteCount +
          " 篇笔记",
        targetPage: it.kind === "video" ? "video-note-detail" : "audio-note-detail",
      };
    });
    const otherHits = [
      {
        group: "pdf",
        kind: "pdf",
        id: "pdf-1",
        title: "CRDTs: Consistency without Concurrency Control (PDF)",
        sub: "Shapiro et al. · 技术/架构",
        meta: "PDF · 18 页",
        targetPage: "pdf-detail",
      },
      {
        group: "card",
        kind: "card",
        id: "card-1",
        title: "本地优先架构设计原则卡片",
        sub: "技术/架构 · 卡片库",
        meta: "卡片 · 3 条反链",
        targetPage: "cards",
      },
    ];
    const pool = mediaHits.concat(otherHits);
    return pool.filter(function (row) {
      if (ck.scope !== "all" && row.group !== ck.scope) return false;
      if (!q) return true;
      return (row.title + " " + row.sub).toLowerCase().indexOf(q) >= 0;
    });
  };

  function hl(text, q) {
    const safe = MM.esc(text);
    const needle = (q || "").trim();
    if (!needle) return safe;
    const re = new RegExp("(" + needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "ig");
    return safe.replace(re, '<mark class="cmdk-hl">$1</mark>');
  }

  ENH.renderGlobalSearchScene = function () {
    const ck = ENH.state.cmdk;
    const hits = ENH.getCmdkHits();
    const active = Math.min(ck.activeIdx, Math.max(0, hits.length - 1));
    const mediaRows = hits.filter(function (h) {
      return h.group === "media";
    });
    const otherRows = hits.filter(function (h) {
      return h.group !== "media";
    });
    let flatIdx = -1;

    function rowHtml(h) {
      flatIdx += 1;
      const idx = flatIdx;
      const ico =
        h.kind === "video"
          ? "video"
          : h.kind === "audio"
            ? "wave"
            : h.kind === "pdf"
              ? "pdf"
              : "note";
      return (
        '<div class="cmdk-row' +
        (idx === active ? " on" : "") +
        '" data-cmdk-pick="' +
        idx +
        '">' +
        '<span class="kind-ico">' +
        MM.ic(ico, "sm") +
        "</span>" +
        '<div class="cmdk-row-main">' +
        '<div class="cmdk-row-title">' +
        hl(h.title, ck.query) +
        "</div>" +
        '<div class="cmdk-row-sub"><span>' +
        hl(h.sub, ck.query) +
        "</span><span>· " +
        MM.esc(h.meta) +
        "</span></div>" +
        "</div>" +
        '<span class="cmdk-kbd">↵</span>' +
        "</div>"
      );
    }

    return (
      renderMiniSidebar("cmdk") +
      '<section class="cmdk-backdrop">' +
      '<div class="cmdk-box">' +
      '<div class="cmdk-input-row">' +
      MM.ic("search") +
      '<input class="cmdk-input" id="cmdk-inp" value="' +
      MM.esc(ck.query) +
      '" placeholder="全局搜索音视频标题、讲者、系列、标签、PDF 与卡片…">' +
      '<span class="cmdk-kbd">ESC</span></div>' +
      '<div class="cmdk-scopes">' +
      [
        ["all", "全部"],
        ["media", "音视频"],
        ["pdf", "PDF"],
        ["card", "卡片"],
      ]
        .map(function (s) {
          return (
            '<button class="chip' +
            (ck.scope === s[0] ? " on" : "") +
            '" type="button" data-cmdk-scope="' +
            s[0] +
            '">' +
            s[1] +
            "</button>"
          );
        })
        .join("") +
      "</div>" +
      '<div class="cmdk-results">' +
      (mediaRows.length
        ? '<div class="cmdk-group-title">音视频笔记（' +
          mediaRows.length +
          "）</div>" +
          mediaRows.map(rowHtml).join("")
        : "") +
      (otherRows.length
        ? '<div class="cmdk-group-title">其他知识实体（' +
          otherRows.length +
          "）</div>" +
          otherRows.map(rowHtml).join("")
        : "") +
      (!hits.length
        ? '<div style="padding:32px;text-align:center;color:var(--ink3)">没有匹配结果，试试搜索「周明远」「架构」「CRDT」或「产品」</div>'
        : "") +
      "</div>" +
      '<div class="cmdk-foot"><span>↑↓ 选择 · ↵ 直达独立详情页</span><span>已索引：标题 / 讲者 / 系列 / 标签</span></div>' +
      "</div>" +
      (ck.lastJump
        ? '<div class="jump-banner"><span>已模拟直达：<code>' +
          MM.esc(ck.lastJump.targetPage) +
          "</code> — <strong>" +
          MM.esc(ck.lastJump.title) +
          "</strong></span>" +
          '<button class="btn xs ghost" type="button" data-eact="clear-jump">清除</button></div>'
        : "") +
      "</section>"
    );
  };

  /* 场景 6：三语 i18n 实时切换与布局验收 */
  ENH.renderI18nScene = function () {
    const loc = ENH.state.locale;
    const dict = ENH.I18N[loc] || ENH.I18N["zh-CN"];
    const t = function (k, n) {
      return String(dict[k] || k).replace("{n}", String(n == null ? "" : n));
    };
    const items = ENH.state.i18nEmptyDemo ? [] : ENH.state.items.slice(0, 4);

    return (
      renderMiniSidebar("media") +
      '<section class="paper">' +
      '<div class="locale-bar">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
      '<span style="font-size:12px;font-weight:600;color:var(--ink2)">切换界面语言验收布局：</span>' +
      '<div class="seg">' +
      [
        ["zh-CN", "简体中文"],
        ["zh-TW", "繁體中文"],
        ["en-US", "English"],
      ]
        .map(function (l) {
          return (
            '<button class="seg-btn' +
            (loc === l[0] ? " on" : "") +
            '" type="button" data-set-locale="' +
            l[0] +
            '">' +
            l[1] +
            "</button>"
          );
        })
        .join("") +
      "</div></div>" +
      '<div style="display:flex;gap:6px">' +
      '<button class="btn xs' +
      (ENH.state.i18nBatchDemo ? " pri" : "") +
      '" type="button" data-eact="toggle-i18n-batch">批量栏对照</button>' +
      '<button class="btn xs' +
      (ENH.state.i18nEmptyDemo ? " pri" : "") +
      '" type="button" data-eact="toggle-i18n-empty">空态对照</button>' +
      "</div></div>" +
      '<header class="lib-head">' +
      '<div class="lib-title-wrap"><h2 class="lib-title">' +
      MM.esc(t("title")) +
      '</h2><span class="lib-meta">' +
      MM.esc(t("count", items.length)) +
      "</span></div>" +
      '<div class="cta-split"><button class="btn sm" type="button">' +
      MM.ic("mic", "sm") +
      MM.esc(t("record")) +
      "</button>" +
      '<button class="btn sm pri" type="button">' +
      MM.ic("plus", "sm") +
      MM.esc(t("add")) +
      "</button></div></header>" +
      '<div class="toolbar">' +
      (ENH.state.i18nBatchDemo
        ? '<div class="batch-bar"><div class="batch-left"><span class="chk on">' +
          MM.ic("minus", "sm") +
          "</span>" +
          '<span class="batch-count">' +
          MM.esc(t("selected", 3)) +
          "</span></div>" +
          '<div class="batch-right">' +
          '<button class="btn xs" type="button">' +
          MM.ic("tag", "sm") +
          MM.esc(t("batchTag")) +
          "</button>" +
          '<button class="btn xs" type="button">' +
          MM.ic("clock", "sm") +
          MM.esc(t("batchStatus")) +
          "</button>" +
          '<button class="btn xs" type="button">' +
          MM.ic("spark", "sm") +
          MM.esc(t("batchTranscribe")) +
          "</button>" +
          '<button class="btn xs" type="button">' +
          MM.ic("project", "sm") +
          MM.esc(t("batchLink")) +
          "</button>" +
          '<button class="btn xs danger-soft" type="button">' +
          MM.ic("trash", "sm") +
          MM.esc(t("batchDelete")) +
          "</button>" +
          "</div></div>"
        : '<div class="filter-left"><div class="seg"><button class="seg-btn on" type="button">' +
          MM.esc(t("all")) +
          '</button><button class="seg-btn" type="button">' +
          MM.esc(t("video")) +
          '</button><button class="seg-btn" type="button">' +
          MM.esc(t("audio")) +
          "</button></div>" +
          '<button class="chip on" type="button">' +
          MM.esc(t("all")) +
          "</button>" +
          '<button class="chip" type="button">' +
          MM.esc(t("unwatched")) +
          "</button>" +
          '<button class="chip" type="button">' +
          MM.esc(t("watching")) +
          "</button>" +
          '<button class="chip" type="button">' +
          MM.esc(t("done")) +
          "</button>" +
          '<button class="chip" type="button">' +
          MM.esc(t("archived")) +
          "</button>" +
          '<button class="chip" type="button">' +
          MM.esc(t("noNotes")) +
          "</button></div>" +
          '<div class="filter-right"><div class="search-box">' +
          MM.ic("search", "sm") +
          '<input class="inp sm" placeholder="' +
          MM.esc(t("searchPh")) +
          '"></div>' +
          MM.renderSelect({
            key: "i18n-sort",
            sizeCls: "sm",
            value: "recent",
            options: [
              { value: "recent", label: t("sortRecent") },
              { value: "notes", label: t("sortNotes") },
              { value: "dur", label: t("sortDur") },
            ],
          }) +
          "</div>") +
      "</div>" +
      '<div class="lib-body">' +
      (items.length === 0
        ? '<div class="empty-box"><div class="empty-ico">' +
          MM.ic("video", "lg") +
          "</div><h4>" +
          MM.esc(t("emptyTitle")) +
          "</h4><p>" +
          MM.esc(t("emptyDesc")) +
          '</p><button class="btn sm pri" type="button" data-eact="toggle-i18n-empty">' +
          MM.esc(t("resetFilter")) +
          "</button></div>"
        : '<div class="card-grid">' +
          items
            .map(function (it) {
              return (
                '<article class="m-card"><div class="m-cover' +
                (it.kind === "audio" ? " audio-face" : "") +
                '">' +
                (it.kind === "audio"
                  ? '<div class="m-cover-art"><div style="height:10px"></div>' +
                    renderRealWave(it.peaks, it.position / it.duration) +
                    '<div style="height:8px"></div></div>'
                  : '<div class="m-cover-art" style="background:linear-gradient(135deg,#3b3127,#221c16);color:#f5ede0"><div style="height:10px"></div><div style="font-size:12px;font-weight:600;padding-bottom:12px">' +
                    MM.esc(it.title.slice(0, 22)) +
                    "</div></div>") +
                '<span class="cover-pill">' +
                MM.fmtTime(it.duration) +
                "</span></div>" +
                '<div class="m-card-body"><h4 class="m-card-title">' +
                MM.esc(it.title) +
                "</h4>" +
                '<div class="m-card-foot"><span>' +
                MM.esc(it.author) +
                "</span><span>" +
                MM.esc(t("notesUnit", it.noteCount)) +
                "</span></div></div></article>"
              );
            })
            .join("") +
          "</div>") +
      "</div></section>"
    );
  };
})();
