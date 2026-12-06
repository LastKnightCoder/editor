(function () {
  const root = (window.QuarkMockup = window.QuarkMockup || {});

  const state = {
    mediaType: "video", // video | audio
    multiple: true,
    embedded: false,
    sourceTab: "drive", // drive | share
    folderId: "root",
    loadedMore: {},
    searchQuery: "",
    sortBy: "updated",
    selectedIds: [],
    lastCheckedIndex: -1,
    quality: "1080p",
    accountMenuOpen: false,
    submitting: false,
    submitStepText: "",
    // 分享链接状态
    shareInput: "",
    shareCodeInput: "",
    shareResolvedId: null,
    shareNeedCodeForId: null,
    shareError: "",
    shareSaveDest: "全部文件 / 来自：分享",
  };

  function getBreadcrumb(folderId) {
    const { FOLDERS } = root.data;
    const chain = [];
    let cur = FOLDERS[folderId];
    while (cur) {
      chain.unshift(cur);
      cur = cur.parentId ? FOLDERS[cur.parentId] : null;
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

  function getVisibleDriveRows() {
    const { FOLDERS, collectAllMedia } = root.data;
    const q = state.searchQuery.trim().toLowerCase();
    if (q) {
      const matched = collectAllMedia(state.mediaType).filter(item =>
        item.name.toLowerCase().includes(q)
      );
      return {
        mode: "search",
        folders: [],
        media: sortMedia(matched),
        hasMore: false,
        otherCount: 0,
      };
    }
    const folder = FOLDERS[state.folderId] || FOLDERS.root;
    const rawItems = folder.items.concat(
      state.loadedMore[folder.id] && folder.moreItems ? folder.moreItems : []
    );
    const folders = rawItems.filter(item => item.type === "folder");
    const media = sortMedia(rawItems.filter(item => item.type === state.mediaType));
    const hasMore = Boolean(folder.hasMore && !state.loadedMore[folder.id]);
    const otherMediaCount = rawItems.filter(
      item => item.type !== "folder" && item.type !== state.mediaType
    ).length;
    const otherCount = (folder.otherFileCount || 0) + otherMediaCount;
    return { mode: "browse", folders, media, hasMore, otherCount };
  }

  function getVisibleShareItems() {
    if (!state.shareResolvedId) return [];
    const pkg = root.data.SHARE_PACKAGES[state.shareResolvedId];
    if (!pkg) return [];
    return pkg.items.filter(item => item.type === state.mediaType);
  }

  function renderMediaRow(item, index, showPath) {
    const { ui } = root;
    const selected = state.selectedIds.includes(item.id);
    const disabled = Boolean(item.banned);
    const thumbClass = disabled ? "banned" : item.type === "audio" ? "audio" : "";
    const iconName = disabled ? "ban" : item.type === "audio" ? "audio" : "video";
    return `
      <div
        class="file-row ${selected ? "selected" : ""} ${disabled ? "disabled" : ""}"
        data-pk-select="${ui.escapeHtml(item.id)}"
        data-pk-idx="${index}"
        ${disabled ? 'aria-disabled="true"' : ""}
      >
        <div class="file-thumb ${thumbClass}">${ui.icon(iconName)}</div>
        <div class="file-main">
          <div class="file-name">${ui.escapeHtml(item.name)}</div>
          <div class="file-meta">
            ${disabled ? `<span style="color:var(--danger)">${ui.escapeHtml(item.bannedReason)}</span>` : ""}
            ${!disabled && item.duration ? `<span>${ui.escapeHtml(item.duration)}</span>` : ""}
            ${!disabled && item.size ? `<span>${ui.escapeHtml(item.size)}</span>` : ""}
            ${showPath && item.path ? `<span>· ${ui.escapeHtml(item.path)}</span>` : ""}
          </div>
        </div>
        <div class="file-right">
          ${disabled ? '<span class="badge badge-danger">不可选</span>' : item.updatedAt ? `<span>${ui.escapeHtml(item.updatedAt)}</span>` : ""}
          ${
            disabled
              ? ""
              : `<span class="row-end-slot"><span class="check-box ${state.multiple ? "" : "radio"} ${selected ? "checked" : ""}">${selected ? ui.icon("check") : ""}</span></span>`
          }
        </div>
      </div>
    `;
  }

  function renderDriveBody() {
    const { ui, data } = root;
    const view = getVisibleDriveRows();
    const crumbs = getBreadcrumb(state.folderId);
    const selectableMedia = view.media.filter(m => !m.banned);
    const allSelected =
      selectableMedia.length > 0 && selectableMedia.every(m => state.selectedIds.includes(m.id));
    const mediaLabel = state.mediaType === "video" ? "视频" : "音频";

    let listHtml = "";
    if (view.mode === "search" && view.media.length === 0) {
      listHtml = `
        <div class="state-center">
          <div class="state-icon">${ui.icon("search")}</div>
          <div class="state-title">没有找到匹配的${mediaLabel}</div>
          <p class="state-desc">未在网盘中找到包含“${ui.escapeHtml(state.searchQuery)}”的${mediaLabel}文件。</p>
          <div class="state-actions">
            <button type="button" class="btn btn-sm" data-pk-action="clear-search">清空关键词</button>
          </div>
        </div>
      `;
    } else if (view.mode === "browse" && view.folders.length === 0 && view.media.length === 0) {
      const isOtherOnly = view.otherCount > 0;
      listHtml = `
        <div class="state-center">
          <div class="state-icon">${ui.icon("folder")}</div>
          <div class="state-title">${isOtherOnly ? `当前文件夹没有可用${mediaLabel}` : "此文件夹为空"}</div>
          <p class="state-desc">${
            isOtherOnly
              ? `目录内有 ${view.otherCount} 个其他类型文件，已按当前${mediaLabel}来源自动过滤。`
              : "这里还没有上传任何文件，可以返回上一级浏览其他目录。"
          }</p>
          <div class="state-actions">
            ${
              crumbs.length > 1
                ? `<button type="button" class="btn btn-sm" data-pk-crumb="${ui.escapeHtml(crumbs[crumbs.length - 2].id)}">返回上一级</button>`
                : ""
            }
            <button type="button" class="btn btn-sm btn-ghost" data-pk-action="refresh">刷新</button>
          </div>
        </div>
      `;
    } else {
      const folderRows = view.folders
        .map(
          f => `
          <div class="file-row" data-pk-folder="${ui.escapeHtml(f.id)}">
            <div class="file-thumb folder">${ui.icon("folder")}</div>
            <div class="file-main">
              <div class="file-name">${ui.escapeHtml(f.name)}</div>
              <div class="file-meta"><span>${ui.escapeHtml(f.countLabel)}</span></div>
            </div>
            <div class="file-right">
              <span>${ui.escapeHtml(f.updatedAt)}</span>
              <span class="row-end-slot">${ui.icon("chevronRight")}</span>
            </div>
          </div>
        `
        )
        .join("");
      const mediaRows = view.media
        .map((item, idx) => renderMediaRow(item, idx, view.mode === "search"))
        .join("");
      const loadMoreHtml = view.hasMore
        ? `
        <div class="load-more-row">
          <span>当前目录还有更多文件</span>
          <button type="button" class="btn btn-xs" data-pk-action="load-more" ${state.submitting ? "disabled" : ""}>加载更多（2 项）</button>
        </div>
      `
        : "";
      listHtml = folderRows + mediaRows + loadMoreHtml;
    }

    return `
      <div class="picker-tools">
        <div class="search-wrap">
          <span class="search-icon">${ui.icon("search")}</span>
          <input
            type="text"
            class="input input-sm"
            id="pk-search-input"
            value="${ui.escapeHtml(state.searchQuery)}"
            placeholder="搜索网盘中的${mediaLabel}文件名…"
            ${state.submitting ? "disabled" : ""}
          />
          ${
            state.searchQuery
              ? `<button type="button" class="icon-btn search-clear" data-pk-action="clear-search" title="清空">${ui.icon("close")}</button>`
              : ""
          }
        </div>
        ${ui.renderSelect({
          id: "pk-sort",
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
              ? `<span class="crumb-btn crumb-current">全盘搜索：“${ui.escapeHtml(state.searchQuery.trim())}”（共 ${view.media.length} 个${mediaLabel}）</span>`
              : crumbs
                  .map((c, i) => {
                    const isLast = i === crumbs.length - 1;
                    const sep = i > 0 ? '<span class="crumb-sep">/</span>' : "";
                    return isLast
                      ? `${sep}<span class="crumb-btn crumb-current">${ui.escapeHtml(c.name)}</span>`
                      : `${sep}<button type="button" class="crumb-btn" data-pk-crumb="${ui.escapeHtml(c.id)}">${ui.escapeHtml(c.name)}</button>`;
                  })
                  .join("")
          }
        </div>
        <div style="display:flex;align-items:center;gap:4px">
          ${
            state.multiple && selectableMedia.length > 0
              ? `<button type="button" class="btn btn-xs btn-ghost" data-pk-action="toggle-all">${allSelected ? "取消全选" : "全选本页"}</button>`
              : ""
          }
          <button type="button" class="icon-btn" data-pk-action="refresh" title="刷新目录" ${state.submitting ? "disabled" : ""}>${ui.icon("refresh")}</button>
        </div>
      </div>

      <div class="picker-list-area">${listHtml}</div>
    `;
  }

  function renderShareBody() {
    const { ui, data } = root;
    const mediaLabel = state.mediaType === "video" ? "视频" : "音频";
    const pkg = state.shareResolvedId ? data.SHARE_PACKAGES[state.shareResolvedId] : null;
    const items = getVisibleShareItems();

    let listHtml = "";
    if (!pkg) {
      listHtml = `
        <div class="state-center">
          <div class="state-icon">${ui.icon("link")}</div>
          <div class="state-title">粘贴夸克网盘分享链接</div>
          <p class="state-desc">支持直接粘贴整段分享口令（自动识别链接与提取码）。选中${mediaLabel}后将先转存到你的网盘，再添加到笔记。</p>
          <div class="state-actions">
            <button type="button" class="btn btn-sm" data-pk-demo-share="8f3a92c1">示例：带提取码课程分享</button>
            <button type="button" class="btn btn-sm" data-pk-demo-share="4d1e70ab">示例：公开播客素材分享</button>
          </div>
        </div>
      `;
    } else if (items.length === 0) {
      listHtml = `
        <div class="state-center">
          <div class="state-icon">${ui.icon("folder")}</div>
          <div class="state-title">该分享中暂无可用${mediaLabel}</div>
          <p class="state-desc">${ui.escapeHtml(pkg.title)} 里没有匹配当前「${mediaLabel}」来源的文件。</p>
        </div>
      `;
    } else {
      listHtml = items.map((item, idx) => renderMediaRow(item, idx, false)).join("");
    }

    return `
      <div class="share-panel">
        <div class="share-input-row">
          <input
            type="text"
            class="input input-sm"
            id="pk-share-input"
            value="${ui.escapeHtml(state.shareInput)}"
            placeholder="粘贴 pan.quark.cn/s/... 链接或整段分享口令"
            ${state.submitting ? "disabled" : ""}
          />
          <button type="button" class="btn btn-sm btn-primary" data-pk-action="parse-share" ${state.submitting ? "disabled" : ""}>解析链接</button>
        </div>
        ${
          state.shareNeedCodeForId
            ? `
          <div class="share-input-row">
            <input
              type="text"
              class="input input-sm"
              id="pk-share-code"
              style="max-width:170px"
              value="${ui.escapeHtml(state.shareCodeInput)}"
              placeholder="输入 4 位提取码（如 q7k2）"
            />
            <button type="button" class="btn btn-sm" data-pk-action="verify-share-code">验证提取码</button>
          </div>
        `
            : ""
        }
        ${
          state.shareError
            ? `<div class="notice-bar notice-danger"><div class="notice-left">${ui.icon("alert")}<span>${ui.escapeHtml(state.shareError)}</span></div></div>`
            : ""
        }
        ${
          pkg
            ? `
          <div class="share-dest-bar">
            <span><strong>${ui.escapeHtml(pkg.title)}</strong> · ${ui.escapeHtml(pkg.author)}</span>
            <div style="display:flex;align-items:center;gap:6px">
              <span style="color:var(--ink-3)">转存至</span>
              ${ui.renderSelect({
                id: "pk-share-dest",
                value: state.shareSaveDest,
                options: data.SAVE_DEST_OPTIONS,
                size: "sm",
                inline: true,
                width: 178,
                disabled: state.submitting,
                onChange: val => {
                  state.shareSaveDest = val;
                  render();
                },
              })}
            </div>
          </div>
        `
            : ""
        }
      </div>
      <div class="picker-list-area" style="height:${pkg ? "286px" : "306px"}">${listHtml}</div>
    `;
  }

  function renderPickerInner() {
    const { ui, data } = root;
    const acc = data.ACCOUNT;
    const mediaLabel = state.mediaType === "video" ? "视频" : "音频";
    const count = state.selectedIds.length;
    const submitLabel =
      state.sourceTab === "share"
        ? state.multiple
          ? `转存并添加${count ? ` (${count})` : ""}`
          : "转存并选择"
        : state.multiple
          ? `添加${mediaLabel}${count ? ` (${count})` : ""}`
          : `选择${mediaLabel}`;

    return `
      <div class="picker-shell">
        <div class="picker-topbar">
          ${ui.renderSegmented({
            items: [
              { value: "drive", label: "我的网盘" },
              { value: "share", label: "分享链接" },
            ],
            value: state.sourceTab,
            attrName: "pk-source",
            disabled: state.submitting,
          })}
          <button type="button" class="account-pill" data-pk-action="toggle-account" ${state.submitting ? "disabled" : ""}>
            <span class="mini-avatar">${ui.escapeHtml(acc.avatarText)}</span>
            <span>${ui.escapeHtml(acc.nickname)}</span>
            <span class="dot" style="color:var(--ok)"></span>
          </button>
          ${
            state.accountMenuOpen
              ? `
            <div class="account-popover">
              <div style="display:flex;align-items:center;justify-content:space-between">
                <strong style="font-size:13px">${ui.escapeHtml(acc.nickname)}</strong>
                <span class="badge badge-ok">${ui.escapeHtml(acc.tier)}</span>
              </div>
              <div style="font-size:11.5px;color:var(--ink-3)">空间：${ui.escapeHtml(acc.usedLabel)} / ${ui.escapeHtml(acc.totalLabel)}</div>
              <div style="display:flex;gap:6px">
                <button type="button" class="btn btn-xs" style="flex:1" data-pk-action="go-settings">插件设置</button>
                <button type="button" class="btn btn-xs btn-ghost" data-pk-action="close-account">关闭</button>
              </div>
            </div>
          `
              : ""
          }
        </div>

        ${state.sourceTab === "drive" ? renderDriveBody() : renderShareBody()}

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
              <span style="font-size:12px;color:var(--ink-3)">画质</span>
              ${ui.renderSelect({
                id: "pk-quality",
                value: state.quality,
                options: data.PICKER_QUALITY_OPTIONS,
                size: "sm",
                inline: true,
                width: 146,
                disabled: state.submitting,
                onChange: val => {
                  state.quality = val;
                  render();
                },
              })}
            `
                : `<span class="selected-summary">${count ? `已选 <strong>${count}</strong> 个音频` : "支持 Shift 连续多选"}</span>`
            }
          </div>
          <div class="picker-footer-right">
            ${
              count > 0 && state.mediaType === "video"
                ? `<span class="selected-summary">已选 <strong>${count}</strong></span><button type="button" class="btn btn-xs btn-ghost" data-pk-action="clear-selection" ${state.submitting ? "disabled" : ""}>清空</button>`
                : count > 0
                  ? `<button type="button" class="btn btn-xs btn-ghost" data-pk-action="clear-selection" ${state.submitting ? "disabled" : ""}>清空</button>`
                  : ""
            }
            ${
              state.embedded
                ? ""
                : `<button type="button" class="btn btn-sm" data-pk-action="cancel" ${state.submitting ? "disabled" : ""}>取消</button>`
            }
            <button type="button" class="btn btn-sm btn-primary" data-pk-action="submit" ${count === 0 || state.submitting ? "disabled" : ""}>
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
      ? `从夸克网盘添加${mediaLabel}`
      : `从夸克网盘选择${mediaLabel}（单选）`;

    const chromeHtml = state.embedded
      ? `
        <div class="notebook-frame">
          <div class="notebook-tabs">
            <span class="notebook-tab">本地${mediaLabel}</span>
            <span class="notebook-tab">${state.mediaType === "video" ? "Bilibili" : "小宇宙"}</span>
            <span class="notebook-tab active">夸克网盘</span>
          </div>
          ${renderPickerInner()}
        </div>
      `
      : `
        <div class="dialog">
          <div class="dialog-header">
            <div class="dialog-header-left">
              <div class="dialog-icon">${ui.icon("quark")}</div>
              <div>
                <div class="dialog-title">${ui.escapeHtml(modeTitle)}</div>
                <div class="dialog-sub">${state.multiple ? "支持点击进入目录与 Shift 批量勾选" : "白板单选模式 · 选中 1 项后插入画布"}</div>
              </div>
            </div>
            <button type="button" class="icon-btn" data-pk-action="cancel" title="关闭" ${state.submitting ? "disabled" : ""}>${ui.icon("close")}</button>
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
            attrName: "pk-media",
          })}
          <span class="control-label" style="margin-left:6px">模式：</span>
          ${ui.renderSegmented({
            items: [
              { value: "multi", label: "批量多选" },
              { value: "single", label: "白板单选" },
            ],
            value: state.multiple ? "multi" : "single",
            attrName: "pk-multi",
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
            attrName: "pk-host",
          })}
        </div>
      </div>
      ${chromeHtml}
      <div class="spec-note">
        <strong>可尝试操作：</strong>进入「学习课程」体验分页加载与违规不可选项；进入「课件与讲义」/「待整理素材」查看空态区分；切至「分享链接」点击示例体验自动解析提取码与转存流程。
      </div>
    `;
  }

  function parseShareText(rawText) {
    const idMatch = rawText.match(/pan\.quark\.cn\/s\/([a-zA-Z0-9]+)/);
    const codeMatch = rawText.match(/(?:提取码|密码)[：:\s]*([a-zA-Z0-9]{4})/);
    return {
      shareId: idMatch ? idMatch[1] : null,
      passcode: codeMatch ? codeMatch[1] : "",
    };
  }

  function handleParseShare() {
    const { SHARE_PACKAGES } = root.data;
    const { shareId, passcode } = parseShareText(state.shareInput);
    state.shareError = "";
    state.selectedIds = [];
    if (!shareId || !SHARE_PACKAGES[shareId]) {
      state.shareResolvedId = null;
      state.shareNeedCodeForId = null;
      state.shareError =
        "未能识别有效的夸克分享链接，请粘贴 pan.quark.cn/s/... 链接或点击下方示例。";
      render();
      return;
    }
    const pkg = SHARE_PACKAGES[shareId];
    if (pkg.needCode && passcode.toLowerCase() !== pkg.passcode.toLowerCase()) {
      state.shareResolvedId = null;
      state.shareNeedCodeForId = shareId;
      state.shareCodeInput = passcode;
      state.shareError = passcode ? "提取码不正确，请核对后重试。" : "";
      render();
      return;
    }
    state.shareNeedCodeForId = null;
    state.shareResolvedId = shareId;
    render();
    root.ui.showToast(`已解析分享：${pkg.title}`);
  }

  function bindEvents() {
    const container = document.getElementById("scene-picker");
    if (!container) return;

    container.addEventListener("input", e => {
      if (e.target.id === "pk-search-input") {
        state.searchQuery = e.target.value;
        state.lastCheckedIndex = -1;
        const pos = e.target.selectionStart;
        render();
        const nextInput = document.getElementById("pk-search-input");
        if (nextInput) {
          nextInput.focus();
          nextInput.setSelectionRange(pos, pos);
        }
      } else if (e.target.id === "pk-share-input") {
        state.shareInput = e.target.value;
        state.shareError = "";
      } else if (e.target.id === "pk-share-code") {
        state.shareCodeInput = e.target.value;
        state.shareError = "";
      }
    });

    container.addEventListener("keydown", e => {
      if (e.target.id === "pk-share-input" && e.key === "Enter") handleParseShare();
    });

    container.addEventListener("click", e => {
      const { ui, data } = root;

      const mediaBtn = e.target.closest("[data-pk-media]");
      if (mediaBtn) {
        state.mediaType = mediaBtn.getAttribute("data-pk-media");
        state.selectedIds = [];
        state.lastCheckedIndex = -1;
        render();
        return;
      }

      const multiBtn = e.target.closest("[data-pk-multi]");
      if (multiBtn) {
        state.multiple = multiBtn.getAttribute("data-pk-multi") === "multi";
        if (!state.multiple && state.selectedIds.length > 1) {
          state.selectedIds = [state.selectedIds[0]];
        }
        render();
        return;
      }

      const hostBtn = e.target.closest("[data-pk-host]");
      if (hostBtn) {
        state.embedded = hostBtn.getAttribute("data-pk-host") === "embedded";
        render();
        return;
      }

      const sourceBtn = e.target.closest("[data-pk-source]");
      if (sourceBtn) {
        state.sourceTab = sourceBtn.getAttribute("data-pk-source");
        state.selectedIds = [];
        state.accountMenuOpen = false;
        render();
        return;
      }

      const folderRow = e.target.closest("[data-pk-folder]");
      if (folderRow && !state.submitting) {
        state.folderId = folderRow.getAttribute("data-pk-folder");
        state.lastCheckedIndex = -1;
        render();
        return;
      }

      const crumbBtn = e.target.closest("[data-pk-crumb]");
      if (crumbBtn && !state.submitting) {
        state.folderId = crumbBtn.getAttribute("data-pk-crumb");
        state.lastCheckedIndex = -1;
        render();
        return;
      }

      const selectRow = e.target.closest("[data-pk-select]");
      if (selectRow && !state.submitting) {
        if (selectRow.getAttribute("aria-disabled") === "true") {
          ui.showToast("该文件在夸克侧不可播放，无法选择");
          return;
        }
        const id = selectRow.getAttribute("data-pk-select");
        const idx = Number(selectRow.getAttribute("data-pk-idx"));
        if (!state.multiple) {
          state.selectedIds = state.selectedIds[0] === id ? [] : [id];
        } else if (e.shiftKey && state.lastCheckedIndex >= 0) {
          const list =
            state.sourceTab === "drive" ? getVisibleDriveRows().media : getVisibleShareItems();
          const start = Math.min(state.lastCheckedIndex, idx);
          const end = Math.max(state.lastCheckedIndex, idx);
          const next = new Set(state.selectedIds);
          for (let i = start; i <= end; i += 1) {
            if (list[i] && !list[i].banned) next.add(list[i].id);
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

      const demoShareBtn = e.target.closest("[data-pk-demo-share]");
      if (demoShareBtn) {
        const sid = demoShareBtn.getAttribute("data-pk-demo-share");
        state.shareInput =
          sid === "8f3a92c1"
            ? "我用夸克网盘分享了「计算机体系结构精讲」链接：https://pan.quark.cn/s/8f3a92c1 提取码：q7k2"
            : "https://pan.quark.cn/s/4d1e70ab";
        handleParseShare();
        return;
      }

      const actionEl = e.target.closest("[data-pk-action]");
      if (!actionEl) return;
      const action = actionEl.getAttribute("data-pk-action");

      if (action === "clear-search") {
        state.searchQuery = "";
        render();
      } else if (action === "refresh") {
        ui.showToast("已刷新当前目录");
      } else if (action === "load-more") {
        state.loadedMore[state.folderId] = true;
        render();
        ui.showToast("已加载全部剩余文件");
      } else if (action === "toggle-all") {
        const selectable = getVisibleDriveRows().media.filter(m => !m.banned);
        const allIn = selectable.every(m => state.selectedIds.includes(m.id));
        if (allIn) {
          const rm = new Set(selectable.map(m => m.id));
          state.selectedIds = state.selectedIds.filter(id => !rm.has(id));
        } else {
          const next = new Set(state.selectedIds);
          selectable.forEach(m => next.add(m.id));
          state.selectedIds = Array.from(next);
        }
        render();
      } else if (action === "clear-selection") {
        state.selectedIds = [];
        render();
      } else if (action === "toggle-account") {
        state.accountMenuOpen = !state.accountMenuOpen;
        render();
      } else if (action === "close-account") {
        state.accountMenuOpen = false;
        render();
      } else if (action === "go-settings") {
        state.accountMenuOpen = false;
        if (typeof root.switchScene === "function") root.switchScene("settings");
      } else if (action === "parse-share") {
        handleParseShare();
      } else if (action === "verify-share-code") {
        const pkg = data.SHARE_PACKAGES[state.shareNeedCodeForId];
        if (pkg && state.shareCodeInput.trim().toLowerCase() === pkg.passcode.toLowerCase()) {
          state.shareResolvedId = state.shareNeedCodeForId;
          state.shareNeedCodeForId = null;
          state.shareError = "";
          render();
          ui.showToast(`验证通过：${pkg.title}`);
        } else {
          state.shareError = "提取码不正确（示例提取码为 q7k2）。";
          render();
        }
      } else if (action === "cancel") {
        ui.showToast("已关闭选片弹窗");
      } else if (action === "submit") {
        const total = state.selectedIds.length;
        state.submitting = true;
        state.submitStepText =
          state.sourceTab === "share"
            ? `正在转存 ${total} 个文件到「${state.shareSaveDest}」…`
            : `正在准备 ${total} 个${state.mediaType === "video" ? "视频" : "音频"}信息…`;
        render();
        setTimeout(() => {
          state.submitting = false;
          state.submitStepText = "";
          state.selectedIds = [];
          render();
          ui.showToast(
            `已成功添加 ${total} 个${state.mediaType === "video" ? "视频" : "音频"}到当前入口`
          );
        }, 900);
      }
    });
  }

  root.pickerInteractive = { render, bindEvents };
})();
