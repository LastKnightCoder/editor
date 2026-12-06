/* 6 项进阶增强交互主控：事件委托、批量转写模拟队列、插件合集三态与 ⌘K 键盘导航 */
(function () {
  const MM = (window.MM = window.MM || {});
  const ENH = (window.ENH = window.ENH || {});

  let trTimer = null;
  let batchTimers = [];

  function stopEnhTimers() {
    if (trTimer) {
      clearInterval(trTimer);
      trTimer = null;
    }
    batchTimers.forEach(clearTimeout);
    batchTimers = [];
  }

  ENH.render = function () {
    const app = document.getElementById("app");
    if (!app) return;
    const sc = ENH.state.scene;
    if (sc === "project-link") app.innerHTML = ENH.renderProjectLinkScene();
    else if (sc === "plugin-batch") app.innerHTML = ENH.renderPluginBatchScene();
    else if (sc === "batch-transcribe") app.innerHTML = ENH.renderBatchTranscribeScene();
    else if (sc === "visual-covers") app.innerHTML = ENH.renderVisualCoversScene();
    else if (sc === "global-search") app.innerHTML = ENH.renderGlobalSearchScene();
    else if (sc === "i18n-preview") app.innerHTML = ENH.renderI18nScene();
    bindInputs();
  };

  function bindInputs() {
    const pkSearch = document.getElementById("pk-search");
    if (pkSearch) {
      pkSearch.addEventListener("input", function () {
        ENH.state.project.pickerQuery = pkSearch.value;
        ENH.openProjectPickerDialog();
        const next = document.getElementById("pk-search");
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      });
    }
    const cmdk = document.getElementById("cmdk-inp");
    if (cmdk) {
      cmdk.addEventListener("input", function () {
        ENH.state.cmdk.query = cmdk.value;
        ENH.state.cmdk.activeIdx = 0;
        ENH.render();
        const next = document.getElementById("cmdk-inp");
        if (next) {
          next.focus();
          next.setSelectionRange(next.value.length, next.value.length);
        }
      });
    }
  }

  function openTranscribeOptionsDialog() {
    const sel = ENH.state.batchSelected;
    const targets = ENH.state.items.filter(function (i) {
      return sel.has(i.id) && (i.trState === "none" || i.trState === "failed");
    });
    const skipped = sel.size - targets.length;

    MM.openDialog(
      '<div class="dlg-head"><h3>批量语音转写选项</h3><button class="icon-btn sm" type="button" data-dlg-close>' +
        MM.ic("close", "sm") +
        "</button></div>" +
        '<div class="dlg-body">' +
        '<div class="banner info" style="margin:0"><span>将为 <strong>' +
        targets.length +
        "</strong> 条未转写条目排队执行" +
        (skipped > 0 ? "，自动跳过 <strong>" + skipped + "</strong> 条已有转写" : "") +
        "。</span></div>" +
        '<div class="field-row">' +
        '<div class="field"><span class="field-label">转写模型</span>' +
        MM.renderSelect({
          key: "tr-model",
          full: true,
          value: ENH.state.transcribeModel,
          options: [
            { value: "whisper-large-v3", label: "Whisper Large V3（本地离线）" },
            { value: "whisper-medium", label: "Whisper Medium（本地轻量）" },
            { value: "cloud-fast", label: "云端转写模型" },
          ],
        }) +
        "</div>" +
        '<div class="field"><span class="field-label">语言</span>' +
        MM.renderSelect({
          key: "tr-lang",
          full: true,
          value: ENH.state.transcribeLang,
          options: [
            { value: "auto", label: "自动检测语言" },
            { value: "zh", label: "中文" },
            { value: "en", label: "English" },
          ],
        }) +
        "</div></div>" +
        '<label class="check-line"><input type="checkbox" id="tr-diarize"' +
        (ENH.state.transcribeDiarize ? " checked" : "") +
        "> 转写完成后自动区分说话人</label>" +
        "</div>" +
        '<div class="dlg-foot"><div class="dlg-foot-right">' +
        '<button class="btn sm" type="button" data-dlg-close>取消</button>' +
        '<button class="btn sm pri" type="button" data-eact="start-batch-tr">加入转写队列 (' +
        targets.length +
        ")</button>" +
        "</div></div>",
      "sm"
    );
  }

  function startTranscribeQueueTicker() {
    if (trTimer) clearInterval(trTimer);
    trTimer = setInterval(function () {
      const items = ENH.state.items;
      let active = items.find(function (i) {
        return i.trState === "running";
      });
      if (!active) {
        const next = items.find(function (i) {
          return i.trState === "queued";
        });
        if (!next) {
          clearInterval(trTimer);
          trTimer = null;
          return;
        }
        next.trState = "running";
        next.trPct = 12;
        active = next;
      } else {
        active.trPct = Math.min(100, (active.trPct || 0) + 18);
        if (active.trPct >= 100) {
          active.trState = "done";
          MM.toast("转写完成：「" + active.title.slice(0, 18) + "…」");
        }
      }
      ENH.render();
    }, 850);
  }

  function runPluginBatchDemo(retryOnly) {
    const pb = ENH.state.pluginBatch;
    const targets = pb.episodes.filter(function (e) {
      return retryOnly ? e.status === "failed" : e.selected && !e.dup;
    });
    if (!targets.length) return;
    pb.phase = "running";
    targets.forEach(function (e) {
      e.status = "running";
      e.err = "";
    });
    ENH.openPluginBatchDialog();

    targets.forEach(function (ep, idx) {
      const tid = setTimeout(
        function () {
          if (!retryOnly && ep.idx === 4) {
            ep.status = "failed";
            ep.err = "平台限流超时（可重试）";
          } else {
            ep.status = "done";
          }
          const stillRunning = pb.episodes.some(function (e) {
            return e.status === "running";
          });
          if (!stillRunning) {
            pb.phase = "partial";
            const fails = pb.episodes.filter(function (e) {
              return e.status === "failed";
            }).length;
            MM.toast(fails ? "批量完成，1 集失败可一键重试" : "所选合集已全部成功加入音视频库");
          }
          ENH.openPluginBatchDialog();
        },
        650 + idx * 550
      );
      batchTimers.push(tid);
    });
  }

  ENH.applyScene = function (scene) {
    stopEnhTimers();
    MM.closeDialog();
    MM.closePop();
    ENH.state.scene = scene;
    document.querySelectorAll("[data-escene]").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-escene") === scene);
    });
    ENH.render();
    if (scene === "project-link") ENH.openProjectPickerDialog();
    else if (scene === "plugin-batch") ENH.openPluginBatchDialog();
  };

  document.addEventListener("click", function (ev) {
    const t = ev.target;

    const scBtn = t.closest("[data-escene]");
    if (scBtn) {
      ENH.applyScene(scBtn.getAttribute("data-escene"));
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

    /* 自绘下拉选择器 */
    const cSel = t.closest("[data-c-sel]");
    if (cSel) {
      ev.stopPropagation();
      const key = cSel.getAttribute("data-c-sel");
      MM.openSelectMenu(cSel, function (val) {
        if (key === "pk-tag") {
          ENH.state.project.pickerTag = val;
          ENH.openProjectPickerDialog();
        } else if (key === "tr-model") ENH.state.transcribeModel = val;
        else if (key === "tr-lang") ENH.state.transcribeLang = val;
      });
      return;
    }

    /* 场景 1 交互 */
    const pkKind = t.closest("[data-pk-kind]");
    if (pkKind) {
      ENH.state.project.pickerKind = pkKind.getAttribute("data-pk-kind");
      ENH.openProjectPickerDialog();
      return;
    }

    const pkMedia = t.closest("[data-pick-media]");
    if (pkMedia && !pkMedia.classList.contains("disabled")) {
      const id = pkMedia.getAttribute("data-pick-media");
      const s = ENH.state.project.pickerSelected;
      if (s.has(id)) s.delete(id);
      else s.add(id);
      ENH.openProjectPickerDialog();
      return;
    }

    const unlinkBtn = t.closest("[data-proj-unlink]");
    if (unlinkBtn) {
      const nodeId = unlinkBtn.getAttribute("data-proj-unlink");
      const p = ENH.state.project;
      const idx = p.tree.findIndex(function (n) {
        return n.id === nodeId;
      });
      if (idx >= 0) {
        const removed = p.tree.splice(idx, 1)[0];
        ENH.render();
        MM.toast(
          "已从项目移出「" + removed.title.slice(0, 14) + "…」（库内音视频与笔记仍完整保留）",
          function () {
            p.tree.splice(idx, 0, removed);
            ENH.render();
          }
        );
      }
      return;
    }

    /* 场景 2 交互 */
    const plBtn = t.closest("[data-pick-plugin]");
    if (plBtn) {
      const pid = plBtn.getAttribute("data-pick-plugin");
      const pl = ENH.state.pluginBatch.plugins.find(function (x) {
        return x.id === pid;
      });
      if (pl && !pl.enabled) {
        pl.enabled = true;
        MM.toast("已启用「" + pl.name + "」");
      }
      ENH.state.pluginBatch.activePlugin = pid;
      ENH.openPluginBatchDialog();
      return;
    }

    const epRow = t.closest("[data-toggle-ep]");
    if (epRow && ENH.state.pluginBatch.phase === "picking") {
      const idx = Number(epRow.getAttribute("data-toggle-ep"));
      const ep = ENH.state.pluginBatch.episodes.find(function (e) {
        return e.idx === idx;
      });
      if (ep && !ep.dup) {
        ep.selected = !ep.selected;
        ENH.openPluginBatchDialog();
      }
      return;
    }

    /* 场景 3 交互 */
    const trCancel = t.closest("[data-tr-cancel]");
    if (trCancel) {
      ev.stopPropagation();
      const it = ENH.state.items.find(function (x) {
        return x.id === trCancel.getAttribute("data-tr-cancel");
      });
      if (it) {
        it.trState = "none";
        it.trPct = 0;
        ENH.render();
        MM.toast("已取消该条目转写任务");
      }
      return;
    }
    const trRetry = t.closest("[data-tr-retry]");
    if (trRetry) {
      ev.stopPropagation();
      const it = ENH.state.items.find(function (x) {
        return x.id === trRetry.getAttribute("data-tr-retry");
      });
      if (it) {
        it.sourceMissing = false;
        it.trState = "queued";
        it.trPct = 0;
        startTranscribeQueueTicker();
        ENH.render();
      }
      return;
    }
    const btToggle = t.closest("[data-bt-toggle]");
    if (btToggle) {
      const id = btToggle.getAttribute("data-bt-toggle");
      const s = ENH.state.batchSelected;
      if (s.has(id)) s.delete(id);
      else s.add(id);
      ENH.render();
      return;
    }

    /* 场景 4 交互 */
    const finCover = t.closest("[data-finish-cover]");
    if (finCover) {
      const it = ENH.state.items.find(function (x) {
        return x.id === finCover.getAttribute("data-finish-cover");
      });
      if (it) {
        it.coverState = "ready";
        it.frameSlide = "SQLite WAL 架构与 FTS5 索引曲线";
        ENH.render();
        MM.toast("关键帧封面抽帧完成并已写入缓存");
      }
      return;
    }
    const reCover = t.closest("[data-reextract-cover]");
    if (reCover) {
      const it = ENH.state.items.find(function (x) {
        return x.id === reCover.getAttribute("data-reextract-cover");
      });
      if (it) {
        it.coverState = "extracting";
        ENH.render();
        MM.toast("已重新入队抽取视频封面");
      }
      return;
    }
    const recPlugin = t.closest("[data-recover-plugin]");
    if (recPlugin) {
      const it = ENH.state.items.find(function (x) {
        return x.id === recPlugin.getAttribute("data-recover-plugin");
      });
      if (it) {
        it.pluginDisabled = false;
        ENH.render();
        MM.toast("已启用「" + it.sourceLabel + "」，在线播放已恢复");
      }
      return;
    }
    const recFile = t.closest("[data-recover-file]");
    if (recFile) {
      const it = ENH.state.items.find(function (x) {
        return x.id === recFile.getAttribute("data-recover-file");
      });
      if (it) {
        it.sourceMissing = false;
        it.coverState = "ready";
        it.frameSlide = "访谈录像 #08 · 重连恢复";
        ENH.render();
        MM.toast("已重新定位本地源文件并恢复封面");
      }
      return;
    }

    /* 场景 5 交互 */
    const cmdkScope = t.closest("[data-cmdk-scope]");
    if (cmdkScope) {
      ENH.state.cmdk.scope = cmdkScope.getAttribute("data-cmdk-scope");
      ENH.state.cmdk.activeIdx = 0;
      ENH.render();
      return;
    }
    const cmdkPick = t.closest("[data-cmdk-pick]");
    if (cmdkPick) {
      const hit = ENH.getCmdkHits()[Number(cmdkPick.getAttribute("data-cmdk-pick"))];
      if (hit) {
        ENH.state.cmdk.lastJump = hit;
        ENH.render();
        MM.toast("直达 " + hit.targetPage + "：" + hit.title.slice(0, 18));
      }
      return;
    }

    /* 场景 6 交互 */
    const setLoc = t.closest("[data-set-locale]");
    if (setLoc) {
      ENH.state.locale = setLoc.getAttribute("data-set-locale");
      ENH.render();
      return;
    }

    /* 通用动作 */
    const actEl = t.closest("[data-eact]");
    if (actEl) {
      const act = actEl.getAttribute("data-eact");
      if (act === "open-proj-picker") ENH.openProjectPickerDialog();
      else if (act === "confirm-proj-pick") {
        const p = ENH.state.project;
        let added = 0;
        p.pickerSelected.forEach(function (id) {
          const it = ENH.state.items.find(function (x) {
            return x.id === id;
          });
          if (
            it &&
            !p.tree.some(function (n) {
              return n.mediaId === id;
            })
          ) {
            p.tree.push({ id: "m-" + id, kind: it.kind, mediaId: id, title: it.title });
            added += 1;
          }
        });
        p.pickerSelected.clear();
        MM.closeDialog();
        ENH.render();
        MM.toast("已从音视频库关联 " + added + " 条内容到项目「" + p.name + "」");
      } else if (act === "open-plugin-dlg") ENH.openPluginBatchDialog();
      else if (act === "ep-select-all") {
        ENH.state.pluginBatch.episodes.forEach(function (e) {
          if (!e.dup) e.selected = true;
        });
        ENH.openPluginBatchDialog();
      } else if (act === "run-plugin-batch") runPluginBatchDemo(false);
      else if (act === "retry-plugin-failed") runPluginBatchDemo(true);
      else if (act === "reset-plugin-batch") {
        ENH.state.pluginBatch.phase = "picking";
        ENH.state.pluginBatch.episodes.forEach(function (e) {
          e.status = "idle";
          e.err = "";
        });
        ENH.openPluginBatchDialog();
      } else if (act === "open-tr-opts") openTranscribeOptionsDialog();
      else if (act === "start-batch-tr") {
        const sel = ENH.state.batchSelected;
        let cnt = 0;
        ENH.state.items.forEach(function (it) {
          if (sel.has(it.id) && (it.trState === "none" || it.trState === "failed")) {
            it.trState = "queued";
            it.trPct = 0;
            cnt += 1;
          }
        });
        MM.closeDialog();
        startTranscribeQueueTicker();
        ENH.render();
        MM.toast("已将 " + cnt + " 条音视频加入本地转写队列");
      } else if (act === "toggle-tr-queue") {
        const tasks = ENH.state.items.filter(function (i) {
          return i.trState === "running" || i.trState === "queued" || i.trState === "failed";
        });
        MM.openPop(
          actEl,
          '<div class="pop-head">后台语音转写队列</div>' +
            tasks
              .map(function (it) {
                return (
                  '<div class="pop-item"><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
                  MM.esc(it.title) +
                  "</span>" +
                  '<span class="right-hint">' +
                  (it.trState === "running"
                    ? it.trPct + "%"
                    : it.trState === "queued"
                      ? "等待"
                      : "失败") +
                  "</span></div>"
                );
              })
              .join(""),
          250
        );
      } else if (act === "bt-select-all") {
        ENH.state.items.forEach(function (i) {
          ENH.state.batchSelected.add(i.id);
        });
        ENH.render();
      } else if (act === "clear-jump") {
        ENH.state.cmdk.lastJump = null;
        ENH.render();
      } else if (act === "toggle-i18n-batch") {
        ENH.state.i18nBatchDemo = !ENH.state.i18nBatchDemo;
        ENH.render();
      } else if (act === "toggle-i18n-empty") {
        ENH.state.i18nEmptyDemo = !ENH.state.i18nEmptyDemo;
        ENH.render();
      }
    }
  });

  /* ⌘K 键盘上下选择与回车跳转 */
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") {
      if (!document.getElementById("pop-wrap").hidden) {
        MM.closePop();
        return;
      }
      if (!document.getElementById("dlg-mask").hidden) {
        MM.closeDialog();
        return;
      }
    }
    if (ENH.state.scene === "global-search") {
      const hits = ENH.getCmdkHits();
      if (!hits.length) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        ENH.state.cmdk.activeIdx = (ENH.state.cmdk.activeIdx + 1) % hits.length;
        ENH.render();
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        ENH.state.cmdk.activeIdx = (ENH.state.cmdk.activeIdx - 1 + hits.length) % hits.length;
        ENH.render();
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        const hit = hits[Math.min(ENH.state.cmdk.activeIdx, hits.length - 1)];
        if (hit) {
          ENH.state.cmdk.lastJump = hit;
          ENH.render();
        }
      }
    }
  });

  document.getElementById("btn-theme").addEventListener("click", function () {
    const next = document.body.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.body.setAttribute("data-theme", next);
    this.textContent = next === "dark" ? "浅色模式" : "深色模式";
  });
  document.getElementById("btn-reset").addEventListener("click", function () {
    stopEnhTimers();
    ENH.initState();
    ENH.applyScene("project-link");
    MM.toast("已重置 6 项增强演示数据");
  });

  ENH.applyScene("project-link");
})();
