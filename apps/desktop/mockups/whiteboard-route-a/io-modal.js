/* 路线 A 交互设计稿：SVG / PDF / JSON Canvas 导出弹窗与 Mermaid / JSON Canvas 实时导入 */
(function (global) {
  const app = global.RouteAApp;
  const { PALETTES, MERMAID_PRESETS } = global.RouteAData;
  const {
    dom,
    state,
    nextId,
    getArrowPoints,
    pointsToPath,
    pushUndo,
    closeModal,
    showToast,
    render,
  } = app;

  const LIGHT_PALETTE_HEX = {
    sand: { fill: "#f6eadc", stroke: "#c48a52" },
    sage: { fill: "#e5efe6", stroke: "#61795f" },
    sky: { fill: "#e2ebf5", stroke: "#5c7d99" },
    plum: { fill: "#ece7f4", stroke: "#8a7aa6" },
    rose: { fill: "#f6e3e0", stroke: "#b0564d" },
    ink: { fill: "#43392c", stroke: "#43392c" },
  };
  const DARK_PALETTE_HEX = {
    sand: { fill: "#453526", stroke: "#d7a169" },
    sage: { fill: "#273528", stroke: "#8cab87" },
    sky: { fill: "#212f3d", stroke: "#83aecf" },
    plum: { fill: "#2f293c", stroke: "#a596c8" },
    rose: { fill: "#3d2420", stroke: "#d97e66" },
    ink: { fill: "#ece2d0", stroke: "#ece2d0" },
  };

  function escapeXml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function buildBoardSvg({ bgMode = "light", padding = 28 }) {
    const isDark = bgMode === "dark";
    const palMap = isDark ? DARK_PALETTE_HEX : LIGHT_PALETTE_HEX;
    const ink = isDark ? "#ece2d0" : "#43392c";
    const muted = isDark ? "#a89a85" : "#6a5c49";
    const bgFill = bgMode === "transparent" ? null : isDark ? "#221d16" : "#fffdf9";

    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const n of state.nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    for (const s of state.strokes) {
      for (const p of s.points) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      maxX = 480;
      maxY = 260;
    }

    const vx = Math.round(minX - padding);
    const vy = Math.round(minY - padding);
    const vw = Math.max(120, Math.round(maxX - minX + padding * 2));
    const vh = Math.max(80, Math.round(maxY - minY + padding * 2));

    const parts = [];
    parts.push(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}">`
    );
    parts.push(
      `  <defs><marker id="m" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${muted}"/></marker></defs>`
    );
    if (bgFill) {
      parts.push(`  <rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${bgFill}"/>`);
    }

    for (const a of state.arrows) {
      const pts = getArrowPoints(a);
      if (pts.length < 2) continue;
      parts.push(
        `  <path d="${pointsToPath(pts)}" fill="none" stroke="${muted}" stroke-width="2" stroke-linejoin="round" marker-end="url(#m)"/>`
      );
    }

    for (const n of state.nodes) {
      if (n.type === "image") {
        parts.push(
          `  <rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="10" fill="${isDark ? "#2e2820" : "#f6f3ef"}" stroke="${muted}" stroke-width="1.5"/>`
        );
        parts.push(
          `  <text x="${n.x + n.w / 2}" y="${n.y + n.h / 2}" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,PingFang SC,sans-serif" font-size="13" fill="${ink}">${escapeXml(n.caption || "图片")}</text>`
        );
        continue;
      }
      const pal = palMap[n.palette] || palMap.sand;
      const fill =
        n.fillMode === "outline" ? "none" : n.fillMode === "solid" ? pal.stroke : pal.fill;
      const stroke = n.fillMode === "solid" ? "none" : pal.stroke;
      const textFill = n.fillMode === "solid" ? "#fffdf9" : ink;
      const rx = n.shape === "pill" ? Math.round(n.h / 2) : 10;
      parts.push(
        `  <rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${n.strokeWidth || 2}"/>`
      );
      parts.push(
        `  <text x="${n.x + n.w / 2}" y="${n.y + n.h / 2}" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,PingFang SC,sans-serif" font-size="13" font-weight="600" fill="${textFill}">${escapeXml(n.title)}</text>`
      );
    }

    for (const s of state.strokes) {
      const d = s.points
        .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(" ");
      parts.push(
        `  <path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linecap="round" stroke-linejoin="round"/>`
      );
    }

    parts.push("</svg>");
    return parts.join("\n");
  }

  /** 按 Obsidian JSON Canvas 1.0 规范生成标准可互通 JSON */
  function buildJsonCanvas() {
    const colorMap = { sand: "3", sage: "4", sky: "5", plum: "6", rose: "1", ink: "2" };
    return JSON.stringify(
      {
        nodes: state.nodes.map(n => ({
          id: n.id,
          type: n.type === "image" ? "file" : "text",
          x: Math.round(n.x),
          y: Math.round(n.y),
          width: Math.round(n.w),
          height: Math.round(n.h),
          ...(n.type === "image"
            ? { file: "assets/figure-3-2.png" }
            : { text: n.sub ? `**${n.title}**\n\n${n.sub}` : n.title }),
          ...(n.palette && colorMap[n.palette] ? { color: colorMap[n.palette] } : {}),
        })),
        edges: state.arrows.map(a => ({
          id: a.id,
          fromNode: a.from,
          fromSide: a.fromSide || "right",
          toNode: a.to,
          toSide: a.toSide || "left",
          ...(a.label ? { label: a.label } : {}),
        })),
      },
      null,
      2
    );
  }

  function downloadTextFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  /* ───────── 导出弹窗（PNG / SVG / PDF / JSON Canvas） ───────── */
  function openExportModal() {
    let format = "svg";
    let bgMode = state.theme === "cocoa" ? "dark" : "light";
    let padding = 28;

    function paint() {
      const svgCode = buildBoardSvg({ bgMode, padding });
      const canvasJson = buildJsonCanvas();
      const isDataFormat = format === "canvas";

      dom.modal.innerHTML = "";

      const head = document.createElement("div");
      head.className = "modal-head";
      head.innerHTML = `
        <div>
          <h2>导出白板</h2>
          <div class="modal-sub">支持高清位图、无损矢量、文档分页与 JSON Canvas 1.0 跨工具互通</div>
        </div>
        <button class="cbtn" type="button" id="closeModalBtn">关闭</button>
      `;
      dom.modal.appendChild(head);

      const body = document.createElement("div");
      body.className = "modal-body";

      // 格式选择
      const fmtField = document.createElement("div");
      fmtField.className = "pop-field";
      fmtField.innerHTML = `<div class="pop-label"><span>导出格式</span><span>${
        format === "svg"
          ? "纯矢量，适合嵌入笔记与二次编辑"
          : format === "canvas"
            ? "JSON Canvas 1.0（Obsidian / 开源生态通用）"
            : format === "pdf"
              ? "矢量 PDF（适合打印与归档）"
              : "高分 PNG 位图（支持 2× / 3× 缩放）"
      }</span></div>`;
      const fmtSeg = document.createElement("div");
      fmtSeg.className = "seg";
      [
        ["png", "PNG 位图"],
        ["svg", "SVG 矢量"],
        ["pdf", "PDF 文档"],
        ["canvas", "JSON Canvas"],
      ].forEach(([id, label]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.setAttribute("aria-pressed", String(format === id));
        b.addEventListener("click", () => {
          format = id;
          paint();
        });
        fmtSeg.appendChild(b);
      });
      fmtField.appendChild(fmtSeg);
      body.appendChild(fmtField);

      // 预览 + 选项
      const cols = document.createElement("div");
      cols.className = "modal-cols";

      const previewWrap = document.createElement("div");
      previewWrap.className = `preview-box${
        isDataFormat
          ? ""
          : bgMode === "transparent"
            ? " checker"
            : bgMode === "dark"
              ? " dark-paper"
              : " light-paper"
      }`;
      if (isDataFormat) {
        previewWrap.innerHTML = `<div class="pop-label"><span>JSON Canvas 1.0 载荷预览</span><span>${state.nodes.length} nodes · ${state.arrows.length} edges</span></div>`;
        const pre = document.createElement("pre");
        pre.className = "code-preview";
        pre.style.maxHeight = "210px";
        pre.textContent = canvasJson;
        previewWrap.appendChild(pre);
      } else {
        previewWrap.innerHTML = svgCode;
        const innerSvg = previewWrap.querySelector("svg");
        if (innerSvg) {
          innerSvg.style.width = "100%";
          innerSvg.style.height = "190px";
        }
      }
      cols.appendChild(previewWrap);

      const optsCol = document.createElement("div");
      optsCol.style.display = "flex";
      optsCol.style.flexDirection = "column";
      optsCol.style.gap = "12px";

      if (!isDataFormat) {
        const bgField = document.createElement("div");
        bgField.className = "pop-field";
        bgField.innerHTML = `<div class="pop-label"><span>背景底色</span></div>`;
        const bgSeg = document.createElement("div");
        bgSeg.className = "seg";
        [
          ["light", "浅色纸面"],
          ["dark", "深色纸面"],
          ["transparent", "透明"],
        ].forEach(([m, label]) => {
          const b = document.createElement("button");
          b.type = "button";
          b.textContent = label;
          b.setAttribute("aria-pressed", String(bgMode === m));
          b.addEventListener("click", () => {
            bgMode = m;
            paint();
          });
          bgSeg.appendChild(b);
        });
        bgField.appendChild(bgSeg);
        optsCol.appendChild(bgField);

        const padField = document.createElement("div");
        padField.className = "pop-field";
        padField.innerHTML = `<div class="pop-label"><span>四周留白</span><span>${padding}px</span></div>`;
        const row = document.createElement("div");
        row.className = "slider-row";
        const range = document.createElement("input");
        range.type = "range";
        range.min = "0";
        range.max = "96";
        range.value = String(padding);
        range.addEventListener("input", () => {
          padding = Number(range.value);
          paint();
        });
        row.appendChild(range);
        padField.appendChild(row);
        optsCol.appendChild(padField);
      } else {
        const info = document.createElement("div");
        info.className = "pop-field";
        info.innerHTML = `<div class="pop-label"><span>互通说明</span></div>
          <p style="font-size:12px;color:var(--ink-2);line-height:1.6">
            导出标准 <code>.canvas</code> 文件，保留全部节点文本、坐标尺寸、柔和语义配色与有向连接边，可直接拖入 Obsidian Canvas 或其他支持 JSON Canvas 1.0 的工具打开。
          </p>`;
        optsCol.appendChild(info);
      }

      if (format === "svg") {
        const codeField = document.createElement("div");
        codeField.className = "pop-field";
        codeField.innerHTML = `<div class="pop-label"><span>SVG 源码片段</span></div>`;
        const pre = document.createElement("pre");
        pre.className = "code-preview";
        pre.style.maxHeight = "100px";
        pre.textContent = svgCode;
        codeField.appendChild(pre);
        optsCol.appendChild(codeField);
      }

      cols.appendChild(optsCol);
      body.appendChild(cols);
      dom.modal.appendChild(body);

      const foot = document.createElement("div");
      foot.className = "modal-foot";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "cbtn";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", closeModal);

      const exportBtn = document.createElement("button");
      exportBtn.type = "button";
      exportBtn.className = "cbtn primary";
      exportBtn.textContent =
        format === "svg"
          ? "下载 .svg"
          : format === "canvas"
            ? "下载 .canvas"
            : format === "pdf"
              ? "导出 .pdf"
              : "导出 .png";
      exportBtn.addEventListener("click", () => {
        if (format === "svg") {
          downloadTextFile("tau-whiteboard.svg", svgCode, "image/svg+xml;charset=utf-8");
          showToast("已下载矢量 SVG 文件");
        } else if (format === "canvas") {
          downloadTextFile("tau-whiteboard.canvas", canvasJson, "application/json;charset=utf-8");
          showToast("已下载 JSON Canvas 1.0 (.canvas) 文件");
        } else if (format === "pdf") {
          showToast("已生成矢量 PDF（交互稿演示）");
        } else {
          showToast("已生成高分 PNG（交互稿演示）");
        }
        closeModal();
      });

      foot.appendChild(cancelBtn);
      foot.appendChild(exportBtn);
      dom.modal.appendChild(foot);

      dom.modal.querySelector("#closeModalBtn")?.addEventListener("click", closeModal);
      dom.modalBackdrop.classList.remove("gone");
    }

    paint();
  }

  /* ───────── Mermaid / JSON Canvas 解析器与导入弹窗 ───────── */
  function parseMermaid(source) {
    const lines = source
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith("%%"));
    if (!lines.length) return { error: "请输入 Mermaid flowchart 语法" };

    let dir = "LR";
    const headerMatch = lines[0].match(/^(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)\b/i);
    if (headerMatch) {
      dir = headerMatch[1].toUpperCase();
      lines.shift();
    }

    const nodeMap = new Map();
    const edges = [];

    function upsertNode(raw) {
      const token = raw.trim();
      const m = token.match(/^([A-Za-z0-9_-]+)\s*(?:(\[)(.*?)\]|(\()(.*?)\)|(\{)(.*?)\})?$/);
      if (!m) return null;
      const id = m[1];
      let title = m[3] || m[5] || m[7] || id;
      let shape = "rect";
      if (m[4]) shape = "pill";
      if (m[6]) shape = "diamond";
      if (!nodeMap.has(id)) {
        nodeMap.set(id, { id, title, shape });
      } else if (m[3] || m[5] || m[7]) {
        const cur = nodeMap.get(id);
        cur.title = title;
        cur.shape = shape;
      }
      return id;
    }

    for (const line of lines) {
      const edgeMatch = line.match(/^(.+?)\s*--(?:>|->)\s*(?:\|([^|]+)\|)?\s*(.+)$/);
      if (edgeMatch) {
        const from = upsertNode(edgeMatch[1]);
        const to = upsertNode(edgeMatch[3]);
        if (from && to) {
          edges.push({ from, to, label: edgeMatch[2]?.trim() || "" });
        }
        continue;
      }
      upsertNode(line);
    }

    if (nodeMap.size === 0)
      return { error: "未识别到有效节点，请检查连线语法（如 A[标题] --> B[标题]）" };

    // 简单分层拓扑布局（BFS 层级）
    const inDeg = new Map([...nodeMap.keys()].map(id => [id, 0]));
    const adj = new Map([...nodeMap.keys()].map(id => [id, []]));
    for (const e of edges) {
      adj.get(e.from)?.push(e.to);
      inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
    }
    const layers = new Map();
    const queue = [...nodeMap.keys()].filter(id => (inDeg.get(id) || 0) === 0);
    if (!queue.length) queue.push([...nodeMap.keys()][0]);
    queue.forEach(id => layers.set(id, 0));

    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      const lu = layers.get(u) || 0;
      for (const v of adj.get(u) || []) {
        if (!layers.has(v)) {
          layers.set(v, lu + 1);
          queue.push(v);
        }
      }
    }
    for (const id of nodeMap.keys()) {
      if (!layers.has(id)) layers.set(id, 0);
    }

    const byLayer = new Map();
    for (const [id, layer] of layers.entries()) {
      if (!byLayer.has(layer)) byLayer.set(layer, []);
      byLayer.get(layer).push(id);
    }

    const vertical = dir === "TD" || dir === "TB" || dir === "BT";
    const palOrder = ["sand", "sage", "sky", "plum", "rose"];
    const nodes = [];
    for (const [layer, ids] of byLayer.entries()) {
      ids.forEach((id, idx) => {
        const meta = nodeMap.get(id);
        const x = vertical ? 140 + idx * 210 : 110 + layer * 226;
        const y = vertical ? 110 + layer * 136 : 130 + idx * 124;
        nodes.push({
          id,
          type: "shape",
          shape: meta.shape,
          x,
          y,
          w: 168,
          h: 72,
          tag: meta.shape === "diamond" ? "判断" : "Mermaid 导入",
          title: meta.title,
          palette: palOrder[layer % palOrder.length],
          fillMode: "soft",
          strokeWidth: 2,
          sketch: false,
        });
      });
    }

    const arrows = edges.map((e, i) => ({
      id: `imp_a_${i}`,
      from: e.from,
      to: e.to,
      fromSide: vertical ? "bottom" : "right",
      toSide: vertical ? "top" : "left",
      label: e.label || undefined,
      waypoints: null,
    }));

    return { nodes, arrows };
  }

  function parseJsonCanvasText(source) {
    try {
      const parsed = JSON.parse(source);
      if (!parsed || !Array.isArray(parsed.nodes)) {
        return { error: "JSON Canvas 需包含 nodes 数组" };
      }
      const palByColor = { 1: "rose", 2: "ink", 3: "sand", 4: "sage", 5: "sky", 6: "plum" };
      const nodes = parsed.nodes.map((n, idx) => ({
        id: String(n.id || `jc_${idx}`),
        type: "shape",
        shape: "rect",
        x: Number(n.x) || 120 + idx * 190,
        y: Number(n.y) || 160,
        w: Math.max(120, Number(n.width) || 168),
        h: Math.max(64, Number(n.height) || 74),
        tag: "JSON Canvas",
        title: String(n.text || n.file || n.id || "节点")
          .replace(/\*\*/g, "")
          .split("\n")[0],
        palette: palByColor[String(n.color)] || "sky",
        fillMode: "soft",
        strokeWidth: 2,
        sketch: false,
      }));
      const arrows = Array.isArray(parsed.edges)
        ? parsed.edges.map((e, idx) => ({
            id: String(e.id || `jce_${idx}`),
            from: String(e.fromNode),
            to: String(e.toNode),
            fromSide: e.fromSide || "right",
            toSide: e.toSide || "left",
            label: e.label || undefined,
            waypoints: null,
          }))
        : [];
      return { nodes, arrows };
    } catch (err) {
      return { error: `JSON 解析失败：${err.message}` };
    }
  }

  function renderMiniPreviewSvg(parsed) {
    if (parsed.error) {
      return `<div style="margin:auto;color:var(--accent-text);font-size:12.5px;text-align:center;padding:12px">${escapeXml(parsed.error)}</div>`;
    }
    const { nodes, arrows } = parsed;
    const byId = new Map(nodes.map(n => [n.id, n]));
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    nodes.forEach(n => {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    });
    const pad = 28;
    const vx = minX - pad;
    const vy = minY - pad;
    const vw = Math.max(200, maxX - minX + pad * 2);
    const vh = Math.max(120, maxY - minY + pad * 2);

    const lines = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" style="width:100%;height:190px">`,
    ];
    for (const a of arrows) {
      const f = byId.get(a.from);
      const t = byId.get(a.to);
      if (!f || !t) continue;
      const x1 = f.x + f.w / 2;
      const y1 = f.y + f.h / 2;
      const x2 = t.x + t.w / 2;
      const y2 = t.y + t.h / 2;
      lines.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--ink-3)" stroke-width="2"/>`
      );
    }
    for (const n of nodes) {
      const pal = PALETTES.find(p => p.id === n.palette) || PALETTES[0];
      lines.push(
        `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="10" fill="var(${pal.fillVar})" stroke="var(${pal.strokeVar})" stroke-width="2"/>`,
        `<text x="${n.x + n.w / 2}" y="${n.y + n.h / 2}" text-anchor="middle" dominant-baseline="central" font-size="12" font-weight="600" fill="var(--ink-1)">${escapeXml(n.title.slice(0, 14))}</text>`
      );
    }
    lines.push("</svg>");
    return lines.join("");
  }

  function openImportModal() {
    let sourceKind = "mermaid";
    let text = MERMAID_PRESETS.flow;

    function paint() {
      const parsed = sourceKind === "mermaid" ? parseMermaid(text) : parseJsonCanvasText(text);
      dom.modal.innerHTML = "";

      const head = document.createElement("div");
      head.className = "modal-head";
      head.innerHTML = `
        <div>
          <h2>导入 Mermaid / JSON Canvas</h2>
          <div class="modal-sub">解析为原生可编辑图形与正交连线，导入后支持继续连画、改色与调整拐点</div>
        </div>
        <button class="cbtn" type="button" id="closeImportBtn">关闭</button>
      `;
      dom.modal.appendChild(head);

      const body = document.createElement("div");
      body.className = "modal-body";

      const seg = document.createElement("div");
      seg.className = "seg";
      [
        ["mermaid", "Mermaid 流程图"],
        ["canvas", "JSON Canvas (.canvas)"],
      ].forEach(([k, label]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.setAttribute("aria-pressed", String(sourceKind === k));
        b.addEventListener("click", () => {
          sourceKind = k;
          text = k === "mermaid" ? MERMAID_PRESETS.flow : buildJsonCanvas();
          paint();
        });
        seg.appendChild(b);
      });
      body.appendChild(seg);

      if (sourceKind === "mermaid") {
        const chips = document.createElement("div");
        chips.className = "preset-chips";
        [
          ["flow", "示例：阅读到卡片流"],
          ["reading", "示例：《思考，快与慢》"],
        ].forEach(([k, label]) => {
          const c = document.createElement("button");
          c.type = "button";
          c.className = "chip";
          c.textContent = label;
          c.addEventListener("click", () => {
            text = MERMAID_PRESETS[k];
            paint();
          });
          chips.appendChild(c);
        });
        body.appendChild(chips);
      }

      const cols = document.createElement("div");
      cols.className = "modal-cols";

      const area = document.createElement("textarea");
      area.className = "code-area";
      area.value = text;
      area.spellcheck = false;
      area.addEventListener("input", () => {
        text = area.value;
        const latest = sourceKind === "mermaid" ? parseMermaid(text) : parseJsonCanvasText(text);
        preview.innerHTML = `<div class="pop-label"><span>实时布局预览</span><span>${
          latest.error ? "语法待修正" : `${latest.nodes.length} 节点 · ${latest.arrows.length} 连线`
        }</span></div>${renderMiniPreviewSvg(latest)}`;
        importBtn.disabled = Boolean(latest.error);
      });
      cols.appendChild(area);

      const preview = document.createElement("div");
      preview.className = "preview-box";
      preview.innerHTML = `<div class="pop-label"><span>实时布局预览</span><span>${
        parsed.error ? "语法待修正" : `${parsed.nodes.length} 节点 · ${parsed.arrows.length} 连线`
      }</span></div>${renderMiniPreviewSvg(parsed)}`;
      cols.appendChild(preview);

      body.appendChild(cols);
      dom.modal.appendChild(body);

      const foot = document.createElement("div");
      foot.className = "modal-foot";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "cbtn";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", closeModal);

      const importBtn = document.createElement("button");
      importBtn.type = "button";
      importBtn.className = "cbtn primary";
      importBtn.textContent = "落板插入（原生可编辑）";
      importBtn.disabled = Boolean(parsed.error);
      importBtn.addEventListener("click", () => {
        const latest = sourceKind === "mermaid" ? parseMermaid(text) : parseJsonCanvasText(text);
        if (latest.error) return;
        pushUndo();
        const idMap = new Map();
        const insertedIds = [];
        for (const n of latest.nodes) {
          const nid = nextId("imp");
          idMap.set(n.id, nid);
          insertedIds.push(nid);
          state.nodes.push({ ...n, id: nid });
        }
        for (const a of latest.arrows) {
          const f = idMap.get(a.from);
          const t = idMap.get(a.to);
          if (!f || !t) continue;
          state.arrows.push({ ...a, id: nextId("impa"), from: f, to: t });
        }
        state.selectedIds = insertedIds;
        state.tool = "select";
        closeModal();
        render();
        showToast(`已导入 ${insertedIds.length} 个原生节点，可直接拖拽或批量改色`);
      });

      foot.appendChild(cancelBtn);
      foot.appendChild(importBtn);
      dom.modal.appendChild(foot);

      dom.modal.querySelector("#closeImportBtn")?.addEventListener("click", closeModal);
      dom.modalBackdrop.classList.remove("gone");
    }

    paint();
  }

  global.RouteAIO = {
    openExportModal,
    openImportModal,
  };

  // 初始化默认进入场景 1
  app.loadScene(0);
})(window);
