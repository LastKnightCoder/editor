/* 弹窗模块：信息弹窗 / 多源添加与目录导入弹窗 / 删除影响确认 / 加入项目 */
(function () {
  const MM = (window.MM = window.MM || {});

  /* 1. 音视频信息弹窗 */
  MM.openInfoDialog = function (id) {
    const it = MM.state.items.find(function (x) {
      return x.id === id;
    });
    if (!it) return;
    const projs =
      it.linkedProjects
        .map(function (pid) {
          const p = MM.PROJECTS.find(function (x) {
            return x.id === pid;
          });
          return p ? '<span class="tag-chip tc-2">' + MM.esc(p.title) + "</span>" : "";
        })
        .join("") || '<span style="color:var(--ink3)">未关联任何项目（仅在音视频库管理）</span>';

    const dlg = MM.openDialog(
      '<div class="dlg-head"><h3>音视频信息</h3><button class="icon-btn sm" type="button" data-dlg-close>' +
        MM.ic("close", "sm") +
        "</button></div>" +
        '<form class="dlg-body" id="info-form">' +
        '<div class="field"><label class="field-label">标题</label><input class="inp" name="title" value="' +
        MM.esc(it.title) +
        '"></div>' +
        '<div class="field-row">' +
        '<div class="field"><label class="field-label">讲者 / 作者</label><input class="inp" name="author" value="' +
        MM.esc(it.author || "") +
        '" placeholder="如 周明远 / 嘉宾"></div>' +
        '<div class="field"><label class="field-label">系列 / 课程 / 播客</label><input class="inp" name="venue" value="' +
        MM.esc(it.venue || "") +
        '" placeholder="如 系统架构进阶班"></div>' +
        "</div>" +
        '<div class="field-row">' +
        '<div class="field"><label class="field-label">观看 / 收听状态</label>' +
        MM.renderSelect({
          name: "status",
          full: true,
          value: it.status,
          options: ["unwatched", "watching", "done", "archived"].map(function (st) {
            return { value: st, label: MM.statusLabel(st, it.kind) };
          }),
        }) +
        "</div>" +
        '<div class="field"><label class="field-label">标签（逗号分隔层级路径）</label><input class="inp" name="tags" value="' +
        MM.esc(it.tags.join(", ")) +
        '"></div>' +
        "</div>" +
        '<div class="field"><label class="field-label">一句话备注（独立于 AI 摘要）</label>' +
        '<textarea class="ta" name="memo" placeholder="记录为什么收藏或重点回看哪一段…">' +
        MM.esc(it.memo || "") +
        "</textarea></div>" +
        '<div class="fact-grid">' +
        '<div class="fact-item"><span>类型与来源</span><strong>' +
        (it.kind === "video" ? "视频" : "音频") +
        " · " +
        MM.esc(it.sourceLabel) +
        "</strong></div>" +
        '<div class="fact-item"><span>总时长与进度</span><strong>' +
        MM.fmtTime(it.duration) +
        "（已播 " +
        MM.fmtTime(it.position) +
        "）</strong></div>" +
        '<div class="fact-item"><span>转写状态</span><strong>' +
        ({ ready: "已完成转写", transcribing: "转写中", none: "未转写" }[it.transcriptStatus] ||
          "—") +
        "</strong></div>" +
        '<div class="fact-item"><span>笔记与跨文档引用</span><strong>' +
        it.notes.length +
        " 篇笔记 · " +
        (it.crossRefs || 0) +
        " 处时间戳引用</strong></div>" +
        "</div>" +
        '<div class="field"><span class="field-label">关联项目</span><div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">' +
        projs +
        "</div></div>" +
        (it.sourceMissing
          ? '<div class="banner danger" style="margin:0"><span>本地源文件缺失：' +
            MM.esc(it.sourcePath || "") +
            "</span>" +
            '<button class="btn xs pri" type="button" data-act="relink-file" data-id="' +
            it.id +
            '">重新定位</button></div>'
          : "") +
        "</form>" +
        '<div class="dlg-foot">' +
        '<button class="btn sm danger-soft" type="button" data-info-del="' +
        it.id +
        '">从库中删除…</button>' +
        '<div class="dlg-foot-right">' +
        '<button class="btn sm" type="button" data-dlg-close>取消</button>' +
        '<button class="btn sm pri" type="submit" form="info-form">保存信息</button>' +
        "</div></div>",
      ""
    );

    dlg.querySelector("#info-form").addEventListener("submit", function (ev) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      it.title = String(fd.get("title") || "").trim() || it.title;
      it.author = String(fd.get("author") || "").trim();
      it.venue = String(fd.get("venue") || "").trim();
      it.memo = String(fd.get("memo") || "").trim();
      const nextSt = String(fd.get("status") || it.status);
      if (nextSt !== it.status) {
        if (nextSt === "archived") it.prevStatus = it.status;
        it.status = nextSt;
      }
      it.tags = String(fd.get("tags") || "")
        .split(/[,，]/)
        .map(function (s) {
          return s.trim();
        })
        .filter(Boolean);
      MM.closeDialog();
      MM.render();
      MM.toast("已更新音视频信息（未触碰字幕并发版本）");
    });
    dlg.querySelector("[data-info-del]").addEventListener("click", function () {
      MM.openDeleteImpactDialog([it.id]);
    });
  };

  /* 2. 多源添加与目录导入弹窗 */
  MM.openAddImportDialog = function (initialTab) {
    let tab = initialTab || "folder";
    let mapSubdirs = true;
    let autoTranscribe = false;

    const scanned = [
      {
        title: "01-存储引擎与 LSM-Tree 基础.mp4",
        kind: "video",
        dur: 1940,
        pathTag: "课程/数据库",
        dup: false,
      },
      {
        title: "02-MVCC 快照隔离实战.mp4",
        kind: "video",
        dur: 2210,
        pathTag: "课程/数据库",
        dup: false,
      },
      { title: "产品周会-语音备忘.m4a", kind: "audio", dur: 860, pathTag: "课程/讨论", dup: false },
      {
        title: "分布式事务与 CRDT 一致性实战课 · 第 4 讲.mp4",
        kind: "video",
        dur: 2820,
        pathTag: "课程/数据库",
        dup: true,
      },
    ];
    const batchEps = [
      { id: "ep1", title: "P1：Rust 异步运行时 Tokio 核心调度", dur: 1120, on: true },
      { id: "ep2", title: "P2：Pin 与自引用结构内存布局", dur: 1380, on: true },
      { id: "ep3", title: "P3：背压控制与 Channel 选型", dur: 990, on: false },
    ];

    const dlg = MM.openDialog("", "lg");

    function draw() {
      const tabsHtml = [
        ["folder", "folder", "本地文件 / 目录"],
        ["url", "globe", "在线链接"],
        ["batch", "plugin", "插件合集批量"],
        ["record", "mic", "快速录音"],
      ]
        .map(function (t) {
          return (
            '<button class="dlg-tab' +
            (tab === t[0] ? " on" : "") +
            '" type="button" data-add-tab="' +
            t[0] +
            '">' +
            MM.ic(t[1], "sm") +
            t[2] +
            "</button>"
          );
        })
        .join("");

      let body = "";
      let ctaText = "确认导入";

      if (tab === "folder") {
        const freshCount = scanned.filter(function (x) {
          return !x.dup;
        }).length;
        ctaText = "导入 " + freshCount + " 个新文件（跳过 1 重复）";
        body =
          '<div class="drop-zone">' +
          MM.ic("folder", "lg") +
          '<div style="font-weight:500">已选择演示目录：<code>~/Courses/数据库与系统</code></div>' +
          '<div style="font-size:12px;color:var(--ink2)">自动按快速 <code>content_hash</code> 去重，后台异步抽视频封面与音频峰值</div>' +
          "</div>" +
          '<div style="display:flex;gap:16px;flex-wrap:wrap">' +
          '<label class="check-line"><input type="checkbox" id="opt-map"' +
          (mapSubdirs ? " checked" : "") +
          "> 按子目录层级自动映射标签</label>" +
          '<label class="check-line"><input type="checkbox" id="opt-tr"' +
          (autoTranscribe ? " checked" : "") +
          "> 导入后后台加入语音转写队列</label>" +
          "</div>" +
          '<div class="import-list">' +
          scanned
            .map(function (f) {
              return (
                '<div class="import-row' +
                (f.dup ? " dup" : "") +
                '">' +
                '<div><div style="font-weight:500">' +
                MM.esc(f.title) +
                "</div>" +
                '<div class="import-path">' +
                (f.kind === "video" ? "视频" : "音频") +
                " · " +
                MM.fmtTime(f.dur) +
                (mapSubdirs ? " · 映射标签：" + MM.esc(f.pathTag) : "") +
                "</div></div>" +
                (f.dup
                  ? '<span class="status-badge st-unwatched">已存在 · 自动跳过</span>'
                  : '<span class="status-badge st-done">将导入</span>') +
                "</div>"
              );
            })
            .join("") +
          "</div>";
      } else if (tab === "url") {
        ctaText = "添加到音视频库";
        body =
          '<div class="field"><label class="field-label">音视频或在线页面链接</label>' +
          '<input class="inp" id="add-url" value="https://www.bilibili.com/video/BV1xx411c7mD" placeholder="粘贴 mp4 / m4a / B站 / YouTube / 播客链接"></div>' +
          '<div class="field-row">' +
          '<div class="field"><label class="field-label">标题（可自动解析）</label><input class="inp" id="add-title" value="深入理解 SQLite 页面缓存与事务日志"></div>' +
          '<div class="field"><label class="field-label">初始标签</label><input class="inp" id="add-tag" value="技术/后端"></div>' +
          "</div>";
      } else if (tab === "batch") {
        const picked = batchEps.filter(function (e) {
          return e.on;
        }).length;
        ctaText = "批量添加已选 " + picked + " 集";
        body =
          '<div class="field"><label class="field-label">在线插件合集 / 分 P 链接（衔接 online-video-batch 协议）</label>' +
          '<input class="inp" value="https://www.bilibili.com/video/BV1TokioAsyncSeries" readonly></div>' +
          '<div class="field"><label class="field-label">公共标签</label><input class="inp" id="batch-tag" value="技术/Rust"></div>' +
          '<div class="import-list">' +
          batchEps
            .map(function (ep, i) {
              return (
                '<label class="import-row" style="cursor:pointer">' +
                '<span style="display:flex;align-items:center;gap:8px"><input type="checkbox" data-ep-idx="' +
                i +
                '"' +
                (ep.on ? " checked" : "") +
                ">" +
                "<span>" +
                MM.esc(ep.title) +
                "</span></span>" +
                '<span style="color:var(--ink3);font-variant-numeric:tabular-nums">' +
                MM.fmtTime(ep.dur) +
                "</span></label>"
              );
            })
            .join("") +
          "</div>";
      } else {
        ctaText = "开始实时录音";
        body =
          '<div class="field"><label class="field-label">录音标题</label><input class="inp" id="rec-title" value="需求对齐会议录音 · ' +
          new Date().toLocaleDateString("zh-CN") +
          '"></div>' +
          '<div class="field-row">' +
          '<div class="field"><label class="field-label">标签</label><input class="inp" id="rec-tag" value="工作/会议"></div>' +
          '<div class="field"><label class="field-label">音频输入源</label>' +
          MM.renderSelect({
            name: "recInput",
            full: true,
            value: "mic",
            options: [
              { value: "mic", label: "系统默认麦克风（MacBook Pro）" },
              { value: "mix", label: "系统音频 + 麦克风混音" },
            ],
          }) +
          "</div>" +
          "</div>" +
          '<p style="margin:0;font-size:12px;color:var(--ink2)">开始后将直接进入音频详情页录音舞台，可边录边插入时间戳记笔记。</p>';
      }

      dlg.innerHTML =
        '<div class="dlg-head"><h3>添加音视频 / 导入 / 录音</h3><button class="icon-btn sm" type="button" data-dlg-close>' +
        MM.ic("close", "sm") +
        "</button></div>" +
        '<div class="dlg-tabs">' +
        tabsHtml +
        "</div>" +
        '<div class="dlg-body">' +
        body +
        "</div>" +
        '<div class="dlg-foot">' +
        '<span style="font-size:11.5px;color:var(--ink3)">导入条目默认状态为「未看/未听」</span>' +
        '<div class="dlg-foot-right">' +
        '<button class="btn sm" type="button" data-dlg-close>取消</button>' +
        '<button class="btn sm pri" type="button" id="add-confirm">' +
        ctaText +
        "</button>" +
        "</div></div>";

      dlg.querySelectorAll("[data-add-tab]").forEach(function (b) {
        b.addEventListener("click", function () {
          tab = b.getAttribute("data-add-tab");
          draw();
        });
      });
      const optMap = dlg.querySelector("#opt-map");
      if (optMap)
        optMap.addEventListener("change", function () {
          mapSubdirs = optMap.checked;
          draw();
        });
      const optTr = dlg.querySelector("#opt-tr");
      if (optTr)
        optTr.addEventListener("change", function () {
          autoTranscribe = optTr.checked;
        });
      dlg.querySelectorAll("[data-ep-idx]").forEach(function (chk) {
        chk.addEventListener("change", function () {
          batchEps[Number(chk.getAttribute("data-ep-idx"))].on = chk.checked;
          draw();
        });
      });

      dlg.querySelector("#add-confirm").addEventListener("click", function () {
        if (tab === "folder") {
          let added = 0;
          scanned.forEach(function (f, i) {
            if (f.dup) return;
            added++;
            MM.state.items.unshift({
              id: "imp-" + Date.now() + "-" + i,
              kind: f.kind,
              sourceKind: "local",
              sourceLabel: f.kind === "video" ? "本地 MP4" : "本地 M4A",
              title: f.title.replace(/\.(mp4|m4a)$/i, ""),
              author: "目录导入",
              venue: "数据库与系统",
              memo: "",
              tags: mapSubdirs ? [f.pathTag] : [],
              status: "unwatched",
              prevStatus: "unwatched",
              duration: f.dur,
              position: 0,
              lastOpen: Date.now() / 1000,
              updated: "刚刚",
              hue: 32 + i * 38,
              peaks: [0.3, 0.6, 0.8, 0.5, 0.7, 0.4, 0.9, 0.6, 0.5, 0.7, 0.4, 0.6],
              transcriptStatus: autoTranscribe ? "transcribing" : "none",
              transcribePct: 12,
              crossRefs: 0,
              linkedProjects: [],
              chapters: [],
              speakers: [],
              segments: [],
              notes: [],
            });
          });
          MM.closeDialog();
          MM.render();
          MM.toast("已导入 " + added + " 个文件，自动跳过 1 个重复文件");
        } else if (tab === "url") {
          const title = (dlg.querySelector("#add-title").value || "未命名在线视频").trim();
          const tag = (dlg.querySelector("#add-tag").value || "").trim();
          MM.state.items.unshift({
            id: "url-" + Date.now(),
            kind: "video",
            sourceKind: "plugin",
            sourceLabel: "Bilibili 插件",
            title: title,
            author: "在线来源",
            venue: "Bilibili",
            memo: "",
            tags: tag ? [tag] : [],
            status: "unwatched",
            prevStatus: "unwatched",
            duration: 1620,
            position: 0,
            lastOpen: Date.now() / 1000,
            updated: "刚刚",
            hue: 196,
            transcriptStatus: "none",
            crossRefs: 0,
            linkedProjects: [],
            chapters: [],
            speakers: [],
            segments: [],
            notes: [],
          });
          MM.closeDialog();
          MM.render();
          MM.toast("已添加「" + title + "」到音视频库");
        } else if (tab === "batch") {
          const tag = (dlg.querySelector("#batch-tag").value || "").trim();
          const chosen = batchEps.filter(function (e) {
            return e.on;
          });
          chosen.forEach(function (ep, i) {
            MM.state.items.unshift({
              id: "b-" + Date.now() + "-" + i,
              kind: "video",
              sourceKind: "plugin",
              sourceLabel: "Bilibili 插件",
              title: ep.title,
              author: "Tokio 系列课",
              venue: "Bilibili 合集",
              memo: "",
              tags: tag ? [tag] : [],
              status: "unwatched",
              prevStatus: "unwatched",
              duration: ep.dur,
              position: 0,
              lastOpen: Date.now() / 1000,
              updated: "刚刚",
              hue: 215 + i * 24,
              transcriptStatus: "none",
              crossRefs: 0,
              linkedProjects: [],
              chapters: [],
              speakers: [],
              segments: [],
              notes: [],
            });
          });
          MM.closeDialog();
          MM.render();
          MM.toast("已批量添加 " + chosen.length + " 集合集视频");
        } else {
          const rTitle = (dlg.querySelector("#rec-title").value || "新建实时录音").trim();
          const rTag = (dlg.querySelector("#rec-tag").value || "").trim();
          MM.closeDialog();
          MM.startNewRecording(rTitle, rTag ? [rTag] : []);
        }
      });
    }
    draw();
  };

  /* 3. 删除影响评估确认弹窗 */
  MM.openDeleteImpactDialog = function (ids) {
    const targets = MM.state.items.filter(function (it) {
      return ids.indexOf(it.id) >= 0;
    });
    if (!targets.length) return;
    const projSet = new Set();
    let noteCount = 0;
    let refCount = 0;
    targets.forEach(function (it) {
      it.linkedProjects.forEach(function (p) {
        projSet.add(p);
      });
      noteCount += it.notes.length;
      refCount += it.crossRefs || 0;
    });

    const dlg = MM.openDialog(
      '<div class="dlg-head"><h3>确认从音视频库彻底删除</h3><button class="icon-btn sm" type="button" data-dlg-close>' +
        MM.ic("close", "sm") +
        "</button></div>" +
        '<div class="dlg-body">' +
        '<p style="margin:0">即将永久删除 <strong>' +
        targets.length +
        "</strong> 条音视频记录" +
        (targets.length === 1 ? "（" + MM.esc(targets[0].title) + "）" : "") +
        "。此操作不会删除你硬盘上的原始文件，但会清理库内索引与转写数据。</p>" +
        (projSet.size || noteCount || refCount
          ? '<div class="impact-box">' +
            "<strong>删除影响评估（已自动对账）</strong>" +
            '<ul class="impact-list">' +
            (projSet.size
              ? "<li>涉及 <strong>" +
                projSet.size +
                "</strong> 个项目中的音视频引用（对应项目条目将被移除）</li>"
              : "") +
            (noteCount
              ? "<li>关联 <strong>" +
                noteCount +
                "</strong> 篇笔记（若无其他文档共享引用将同步清理）</li>"
              : "") +
            (refCount
              ? "<li>存在 <strong>" +
                refCount +
                "</strong> 处跨文档时间戳引用（引用块将降级为不可跳转提示）</li>"
              : "") +
            "</ul></div>"
          : '<div class="banner info" style="margin:0">未检测到关联项目或跨文档引用，可安全删除。</div>') +
        '<p style="margin:0;font-size:12px;color:var(--ink3)">提示：如果只想从某个项目移除而不删除库内笔记，请在项目内移除条目即可。</p>' +
        "</div>" +
        '<div class="dlg-foot"><div class="dlg-foot-right">' +
        '<button class="btn sm" type="button" data-dlg-close>取消</button>' +
        '<button class="btn sm danger" type="button" id="confirm-del">确认彻底删除</button>' +
        "</div></div>",
      "sm"
    );

    dlg.querySelector("#confirm-del").addEventListener("click", function () {
      MM.deleteItems(ids);
      MM.closeDialog();
    });
  };

  /* 4. 关联到项目弹窗 */
  MM.openLinkProjectDialog = function (ids) {
    const dlg = MM.openDialog(
      '<div class="dlg-head"><h3>加入项目（作为引用）</h3><button class="icon-btn sm" type="button" data-dlg-close>' +
        MM.ic("close", "sm") +
        "</button></div>" +
        '<div class="dlg-body">' +
        '<p style="margin:0;font-size:12.5px;color:var(--ink2)">将已选 ' +
        ids.length +
        " 条音视频关联到目标项目；后续从项目移除仅解除引用，不影响库内资产与笔记。</p>" +
        '<div class="field"><label class="field-label">选择项目</label>' +
        MM.renderSelect({
          id: "link-proj-sel",
          full: true,
          value: MM.PROJECTS[0] ? MM.PROJECTS[0].id : "",
          options: MM.PROJECTS.map(function (p) {
            return { value: p.id, label: p.title };
          }),
        }) +
        "</div></div>" +
        '<div class="dlg-foot"><div class="dlg-foot-right">' +
        '<button class="btn sm" type="button" data-dlg-close>取消</button>' +
        '<button class="btn sm pri" type="button" id="confirm-link">确认加入</button>' +
        "</div></div>",
      "sm"
    );
    dlg.querySelector("#confirm-link").addEventListener("click", function () {
      const pid = dlg.querySelector("#link-proj-sel").value;
      const proj = MM.PROJECTS.find(function (p) {
        return p.id === pid;
      });
      ids.forEach(function (id) {
        const it = MM.state.items.find(function (x) {
          return x.id === id;
        });
        if (it && it.linkedProjects.indexOf(pid) < 0) it.linkedProjects.push(pid);
      });
      MM.state.selected.clear();
      MM.closeDialog();
      MM.render();
      MM.toast("已将 " + ids.length + " 项关联至项目「" + (proj ? proj.title : "") + "」");
    });
  };
})();
