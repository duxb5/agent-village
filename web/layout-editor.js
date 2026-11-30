import {
  ELEVATOR_GRID_LOCK,
  GRID_COLS,
  GRID_ROWS,
  PROP_CATALOG,
} from "./default-layout.js";

const WALL_TOP_H = 14;
const HANDLE_SIZE = 8;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function snapGrid(val, enabled, allowHalf = false) {
  if (!enabled) {
    return allowHalf ? Math.round(val * 2) / 2 : Math.round(val);
  }
  return Math.round(val);
}

function snapSubGrid(val, enabled) {
  const clamped = clamp(val, 0.04, 0.96);
  if (!enabled) return Number(clamped.toFixed(3));
  return Number(clamp(Math.round(clamped * 20) / 20, 0.04, 0.96).toFixed(2));
}

function gridRectsOverlap(a, b) {
  return !(
    a.gx + a.gw <= b.gx ||
    b.gx + b.gw <= a.gx ||
    a.gy + a.gh <= b.gy ||
    b.gy + b.gh <= a.gy
  );
}

function getResizeHandles(rect) {
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.w;
  const y1 = rect.y + rect.h;
  const xm = rect.x + rect.w / 2;
  const ym = rect.y + rect.h / 2;
  return [
    { dir: "nw", x: x0, y: y0, cursor: "nwse-resize" },
    { dir: "n", x: xm, y: y0, cursor: "ns-resize" },
    { dir: "ne", x: x1, y: y0, cursor: "nesw-resize" },
    { dir: "e", x: x1, y: ym, cursor: "ew-resize" },
    { dir: "se", x: x1, y: y1, cursor: "nwse-resize" },
    { dir: "s", x: xm, y: y1, cursor: "ns-resize" },
    { dir: "sw", x: x0, y: y1, cursor: "nesw-resize" },
    { dir: "w", x: x0, y: ym, cursor: "ew-resize" },
  ];
}

export function createLayoutEditor({ store, getContext }) {
  let dragState = null;
  let catalogDropPreview = null;
  let propChipHits = [];
  let propScaleHit = null;

  function findRoomAtPoint(x, y) {
    const { getRoomRects, getHubRects } = getContext();
    for (const hub of getHubRects().values()) {
      if (x >= hub.x && x <= hub.x + hub.w && y >= hub.y && y <= hub.y + hub.h) {
        return hub;
      }
    }
    for (const room of getRoomRects().values()) {
      if (x >= room.x && x <= room.x + room.w && y >= room.y && y <= room.y + room.h) {
        return room;
      }
    }
    return null;
  }

  function worldToRoomNormalized(rect, x, y, snap) {
    const floorTop = rect.y + WALL_TOP_H;
    const floorH = Math.max(20, rect.h - WALL_TOP_H);
    const rx = (x - rect.x) / Math.max(20, rect.w);
    const ry = (y - floorTop) / floorH;
    return {
      rx: snapSubGrid(rx, snap),
      ry: snapSubGrid(ry, snap),
    };
  }

  function findSelectedPropBox(state) {
    if (!state.selectedEditRoomId || !state.selectedEditPropUid) return null;
    const boxes = getContext().getPropHitBoxes?.() || [];
    return (
      boxes.find(
        (b) => b.roomId === state.selectedEditRoomId && b.uid === state.selectedEditPropUid
      ) || null
    );
  }

  function hitTestChips(x, y) {
    for (const chip of propChipHits) {
      if (x >= chip.x && x <= chip.x + chip.w && y >= chip.y && y <= chip.y + chip.h) {
        return chip;
      }
    }
    return null;
  }

  function hitTestPropScale(x, y) {
    if (!propScaleHit) return false;
    const h = propScaleHit;
    return x >= h.x - 4 && x <= h.x + h.w + 4 && y >= h.y - 4 && y <= h.y + h.h + 4;
  }

  function hitTestRoomHandle(x, y, state) {
    if (!state.selectedEditRoomId) return null;
    const { getRoomRects, getHubRects } = getContext();
    const rect =
      getRoomRects().get(state.selectedEditRoomId) ||
      getHubRects().get(state.selectedEditRoomId);
    if (!rect) return null;
    for (const h of getResizeHandles(rect)) {
      if (Math.abs(x - h.x) <= HANDLE_SIZE && Math.abs(y - h.y) <= HANDLE_SIZE) {
        return { ...h, rect };
      }
    }
    return null;
  }

  function hitTestProp(x, y) {
    const boxes = getContext().getPropHitBoxes?.() || [];
    for (let i = boxes.length - 1; i >= 0; i -= 1) {
      const b = boxes[i];
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
        return b;
      }
    }
    return null;
  }

  function onPointerDown(ev) {
    const state = store.getState();
    if (!state.editMode || state.activeFloor === "ALL") return false;
    if (ev.button !== 0) return false;

    const { screenToWorld, getResolvedFloorRooms } = getContext();
    const { x, y } = screenToWorld(ev.clientX, ev.clientY);

    // 1. Mini action chips on selected prop
    const chip = hitTestChips(x, y);
    if (chip) {
      if (chip.action === "flip") {
        const box = findSelectedPropBox(state);
        if (box) {
          store.updateRoomProp(box.roomId, box.uid, { flipX: !box.flipX });
        }
      } else if (chip.action === "delete") {
        store.deleteRoomProp(chip.roomId, chip.uid);
      }
      return true;
    }

    // 2. Corner scale handle on selected prop
    if (hitTestPropScale(x, y)) {
      const box = findSelectedPropBox(state);
      if (box) {
        const cx = box.x + box.w / 2;
        const cy = box.y + box.h / 2;
        const startDist = Math.max(8, Math.hypot(x - cx, y - cy));
        dragState = {
          kind: "prop-scale",
          roomId: box.roomId,
          uid: box.uid,
          cx,
          cy,
          startDist,
          startScale: box.scale || 1.0,
          previewScale: box.scale || 1.0,
          box,
        };
        return true;
      }
    }

    // 3. Prop body hit -> select + start prop-move
    const propHit = hitTestProp(x, y);
    if (propHit) {
      store.selectEditTarget(propHit.roomId, propHit.uid);
      dragState = {
        kind: "prop-move",
        fromRoomId: propHit.roomId,
        targetRoomId: propHit.roomId,
        uid: propHit.uid,
        propId: propHit.propId,
        startRx: propHit.rx,
        startRy: propHit.ry,
        previewRx: propHit.rx,
        previewRy: propHit.ry,
        worldX: x,
        worldY: y,
        offsetX: x - (propHit.x + propHit.w / 2),
        offsetY: y - (propHit.y + propHit.h / 2),
        box: propHit,
      };
      return true;
    }

    // 4. 8-way resize handle on selected room
    const handleHit = hitTestRoomHandle(x, y, state);
    if (handleHit) {
      const specs = getResolvedFloorRooms?.() || [];
      const spec = specs.find((r) => r.id === state.selectedEditRoomId);
      if (spec) {
        dragState = {
          kind: "room-resize",
          roomId: spec.id,
          dir: handleHit.dir,
          startX: x,
          startY: y,
          orig: { gx: spec.gx, gy: spec.gy, gw: spec.gw, gh: spec.gh },
          preview: { gx: spec.gx, gy: spec.gy, gw: spec.gw, gh: spec.gh },
        };
        return true;
      }
    }

    // 5. Room / Hub body hit -> select + start room-move
    const roomHit = findRoomAtPoint(x, y);
    if (roomHit) {
      store.selectEditTarget(roomHit.id, null);
      const specs = getResolvedFloorRooms?.() || [];
      const spec = specs.find((r) => r.id === roomHit.id);
      if (spec) {
        dragState = {
          kind: "room-move",
          roomId: spec.id,
          startX: x,
          startY: y,
          orig: { gx: spec.gx, gy: spec.gy, gw: spec.gw, gh: spec.gh },
          preview: { gx: spec.gx, gy: spec.gy, gw: spec.gw, gh: spec.gh },
        };
        return true;
      }
    }

    // 6. Empty canvas background -> deselect edit target, allow panning
    if (state.selectedEditRoomId || state.selectedEditPropUid) {
      store.selectEditTarget(null, null);
    }
    return false;
  }

  function onPointerMove(ev) {
    const state = store.getState();
    if (!state.editMode || state.activeFloor === "ALL") return false;

    const { screenToWorld, getGridMetrics, canvasEl } = getContext();
    const { x, y } = screenToWorld(ev.clientX, ev.clientY);

    if (!dragState) {
      if (hitTestChips(x, y)) {
        canvasEl.style.cursor = "pointer";
        return false;
      }
      if (hitTestPropScale(x, y)) {
        canvasEl.style.cursor = "nwse-resize";
        return false;
      }
      if (hitTestProp(x, y)) {
        canvasEl.style.cursor = "move";
        return false;
      }
      const handleHit = hitTestRoomHandle(x, y, state);
      if (handleHit) {
        canvasEl.style.cursor = handleHit.cursor;
        return false;
      }
      const roomHit = findRoomAtPoint(x, y);
      canvasEl.style.cursor = roomHit ? "move" : "grab";
      return false;
    }

    const snap = state.gridSnap && !ev.altKey;
    const { cellW, cellH } = getGridMetrics();

    if (dragState.kind === "room-move") {
      const dgx = (x - dragState.startX) / cellW;
      const dgy = (y - dragState.startY) / cellH;
      const rawGx = dragState.orig.gx + dgx;
      const rawGy = dragState.orig.gy + dgy;
      const gx = clamp(snapGrid(rawGx, snap, true), 0, GRID_COLS - dragState.orig.gw);
      const gy = clamp(snapGrid(rawGy, snap, true), 0, GRID_ROWS - dragState.orig.gh);
      dragState.preview = { ...dragState.orig, gx, gy };
      canvasEl.style.cursor = "grabbing";
      return true;
    }

    if (dragState.kind === "room-resize") {
      const dgx = (x - dragState.startX) / cellW;
      const dgy = (y - dragState.startY) / cellH;
      const o = dragState.orig;
      let left = o.gx;
      let top = o.gy;
      let right = o.gx + o.gw;
      let bottom = o.gy + o.gh;
      const dir = dragState.dir;

      if (dir.includes("w")) {
        left = clamp(snapGrid(o.gx + dgx, snap, true), 0, right - 3);
      }
      if (dir.includes("e")) {
        right = clamp(snapGrid(o.gx + o.gw + dgx, snap, true), left + 3, GRID_COLS);
      }
      if (dir.includes("n")) {
        top = clamp(snapGrid(o.gy + dgy, snap, true), 0, bottom - 3);
      }
      if (dir.includes("s")) {
        bottom = clamp(snapGrid(o.gy + o.gh + dgy, snap, true), top + 3, GRID_ROWS);
      }
      dragState.preview = {
        gx: left,
        gy: top,
        gw: right - left,
        gh: bottom - top,
      };
      return true;
    }

    if (dragState.kind === "prop-move") {
      const cx = x - dragState.offsetX;
      const cy = y - dragState.offsetY;
      dragState.worldX = cx;
      dragState.worldY = cy;
      const hoveredRoom = findRoomAtPoint(cx, cy);
      const { getRoomRects, getHubRects } = getContext();
      const targetRect =
        hoveredRoom ||
        getRoomRects().get(dragState.fromRoomId) ||
        getHubRects().get(dragState.fromRoomId);
      if (targetRect) {
        dragState.targetRoomId = targetRect.id;
        const norm = worldToRoomNormalized(targetRect, cx, cy, snap);
        dragState.previewRx = norm.rx;
        dragState.previewRy = norm.ry;
      }
      canvasEl.style.cursor = "grabbing";
      return true;
    }

    if (dragState.kind === "prop-scale") {
      const dist = Math.max(8, Math.hypot(x - dragState.cx, y - dragState.cy));
      const nextScale = clamp(dragState.startScale * (dist / dragState.startDist), 1.0, 3.0);
      dragState.previewScale = Number(nextScale.toFixed(2));
      return true;
    }

    return false;
  }

  function onPointerUp() {
    if (!dragState) return false;
    const d = dragState;
    dragState = null;

    if (d.kind === "room-move" || d.kind === "room-resize") {
      const p = d.preview;
      if (
        p.gx !== d.orig.gx ||
        p.gy !== d.orig.gy ||
        p.gw !== d.orig.gw ||
        p.gh !== d.orig.gh
      ) {
        store.updateRoomLayout(d.roomId, p);
      }
      return true;
    }

    if (d.kind === "prop-move") {
      if (d.targetRoomId && d.targetRoomId !== d.fromRoomId) {
        store.transferRoomProp(
          d.fromRoomId,
          d.targetRoomId,
          d.uid,
          d.previewRx,
          d.previewRy
        );
      } else if (d.previewRx !== d.startRx || d.previewRy !== d.startRy) {
        store.updateRoomProp(d.fromRoomId, d.uid, {
          rx: d.previewRx,
          ry: d.previewRy,
        });
      }
      return true;
    }

    if (d.kind === "prop-scale") {
      if (d.previewScale !== d.startScale) {
        store.updateRoomProp(d.roomId, d.uid, { scale: d.previewScale });
      }
      return true;
    }

    return true;
  }

  function onDragOver(ev) {
    const state = store.getState();
    if (!state.editMode || state.activeFloor === "ALL") return;
    ev.preventDefault();
    if (ev.dataTransfer) {
      ev.dataTransfer.dropEffect = "copy";
    }
    const { screenToWorld } = getContext();
    const { x, y } = screenToWorld(ev.clientX, ev.clientY);
    const room = findRoomAtPoint(x, y);
    if (room) {
      const snap = state.gridSnap && !ev.altKey;
      const norm = worldToRoomNormalized(room, x, y, snap);
      catalogDropPreview = { roomId: room.id, rect: room, x, y, ...norm };
    } else {
      catalogDropPreview = null;
    }
  }

  function onDragLeave() {
    catalogDropPreview = null;
  }

  function onDrop(ev) {
    const state = store.getState();
    if (!state.editMode || state.activeFloor === "ALL") return;
    ev.preventDefault();
    const propId =
      ev.dataTransfer?.getData("application/x-av-prop") ||
      ev.dataTransfer?.getData("text/plain") ||
      "";
    const preview = catalogDropPreview;
    catalogDropPreview = null;
    if (!propId || !PROP_CATALOG[propId]) return;

    const { screenToWorld } = getContext();
    const { x, y } = screenToWorld(ev.clientX, ev.clientY);
    const room = findRoomAtPoint(x, y);
    if (room) {
      const snap = state.gridSnap && !ev.altKey;
      const norm = worldToRoomNormalized(room, x, y, snap);
      store.addRoomProp(room.id, propId, norm.rx, norm.ry);
    } else if (preview?.roomId) {
      store.addRoomProp(preview.roomId, propId, preview.rx, preview.ry);
    } else if (state.selectedEditRoomId) {
      store.addRoomProp(state.selectedEditRoomId, propId, 0.5, 0.5);
    }
  }

  function onKeyDown(ev) {
    const state = store.getState();
    if (!state.editMode) return;
    const tag = document.activeElement?.tagName;
    if (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      document.activeElement?.isContentEditable
    ) {
      return;
    }

    const isMod = ev.ctrlKey || ev.metaKey;
    if (isMod && !ev.altKey) {
      const k = ev.key.toLowerCase();
      if (k === "z" && !ev.shiftKey) {
        ev.preventDefault();
        store.undoLayout();
        return;
      }
      if (k === "y" || (k === "z" && ev.shiftKey)) {
        ev.preventDefault();
        store.redoLayout();
        return;
      }
    }

    if (isMod || ev.altKey) return;

    if (ev.key === "Delete" || ev.key === "Backspace") {
      if (state.selectedEditRoomId && state.selectedEditPropUid) {
        ev.preventDefault();
        store.deleteRoomProp(state.selectedEditRoomId, state.selectedEditPropUid);
      }
      return;
    }

    if (ev.key.toLowerCase() === "f") {
      if (state.selectedEditRoomId && state.selectedEditPropUid) {
        const box = findSelectedPropBox(state);
        if (box) {
          ev.preventDefault();
          store.updateRoomProp(box.roomId, box.uid, { flipX: !box.flipX });
        }
      }
      return;
    }

    if (ev.key === "Escape") {
      ev.preventDefault();
      if (state.selectedEditPropUid) {
        store.selectEditTarget(state.selectedEditRoomId, null);
      } else if (state.selectedEditRoomId) {
        store.selectEditTarget(null, null);
      } else {
        store.setEditMode(false);
      }
    }
  }

  function cancelDrag() {
    dragState = null;
    catalogDropPreview = null;
  }

  function renderOverlay(ctx, state) {
    propChipHits = [];
    propScaleHit = null;
    if (!state.editMode || state.activeFloor === "ALL") {
      if (dragState) cancelDrag();
      return;
    }

    const { getGridMetrics, getRoomRects, getHubRects, getResolvedFloorRooms } = getContext();
    const { padX, padTop, availW, availH, cellW, cellH } = getGridMetrics();

    ctx.save();

    // 1. 24x16 grid overlay
    ctx.strokeStyle = "rgba(92, 68, 52, 0.16)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    for (let c = 0; c <= GRID_COLS; c += 1) {
      const gx = padX + c * cellW;
      ctx.moveTo(gx, padTop);
      ctx.lineTo(gx, padTop + availH);
    }
    for (let r = 0; r <= GRID_ROWS; r += 1) {
      const gy = padTop + r * cellH;
      ctx.moveTo(padX, gy);
      ctx.lineTo(padX + availW, gy);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. Locked elevator zone hatch
    const elvX = padX + ELEVATOR_GRID_LOCK.gx * cellW;
    const elvY = padTop + ELEVATOR_GRID_LOCK.gy * cellH;
    const elvW = ELEVATOR_GRID_LOCK.gw * cellW;
    const elvH = ELEVATOR_GRID_LOCK.gh * cellH;
    ctx.save();
    ctx.beginPath();
    ctx.rect(elvX, elvY, elvW, elvH);
    ctx.clip();
    ctx.strokeStyle = "rgba(100, 116, 139, 0.25)";
    ctx.lineWidth = 1.5;
    for (let d = -elvH; d < elvW + elvH; d += 12) {
      ctx.beginPath();
      ctx.moveTo(elvX + d, elvY);
      ctx.lineTo(elvX + d - elvH, elvY + elvH);
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = "rgba(100, 116, 139, 0.55)";
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(elvX, elvY, elvW, elvH);
    ctx.setLineDash([]);

    // 3. Overlap detection (including live room drag/resize preview)
    const floorRooms = (getResolvedFloorRooms?.() || []).map((r) => {
      if (
        dragState &&
        (dragState.kind === "room-move" || dragState.kind === "room-resize") &&
        dragState.roomId === r.id
      ) {
        return { ...r, ...dragState.preview };
      }
      return r;
    });

    const overlappingIds = new Set();
    for (let i = 0; i < floorRooms.length; i += 1) {
      const a = floorRooms[i];
      if (gridRectsOverlap(a, ELEVATOR_GRID_LOCK)) {
        overlappingIds.add(a.id);
      }
      for (let j = i + 1; j < floorRooms.length; j += 1) {
        const b = floorRooms[j];
        if (gridRectsOverlap(a, b)) {
          overlappingIds.add(a.id);
          overlappingIds.add(b.id);
        }
      }
    }

    for (const id of overlappingIds) {
      const isDragged =
        dragState &&
        (dragState.kind === "room-move" || dragState.kind === "room-resize") &&
        dragState.roomId === id;
      if (isDragged) continue;
      const rect = getRoomRects().get(id) || getHubRects().get(id);
      if (!rect) continue;
      ctx.fillStyle = "rgba(220, 38, 38, 0.14)";
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.strokeStyle = "#DC2626";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
      ctx.setLineDash([]);
    }

    // 4. Selected room border + 8 resize handles
    if (state.selectedEditRoomId && !dragState?.kind?.startsWith("room-")) {
      const rect =
        getRoomRects().get(state.selectedEditRoomId) ||
        getHubRects().get(state.selectedEditRoomId);
      if (rect) {
        ctx.strokeStyle = "#B45309";
        ctx.lineWidth = 2.4;
        ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

        const handles = getResizeHandles(rect);
        for (const h of handles) {
          ctx.fillStyle = "#FFFDF9";
          ctx.strokeStyle = "#B45309";
          ctx.lineWidth = 1.8;
          ctx.fillRect(h.x - HANDLE_SIZE / 2, h.y - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
          ctx.strokeRect(h.x - HANDLE_SIZE / 2, h.y - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
        }
      }
    }

    // 5. Room drag / resize preview
    if (dragState && (dragState.kind === "room-move" || dragState.kind === "room-resize")) {
      const p = dragState.preview;
      const px = padX + p.gx * cellW;
      const py = padTop + p.gy * cellH;
      const pw = p.gw * cellW;
      const ph = p.gh * cellH;
      const hasConflict = overlappingIds.has(dragState.roomId);
      ctx.fillStyle = hasConflict ? "rgba(220, 38, 38, 0.18)" : "rgba(180, 83, 9, 0.14)";
      ctx.fillRect(px, py, pw, ph);
      ctx.strokeStyle = hasConflict ? "#DC2626" : "#B45309";
      ctx.lineWidth = 2.4;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(px, py, pw, ph);
      ctx.setLineDash([]);

      const badge = `${p.gw} × ${p.gh}`;
      ctx.font = "700 11px Pretendard, sans-serif";
      const tw = ctx.measureText(badge).width + 12;
      ctx.fillStyle = hasConflict ? "#DC2626" : "#1C1917";
      ctx.fillRect(px + 6, py + 6, tw, 20);
      ctx.fillStyle = "#FFFDF9";
      ctx.textBaseline = "middle";
      ctx.fillText(badge, px + 12, py + 16);
    }

    // 6. Selected prop box + corner scale handle + flip/delete chips
    const selBox = findSelectedPropBox(state);
    if (selBox) {
      let bx = selBox.x;
      let by = selBox.y;
      let bw = selBox.w;
      let bh = selBox.h;

      if (dragState?.kind === "prop-move" && dragState.uid === selBox.uid) {
        bx = dragState.worldX - bw / 2;
        by = dragState.worldY - bh / 2;
        if (dragState.targetRoomId && dragState.targetRoomId !== dragState.fromRoomId) {
          const targetRect =
            getRoomRects().get(dragState.targetRoomId) ||
            getHubRects().get(dragState.targetRoomId);
          if (targetRect) {
            ctx.strokeStyle = "#2563EB";
            ctx.lineWidth = 2.5;
            ctx.setLineDash([5, 4]);
            ctx.strokeRect(targetRect.x + 2, targetRect.y + 2, targetRect.w - 4, targetRect.h - 4);
            ctx.setLineDash([]);
          }
        }
      } else if (dragState?.kind === "prop-scale" && dragState.uid === selBox.uid) {
        const ratio = dragState.previewScale / Math.max(0.1, dragState.startScale);
        const cx = selBox.x + selBox.w / 2;
        const cy = selBox.y + selBox.h / 2;
        bw = selBox.w * ratio;
        bh = selBox.h * ratio;
        bx = cx - bw / 2;
        by = cy - bh / 2;
      }

      ctx.strokeStyle = "#2563EB";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(bx - 2, by - 2, bw + 4, bh + 4);
      ctx.setLineDash([]);

      // Scale handle (bottom-right)
      const sh = { x: bx + bw - 3, y: by + bh - 3, w: 9, h: 9 };
      propScaleHit = sh;
      ctx.fillStyle = "#2563EB";
      ctx.strokeStyle = "#FFFDF9";
      ctx.lineWidth = 1.5;
      ctx.fillRect(sh.x, sh.y, sh.w, sh.h);
      ctx.strokeRect(sh.x, sh.y, sh.w, sh.h);

      // Mini chips: Flip & Delete
      if (!dragState) {
        const chipW = 22;
        const chipH = 18;
        const chipY = Math.max(4, by - chipH - 5);
        const delX = bx + bw + 2 - chipW;
        const flipX = delX - chipW - 4;

        const chips = [
          { action: "flip", label: "⇄", x: flipX, y: chipY, w: chipW, h: chipH, bg: "#1C1917", roomId: selBox.roomId, uid: selBox.uid },
          { action: "delete", label: "✕", x: delX, y: chipY, w: chipW, h: chipH, bg: "#DC2626", roomId: selBox.roomId, uid: selBox.uid },
        ];
        ctx.font = "700 11px Pretendard, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (const c of chips) {
          propChipHits.push(c);
          ctx.fillStyle = c.bg;
          ctx.beginPath();
          ctx.roundRect(c.x, c.y, c.w, c.h, 5);
          ctx.fill();
          ctx.fillStyle = "#FFFDF9";
          ctx.fillText(c.label, c.x + c.w / 2, c.y + c.h / 2 + 0.5);
        }
        ctx.textAlign = "start";
      }
    }

    // 7. Catalog HTML5 drag-over preview
    if (catalogDropPreview?.rect) {
      const r = catalogDropPreview.rect;
      ctx.strokeStyle = "#059669";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(r.x + 2, r.y + 2, r.w - 4, r.h - 4);
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(5, 150, 105, 0.2)";
      ctx.beginPath();
      ctx.arc(catalogDropPreview.x, catalogDropPreview.y, 12, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  return {
    renderOverlay,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onDragOver,
    onDragLeave,
    onDrop,
    onKeyDown,
    isDragging: () => Boolean(dragState),
  };
}
