(function () {
  const root = (window.OpenListMockup = window.OpenListMockup || {});

  const state = {
    mediaType: "video", // video | audio
    multiple: true,
    embedded: false,
    sourceTab: "browse", // browse | link
    currentPath: "/",
    unlockedPaths: {},
    folderPwdDraft: "",
    folderPwdError: "",
    loadedMore: {},
    searchQuery: "",
    sortBy: "updated",
    selectedIds: [],
    lastCheckedIndex: -1,
    streamMode: "direct",
    serverPopOpen: false,
    submitting: false,
    submitStepText: "",
    // 粘贴链接状态
    linkInput: "",
    linkResolved: null,
    linkError: "",
  };

  function getBreadcrumb(path) {
    const { DIRECTORIES } = root.data;
    const chain = [];
    let cur = DIRECTORIES[path];
    while (cur) {
      chain.unshift(cur);
      cur = cur.parent ? DIRECTORIES[cur.parent] : null;
    }
    return chain;
  }

  function sortMedia(list) {
    const copy = list.slice();
    if (state.sortBy === "name") {
      copy.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    } else if (state.sortBy === "size") {
      copy.sort((a, b) => (b.sizeBytes || 0) - (a.sizeBytes || 0));
    } else {
      copy.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    }
    return copy;
  }

  function getVisibleBrowseRows() {
    const { DIRECTORIES, collectAllMedia } = root.data;
    const q = state.searchQuery.trim().toLowerCase();
    if (q) {
      const matched = collectAllMedia(state.mediaType).filter(item =>
        item.name.toLowerCase().includes(q)
      );
      return {
        mode: "search",
        locked: false,
        dirs: [],
        media: sortMedia(matched),
        hasMore: false,
        otherCount: 0,
      };
    }
    const dir = DIRECTORIES[state.currentPath] || DIRECTORIES["/"];
    if (dir.password && !state.unlockedPaths[dir.path]) {
      return {
        mode: "browse",
        locked: true,
        dir,
        dirs: [],
        media: [],
        hasMore: false,
        otherCount: 0,
      };
    }
    const rawItems = (dir.items || []).concat(
      state.loadedMore[dir.path] && dir.moreItems ? dir.moreItems : []
    );
    const dirs = rawItems.filter(item => item.type === "folder" || item.type === "mount");
    const media = sortMedia(rawItems.filter(item => item.type === state.mediaType));
    const otherMediaCount = rawItems.filter(
      item => item.type !== "folder" && item.type !== "mount" && item.type !== state.mediaType
    ).length;
    return {
      mode: "browse",
      locked: false,
      dir,
      dirs,
      media,
      hasMore: Boolean(dir.hasMore && !state.loadedMore[dir.path]),
      otherCount: (dir.otherFileCount || 0) + otherMediaCount,
    };
  }

  function renderMediaRow(item, index, showPath) {
    const { ui } = root;
    const selected = state.selectedIds.includes(item.id);
    const thumbClass = item.type === "audio" ? "audio" : "";
    return `
      <div
        class="file-row ${selected ? "selected" : ""}"
        data-ol-select="${ui.escapeHtml(item.id)}"
        data-ol-idx="${index}"
      >
        <div class="file-thumb ${thumbClass}">${ui.icon(item.type === "audio" ? "audio" : "video")}</div>
        <div class="file-main">
          <div class="file-name">${ui.escapeHtml(item.name)}</div>
          <div class="file-meta">
            ${item.size ? `<span>${ui.escapeHtml(item.size)}</span>` : ""}
            ${item.hasSub && item.type === "video" ? '<span class="badge">含字幕</span>' : ""}
            ${showPath && item.dirPath ? `<span>· ${ui.escapeHtml(item.dirPath)}</span>` : ""}
          </div>
        </div>
        <div class="file-right">
          ${item.updatedAt ? `<span>${ui.escapeHtml(item.updatedAt)}</span>` : ""}
          <span class="row-end-slot">
            <span class="check-box ${state.multiple ? "" : "radio"} ${selected ? "checked" : ""}">
              ${selected ? ui.icon("check") : ""}
            </span>
          </span>
        </div>
      </div>
    `;
  }

  function renderBrowseBody() {
    const { ui, data } = root;
    const view = getVisibleBrowseRows();
    const crumbs = getBreadcrumb(state.currentPath);
    const mediaLabel = state.mediaType === "video" ? "视频" : "音频";
    const allSelected =
      view.media.length > 0 && view.media.every(item => state.selectedIds.includes(item.id));

    let listHtml = "";
    if (view.locked) {
      listHtml = `
        <div class="state-center">
          <div class="lock-card">
            <div style="display:flex;align-items:center;gap:10px">
              <div class="file-thumb locked">${ui.icon("lock")}</div>
              <div>
                <div class="state-title" style="text-align:left">「${ui.escapeHtml(view.dir.name)}」已设置访问密码</div>
                <div style="font-size:11.5px;color:var(--ink-3)">输入密码解锁浏览（示例密码：2026）</div>
              </div>
            </div>
            <div style="display:flex;gap:8px">
              <input
                type="password"
                class="input input-sm"
                id="ol-folder-pwd"
                value="${ui.escapeHtml(state.folderPwdDraft)}"
                placeholder="输入目录访问密码"
              />
              <button type="button" class="btn btn-sm btn-primary" data-ol-action="unlock-folder">解锁</button>
            </div>
            ${
              state.folderPwdError
                ? `<div style="font-size:12px;color:var(--danger)">${ui.escapeHtml(state.folderPwdError)}</div>`
                : ""
            }
            <div style="display:flex;justify-content:space-between;align-items:center">
              <button type="button" class="btn btn-xs btn-ghost" data-ol-crumb="/">返回根目录</button>
              <span style="font-size:11.5px;color:var(--ink-3)">解锁后本次会话自动记住</span>
            </div>
          </div>
        </div>
      `;
    } else if (view.mode === "search" && view.media.length === 0) {
      listHtml = `
        <div class="state-center">
          <div class="state-icon">${ui.icon("search")}</div>
          <div class="state-title">没有找到匹配的${mediaLabel}</div>
          <p class="state-desc">未在已索引目录中找到包含“${ui.escapeHtml(state.searchQuery)}”的${mediaLabel}文件。</p>
          <div class="state-actions">
            <button type="button" class="btn btn-sm" data-ol-action="clear-search">清空关键词</button>
          </div>
        </div>
      `;
    } else if (view.mode === "browse" && view.dirs.length === 0 && view.media.length === 0) {
      const hasOther = view.otherCount > 0;
      listHtml = `
        <div class="state-center">
          <div class="state-icon">${ui.icon("folder")}</div>
          <div class="state-title">${hasOther ? `当前目录没有可用${mediaLabel}` : "此目录为空"}</div>
          <p class="state-desc">${
            hasOther
              ? `目录内有 ${view.otherCount} 个其他类型文件，已按当前「${mediaLabel}来源」自动过滤。`
              : "这里还没有文件，可返回上一级或强制刷新 OpenList 目录缓存。"
          }</p>
          <div class="state-actions">
            ${
              crumbs.length > 1
                ? `<button type="button" class="btn btn-sm" data-ol-crumb="${ui.escapeHtml(crumbs[crumbs.length - 2].path)}">返回上一级</button>`
                : ""
            }
            <button type="button" class="btn btn-sm btn-ghost" data-ol-action="refresh">刷新缓存</button>
          </div>
        </div>
      `;
    } else {
      const dirRows = view.dirs
        .map(d => {
          const isLocked = Boolean(d.locked && !state.unlockedPaths[d.path]);
          const thumbCls = isLocked ? "locked" : d.type === "mount" ? "mount" : "folder";
          const iconName = isLocked ? "lock" : d.type === "mount" ? "mount" : "folder";
          const subText = d.type === "mount" ? d.driver : d.countLabel;
          return `
            <div class="file-row" data-ol-dir="${ui.escapeHtml(d.path)}">
              <div class="file-thumb ${thumbCls}">${ui.icon(iconName)}</div>
              <div class="file-main">
                <div class="file-name">${ui.escapeHtml(d.name)}</div>
                <div class="file-meta">
                  <span>${ui.escapeHtml(subText || "文件夹")}</span>
                  ${isLocked ? '<span class="badge badge-warn">加密目录</span>' : ""}
                </div>
              </div>
              <div class="file-right">
                <span>${ui.escapeHtml(d.updatedAt)}</span>
                <span class="row-end-slot">${ui.icon("chevronRight")}</span>
              </div>
            </div>
          `;
        })
        .join("");
      const mediaRows = view.media
        .map((item, idx) => renderMediaRow(item, idx, view.mode === "search"))
        .join("");
      const loadMoreHtml = view.hasMore
        ? `
        <div class="load-more-row">
          <span>当前目录还有更多文件</span>
          <button type="button" class="btn btn-xs" data-ol-action="load-more" ${state.submitting ? "disabled" : ""}>加载更多（2 项）</button>
        </div>
      `
        : "";
      listHtml = dirRows + mediaRows + loadMoreHtml;
    }

    return `
      <div class="picker-tools">
        <div class="search-wrap">
          <span class="search-icon">${ui.icon("search")}</span>
          <input
            type="text"
            class="input input-sm"
            id="ol-search-input"
            value="${ui.escapeHtml(state.searchQuery)}"
            placeholder="搜索 OpenList 中的${mediaLabel}文件名…"
            ${state.submitting ? "disabled" : ""}
          />
          ${
            state.searchQuery
              ? `<button type="button" class="icon-btn search-clear" data-ol-action="clear-search" title="清空">${ui.icon("close")}</button>`
              : ""
          }
        </div>
        ${ui.renderSelect({
          id: "ol-sort",
          value: state.sortBy,
          options: data.SORT_OPTIONS,
          size: "sm",
          inline: true,
          width: 124,
          disabled: state.submitting,
          onChange: val => {
            state.sortBy = val;
            render();
          },
        })}
      </div>

      <div class="breadcrumb-bar">
        <div class="breadcrumbs">
          ${
            state.searchQuery.trim()
              ? `<span class="crumb-btn crumb-current">全站搜索：“${ui.escapeHtml(state.searchQuery.trim())}”（共 ${view.media.length} 个${mediaLabel}）</span>`
              : crumbs
                  .map((c, i) => {
                    const isLast = i === crumbs.length - 1;
                    const sep = i > 0 ? '<span class="crumb-sep">/</span>' : "";
                    return isLast
                      ? `${sep}<span class="crumb-btn crumb-current">${ui.escapeHtml(c.name)}</span>`
                      : `${sep}<button type="button" class="crumb-btn" data-ol-crumb="${ui.escapeHtml(c.path)}">${ui.escapeHtml(c.name)}</button>`;
                  })
                  .join("")
          }
        </div>
        <div style="display:flex;align-items:center;gap:4px">
          ${
            state.multiple && view.media.length > 0 && !view.locked
              ? `<button type="button" class="btn btn-xs btn-ghost" data-ol-action="toggle-all">${allSelected ? "取消全选" : "全选本页"}</button>`
              : ""
          }
          <button type="button" class="icon-btn" data-ol-action="refresh" title="强制刷新 OpenList 目录缓存" ${state.submitting ? "disabled" : ""}>${ui.icon("refresh")}</button>
        </div>
      </div>

      <div class="picker-list-area">${listHtml}</div>
    `;
  }

  function renderLinkBody() {
    const { ui } = root;
    const mediaLabel = state.mediaType === "video" ? "视频" : "音频";
    const resolved = state.linkResolved;

    const bodyHtml = !resolved
      ? `
        <div class="state-center">
          <div class="state-icon">${ui.icon("link")}</div>
          <div class="state-title">粘贴 OpenList 文件链接</div>
          <p class="state-desc">支持粘贴 OpenList 网页地址或直链地址，直接定位并添加对应的${mediaLabel}文件，无需层层展开目录。</p>
          <div class="state-actions">
            <button type="button" class="btn btn-sm" data-ol-demo-link="video">示例：视频页链接</button>
            <button type="button" class="btn btn-sm" data-ol-demo-link="audio">示例：音频直链</button>
          </div>
        </div>
      `
      : `
        <div style="padding:8px 4px;display:flex;flex-direction:column;gap:10px">
          <div class="preview-card">
            <div class="file-thumb ${resolved.type === "audio" ? "audio" : ""}">${ui.icon(resolved.type === "audio" ? "audio" : "video")}</div>
            <div class="file-main">
              <div class="file-name">${ui.escapeHtml(resolved.name)}</div>
              <div class="file-meta">
                <span>${ui.escapeHtml(resolved.size)}</span>
                <span>· ${ui.escapeHtml(resolved.provider)}</span>
                ${resolved.hasSub && resolved.type === "video" ? '<span class="badge">检测到同目录字幕</span>' : ""}
              </div>
              <div class="file-meta" style="font-family:var(--font-mono);font-size:11px">${ui.escapeHtml(resolved.path)}</div>
            </div>
            <button type="button" class="btn btn-xs btn-ghost" data-ol-action="clear-link">更换</button>
          </div>
        </div>
      `;

    return `
      <div class="link-panel">
        <div style="display:flex;align-items:center;gap:8px">
          <input
            type="text"
            class="input input-sm input-mono"
            id="ol-link-input"
            value="${ui.escapeHtml(state.linkInput)}"
            placeholder="粘贴 ${ui.escapeHtml(root.data.SERVER.url)}/... 页面链接或 /d/... 直链"
            ${state.submitting ? "disabled" : ""}
          />
          <button type="button" class="btn btn-sm btn-primary" data-ol-action="parse-link" ${state.submitting ? "disabled" : ""}>定位文件</button>
        </div>
        ${
          state.linkError
            ? `<div class="notice-bar notice-danger"><div class="notice-left"><span class="notice-icon">${ui.icon("alert")}</span><span>${ui.escapeHtml(state.linkError)}</span></div></div>`
            : ""
        }
      </div>
      <div class="picker-list-area" style="height:316px">${bodyHtml}</div>
    `;
  }

  function renderPickerInner() {
    const { ui, data } = root;
    const srv = data.SERVER;
    const mediaLabel = state.mediaType === "video" ? "视频" : "音频";
    const count =
      state.sourceTab === "link" ? (state.linkResolved ? 1 : 0) : state.selectedIds.length;
    const submitLabel =
      state.multiple && state.sourceTab === "browse"
        ? `添加${mediaLabel}${count ? ` (${count})` : ""}`
        : state.sourceTab === "link"
          ? `添加${mediaLabel}`
          : `选择${mediaLabel}`;

    return `
      <div class="picker-shell">
        <div class="picker-topbar">
          ${ui.renderSegmented({
            items: [
              { value: "browse", label: "浏览目录" },
              { value: "link", label: "粘贴链接" },
            ],
            value: state.sourceTab,
            attrName: "ol-source",
            disabled: state.submitting,
          })}
          <button type="button" class="server-pill" data-ol-action="toggle-server-pop" ${state.submitting ? "disabled" : ""}>
            <span class="dot" style="color:var(--ok)"></span>
            <span style="font-family:var(--font-mono);font-size:11.5px">${ui.escapeHtml(srv.hostLabel)}</span>
          </button>
          ${
            state.serverPopOpen
              ? `
            <div class="server-popover">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                <strong style="font-size:12.5px;font-family:var(--font-mono)">${ui.escapeHtml(srv.hostLabel)}</strong>
                <span class="badge badge-ok">已连接</span>
              </div>
              <div style="font-size:11.5px;color:var(--ink-3)">${ui.escapeHtml(srv.version)} · ${ui.escapeHtml(srv.roleLabel)} (${ui.escapeHtml(srv.username)}) · ${srv.mounts.length} 个挂载</div>
              <div style="display:flex;gap:6px">
                <button type="button" class="btn btn-xs" style="flex:1" data-ol-action="go-settings">插件设置</button>
                <button type="button" class="btn btn-xs btn-ghost" data-ol-action="close-server-pop">关闭</button>
              </div>
            </div>
          `
              : ""
          }
        </div>

        ${state.sourceTab === "browse" ? renderBrowseBody() : renderLinkBody()}

        ${
          state.submitting
            ? `
          <div class="locked-bar">
            <div style="display:flex;align-items:center;gap:8px">${ui.icon("loader")}<span>${ui.escapeHtml(state.submitStepText)}</span></div>
            <span style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px">${ui.icon("lock")}处理期间已锁定关闭</span>
          </div>
        `
            : ""
        }

        <div class="picker-footer">
          <div class="picker-footer-left">
            ${
              state.mediaType === "video"
                ? `
              <span style="font-size:12px;color:var(--ink-3)">播放</span>
              ${ui.renderSelect({
                id: "ol-picker-stream",
                value: state.streamMode,
                options: data.STREAM_MODE_OPTIONS,
                size: "sm",
                inline: true,
                width: 162,
                disabled: state.submitting,
                onChange: val => {
                  state.streamMode = val;
                  render();
                },
              })}
            `
                : `<span class="selected-summary">${count ? `已选 <strong>${count}</strong> 个音频` : "支持 Shift 连续多选"}</span>`
            }
          </div>
          <div class="picker-footer-right">
            ${
              count > 0 && state.sourceTab === "browse" && state.mediaType === "video"
                ? `<span class="selected-summary">已选 <strong>${count}</strong></span><button type="button" class="btn btn-xs btn-ghost" data-ol-action="clear-selection" ${state.submitting ? "disabled" : ""}>清空</button>`
                : count > 0 && state.sourceTab === "browse"
                  ? `<button type="button" class="btn btn-xs btn-ghost" data-ol-action="clear-selection" ${state.submitting ? "disabled" : ""}>清空</button>`
                  : ""
            }
            ${
              state.embedded
                ? ""
                : `<button type="button" class="btn btn-sm" data-ol-action="cancel" ${state.submitting ? "disabled" : ""}>取消</button>`
            }
            <button type="button" class="btn btn-sm btn-primary" data-ol-action="submit" ${count === 0 || state.submitting ? "disabled" : ""}>
              ${state.submitting ? ui.icon("loader") : ""}
              <span>${ui.escapeHtml(submitLabel)}</span>
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function render() {
    const container = document.getElementById("scene-picker");
    if (!container) return;
    const { ui } = root;
    const mediaLabel = state.mediaType === "video" ? "视频" : "音频";
    const modeTitle = state.multiple
      ? `从 OpenList 添加${mediaLabel}`
      : `从 OpenList 选择${mediaLabel}（单选）`;

    const chromeHtml = state.embedded
      ? `
        <div class="notebook-frame">
          <div class="notebook-tabs">
            <span class="notebook-tab">本地${mediaLabel}</span>
            <span class="notebook-tab">夸克网盘</span>
            <span class="notebook-tab active">OpenList</span>
          </div>
          ${renderPickerInner()}
        </div>
      `
      : `
        <div class="dialog">
          <div class="dialog-header">
            <div class="dialog-header-left">
              <div class="dialog-icon">${ui.icon("openlist")}</div>
              <div>
                <div class="dialog-title">${ui.escapeHtml(modeTitle)}</div>
                <div class="dialog-sub">${state.multiple ? "统一浏览所有已挂载网盘与 NAS，支持 Shift 批量勾选" : "白板单选模式 · 选中 1 项后插入画布"}</div>
              </div>
            </div>
            <button type="button" class="icon-btn" data-ol-action="cancel" title="关闭" ${state.submitting ? "disabled" : ""}>${ui.icon("close")}</button>
          </div>
          ${renderPickerInner()}
        </div>
      `;

    container.innerHTML = `
      <div class="control-strip">
        <div class="control-group">
          <span class="control-label">来源：</span>
          ${ui.renderSegmented({
            items: [
              { value: "video", label: "视频来源" },
              { value: "audio", label: "音频来源" },
            ],
            value: state.mediaType,
            attrName: "ol-media",
          })}
          <span class="control-label" style="margin-left:6px">模式：</span>
          ${ui.renderSegmented({
            items: [
              { value: "multi", label: "批量多选" },
              { value: "single", label: "白板单选" },
            ],
            value: state.multiple ? "multi" : "single",
            attrName: "ol-multi",
          })}
        </div>
        <div class="control-group">
          <span class="control-label">宿主形态：</span>
          ${ui.renderSegmented({
            items: [
              { value: "dialog", label: "独立弹窗" },
              { value: "embedded", label: "Notebook 内嵌" },
            ],
            value: state.embedded ? "embedded" : "dialog",
            attrName: "ol-host",
          })}
        </div>
      </div>
      ${chromeHtml}
      <div class="spec-note">
        <strong>可尝试操作：</strong>进入「阿里云盘」体验分页加载与字幕徽章；点击「私密课程库」体验加密目录解锁（密码 2026）；进入「讲义与文档」/「临时目录」查看空态区分；切至「粘贴链接」体验直接定位文件。
      </div>
    `;
  }

  function handleParseLink() {
    const { LINK_SAMPLES, SERVER } = root.data;
    const raw = state.linkInput.trim();
    state.linkError = "";
    if (!raw.startsWith(SERVER.url)) {
      state.linkResolved = null;
      state.linkError = `该链接不属于当前已连接的 OpenList 服务（${SERVER.hostLabel}），请核对服务地址或点击下方示例。`;
      render();
      return;
    }
    const isAudioUrl = /\.(m4a|mp3|flac|wav|ogg)(\?|$)/i.test(raw);
    const sample = isAudioUrl ? LINK_SAMPLES.audio.item : LINK_SAMPLES.video.item;
    if (sample.type !== state.mediaType) {
      state.linkResolved = null;
      state.linkError = `该链接对应的是${sample.type === "video" ? "视频" : "音频"}文件，与当前「${state.mediaType === "video" ? "视频" : "音频"}来源」不匹配。`;
      render();
      return;
    }
    state.linkResolved = sample;
    render();
    root.ui.showToast(`已定位文件：${sample.name}`);
  }

  function bindEvents() {
    const container = document.getElementById("scene-picker");
    if (!container) return;

    container.addEventListener("input", e => {
      if (e.target.id === "ol-search-input") {
        state.searchQuery = e.target.value;
        state.lastCheckedIndex = -1;
        const pos = e.target.selectionStart;
        render();
        const nextInput = document.getElementById("ol-search-input");
        if (nextInput) {
          nextInput.focus();
          nextInput.setSelectionRange(pos, pos);
        }
      } else if (e.target.id === "ol-folder-pwd") {
        state.folderPwdDraft = e.target.value;
        state.folderPwdError = "";
      } else if (e.target.id === "ol-link-input") {
        state.linkInput = e.target.value;
        state.linkError = "";
      }
    });

    container.addEventListener("keydown", e => {
      if (e.target.id === "ol-folder-pwd" && e.key === "Enter") {
        const unlockBtn = container.querySelector('[data-ol-action="unlock-folder"]');
        if (unlockBtn) unlockBtn.click();
      } else if (e.target.id === "ol-link-input" && e.key === "Enter") {
        handleParseLink();
      }
    });

    container.addEventListener("click", e => {
      const { ui, data } = root;

      const mediaBtn = e.target.closest("[data-ol-media]");
      if (mediaBtn) {
        state.mediaType = mediaBtn.getAttribute("data-ol-media");
        state.selectedIds = [];
        state.linkResolved = null;
        state.linkError = "";
        render();
        return;
      }

      const multiBtn = e.target.closest("[data-ol-multi]");
      if (multiBtn) {
        state.multiple = multiBtn.getAttribute("data-ol-multi") === "multi";
        if (!state.multiple && state.selectedIds.length > 1)
          state.selectedIds = [state.selectedIds[0]];
        render();
        return;
      }

      const hostBtn = e.target.closest("[data-ol-host]");
      if (hostBtn) {
        state.embedded = hostBtn.getAttribute("data-ol-host") === "embedded";
        render();
        return;
      }

      const sourceBtn = e.target.closest("[data-ol-source]");
      if (sourceBtn) {
        state.sourceTab = sourceBtn.getAttribute("data-ol-source");
        state.selectedIds = [];
        state.serverPopOpen = false;
        render();
        return;
      }

      const dirRow = e.target.closest("[data-ol-dir]");
      if (dirRow && !state.submitting) {
        state.currentPath = dirRow.getAttribute("data-ol-dir");
        state.folderPwdDraft = "";
        state.folderPwdError = "";
        state.lastCheckedIndex = -1;
        render();
        return;
      }

      const crumbBtn = e.target.closest("[data-ol-crumb]");
      if (crumbBtn && !state.submitting) {
        state.currentPath = crumbBtn.getAttribute("data-ol-crumb");
        state.folderPwdDraft = "";
        state.folderPwdError = "";
        state.lastCheckedIndex = -1;
        render();
        return;
      }

      const selectRow = e.target.closest("[data-ol-select]");
      if (selectRow && !state.submitting) {
        const id = selectRow.getAttribute("data-ol-select");
        const idx = Number(selectRow.getAttribute("data-ol-idx"));
        if (!state.multiple) {
          state.selectedIds = state.selectedIds[0] === id ? [] : [id];
        } else if (e.shiftKey && state.lastCheckedIndex >= 0) {
          const list = getVisibleBrowseRows().media;
          const start = Math.min(state.lastCheckedIndex, idx);
          const end = Math.max(state.lastCheckedIndex, idx);
          const next = new Set(state.selectedIds);
          for (let i = start; i <= end; i += 1) {
            if (list[i]) next.add(list[i].id);
          }
          state.selectedIds = Array.from(next);
        } else {
          state.selectedIds = state.selectedIds.includes(id)
            ? state.selectedIds.filter(x => x !== id)
            : state.selectedIds.concat(id);
          state.lastCheckedIndex = idx;
        }
        render();
        return;
      }

      const demoLinkBtn = e.target.closest("[data-ol-demo-link]");
      if (demoLinkBtn) {
        const kind = demoLinkBtn.getAttribute("data-ol-demo-link");
        state.mediaType = kind;
        state.linkInput = data.LINK_SAMPLES[kind].url;
        handleParseLink();
        return;
      }

      const actionEl = e.target.closest("[data-ol-action]");
      if (!actionEl) return;
      const action = actionEl.getAttribute("data-ol-action");

      if (action === "unlock-folder") {
        const dir = data.DIRECTORIES[state.currentPath];
        if (dir && state.folderPwdDraft.trim() === dir.password) {
          state.unlockedPaths[dir.path] = true;
          state.folderPwdDraft = "";
          state.folderPwdError = "";
          render();
          ui.showToast(`已解锁「${dir.name}」`);
        } else {
          state.folderPwdError = "目录访问密码不正确（示例密码为 2026）。";
          render();
        }
      } else if (action === "clear-search") {
        state.searchQuery = "";
        render();
      } else if (action === "refresh") {
        ui.showToast("已强制刷新 OpenList 目录缓存");
      } else if (action === "load-more") {
        state.loadedMore[state.currentPath] = true;
        render();
        ui.showToast("已加载全部剩余文件");
      } else if (action === "toggle-all") {
        const list = getVisibleBrowseRows().media;
        const allIn = list.every(m => state.selectedIds.includes(m.id));
        if (allIn) {
          const rm = new Set(list.map(m => m.id));
          state.selectedIds = state.selectedIds.filter(id => !rm.has(id));
        } else {
          const next = new Set(state.selectedIds);
          list.forEach(m => next.add(m.id));
          state.selectedIds = Array.from(next);
        }
        render();
      } else if (action === "clear-selection") {
        state.selectedIds = [];
        render();
      } else if (action === "toggle-server-pop") {
        state.serverPopOpen = !state.serverPopOpen;
        render();
      } else if (action === "close-server-pop") {
        state.serverPopOpen = false;
        render();
      } else if (action === "go-settings") {
        state.serverPopOpen = false;
        if (typeof root.switchScene === "function") root.switchScene("settings");
      } else if (action === "parse-link") {
        handleParseLink();
      } else if (action === "clear-link") {
        state.linkResolved = null;
        state.linkInput = "";
        state.linkError = "";
        render();
      } else if (action === "cancel") {
        ui.showToast("已关闭选片弹窗");
      } else if (action === "submit") {
        const total = state.sourceTab === "link" ? 1 : state.selectedIds.length;
        state.submitting = true;
        state.submitStepText = `正在校验 ${total} 个 OpenList 文件信息…`;
        render();
        setTimeout(() => {
          state.submitting = false;
          state.submitStepText = "";
          state.selectedIds = [];
          state.linkResolved = null;
          render();
          ui.showToast(`已成功添加 ${total} 个${state.mediaType === "video" ? "视频" : "音频"}`);
        }, 800);
      }
    });
  }

  root.pickerInteractive = { render, bindEvents };
})();
