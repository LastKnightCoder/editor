/* 独立视频/音频/实时录音详情页（与项目内 VideoNoteView / AudioNoteView 同款体验） */
(function () {
  const MM = (window.MM = window.MM || {});

  function findActiveSegment(it) {
    if (!it.segments || !it.segments.length) return null;
    let active = it.segments[0];
    for (let i = 0; i < it.segments.length; i++) {
      if (it.segments[i].t <= it.position + 2) active = it.segments[i];
    }
    return active;
  }

  function renderVideoStage(it) {
    if (it.sourceMissing || it.pluginDisabled) {
      const missing = Boolean(it.sourceMissing);
      return (
        '<div class="broken-stage">' +
        '<div class="broken-ico">' +
        MM.ic("warn", "lg") +
        "</div>" +
        "<h4>" +
        (missing ? "本地源文件已移动或不可访问" : "关联的在线视频插件未启用") +
        "</h4>" +
        "<p>" +
        (missing
          ? "路径 " +
            MM.esc(it.sourcePath || "/Volumes/Archive/video.mp4") +
            " 未找到。原有转写稿、多篇笔记与跨文档时间戳仍完整可读。"
          : "该条目来自「" +
            MM.esc(it.sourceLabel) +
            "」，启用对应插件即可恢复在线播放；既有转写与笔记不受影响。") +
        "</p>" +
        '<div class="broken-acts">' +
        '<button class="btn sm pri" type="button" data-act="' +
        (missing ? "relink-file" : "enable-plugin") +
        '" data-id="' +
        it.id +
        '">' +
        (missing ? "重新定位本地文件" : "一键启用插件（演示）") +
        "</button>" +
        '<button class="btn sm" type="button" data-open-info="' +
        it.id +
        '">查看来源信息</button>' +
        "</div></div>"
      );
    }

    const d = MM.state.detail;
    const pct = it.duration ? Math.min(100, (it.position / it.duration) * 100) : 0;
    const activeSeg = findActiveSegment(it);
    const noteMarks = [];
    it.notes.forEach(function (n) {
      n.blocks.forEach(function (b) {
        if (b.t != null) noteMarks.push(b.t);
      });
    });

    const marksHtml = noteMarks
      .map(function (t) {
        const p = it.duration ? Math.min(99, (t / it.duration) * 100) : 0;
        return (
          '<span class="scrub-mark" style="left:' +
          p.toFixed(1) +
          '%" title="笔记时间点 ' +
          MM.fmtTime(t) +
          '"></span>'
        );
      })
      .join("");
    const chapHtml = (it.chapters || [])
      .slice(1)
      .map(function (t) {
        const p = it.duration ? Math.min(99, (t / it.duration) * 100) : 0;
        return '<span class="scrub-chapter" style="left:' + p.toFixed(1) + '%"></span>';
      })
      .join("");

    return (
      '<div class="video-box">' +
      '<div class="video-frame" data-act="toggle-play" style="background:linear-gradient(145deg,hsl(' +
      (it.hue || 24) +
      ' 32% 22%),#191510)">' +
      '<div class="video-slide-tag">' +
      MM.esc(it.venue || it.sourceLabel) +
      " · " +
      MM.fmtTime(it.position) +
      "</div>" +
      '<span class="video-paused-pill">' +
      (d.playing ? "播放中 " + d.rate + "x" : "点击画面播放 · 空格键") +
      "</span>" +
      '<div class="video-slide-main">' +
      "<h2>" +
      MM.esc(it.title) +
      "</h2>" +
      "<p>" +
      MM.esc(
        activeSeg ? activeSeg.text : "视频画面就绪，控制条位于画面下方纸面区，不遮挡字幕与正文。"
      ) +
      "</p>" +
      "</div>" +
      (d.showSub && activeSeg
        ? '<div class="video-sub-caption">' + MM.esc(activeSeg.text) + "</div>"
        : "<div></div>") +
      "</div>" +
      '<div class="player-bar">' +
      '<div class="scrub-wrap" id="video-scrub" title="点击或拖动跳转进度">' +
      '<div class="scrub-track">' +
      '<div class="scrub-fill" style="width:' +
      pct.toFixed(1) +
      '%"></div>' +
      chapHtml +
      marksHtml +
      '<div class="scrub-thumb" style="left:' +
      pct.toFixed(1) +
      '%"></div>' +
      "</div></div>" +
      '<div class="ctrl-row">' +
      '<div class="ctrl-group">' +
      '<button class="icon-btn" type="button" data-act="toggle-play" title="播放/暂停">' +
      MM.ic(d.playing ? "pause" : "play") +
      "</button>" +
      '<button class="btn xs ghost" type="button" data-seek-delta="-15">-15s</button>' +
      '<button class="btn xs ghost" type="button" data-seek-delta="15">+15s</button>' +
      '<span class="time-readout">' +
      MM.fmtTime(it.position) +
      " / " +
      MM.fmtTime(it.duration) +
      "</span>" +
      "</div>" +
      '<div class="ctrl-group">' +
      '<button class="btn xs ghost" type="button" data-act="cycle-rate">' +
      d.rate.toFixed(2).replace(/\.00$/, ".0") +
      "x</button>" +
      '<button class="icon-btn sm' +
      (d.showSub ? " on" : "") +
      '" type="button" data-act="toggle-sub" title="字幕显示">' +
      MM.ic("sub", "sm") +
      "</button>" +
      '<button class="btn xs" type="button" data-act="insert-shot">' +
      MM.ic("camera", "sm") +
      "截图入笔记</button>" +
      "</div></div></div></div>"
    );
  }

  function renderAudioStage(it) {
    const s = MM.state;
    if (s.recording.active) {
      const r = s.recording;
      const barsHtml = r.bars
        .map(function (v) {
          return (
            '<span class="rec-bar" style="height:' +
            Math.max(12, Math.round(v * 100)) +
            '%"></span>'
          );
        })
        .join("");
      return (
        '<div class="rec-deck">' +
        '<div class="rec-top">' +
        '<div class="rec-indicator"><span class="rec-dot' +
        (r.paused ? " paused" : "") +
        '"></span>' +
        "<span>" +
        (r.paused ? "录音已暂停" : "正在实时录音 · 边录边记笔记") +
        "</span></div>" +
        '<span class="rec-clock">' +
        MM.fmtTime(r.elapsed) +
        "</span>" +
        "</div>" +
        '<div class="rec-bars">' +
        barsHtml +
        "</div>" +
        '<div class="ctrl-row">' +
        '<div class="ctrl-group">' +
        '<button class="btn xs" type="button" data-act="rec-toggle-pause">' +
        MM.ic(r.paused ? "play" : "pause", "sm") +
        (r.paused ? "继续录音" : "暂停") +
        "</button>" +
        '<button class="btn xs" type="button" data-act="insert-ts">' +
        MM.ic("clock", "sm") +
        "打点 " +
        MM.fmtTime(r.elapsed) +
        "</button>" +
        "</div>" +
        '<button class="btn sm pri" type="button" data-act="rec-finish">' +
        MM.ic("stop", "sm") +
        "结束并保存录音</button>" +
        "</div></div>"
      );
    }

    const d = s.detail;
    const ratio = it.duration ? Math.min(1, it.position / it.duration) : 0;
    const noteDots = [];
    it.notes.forEach(function (n) {
      n.blocks.forEach(function (b) {
        if (b.t != null) noteDots.push(b.t);
      });
    });
    const dotsHtml = noteDots
      .map(function (t) {
        const p = it.duration ? Math.min(99, (t / it.duration) * 100) : 0;
        return (
          '<span class="wave-note-dot" style="left:' +
          p.toFixed(1) +
          '%" title="笔记锚点 ' +
          MM.fmtTime(t) +
          '"></span>'
        );
      })
      .join("");

    return (
      '<div class="audio-deck">' +
      '<div class="audio-head">' +
      '<div class="audio-speakers">' +
      (it.speakers && it.speakers.length ? it.speakers : ["单轨音频"])
        .map(function (sp) {
          return '<span class="spk-chip">' + MM.esc(sp) + "</span>";
        })
        .join("") +
      "</div>" +
      '<span class="time-readout">' +
      MM.fmtTime(it.position) +
      " / " +
      MM.fmtTime(it.duration) +
      "</span>" +
      "</div>" +
      '<div class="audio-wave-box" id="audio-scrub" title="点击波形任意位置跳转">' +
      MM.renderWaveSvg(it.peaks, ratio, 54) +
      '<div class="wave-playhead" style="left:' +
      (ratio * 100).toFixed(1) +
      '%"></div>' +
      dotsHtml +
      "</div>" +
      '<div class="ctrl-row">' +
      '<div class="ctrl-group">' +
      '<button class="icon-btn" type="button" data-act="toggle-play">' +
      MM.ic(d.playing ? "pause" : "play") +
      "</button>" +
      '<button class="btn xs ghost" type="button" data-seek-delta="-15">-15s</button>' +
      '<button class="btn xs ghost" type="button" data-seek-delta="15">+15s</button>' +
      '<button class="btn xs ghost" type="button" data-act="cycle-rate">' +
      d.rate.toFixed(2).replace(/\.00$/, ".0") +
      "x</button>" +
      "</div>" +
      '<div class="ctrl-group">' +
      '<button class="btn xs' +
      (d.skipSilence ? " pri" : "") +
      '" type="button" data-act="toggle-silence">跳过静音</button>' +
      '<button class="btn xs" type="button" data-act="insert-ts">' +
      MM.ic("clock", "sm") +
      "插入时间点</button>" +
      "</div></div></div>"
    );
  }

  function renderTranscript(it) {
    const activeSeg = findActiveSegment(it);
    let body = "";
    if (MM.state.recording.active) {
      body =
        '<div style="padding:18px 14px;color:var(--ink2);font-size:12px;line-height:1.7">' +
        "<strong>实时录音中</strong>：停止录音后可一键发起离线语音转写并自动区分说话人；现在即可在右侧边听边打点记录要点。" +
        "</div>";
    } else if (it.transcriptStatus === "transcribing") {
      body =
        '<div style="padding:18px 14px">' +
        '<div style="font-size:12.5px;font-weight:500;margin-bottom:6px">本地模型转写中 · ' +
        (it.transcribePct || 64) +
        "%</div>" +
        '<div class="mini-prog" style="height:6px"><i style="width:' +
        (it.transcribePct || 64) +
        '%"></i></div>' +
        '<p style="font-size:12px;color:var(--ink3);margin-top:8px">后台增量处理中，不影响当前播放与记笔记。</p>' +
        "</div>";
    } else if (!it.segments || !it.segments.length) {
      body =
        '<div style="padding:22px 14px;text-align:center">' +
        '<p style="margin:0 0 10px;color:var(--ink2);font-size:12.5px">暂无转写稿</p>' +
        '<button class="btn sm" type="button" data-act="start-transcribe" data-id="' +
        it.id +
        '">' +
        MM.ic("spark", "sm") +
        "发起语音转写</button>" +
        "</div>";
    } else {
      body = it.segments
        .map(function (seg, idx) {
          const isAct = activeSeg && activeSeg.t === seg.t;
          return (
            '<div class="tr-seg' +
            (isAct ? " active" : "") +
            '" data-seek-to="' +
            seg.t +
            '">' +
            '<div class="tr-seg-top">' +
            '<span class="tr-spk">' +
            MM.esc(seg.spk) +
            "</span>" +
            '<span class="tr-ts">' +
            MM.fmtTime(seg.t) +
            "</span>" +
            "</div>" +
            '<p class="tr-text">' +
            MM.esc(seg.text) +
            "</p>" +
            '<div class="tr-acts">' +
            '<button class="btn xs" type="button" data-quote-seg="' +
            idx +
            '">' +
            MM.ic("quote", "sm") +
            "摘录到笔记</button>" +
            '<button class="btn xs ghost" type="button" data-ask-seg="' +
            idx +
            '">' +
            MM.ic("spark", "sm") +
            "问 AI</button>" +
            "</div></div>"
          );
        })
        .join("");
    }

    return (
      '<div class="tr-pane">' +
      '<div class="tr-head"><span>同步转写稿</span><span style="font-weight:400;color:var(--ink3)">点击段落跳转播放</span></div>' +
      '<div class="tr-list">' +
      body +
      "</div>" +
      "</div>"
    );
  }

  function renderNotesCol(it) {
    const d = MM.state.detail;
    if (!it.notes.length) {
      it.notes.push({ id: "n-" + Date.now(), title: "学习笔记", blocks: [] });
    }
    const idx = Math.min(d.activeNoteIdx, it.notes.length - 1);
    const note = it.notes[idx];
    const curSec = MM.state.recording.active ? MM.state.recording.elapsed : it.position;

    const tabsHtml =
      it.notes
        .map(function (n, i) {
          return (
            '<button class="note-tab' +
            (i === idx ? " on" : "") +
            '" type="button" data-note-tab="' +
            i +
            '">' +
            MM.esc(n.title) +
            "</button>"
          );
        })
        .join("") +
      '<button class="icon-btn sm" type="button" data-act="new-note-tab" title="新建关联笔记">' +
      MM.ic("plus", "sm") +
      "</button>";

    const blocksHtml = note.blocks.length
      ? note.blocks
          .map(function (b) {
            if (b.type === "shot") {
              return (
                '<div class="shot-card">' +
                '<div class="shot-thumb">' +
                MM.fmtTime(b.t) +
                "</div>" +
                '<div><button class="ts-pill" type="button" data-seek-to="' +
                b.t +
                '">' +
                MM.ic("camera", "sm") +
                MM.fmtTime(b.t) +
                "</button>" +
                '<div style="margin-top:3px;font-size:12.5px">' +
                MM.esc(b.caption) +
                "</div></div></div>"
              );
            }
            if (b.type === "ts") {
              return (
                '<div class="note-block">' +
                '<button class="ts-pill" type="button" data-seek-to="' +
                b.t +
                '">' +
                MM.ic("clock", "sm") +
                MM.fmtTime(b.t) +
                "</button>" +
                "<span>" +
                MM.esc(b.text) +
                "</span></div>"
              );
            }
            return '<div class="note-block">' + MM.esc(b.text) + "</div>";
          })
          .join("")
      : '<p style="color:var(--ink3);font-size:12.5px">点击上方「插入时间戳」或从左侧转写稿一键摘录，笔记正文复用系统共用正文表，可被其他文档与白板直接引用。</p>';

    return (
      '<div class="notes-col">' +
      '<div class="note-tabs">' +
      tabsHtml +
      "</div>" +
      '<div class="note-tools">' +
      '<div style="display:flex;gap:6px">' +
      '<button class="btn xs" type="button" data-act="insert-ts">' +
      MM.ic("clock", "sm") +
      "插入时间点 " +
      MM.fmtTime(curSec) +
      "</button>" +
      (it.kind === "video"
        ? '<button class="btn xs" type="button" data-act="insert-shot">' +
          MM.ic("camera", "sm") +
          "视频截图</button>"
        : "") +
      "</div>" +
      '<span style="font-size:11px;color:var(--ink3)">已自动保存 · 共用正文</span>' +
      "</div>" +
      '<div class="note-body">' +
      '<h3 class="note-h">' +
      MM.esc(note.title) +
      "</h3>" +
      blocksHtml +
      "</div>" +
      '<form class="note-compose" id="note-compose-form">' +
      '<input class="inp sm" id="note-compose-inp" placeholder="输入笔记内容，回车自动带入当前时间点 ' +
      MM.fmtTime(curSec) +
      '…">' +
      '<button class="btn sm pri" type="submit">记下</button>' +
      "</form></div>"
    );
  }

  function renderAiDock() {
    const d = MM.state.detail;
    if (!d.aiOpen) return "";
    return (
      '<aside class="ai-dock">' +
      '<div class="ai-head"><span>' +
      MM.ic("spark", "sm") +
      " 音视频 AI 助手</span>" +
      '<button class="icon-btn sm" type="button" data-act="toggle-ai">' +
      MM.ic("close", "sm") +
      "</button></div>" +
      '<div class="ai-ctx">上下文：当前转写稿 + 全部关联笔记</div>' +
      '<div class="ai-msgs">' +
      d.aiMessages
        .map(function (m) {
          return '<div class="ai-msg ' + m.role + '">' + MM.esc(m.text) + "</div>";
        })
        .join("") +
      "</div>" +
      '<div class="ai-prompts">' +
      '<button class="btn xs" type="button" data-ai-quick="总结这期核心结论">总结核心结论</button>' +
      '<button class="btn xs" type="button" data-ai-quick="提炼可执行行动项">提炼行动项</button>' +
      "</div>" +
      '<form class="ai-input" id="ai-form">' +
      '<input class="inp sm" id="ai-inp" placeholder="围绕转写与笔记提问…">' +
      '<button class="btn sm pri" type="submit">发送</button>' +
      "</form></aside>"
    );
  }

  MM.renderDetail = function () {
    const s = MM.state;
    const it =
      s.items.find(function (x) {
        return x.id === s.activeId;
      }) || s.items[0];
    if (!it) return MM.renderLibrary();

    const projBadges = it.linkedProjects
      .map(function (pid) {
        const p = MM.PROJECTS.find(function (x) {
          return x.id === pid;
        });
        return p
          ? '<button class="proj-badge" type="button" data-act="fake-nav" data-label="项目：' +
              MM.esc(p.title) +
              '" title="该条目同时关联在项目中">' +
              MM.ic("project", "sm") +
              MM.esc(p.title) +
              "</button>"
          : "";
      })
      .join("");

    return (
      '<section class="detail-wrap">' +
      '<header class="detail-top">' +
      '<div class="detail-top-left">' +
      (s.sideCollapsed
        ? '<button class="icon-btn sm" type="button" data-act="toggle-side" title="展开侧栏">' +
          MM.ic("sidebar", "sm") +
          "</button>"
        : "") +
      '<button class="btn xs ghost" type="button" data-act="go-library">' +
      MM.ic("back", "sm") +
      "音视频</button>" +
      '<span class="crumb-sep">/</span>' +
      '<span class="detail-title" title="' +
      MM.esc(it.title) +
      '">' +
      MM.esc(it.title) +
      "</span>" +
      '<div class="meta-pill">' +
      '<button type="button" data-detail-status="' +
      it.id +
      '" title="切换观看/收听状态">' +
      '<span class="status-badge st-' +
      (s.recording.active ? "recording" : it.status) +
      '" style="padding:1px 6px">' +
      '<span class="dot"></span>' +
      (s.recording.active ? "录音中" : MM.statusLabel(it.status, it.kind)) +
      "</span></button>" +
      '<span class="meta-div"></span>' +
      '<button type="button" data-detail-tags="' +
      it.id +
      '" title="管理标签">' +
      MM.ic("tag", "sm") +
      (it.tags.length ? it.tags.length + " 标签" : "加标签") +
      "</button>" +
      '<span class="meta-div"></span>' +
      '<button type="button" data-open-info="' +
      it.id +
      '" title="查看与编辑信息">' +
      MM.ic("info", "sm") +
      "信息</button>" +
      "</div>" +
      projBadges +
      "</div>" +
      '<div class="detail-top-right">' +
      (!s.recording.active && !it.sourceMissing && !it.pluginDisabled && it.status !== "done"
        ? '<button class="btn xs" type="button" data-act="demo-jump-95" title="演示进度 ≥ 92% 自动完播与撤回">跳至 95%</button>'
        : "") +
      '<button class="btn xs' +
      (s.detail.aiOpen ? " pri" : "") +
      '" type="button" data-act="toggle-ai">' +
      MM.ic("spark", "sm") +
      "AI 助手</button>" +
      '<button class="icon-btn sm" type="button" data-item-menu="' +
      it.id +
      '" title="更多操作">' +
      MM.ic("more", "sm") +
      "</button>" +
      "</div>" +
      "</header>" +
      '<div class="detail-stage">' +
      '<div class="media-col">' +
      (it.kind === "video" ? renderVideoStage(it) : renderAudioStage(it)) +
      renderTranscript(it) +
      "</div>" +
      renderNotesCol(it) +
      renderAiDock() +
      "</div></section>"
    );
  };
})();
