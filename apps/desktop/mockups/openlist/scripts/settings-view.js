(function () {
  const root = (window.OpenListMockup = window.OpenListMockup || {});

  const state = {
    connStatus: "connected", // connected | unconfigured | error | disconnect-confirm
    errorVariant: "offline", // offline | auth-expired
    authMode: "password", // password | token | guest
    showOtp: false,
    reauthOpen: false,
    serverUrl: "",
    username: "",
    password: "",
    otpCode: "",
    tokenInput: "",
    busy: false,
    formError: "",
    prefs: {
      rootPath: "/",
      streamMode: "direct",
      autoSubtitle: true,
      rememberDir: true,
    },
  };

  function renderConnectForm(embedded) {
    const { ui } = root;
    const authFields =
      state.authMode === "password"
        ? `
          <div class="field-grid">
            <div class="field">
              <label class="field-label">用户名</label>
              <input type="text" class="input input-sm" id="ol-set-user" value="${ui.escapeHtml(state.username)}" placeholder="如 admin" ${state.busy ? "disabled" : ""} />
            </div>
            <div class="field">
              <label class="field-label">密码</label>
              <input type="password" class="input input-sm" id="ol-set-pass" value="${ui.escapeHtml(state.password)}" placeholder="输入账号密码" ${state.busy ? "disabled" : ""} />
            </div>
          </div>
          ${
            state.showOtp
              ? `
            <div class="field" style="max-width:220px">
              <label class="field-label">两步验证码（2FA）</label>
              <input type="text" class="input input-sm input-mono" id="ol-set-otp" value="${ui.escapeHtml(state.otpCode)}" placeholder="6 位动态验证码" ${state.busy ? "disabled" : ""} />
            </div>
          `
              : `<div><button type="button" class="btn btn-xs btn-ghost" data-set-action="toggle-otp">+ 已开启两步验证（填写 2FA）</button></div>`
          }
        `
        : state.authMode === "token"
          ? `
          <div class="field">
            <label class="field-label">访问令牌</label>
            <input type="password" class="input input-sm input-mono" id="ol-set-token" value="${ui.escapeHtml(state.tokenInput)}" placeholder="粘贴 OpenList 管理后台 › 设置 › 其他 中的令牌" ${state.busy ? "disabled" : ""} />
            <span class="field-hint">适合已开启两步验证或需要长期免重登的场景，凭据仅加密保存在本机。</span>
          </div>
        `
          : `
          <div class="notice-bar">
            <div class="notice-left">
              <span class="notice-icon">${ui.icon("alert")}</span>
              <span>游客模式仅可浏览 OpenList 中对游客开放的公开目录，无需填写账号或令牌。</span>
            </div>
          </div>
        `;

    return `
      <div class="${embedded ? "" : "server-box"}" style="${embedded ? "display:flex;flex-direction:column;gap:12px;padding-top:4px" : ""}">
        ${
          embedded
            ? ""
            : `
          <div class="field">
            <label class="field-label">OpenList 服务地址</label>
            <input type="text" class="input input-sm input-mono" id="ol-set-url" value="${ui.escapeHtml(state.serverUrl)}" placeholder="https://pan.example.com 或 http://127.0.0.1:5244" ${state.busy ? "disabled" : ""} />
          </div>
        `
        }
        <div class="server-top">
          ${ui.renderSegmented({
            items: [
              { value: "password", label: "账号密码" },
              { value: "token", label: "访问令牌" },
              { value: "guest", label: "游客访问" },
            ],
            value: state.authMode,
            attrName: "set-auth-mode",
            disabled: state.busy,
          })}
          <span class="badge">视频 · 音频通用</span>
        </div>
        ${authFields}
        ${
          state.formError
            ? `<div class="notice-bar notice-danger"><div class="notice-left"><span class="notice-icon">${ui.icon("alert")}</span><span>${ui.escapeHtml(state.formError)}</span></div></div>`
            : ""
        }
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-xs btn-ghost" data-set-action="fill-demo">填入示例配置</button>
          <button type="button" class="btn btn-sm btn-primary" data-set-action="connect" ${state.busy ? "disabled" : ""}>
            ${state.busy ? ui.icon("loader") : ""}
            <span>${state.busy ? "正在测试连接…" : "测试并连接"}</span>
          </button>
        </div>
      </div>
    `;
  }

  function renderConnectionCard() {
    const { ui, data } = root;
    const srv = data.SERVER;

    if (state.connStatus === "unconfigured") {
      return renderConnectForm(false);
    }

    if (state.connStatus === "disconnect-confirm") {
      return `
        <div class="server-box">
          <div class="server-top">
            <div class="server-ident">
              <div class="server-icon-badge">${ui.icon("server")}</div>
              <div>
                <div class="server-title-row">
                  <span class="server-host">${ui.escapeHtml(srv.url)}</span>
                  <span class="badge">${ui.escapeHtml(srv.roleLabel)} · ${ui.escapeHtml(srv.username)}</span>
                </div>
                <div class="server-meta">已挂载 ${srv.mounts.length} 个存储目录</div>
              </div>
            </div>
          </div>
          <div class="notice-bar notice-danger">
            <div class="notice-left">
              <span class="notice-icon">${ui.icon("alert")}</span>
              <div>
                <strong>确认断开当前 OpenList 服务连接？</strong><br />
                已创建的视频和音频笔记不会被删除，但重新连接前将无法播放 OpenList 中的媒体文件。
              </div>
            </div>
            <div class="notice-actions">
              <button type="button" class="btn btn-sm" data-set-action="cancel-disconnect">取消</button>
              <button type="button" class="btn btn-sm btn-danger" data-set-action="confirm-disconnect">确认断开</button>
            </div>
          </div>
        </div>
      `;
    }

    if (state.connStatus === "error") {
      const isOffline = state.errorVariant === "offline";
      return `
        <div class="server-box">
          <div class="server-top">
            <div class="server-ident">
              <div class="server-icon-badge ${isOffline ? "danger" : "warn"}">${ui.icon(isOffline ? "wifiOff" : "lock")}</div>
              <div>
                <div class="server-title-row">
                  <span class="server-host">${ui.escapeHtml(srv.url)}</span>
                  <span class="badge badge-danger"><span class="dot"></span>${isOffline ? "服务不可达" : "认证已失效"}</span>
                </div>
                <div class="server-meta">服务地址与偏好设置已保留</div>
              </div>
            </div>
            <div class="server-actions">
              <button type="button" class="btn btn-xs" data-set-action="toggle-err-variant">切换：${isOffline ? "认证失效态" : "服务离线态"}</button>
              ${
                isOffline
                  ? `<button type="button" class="btn btn-sm btn-primary" data-set-action="retry-connect" ${state.busy ? "disabled" : ""}>${state.busy ? ui.icon("loader") : ""}<span>重试连接</span></button>`
                  : `<button type="button" class="btn btn-sm btn-primary" data-set-action="toggle-reauth">${state.reauthOpen ? "收起" : "重新验证凭证"}</button>`
              }
            </div>
          </div>
          <div class="notice-bar ${isOffline ? "notice-danger" : "notice-warn"}">
            <div class="notice-left">
              <span class="notice-icon">${ui.icon("alert")}</span>
              <span>${
                isOffline
                  ? "无法访问该 OpenList 服务地址。请确认 OpenList 已启动，或检查局域网 / HTTPS 端口是否可达。"
                  : "当前登录会话或访问令牌已失效，请重新登录或更换有效令牌以恢复浏览和播放。"
              }</span>
            </div>
          </div>
          ${!isOffline && state.reauthOpen ? renderConnectForm(true) : ""}
        </div>
      `;
    }

    return `
      <div class="server-box">
        <div class="server-top">
          <div class="server-ident">
            <div class="server-icon-badge">${ui.icon("server")}</div>
            <div>
              <div class="server-title-row">
                <span class="server-host">${ui.escapeHtml(srv.url)}</span>
                <span class="badge">${ui.escapeHtml(srv.roleLabel)} · ${ui.escapeHtml(srv.username)}</span>
                <span class="badge badge-ok"><span class="dot"></span>已连接</span>
              </div>
              <div class="server-meta">${ui.escapeHtml(srv.version)} · 认证方式：${ui.escapeHtml(srv.authModeLabel)} · ${ui.escapeHtml(srv.lastVerified)}</div>
            </div>
          </div>
          <div class="server-actions">
            <button type="button" class="btn btn-sm" data-set-action="test" ${state.busy ? "disabled" : ""}>
              ${state.busy ? ui.icon("loader") : ui.icon("refresh")}
              <span>${state.busy ? "测试中…" : "测试连接"}</span>
            </button>
            <button type="button" class="btn btn-sm btn-ghost" data-set-action="ask-disconnect">断开连接</button>
          </div>
        </div>
        <div class="mount-chips">
          <span style="font-size:11.5px;color:var(--ink-3);align-self:center">可见挂载：</span>
          ${srv.mounts.map(m => `<span class="badge">${ui.escapeHtml(m)}</span>`).join("")}
        </div>
      </div>
    `;
  }

  function render() {
    const container = document.getElementById("scene-settings");
    if (!container) return;
    const { ui, data } = root;

    container.innerHTML = `
      <div class="control-strip">
        <div class="control-group">
          <span class="control-label">设置页状态预览：</span>
          ${ui.renderSegmented({
            items: [
              { value: "connected", label: "已连接" },
              { value: "unconfigured", label: "未配置（首次连接）" },
              { value: "error", label: "离线 / 认证失效" },
              { value: "disconnect-confirm", label: "断开确认" },
            ],
            value: state.connStatus,
            attrName: "set-status",
          })}
        </div>
        <span style="font-size:12px;color:var(--ink-3)">所有偏好项更改即刻自动保存</span>
      </div>

      <div class="plugin-page-shell">
        <div class="plugin-page-crumb">
          <span>设置</span><span>/</span><span>插件</span><span>/</span><strong>OpenList</strong>
        </div>

        <div class="plugin-header-card">
          <div class="plugin-brand">
            <div class="plugin-logo">${ui.icon("openlist")}</div>
            <div>
              <div class="plugin-brand-title">
                <h2>OpenList</h2>
                <span class="badge">v0.1.0</span>
                <span class="badge">视频来源</span>
                <span class="badge">音频来源</span>
              </div>
              <p class="plugin-brand-desc">连接你自托管的 OpenList 服务，统一浏览其中挂载的各类网盘与 NAS 音视频。</p>
            </div>
          </div>
          <span class="badge badge-ok"><span class="dot"></span>已启用</span>
        </div>

        <div class="settings-card">
          <div class="settings-card-header">
            <div>
              <h3>服务连接与播放偏好</h3>
              <p>连接一次即可在任意视频或音频入口访问所有可见挂载目录，偏好设置自动保存。</p>
            </div>
          </div>
          <div class="settings-card-body">
            ${renderConnectionCard()}

            <div class="setting-section">
              <div class="setting-row">
                <div class="setting-row-info">
                  <div class="setting-row-title">默认起始目录</div>
                  <div class="setting-row-desc">选片弹窗默认打开的路径；若存储较多可直接定位到常用学习目录。</div>
                </div>
                <div class="setting-row-control">
                  ${ui.renderSelect({
                    id: "ol-root-path",
                    value: state.prefs.rootPath,
                    options: data.ROOT_PATH_OPTIONS,
                    width: 196,
                    onChange: val => {
                      state.prefs.rootPath = val;
                      render();
                      ui.showToast(`已设置默认起始目录：${val}`);
                    },
                  })}
                </div>
              </div>

              <div class="setting-row">
                <div class="setting-row-info">
                  <div class="setting-row-title">播放地址策略</div>
                  <div class="setting-row-desc">直链优先直接播放网盘源地址、不占服务器带宽；若网盘限制直链可改为经 OpenList 服务中转。</div>
                </div>
                <div class="setting-row-control">
                  ${ui.renderSelect({
                    id: "ol-stream-mode",
                    value: state.prefs.streamMode,
                    options: data.STREAM_MODE_OPTIONS,
                    width: 196,
                    onChange: val => {
                      state.prefs.streamMode = val;
                      render();
                      ui.showToast("已保存播放地址策略");
                    },
                  })}
                </div>
              </div>

              <div class="setting-row">
                <div class="setting-row-info">
                  <div class="setting-row-title">自动匹配同目录字幕</div>
                  <div class="setting-row-desc">打开视频时自动查找同名 .srt / .vtt 外挂字幕，无需手动导入。</div>
                </div>
                <div class="setting-row-control">
                  ${ui.renderSwitch({ checked: state.prefs.autoSubtitle, attrs: 'data-set-action="toggle-sub"' })}
                </div>
              </div>

              <div class="setting-row">
                <div class="setting-row-info">
                  <div class="setting-row-title">记住上次浏览目录</div>
                  <div class="setting-row-desc">再次打开选片弹窗时自动回到上次停留的挂载目录。</div>
                </div>
                <div class="setting-row-control">
                  ${ui.renderSwitch({ checked: state.prefs.rememberDir, attrs: 'data-set-action="toggle-remember"' })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function bindEvents() {
    const container = document.getElementById("scene-settings");
    if (!container) return;

    container.addEventListener("input", e => {
      if (e.target.id === "ol-set-url") state.serverUrl = e.target.value;
      if (e.target.id === "ol-set-user") state.username = e.target.value;
      if (e.target.id === "ol-set-pass") state.password = e.target.value;
      if (e.target.id === "ol-set-otp") state.otpCode = e.target.value;
      if (e.target.id === "ol-set-token") state.tokenInput = e.target.value;
      state.formError = "";
    });

    container.addEventListener("click", e => {
      const { ui } = root;
      const statusBtn = e.target.closest("[data-set-status]");
      if (statusBtn) {
        state.connStatus = statusBtn.getAttribute("data-set-status");
        state.reauthOpen = false;
        state.formError = "";
        render();
        return;
      }

      const modeBtn = e.target.closest("[data-set-auth-mode]");
      if (modeBtn) {
        state.authMode = modeBtn.getAttribute("data-set-auth-mode");
        state.formError = "";
        render();
        return;
      }

      const actionEl = e.target.closest("[data-set-action]");
      if (!actionEl) return;
      const action = actionEl.getAttribute("data-set-action");

      if (action === "toggle-otp") {
        state.showOtp = true;
        render();
      } else if (action === "fill-demo") {
        state.serverUrl = "https://pan.home-lab.dev";
        if (state.authMode === "password") {
          state.username = "admin";
          state.password = "demo_password_2026";
        } else if (state.authMode === "token") {
          state.tokenInput = "openlist-demo-permanent-token";
        }
        state.formError = "";
        render();
      } else if (action === "connect") {
        const url = (state.reauthOpen ? root.data.SERVER.url : state.serverUrl).trim();
        if (!/^https?:\/\/.+/.test(url)) {
          state.formError = "请输入以 http:// 或 https:// 开头的完整 OpenList 服务地址。";
          render();
          return;
        }
        if (state.authMode === "password" && (!state.username.trim() || !state.password.trim())) {
          state.formError = "请填写用户名和密码。";
          render();
          return;
        }
        if (state.authMode === "token" && state.tokenInput.trim().length < 8) {
          state.formError = "请粘贴有效的 OpenList 访问令牌。";
          render();
          return;
        }
        state.busy = true;
        state.formError = "";
        render();
        setTimeout(() => {
          state.busy = false;
          state.connStatus = "connected";
          state.reauthOpen = false;
          render();
          ui.showToast("已成功连接 OpenList 服务");
        }, 600);
      } else if (action === "test" || action === "retry-connect") {
        state.busy = true;
        render();
        setTimeout(() => {
          state.busy = false;
          state.connStatus = "connected";
          render();
          ui.showToast("连接测试通过，已同步挂载目录");
        }, 600);
      } else if (action === "ask-disconnect") {
        state.connStatus = "disconnect-confirm";
        render();
      } else if (action === "cancel-disconnect") {
        state.connStatus = "connected";
        render();
      } else if (action === "confirm-disconnect") {
        state.connStatus = "unconfigured";
        render();
        ui.showToast("已断开 OpenList 连接");
      } else if (action === "toggle-err-variant") {
        state.errorVariant = state.errorVariant === "offline" ? "auth-expired" : "offline";
        state.reauthOpen = false;
        render();
      } else if (action === "toggle-reauth") {
        state.reauthOpen = !state.reauthOpen;
        render();
      } else if (action === "toggle-sub") {
        state.prefs.autoSubtitle = !state.prefs.autoSubtitle;
        render();
        ui.showToast(
          state.prefs.autoSubtitle ? "已开启自动匹配同目录字幕" : "已关闭自动匹配同目录字幕"
        );
      } else if (action === "toggle-remember") {
        state.prefs.rememberDir = !state.prefs.rememberDir;
        render();
        ui.showToast(state.prefs.rememberDir ? "已开启记住上次目录" : "已关闭记住上次目录");
      }
    });
  }

  root.settingsView = { render, bindEvents };
})();
