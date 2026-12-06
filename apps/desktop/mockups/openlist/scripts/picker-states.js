(function () {
  const root = (window.OpenListMockup = window.OpenListMockup || {});

  const state = {
    activeId: "unconfigured",
    unconfAuth: "password", // password | token | guest
    expiredInlineOpen: false,
    pwdWrong: false,
    emptyVariant: "filtered", // filtered | empty
    loadMoreVariant: "error", // loading | error
    submitVariant: "locked", // locked | error
  };

  function renderTopBar({ locked = false, status = "ok" } = {}) {
    const { ui, data } = root;
    const srv = data.SERVER;
    const rightBadge =
      status === "none"
        ? '<span class="badge badge-warn"><span class="dot"></span>未配置服务</span>'
        : status === "offline"
          ? '<span class="badge badge-danger"><span class="dot"></span>服务离线</span>'
          : status === "expired"
            ? `<span class="badge badge-danger"><span class="dot"></span>${ui.escapeHtml(srv.hostLabel)} · 认证失效</span>`
            : `<span class="server-pill" style="cursor:default"><span class="dot" style="color:var(--ok)"></span><span style="font-family:var(--font-mono);font-size:11.5px">${ui.escapeHtml(srv.hostLabel)}</span></span>`;
    return `
      <div class="picker-topbar">
        ${ui.renderSegmented({
          items: [
            { value: "browse", label: "浏览目录" },
            { value: "link", label: "粘贴链接" },
          ],
          value: "browse",
          attrName: "mx-noop",
          disabled: locked || status === "none",
        })}
        ${rightBadge}
      </div>
    `;
  }

  function renderToolsAndCrumb({
    searchVal = "",
    crumbText = "根目录 / 阿里云盘 / 系统架构公开课",
    disabled = false,
  } = {}) {
    const { ui, data } = root;
    const parts = crumbText.split(" / ");
    return `
      <div class="picker-tools">
        <div class="search-wrap">
          <span class="search-icon">${ui.icon("search")}</span>
          <input type="text" class="input input-sm" value="${ui.escapeHtml(searchVal)}" placeholder="搜索 OpenList 中的视频文件名…" readonly ${disabled ? "disabled" : ""} />
        </div>
        ${ui.renderSelect({
          id: "mx-ol-sort",
          value: "updated",
          options: data.SORT_OPTIONS,
          size: "sm",
          inline: true,
          width: 120,
          disabled: true,
        })}
      </div>
      <div class="breadcrumb-bar">
        <div class="breadcrumbs">
          ${parts
            .map((p, i) => {
              const sep = i > 0 ? '<span class="crumb-sep">/</span>' : "";
              const isLast = i === parts.length - 1;
              return `${sep}<span class="crumb-btn ${isLast ? "crumb-current" : ""}">${ui.escapeHtml(p)}</span>`;
            })
            .join("")}
        </div>
        <button type="button" class="icon-btn" ${disabled ? "disabled" : ""} data-mx-toast="强制刷新 OpenList 目录缓存">${ui.icon("refresh")}</button>
      </div>
    `;
  }

  function renderSampleRows(checkedIds, { dimmed = false, flaggedId = null, limit } = {}) {
    const { ui } = root;
    const allRows = [
      { id: "r1", name: "Lec01-分布式共识与日志复制.mp4", size: "1.12 GB", sub: true },
      { id: "r2", name: "Lec02-分片与再平衡实战.mp4", size: "1.28 GB", sub: true },
      { id: "r3", name: "Lec03-多活容灾与一致性权衡.mkv", size: "1.64 GB", sub: false },
    ];
    const rows = typeof limit === "number" ? allRows.slice(0, limit) : allRows;
    return rows
      .map(item => {
        const selected = checkedIds.includes(item.id);
        const flagged = item.id === flaggedId;
        return `
          <div class="file-row ${flagged ? "flagged" : selected ? "selected" : ""} ${dimmed ? "disabled" : ""}">
            <div class="file-thumb ${flagged ? "danger" : ""}">${ui.icon(flagged ? "alert" : "video")}</div>
            <div class="file-main">
              <div class="file-name">${ui.escapeHtml(item.name)}</div>
              <div class="file-meta">
                <span>${ui.escapeHtml(item.size)}</span>
                ${item.sub && !flagged ? '<span class="badge">含字幕</span>' : ""}
                ${flagged ? '<span style="color:var(--danger)">· 源文件已移动或不存在</span>' : ""}
              </div>
            </div>
            <div class="file-right">
              ${flagged ? '<span class="badge badge-danger">异常项</span>' : ""}
              <span class="row-end-slot"><span class="check-box ${selected ? "checked" : ""}">${selected ? ui.icon("check") : ""}</span></span>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderFooter({
    selectedCount = 0,
    locked = false,
    submitText = "添加视频",
    canSubmit = false,
  } = {}) {
    const { ui, data } = root;
    return `
      <div class="picker-footer">
        <div class="picker-footer-left">
          <span style="font-size:12px;color:var(--ink-3)">播放</span>
          ${ui.renderSelect({
            id: "mx-ol-stream",
            value: "direct",
            options: data.STREAM_MODE_OPTIONS,
            size: "sm",
            inline: true,
            width: 162,
            disabled: locked || state.activeId === "unconfigured",
          })}
        </div>
        <div class="picker-footer-right">
          ${selectedCount > 0 ? `<span class="selected-summary">已选 <strong>${selectedCount}</strong></span>` : ""}
          <button type="button" class="btn btn-sm" ${locked ? "disabled" : ""} data-mx-toast="关闭选片弹窗">取消</button>
          <button type="button" class="btn btn-sm btn-primary" ${!canSubmit || locked ? "disabled" : ""} data-mx-toast="触发提交">
            ${locked ? ui.icon("loader") : ""}
            <span>${ui.escapeHtml(submitText)}</span>
          </button>
        </div>
      </div>
    `;
  }

  function renderDialogBody() {
    const { ui } = root;
    const id = state.activeId;

    if (id === "unconfigured") {
      return `
        ${renderTopBar({ status: "none" })}
        <div class="picker-list-area" style="height:386px;padding:18px 20px;justify-content:center">
          <div class="server-box">
            <div class="server-top">
              ${ui.renderSegmented({
                items: [
                  { value: "password", label: "账号密码" },
                  { value: "token", label: "访问令牌" },
                  { value: "guest", label: "游客访问" },
                ],
                value: state.unconfAuth,
                attrName: "mx-unconf-auth",
              })}
              <span class="badge">连接后自动打开目录</span>
            </div>
            <div class="field">
              <label class="field-label">OpenList 服务地址</label>
              <input type="text" class="input input-sm input-mono" placeholder="https://pan.example.com 或 http://127.0.0.1:5244" />
            </div>
            ${
              state.unconfAuth === "password"
                ? `
              <div class="field-grid">
                <div class="field"><label class="field-label">用户名</label><input type="text" class="input input-sm" placeholder="admin" /></div>
                <div class="field"><label class="field-label">密码</label><input type="password" class="input input-sm" placeholder="输入密码" /></div>
              </div>
            `
                : state.unconfAuth === "token"
                  ? `<div class="field"><label class="field-label">访问令牌</label><input type="password" class="input input-sm input-mono" placeholder="粘贴后台管理令牌" /></div>`
                  : `<div style="font-size:12px;color:var(--ink-2)">将以游客身份连接，仅显示 OpenList 对外公开的挂载目录。</div>`
            }
            <div style="display:flex;justify-content:space-between;align-items:center">
              <button type="button" class="btn btn-xs btn-ghost" data-mx-go-settings="1">去插件设置详细配置</button>
              <button type="button" class="btn btn-sm btn-primary" data-mx-toast="测试连接通过后将直接进入根目录">测试并继续</button>
            </div>
          </div>
        </div>
        ${renderFooter({ canSubmit: false })}
      `;
    }

    if (id === "offline") {
      return `
        ${renderTopBar({ status: "offline" })}
        ${renderToolsAndCrumb({ crumbText: "根目录", disabled: true })}
        <div class="picker-list-area">
          <div class="state-center">
            <div class="state-icon danger">${ui.icon("wifiOff")}</div>
            <div class="state-title">无法连接到 OpenList 服务</div>
            <p class="state-desc">连接 http://127.0.0.1:5244 被拒绝。请确认本机或 NAS 上的 OpenList 服务已启动，且地址和端口填写正确。</p>
            <div class="state-actions">
              <button type="button" class="btn btn-sm btn-primary" data-mx-toast="正在重试连接 OpenList 服务">重试连接</button>
              <button type="button" class="btn btn-sm" data-mx-go-settings="1">修改服务地址</button>
            </div>
          </div>
        </div>
        ${renderFooter({ canSubmit: false })}
      `;
    }

    if (id === "auth-expired") {
      return `
        ${renderTopBar({ status: "expired" })}
        <div class="picker-banner-slot">
          <div class="notice-bar notice-warn">
            <div class="notice-left">
              <span class="notice-icon">${ui.icon("alert")}</span>
              <span>OpenList 认证已失效，重新验证后将继续浏览「根目录 / 阿里云盘 / 系统架构公开课」。</span>
            </div>
            <div class="notice-actions">
              <button type="button" class="btn btn-xs btn-primary" data-mx-action="toggle-expired-inline">
                ${state.expiredInlineOpen ? "收起" : "原地重登"}
              </button>
              <button type="button" class="btn btn-xs" data-mx-go-settings="1">前往设置</button>
            </div>
          </div>
        </div>
        ${
          state.expiredInlineOpen
            ? `
          <div class="picker-list-area" style="height:316px;justify-content:center;padding:14px 20px">
            <div class="server-box">
              <div class="field-grid">
                <div class="field"><label class="field-label">用户名</label><input type="text" class="input input-sm" value="admin" /></div>
                <div class="field"><label class="field-label">新密码或令牌</label><input type="password" class="input input-sm" placeholder="输入密码重新获取会话" /></div>
              </div>
              <div style="display:flex;justify-content:flex-end">
                <button type="button" class="btn btn-sm btn-primary" data-mx-toast="重新认证成功，自动刷新当前目录">验证并恢复</button>
              </div>
            </div>
          </div>
        `
            : `
          ${renderToolsAndCrumb({ disabled: true })}
          <div class="picker-list-area" style="height:262px">${renderSampleRows([], { dimmed: true })}</div>
        `
        }
        ${renderFooter({ canSubmit: false })}
      `;
    }

    if (id === "folder-locked") {
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ crumbText: "根目录 / 私密课程库" })}
        <div class="picker-list-area">
          <div class="state-center">
            <div class="lock-card">
              <div style="display:flex;align-items:center;gap:10px">
                <div class="file-thumb locked">${ui.icon("lock")}</div>
                <div>
                  <div class="state-title" style="text-align:left">「私密课程库」已设置访问密码</div>
                  <div style="font-size:11.5px;color:var(--ink-3)">输入密码解锁浏览，本次会话自动记住</div>
                </div>
              </div>
              <div style="display:flex;gap:8px">
                <input type="password" class="input input-sm" value="${state.pwdWrong ? "1234" : ""}" placeholder="输入目录访问密码" readonly />
                <button type="button" class="btn btn-sm btn-primary" data-mx-toast="提交目录密码">解锁</button>
              </div>
              ${state.pwdWrong ? '<div style="font-size:12px;color:var(--danger)">访问密码不正确，请核对后重试。</div>' : ""}
              <div style="display:flex;justify-content:space-between;align-items:center">
                <button type="button" class="btn btn-xs btn-ghost" data-mx-toast="返回根目录">返回根目录</button>
                <button type="button" class="btn btn-xs" data-mx-action="toggle-pwd-wrong">切换：${state.pwdWrong ? "正常输入态" : "密码错误态"}</button>
              </div>
            </div>
          </div>
        </div>
        ${renderFooter({ canSubmit: false })}
      `;
    }

    if (id === "search-disabled") {
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ searchVal: "分布式共识", crumbText: "根目录 / 阿里云盘 / 系统架构公开课" })}
        <div class="picker-banner-slot">
          <div class="notice-bar notice-warn">
            <div class="notice-left">
              <span class="notice-icon">${ui.icon("alert")}</span>
              <span>当前 OpenList 服务未开启全文索引搜索，已自动切换为按当前目录名称筛选（命中 1 项）。</span>
            </div>
          </div>
        </div>
        <div class="picker-list-area" style="height:282px">
          ${renderSampleRows(["r1"], { limit: 1 })}
        </div>
        ${renderFooter({ selectedCount: 1, canSubmit: true, submitText: "添加视频 (1)" })}
      `;
    }

    if (id === "loading") {
      const skels = Array.from({ length: 5 })
        .map(
          (_, i) => `
          <div class="skeleton-row">
            <div class="skel" style="width:30px;height:30px;border-radius:7px"></div>
            <div style="flex:1;display:flex;flex-direction:column;gap:6px">
              <div class="skel" style="height:13px;width:${54 + ((i * 11) % 30)}%"></div>
              <div class="skel" style="height:10px;width:28%"></div>
            </div>
            <div class="skel" style="width:58px;height:11px"></div>
            <div class="skel" style="width:16px;height:16px;border-radius:4px"></div>
          </div>
        `
        )
        .join("");
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ crumbText: "根目录 / 阿里云盘" })}
        <div class="picker-list-area">${skels}</div>
        ${renderFooter({ canSubmit: false })}
      `;
    }

    if (id === "empty-or-filtered") {
      const isFiltered = state.emptyVariant === "filtered";
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ crumbText: isFiltered ? "根目录 / 讲义与文档" : "根目录 / 临时目录" })}
        <div class="picker-list-area">
          <div class="state-center">
            <div class="state-icon">${ui.icon(isFiltered ? "video" : "folder")}</div>
            <div class="state-title">${isFiltered ? "当前目录没有可用视频" : "此目录为空"}</div>
            <p class="state-desc">${
              isFiltered
                ? "目录内包含 8 个 PDF / 文档文件，已按当前「视频来源」自动过滤。你可以返回上一级查看其他挂载。"
                : "该目录下还没有任何文件或子文件夹，可尝试强制刷新缓存或返回上一级。"
            }</p>
            <div class="state-actions">
              <button type="button" class="btn btn-sm" data-mx-toast="返回根目录">返回上一级</button>
              <button type="button" class="btn btn-sm" data-mx-action="toggle-empty">切换：${isFiltered ? "真为空目录" : "有其他文档过滤态"}</button>
            </div>
          </div>
        </div>
        ${renderFooter({ canSubmit: false })}
      `;
    }

    if (id === "storage-error") {
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ crumbText: "根目录 / 夸克网盘" })}
        <div class="picker-list-area">
          <div class="state-center">
            <div class="state-icon danger">${ui.icon("alert")}</div>
            <div class="state-title">该挂载存储暂时无法读取</div>
            <p class="state-desc">OpenList 服务正常，但挂载的「夸克网盘」上游凭据已失效或触发限流。请在 OpenList 后台检查该存储状态，或强制刷新缓存重试。</p>
            <div class="state-actions">
              <button type="button" class="btn btn-sm btn-primary" data-mx-toast="正在强制刷新该挂载目录缓存">强制刷新缓存</button>
              <button type="button" class="btn btn-sm" data-mx-toast="返回根目录换用其他挂载">返回根目录</button>
            </div>
          </div>
        </div>
        ${renderFooter({ canSubmit: false })}
      `;
    }

    if (id === "load-more") {
      const isErr = state.loadMoreVariant === "error";
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ crumbText: "根目录 / 阿里云盘" })}
        <div class="picker-list-area">
          ${renderSampleRows(["r1", "r2"])}
          <div class="load-more-row ${isErr ? "err" : ""}">
            ${
              isErr
                ? `${ui.icon("alert")}<span>加载下一页失败，已选中的 2 个视频已保留</span><button type="button" class="btn btn-xs" data-mx-toast="重试加载下一页">重试</button>`
                : `${ui.icon("loader")}<span>正在加载更多文件…</span>`
            }
            <button type="button" class="btn btn-xs btn-ghost" data-mx-action="toggle-loadmore">切换：${isErr ? "加载中" : "加载失败"}</button>
          </div>
        </div>
        ${renderFooter({ selectedCount: 2, canSubmit: true, submitText: "添加视频 (2)" })}
      `;
    }

    /* submit-state */
    const isLocked = state.submitVariant === "locked";
    if (isLocked) {
      return `
        ${renderTopBar({ locked: true })}
        ${renderToolsAndCrumb({ disabled: true })}
        <div class="picker-list-area" style="height:292px">${renderSampleRows(["r1", "r2", "r3"], { dimmed: true })}</div>
        <div class="locked-bar">
          <div style="display:flex;align-items:center;gap:8px">${ui.icon("loader")}<span>正在校验文件与外挂字幕信息（2 / 3）…</span></div>
          <div style="display:flex;align-items:center;gap:8px">
            <span style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px">${ui.icon("lock")}禁止关闭</span>
            <button type="button" class="btn btn-xs" data-mx-action="toggle-submit">切换：失败保留态</button>
          </div>
        </div>
        ${renderFooter({ selectedCount: 3, locked: true, submitText: "添加中…", canSubmit: false })}
      `;
    }

    return `
      ${renderTopBar()}
      <div class="picker-banner-slot">
        <div class="notice-bar notice-danger">
          <div class="notice-left">
            <span class="notice-icon">${ui.icon("alert")}</span>
            <span>无法添加「Lec03-多活容灾与一致性权衡.mkv」：该文件在源存储中已被移动或删除。已保留全部勾选，取消异常项后即可继续。</span>
          </div>
          <div class="notice-actions">
            <button type="button" class="btn btn-xs" data-mx-action="toggle-submit">切换：提交锁定态</button>
          </div>
        </div>
      </div>
      <div class="picker-list-area" style="height:282px">${renderSampleRows(["r1", "r2", "r3"], { flaggedId: "r3" })}</div>
      ${renderFooter({ selectedCount: 3, canSubmit: true, submitText: "重新添加 (3)" })}
    `;
  }

  function render() {
    const container = document.getElementById("scene-states");
    if (!container) return;
    const { ui, data } = root;
    const currentSpec =
      data.PICKER_STATES.find(s => s.id === state.activeId) || data.PICKER_STATES[0];
    const isLocked = state.activeId === "submit-state" && state.submitVariant === "locked";

    container.innerHTML = `
      <div class="matrix-layout">
        <div class="matrix-nav">
          <div class="matrix-nav-title">OpenList Picker 状态矩阵（10 态）</div>
          ${data.PICKER_STATES.map(item => {
            const toneClass = item.badgeTone ? `badge-${item.badgeTone}` : "";
            return `
              <button type="button" class="matrix-item ${item.id === state.activeId ? "active" : ""}" data-mx-state="${ui.escapeHtml(item.id)}">
                <span class="matrix-item-title">
                  <span>${ui.escapeHtml(item.title)}</span>
                  <span class="badge ${toneClass}">${ui.escapeHtml(item.badge)}</span>
                </span>
              </button>
            `;
          }).join("")}
        </div>

        <div class="matrix-stage">
          <div class="spec-note">
            <div><strong>${ui.escapeHtml(currentSpec.title)}</strong></div>
            <div>${ui.escapeHtml(currentSpec.summary)}</div>
          </div>

          <div class="dialog">
            <div class="dialog-header">
              <div class="dialog-header-left">
                <div class="dialog-icon">${ui.icon("openlist")}</div>
                <div>
                  <div class="dialog-title">从 OpenList 添加视频</div>
                  <div class="dialog-sub">状态示例 · ${ui.escapeHtml(currentSpec.title)}</div>
                </div>
              </div>
              <button type="button" class="icon-btn" ${isLocked ? "disabled" : ""} data-mx-toast="关闭选片弹窗">${ui.icon("close")}</button>
            </div>
            <div class="picker-shell">${renderDialogBody()}</div>
          </div>
        </div>
      </div>
    `;
  }

  function bindEvents() {
    const container = document.getElementById("scene-states");
    if (!container) return;

    container.addEventListener("click", e => {
      const stateBtn = e.target.closest("[data-mx-state]");
      if (stateBtn) {
        state.activeId = stateBtn.getAttribute("data-mx-state");
        state.expiredInlineOpen = false;
        render();
        return;
      }

      const unconfBtn = e.target.closest("[data-mx-unconf-auth]");
      if (unconfBtn) {
        state.unconfAuth = unconfBtn.getAttribute("data-mx-unconf-auth");
        render();
        return;
      }

      const actionBtn = e.target.closest("[data-mx-action]");
      if (actionBtn) {
        const action = actionBtn.getAttribute("data-mx-action");
        if (action === "toggle-expired-inline") state.expiredInlineOpen = !state.expiredInlineOpen;
        if (action === "toggle-pwd-wrong") state.pwdWrong = !state.pwdWrong;
        if (action === "toggle-empty")
          state.emptyVariant = state.emptyVariant === "filtered" ? "empty" : "filtered";
        if (action === "toggle-loadmore")
          state.loadMoreVariant = state.loadMoreVariant === "error" ? "loading" : "error";
        if (action === "toggle-submit")
          state.submitVariant = state.submitVariant === "locked" ? "error" : "locked";
        render();
        return;
      }

      if (e.target.closest("[data-mx-go-settings]")) {
        if (typeof root.switchScene === "function") root.switchScene("settings");
        return;
      }

      const toastBtn = e.target.closest("[data-mx-toast]");
      if (toastBtn) root.ui.showToast(toastBtn.getAttribute("data-mx-toast"));
    });
  }

  root.pickerStates = { render, bindEvents };
})();
