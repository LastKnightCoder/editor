/* 路线 A 交互设计稿：状态容器、几何计算、SVG/DOM 画布与浮动 Chrome 渲染 */
(function (global) {
  const { PALETTES, makeScenes } = global.RouteAData;
  const SVG_NS = "http://www.w3.org/2000/svg";

  const dom = {
    scenes: document.getElementById("scenes"),
    brief: document.getElementById("brief"),
    sheet: document.getElementById("sheet"),
    stage: document.getElementById("stage"),
    canvasSvg: document.getElementById("canvasSvg"),
    world: document.getElementById("world"),
    overlaySvg: document.getElementById("overlaySvg"),
    overlayDom: document.getElementById("overlayDom"),
    bar: document.getElementById("bar"),
    attr: document.getElementById("attr"),
    pop: document.getElementById("pop"),
    status: document.getElementById("status"),
    toast: document.getElementById("toast"),
    undoBtn: document.getElementById("undoBtn"),
    resetBtn: document.getElementById("resetBtn"),
    themeToggle: document.getElementById("themeToggle"),
    modalBackdrop: document.getElementById("modalBackdrop"),
    modal: document.getElementById("modal"),
  };

  let idSeq = 100;
  const nextId = prefix => `${prefix}_${++idSeq}`;
  const clone = value => JSON.parse(JSON.stringify(value));

  const state = {
    scenes: makeScenes(),
    sceneIndex: 0,
    nodes: [],
    arrows: [],
    strokes: [],
    selectedIds: [],
    editingNodeId: null,
    tool: "select", // select | pen | eraser
    eraserMode: "stroke", // stroke | segment
    eraserRadius: 18,
    penColor: "#a05236",
    penWidth: 4,
    activePopover: null, // style | arrange | eraser | null
    cropping: null, // { nodeId, originNode, draftCrop, aspect }
    marquee: null, // { x, y, w, h }
    flowDraft: null, // { fromId, side, x1, y1, x2, y2 }
    eraserCursor: null, // { x, y }
    eraserHighlightIds: new Set(),
    guides: [], // [{ type: 'v'|'h', pos }]
    liveSizeText: null,
    undoStack: [],
    theme: "paper",
  };

  let toastTimer = 0;

  function showToast(text) {
    dom.toast.textContent = text;
    dom.toast.classList.remove("gone");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => dom.toast.classList.add("gone"), 2200);
  }

  function pushUndo() {
    state.undoStack.push({
      nodes: clone(state.nodes),
      arrows: clone(state.arrows),
      strokes: clone(state.strokes),
      selectedIds: [...state.selectedIds],
    });
    if (state.undoStack.length > 40) state.undoStack.shift();
  }

  function undo() {
    if (!state.undoStack.length) return;
    const prev = state.undoStack.pop();
    state.nodes = prev.nodes;
    state.arrows = prev.arrows;
    state.strokes = prev.strokes;
    state.selectedIds = prev.selectedIds;
    state.cropping = null;
    state.editingNodeId = null;
    state.activePopover = null;
    render();
    showToast("已撤销上一步操作");
  }

  function loadScene(index) {
    state.scenes = makeScenes();
    state.sceneIndex = index;
    const sc = state.scenes[index];
    state.nodes = clone(sc.nodes);
    state.arrows = clone(sc.arrows);
    state.strokes = clone(sc.strokes);
    state.selectedIds = [...sc.selectedIds];
    state.tool = sc.tool;
    state.editingNodeId = null;
    state.cropping = null;
    state.activePopover = null;
    state.marquee = null;
    state.flowDraft = null;
    state.eraserHighlightIds = new Set();
    state.guides = [];
    state.liveSizeText = null;
    state.undoStack = [];
    closeModal();
    render();
  }

  function getNode(id) {
    return state.nodes.find(n => n.id === id) || null;
  }

  function getArrow(id) {
    return state.arrows.find(a => a.id === id) || null;
  }

  function getAnchorPoint(node, side) {
    if (side === "top") return { x: node.x + node.w / 2, y: node.y };
    if (side === "bottom") return { x: node.x + node.w / 2, y: node.y + node.h };
    if (side === "left") return { x: node.x, y: node.y + node.h / 2 };
    return { x: node.x + node.w, y: node.y + node.h / 2 };
  }

  function getArrowPoints(arrow) {
    const fromNode = getNode(arrow.from);
    const toNode = getNode(arrow.to);
    if (!fromNode || !toNode) return [];
    const start = getAnchorPoint(fromNode, arrow.fromSide || "right");
    const end = getAnchorPoint(toNode, arrow.toSide || "left");

    if (Array.isArray(arrow.waypoints) && arrow.waypoints.length >= 2) {
      return [start, ...arrow.waypoints, end];
    }

    // 默认自动正交路由
    const verticalStart = arrow.fromSide === "top" || arrow.fromSide === "bottom";
    if (verticalStart) {
      const midY = (start.y + end.y) / 2;
      return [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end];
    }
    const midX = (start.x + end.x) / 2;
    return [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end];
  }

  function pointsToPath(pts) {
    if (!pts.length) return "";
    return pts
      .map((p, i) => `${i === 0 ? "M" : "L"} ${Math.round(p.x)} ${Math.round(p.y)}`)
      .join(" ");
  }

  function getSelectedNodes() {
    return state.selectedIds.map(getNode).filter(Boolean);
  }

  function getSelectedArrows() {
    return state.selectedIds.map(getArrow).filter(Boolean);
  }

  function getSelectionBounds(nodes) {
    if (!nodes.length) return null;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  function resolvePaletteStyle(node) {
    const pal = PALETTES.find(p => p.id === node.palette) || PALETTES[0];
    const mode = node.fillMode || "soft";
    if (mode === "solid") {
      const bg = `var(${pal.strokeVar})`;
      return {
        background: bg,
        borderColor: "transparent",
        color: pal.id === "ink" ? "var(--ink-inverse)" : "#fffdf9",
      };
    }
    if (mode === "outline") {
      return {
        background: "transparent",
        borderColor: `var(${pal.strokeVar})`,
        color: "var(--ink-1)",
      };
    }
    return {
      background: `var(${pal.fillVar})`,
      borderColor: `var(${pal.strokeVar})`,
      color: "var(--ink-1)",
    };
  }

  function commonValue(items, getter) {
    if (!items.length) return undefined;
    const first = getter(items[0]);
    return items.every(item => getter(item) === first) ? first : "MIXED";
  }

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    }
    return el;
  }

  function renderHeader() {
    dom.scenes.innerHTML = "";
    state.scenes.forEach((sc, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = sc.title;
      btn.setAttribute("aria-pressed", String(idx === state.sceneIndex));
      btn.addEventListener("click", () => loadScene(idx));
      dom.scenes.appendChild(btn);
    });
    dom.brief.innerHTML = state.scenes[state.sceneIndex].brief;
    dom.undoBtn.disabled = state.undoStack.length === 0;
    dom.themeToggle.textContent = state.theme === "cocoa" ? "浅色" : "深色";
  }

  function renderToolbar() {
    const sc = state.scenes[state.sceneIndex];
    dom.bar.innerHTML = "";

    const addBtn = (label, active, onClick, opts = {}) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `cbtn${opts.primary ? " primary" : ""}`;
      btn.setAttribute("aria-pressed", String(Boolean(active)));
      btn.innerHTML = label;
      btn.addEventListener("click", e => {
        e.stopPropagation();
        onClick();
      });
      dom.bar.appendChild(btn);
    };

    const addGap = () => {
      const g = document.createElement("span");
      g.className = "cgap";
      dom.bar.appendChild(g);
    };

    addBtn("选择 <kbd>V</kbd>", state.tool === "select", () => {
      state.tool = "select";
      state.activePopover = null;
      render();
    });
    addBtn("画笔 <kbd>P</kbd>", state.tool === "pen", () => {
      state.tool = "pen";
      state.selectedIds = [];
      state.cropping = null;
      state.activePopover = null;
      render();
    });
    addBtn(
      `橡皮擦 <kbd>E</kbd>${state.tool === "eraser" ? ` · ${state.eraserMode === "stroke" ? "整笔" : "分段"}` : ""}`,
      state.tool === "eraser",
      () => {
        if (state.tool === "eraser") {
          state.activePopover = state.activePopover === "eraser" ? null : "eraser";
        } else {
          state.tool = "eraser";
          state.selectedIds = [];
          state.cropping = null;
          state.activePopover = "eraser";
        }
        render();
      }
    );

    addGap();

    addBtn(
      "导入 Mermaid / Canvas",
      false,
      () => {
        global.RouteAIO?.openImportModal();
      },
      { primary: sc.id === "io" }
    );

    addBtn("导出 PNG / SVG / PDF / Canvas", false, () => {
      global.RouteAIO?.openExportModal();
    });

    dom.stage.classList.toggle("mode-pen", state.tool === "pen");
    dom.stage.classList.toggle("mode-eraser", state.tool === "eraser");
  }

  function renderCanvasSvg() {
    dom.canvasSvg.innerHTML = "";
    const defs = svgEl("defs");

    const makeMarker = (id, color) => {
      const m = svgEl("marker", {
        id,
        viewBox: "0 0 10 10",
        refX: 8.5,
        refY: 5,
        markerWidth: 7,
        markerHeight: 7,
        orient: "auto-start-reverse",
      });
      m.appendChild(svgEl("path", { d: "M 0 1.5 L 9 5 L 0 8.5 z", fill: color }));
      return m;
    };
    defs.appendChild(makeMarker("arrow-head", "var(--ink-2)"));
    defs.appendChild(makeMarker("arrow-head-accent", "var(--accent)"));
    dom.canvasSvg.appendChild(defs);

    // 1. 连线
    for (const arrow of state.arrows) {
      const pts = getArrowPoints(arrow);
      if (pts.length < 2) continue;
      const d = pointsToPath(pts);
      const isSelected = state.selectedIds.includes(arrow.id);
      const g = svgEl("g", { "data-arrow-id": arrow.id, style: "cursor:pointer" });

      // 宽命中区
      g.appendChild(
        svgEl("path", {
          d,
          fill: "none",
          stroke: "transparent",
          "stroke-width": 16,
          "pointer-events": "stroke",
        })
      );

      g.appendChild(
        svgEl("path", {
          d,
          fill: "none",
          stroke: isSelected ? "var(--accent)" : "var(--ink-2)",
          "stroke-width": isSelected ? 2.5 : 2,
          "stroke-linejoin": "round",
          "stroke-linecap": "round",
          "marker-end": isSelected ? "url(#arrow-head-accent)" : "url(#arrow-head)",
          "pointer-events": "none",
        })
      );

      if (arrow.label) {
        const midIdx = Math.floor(pts.length / 2);
        const pA = pts[midIdx - 1];
        const pB = pts[midIdx];
        const lx = (pA.x + pB.x) / 2;
        const ly = (pA.y + pB.y) / 2 - 10;
        const bg = svgEl("rect", {
          x: lx - 20,
          y: ly - 10,
          width: 40,
          height: 18,
          rx: 5,
          fill: "var(--canvas)",
          stroke: "var(--line-1)",
          "stroke-width": 1,
        });
        const tx = svgEl("text", {
          x: lx,
          y: ly + 3,
          "text-anchor": "middle",
          "font-size": 11,
          fill: "var(--ink-2)",
        });
        tx.textContent = arrow.label;
        g.appendChild(bg);
        g.appendChild(tx);
      }

      dom.canvasSvg.appendChild(g);
    }

    // 2. 快捷流式拖拽中的预览连线
    if (state.flowDraft) {
      const { x1, y1, x2, y2 } = state.flowDraft;
      const midX = (x1 + x2) / 2;
      const d = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
      dom.canvasSvg.appendChild(
        svgEl("path", {
          d,
          fill: "none",
          stroke: "var(--accent)",
          "stroke-width": 2,
          "stroke-dasharray": "5 4",
          "marker-end": "url(#arrow-head-accent)",
        })
      );
      dom.canvasSvg.appendChild(
        svgEl("rect", {
          x: x2 - 76,
          y: y2 - 34,
          width: 152,
          height: 68,
          rx: 10,
          fill: "var(--accent-soft)",
          stroke: "var(--accent)",
          "stroke-width": 1.5,
          "stroke-dasharray": "4 3",
        })
      );
    }

    // 3. 手写笔迹
    for (const stroke of state.strokes) {
      if (!stroke.points.length) continue;
      const d = stroke.points
        .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(" ");
      const highlighted = state.eraserHighlightIds.has(stroke.id);
      dom.canvasSvg.appendChild(
        svgEl("path", {
          d,
          fill: "none",
          stroke: highlighted ? "var(--guide)" : stroke.color,
          "stroke-width": stroke.width,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          opacity: highlighted ? 0.35 : 0.92,
          "pointer-events": "none",
        })
      );
    }
  }

  function renderWorldNodes() {
    dom.world.innerHTML = "";
    for (const node of state.nodes) {
      if (node.type === "image") {
        const isCropping = state.cropping && state.cropping.nodeId === node.id;
        const wrap = document.createElement("div");
        wrap.className = "img-node";
        wrap.dataset.nodeId = node.id;
        wrap.style.left = `${node.x}px`;
        wrap.style.top = `${node.y}px`;
        wrap.style.width = `${node.w}px`;
        wrap.style.height = `${node.h}px`;

        const frame = document.createElement("div");
        frame.className = "img-frame";

        const crop = isCropping ? { x: 0, y: 0, w: 1, h: 1 } : node.crop;
        const img = document.createElement("img");
        img.src = node.src;
        img.alt = node.caption || "白板图片";
        img.draggable = false;
        img.style.position = "absolute";
        img.style.width = `${(1 / crop.w) * 100}%`;
        img.style.height = `${(1 / crop.h) * 100}%`;
        img.style.left = `${(-crop.x / crop.w) * 100}%`;
        img.style.top = `${(-crop.y / crop.h) * 100}%`;
        img.style.maxWidth = "none";
        img.style.pointerEvents = "none";
        frame.appendChild(img);
        wrap.appendChild(frame);

        if (node.caption && !isCropping) {
          const cap = document.createElement("div");
          cap.className = "img-caption";
          const isCropped =
            node.crop.x > 0.005 ||
            node.crop.y > 0.005 ||
            node.crop.w < 0.995 ||
            node.crop.h < 0.995;
          cap.textContent = isCropped ? `${node.caption} · 已无损裁剪（原图保留）` : node.caption;
          wrap.appendChild(cap);
        }

        dom.world.appendChild(wrap);
        continue;
      }

      const el = document.createElement("div");
      const st = resolvePaletteStyle(node);
      el.className = `node shape-${node.shape || "rect"}${node.sketch ? " sketch" : ""}${state.editingNodeId === node.id ? " editing" : ""}`;
      el.dataset.nodeId = node.id;
      el.style.left = `${node.x}px`;
      el.style.top = `${node.y}px`;
      el.style.width = `${node.w}px`;
      el.style.height = `${node.h}px`;
      el.style.background = st.background;
      el.style.borderColor = st.borderColor;
      el.style.borderWidth = `${node.strokeWidth || 2}px`;
      el.style.color = st.color;

      if (node.tag) {
        const tag = document.createElement("div");
        tag.className = "node-tag";
        if (node.fillMode === "solid") tag.style.color = "rgba(255,253,249,0.75)";
        tag.textContent = node.tag;
        el.appendChild(tag);
      }

      const title = document.createElement("div");
      title.className = "node-title";
      title.textContent = node.title;
      if (state.editingNodeId === node.id) {
        title.contentEditable = "true";
        title.addEventListener("pointerdown", e => e.stopPropagation());
        title.addEventListener("keydown", e => {
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            node.title = title.textContent.trim() || "未命名概念";
            state.editingNodeId = null;
            render();
          }
          e.stopPropagation();
        });
        title.addEventListener("blur", () => {
          node.title = title.textContent.trim() || "未命名概念";
          state.editingNodeId = null;
          render();
        });
        requestAnimationFrame(() => {
          title.focus();
          const range = document.createRange();
          range.selectNodeContents(title);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        });
      }
      el.appendChild(title);

      if (node.sub) {
        const sub = document.createElement("div");
        sub.className = "node-sub";
        if (node.fillMode === "solid") sub.style.color = "rgba(255,253,249,0.85)";
        sub.textContent = node.sub;
        el.appendChild(sub);
      }

      dom.world.appendChild(el);
    }
  }

  function renderOverlay() {
    dom.overlaySvg.innerHTML = "";
    dom.overlayDom.innerHTML = "";

    // 对齐参考线
    for (const g of state.guides) {
      if (g.type === "v") {
        dom.overlaySvg.appendChild(
          svgEl("line", {
            x1: g.pos,
            y1: 0,
            x2: g.pos,
            y2: 2000,
            stroke: "var(--guide)",
            "stroke-width": 1,
            "stroke-dasharray": "4 3",
          })
        );
      } else {
        dom.overlaySvg.appendChild(
          svgEl("line", {
            x1: 0,
            y1: g.pos,
            x2: 2000,
            y2: g.pos,
            stroke: "var(--guide)",
            "stroke-width": 1,
            "stroke-dasharray": "4 3",
          })
        );
      }
    }

    // 橡皮擦光标圈
    if (state.tool === "eraser" && state.eraserCursor) {
      const ring = document.createElement("div");
      ring.className = "eraser-cursor";
      ring.style.left = `${state.eraserCursor.x}px`;
      ring.style.top = `${state.eraserCursor.y}px`;
      ring.style.width = `${state.eraserRadius * 2}px`;
      ring.style.height = `${state.eraserRadius * 2}px`;
      dom.overlayDom.appendChild(ring);
    }

    // 框选框
    if (state.marquee) {
      const m = document.createElement("div");
      m.className = "marquee";
      m.style.left = `${state.marquee.x}px`;
      m.style.top = `${state.marquee.y}px`;
      m.style.width = `${state.marquee.w}px`;
      m.style.height = `${state.marquee.h}px`;
      dom.overlayDom.appendChild(m);
    }

    // 非破坏性图片裁剪遮罩与 8 手柄
    if (state.cropping) {
      const node = getNode(state.cropping.nodeId);
      if (node) {
        const dc = state.cropping.draftCrop;
        const cx = node.x + dc.x * node.w;
        const cy = node.y + dc.y * node.h;
        const cw = dc.w * node.w;
        const ch = dc.h * node.h;

        // 暗角遮罩（evenodd 挖空裁剪区）
        const outer = `M ${node.x} ${node.y} H ${node.x + node.w} V ${node.y + node.h} H ${node.x} Z`;
        const inner = `M ${cx} ${cy} H ${cx + cw} V ${cy + ch} H ${cx} Z`;
        dom.overlaySvg.appendChild(svgEl("path", { d: `${outer} ${inner}`, class: "crop-dim" }));

        // 三分线与白框
        for (const t of [1 / 3, 2 / 3]) {
          dom.overlaySvg.appendChild(
            svgEl("line", {
              x1: cx + cw * t,
              y1: cy,
              x2: cx + cw * t,
              y2: cy + ch,
              class: "crop-grid",
            })
          );
          dom.overlaySvg.appendChild(
            svgEl("line", {
              x1: cx,
              y1: cy + ch * t,
              x2: cx + cw,
              y2: cy + ch * t,
              class: "crop-grid",
            })
          );
        }
        dom.overlaySvg.appendChild(
          svgEl("rect", { x: cx, y: cy, width: cw, height: ch, class: "crop-rect" })
        );

        const handles = [
          ["nw", cx, cy, "nwse-resize"],
          ["n", cx + cw / 2, cy, "ns-resize"],
          ["ne", cx + cw, cy, "nesw-resize"],
          ["e", cx + cw, cy + ch / 2, "ew-resize"],
          ["se", cx + cw, cy + ch, "nwse-resize"],
          ["s", cx + cw / 2, cy + ch, "ns-resize"],
          ["sw", cx, cy + ch, "nesw-resize"],
          ["w", cx, cy + ch / 2, "ew-resize"],
        ];
        for (const [pos, hx, hy, cursor] of handles) {
          const h = document.createElement("div");
          h.className = "crop-handle";
          h.dataset.cropHandle = pos;
          h.style.left = `${hx}px`;
          h.style.top = `${hy}px`;
          h.style.cursor = cursor;
          dom.overlayDom.appendChild(h);
        }
      }
      return;
    }

    // 节点选中框（单选或多选联合包围盒）+ 8 缩放手柄 + 单选四向快捷创建点
    const selectedNodes = getSelectedNodes();
    if (selectedNodes.length > 0 && state.tool === "select") {
      const box = getSelectionBounds(selectedNodes);
      const selBox = document.createElement("div");
      selBox.className = "sel-box";
      selBox.style.left = `${box.x}px`;
      selBox.style.top = `${box.y}px`;
      selBox.style.width = `${box.w}px`;
      selBox.style.height = `${box.h}px`;

      if (state.liveSizeText) {
        const pill = document.createElement("div");
        pill.className = "sel-size-pill";
        pill.textContent = state.liveSizeText;
        selBox.appendChild(pill);
      }
      dom.overlayDom.appendChild(selBox);

      const handles = [
        ["nw", box.x, box.y, "nwse-resize"],
        ["n", box.x + box.w / 2, box.y, "ns-resize"],
        ["ne", box.x + box.w, box.y, "nesw-resize"],
        ["e", box.x + box.w, box.y + box.h / 2, "ew-resize"],
        ["se", box.x + box.w, box.y + box.h, "nwse-resize"],
        ["s", box.x + box.w / 2, box.y + box.h, "ns-resize"],
        ["sw", box.x, box.y + box.h, "nesw-resize"],
        ["w", box.x, box.y + box.h / 2, "ew-resize"],
      ];
      for (const [pos, hx, hy, cursor] of handles) {
        const h = document.createElement("div");
        h.className = "resize-handle";
        h.dataset.resizeHandle = pos;
        h.style.left = `${hx}px`;
        h.style.top = `${hy}px`;
        h.style.cursor = cursor;
        dom.overlayDom.appendChild(h);
      }

      // 单选形状时在四周外侧浮现四向快捷创建点（仅选中态可见）
      if (selectedNodes.length === 1 && selectedNodes[0].type === "shape" && !state.editingNodeId) {
        const n = selectedNodes[0];
        const gap = 26;
        const dirs = [
          ["top", n.x + n.w / 2, n.y - gap, "上方生长新节点 (⌘↑)"],
          ["right", n.x + n.w + gap, n.y + n.h / 2, "右侧生长新节点 (⌘→)"],
          ["bottom", n.x + n.w / 2, n.y + n.h + gap, "下方生长新节点 (⌘↓)"],
          ["left", n.x - gap, n.y + n.h / 2, "左侧生长新节点 (⌘←)"],
        ];
        for (const [dir, px, py, title] of dirs) {
          const plus = document.createElement("button");
          plus.type = "button";
          plus.className = "flow-plus";
          plus.dataset.flowDir = dir;
          plus.dataset.flowFrom = n.id;
          plus.title = title;
          plus.textContent = "+";
          plus.style.left = `${px}px`;
          plus.style.top = `${py}px`;
          dom.overlayDom.appendChild(plus);
        }
      }
    }

    // 选中正交折线箭头：每个中段显示中点拖动柄
    const selectedArrows = getSelectedArrows();
    if (selectedArrows.length === 1 && state.tool === "select") {
      const arrow = selectedArrows[0];
      const pts = getArrowPoints(arrow);
      for (let i = 1; i < pts.length - 2; i++) {
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const isVertical = Math.abs(p1.x - p2.x) < 1;
        const isHorizontal = Math.abs(p1.y - p2.y) < 1;
        if (!isVertical && !isHorizontal) continue;
        if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 18) continue;

        const h = document.createElement("div");
        h.className = `wp-handle ${isVertical ? "ew" : "ns"}`;
        h.dataset.arrowId = arrow.id;
        h.dataset.segIndex = String(i);
        h.dataset.segAxis = isVertical ? "x" : "y";
        h.title = "拖动调整折线段位置 · 双击还原自动路由";
        h.style.left = `${(p1.x + p2.x) / 2}px`;
        h.style.top = `${(p1.y + p2.y) / 2}px`;
        dom.overlayDom.appendChild(h);
      }
    }
  }

  function positionFloating(el, anchorX, anchorY, opts = {}) {
    const { topGap = 14, bottomAnchorY = null, bottomGap = topGap } = opts;
    const rect = dom.sheet.getBoundingClientRect();
    el.classList.remove("gone");
    const w = el.offsetWidth || 260;
    const h = el.offsetHeight || 38;
    const left = Math.max(12, Math.min(rect.width - w - 12, anchorX - w / 2));
    const aboveTop = anchorY - h - topGap;
    let top = aboveTop;
    // 上方空间会与顶部主工具条冲突时，自动翻到元素下方（同样避开底部 + 按钮）
    if (aboveTop < 58 && bottomAnchorY !== null) {
      const belowTop = bottomAnchorY + bottomGap;
      top = belowTop + h <= rect.height - 12 ? belowTop : Math.max(58, aboveTop);
    } else {
      top = Math.max(58, aboveTop);
    }
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  function renderAttrAndPopover() {
    dom.attr.innerHTML = "";
    dom.pop.innerHTML = "";
    dom.pop.classList.add("gone");

    const addAttrBtn = (html, onClick, opts = {}) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `cbtn${opts.primary ? " primary" : ""}`;
      if (opts.active) btn.setAttribute("aria-pressed", "true");
      if (opts.disabled) btn.disabled = true;
      btn.innerHTML = html;
      btn.addEventListener("click", e => {
        e.stopPropagation();
        onClick();
      });
      dom.attr.appendChild(btn);
    };

    const addGap = () => {
      const g = document.createElement("span");
      g.className = "cgap";
      dom.attr.appendChild(g);
    };

    // A. 图片裁剪模式专属浮动条
    if (state.cropping) {
      const node = getNode(state.cropping.nodeId);
      if (!node) {
        dom.attr.classList.add("gone");
        return;
      }
      const ratios = [
        ["free", "自由"],
        ["1:1", "1:1"],
        ["16:9", "16:9"],
        ["4:3", "4:3"],
      ];
      for (const [key, label] of ratios) {
        addAttrBtn(label, () => global.RouteAInteractions?.setCropAspect(key), {
          active: state.cropping.aspect === key,
        });
      }
      addGap();
      addAttrBtn("恢复原图", () => global.RouteAInteractions?.resetCropDraft());
      addAttrBtn("取消", () => global.RouteAInteractions?.cancelCrop());
      addAttrBtn("完成裁剪", () => global.RouteAInteractions?.confirmCrop(), { primary: true });
      positionFloating(dom.attr, node.x + node.w / 2, node.y);
      return;
    }

    // B. 橡皮擦配置弹层（工具栏下方）
    if (state.tool === "eraser" && state.activePopover === "eraser") {
      dom.attr.classList.add("gone");
      renderEraserPopover();
      return;
    }

    const selectedNodes = getSelectedNodes();
    const selectedArrows = getSelectedArrows();

    // C. 单选图片属性条
    if (selectedNodes.length === 1 && selectedNodes[0].type === "image") {
      const img = selectedNodes[0];
      const isCropped =
        img.crop.x > 0.005 || img.crop.y > 0.005 || img.crop.w < 0.995 || img.crop.h < 0.995;
      addAttrBtn("裁剪图片", () => global.RouteAInteractions?.enterCropMode(img.id), {
        primary: true,
      });
      if (isCropped) {
        addAttrBtn("恢复原图", () => {
          pushUndo();
          // 按原图宽高比还原完整尺寸
          const fullW = img.w / img.crop.w;
          const fullH = img.h / img.crop.h;
          img.x = img.x - img.crop.x * fullW;
          img.y = img.y - img.crop.y * fullH;
          img.w = fullW;
          img.h = fullH;
          img.crop = { x: 0, y: 0, w: 1, h: 1 };
          render();
          showToast("已恢复完整原图");
        });
      }
      positionFloating(dom.attr, img.x + img.w / 2, img.y);
      return;
    }

    // D. 单选正交折线属性条
    if (selectedArrows.length === 1) {
      const arrow = selectedArrows[0];
      const hasManual = Array.isArray(arrow.waypoints) && arrow.waypoints.length > 0;
      addAttrBtn(hasManual ? "已手动调整拐点" : "自动正交路由", () => {}, { disabled: true });
      if (hasManual) {
        addGap();
        addAttrBtn(
          "重置自动路由",
          () => {
            pushUndo();
            arrow.waypoints = null;
            render();
            showToast("已还原为自动避障路由");
          },
          { primary: true }
        );
      }
      const pts = getArrowPoints(arrow);
      const mid = pts[Math.floor(pts.length / 2)] || { x: 400, y: 200 };
      positionFloating(dom.attr, mid.x, mid.y - 16);
      return;
    }

    // E. 单选或多选形状：统一的属性浮动条（多选直接暴露批量样式 + 联合排列）
    const shapeNodes = selectedNodes.filter(n => n.type === "shape");
    if (shapeNodes.length > 0) {
      const box = getSelectionBounds(selectedNodes);
      const palVal = commonValue(shapeNodes, n => n.palette);
      const modeVal = commonValue(shapeNodes, n => n.fillMode);
      const strokeVal = commonValue(shapeNodes, n => n.strokeWidth);
      const sketchVal = commonValue(shapeNodes, n => Boolean(n.sketch));

      const palDef = PALETTES.find(p => p.id === palVal);
      const dotHtml =
        palVal === "MIXED"
          ? `<span class="mixed-badge" title="混合值">—</span>`
          : `<span class="swatch-dot" style="background:var(${palDef.fillVar});border-color:var(${palDef.strokeVar})"></span>`;

      const modeText =
        modeVal === "MIXED"
          ? "混合样式"
          : modeVal === "solid"
            ? "实心"
            : modeVal === "outline"
              ? "线框"
              : "浅底";

      addAttrBtn(
        `${dotHtml}<span>${shapeNodes.length > 1 ? `批量样式 (${shapeNodes.length})` : modeText}</span>`,
        () => {
          state.activePopover = state.activePopover === "style" ? null : "style";
          render();
        },
        { active: state.activePopover === "style" }
      );

      addAttrBtn(
        sketchVal === "MIXED" ? "笔触 —" : sketchVal ? "手绘" : "规整",
        () => {
          pushUndo();
          const nextSketch = sketchVal === true ? false : true;
          shapeNodes.forEach(n => (n.sketch = nextSketch));
          render();
          showToast(nextSketch ? "已批量切换为手绘笔触" : "已批量切换为规整笔触");
        },
        { active: sketchVal === true }
      );

      if (selectedNodes.length > 1) {
        addGap();
        addAttrBtn(
          "对齐与等距",
          () => {
            state.activePopover = state.activePopover === "arrange" ? null : "arrange";
            render();
          },
          { active: state.activePopover === "arrange" }
        );
      }

      const hasQuickFlow =
        selectedNodes.length === 1 && selectedNodes[0].type === "shape" && !state.editingNodeId;
      positionFloating(dom.attr, box.x + box.w / 2, box.y, {
        topGap: hasQuickFlow ? 48 : 14,
        bottomAnchorY: box.y + box.h,
        bottomGap: hasQuickFlow ? 48 : 14,
      });

      if (state.activePopover === "style") {
        renderStylePopover(shapeNodes, palVal, modeVal, strokeVal);
      } else if (state.activePopover === "arrange" && selectedNodes.length > 1) {
        renderArrangePopover(selectedNodes);
      }
      return;
    }

    dom.attr.classList.add("gone");
  }

  function renderStylePopover(shapeNodes, palVal, modeVal, strokeVal) {
    dom.pop.innerHTML = "";

    // 填充方式
    const fMode = document.createElement("div");
    fMode.className = "pop-field";
    fMode.innerHTML = `<div class="pop-label"><span>填充方式</span><span>${modeVal === "MIXED" ? "混合值" : ""}</span></div>`;
    const seg = document.createElement("div");
    seg.className = "seg";
    [
      ["soft", "浅底"],
      ["solid", "实心"],
      ["outline", "线框"],
    ].forEach(([m, label]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.setAttribute("aria-pressed", String(modeVal === m));
      b.addEventListener("click", e => {
        e.stopPropagation();
        pushUndo();
        shapeNodes.forEach(n => (n.fillMode = m));
        render();
      });
      seg.appendChild(b);
    });
    fMode.appendChild(seg);
    dom.pop.appendChild(fMode);

    // 色板
    const fPal = document.createElement("div");
    fPal.className = "pop-field";
    fPal.innerHTML = `<div class="pop-label"><span>主题色板</span><span>${palVal === "MIXED" ? "混合值" : ""}</span></div>`;
    const swatches = document.createElement("div");
    swatches.className = "swatches";
    PALETTES.forEach(pal => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "swatch";
      b.title = pal.label;
      b.style.background = `var(${pal.fillVar})`;
      b.style.borderColor = `var(${pal.strokeVar})`;
      b.setAttribute("aria-pressed", String(palVal === pal.id));
      b.addEventListener("click", e => {
        e.stopPropagation();
        pushUndo();
        shapeNodes.forEach(n => (n.palette = pal.id));
        render();
      });
      swatches.appendChild(b);
    });
    fPal.appendChild(swatches);
    dom.pop.appendChild(fPal);

    // 边框粗细
    const fStroke = document.createElement("div");
    fStroke.className = "pop-field";
    fStroke.innerHTML = `<div class="pop-label"><span>描边粗细</span><span>${strokeVal === "MIXED" ? "混合值" : `${strokeVal}px`}</span></div>`;
    const segS = document.createElement("div");
    segS.className = "seg";
    [
      [1, "细"],
      [2, "标准"],
      [4, "粗"],
    ].forEach(([w, label]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.setAttribute("aria-pressed", String(strokeVal === w));
      b.addEventListener("click", e => {
        e.stopPropagation();
        pushUndo();
        shapeNodes.forEach(n => (n.strokeWidth = w));
        render();
      });
      segS.appendChild(b);
    });
    fStroke.appendChild(segS);
    dom.pop.appendChild(fStroke);

    placePopoverBelowAttr();
  }

  function renderArrangePopover(nodes) {
    dom.pop.innerHTML = "";
    const f1 = document.createElement("div");
    f1.className = "pop-field";
    f1.innerHTML = `<div class="pop-label"><span>对齐</span><span>${nodes.length} 项</span></div>`;
    const g1 = document.createElement("div");
    g1.className = "grid-actions";
    const aligns = [
      ["左对齐", () => alignNodes(nodes, "left")],
      ["水平居中", () => alignNodes(nodes, "hcenter")],
      ["右对齐", () => alignNodes(nodes, "right")],
      ["顶对齐", () => alignNodes(nodes, "top")],
      ["垂直居中", () => alignNodes(nodes, "vcenter")],
      ["底对齐", () => alignNodes(nodes, "bottom")],
    ];
    for (const [label, fn] of aligns) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.addEventListener("click", e => {
        e.stopPropagation();
        fn();
      });
      g1.appendChild(b);
    }
    f1.appendChild(g1);
    dom.pop.appendChild(f1);

    const f2 = document.createElement("div");
    f2.className = "pop-field";
    f2.innerHTML = `<div class="pop-label"><span>等距分布与等尺寸</span></div>`;
    const g2 = document.createElement("div");
    g2.className = "grid-actions";
    const extras = [
      ["水平等距", () => distributeNodes(nodes, "h"), nodes.length < 3],
      ["垂直等距", () => distributeNodes(nodes, "v"), nodes.length < 3],
      ["等宽", () => matchNodeSize(nodes, "w"), false],
    ];
    for (const [label, fn, disabled] of extras) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.disabled = disabled;
      b.addEventListener("click", e => {
        e.stopPropagation();
        fn();
      });
      g2.appendChild(b);
    }
    f2.appendChild(g2);
    dom.pop.appendChild(f2);

    placePopoverBelowAttr();
  }

  function renderEraserPopover() {
    dom.pop.innerHTML = "";
    const f1 = document.createElement("div");
    f1.className = "pop-field";
    f1.innerHTML = `<div class="pop-label"><span>擦除模式</span><span>仅作用于手写笔迹</span></div>`;
    const seg = document.createElement("div");
    seg.className = "seg";
    [
      ["stroke", "整笔擦"],
      ["segment", "分段擦"],
    ].forEach(([mode, label]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.setAttribute("aria-pressed", String(state.eraserMode === mode));
      b.addEventListener("click", e => {
        e.stopPropagation();
        state.eraserMode = mode;
        render();
      });
      seg.appendChild(b);
    });
    f1.appendChild(seg);
    dom.pop.appendChild(f1);

    const f2 = document.createElement("div");
    f2.className = "pop-field";
    f2.innerHTML = `<div class="pop-label"><span>橡皮半径</span></div>`;
    const row = document.createElement("div");
    row.className = "slider-row";
    const range = document.createElement("input");
    range.type = "range";
    range.min = "8";
    range.max = "36";
    range.value = String(state.eraserRadius);
    const val = document.createElement("span");
    val.className = "slider-val";
    val.textContent = `${state.eraserRadius}px`;
    range.addEventListener("input", e => {
      e.stopPropagation();
      state.eraserRadius = Number(range.value);
      val.textContent = `${state.eraserRadius}px`;
    });
    row.appendChild(range);
    row.appendChild(val);
    f2.appendChild(row);
    dom.pop.appendChild(f2);

    dom.pop.classList.remove("gone");
    const barRect = dom.bar.getBoundingClientRect();
    const sheetRect = dom.sheet.getBoundingClientRect();
    dom.pop.style.left = `${barRect.left - sheetRect.left + barRect.width / 2 - 122}px`;
    dom.pop.style.top = `${barRect.bottom - sheetRect.top + 8}px`;
  }

  function placePopoverBelowAttr() {
    dom.pop.classList.remove("gone");
    const attrLeft = parseFloat(dom.attr.style.left) || 100;
    const attrTop = parseFloat(dom.attr.style.top) || 80;
    const attrH = dom.attr.offsetHeight || 38;
    const popH = dom.pop.offsetHeight || 220;
    const sheetRect = dom.sheet.getBoundingClientRect();
    const left = Math.max(12, Math.min(sheetRect.width - 256, attrLeft));
    const belowTop = attrTop + attrH + 8;
    const top =
      belowTop + popH <= sheetRect.height - 12 ? belowTop : Math.max(58, attrTop - popH - 8);
    dom.pop.style.left = `${left}px`;
    dom.pop.style.top = `${top}px`;
  }

  function alignNodes(nodes, kind) {
    pushUndo();
    const box = getSelectionBounds(nodes);
    for (const n of nodes) {
      if (kind === "left") n.x = box.x;
      if (kind === "right") n.x = box.x + box.w - n.w;
      if (kind === "hcenter") n.x = box.x + (box.w - n.w) / 2;
      if (kind === "top") n.y = box.y;
      if (kind === "bottom") n.y = box.y + box.h - n.h;
      if (kind === "vcenter") n.y = box.y + (box.h - n.h) / 2;
    }
    render();
  }

  function distributeNodes(nodes, axis) {
    if (nodes.length < 3) return;
    pushUndo();
    const sorted = [...nodes].sort((a, b) => (axis === "h" ? a.x - b.x : a.y - b.y));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const total = sorted.reduce((s, n) => s + (axis === "h" ? n.w : n.h), 0);
    const span = axis === "h" ? last.x + last.w - first.x : last.y + last.h - first.y;
    const gap = (span - total) / (sorted.length - 1);
    let cursor = axis === "h" ? first.x + first.w : first.y + first.h;
    for (let i = 1; i < sorted.length - 1; i++) {
      if (axis === "h") {
        sorted[i].x = cursor + gap;
        cursor = sorted[i].x + sorted[i].w;
      } else {
        sorted[i].y = cursor + gap;
        cursor = sorted[i].y + sorted[i].h;
      }
    }
    render();
    showToast(axis === "h" ? "已完成水平等距分布" : "已完成垂直等距分布");
  }

  function matchNodeSize(nodes, dim) {
    if (nodes.length < 2) return;
    pushUndo();
    const target = nodes[0][dim];
    for (let i = 1; i < nodes.length; i++) nodes[i][dim] = target;
    render();
    showToast("已批量统一宽度");
  }

  function renderStatus() {
    const toolLabel =
      state.tool === "pen"
        ? "画笔模式"
        : state.tool === "eraser"
          ? `橡皮擦 · ${state.eraserMode === "stroke" ? "整笔擦" : "分段擦"}`
          : state.cropping
            ? "原位裁剪中（原图已保留）"
            : state.selectedIds.length
              ? `已选 ${state.selectedIds.length} 项`
              : "空白画布";
    dom.status.innerHTML = `<span>${toolLabel}</span><span>·</span><span>${state.nodes.length} 节点 · ${state.arrows.length} 连线 · ${state.strokes.length} 笔迹</span>`;
  }

  function closeModal() {
    dom.modalBackdrop.classList.add("gone");
    dom.modal.innerHTML = "";
  }

  function render() {
    renderHeader();
    renderToolbar();
    renderCanvasSvg();
    renderWorldNodes();
    renderOverlay();
    renderAttrAndPopover();
    renderStatus();
  }

  // 顶栏按钮绑定
  dom.undoBtn.addEventListener("click", undo);
  dom.resetBtn.addEventListener("click", () => {
    loadScene(state.sceneIndex);
    showToast("已重置当前场景");
  });
  dom.themeToggle.addEventListener("click", () => {
    state.theme = state.theme === "cocoa" ? "paper" : "cocoa";
    if (state.theme === "cocoa") {
      document.documentElement.setAttribute("data-theme", "cocoa");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    render();
  });

  dom.modalBackdrop.addEventListener("click", e => {
    if (e.target === dom.modalBackdrop) closeModal();
  });

  global.RouteAApp = {
    dom,
    state,
    nextId,
    clone,
    getNode,
    getArrow,
    getAnchorPoint,
    getArrowPoints,
    pointsToPath,
    getSelectedNodes,
    getSelectedArrows,
    getSelectionBounds,
    pushUndo,
    undo,
    loadScene,
    showToast,
    closeModal,
    render,
  };
})(window);
