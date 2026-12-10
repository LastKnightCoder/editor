// Right Unified AssistDock: ContentDock (Companion Note) & ChatDock (AI Reading Companion)
function renderRightDock() {
  if (!S.rightDock) return "";
  if (S.rightDock === "note") {
    return `<aside class="rp">
      <div class="rp-head">
        ${icon("pen", 14)}
        <span class="title">${esc(D.companionDoc.title)}</span>
        <span class="pill t4" style="margin-left:4px">${D.companionDoc.kind}</span>
        <span class="sp"></span>
        <button class="icon-btn sm" type="button" title="切换到 AI 对话" data-act="open-dock" data-dock="chat">${icon("msg", 14)}</button>
        <button class="icon-btn sm" type="button" title="收起右栏" data-act="close-dock">${icon("x", 15)}</button>
      </div>
      <div class="rp-body">
        <div class="doc-h1">${esc(D.companionDoc.title)}</div>
        ${D.companionDoc.blocks
          .map(b => {
            if (b.type === "p") return `<p class="doc-p">${esc(b.text)}</p>`;
            return `<div class="doc-quote">
            <div>“${esc(b.text)}”</div>
            ${b.comment ? `<div style="color:var(--ink1)">${esc(b.comment)}</div>` : ""}
            <button class="cite-link" type="button" data-act="jump-cite" data-ch="${b.cite.chapterIdx}" data-para="${b.cite.paraId}">
              ${icon("bookOpen", 12)}<span>${esc(b.cite.label)}</span>
            </button>
          </div>`;
          })
          .join("")}
        <div style="margin-top:4px;padding:10px;border-radius:9px;border:1px dashed var(--line1);font-size:12px;color:var(--ink3);line-height:1.6">
          提示：点击左侧任意划线，或在正文拖选一句话，再点浮条上的 <strong>「摘入『读书笔记』」</strong>，摘录与可回跳出处会直接插到这里。
        </div>
      </div>
      <div class="chat-input-area">
        <div class="chat-box">
          <input id="note-quick-add" type="text" placeholder="随手补记一条读书心得，回车写入正文…" />
          <button class="icon-btn sm" type="button" data-act="append-doc-p">${icon("send", 14)}</button>
        </div>
      </div>
    </aside>`;
  }

  // ChatDock
  const book = currentBook();
  const ch = currentChapter();
  return `<aside class="rp">
    <div class="rp-head">
      ${icon("msg", 14)}
      <span class="title">前 3 章阅读启发总结</span>
      <span class="sp"></span>
      <button class="icon-btn sm" type="button" title="切换到关联文档" data-act="open-dock" data-dock="note">${icon("pen", 14)}</button>
      <button class="icon-btn sm" type="button" title="收起对话" data-act="close-dock">${icon("x", 15)}</button>
    </div>
    <div class="rp-body">
      ${D.chatMessages
        .map(m =>
          m.role === "user"
            ? `<div class="chat-msg user">${esc(m.text)}</div>`
            : `<div class="chat-msg ai">${m.html}</div>`
        )
        .join("")}
    </div>
    <div class="chat-input-area">
      <div class="chat-ctx-row">
        <span class="ctx-chip on">${icon("book", 12)}《${esc(book.title)}》· ${esc(ch.title.split("·")[0].trim())}</span>
        <button class="ctx-chip ${S.chatIncludeAnns ? "on" : ""}" type="button" data-act="toggle-chat-anns">
          ${icon("hl", 12)}<span>带入我的标注 (${D.annotations.length})</span>
        </button>
      </div>
      <div class="chat-box">
        <input id="chat-input" type="text" placeholder="就当前章节或你的划线提问…" />
        <button class="icon-btn sm on" type="button" data-act="send-chat">${icon("send", 14)}</button>
      </div>
    </div>
  </aside>`;
}
