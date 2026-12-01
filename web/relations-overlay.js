import { getRoomFloor } from "./store.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

// Calm by default; the clicked room (or clicked dororong's room) is the only vivid set of lines.
const LINE_OPACITY = { idle: 0.32, focus: 1, dimmed: 0.06 };

function lineOpacity(hasFocus, touches) {
  if (!hasFocus) return LINE_OPACITY.idle;
  return touches ? LINE_OPACITY.focus : LINE_OPACITY.dimmed;
}

// Focus room = selected room, or the home room of the selected dororong.
function resolveFocusRoom(state) {
  if (state.selectedProjectId && state.selectedProjectId !== "Lounge") return state.selectedProjectId;
  const session = (state.sessions || []).find((s) => s.session_id === state.selectedSessionId);
  return session && session.project && session.project !== "Lounge" ? session.project : null;
}

function getDoorExitPoint(rect, stub = 14) {
  const door = rect.door || { x: rect.cx, y: rect.cy };
  const side = rect.doorSide || "top";
  if (side === "bottom") return { x: door.x, y: door.y + stub, side };
  if (side === "left") return { x: door.x - stub, y: door.y, side };
  if (side === "right") return { x: door.x + stub, y: door.y, side };
  return { x: door.x, y: door.y - stub, side };
}

function nearestValue(val, candidates) {
  const valid = candidates.filter((v) => typeof v === "number" && !Number.isNaN(v));
  if (valid.length === 0) return val;
  let best = valid[0];
  let bestDist = Math.abs(val - best);
  for (const c of valid) {
    const d = Math.abs(val - c);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

function buildRoundedOrthogonalPath(points, radius = 11) {
  if (points.length < 2) return "";
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;

    const len1 = Math.hypot(v1x, v1y) || 1;
    const len2 = Math.hypot(v2x, v2y) || 1;
    const r = Math.min(radius, len1 / 2, len2 / 2);

    const pInX = curr.x - (v1x / len1) * r;
    const pInY = curr.y - (v1y / len1) * r;
    const pOutX = curr.x + (v2x / len2) * r;
    const pOutY = curr.y + (v2y / len2) * r;

    d += ` L ${pInX.toFixed(1)} ${pInY.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${pOutX.toFixed(1)} ${pOutY.toFixed(1)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

function isAdjacentPassage(idA, idB, passages) {
  return (passages || []).some(
    ([a, b]) => (a === idA && b === idB) || (a === idB && b === idA)
  );
}

function simplifyOrthogonalPoints(pts) {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i += 1) {
    const prev = out[out.length - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const sameX = Math.abs(prev.x - curr.x) < 0.5 && Math.abs(curr.x - next.x) < 0.5;
    const sameY = Math.abs(prev.y - curr.y) < 0.5 && Math.abs(curr.y - next.y) < 0.5;
    if (!sameX && !sameY) {
      out.push(curr);
    }
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > 0.5) {
    out.push(last);
  }
  return out;
}

function projectDoorToCorridor(rect, corridorInfo) {
  const door = rect.door || { x: rect.cx, y: rect.cy };
  const side = rect.doorSide || "top";
  const Y0 = corridorInfo.topCorridorY;
  const Y1 = corridorInfo.upperMidCorridorY ?? Y0;
  const Y2 = corridorInfo.lowerCorridorY ?? corridorInfo.midCorridorY ?? Y1;
  const X0 = corridorInfo.leftOuterSpineX ?? corridorInfo.leftSpineX;
  const X2 = corridorInfo.rightSpineX;

  if (side === "left") {
    return { x: X2, y: door.y, axis: "v", lineVal: X2 };
  }
  if (side === "right") {
    return { x: X0, y: door.y, axis: "v", lineVal: X0 };
  }
  const targetY = nearestValue(door.y + (side === "bottom" ? 12 : -12), [Y0, Y1, Y2]);
  return { x: door.x, y: targetY, axis: "h", lineVal: targetY };
}

function findCorridorGraphPath(p1, p2, corridorInfo, laneOffset = 0) {
  const Y0 = corridorInfo.topCorridorY + laneOffset;
  const Y1 = (corridorInfo.upperMidCorridorY ?? Y0) + laneOffset;
  const Y2 = (corridorInfo.lowerCorridorY ?? corridorInfo.midCorridorY ?? Y1) + laneOffset;
  const X0 = (corridorInfo.leftOuterSpineX ?? corridorInfo.leftSpineX) + laneOffset * 0.7;
  const X1 = (corridorInfo.midLeftSpineX ?? corridorInfo.centerSpineX) + laneOffset * 0.7;
  const X2 = corridorInfo.rightSpineX + laneOffset * 0.7;

  const nodes = [];
  const adj = new Map();
  const addNode = (id, x, y) => {
    nodes.push({ id, x, y });
    adj.set(id, []);
    return id;
  };
  const addEdge = (a, b) => {
    const na = nodes.find((n) => n.id === a);
    const nb = nodes.find((n) => n.id === b);
    if (!na || !nb) return;
    const w = Math.hypot(na.x - nb.x, na.y - nb.y);
    adj.get(a).push({ to: b, w });
    adj.get(b).push({ to: a, w });
  };

  // Fixed corridor intersection nodes (never inside Lounge)
  addNode("0_0", X0, Y0);
  addNode("0_2", X2, Y0);
  addNode("1_0", X0, Y1);
  addNode("1_1", X1, Y1);
  addNode("1_2", X2, Y1);
  addNode("2_0", X0, Y2);
  addNode("2_1", X1, Y2);
  addNode("2_2", X2, Y2);

  // Vertical spines: X0 (Y0..Y2), X1 (Y1..Y2 only), X2 (Y0..Y2)
  addEdge("0_0", "1_0");
  addEdge("1_0", "2_0");
  addEdge("1_1", "2_1");
  addEdge("0_2", "1_2");
  addEdge("1_2", "2_2");

  // Collect extra points per horizontal/vertical corridor line
  const hLines = [
    { y: Y0, ids: ["0_0", "0_2"] },
    { y: Y1, ids: ["1_0", "1_1", "1_2"] },
    { y: Y2, ids: ["2_0", "2_1", "2_2"] },
  ];
  const vLines = [
    { x: X0, ids: ["0_0", "1_0", "2_0"] },
    { x: X2, ids: ["0_2", "1_2", "2_2"] },
  ];

  const attachAnchor = (id, proj) => {
    const ax = proj.axis === "v" ? (Math.abs(proj.lineVal - corridorInfo.rightSpineX) < 4 ? X2 : X0) : proj.x;
    const ay = proj.axis === "h" ? proj.lineVal + laneOffset : proj.y;
    addNode(id, ax, ay);
    if (proj.axis === "h") {
      const line = hLines.reduce((best, l) => (Math.abs(l.y - ay) < Math.abs(best.y - ay) ? l : best), hLines[0]);
      line.ids.push(id);
    } else {
      const line = vLines.reduce((best, l) => (Math.abs(l.x - ax) < Math.abs(best.x - ax) ? l : best), vLines[0]);
      line.ids.push(id);
    }
  };

  attachAnchor("start", p1);
  attachAnchor("end", p2);

  // Connect nodes along each horizontal and vertical corridor line in sorted order
  for (const line of hLines) {
    line.ids.sort((a, b) => nodes.find((n) => n.id === a).x - nodes.find((n) => n.id === b).x);
    for (let i = 0; i < line.ids.length - 1; i += 1) {
      addEdge(line.ids[i], line.ids[i + 1]);
    }
  }
  for (const line of vLines) {
    line.ids.sort((a, b) => nodes.find((n) => n.id === a).y - nodes.find((n) => n.id === b).y);
    for (let i = 0; i < line.ids.length - 1; i += 1) {
      addEdge(line.ids[i], line.ids[i + 1]);
    }
  }

  // Dijkstra from "start" to "end"
  const dist = new Map(nodes.map((n) => [n.id, Infinity]));
  const prev = new Map();
  const visited = new Set();
  dist.set("start", 0);

  while (visited.size < nodes.length) {
    let u = null;
    let bestD = Infinity;
    for (const n of nodes) {
      if (!visited.has(n.id) && dist.get(n.id) < bestD) {
        bestD = dist.get(n.id);
        u = n.id;
      }
    }
    if (!u || u === "end") break;
    visited.add(u);
    for (const edge of adj.get(u) || []) {
      const alt = bestD + edge.w;
      if (alt < dist.get(edge.to)) {
        dist.set(edge.to, alt);
        prev.set(edge.to, u);
      }
    }
  }

  const pathNodes = [];
  let cur = "end";
  while (cur) {
    const node = nodes.find((n) => n.id === cur);
    if (node) pathNodes.unshift({ x: node.x, y: node.y });
    cur = prev.get(cur);
  }
  return pathNodes;
}

function buildCorridorPoints(fromRect, toRect, corridorInfo, passages, laneOffset = 0) {
  // Short direct internal passage for adjacent wing rooms
  if (isAdjacentPassage(fromRect.id, toRect.id, passages)) {
    const horizontalOverlap = Math.min(fromRect.x + fromRect.w, toRect.x + toRect.w) - Math.max(fromRect.x, toRect.x);
    const verticalOverlap = Math.min(fromRect.y + fromRect.h, toRect.y + toRect.h) - Math.max(fromRect.y, toRect.y);
    if (horizontalOverlap > 20 && Math.abs(fromRect.cy - toRect.cy) > Math.abs(fromRect.cx - toRect.cx)) {
      const topFirst = fromRect.cy <= toRect.cy;
      const p1 = topFirst ? fromRect.ports.bottom : fromRect.ports.top;
      const p2 = topFirst ? toRect.ports.top : toRect.ports.bottom;
      const x = (p1.x + p2.x) / 2 + laneOffset * 0.4;
      return [
        { x, y: p1.y },
        { x, y: p2.y },
      ];
    }
    const leftFirst = fromRect.cx <= toRect.cx;
    const p1 = leftFirst ? fromRect.ports.right : fromRect.ports.left;
    const p2 = leftFirst ? toRect.ports.left : toRect.ports.right;
    const y = (p1.y + p2.y) / 2 + laneOffset * 0.5;
    return [
      { x: p1.x, y },
      { x: p2.x, y },
    ];
  }

  const d1 = fromRect.door || { x: fromRect.cx, y: fromRect.cy };
  const d2 = toRect.door || { x: toRect.cx, y: toRect.cy };
  const p1 = projectDoorToCorridor(fromRect, corridorInfo);
  const p2 = projectDoorToCorridor(toRect, corridorInfo);
  const graphPts = findCorridorGraphPath(p1, p2, corridorInfo, laneOffset);

  return simplifyOrthogonalPoints([{ x: d1.x, y: d1.y }, ...graphPts, { x: d2.x, y: d2.y }]);
}

function buildCorridorRoute(fromRect, toRect, corridorInfo, passages, laneOffset = 0) {
  const pts = buildCorridorPoints(fromRect, toRect, corridorInfo, passages, laneOffset);
  const midIdx = Math.max(1, Math.floor(pts.length / 2));
  const a = pts[midIdx - 1];
  const b = pts[midIdx] || a;
  return {
    pts,
    d: buildRoundedOrthogonalPath(pts, 10),
    labelPos: {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
    },
  };
}

function appendPacketAnimation(group, pathD, color, durationSec = 3.2, radius = 3.2) {
  const circle = createSvgEl("circle", {
    r: String(radius),
    fill: "#FFFDF9",
    stroke: color,
    "stroke-width": "1.8",
  });
  const anim = createSvgEl("animateMotion", {
    dur: `${durationSec}s`,
    repeatCount: "indefinite",
    path: pathD,
  });
  circle.appendChild(anim);
  group.appendChild(circle);
}

const LABEL_OFFSETS = [
  [0, 0],
  [0, -22],
  [0, 22],
  [-36, 0],
  [36, 0],
  [0, -44],
  [0, 44],
  [-36, -22],
  [36, -22],
  [-36, 22],
  [36, 22],
  [-52, -44],
  [52, 44],
];

function rectsOverlap(a, b, pad = 6) {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

function placeLabelNonOverlapping(cx, cy, text, placedLabels, maxLen = 24, requireFreeSpot = false) {
  if (!text) return null;
  const labelText = text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
  const chipW = Math.max(44, labelText.length * 6.1 + 14);
  const chipH = 17;

  for (const [dx, dy] of LABEL_OFFSETS) {
    const lx = cx + dx;
    const ly = cy + dy;
    const box = {
      x: lx - chipW / 2,
      y: ly - chipH / 2,
      w: chipW,
      h: chipH,
    };
    if (!placedLabels.some((p) => rectsOverlap(box, p, 6))) {
      placedLabels.push(box);
      return { x: lx, y: ly, chipW, chipH, labelText };
    }
  }

  if (requireFreeSpot) return null;

  const fallbackBox = {
    x: cx - chipW / 2,
    y: cy + 44 - chipH / 2,
    w: chipW,
    h: chipH,
  };
  placedLabels.push(fallbackBox);
  return { x: cx, y: cy + 44, chipW, chipH, labelText };
}

function appendLabelChip(group, x, y, text, borderColor, placedLabels, opts = {}) {
  const placed = placeLabelNonOverlapping(
    x,
    y,
    text,
    placedLabels,
    opts.maxLen ?? 24,
    Boolean(opts.requireFreeSpot)
  );
  if (!placed) return;

  group.appendChild(
    createSvgEl("rect", {
      x: (placed.x - placed.chipW / 2).toFixed(1),
      y: (placed.y - placed.chipH / 2).toFixed(1),
      width: placed.chipW.toFixed(1),
      height: placed.chipH,
      rx: "8.5",
      fill: "rgba(255, 253, 249, 0.96)",
      stroke: borderColor,
      "stroke-width": "1",
    })
  );

  const textEl = createSvgEl("text", {
    x: placed.x.toFixed(1),
    y: (placed.y + 3.2).toFixed(1),
    "text-anchor": "middle",
    "font-size": "9.5",
    "font-weight": "700",
    "font-family": "Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    fill: "#1C1917",
  });
  textEl.textContent = placed.labelText;
  group.appendChild(textEl);
}

export function mountRelationsOverlay(svgEl, store, canvasApi) {
  let viewportGroup = null;
  let collabGroup = null;
  let collabRafId = null;
  let staticPlacedLabels = [];

  function ensureDefsAndViewport() {
    svgEl.innerHTML = "";
    const defs = createSvgEl("defs");

    const markers = [
      { id: "arrow-data-flow", color: "#D97706" },
      { id: "arrow-shared-infra", color: "#0F766E" },
      { id: "arrow-hub", color: "#6366F1" },
      { id: "arrow-delegation", color: "#3B82F6" },
    ];
    for (const m of markers) {
      const marker = createSvgEl("marker", {
        id: m.id,
        viewBox: "0 0 10 10",
        refX: "8",
        refY: "5",
        markerWidth: "5.5",
        markerHeight: "5.5",
        orient: "auto-start-reverse",
      });
      marker.appendChild(createSvgEl("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: m.color }));
      defs.appendChild(marker);
    }

    svgEl.appendChild(defs);

    viewportGroup = createSvgEl("g", { id: "svg-viewport" });
    syncTransform();
    svgEl.appendChild(viewportGroup);
  }

  function syncTransform() {
    if (!viewportGroup || !canvasApi.getTransform) return;
    const tf = canvasApi.getTransform();
    viewportGroup.setAttribute(
      "transform",
      `translate(${tf.panX.toFixed(2)}, ${tf.panY.toFixed(2)}) scale(${tf.scale.toFixed(4)})`
    );
  }

  function stairForTarget(activeFloor, targetFloor, stairsRects) {
    if (activeFloor === "ALL" || !stairsRects || stairsRects.size === 0) return null;
    if (stairsRects.has("elevator")) return stairsRects.get("elevator");
    if (activeFloor === "B1") return stairsRects.get("stairs:B1->1F") || null;
    if (activeFloor === "2F" || activeFloor === "3F") return stairsRects.get("stairs:2F->1F") || null;
    if (targetFloor === "B1") return stairsRects.get("stairs:1F->B1") || null;
    if (targetFloor === "2F" || targetFloor === "3F") return stairsRects.get("stairs:1F->2F") || null;
    return null;
  }

  function renderStaticLayers(state) {
    ensureDefsAndViewport();
    staticPlacedLabels = [];

    const activeFloor = state.activeFloor || "1F";
    const roomRects = canvasApi.getRoomRects();
    const hubRects = canvasApi.getHubRects();
    const stairsRects = canvasApi.getStairsRects ? canvasApi.getStairsRects() : new Map();
    const corridorInfo = canvasApi.getCorridorInfo();
    const passages = canvasApi.getInternalPassages ? canvasApi.getInternalPassages() : [];

    // Ghost rooms (folder not on this PC) get no relation lines.
    const allNodes = new Map([...[...roomRects.entries()].filter(([, r]) => !r.isGhost), ...hubRects.entries()]);
    if (allNodes.size === 0) return;

    const layers = state.layers || {};
    const selectedId = resolveFocusRoom(state);
    const hasFocus = Boolean(selectedId);

    const staticGroup = createSvgEl("g", { id: "svg-static-cables" });
    const stairCrossCounts = new Map(); // stairId -> { label, color, count }

    // 1) Project-to-project relations as Corridor Runners
    const relations = state.topology?.relations || [];
    relations.forEach((rel, idx) => {
      const isInfra = rel.type === "shared-infra";
      if (isInfra && !layers.sharedInfra) return;
      if (!isInfra && !layers.dataFlow) return;

      let fromRect = allNodes.get(rel.from);
      let toRect = allNodes.get(rel.to);
      let crossStair = null;

      if (activeFloor !== "ALL") {
        if (!fromRect && !toRect) return;
        if (!fromRect) {
          const fl = getRoomFloor(rel.from, state.topology, state.layout);
          crossStair = stairForTarget(activeFloor, fl, stairsRects);
          fromRect = crossStair;
        } else if (!toRect) {
          const fl = getRoomFloor(rel.to, state.topology, state.layout);
          crossStair = stairForTarget(activeFloor, fl, stairsRects);
          toRect = crossStair;
        }
      }
      if (!fromRect || !toRect) return;

      const touchesSelected = hasFocus && (rel.from === selectedId || rel.to === selectedId);
      const opacity = lineOpacity(hasFocus, touchesSelected);
      const color = isInfra ? "#0F766E" : "#D97706";
      const laneOffset = ((idx % 3) - 1) * 3.5;

      const { d, pts, labelPos } = buildCorridorRoute(fromRect, toRect, corridorInfo, passages, laneOffset);
      const group = createSvgEl("g", { opacity: String(opacity) });

      if (crossStair && (!hasFocus || touchesSelected)) {
        const key = `${crossStair.id}:rel`;
        const prev = stairCrossCounts.get(key) || {
          stair: crossStair,
          text: `${crossStair.shortLabel} 연결`,
          color,
          count: 0,
        };
        prev.count += 1;
        stairCrossCounts.set(key, prev);
      }

      // Wide translucent corridor runner carpet band
      group.appendChild(
        createSvgEl("path", {
          d,
          fill: "none",
          stroke: color,
          "stroke-width": touchesSelected ? "8" : "6.5",
          "stroke-opacity": "0.16",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        })
      );

      // Center directional line
      const pathAttrs = {
        d,
        fill: "none",
        stroke: color,
        "stroke-width": touchesSelected ? "2.3" : "1.7",
        "stroke-linecap": "round",
        "marker-end": isInfra ? "url(#arrow-shared-infra)" : "url(#arrow-data-flow)",
      };
      if (isInfra) pathAttrs["stroke-dasharray"] = "6 4";
      group.appendChild(createSvgEl("path", pathAttrs));

      if (touchesSelected) {
        appendPacketAnimation(group, d, color, isInfra ? 3.8 : 2.9, 3.5);
      }

      if (rel.label) {
        const titleEl = createSvgEl("title");
        titleEl.textContent = `${rel.from} → ${rel.to}: ${rel.label}`;
        group.appendChild(titleEl);
        // Only show floating label chip when a node is selected AND the corridor path is long enough not to collide with rooms
        let totalLen = 0;
        for (let i = 0; i < pts.length - 1; i += 1) {
          totalLen += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
        }
        if (touchesSelected && totalLen >= 75) {
          appendLabelChip(group, labelPos.x, labelPos.y, rel.label, color, staticPlacedLabels, {
            maxLen: 22,
            requireFreeSpot: true,
          });
        }
      }

      staticGroup.appendChild(group);
    });

    // 2) Hub links (Single Trunk Bus per hub + short room-entrance branches & port badges)
    const hubLinks = state.topology?.hub_links || [];
    const showHubLayer = Boolean(layers.hubs);
    const hubKindColors = {
      mcp: "#0284C7",
      skills: "#7C3AED",
      auth: "#D97706",
    };
    const hubLaneOffsets = {
      "hub:auth": -4,
      "hub:mcp": 0,
      "hub:skills": 4,
    };
    const hubShortTag = {
      mcp: "MCP",
      skills: "SKILLS",
      auth: "AUTH",
    };

    const groupedByHub = new Map();
    for (const hl of hubLinks) {
      const touchesSelected = hasFocus && (hl.from === selectedId || hl.to === selectedId);
      if (!showHubLayer && !touchesSelected) continue;
      if (!groupedByHub.has(hl.to)) groupedByHub.set(hl.to, []);
      groupedByHub.get(hl.to).push({ hl, touchesSelected });
    }

    for (const [hubId, entries] of groupedByHub.entries()) {
      const directHubRect = allNodes.get(hubId);
      const hubFloor = getRoomFloor(hubId, state.topology, state.layout);
      const crossHubStair = !directHubRect && activeFloor !== "ALL"
        ? stairForTarget(activeFloor, hubFloor, stairsRects)
        : null;
      const hubRect = directHubRect || crossHubStair;
      if (!hubRect) continue;

      const kind = entries[0].hl.kind || directHubRect?.hubKind || hubId.replace("hub:", "") || "mcp";
      const color = hubKindColors[kind] || "#6366F1";
      const laneOffset = hubLaneOffsets[hubId] ?? 0;

      // Deduplicate shared corridor trunk segments across all target rooms of this hub
      const trunkSegments = new Map();
      const branches = [];

      for (const { hl, touchesSelected } of entries) {
        const directTarget = allNodes.get(hl.from);
        const crossTargetStair = !directTarget && activeFloor !== "ALL"
          ? stairForTarget(activeFloor, getRoomFloor(hl.from, state.topology, state.layout), stairsRects)
          : null;
        const targetRect = directTarget || crossTargetStair;
        if (!targetRect) continue;
        // On non-hub floors, skip entries that don't touch this floor at all
        if (!directHubRect && !directTarget) continue;

        if ((crossHubStair || crossTargetStair) && (!hasFocus || touchesSelected)) {
          const st = crossHubStair || crossTargetStair;
          const key = `${st.id}:hub`;
          const prev = stairCrossCounts.get(key) || {
            stair: st,
            text: `${st.shortLabel} 허브`,
            color: "#6366F1",
            count: 0,
          };
          prev.count += 1;
          stairCrossCounts.set(key, prev);
        }

        const pts = buildCorridorPoints(hubRect, targetRect, corridorInfo, passages, laneOffset);
        if (pts.length < 2) continue;

        for (let i = 0; i < pts.length - 1; i += 1) {
          const a = pts[i];
          const b = pts[i + 1];
          const isFinalStub = i === pts.length - 2;
          if (isFinalStub) {
            branches.push({ hl, targetRect, a, b, pts, touchesSelected });
            continue;
          }
          const k1 = `${Math.round(a.x)},${Math.round(a.y)}`;
          const k2 = `${Math.round(b.x)},${Math.round(b.y)}`;
          const segKey = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
          const prevSeg = trunkSegments.get(segKey);
          trunkSegments.set(segKey, {
            a,
            b,
            active: (prevSeg?.active || false) || !hasFocus || touchesSelected,
            highlighted: (prevSeg?.highlighted || false) || touchesSelected,
          });
        }
      }

      // Draw shared trunk segments once
      for (const seg of trunkSegments.values()) {
        const segD = `M ${seg.a.x.toFixed(1)} ${seg.a.y.toFixed(1)} L ${seg.b.x.toFixed(1)} ${seg.b.y.toFixed(1)}`;
        const segOpacity = lineOpacity(hasFocus, seg.highlighted);
        const gSeg = createSvgEl("g", { opacity: String(segOpacity) });
        gSeg.appendChild(
          createSvgEl("path", {
            d: segD,
            fill: "none",
            stroke: color,
            "stroke-width": seg.highlighted ? "6.5" : "5",
            "stroke-opacity": "0.14",
            "stroke-linecap": "round",
          })
        );
        gSeg.appendChild(
          createSvgEl("path", {
            d: segD,
            fill: "none",
            stroke: color,
            "stroke-width": seg.highlighted ? "2.1" : "1.6",
            "stroke-dasharray": "5 3",
            "stroke-linecap": "round",
          })
        );
        staticGroup.appendChild(gSeg);
      }

      // Draw short branch stub + 1 compact badge just outside each target room's door/port
      for (const br of branches) {
        const opacity = lineOpacity(hasFocus, br.touchesSelected);
        const gBr = createSvgEl("g", { opacity: String(opacity) });
        const stubD = `M ${br.a.x.toFixed(1)} ${br.a.y.toFixed(1)} L ${br.b.x.toFixed(1)} ${br.b.y.toFixed(1)}`;
        gBr.appendChild(
          createSvgEl("path", {
            d: stubD,
            fill: "none",
            stroke: color,
            "stroke-width": br.touchesSelected ? "2.1" : "1.5",
            "stroke-linecap": "round",
            "marker-end": "url(#arrow-hub)",
          })
        );

        if (br.touchesSelected) {
          const fullD = buildRoundedOrthogonalPath(br.pts, 9);
          appendPacketAnimation(gBr, fullD, color, 2.6, 3);
        }

        if (!hasFocus || br.touchesSelected) {
          const count = br.hl.count || (br.hl.items || []).length;
          const badgeText = `${hubShortTag[kind] || kind.toUpperCase()} ${count}`;
          const portAnchor = getDoorExitPoint(br.targetRect, 14);
          const gBadge = createSvgEl("g", { opacity: br.touchesSelected ? "1" : "0.8" });
          staticGroup.appendChild(gBadge);
          appendLabelChip(gBadge, portAnchor.x, portAnchor.y, badgeText, color, staticPlacedLabels, {
            maxLen: 14,
            requireFreeSpot: !br.touchesSelected,
          });
        }

        staticGroup.appendChild(gBr);
      }
    }

    for (const item of stairCrossCounts.values()) {
      const anchor = getDoorExitPoint(item.stair, 14);
      const chipText = `${item.text} ${item.count}`;
      appendLabelChip(staticGroup, anchor.x, anchor.y, chipText, item.color, staticPlacedLabels, {
        maxLen: 16,
        requireFreeSpot: false,
      });
    }

    viewportGroup.appendChild(staticGroup);

    // 3) Collab layer container (updated dynamically by rAF)
    collabGroup = createSvgEl("g", { id: "svg-collab-beams" });
    viewportGroup.appendChild(collabGroup);
  }

  function renderCollabBeams(now) {
    if (!collabGroup) return;
    const state = store.getState();
    collabGroup.innerHTML = "";

    if (!state.layers?.collab) return;
    const links = state.agentLinks || [];
    if (links.length === 0) return;

    const chars = canvasApi.getCharacterPositions();
    const hubRects = canvasApi.getHubRects();
    const stairsRects = canvasApi.getStairsRects ? canvasApi.getStairsRects() : new Map();
    const activeFloor = state.activeFloor || "1F";
    const selectedSessionId = state.selectedSessionId;
    const selectedProjectId = state.selectedProjectId;
    const focusRoom = resolveFocusRoom(state);
    const hasFocus = Boolean(selectedSessionId || focusRoom || selectedProjectId?.startsWith("hub:"));

    const pulse = 0.5 + 0.5 * Math.sin(now / 260);
    const placedCollabLabels = [...staticPlacedLabels];

    links.forEach((link, idx) => {
      const fromChar = chars.get(link.from_session);
      if (!fromChar) return;
      const toChar = link.to_session ? chars.get(link.to_session) : null;

      let fromPos = null;
      let toPos = null;

      if (activeFloor === "ALL") {
        fromPos = { x: fromChar.x, y: fromChar.y - 10 };
        if (link.type === "hub-call") {
          const hubRect = hubRects.get(link.to_hub);
          if (hubRect) {
            toPos = hubRect.ports?.bottom || { x: hubRect.cx, y: hubRect.y + hubRect.h };
          }
        } else if (toChar) {
          toPos = { x: toChar.x, y: toChar.y };
        }
      } else {
        const fromFloor = fromChar.floor || getRoomFloor(fromChar.project, state.topology, state.layout);
        const toFloor =
          link.type === "hub-call"
            ? getRoomFloor(link.to_hub, state.topology, state.layout)
            : toChar
              ? toChar.floor || getRoomFloor(toChar.project, state.topology, state.layout)
              : null;

        if (fromFloor !== activeFloor && toFloor !== activeFloor) return;

        if (fromFloor === activeFloor) {
          fromPos = { x: fromChar.x, y: fromChar.y - 10 };
        } else {
          const st = stairForTarget(activeFloor, fromFloor, stairsRects);
          if (st) fromPos = { x: st.cx, y: st.cy };
        }

        if (toFloor === activeFloor) {
          if (link.type === "hub-call") {
            const hubRect = hubRects.get(link.to_hub);
            if (hubRect) toPos = hubRect.ports?.bottom || { x: hubRect.cx, y: hubRect.y + hubRect.h };
          } else if (toChar) {
            toPos = { x: toChar.x, y: toChar.y };
          }
        } else if (toFloor) {
          const st = stairForTarget(activeFloor, toFloor, stairsRects);
          if (st) toPos = { x: st.cx, y: st.cy };
        }
      }
      if (!fromPos || !toPos) return;

      const touchesFocus =
        link.from_session === selectedSessionId ||
        (focusRoom && (fromChar.project === focusRoom || toChar?.project === focusRoom)) ||
        link.to_session === selectedSessionId ||
        link.to_hub === selectedProjectId ||
        link.project === selectedProjectId;

      // Secretaries already walk every hub call; its beam only appears for the focused room.
      if (link.type === "hub-call" && !(hasFocus && touchesFocus)) return;
      const opacity = hasFocus ? (touchesFocus ? 1 : LINE_OPACITY.dimmed) : 0.55;
      const x1 = fromPos.x;
      const y1 = fromPos.y;
      const x2 = toPos.x;
      const y2 = link.type === "hub-call" ? toPos.y : toPos.y - 10;

      const dx = x2 - x1;
      const dy = y2 - y1;
      const dist = Math.hypot(dx, dy) || 1;
      const bend = (idx % 2 === 0 ? -1 : 1) * Math.min(58, Math.max(22, dist * 0.22));
      const nx = -dy / dist;
      const ny = dx / dist;
      const ctrlX = (x1 + x2) / 2 + nx * bend;
      const ctrlY = (y1 + y2) / 2 + ny * bend;

      const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      const color =
        link.type === "delegation"
          ? "#3B82F6"
          : link.type === "co-work"
          ? "#10A37F"
          : "#8B5CF6";

      const group = createSvgEl("g", { opacity: String(opacity) });

      group.appendChild(
        createSvgEl("path", {
          d,
          fill: "none",
          stroke: color,
          "stroke-width": String(4.5 + pulse * 1.8),
          "stroke-opacity": "0.22",
        })
      );

      const coreAttrs = {
        d,
        fill: "none",
        stroke: color,
        "stroke-width": "2.2",
        "stroke-dasharray": link.type === "hub-call" ? "5 4" : "8 4",
        "stroke-dashoffset": String(-((now / 28) % 24)),
      };
      if (link.type === "delegation") {
        coreAttrs["marker-end"] = "url(#arrow-delegation)";
      }
      group.appendChild(createSvgEl("path", coreAttrs));

      const t = (now / 1600 + idx * 0.27) % 1;
      const omt = 1 - t;
      const ox = omt * omt * x1 + 2 * omt * t * ctrlX + t * t * x2;
      const oy = omt * omt * y1 + 2 * omt * t * ctrlY + t * t * y2;
      group.appendChild(
        createSvgEl("circle", {
          cx: ox.toFixed(1),
          cy: oy.toFixed(1),
          r: "3.5",
          fill: "#FFFDF9",
          stroke: color,
          "stroke-width": "2",
        })
      );

      if (link.label && hasFocus && touchesFocus) {
        const mx = 0.25 * x1 + 0.5 * ctrlX + 0.25 * x2;
        const my = 0.25 * y1 + 0.5 * ctrlY + 0.25 * y2;
        appendLabelChip(group, mx, my, link.label, color, placedCollabLabels, {
          maxLen: hasFocus ? 24 : 16,
          requireFreeSpot: !hasFocus,
        });
      }

      collabGroup.appendChild(group);
    });
  }

  function collabLoop(now) {
    renderCollabBeams(now);
    collabRafId = requestAnimationFrame(collabLoop);
  }

  function render() {
    const state = store.getState();
    svgEl.style.opacity = state.editMode ? "0.25" : "";
    renderStaticLayers(state);
    renderCollabBeams(performance.now());
  }

  const unsubscribe = store.subscribe(() => {
    render();
  });

  const onResize = () => requestAnimationFrame(render);
  window.addEventListener("resize", onResize);

  let ro = null;
  if (typeof ResizeObserver !== "undefined" && svgEl.parentElement) {
    ro = new ResizeObserver(() => requestAnimationFrame(render));
    ro.observe(svgEl.parentElement);
  }

  requestAnimationFrame(render);
  collabRafId = requestAnimationFrame(collabLoop);

  return {
    render,
    syncTransform,
    destroy() {
      if (collabRafId !== null) cancelAnimationFrame(collabRafId);
      unsubscribe();
      window.removeEventListener("resize", onResize);
      if (ro) ro.disconnect();
    },
  };
}
