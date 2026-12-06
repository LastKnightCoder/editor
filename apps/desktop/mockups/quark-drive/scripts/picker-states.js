(function () {
  const root = (window.QuarkMockup = window.QuarkMockup || {});

  const state = {
    activeId: "unauth",
    unauthTab: "qr", // qr | cookie
    expiredInlineQr: false,
    netVariant: "offline", // offline | ratelimit
    loadMoreVariant: "error", // loading | error
  };

  function renderTopBar({ locked = false, accountBadge = "ok" } = {}) {
    const { ui, data } = root;
    const acc = data.ACCOUNT;
    const pill =
      accountBadge === "none"
        ? '<span class="badge badge-warn"><span class="dot"></span>未登录</span>'
        : accountBadge === "expired"
          ? `<span class="badge badge-danger"><span class="dot"></span>${ui.escapeHtml(acc.nickname)} · 登录失效</span>`
          : `<span class="account-pill" style="cursor:default"><span class="mini-avatar">${ui.escapeHtml(acc.avatarText)}</span><span>${ui.escapeHtml(acc.nickname)}</span><span class="dot" style="color:var(--ok)"></span></span>`;
    return `
      <div class="picker-topbar">
        ${ui.renderSegmented({
          items: [
            { value: "drive", label: "我的网盘" },
            { value: "share", label: "分享链接" },
          ],
          value:
            state.activeId === "submitting" || state.activeId === "submit-error"
              ? "share"
              : "drive",
          attrName: "mx-noop",
          disabled: locked || accountBadge === "none",
        })}
        ${pill}
      </div>
    `;
  }

  function renderToolsAndCrumb({
    searchVal = "",
    crumbText = "全部文件 / 学习课程",
    disabled = false,
  } = {}) {
    const { ui, data } = root;
    const parts = crumbText.split(" / ");
    return `
      <div class="picker-tools">
        <div class="search-wrap">
          <span class="search-icon">${ui.icon("search")}</span>
          <input type="text" class="input input-sm" value="${ui.escapeHtml(searchVal)}" placeholder="搜索网盘中的视频文件名…" readonly ${disabled ? "disabled" : ""} />
        </div>
        ${ui.renderSelect({
          id: "mx-sort",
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
        <button type="button" class="icon-btn" ${disabled ? "disabled" : ""} data-mx-toast="触发重新加载">${ui.icon("refresh")}</button>
      </div>
    `;
  }

  function renderSampleRows(checkedIds, { dimmed = false, flaggedId = null } = {}) {
    const { ui } = root;
    const rows = [
      { id: "r1", name: "01. 分布式存储基础与副本一致性.mp4", duration: "54:20", size: "1.36 GB" },
      {
        id: "r2",
        name: "02. LSM-Tree 与写放大优化实战.mkv",
        duration: "01:02:15",
        size: "1.82 GB",
      },
      { id: "r3", name: "03. 第三方录屏合集（版权受限）.mp4", duration: "41:08", size: "960 MB" },
    ];
    return rows
      .map(item => {
        const selected = checkedIds.includes(item.id);
        const flagged = item.id === flaggedId;
        return `
          <div class="file-row ${flagged ? "flagged" : selected ? "selected" : ""} ${dimmed ? "disabled" : ""}">
            <div class="file-thumb ${flagged ? "banned" : ""}">${ui.icon(flagged ? "alert" : "video")}</div>
            <div class="file-main">
              <div class="file-name">${ui.escapeHtml(item.name)}</div>
              <div class="file-meta">
                <span>${ui.escapeHtml(item.duration)}</span>
                <span>${ui.escapeHtml(item.size)}</span>
                ${flagged ? '<span style="color:var(--danger)">· 该文件转存受限</span>' : ""}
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
          <span style="font-size:12px;color:var(--ink-3)">画质</span>
          ${ui.renderSelect({
            id: "mx-quality",
            value: "1080p",
            options: data.PICKER_QUALITY_OPTIONS,
            size: "sm",
            inline: true,
            width: 146,
            disabled: locked || state.activeId === "unauth",
          })}
        </div>
        <div class="picker-footer-right">
          ${selectedCount > 0 ? `<span class="selected-summary">已选 <strong>${selectedCount}</strong></span>` : ""}
          <button type="button" class="btn btn-sm" ${locked ? "disabled" : ""} data-mx-toast="关闭选片弹窗">取消</button>
          <button type="button" class="btn btn-sm btn-primary" ${!canSubmit || locked ? "disabled" : ""} data-mx-toast="触发提交重试">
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

    if (id === "unauth") {
      return `
        ${renderTopBar({ accountBadge: "none" })}
        <div class="picker-list-area" style="height:376px;padding:20px 22px;justify-content:center">
          <div class="auth-panel">
            <div class="auth-head">
              ${ui.renderSegmented({
                items: [
                  { value: "qr", label: "夸克 App 扫码登录" },
                  { value: "cookie", label: "手动粘贴 Cookie" },
                ],
                value: state.unauthTab,
                attrName: "mx-unauth-tab",
              })}
              <span class="badge">登录后自动进入列表</span>
            </div>
            ${
              state.unauthTab === "qr"
                ? `
              <div class="qr-stage">
                <div class="qr-frame">${ui.renderQrVisual()}</div>
                <div class="qr-info">
                  <h4>连接夸克网盘账号</h4>
                  <p>使用手机夸克 App 扫描二维码即可浏览网盘与分享链接中的视频和音频，无需离开当前选片弹窗。</p>
                  <div class="qr-sub-controls">
                    <button type="button" class="btn btn-xs btn-primary" data-mx-toast="登录成功后将自动加载「全部文件」">模拟扫码成功</button>
                    <button type="button" class="btn btn-xs btn-ghost" data-mx-go-settings="1">去插件设置</button>
                  </div>
                </div>
              </div>
            `
                : `
              <div style="display:flex;flex-direction:column;gap:8px">
                <textarea class="textarea" style="min-height:66px" placeholder="粘贴 pan.quark.cn 登录后的 Cookie 请求头"></textarea>
                <div style="display:flex;justify-content:flex-end;gap:8px">
                  <button type="button" class="btn btn-sm btn-primary" data-mx-toast="验证通过后将自动进入文件列表">验证并继续</button>
                </div>
              </div>
            `
            }
          </div>
        </div>
        ${renderFooter({ selectedCount: 0, canSubmit: false })}
      `;
    }

    if (id === "expired") {
      return `
        ${renderTopBar({ accountBadge: "expired" })}
        <div class="picker-banner-slot">
          <div class="notice-bar notice-warn">
            <div class="notice-left">
              ${ui.icon("alert")}
              <span>夸克网盘登录已过期，请重新登录后继续浏览「全部文件 / 学习课程」。</span>
            </div>
            <div class="notice-actions">
              <button type="button" class="btn btn-xs btn-primary" data-mx-action="toggle-expired-qr">
                ${state.expiredInlineQr ? "收起扫码" : "原地扫码重登"}
              </button>
              <button type="button" class="btn btn-xs" data-mx-go-settings="1">前往设置</button>
            </div>
          </div>
        </div>
        ${
          state.expiredInlineQr
            ? `
          <div class="picker-list-area" style="height:312px;padding:16px 18px;justify-content:center">
            <div class="auth-panel">
              <div class="qr-stage">
                <div class="qr-frame">${ui.renderQrVisual()}</div>
                <div class="qr-info">
                  <h4>重新扫码恢复登录</h4>
                  <p>重新验证通过后，将直接回到「全部文件 / 学习课程」并自动刷新文件列表。</p>
                  <div class="qr-sub-controls">
                    <button type="button" class="btn btn-xs btn-primary" data-mx-toast="已恢复登录，自动刷新「学习课程」">模拟恢复成功</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        `
            : `
          ${renderToolsAndCrumb({ crumbText: "全部文件 / 学习课程", disabled: true })}
          <div class="picker-list-area" style="height:262px">${renderSampleRows([], { dimmed: true })}</div>
        `
        }
        ${renderFooter({ selectedCount: 0, canSubmit: false })}
      `;
    }

    if (id === "loading") {
      const skelRows = Array.from({ length: 5 })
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
        ${renderToolsAndCrumb({ crumbText: "全部文件 / 学习课程 / 系统设计公开课" })}
        <div class="picker-list-area">${skelRows}</div>
        ${renderFooter({ selectedCount: 0, canSubmit: false })}
      `;
    }

    if (id === "empty-folder") {
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ crumbText: "全部文件 / 待整理素材" })}
        <div class="picker-list-area">
          <div class="state-center">
            <div class="state-icon">${ui.icon("folder")}</div>
            <div class="state-title">此文件夹为空</div>
            <p class="state-desc">「待整理素材」中还没有任何文件或子文件夹。</p>
            <div class="state-actions">
              <button type="button" class="btn btn-sm" data-mx-toast="返回「全部文件」">返回上一级</button>
              <button type="button" class="btn btn-sm btn-ghost" data-mx-toast="正在刷新目录">刷新</button>
            </div>
          </div>
        </div>
        ${renderFooter({ selectedCount: 0, canSubmit: false })}
      `;
    }

    if (id === "no-media") {
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ crumbText: "全部文件 / 课件与讲义" })}
        <div class="picker-list-area">
          <div class="state-center">
            <div class="state-icon">${ui.icon("video")}</div>
            <div class="state-title">当前文件夹没有可用视频</div>
            <p class="state-desc">该目录包含 6 个 PDF / 文档文件，已按当前「视频来源」自动过滤。你可以返回上一级继续查找。</p>
            <div class="state-actions">
              <button type="button" class="btn btn-sm" data-mx-toast="返回「全部文件」">返回上一级</button>
            </div>
          </div>
        </div>
        ${renderFooter({ selectedCount: 0, canSubmit: false })}
      `;
    }

    if (id === "no-search") {
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ searchVal: "分布式事务实战 2027", crumbText: "全盘搜索：“分布式事务实战 2027”" })}
        <div class="picker-list-area">
          <div class="state-center">
            <div class="state-icon">${ui.icon("search")}</div>
            <div class="state-title">没有找到匹配的视频</div>
            <p class="state-desc">未在你的夸克网盘中找到名称包含“分布式事务实战 2027”的视频文件。</p>
            <div class="state-actions">
              <button type="button" class="btn btn-sm" data-mx-toast="已清空关键词并回到原目录">清空关键词</button>
            </div>
          </div>
        </div>
        ${renderFooter({ selectedCount: 0, canSubmit: false })}
      `;
    }

    if (id === "network-error") {
      const isLimit = state.netVariant === "ratelimit";
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ crumbText: "全部文件 / 学习课程" })}
        <div class="picker-list-area">
          <div class="state-center">
            <div class="state-icon ${isLimit ? "warn" : "danger"}">${ui.icon("alert")}</div>
            <div class="state-title">${isLimit ? "请求过于频繁，请稍后再试" : "无法加载目录内容"}</div>
            <p class="state-desc">${
              isLimit
                ? "夸克网盘暂时限制了访问频率，当前浏览路径已保留，等待几秒后点击重试即可。"
                : "连接夸克网盘超时，请检查网络连接或代理设置后重试。"
            }</p>
            <div class="state-actions">
              <button type="button" class="btn btn-sm btn-primary" data-mx-toast="重新请求「全部文件 / 学习课程」">重新加载</button>
              <button type="button" class="btn btn-sm" data-mx-action="toggle-net-variant">切换：${isLimit ? "网络断开态" : "接口限流态"}</button>
            </div>
          </div>
        </div>
        ${renderFooter({ selectedCount: 0, canSubmit: false })}
      `;
    }

    if (id === "load-more") {
      const isErr = state.loadMoreVariant === "error";
      return `
        ${renderTopBar()}
        ${renderToolsAndCrumb({ crumbText: "全部文件 / 学习课程" })}
        <div class="picker-list-area">
          ${renderSampleRows(["r1", "r2"])}
          <div class="load-more-row" style="${isErr ? "border-color:var(--danger-border);background:var(--danger-soft);color:var(--danger)" : ""}">
            ${
              isErr
                ? `
              ${ui.icon("alert")}
              <span>加载下一页失败，已选中的 2 个视频已保留</span>
              <button type="button" class="btn btn-xs" data-mx-toast="正在重试加载下一页">重试</button>
            `
                : `
              ${ui.icon("loader")}
              <span>正在加载更多文件…</span>
            `
            }
            <button type="button" class="btn btn-xs btn-ghost" data-mx-action="toggle-loadmore">切换：${isErr ? "加载中" : "加载失败"}</button>
          </div>
        </div>
        ${renderFooter({ selectedCount: 2, canSubmit: true, submitText: "添加视频 (2)" })}
      `;
    }

    if (id === "submitting") {
      return `
        ${renderTopBar({ locked: true })}
        ${renderToolsAndCrumb({ crumbText: "分享包 · 计算机体系结构精讲", disabled: true })}
        <div class="picker-list-area" style="height:292px">${renderSampleRows(["r1", "r2", "r3"], { dimmed: true })}</div>
        <div class="locked-bar">
          <div style="display:flex;align-items:center;gap:8px">
            ${ui.icon("loader")}
            <span>正在转存第 2 / 3 个视频到「全部文件 / 来自：分享」…</span>
          </div>
          <span style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px">${ui.icon("lock")}处理期间禁止关闭</span>
        </div>
        ${renderFooter({ selectedCount: 3, locked: true, submitText: "转存并添加中…", canSubmit: false })}
      `;
    }

    /* submit-error */
    return `
      ${renderTopBar()}
      <div class="picker-banner-slot">
        <div class="notice-bar notice-danger">
          <div class="notice-left">
            ${ui.icon("alert")}
            <span>转存失败：「03. 第三方录屏合集」受夸克侧限制无法转存（其余 2 项正常）。已保留全部勾选，取消异常项后即可重试。</span>
          </div>
        </div>
      </div>
      <div class="picker-list-area" style="height:286px">${renderSampleRows(["r1", "r2", "r3"], { flaggedId: "r3" })}</div>
      ${renderFooter({ selectedCount: 3, canSubmit: true, submitText: "重新转存并添加 (3)" })}
    `;
  }

  function render() {
    const container = document.getElementById("scene-states");
    if (!container) return;
    const { ui, data } = root;
    const currentSpec =
      data.PICKER_STATES.find(s => s.id === state.activeId) || data.PICKER_STATES[0];
    const isLocked = state.activeId === "submitting";

    container.innerHTML = `
      <div class="matrix-layout">
        <div class="matrix-nav">
          <div class="matrix-nav-title">Picker 全状态矩阵（10 态）</div>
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
                <div class="dialog-icon">${ui.icon("quark")}</div>
                <div>
                  <div class="dialog-title">从夸克网盘添加视频</div>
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
        state.expiredInlineQr = false;
        render();
        return;
      }

      const unauthTab = e.target.closest("[data-mx-unauth-tab]");
      if (unauthTab) {
        state.unauthTab = unauthTab.getAttribute("data-mx-unauth-tab");
        render();
        return;
      }

      const actionBtn = e.target.closest("[data-mx-action]");
      if (actionBtn) {
        const action = actionBtn.getAttribute("data-mx-action");
        if (action === "toggle-expired-qr") state.expiredInlineQr = !state.expiredInlineQr;
        if (action === "toggle-net-variant")
          state.netVariant = state.netVariant === "offline" ? "ratelimit" : "offline";
        if (action === "toggle-loadmore")
          state.loadMoreVariant = state.loadMoreVariant === "error" ? "loading" : "error";
        render();
        return;
      }

      if (e.target.closest("[data-mx-go-settings]")) {
        if (typeof root.switchScene === "function") root.switchScene("settings");
        return;
      }

      const toastBtn = e.target.closest("[data-mx-toast]");
      if (toastBtn) {
        root.ui.showToast(toastBtn.getAttribute("data-mx-toast"));
      }
    });
  }

  root.pickerStates = { render, bindEvents };
})();
