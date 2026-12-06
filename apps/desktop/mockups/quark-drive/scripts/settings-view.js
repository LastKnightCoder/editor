(function () {
  const root = (window.QuarkMockup = window.QuarkMockup || {});

  const state = {
    authStatus: "signed-in", // signed-in | signed-out | expired | logout-confirm
    loginTab: "qr", // qr | cookie
    qrState: "waiting", // waiting | scanned | expired | failed
    cookieText: "",
    cookieBusy: false,
    cookieError: "",
    reloginOpen: false,
    verifying: false,
    prefs: {
      playMode: "transcode",
      quality: "1080p",
      rememberDir: true,
      saveDest: "全部文件 / 来自：分享",
    },
  };

  function renderAuthBlock() {
    const { ui, data } = root;
    const acc = data.ACCOUNT;

    if (state.authStatus === "signed-in") {
      return `
        <div class="account-box">
          <div class="account-top">
            <div class="account-user">
              <div class="avatar">${ui.escapeHtml(acc.avatarText)}</div>
              <div>
                <div class="account-name-row">
                  <span class="account-name">${ui.escapeHtml(acc.nickname)}</span>
                  <span class="badge">${ui.escapeHtml(acc.tier)}</span>
                  <span class="badge badge-ok"><span class="dot"></span>已连接</span>
                </div>
                <div class="account-meta">视频与音频来源共用此账号 · ${ui.escapeHtml(acc.lastVerified)}</div>
              </div>
            </div>
            <div class="account-actions">
              <button type="button" class="btn btn-sm" data-set-action="verify" ${state.verifying ? "disabled" : ""}>
                ${state.verifying ? ui.icon("loader") : ui.icon("refresh")}
                <span>${state.verifying ? "验证中…" : "重新验证"}</span>
              </button>
              <button type="button" class="btn btn-sm btn-ghost" data-set-action="ask-logout">退出登录</button>
            </div>
          </div>
          <div class="quota-row">
            <div class="quota-head">
              <span>网盘容量</span>
              <span>${ui.escapeHtml(acc.usedLabel)} / ${ui.escapeHtml(acc.totalLabel)}（${acc.percent}%）</span>
            </div>
            <div class="quota-bar"><div class="quota-fill" style="width:${acc.percent}%"></div></div>
          </div>
        </div>
      `;
    }

    if (state.authStatus === "logout-confirm") {
      return `
        <div class="account-box">
          <div class="account-top">
            <div class="account-user">
              <div class="avatar">${ui.escapeHtml(acc.avatarText)}</div>
              <div>
                <div class="account-name-row">
                  <span class="account-name">${ui.escapeHtml(acc.nickname)}</span>
                  <span class="badge">${ui.escapeHtml(acc.tier)}</span>
                </div>
                <div class="account-meta">已使用 ${ui.escapeHtml(acc.usedLabel)} / ${ui.escapeHtml(acc.totalLabel)}</div>
              </div>
            </div>
          </div>
          <div class="notice-bar notice-danger">
            <div class="notice-left">
              ${ui.icon("alert")}
              <div>
                <strong>确认退出当前夸克网盘账号？</strong><br />
                已创建的视频和音频笔记不会被删除，但重新登录前无法播放网盘中的媒体内容。
              </div>
            </div>
            <div class="notice-actions">
              <button type="button" class="btn btn-sm" data-set-action="cancel-logout">取消</button>
              <button type="button" class="btn btn-sm btn-danger" data-set-action="confirm-logout">确认退出</button>
            </div>
          </div>
        </div>
      `;
    }

    if (state.authStatus === "expired") {
      return `
        <div class="account-box">
          <div class="account-top">
            <div class="account-user">
              <div class="avatar" style="opacity:0.65">${ui.escapeHtml(acc.avatarText)}</div>
              <div>
                <div class="account-name-row">
                  <span class="account-name">${ui.escapeHtml(acc.nickname)}</span>
                  <span class="badge badge-danger"><span class="dot"></span>登录已失效</span>
                </div>
                <div class="account-meta">上次连接账号 · 偏好设置已保留</div>
              </div>
            </div>
            <div class="account-actions">
              <button type="button" class="btn btn-sm btn-primary" data-set-action="toggle-relogin">
                ${state.reloginOpen ? "收起登录面板" : "立即重新登录"}
              </button>
              <button type="button" class="btn btn-sm btn-ghost" data-set-action="confirm-logout">清除账号</button>
            </div>
          </div>
          <div class="notice-bar notice-warn">
            <div class="notice-left">
              ${ui.icon("alert")}
              <span>登录状态已过期，无法浏览网盘或播放已关联的音视频，重新登录后即可自动恢复。</span>
            </div>
          </div>
          ${state.reloginOpen ? renderLoginForm(true) : ""}
        </div>
      `;
    }

    return renderLoginForm(false);
  }

  function renderLoginForm(embedded) {
    const { ui } = root;
    const qrOverlay = (() => {
      if (state.qrState === "scanned") {
        return `<div class="qr-overlay"><span class="badge badge-ok">已扫码</span><span>请在夸克 App 中点击确认</span></div>`;
      }
      if (state.qrState === "expired") {
        return `<div class="qr-overlay"><span>二维码已过期</span><button type="button" class="btn btn-xs btn-primary" data-set-qr="waiting">刷新二维码</button></div>`;
      }
      if (state.qrState === "failed") {
        return `<div class="qr-overlay"><span style="color:var(--danger)">获取失败</span><button type="button" class="btn btn-xs" data-set-qr="waiting">重试</button></div>`;
      }
      return "";
    })();

    const qrBody = `
      <div class="qr-stage">
        <div class="qr-frame">
          ${ui.renderQrVisual()}
          ${qrOverlay}
        </div>
        <div class="qr-info">
          <h4>使用夸克 App 扫一扫登录</h4>
          <p>一次登录即可同时在「在线视频」与「在线音频」入口中浏览并添加网盘媒体。凭证仅加密保存在本机。</p>
          <div class="qr-sub-controls">
            <span class="control-label" style="align-self:center">模拟扫码态：</span>
            ${["waiting", "scanned", "expired", "failed"]
              .map(key => {
                const labels = {
                  waiting: "待扫码",
                  scanned: "待手机确认",
                  expired: "已过期",
                  failed: "拉取失败",
                };
                return `<button type="button" class="btn btn-xs ${state.qrState === key ? "btn-primary" : ""}" data-set-qr="${key}">${labels[key]}</button>`;
              })
              .join("")}
            <button type="button" class="btn btn-xs" data-set-action="mock-qr-success">模拟确认成功</button>
          </div>
        </div>
      </div>
    `;

    const cookieBody = `
      <div style="display:flex;flex-direction:column;gap:10px">
        <ol class="cookie-steps">
          <li>在浏览器打开并登录 <strong>pan.quark.cn</strong></li>
          <li>打开开发者工具 › 网络，任选一条请求复制其 <strong>Cookie</strong> 请求头粘贴到下方</li>
        </ol>
        <textarea
          class="textarea"
          id="settings-cookie-input"
          placeholder="粘贴完整 Cookie 文本（将加密保存在本机，不会上传）"
          ${state.cookieBusy ? "disabled" : ""}
        >${ui.escapeHtml(state.cookieText)}</textarea>
        ${
          state.cookieError
            ? `<div class="notice-bar notice-danger"><div class="notice-left">${ui.icon("alert")}<span>${ui.escapeHtml(state.cookieError)}</span></div></div>`
            : ""
        }
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-xs btn-ghost" data-set-action="fill-demo-cookie">填入示例 Cookie</button>
          <button type="button" class="btn btn-sm btn-primary" data-set-action="submit-cookie" ${state.cookieBusy ? "disabled" : ""}>
            ${state.cookieBusy ? ui.icon("loader") : ""}
            <span>${state.cookieBusy ? "正在验证…" : "验证并登录"}</span>
          </button>
        </div>
      </div>
    `;

    return `
      <div class="${embedded ? "" : "auth-panel"}" style="${embedded ? "padding-top:4px;display:flex;flex-direction:column;gap:12px" : ""}">
        <div class="auth-head">
          ${ui.renderSegmented({
            items: [
              { value: "qr", label: "夸克 App 扫码登录" },
              { value: "cookie", label: "手动粘贴 Cookie" },
            ],
            value: state.loginTab,
            attrName: "set-login-tab",
          })}
          <span class="badge">视频 · 音频通用</span>
        </div>
        ${state.loginTab === "qr" ? qrBody : cookieBody}
      </div>
    `;
  }

  function render() {
    const container = document.getElementById("scene-settings");
    if (!container) return;
    const { ui, data } = root;

    const statusOptions = [
      { value: "signed-in", label: "已登录" },
      { value: "signed-out", label: "未登录（扫码 / Cookie）" },
      { value: "expired", label: "登录已失效" },
      { value: "logout-confirm", label: "退出确认" },
    ];

    container.innerHTML = `
      <div class="control-strip">
        <div class="control-group">
          <span class="control-label">设置页状态预览：</span>
          ${ui.renderSegmented({ items: statusOptions, value: state.authStatus, attrName: "set-status" })}
        </div>
        <span style="font-size:12px;color:var(--ink-3)">所有偏好项更改即刻自动保存</span>
      </div>

      <div class="plugin-page-shell">
        <div class="plugin-page-crumb">
          <span>设置</span><span>/</span><span>插件</span><span>/</span><strong>夸克网盘</strong>
        </div>

        <div class="plugin-header-card">
          <div class="plugin-brand">
            <div class="plugin-logo">${ui.icon("quark")}</div>
            <div>
              <div class="plugin-brand-title">
                <h2>夸克网盘</h2>
                <span class="badge">v0.1.0</span>
                <span class="badge">视频来源</span>
                <span class="badge">音频来源</span>
              </div>
              <p class="plugin-brand-desc">直接浏览并添加夸克网盘与分享链接中的视频、音频到笔记与白板。</p>
            </div>
          </div>
          <span class="badge badge-ok"><span class="dot"></span>已启用</span>
        </div>

        <div class="settings-card">
          <div class="settings-card-header">
            <div>
              <h3>账号与播放偏好</h3>
              <p>登录后可在任意视频或音频入口使用夸克网盘，所有设置更改后立即生效。</p>
            </div>
          </div>
          <div class="settings-card-body">
            ${renderAuthBlock()}

            <div class="setting-section">
              <div class="setting-row">
                <div class="setting-row-info">
                  <div class="setting-row-title">默认视频播放方式</div>
                  <div class="setting-row-desc">流畅转码加载更快、兼容性好；原画直链保留原始码率与多音轨。</div>
                </div>
                <div class="setting-row-control">
                  ${ui.renderSelect({
                    id: "set-play-mode",
                    value: state.prefs.playMode,
                    options: data.PLAY_MODE_OPTIONS,
                    width: 176,
                    onChange: val => {
                      state.prefs.playMode = val;
                      render();
                      ui.showToast("已保存默认播放方式");
                    },
                  })}
                </div>
              </div>

              ${
                state.prefs.playMode === "transcode"
                  ? `
                <div class="setting-row">
                  <div class="setting-row-info">
                    <div class="setting-row-title">默认清晰度</div>
                    <div class="setting-row-desc">选片弹窗内也可临时调整；若某视频无该档位会自动匹配最接近画质。</div>
                  </div>
                  <div class="setting-row-control">
                    ${ui.renderSelect({
                      id: "set-quality",
                      value: state.prefs.quality,
                      options: data.QUALITY_OPTIONS,
                      width: 176,
                      onChange: val => {
                        state.prefs.quality = val;
                        render();
                        ui.showToast("已保存默认清晰度");
                      },
                    })}
                  </div>
                </div>
              `
                  : ""
              }

              <div class="setting-row">
                <div class="setting-row-info">
                  <div class="setting-row-title">记住上次浏览目录</div>
                  <div class="setting-row-desc">再次打开选片弹窗时自动定位到上次停留的网盘文件夹。</div>
                </div>
                <div class="setting-row-control">
                  ${ui.renderSwitch({ checked: state.prefs.rememberDir, attrs: 'data-set-action="toggle-remember"' })}
                </div>
              </div>

              <div class="setting-row">
                <div class="setting-row-info">
                  <div class="setting-row-title">分享链接默认转存位置</div>
                  <div class="setting-row-desc">通过分享链接添加音视频时，将先转存到你的网盘该目录再导入笔记。</div>
                </div>
                <div class="setting-row-control">
                  ${ui.renderSelect({
                    id: "set-save-dest",
                    value: state.prefs.saveDest,
                    options: data.SAVE_DEST_OPTIONS,
                    width: 212,
                    onChange: val => {
                      state.prefs.saveDest = val;
                      render();
                      ui.showToast("已更新默认转存目录");
                    },
                  })}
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
      if (e.target.id === "settings-cookie-input") {
        state.cookieText = e.target.value;
        state.cookieError = "";
      }
    });

    container.addEventListener("click", e => {
      const { ui } = root;
      const statusBtn = e.target.closest("[data-set-status]");
      if (statusBtn) {
        state.authStatus = statusBtn.getAttribute("data-set-status");
        state.reloginOpen = false;
        state.cookieError = "";
        render();
        return;
      }

      const tabBtn = e.target.closest("[data-set-login-tab]");
      if (tabBtn) {
        state.loginTab = tabBtn.getAttribute("data-set-login-tab");
        state.cookieError = "";
        render();
        return;
      }

      const qrBtn = e.target.closest("[data-set-qr]");
      if (qrBtn) {
        state.qrState = qrBtn.getAttribute("data-set-qr");
        render();
        return;
      }

      const actionEl = e.target.closest("[data-set-action]");
      if (!actionEl) return;
      const action = actionEl.getAttribute("data-set-action");

      if (action === "verify") {
        state.verifying = true;
        render();
        setTimeout(() => {
          state.verifying = false;
          render();
          ui.showToast("账号连接正常");
        }, 650);
      } else if (action === "ask-logout") {
        state.authStatus = "logout-confirm";
        render();
      } else if (action === "cancel-logout") {
        state.authStatus = "signed-in";
        render();
      } else if (action === "confirm-logout") {
        state.authStatus = "signed-out";
        state.reloginOpen = false;
        render();
        ui.showToast("已退出夸克网盘账号");
      } else if (action === "toggle-relogin") {
        state.reloginOpen = !state.reloginOpen;
        render();
      } else if (action === "mock-qr-success") {
        state.authStatus = "signed-in";
        state.reloginOpen = false;
        state.qrState = "waiting";
        render();
        ui.showToast("登录成功：已连接夸克网盘");
      } else if (action === "fill-demo-cookie") {
        state.cookieText = "b-user-id=9a81f2c0; quark_session=demo_valid_session_2026;";
        state.cookieError = "";
        render();
      } else if (action === "submit-cookie") {
        const trimmed = state.cookieText.trim();
        if (trimmed.length < 16 || !trimmed.includes("=")) {
          state.cookieError = "Cookie 格式无效，请确认已复制完整的夸克网页端 Cookie。";
          render();
          return;
        }
        state.cookieBusy = true;
        state.cookieError = "";
        render();
        setTimeout(() => {
          state.cookieBusy = false;
          state.authStatus = "signed-in";
          state.reloginOpen = false;
          render();
          ui.showToast("Cookie 验证通过，已连接夸克网盘");
        }, 650);
      } else if (action === "toggle-remember") {
        state.prefs.rememberDir = !state.prefs.rememberDir;
        render();
        ui.showToast(state.prefs.rememberDir ? "已开启记住上次目录" : "已关闭记住上次目录");
      }
    });
  }

  root.settingsView = { render, bindEvents };
})();
