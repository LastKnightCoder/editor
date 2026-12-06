/* 入口调度、事件委托、键盘快捷键与 9 大演示场景切换 */
(function () {
  const MM = (window.MM = window.MM || {});

  MM.render = function () {
    const app = document.getElementById("app");
    if (!app) return;
    const mainHtml = MM.state.route === "detail" ? MM.renderDetail() : MM.renderLibrary();
    app.innerHTML = MM.renderSidebar() + mainHtml;
    bindDynamicControls();
  };

  function bindDynamicControls() {
    const search = document.getElementById("lib-search");
    if (search) {
      search.addEventListener("input", function () {
        MM.state.filter.q = search.value;
        MM.render();
        const next = document.getElementById("lib-search");
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      });
    }
    const vScrub = document.getElementById("video-scrub");
    if (vScrub) {
      vScrub.addEventListener("click", function (ev) {
        const it = MM.getActiveItem();
        if (!it || !it.duration) return;
        const rect = vScrub.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        MM.setPosition(it, ratio * it.duration, true);
      });
    }
    const aScrub = document.getElementById("audio-scrub");
    if (aScrub) {
      aScrub.addEventListener("click", function (ev) {
        const it = MM.getActiveItem();
        if (!it || !it.duration) return;
        const rect = aScrub.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        MM.setPosition(it, ratio * it.duration, true);
      });
    }
    const noteForm = document.getElementById("note-compose-form");
    if (noteForm) {
      noteForm.addEventListener("submit", function (ev) {
        ev.preventDefault();
        const inp = document.getElementById("note-compose-inp");
        const txt = ((inp && inp.value) || "").trim();
        const it = MM.getActiveItem();
        if (!txt || !it) return;
        const note = it.notes[Math.min(MM.state.detail.activeNoteIdx, it.notes.length - 1)];
        const t = MM.state.recording.active ? MM.state.recording.elapsed : it.position;
        note.blocks.push({ type: "ts", t: t, text: txt });
        MM.render();
        MM.toast("已记录带时间点 " + MM.fmtTime(t) + " 的笔记");
      });
    }
    const aiForm = document.getElementById("ai-form");
    if (aiForm) {
      aiForm.addEventListener("submit", function (ev) {
        ev.preventDefault();
        const inp = document.getElementById("ai-inp");
        const txt = ((inp && inp.value) || "").trim();
        if (!txt) return;
        askAi(txt);
      });
    }
  }

  function askAi(prompt) {
    const it = MM.getActiveItem();
    MM.state.detail.aiOpen = true;
    MM.state.detail.aiMessages.push({ role: "user", text: prompt });
    const reply = it
      ? "基于「" +
        it.title +
        "」转写稿与已有笔记整理：\n1）核心结论集中在 " +
        MM.fmtTime(it.segments[0] ? it.segments[0].t : 120) +
        " 之后；\n2）已关联 " +
        it.notes.length +
        " 篇笔记，可直接点击转写段落一键摘录补充。"
      : "已收到问题。";
    MM.state.detail.aiMessages.push({ role: "bot", text: reply });
    MM.render();
  }

  /* 9 大演示场景预设 */
  MM.applyScene = function (scene) {
    MM.stopTimers();
    MM.closeDialog();
    MM.closePop();
    MM.state.scene = scene;
    MM.state.recording.active = false;
    MM.state.detail.playing = false;
    MM.state.detail.aiOpen = false;
    MM.state.edgeDemo = "none";
    MM.state.selected.clear();
    MM.state.filter = {
      tag: "",
      kind: "all",
      status: "all",
      onlyNoNotes: false,
      q: "",
      sort: "recent",
    };

    document.querySelectorAll(".scene-pill").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-scene") === scene);
    });

    if (scene === "browse") {
      MM.state.route = "library";
      MM.state.viewMode = "grid";
      MM.render();
    } else if (scene === "list") {
      MM.state.route = "library";
      MM.state.viewMode = "list";
      MM.render();
    } else if (scene === "batch") {
      MM.state.route = "library";
      MM.state.viewMode = "list";
      MM.state.selected = new Set(["v1", "a1", "v2"]);
      MM.render();
    } else if (scene === "video-detail") {
      MM.state.route = "detail";
      MM.state.activeId = "v1";
      MM.state.detail.aiOpen = true;
      MM.render();
    } else if (scene === "audio-detail") {
      MM.state.route = "detail";
      MM.state.activeId = "a1";
      MM.render();
    } else if (scene === "recording") {
      MM.startNewRecording("音视频笔记模块方案评审录音", ["工作/评审"]);
    } else if (scene === "add-import") {
      MM.state.route = "library";
      MM.state.viewMode = "grid";
      MM.render();
      MM.openAddImportDialog("folder");
    } else if (scene === "info-dialog") {
      MM.state.route = "library";
      MM.state.viewMode = "grid";
      MM.render();
      MM.openInfoDialog("v1");
    } else if (scene === "edge-states") {
      MM.state.route = "library";
      MM.state.viewMode = "grid";
      MM.state.edgeDemo = "states";
      MM.render();
    }
  };

  /* 全局点击委托 */
  document.addEventListener("click", function (ev) {
    const t = ev.target;

    const sceneBtn = t.closest("[data-scene]");
    if (sceneBtn) {
      MM.applyScene(sceneBtn.getAttribute("data-scene"));
      return;
    }

    if (t.closest("[data-dlg-close]") || t.id === "dlg-mask") {
      MM.closeDialog();
      return;
    }
    if (t.id === "pop-wrap") {
      MM.closePop();
      return;
    }

    /* 自绘暖纸下拉选择器 */
    const cSel = t.closest("[data-c-sel]");
    if (cSel) {
      ev.stopPropagation();
      const key = cSel.getAttribute("data-c-sel");
      MM.openSelectMenu(cSel, function (val) {
        if (key === "lib-sort") {
          MM.state.filter.sort = val;
          MM.render();
        }
      });
      return;
    }

    /* 复选框多选 + Shift 连选 */
    const chk = t.closest("[data-check-id]");
    if (chk) {
      ev.stopPropagation();
      const id = chk.getAttribute("data-check-id");
      const visible = MM.getFilteredItems().map(function (i) {
        return i.id;
      });
      if (ev.shiftKey && MM.state.lastClickedId && visible.indexOf(MM.state.lastClickedId) >= 0) {
        const a = visible.indexOf(MM.state.lastClickedId);
        const b = visible.indexOf(id);
        visible.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(function (x) {
          MM.state.selected.add(x);
        });
      } else if (MM.state.selected.has(id)) {
        MM.state.selected.delete(id);
      } else {
        MM.state.selected.add(id);
      }
      MM.state.lastClickedId = id;
      MM.render();
      return;
    }

    const itemMenu = t.closest("[data-item-menu]");
    if (itemMenu) {
      ev.stopPropagation();
      MM.openItemMenu(itemMenu, itemMenu.getAttribute("data-item-menu"));
      return;
    }

    const tagMenu = t.closest("[data-tag-menu]");
    if (tagMenu) {
      ev.stopPropagation();
      MM.openTagContextMenu(tagMenu, tagMenu.getAttribute("data-tag-menu"));
      return;
    }

    const tagToggle = t.closest("[data-tag-toggle]");
    if (tagToggle && tagToggle.innerHTML) {
      ev.stopPropagation();
      const p = tagToggle.getAttribute("data-tag-toggle");
      if (MM.state.expandedTags.has(p)) MM.state.expandedTags.delete(p);
      else MM.state.expandedTags.add(p);
      MM.render();
      return;
    }

    const tagSelect = t.closest("[data-tag-select]");
    if (tagSelect) {
      MM.state.route = "library";
      MM.state.selected.clear();
      MM.state.filter.tag = tagSelect.getAttribute("data-tag-select");
      MM.render();
      return;
    }

    const fk = t.closest("[data-filter-kind]");
    if (fk) {
      MM.state.filter.kind = fk.getAttribute("data-filter-kind");
      MM.render();
      return;
    }

    const fs = t.closest("[data-filter-status]");
    if (fs) {
      MM.state.filter.status = fs.getAttribute("data-filter-status");
      MM.render();
      return;
    }

    const vm = t.closest("[data-view-mode]");
    if (vm) {
      MM.state.viewMode = vm.getAttribute("data-view-mode");
      MM.render();
      return;
    }

    const openInfo = t.closest("[data-open-info]");
    if (openInfo) {
      MM.openInfoDialog(openInfo.getAttribute("data-open-info"));
      return;
    }

    const dStatus = t.closest("[data-detail-status]");
    if (dStatus) {
      MM.openStatusMenu(dStatus, [dStatus.getAttribute("data-detail-status")]);
      return;
    }

    const dTags = t.closest("[data-detail-tags]");
    if (dTags) {
      MM.openTagPicker(dTags, [dTags.getAttribute("data-detail-tags")]);
      return;
    }

    const seekDelta = t.closest("[data-seek-delta]");
    if (seekDelta) {
      const it = MM.getActiveItem();
      if (it)
        MM.setPosition(it, it.position + Number(seekDelta.getAttribute("data-seek-delta")), true);
      return;
    }

    const quoteSeg = t.closest("[data-quote-seg]");
    if (quoteSeg) {
      ev.stopPropagation();
      const it = MM.getActiveItem();
      const seg = it && it.segments[Number(quoteSeg.getAttribute("data-quote-seg"))];
      if (it && seg) {
        const note = it.notes[Math.min(MM.state.detail.activeNoteIdx, it.notes.length - 1)];
        note.blocks.push({ type: "ts", t: seg.t, text: "「" + seg.text + "」" });
        MM.render();
        MM.toast("已摘录转写段落到笔记「" + note.title + "」");
      }
      return;
    }

    const askSeg = t.closest("[data-ask-seg]");
    if (askSeg) {
      ev.stopPropagation();
      const it = MM.getActiveItem();
      const seg = it && it.segments[Number(askSeg.getAttribute("data-ask-seg"))];
      if (seg) askAi("结合 " + MM.fmtTime(seg.t) + " 这一句帮我展开解释：「" + seg.text + "」");
      return;
    }

    const seekTo = t.closest("[data-seek-to]");
    if (seekTo) {
      const it = MM.getActiveItem();
      if (it) MM.setPosition(it, Number(seekTo.getAttribute("data-seek-to")), false);
      return;
    }

    const noteTab = t.closest("[data-note-tab]");
    if (noteTab) {
      MM.state.detail.activeNoteIdx = Number(noteTab.getAttribute("data-note-tab"));
      MM.render();
      return;
    }

    const aiQuick = t.closest("[data-ai-quick]");
    if (aiQuick) {
      askAi(aiQuick.getAttribute("data-ai-quick"));
      return;
    }

    const openId = t.closest("[data-open-id]");
    if (openId) {
      MM.openDetail(openId.getAttribute("data-open-id"));
      return;
    }

    const actEl = t.closest("[data-act]");
    if (actEl) {
      const act = actEl.getAttribute("data-act");
      const ids = Array.from(MM.state.selected);
      if (act === "go-library") {
        MM.stopTimers();
        MM.state.recording.active = false;
        MM.state.route = "library";
        MM.state.filter.tag = "";
        MM.render();
      } else if (act === "toggle-side") {
        MM.state.sideCollapsed = !MM.state.sideCollapsed;
        MM.render();
      } else if (act === "toggle-no-notes") {
        MM.state.filter.onlyNoNotes = !MM.state.filter.onlyNoNotes;
        MM.render();
      } else if (act === "clear-filters") {
        MM.state.filter = {
          tag: "",
          kind: "all",
          status: "all",
          onlyNoNotes: false,
          q: "",
          sort: "recent",
        };
        MM.render();
      } else if (act === "clear-sel") {
        MM.state.selected.clear();
        MM.render();
      } else if (act === "toggle-all") {
        const list = MM.getFilteredItems();
        if (
          list.every(function (i) {
            return MM.state.selected.has(i.id);
          })
        )
          MM.state.selected.clear();
        else
          list.forEach(function (i) {
            MM.state.selected.add(i.id);
          });
        MM.render();
      } else if (act === "batch-tags") MM.openTagPicker(actEl, ids);
      else if (act === "batch-status") MM.openStatusMenu(actEl, ids);
      else if (act === "batch-link") MM.openLinkProjectDialog(ids);
      else if (act === "batch-delete") MM.openDeleteImpactDialog(ids);
      else if (act === "batch-transcribe") {
        ids.forEach(function (id) {
          const it = MM.state.items.find(function (x) {
            return x.id === id;
          });
          if (it && it.transcriptStatus === "none") {
            it.transcriptStatus = "transcribing";
            it.transcribePct = 15;
          }
        });
        MM.state.selected.clear();
        MM.render();
        MM.toast("已将未转写条目加入本地语音转写队列");
      } else if (act === "open-add-dlg") MM.openAddImportDialog("folder");
      else if (act === "start-recording") MM.startNewRecording();
      else if (act === "new-sidebar-tag") {
        const p = window.prompt("输入新标签路径（支持 / 层级，如 学习/论文）：", "学习/体系结构");
        if (p && p.trim()) {
          const first = MM.state.items[0];
          if (first && first.tags.indexOf(p.trim()) < 0) first.tags.push(p.trim());
          MM.render();
          MM.toast("已创建标签「" + p.trim() + "」");
        }
      } else if (act === "toggle-play") MM.togglePlay();
      else if (act === "cycle-rate") {
        const rates = [1.0, 1.25, 1.5, 2.0, 0.75];
        MM.state.detail.rate = rates[(rates.indexOf(MM.state.detail.rate) + 1) % rates.length];
        MM.render();
      } else if (act === "toggle-sub") {
        MM.state.detail.showSub = !MM.state.detail.showSub;
        MM.render();
      } else if (act === "toggle-silence") {
        MM.state.detail.skipSilence = !MM.state.detail.skipSilence;
        MM.render();
      } else if (act === "toggle-ai") {
        MM.state.detail.aiOpen = !MM.state.detail.aiOpen;
        MM.render();
      } else if (act === "demo-jump-95") {
        const it = MM.getActiveItem();
        if (it) MM.setPosition(it, Math.round(it.duration * 0.95), true);
      } else if (act === "insert-ts") {
        const it = MM.getActiveItem();
        if (it) {
          const note = it.notes[Math.min(MM.state.detail.activeNoteIdx, it.notes.length - 1)];
          const sec = MM.state.recording.active ? MM.state.recording.elapsed : it.position;
          note.blocks.push({ type: "ts", t: sec, text: "在此时间点标记重点待整理" });
          MM.render();
          MM.toast("已插入时间点 " + MM.fmtTime(sec));
        }
      } else if (act === "insert-shot") {
        const it = MM.getActiveItem();
        if (it) {
          const note = it.notes[Math.min(MM.state.detail.activeNoteIdx, it.notes.length - 1)];
          note.blocks.push({
            type: "shot",
            t: it.position,
            caption: "画面关键帧截图 · " + MM.fmtTime(it.position),
          });
          MM.render();
          MM.toast("已截取当前画面插入笔记");
        }
      } else if (act === "new-note-tab") {
        const it = MM.getActiveItem();
        if (it) {
          it.notes.push({
            id: "n-" + Date.now(),
            title: "笔记 " + (it.notes.length + 1),
            blocks: [],
          });
          MM.state.detail.activeNoteIdx = it.notes.length - 1;
          MM.render();
        }
      } else if (act === "rec-toggle-pause") {
        MM.state.recording.paused = !MM.state.recording.paused;
        MM.render();
      } else if (act === "rec-finish") MM.finishRecording();
      else if (act === "start-transcribe") {
        const it = MM.state.items.find(function (x) {
          return x.id === actEl.getAttribute("data-id");
        });
        if (it) {
          it.transcriptStatus = "transcribing";
          it.transcribePct = 24;
          MM.render();
          MM.toast("已启动离线语音转写");
        }
      } else if (act === "relink-file") {
        const it = MM.state.items.find(function (x) {
          return x.id === actEl.getAttribute("data-id");
        });
        if (it) {
          it.sourceMissing = false;
          it.sourcePath = "/Users/me/Media/interviews/user-08.mp4";
          MM.closeDialog();
          MM.render();
          MM.toast("已重新定位本地源文件，视频与既有笔记已恢复联动");
        }
      } else if (act === "enable-plugin") {
        const it = MM.state.items.find(function (x) {
          return x.id === actEl.getAttribute("data-id");
        });
        if (it) {
          it.pluginDisabled = false;
          MM.render();
          MM.toast("已启用「" + it.sourceLabel + "」，在线播放已恢复");
        }
      } else if (act === "demo-empty-filter") {
        MM.state.filter.tag = "工作/复盘";
        MM.state.filter.status = "all";
        MM.render();
      } else if (act === "fake-nav") {
        MM.toast("演示入口：" + (actEl.getAttribute("data-label") || "导航"));
      }
      return;
    }

    const card = t.closest("[data-card-id]");
    if (card) {
      MM.openDetail(card.getAttribute("data-card-id"));
    }
  });

  /* 拖拽卡片至侧栏标签快速打标 */
  document.addEventListener("dragstart", function (ev) {
    const card = ev.target.closest("[data-card-id]");
    if (card) ev.dataTransfer.setData("text/plain", card.getAttribute("data-card-id"));
  });
  document.addEventListener("dragover", function (ev) {
    const row = ev.target.closest("[data-tag-drop]");
    if (row) {
      ev.preventDefault();
      row.classList.add("drag-over");
    }
  });
  document.addEventListener("dragleave", function (ev) {
    const row = ev.target.closest("[data-tag-drop]");
    if (row) row.classList.remove("drag-over");
  });
  document.addEventListener("drop", function (ev) {
    const row = ev.target.closest("[data-tag-drop]");
    if (!row) return;
    ev.preventDefault();
    row.classList.remove("drag-over");
    const id = ev.dataTransfer.getData("text/plain");
    const tag = row.getAttribute("data-tag-drop");
    const it = MM.state.items.find(function (x) {
      return x.id === id;
    });
    if (it && it.tags.indexOf(tag) < 0) {
      it.tags.push(tag);
      MM.render();
      MM.toast("已为「" + it.title.slice(0, 14) + "…」添加标签「" + tag + "」");
    }
  });

  /* 键盘快捷键：Esc 逐层退出 / ⌘A 全选 / 空格播放 */
  document.addEventListener("keydown", function (ev) {
    const tag = (ev.target && ev.target.tagName) || "";
    const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

    if (ev.key === "Escape") {
      if (!document.getElementById("pop-wrap").hidden) {
        MM.closePop();
        return;
      }
      if (!document.getElementById("dlg-mask").hidden) {
        MM.closeDialog();
        return;
      }
      if (MM.state.selected.size > 0) {
        MM.state.selected.clear();
        MM.render();
        return;
      }
      if (MM.state.route === "detail") {
        MM.stopTimers();
        MM.state.recording.active = false;
        MM.state.route = "library";
        MM.render();
        return;
      }
    }
    if (
      !typing &&
      (ev.metaKey || ev.ctrlKey) &&
      ev.key.toLowerCase() === "a" &&
      MM.state.route === "library"
    ) {
      ev.preventDefault();
      MM.getFilteredItems().forEach(function (i) {
        MM.state.selected.add(i.id);
      });
      MM.render();
    }
    if (
      !typing &&
      ev.code === "Space" &&
      MM.state.route === "detail" &&
      !MM.state.recording.active
    ) {
      ev.preventDefault();
      MM.togglePlay();
    }
  });

  /* 浅色 / 深色模式与重置按钮 */
  document.getElementById("btn-theme").addEventListener("click", function () {
    const cur = document.body.getAttribute("data-theme");
    const next = cur === "dark" ? "light" : "dark";
    document.body.setAttribute("data-theme", next);
    this.textContent = next === "dark" ? "浅色模式" : "深色模式";
  });
  document.getElementById("btn-reset").addEventListener("click", function () {
    MM.stopTimers();
    MM.initState();
    MM.applyScene("browse");
    MM.toast("已重置演示数据");
  });

  MM.applyScene("browse");
})();
