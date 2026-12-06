/* 路线 A 交互设计稿：多选联合缩放、四向流式创建、拐点拖拽、笔迹橡皮擦与无损图片裁剪 */
(function (global) {
  const app = global.RouteAApp;
  const {
    dom,
    state,
    nextId,
    clone,
    getNode,
    getArrow,
    getAnchorPoint,
    getArrowPoints,
    getSelectedNodes,
    getSelectionBounds,
    pushUndo,
    undo,
    showToast,
    render,
  } = app;

  const OPPOSITE_SIDE = { top: "bottom", right: "left", bottom: "top", left: "right" };
  let activeGesture = null;

  function stagePoint(e) {
    const rect = dom.stage.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function distPointToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function strokeHitsCircle(stroke, cx, cy, r) {
    const pts = stroke.points;
    const hitR = r + (stroke.width || 3) / 2;
    if (pts.length === 1) return Math.hypot(pts[0].x - cx, pts[0].y - cy) <= hitR;
    for (let i = 0; i < pts.length - 1; i++) {
      if (distPointToSegment(cx, cy, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y) <= hitR) {
        return true;
      }
    }
    return false;
  }

  /** 分段擦：先对较长线段加密采样，再按橡皮半径切分成若干保留笔段 */
  function eraseStrokeSegments(stroke, cx, cy, r) {
    const dense = [];
    for (let i = 0; i < stroke.points.length; i++) {
      const curr = stroke.points[i];
      if (i > 0) {
        const prev = stroke.points[i - 1];
        const d = Math.hypot(curr.x - prev.x, curr.y - prev.y);
        const steps = Math.max(1, Math.ceil(d / 6));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          dense.push({ x: prev.x + (curr.x - prev.x) * t, y: prev.y + (curr.y - prev.y) * t });
        }
      }
      dense.push(curr);
    }

    const segments = [];
    let current = [];
    const hitR = r + (stroke.width || 3) * 0.35;
    for (const pt of dense) {
      if (Math.hypot(pt.x - cx, pt.y - cy) <= hitR) {
        if (current.length >= 2) segments.push(current);
        current = [];
      } else {
        current.push(pt);
      }
    }
    if (current.length >= 2) segments.push(current);

    if (segments.length === 1 && segments[0].length === dense.length) {
      return [stroke];
    }
    return segments.map((pts, idx) => ({
      ...stroke,
      id: idx === 0 ? stroke.id : nextId("s"),
      points: pts,
    }));
  }

  /* ───────── 快捷流式创建 ───────── */
  function createFlowNode(fromNode, side, dropPos) {
    pushUndo();
    const gap = 82;
    const w = fromNode.w;
    const h = fromNode.h;
    let nx = fromNode.x;
    let ny = fromNode.y;
    if (dropPos) {
      nx = dropPos.x - w / 2;
      ny = dropPos.y - h / 2;
    } else if (side === "right") {
      nx = fromNode.x + fromNode.w + gap;
    } else if (side === "left") {
      nx = fromNode.x - w - gap;
    } else if (side === "bottom") {
      ny = fromNode.y + fromNode.h + gap;
    } else if (side === "top") {
      ny = fromNode.y - h - gap;
    }

    const newNode = {
      id: nextId("n"),
      type: "shape",
      shape: fromNode.shape || "rect",
      x: Math.round(nx),
      y: Math.round(ny),
      w,
      h,
      tag: "延伸概念",
      title: "新概念节点",
      palette: fromNode.palette,
      fillMode: fromNode.fillMode,
      strokeWidth: fromNode.strokeWidth,
      sketch: fromNode.sketch,
    };

    const newArrow = {
      id: nextId("a"),
      from: fromNode.id,
      to: newNode.id,
      fromSide: side,
      toSide: OPPOSITE_SIDE[side],
      waypoints: null,
    };

    state.nodes.push(newNode);
    state.arrows.push(newArrow);
    state.selectedIds = [newNode.id];
    state.editingNodeId = newNode.id;
    state.activePopover = null;
    render();
    showToast("已沿方向创建节点并自动连线，直接键入标题");
  }

  /* ───────── 非破坏性图片裁剪 ───────── */
  function enterCropMode(nodeId) {
    const img = getNode(nodeId);
    if (!img || img.type !== "image") return;
    const originNode = clone(img);
    const fullW = img.w / img.crop.w;
    const fullH = img.h / img.crop.h;
    img.x = img.x - img.crop.x * fullW;
    img.y = img.y - img.crop.y * fullH;
    img.w = fullW;
    img.h = fullH;

    state.cropping = {
      nodeId: img.id,
      originNode,
      draftCrop: clone(originNode.crop),
      aspect: "free",
    };
    state.activePopover = null;
    render();
  }

  function applyAspectToCrop(img, crop, aspectKey) {
    if (aspectKey === "free") return crop;
    const map = { "1:1": 1, "16:9": 16 / 9, "4:3": 4 / 3 };
    const ratio = map[aspectKey];
    if (!ratio) return crop;
    const cx = (crop.x + crop.w / 2) * img.w;
    const cy = (crop.y + crop.h / 2) * img.h;
    let cw = crop.w * img.w;
    let ch = cw / ratio;
    if (ch > img.h) {
      ch = img.h * 0.9;
      cw = ch * ratio;
    }
    if (cw > img.w) {
      cw = img.w * 0.9;
      ch = cw / ratio;
    }
    const nx = Math.max(0, Math.min(img.w - cw, cx - cw / 2));
    const ny = Math.max(0, Math.min(img.h - ch, cy - ch / 2));
    return { x: nx / img.w, y: ny / img.h, w: cw / img.w, h: ch / img.h };
  }

  function setCropAspect(aspectKey) {
    if (!state.cropping) return;
    const img = getNode(state.cropping.nodeId);
    if (!img) return;
    state.cropping.aspect = aspectKey;
    state.cropping.draftCrop = applyAspectToCrop(img, state.cropping.draftCrop, aspectKey);
    render();
  }

  function resetCropDraft() {
    if (!state.cropping) return;
    state.cropping.aspect = "free";
    state.cropping.draftCrop = { x: 0, y: 0, w: 1, h: 1 };
    render();
  }

  function cancelCrop() {
    if (!state.cropping) return;
    const idx = state.nodes.findIndex(n => n.id === state.cropping.nodeId);
    if (idx !== -1) state.nodes[idx] = state.cropping.originNode;
    state.cropping = null;
    render();
  }

  function confirmCrop() {
    if (!state.cropping) return;
    const img = getNode(state.cropping.nodeId);
    if (!img) return;
    const origin = state.cropping.originNode;
    const dc = state.cropping.draftCrop;

    // 把历史栈推入裁剪前的状态
    const currentFullX = img.x;
    const currentFullY = img.y;
    const currentFullW = img.w;
    const currentFullH = img.h;
    const idx = state.nodes.findIndex(n => n.id === img.id);
    state.nodes[idx] = origin;
    pushUndo();

    state.nodes[idx] = {
      ...origin,
      x: Math.round(currentFullX + dc.x * currentFullW),
      y: Math.round(currentFullY + dc.y * currentFullH),
      w: Math.round(dc.w * currentFullW),
      h: Math.round(dc.h * currentFullH),
      crop: clone(dc),
    };
    state.cropping = null;
    render();
    showToast("裁剪已应用（原图完整保留，随时可恢复）");
  }

  /* ───────── 指针手势路由 ───────── */
  dom.stage.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    const pt = stagePoint(e);

    // 1. 裁剪手柄
    const cropHandle = e.target.closest?.("[data-crop-handle]");
    if (cropHandle && state.cropping) {
      e.stopPropagation();
      const img = getNode(state.cropping.nodeId);
      activeGesture = {
        kind: "crop-handle",
        pos: cropHandle.dataset.cropHandle,
        startPt: pt,
        startCrop: clone(state.cropping.draftCrop),
        img,
      };
      return;
    }

    // 如果处于裁剪模式且点在外部空白处，确认裁剪
    if (state.cropping) {
      const onImg = e.target.closest?.(`[data-node-id="${state.cropping.nodeId}"]`);
      if (!onImg) confirmCrop();
      return;
    }

    // 2. 橡皮擦模式
    if (state.tool === "eraser") {
      state.activePopover = null;
      state.eraserCursor = pt;
      activeGesture = {
        kind: "erase",
        pushed: false,
        touched: new Set(),
      };
      handleEraseMove(pt);
      return;
    }

    // 3. 画笔模式
    if (state.tool === "pen") {
      state.activePopover = null;
      pushUndo();
      const stroke = {
        id: nextId("s"),
        color: state.penColor,
        width: state.penWidth,
        points: [pt],
      };
      state.strokes.push(stroke);
      activeGesture = { kind: "pen", stroke };
      render();
      return;
    }

    // 4. 四向快捷创建点（点击或拖拽拉线）
    const flowBtn = e.target.closest?.("[data-flow-dir]");
    if (flowBtn) {
      e.stopPropagation();
      const fromNode = getNode(flowBtn.dataset.flowFrom);
      const side = flowBtn.dataset.flowDir;
      if (!fromNode) return;
      const anchor = getAnchorPoint(fromNode, side);
      activeGesture = {
        kind: "flow-plus",
        fromNode,
        side,
        startPt: pt,
        anchor,
        dragged: false,
      };
      return;
    }

    // 5. 折线箭头中段拖动柄
    const wpHandle = e.target.closest?.("[data-seg-index]");
    if (wpHandle) {
      e.stopPropagation();
      const arrow = getArrow(wpHandle.dataset.arrowId);
      if (!arrow) return;
      pushUndo();
      const fullPts = getArrowPoints(arrow);
      // 去掉首尾锚点，固化为手动 waypoints
      arrow.waypoints = fullPts.slice(1, -1).map(p => ({ x: p.x, y: p.y }));
      const segIndex = Number(wpHandle.dataset.segIndex);
      const axis = wpHandle.dataset.segAxis;
      activeGesture = {
        kind: "waypoint",
        arrow,
        segIndex,
        axis,
        startPt: pt,
        originWaypoints: clone(arrow.waypoints),
      };
      return;
    }

    // 6. 单选/多选联合缩放柄
    const resizeHandle = e.target.closest?.("[data-resize-handle]");
    if (resizeHandle) {
      e.stopPropagation();
      const nodes = getSelectedNodes();
      const box = getSelectionBounds(nodes);
      if (!box) return;
      pushUndo();
      activeGesture = {
        kind: "group-resize",
        pos: resizeHandle.dataset.resizeHandle,
        startPt: pt,
        startBox: box,
        originNodes: nodes.map(n => ({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h })),
      };
      return;
    }

    // 7. 命中节点
    const nodeEl = e.target.closest?.("[data-node-id]");
    if (nodeEl) {
      const id = nodeEl.dataset.nodeId;
      state.activePopover = null;
      if (state.editingNodeId && state.editingNodeId !== id) state.editingNodeId = null;

      if (e.shiftKey) {
        if (state.selectedIds.includes(id)) {
          state.selectedIds = state.selectedIds.filter(x => x !== id);
        } else {
          state.selectedIds = [...state.selectedIds.filter(x => !getArrow(x)), id];
        }
      } else if (!state.selectedIds.includes(id)) {
        state.selectedIds = [id];
      }

      const dragNodes = getSelectedNodes();
      activeGesture = {
        kind: "drag-nodes",
        startPt: pt,
        moved: false,
        originNodes: dragNodes.map(n => ({ id: n.id, x: n.x, y: n.y })),
      };
      render();
      return;
    }

    // 8. 命中连线
    const arrowEl = e.target.closest?.("[data-arrow-id]");
    if (arrowEl) {
      const id = arrowEl.dataset.arrowId;
      state.selectedIds = [id];
      state.editingNodeId = null;
      state.activePopover = null;
      render();
      return;
    }

    // 9. 点击空白画布：开始框选
    state.activePopover = null;
    state.editingNodeId = null;
    if (!e.shiftKey) state.selectedIds = [];
    state.marquee = { x: pt.x, y: pt.y, w: 0, h: 0 };
    activeGesture = { kind: "marquee", startPt: pt };
    render();
  });

  function handleEraseMove(pt) {
    if (!activeGesture || activeGesture.kind !== "erase") return;
    if (state.eraserMode === "stroke") {
      for (const s of state.strokes) {
        if (strokeHitsCircle(s, pt.x, pt.y, state.eraserRadius)) {
          state.eraserHighlightIds.add(s.id);
        }
      }
      render();
      return;
    }

    // 分段擦：实时切分
    let changed = false;
    const nextStrokes = [];
    for (const s of state.strokes) {
      if (!strokeHitsCircle(s, pt.x, pt.y, state.eraserRadius)) {
        nextStrokes.push(s);
        continue;
      }
      if (!activeGesture.pushed) {
        pushUndo();
        activeGesture.pushed = true;
      }
      changed = true;
      nextStrokes.push(...eraseStrokeSegments(s, pt.x, pt.y, state.eraserRadius));
    }
    if (changed) state.strokes = nextStrokes;
    render();
  }

  window.addEventListener("pointermove", e => {
    const pt = stagePoint(e);
    if (state.tool === "eraser") {
      state.eraserCursor = pt;
      if (!activeGesture) {
        app.render();
        return;
      }
    }
    if (!activeGesture) return;

    if (activeGesture.kind === "erase") {
      handleEraseMove(pt);
      return;
    }

    if (activeGesture.kind === "pen") {
      const pts = activeGesture.stroke.points;
      const last = pts[pts.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 3) {
        pts.push(pt);
        render();
      }
      return;
    }

    if (activeGesture.kind === "drag-nodes") {
      const dx = pt.x - activeGesture.startPt.x;
      const dy = pt.y - activeGesture.startPt.y;
      if (!activeGesture.moved && Math.hypot(dx, dy) > 3) {
        pushUndo();
        activeGesture.moved = true;
      }
      if (activeGesture.moved) {
        for (const orig of activeGesture.originNodes) {
          const n = getNode(orig.id);
          if (!n) continue;
          n.x = Math.round(orig.x + dx);
          n.y = Math.round(orig.y + dy);
        }
        render();
      }
      return;
    }

    if (activeGesture.kind === "group-resize") {
      const { pos, startPt, startBox, originNodes } = activeGesture;
      const dx = pt.x - startPt.x;
      const dy = pt.y - startPt.y;
      let nx = startBox.x;
      let ny = startBox.y;
      let nw = startBox.w;
      let nh = startBox.h;

      if (pos.includes("e")) nw = Math.max(80, startBox.w + dx);
      if (pos.includes("s")) nh = Math.max(52, startBox.h + dy);
      if (pos.includes("w")) {
        nw = Math.max(80, startBox.w - dx);
        nx = startBox.x + (startBox.w - nw);
      }
      if (pos.includes("n")) {
        nh = Math.max(52, startBox.h - dy);
        ny = startBox.y + (startBox.h - nh);
      }

      // 按住 Shift 锁定联合包围盒长宽比
      if (e.shiftKey && pos.length === 2) {
        const ratio = startBox.w / startBox.h;
        if (nw / nh > ratio) {
          const nextH = nw / ratio;
          if (pos.includes("n")) ny = startBox.y + startBox.h - nextH;
          nh = nextH;
        } else {
          const nextW = nh * ratio;
          if (pos.includes("w")) nx = startBox.x + startBox.w - nextW;
          nw = nextW;
        }
      }

      const sx = nw / startBox.w;
      const sy = nh / startBox.h;
      for (const orig of originNodes) {
        const n = getNode(orig.id);
        if (!n) continue;
        n.x = Math.round(nx + (orig.x - startBox.x) * sx);
        n.y = Math.round(ny + (orig.y - startBox.y) * sy);
        n.w = Math.max(64, Math.round(orig.w * sx));
        n.h = Math.max(40, Math.round(orig.h * sy));
      }
      state.liveSizeText = `${Math.round(nw)} × ${Math.round(nh)}${e.shiftKey ? " · 等比" : ""}`;
      render();
      return;
    }

    if (activeGesture.kind === "flow-plus") {
      const dist = Math.hypot(pt.x - activeGesture.startPt.x, pt.y - activeGesture.startPt.y);
      if (dist > 10) {
        activeGesture.dragged = true;
        state.flowDraft = {
          fromId: activeGesture.fromNode.id,
          side: activeGesture.side,
          x1: activeGesture.anchor.x,
          y1: activeGesture.anchor.y,
          x2: pt.x,
          y2: pt.y,
        };
        render();
      }
      return;
    }

    if (activeGesture.kind === "waypoint") {
      const { arrow, segIndex, axis, startPt, originWaypoints } = activeGesture;
      // segIndex 在 fullPts 中从 1 开始，对应 waypoints 中的 idxA = segIndex - 1, idxB = segIndex
      const idxA = segIndex - 1;
      const idxB = segIndex;
      const delta = axis === "x" ? pt.x - startPt.x : pt.y - startPt.y;
      let target = (axis === "x" ? originWaypoints[idxA].x : originWaypoints[idxA].y) + delta;

      // 8px 吸附到 20px 网格或相邻节点中心线
      const snappedGrid = Math.round(target / 20) * 20;
      state.guides = [];
      if (Math.abs(target - snappedGrid) <= 6) {
        target = snappedGrid;
        state.guides = [{ type: axis === "x" ? "v" : "h", pos: target }];
      }

      if (arrow.waypoints[idxA]) arrow.waypoints[idxA][axis] = Math.round(target);
      if (arrow.waypoints[idxB]) arrow.waypoints[idxB][axis] = Math.round(target);
      render();
      return;
    }

    if (activeGesture.kind === "crop-handle") {
      const { pos, startPt, startCrop, img } = activeGesture;
      const dx = (pt.x - startPt.x) / img.w;
      const dy = (pt.y - startPt.y) / img.h;
      let { x, y, w, h } = startCrop;
      const minFrac = 0.14;

      if (pos.includes("e")) w = Math.max(minFrac, Math.min(1 - x, startCrop.w + dx));
      if (pos.includes("s")) h = Math.max(minFrac, Math.min(1 - y, startCrop.h + dy));
      if (pos.includes("w")) {
        const nextX = Math.max(0, Math.min(startCrop.x + startCrop.w - minFrac, startCrop.x + dx));
        w = startCrop.x + startCrop.w - nextX;
        x = nextX;
      }
      if (pos.includes("n")) {
        const nextY = Math.max(0, Math.min(startCrop.y + startCrop.h - minFrac, startCrop.y + dy));
        h = startCrop.y + startCrop.h - nextY;
        y = nextY;
      }

      let next = { x, y, w, h };
      if (state.cropping.aspect !== "free") {
        next = applyAspectToCrop(img, next, state.cropping.aspect);
      }
      state.cropping.draftCrop = next;
      render();
      return;
    }

    if (activeGesture.kind === "marquee") {
      const sx = activeGesture.startPt.x;
      const sy = activeGesture.startPt.y;
      const mx = Math.min(sx, pt.x);
      const my = Math.min(sy, pt.y);
      const mw = Math.abs(pt.x - sx);
      const mh = Math.abs(pt.y - sy);
      state.marquee = { x: mx, y: my, w: mw, h: mh };
      state.selectedIds = state.nodes
        .filter(n => n.x < mx + mw && n.x + n.w > mx && n.y < my + mh && n.y + n.h > my)
        .map(n => n.id);
      render();
    }
  });

  window.addEventListener("pointerup", e => {
    if (!activeGesture) return;
    const g = activeGesture;
    activeGesture = null;

    if (g.kind === "erase" && state.eraserMode === "stroke") {
      if (state.eraserHighlightIds.size > 0) {
        pushUndo();
        const count = state.eraserHighlightIds.size;
        state.strokes = state.strokes.filter(s => !state.eraserHighlightIds.has(s.id));
        state.eraserHighlightIds.clear();
        render();
        showToast(`已整笔擦除 ${count} 条手写笔迹`);
      }
      return;
    }

    if (g.kind === "flow-plus") {
      const dropPos = g.dragged ? stagePoint(e) : null;
      state.flowDraft = null;
      createFlowNode(g.fromNode, g.side, dropPos);
      return;
    }

    if (g.kind === "group-resize") {
      state.liveSizeText = null;
      render();
      return;
    }

    if (g.kind === "waypoint") {
      state.guides = [];
      render();
      showToast("已保存折线手动拐点（双击手柄可还原自动路由）");
      return;
    }

    if (g.kind === "marquee") {
      state.marquee = null;
      render();
    }
  });

  dom.stage.addEventListener("pointerleave", () => {
    if (state.eraserCursor) {
      state.eraserCursor = null;
      render();
    }
  });

  // 双击：图片进裁剪、节点进编辑、拐点柄还原自动路由
  dom.stage.addEventListener("dblclick", e => {
    const wp = e.target.closest?.("[data-seg-index]");
    if (wp) {
      e.stopPropagation();
      const arrow = getArrow(wp.dataset.arrowId);
      if (arrow && arrow.waypoints) {
        pushUndo();
        arrow.waypoints = null;
        render();
        showToast("已恢复自动避障路由");
      }
      return;
    }

    const nodeEl = e.target.closest?.("[data-node-id]");
    if (nodeEl) {
      const node = getNode(nodeEl.dataset.nodeId);
      if (!node) return;
      if (node.type === "image") {
        enterCropMode(node.id);
      } else {
        state.selectedIds = [node.id];
        state.editingNodeId = node.id;
        state.activePopover = null;
        render();
      }
    }
  });

  // 键盘快捷键
  window.addEventListener("keydown", e => {
    const inInput =
      e.target instanceof HTMLElement &&
      (e.target.tagName === "INPUT" ||
        e.target.tagName === "TEXTAREA" ||
        e.target.isContentEditable);
    if (inInput) return;
    if (!dom.modalBackdrop.classList.contains("gone")) {
      if (e.key === "Escape") app.closeModal();
      return;
    }

    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
      return;
    }

    if (state.cropping) {
      if (e.key === "Enter") {
        e.preventDefault();
        confirmCrop();
      } else if (e.key === "Escape") {
        e.preventDefault();
        cancelCrop();
      }
      return;
    }

    // ⌘/Ctrl + 方向键：快捷流式创建同风格节点
    const dirMap = {
      ArrowUp: "top",
      ArrowRight: "right",
      ArrowDown: "bottom",
      ArrowLeft: "left",
    };
    if (mod && dirMap[e.key]) {
      const selected = getSelectedNodes();
      if (selected.length === 1 && selected[0].type === "shape") {
        e.preventDefault();
        createFlowNode(selected[0], dirMap[e.key], null);
        return;
      }
    }

    if (e.key.toLowerCase() === "v") {
      state.tool = "select";
      state.activePopover = null;
      render();
    } else if (e.key.toLowerCase() === "p") {
      state.tool = "pen";
      state.selectedIds = [];
      state.activePopover = null;
      render();
    } else if (e.key.toLowerCase() === "e") {
      state.tool = "eraser";
      state.selectedIds = [];
      state.activePopover = "eraser";
      render();
    } else if (e.key === "Escape") {
      state.activePopover = null;
      state.selectedIds = [];
      render();
    } else if ((e.key === "Backspace" || e.key === "Delete") && state.selectedIds.length) {
      e.preventDefault();
      pushUndo();
      const ids = new Set(state.selectedIds);
      state.nodes = state.nodes.filter(n => !ids.has(n.id));
      state.arrows = state.arrows.filter(a => !ids.has(a.id) && !ids.has(a.from) && !ids.has(a.to));
      state.selectedIds = [];
      state.activePopover = null;
      render();
      showToast("已删除选中对象");
    }
  });

  global.RouteAInteractions = {
    enterCropMode,
    setCropAspect,
    resetCropDraft,
    cancelCrop,
    confirmCrop,
  };
})(window);
