/* 状态机、播放/录音节拍、标签树维护与业务操作 */
(function () {
  const MM = (window.MM = window.MM || {});

  let playTimer = null;
  let recTimer = null;

  MM.stopTimers = function () {
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = null;
    }
    if (recTimer) {
      clearInterval(recTimer);
      recTimer = null;
    }
  };

  MM.getActiveItem = function () {
    return MM.state.items.find(function (x) {
      return x.id === MM.state.activeId;
    });
  };

  /* 播放进度推进与半自动完播状态机 */
  MM.setPosition = function (it, nextSec, allowAutoDone) {
    if (!it || !it.duration) return;
    const prevPos = it.position;
    const prevSt = it.status;
    it.position = Math.max(0, Math.min(it.duration, Math.round(nextSec)));
    it.lastOpen = Date.now() / 1000;

    if (it.status === "unwatched" && it.position > 0) {
      it.status = "watching";
    }
    const nearEnd = it.position / it.duration >= 0.92 || it.duration - it.position <= 30;
    if (allowAutoDone && it.status === "watching" && nearEnd) {
      it.status = "done";
      MM.render();
      MM.toast(
        "进度已达 " +
          Math.round((it.position / it.duration) * 100) +
          "%，已自动标记为「" +
          MM.statusLabel("done", it.kind) +
          "」",
        function () {
          it.status = prevSt === "unwatched" ? "watching" : prevSt;
          it.position = prevPos;
          MM.render();
        }
      );
      return;
    }
    MM.render();
  };

  MM.togglePlay = function () {
    const it = MM.getActiveItem();
    if (!it || it.sourceMissing || it.pluginDisabled) return;
    MM.state.detail.playing = !MM.state.detail.playing;
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = null;
    }
    if (MM.state.detail.playing) {
      if (it.status === "unwatched") it.status = "watching";
      playTimer = setInterval(function () {
        const cur = MM.getActiveItem();
        if (!cur || !MM.state.detail.playing) {
          clearInterval(playTimer);
          playTimer = null;
          return;
        }
        if (cur.position >= cur.duration) {
          MM.state.detail.playing = false;
          clearInterval(playTimer);
          playTimer = null;
          MM.render();
          return;
        }
        MM.setPosition(cur, cur.position + Math.max(1, Math.round(MM.state.detail.rate * 2)), true);
      }, 900);
    }
    MM.render();
  };

  MM.openDetail = function (id) {
    MM.stopTimers();
    MM.state.recording.active = false;
    MM.state.detail.playing = false;
    MM.state.detail.activeNoteIdx = 0;
    MM.state.route = "detail";
    MM.state.activeId = id;
    const it = MM.getActiveItem();
    if (it) {
      it.lastOpen = Date.now() / 1000;
      if (it.status === "unwatched" && !it.sourceMissing && !it.pluginDisabled) {
        it.status = "watching";
        MM.toast("已打开播放，状态自动转为「" + MM.statusLabel("watching", it.kind) + "」");
      }
    }
    MM.closePop();
    MM.render();
  };

  /* 实时录音启动与结束保存 */
  MM.startNewRecording = function (title, tags) {
    MM.stopTimers();
    const id = "rec-" + Date.now();
    const item = {
      id: id,
      kind: "audio",
      sourceKind: "recording",
      sourceLabel: "内置录音",
      title:
        title ||
        "即时语音笔记 · " +
          new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
      author: "我",
      venue: "实时录音",
      memo: "",
      tags: tags && tags.length ? tags : ["工作/会议"],
      status: "watching",
      prevStatus: "watching",
      duration: 146,
      position: 0,
      lastOpen: Date.now() / 1000,
      updated: "刚刚",
      peaks: [],
      transcriptStatus: "none",
      crossRefs: 0,
      linkedProjects: [],
      chapters: [],
      speakers: ["说话人 1"],
      segments: [],
      notes: [
        {
          id: "nr-" + Date.now(),
          title: "现场速记",
          blocks: [{ type: "ts", t: 38, text: "先记录核心讨论结论，录音结束后再补充转写核对。" }],
        },
      ],
    };
    MM.state.items.unshift(item);
    MM.state.route = "detail";
    MM.state.activeId = id;
    MM.state.detail.playing = false;
    MM.state.detail.activeNoteIdx = 0;
    MM.state.recording = {
      active: true,
      paused: false,
      elapsed: 146,
      bars: Array.from({ length: 40 }, function (_, i) {
        return Number((0.2 + Math.abs(Math.sin(i * 0.6)) * 0.65).toFixed(2));
      }),
    };
    MM.startRecTicker();
    MM.render();
  };

  MM.startRecTicker = function () {
    if (recTimer) clearInterval(recTimer);
    recTimer = setInterval(function () {
      const r = MM.state.recording;
      if (!r.active || r.paused) return;
      r.elapsed += 1;
      r.bars.shift();
      r.bars.push(Number((0.18 + Math.random() * 0.76).toFixed(2)));
      const it = MM.getActiveItem();
      if (it) it.duration = r.elapsed;
      MM.render();
    }, 1000);
  };

  MM.finishRecording = function () {
    const it = MM.getActiveItem();
    const elapsed = MM.state.recording.elapsed;
    MM.stopTimers();
    MM.state.recording.active = false;
    if (it) {
      it.duration = Math.max(12, elapsed);
      it.position = 0;
      it.peaks = MM.state.recording.bars.slice();
      it.transcriptStatus = "transcribing";
      it.transcribePct = 18;
      MM.toast("录音已保存（" + MM.fmtTime(it.duration) + "），已自动切换为波形回放并开始后台转写");
    }
    MM.render();
  };

  /* 批量与单条状态更新（支持撤回） */
  MM.setItemsStatus = function (ids, nextStatus) {
    const snap = [];
    MM.state.items.forEach(function (it) {
      if (ids.indexOf(it.id) >= 0) {
        snap.push({ id: it.id, status: it.status, prevStatus: it.prevStatus });
        if (nextStatus === "unarchive") {
          it.status = it.prevStatus && it.prevStatus !== "archived" ? it.prevStatus : "watching";
        } else {
          if (nextStatus === "archived" && it.status !== "archived") it.prevStatus = it.status;
          it.status = nextStatus;
        }
      }
    });
    MM.state.selected.clear();
    MM.render();
    const label =
      nextStatus === "unarchive"
        ? "取消归档"
        : "状态已更新为「" + MM.statusLabel(nextStatus, "video") + "」";
    MM.toast(label + "（共 " + snap.length + " 项）", function () {
      snap.forEach(function (s) {
        const it = MM.state.items.find(function (x) {
          return x.id === s.id;
        });
        if (it) {
          it.status = s.status;
          it.prevStatus = s.prevStatus;
        }
      });
      MM.render();
    });
  };

  /* 三态标签应用 */
  MM.applyTagStates = function (ids, tagStates) {
    const snap = [];
    MM.state.items.forEach(function (it) {
      if (ids.indexOf(it.id) < 0) return;
      snap.push({ id: it.id, tags: it.tags.slice() });
      Object.keys(tagStates).forEach(function (tag) {
        const st = tagStates[tag];
        const idx = it.tags.indexOf(tag);
        if (st === "on" && idx < 0) it.tags.push(tag);
        if (st === "off" && idx >= 0) it.tags.splice(idx, 1);
      });
    });
    MM.render();
    MM.toast("已更新 " + snap.length + " 项标签", function () {
      snap.forEach(function (s) {
        const it = MM.state.items.find(function (x) {
          return x.id === s.id;
        });
        if (it) it.tags = s.tags;
      });
      MM.render();
    });
  };

  /* 侧栏标签重命名 / 删除级联 */
  MM.openTagContextMenu = function (anchorEl, path) {
    const pop = MM.openPop(
      anchorEl,
      '<button class="pop-item" type="button" data-tm-act="rename">' +
        MM.ic("edit", "sm") +
        "重命名路径…</button>" +
        '<button class="pop-item danger" type="button" data-tm-act="delete">' +
        MM.ic("trash", "sm") +
        "删除标签（含子标签）</button>",
      196
    );
    if (!pop) return;
    pop.querySelector('[data-tm-act="rename"]').addEventListener("click", function () {
      MM.closePop();
      const next = window.prompt("输入新的标签路径（将同步更新下级子标签）：", path);
      if (!next || !next.trim() || next.trim() === path) return;
      const clean = next.trim().replace(/^\/+|\/+$/g, "");
      MM.state.items.forEach(function (it) {
        it.tags = it.tags.map(function (t) {
          if (t === path) return clean;
          if (t.indexOf(path + "/") === 0) return clean + t.slice(path.length);
          return t;
        });
      });
      if (MM.state.filter.tag === path) MM.state.filter.tag = clean;
      MM.render();
      MM.toast("已将标签「" + path + "」重命名为「" + clean + "」");
    });
    pop.querySelector('[data-tm-act="delete"]').addEventListener("click", function () {
      MM.closePop();
      const snap = MM.state.items.map(function (it) {
        return { id: it.id, tags: it.tags.slice() };
      });
      MM.state.items.forEach(function (it) {
        it.tags = it.tags.filter(function (t) {
          return t !== path && t.indexOf(path + "/") !== 0;
        });
      });
      if (MM.state.filter.tag === path) MM.state.filter.tag = "";
      MM.render();
      MM.toast("已从所有音视频中移除标签「" + path + "」", function () {
        snap.forEach(function (s) {
          const it = MM.state.items.find(function (x) {
            return x.id === s.id;
          });
          if (it) it.tags = s.tags;
        });
        MM.render();
      });
    });
  };

  /* 单条音视频右键 / 菜单 */
  MM.openItemMenu = function (anchorEl, id) {
    const it = MM.state.items.find(function (x) {
      return x.id === id;
    });
    if (!it) return;
    const isArch = it.status === "archived";
    const pop = MM.openPop(
      anchorEl,
      '<button class="pop-item" type="button" data-im="open">' +
        MM.ic("play", "sm") +
        "打开详情页</button>" +
        '<button class="pop-item" type="button" data-im="info">' +
        MM.ic("info", "sm") +
        "编辑信息与元数据…</button>" +
        '<button class="pop-item" type="button" data-im="tags">' +
        MM.ic("tag", "sm") +
        "设置标签…</button>" +
        '<button class="pop-item" type="button" data-im="link">' +
        MM.ic("project", "sm") +
        "加入项目…</button>" +
        '<div class="pop-sep"></div>' +
        '<button class="pop-item" type="button" data-im="done">' +
        MM.ic("check", "sm") +
        "标记为" +
        MM.statusLabel("done", it.kind) +
        "</button>" +
        '<button class="pop-item" type="button" data-im="archive">' +
        MM.ic("archive", "sm") +
        (isArch ? "取消归档" : "归档") +
        "</button>" +
        '<div class="pop-sep"></div>' +
        '<button class="pop-item danger" type="button" data-im="delete">' +
        MM.ic("trash", "sm") +
        "从库中删除…</button>",
      206
    );
    if (!pop) return;
    pop.querySelectorAll("[data-im]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const act = btn.getAttribute("data-im");
        MM.closePop();
        if (act === "open") MM.openDetail(id);
        else if (act === "info") MM.openInfoDialog(id);
        else if (act === "tags") MM.openTagPicker(anchorEl, [id]);
        else if (act === "link") MM.openLinkProjectDialog([id]);
        else if (act === "done") MM.setItemsStatus([id], "done");
        else if (act === "archive") MM.setItemsStatus([id], isArch ? "unarchive" : "archived");
        else if (act === "delete") MM.openDeleteImpactDialog([id]);
      });
    });
  };

  /* 状态选择菜单 */
  MM.openStatusMenu = function (anchorEl, ids) {
    const pop = MM.openPop(
      anchorEl,
      '<div class="pop-head">切换状态（' +
        ids.length +
        " 项）</div>" +
        ["unwatched", "watching", "done", "archived"]
          .map(function (st) {
            return (
              '<button class="pop-item" type="button" data-st-pick="' +
              st +
              '">' +
              '<span class="status-badge st-' +
              st +
              '"><span class="dot"></span>' +
              MM.statusLabel(st, "video") +
              "</span></button>"
            );
          })
          .join(""),
      180
    );
    if (!pop) return;
    pop.querySelectorAll("[data-st-pick]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        MM.closePop();
        MM.setItemsStatus(ids, btn.getAttribute("data-st-pick"));
      });
    });
  };

  MM.deleteItems = function (ids) {
    MM.state.items = MM.state.items.filter(function (it) {
      return ids.indexOf(it.id) < 0;
    });
    ids.forEach(function (id) {
      MM.state.selected.delete(id);
    });
    if (MM.state.route === "detail" && ids.indexOf(MM.state.activeId) >= 0) {
      MM.state.route = "library";
    }
    MM.render();
    MM.toast("已从音视频库永久删除 " + ids.length + " 项记录");
  };
})();
