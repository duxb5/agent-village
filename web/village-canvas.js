import {
  AGENT_META,
  AGENT_TYPES,
  HUB_META,
  getRoomFloor,
  inferProjectSizeTier,
  isFilterActive,
  matchesProjectFilters,
} from "./store.js";
import {
  GRID_COLS,
  GRID_ROWS,
  PROP_CATALOG,
  resolveAllRooms,
  resolveRoomProps,
} from "./default-layout.js";
import { createLayoutEditor } from "./layout-editor.js";

// Rows 0-9: original artist sheet (verbatim). Rows 10-17: scripts/build_dororong_motion_sheet.py
// Bump SPRITE_VERSION on every sheet rebuild so browsers never pair a cached sheet with new cell sizes.
const SPRITE_VERSION = "motions-192-v4";
const SPRITE_URL = `/assets/sprites/dororong/spritesheet_motions.png?v=${SPRITE_VERSION}`;
const SPRITE_COLS = 8;
const SPRITE_CELL_W = 192; // half-size runtime sheet
const SPRITE_CELL_H = 208;
const FRAME_INTERVAL_MS = 140;
const TEN_MIN_MS = 10 * 60 * 1000;
// Rows 0,4,6,7,8 only have 6 drawn frames; cycling 8 made them blink empty.
const ROW_FRAME_COUNTS = [6, 8, 8, 8, 6, 8, 6, 6, 6, 8, 8, 6, 6, 6, 6, 6, 6, 6, 8, 8, 8, 8, 8, 8];
const MOTION_ROW = {
  sprint: 10,
  reading: 11,
  typing: 12,
  key: 13,
  snack: 14,
  cheer: 15,
  sweat: 16,
  confused: 17,
  courier: 18,
  dance: 19,
  carryBooks: 20,
  carryDisk: 21,
  carryKey: 22,
  carryLetter: 23,
};
// What a secretary carries home on its head, by errand source.
const CARRY_ROW = {
  "hub:skills": MOTION_ROW.carryBooks,
  "hub:mcp": MOTION_ROW.carryDisk,
  "hub:auth": MOTION_ROW.carryKey,
  link: MOTION_ROW.carryLetter,
};
const DELIVERED_ROW = 3; // original heart-bubble row: "here you go"
const SECRETARY_IDLE_ROWS = [0, 0, MOTION_ROW.snack, 6, MOTION_ROW.dance, MOTION_ROW.cheer];
// Secretary dororongs: the only ones that walk the corridors, and only for real events
// (a session calling a skill/MCP/auth hub, or one agent delegating to another room).
const SECRETARY_COUNT = 3;
const SECRETARY_SPEED_FACTOR = 0.85;
const SECRETARY_PAUSE_MS = 1100;
const HUB_JOB_COOLDOWN_MS = 15000; // one fetch per session+hub while the call keeps going
const LINK_JOB_COOLDOWN_MS = 22000;
const MAX_JOB_QUEUE = 6;
const DISPATCH_GAP_MS = 900; // secretaries leave one at a time so they never bunch up
const RUN_ROW = MOTION_ROW.sprint;
const HUB_ROW = {
  "hub:skills": MOTION_ROW.reading,
  "hub:mcp": MOTION_ROW.typing,
  "hub:auth": MOTION_ROW.key,
};
const SNACK_MS = 6500;
const ACTIVE_STATES = new Set(["thinking", "building", "waiting"]);
const RUN_SPEED = 170; // world px per second along corridors
const SNACK_GAP_MIN_MS = 25000;
const SNACK_GAP_MAX_MS = 60000;
const HUB_WORK = {
  "hub:mcp": { icon: "🔌", chip: "🔌 MCP 호출", place: "서버실" },
  "hub:skills": { icon: "📚", chip: "📚 스킬 열람", place: "도서관" },
  "hub:auth": { icon: "🔑", chip: "🔑 비밀 확인", place: "금고" },
};
// Per-agent cast sheets: one sheet per agent, one row per motion (see scripts/agent_cast.json and
// scripts/build_agent_sheets.py). Rows are third-party arca.live Dororong con loops, so the files are
// local-only (*.local.png/json); agents without them fall back to the built-in pixel sheet.
const CAST_DIR = "/assets/sprites/dororong";
const CAST_VERSION = "5"; // bump with every agent sheet change (v5: cell gutters cleared)
const CAST_AGENTS = ["claude", "codex", "antigravity", "muse"];
const CAST_SCALE = 1.2;
const CAST_SUB_SCALE = 0.75; // subagents are drawn smaller so rooms don't fill with look-alikes
// Overall Dororong size (agents, subagents, secretaries, stand-ins). 1.25 was only needed because crowded rooms
// shrank characters; with that shrink removed (AV-35) the user went back to 1 (2026-11-30).
const DORORONG_SIZE = 1;
// Editor slider on top of the default (layout.settings.charScale, 1..2).
function charSizeFactor(state) {
  const v = Number(state?.layout?.settings?.charScale);
  return DORORONG_SIZE * (Number.isFinite(v) ? Math.min(2, Math.max(1, v)) : 1);
}
const THINK_LONG_MS = 60 * 1000;
const IDLE_LONG_MS = 5 * 60 * 1000;
const SLEEP_DEEP_MS = 40 * 60 * 1000;
// Short-lived emotions layered over the state motion.
const EMOTES = {
  done: { ms: 3500, chip: "🎉 완료!", pixelRow: 15 },
  testPass: { ms: 4500, chip: "✅ 테스트 통과", pixelRow: 15 },
  testFail: { ms: 4500, chip: "💥 테스트 실패", pixelRow: 16 },
  send: { ms: 3200, chip: "📨 위임 보냄", pixelRow: 3 },
  recv: { ms: 3200, chip: "📥 위임 받음", pixelRow: 3 },
};
const TEST_CONTEXT_RE = /(pytest|unittest|jest|vitest|mocha|npm (run )?test|cargo test|go test|\btests?\b|test_|_test\b|\d+\s+(passed|failed)|테스트)/i;
const TEST_FAIL_RE = /(\b\d+\s+failed\b|\bFAILED\b|\bfailures?=\d|AssertionError|Traceback|테스트\s*실패|\bFAIL\b)/i;
const TEST_PASS_RE = /(\b\d+\s+passed\b|\bOK\b|all tests? pass|\bPASS(ED)?\b|테스트\s*통과)/i;
const prefersReducedMotion =
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const MIN_SCALE = 0.65;
const MAX_SCALE = 2.0;
const WALL_TOP_H = 14;

const STATE_TO_ROW = {
  idle: 0,
  sleeping: 6,
  thinking: 2,
  building: 7,
  waiting: MOTION_ROW.sweat,
  error: MOTION_ROW.confused,
  standby: 6,
};

// Architectural Floor Plan Blueprint v4 (normalized [0..1] inside availW x availH)
// 4 Zones: knowledge_core (Master Suite), utility (Service Line), studio (Creative Wing), standalone (Garden Annexes)
const FLOORPLAN_SLOTS = {
  // Zone 2: utility ("윤활유 · 설비실") — directly under top hubs
  "mcp-making": { nx: 0.025, ny: 0.19, nw: 0.21, nh: 0.165, doorSide: "top", zone: "utility" },
  Settings: { nx: 0.255, ny: 0.19, nw: 0.21, nh: 0.165, doorSide: "top", zone: "utility" },
  Automation: { nx: 0.485, ny: 0.19, nw: 0.21, nh: 0.165, doorSide: "top", zone: "utility" },

  // Zone 1: knowledge_core ("지식 코어 · 안방/서재") — shared-wall suite on left
  "personal-wiki": { nx: 0.025, ny: 0.405, nw: 0.165, nh: 0.28, doorSide: "top", zone: "knowledge_core" },
  "knowledge-inbox": { nx: 0.192, ny: 0.405, nw: 0.163, nh: 0.175, doorSide: "top", zone: "knowledge_core" },
  "personal-notes": { nx: 0.192, ny: 0.582, nw: 0.163, nh: 0.103, doorSide: "bottom", zone: "knowledge_core" },

  // Zone 3: studio ("스튜디오 · 작업실") — bottom-left to bottom-center wing
  "Agent visualization": { nx: 0.025, ny: 0.738, nw: 0.23, nh: 0.225, doorSide: "top", zone: "studio" },
  "sovits-control-bridge": { nx: 0.265, ny: 0.738, nw: 0.22, nh: 0.225, doorSide: "top", zone: "studio" },
  "streamdeck-setup": { nx: 0.495, ny: 0.738, nw: 0.20, nh: 0.225, doorSide: "top", zone: "studio" },

  // Zone 4: standalone ("독립 별채 · 개별 방") — separated garden annexes on right
  "household-double-entry-app": { nx: 0.755, ny: 0.21, nw: 0.225, nh: 0.23, doorSide: "left", zone: "standalone" },
  Korean: { nx: 0.755, ny: 0.485, nw: 0.225, nh: 0.20, doorSide: "left", zone: "standalone" },
  Travel: { nx: 0.755, ny: 0.73, nw: 0.225, nh: 0.19, doorSide: "left", zone: "standalone" },
};

const INTERNAL_PASSAGES = [
  ["personal-wiki", "knowledge-inbox"],
  ["personal-wiki", "personal-notes"],
  ["knowledge-inbox", "personal-notes"],
  ["Agent visualization", "sovits-control-bridge"],
  ["sovits-control-bridge", "streamdeck-setup"],
];

const FLOOR_PROP_SCALE = 1.58;
const FLOOR_CHAR_SCALE = 1.52;

const ELEVATOR_SLOT = { nx: 0.78, ny: 0.03, nw: 0.19, nh: 0.34, doorSide: "bottom" };

const FLOOR_LAYOUTS = {
  B1: {
    hubs: [
      { id: "hub:auth", nx: 0.03, ny: 0.03, nw: 0.23, nh: 0.34, kind: "auth", doorSide: "bottom" },
      { id: "hub:mcp", nx: 0.28, ny: 0.03, nw: 0.23, nh: 0.34, kind: "mcp", doorSide: "bottom" },
      { id: "hub:skills", nx: 0.53, ny: 0.03, nw: 0.23, nh: 0.34, kind: "skills", doorSide: "bottom" },
    ],
    rooms: {
      "mcp-making": { nx: 0.03, ny: 0.52, nw: 0.29, nh: 0.42, doorSide: "top", zone: "utility" },
      Settings: { nx: 0.355, ny: 0.52, nw: 0.29, nh: 0.42, doorSide: "top", zone: "utility" },
      Automation: { nx: 0.68, ny: 0.52, nw: 0.29, nh: 0.42, doorSide: "top", zone: "utility" },
    },
    elevator: {
      ...ELEVATOR_SLOT,
      floor: "B1",
      upFloor: "1F",
      downFloor: null,
    },
  },
  "1F": {
    entrance: { nx: 0.02, ny: 0.03, nw: 0.14, nh: 0.26 },
    lounge: { nx: 0.18, ny: 0.03, nw: 0.58, nh: 0.34, doorSide: "bottom" },
    rooms: {
      "personal-wiki": { nx: 0.02, ny: 0.44, nw: 0.23, nh: 0.50, doorSide: "top", zone: "knowledge_core" },
      "knowledge-inbox": { nx: 0.254, ny: 0.44, nw: 0.23, nh: 0.265, doorSide: "top", zone: "knowledge_core" },
      "personal-notes": { nx: 0.254, ny: 0.71, nw: 0.23, nh: 0.23, doorSide: "bottom", zone: "knowledge_core" },
      "Agent visualization": { nx: 0.53, ny: 0.44, nw: 0.44, nh: 0.245, doorSide: "top", zone: "studio" },
      "sovits-control-bridge": { nx: 0.53, ny: 0.705, nw: 0.225, nh: 0.235, doorSide: "top", zone: "studio" },
      "streamdeck-setup": { nx: 0.76, ny: 0.705, nw: 0.21, nh: 0.235, doorSide: "top", zone: "studio" },
    },
    elevator: {
      ...ELEVATOR_SLOT,
      floor: "1F",
      upFloor: "2F",
      downFloor: "B1",
    },
  },
  "2F": {
    rooms: {
      "household-double-entry-app": { nx: 0.03, ny: 0.03, nw: 0.355, nh: 0.37, doorSide: "bottom", zone: "standalone" },
      Korean: { nx: 0.405, ny: 0.03, nw: 0.355, nh: 0.37, doorSide: "bottom", zone: "standalone" },
      Travel: { nx: 0.03, ny: 0.53, nw: 0.36, nh: 0.41, doorSide: "top", zone: "standalone" },
    },
    elevator: {
      ...ELEVATOR_SLOT,
      floor: "2F",
      upFloor: "3F",
      downFloor: "1F",
    },
  },
  // 3F: local-only rooms (projects that exist only on some PCs). Rooms come from the shared layout.
  "3F": {
    rooms: {},
    elevator: {
      ...ELEVATOR_SLOT,
      floor: "3F",
      upFloor: null,
      downFloor: "2F",
    },
  },
};

function resolveSpriteRow(sessionState, updatedAt) {
  if (sessionState === "idle" && updatedAt) {
    const ts = Date.parse(updatedAt);
    if (!Number.isNaN(ts) && Date.now() - ts >= TEN_MIN_MS) {
      return STATE_TO_ROW.sleeping;
    }
  }
  return STATE_TO_ROW[sessionState] ?? STATE_TO_ROW.idle;
}

function resolveCharacterRow(char, now) {
  if (char.moving) return RUN_ROW;
  if (char.hubWorking) return HUB_ROW[char.activeHub];
  if (char.emote && now < char.emote.until) return char.emote.row;
  return resolveSpriteRow(char.state, char.updatedAt);
}

// Which cast row an agent shows right now. Emotes win, then state (with duration stages).
function resolveMotion(char, now) {
  if (char.isSubagent) return "sub";
  if (char.emote?.motion && now < char.emote.until) return char.emote.motion;
  const ageMs = char.updatedAt ? Date.now() - Date.parse(char.updatedAt) : 0;
  switch (char.state) {
    case "error":
      return (char.errorStreak || 0) >= 2 ? "errorBig" : "error";
    case "waiting":
      return "wait";
    case "thinking":
      return Date.now() - (char.stateSince || Date.now()) > THINK_LONG_MS ? "thinkLong" : "think";
    case "building":
      return "work";
    default:
      if (char.isRepresentative || Number.isNaN(ageMs)) return "idle";
      if (ageMs > SLEEP_DEEP_MS) return "sleepDeep";
      if (ageMs > TEN_MIN_MS) return "sleep";
      if (ageMs > IDLE_LONG_MS) return "idleLong";
      return "idle";
  }
}

// Stand-in character drawn in code when no sheet is installed (the release build ships without art).
// Keeps every motion readable: bob speed, eyes and a small mark change per motion key from resolveMotion.
export function blobPose(motion) {
  const m = String(motion || "idle");
  if (m === "run" || m === "carry") return { bob: 3, speed: 9, eyes: "open", mark: m === "carry" ? "paper" : "" };
  if (m.startsWith("sleep")) return { bob: 1, speed: 1.2, eyes: "closed", mark: "z" };
  if (m.startsWith("error") || m === "testFail") return { bob: 1.5, speed: 14, eyes: "x", mark: "!" , shake: true };
  if (m.startsWith("think")) return { bob: 1, speed: 2, eyes: "up", mark: "dots" };
  if (m === "work" || m === "sub") return { bob: 2.5, speed: 8, eyes: "open", mark: "" };
  if (m === "wait") return { bob: 1, speed: 2.5, eyes: "open", mark: "?" };
  if (m === "done" || m === "testPass" || m === "recv") return { bob: 3, speed: 6, eyes: "happy", mark: "star" };
  if (m === "send") return { bob: 2, speed: 5, eyes: "open", mark: "paper" };
  if (m === "idleLong") return { bob: 1, speed: 1.5, eyes: "half", mark: "" };
  return { bob: 1.5, speed: 2.5, eyes: "open", mark: "" };
}

export function drawBlobCharacter(ctx, cx, footY, size, color, motion, nowMs) {
  const pose = blobPose(motion);
  const t = nowMs / 1000;
  const wave = Math.sin(t * pose.speed);
  const bob = Math.abs(wave) * pose.bob * (size / 40);
  const squash = 1 + wave * 0.04;
  const w = size * 0.78 * squash;
  const h = size * 0.6 / squash;
  const x = cx + (pose.shake ? Math.sin(t * 40) * 1.2 : 0);
  const y = footY - h / 2 - bob;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(x, y, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fillStyle = "#FFF6EA";
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, size / 22);
  ctx.strokeStyle = color;
  ctx.stroke();
  // cheeks
  ctx.fillStyle = "rgba(244, 143, 177, 0.45)";
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(x + s * w * 0.27, y + h * 0.12, w * 0.07, h * 0.06, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // eyes
  const ex = w * 0.16;
  const ey = y - h * 0.04 + (pose.eyes === "up" ? -h * 0.06 : 0);
  const r = Math.max(1.4, size / 20);
  ctx.strokeStyle = "#3F3A36";
  ctx.fillStyle = "#3F3A36";
  ctx.lineWidth = Math.max(1.2, size / 30);
  for (const s of [-1, 1]) {
    const px = x + s * ex;
    ctx.beginPath();
    if (pose.eyes === "closed" || pose.eyes === "half") {
      ctx.moveTo(px - r, ey);
      ctx.lineTo(px + r, ey);
      ctx.stroke();
    } else if (pose.eyes === "happy") {
      ctx.arc(px, ey + r * 0.5, r, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
    } else if (pose.eyes === "x") {
      ctx.moveTo(px - r, ey - r); ctx.lineTo(px + r, ey + r);
      ctx.moveTo(px + r, ey - r); ctx.lineTo(px - r, ey + r);
      ctx.stroke();
    } else {
      ctx.arc(px, ey, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // mark above the head
  const topY = y - h / 2 - size * 0.12;
  ctx.fillStyle = color;
  ctx.font = `700 ${Math.round(size * 0.3)}px Pretendard, -apple-system, 'Segoe UI', sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  if (pose.mark === "dots") {
    const n = 1 + (Math.floor(t * 2) % 3);
    for (let i = 0; i < n; i += 1) {
      ctx.beginPath();
      ctx.arc(x - size * 0.12 + i * size * 0.12, topY, Math.max(1.5, size / 24), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (pose.mark === "z") {
    ctx.fillText(Math.floor(t) % 2 ? "z" : "Z", x + w * 0.35, topY + size * 0.05);
  } else if (pose.mark === "star") {
    ctx.fillText("✦", x + w * 0.38, topY + size * 0.08);
  } else if (pose.mark === "paper") {
    ctx.fillStyle = "#FFFFFF";
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.fillRect(x - size * 0.14, y - h * 0.05, size * 0.28, size * 0.2);
    ctx.strokeRect(x - size * 0.14, y - h * 0.05, size * 0.28, size * 0.2);
  } else if (pose.mark) {
    ctx.fillText(pose.mark, x + w * 0.38, topY + size * 0.08);
  }
  ctx.restore();
}

function trailingErrors(history, state) {
  let n = state === "error" ? 1 : 0;
  const list = Array.isArray(history) ? history : [];
  for (let i = list.length - 1; i >= 0 && list[i]?.state === "error"; i -= 1) n += 1;
  return state === "error" ? Math.max(1, n - 1) : 0; // the latest history entry is the current state
}

function setEmote(char, motion, now) {
  const spec = EMOTES[motion];
  if (spec) char.emote = { motion, row: spec.pixelRow, until: now + spec.ms, chip: spec.chip };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(ctx, text, maxWidth, maxLines = 2) {
  if (!text) return [];
  const raw = String(text).replace(/\s+/g, " ").trim();
  if (!raw) return [];

  const lines = [];
  let current = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current.length > 0) {
      lines.push(current);
      current = ch;
      if (lines.length === maxLines) {
        let last = lines[maxLines - 1];
        while (last.length > 1 && ctx.measureText(last + "…").width > maxWidth) {
          last = last.slice(0, -1);
        }
        lines[maxLines - 1] = last + "…";
        return lines;
      }
    } else {
      current = test;
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

function makeRoomRect(id, x, y, w, h, opts = {}) {
  const doorSide = opts.doorSide || "top";
  let doorX = x + w / 2;
  let doorY = y + WALL_TOP_H;
  if (doorSide === "bottom") {
    doorX = x + w / 2;
    doorY = y + h;
  } else if (doorSide === "left") {
    doorX = x;
    doorY = y + WALL_TOP_H + (h - WALL_TOP_H) * 0.52;
  } else if (doorSide === "right") {
    doorX = x + w;
    doorY = y + WALL_TOP_H + (h - WALL_TOP_H) * 0.52;
  }

  return {
    id,
    x,
    y,
    w,
    h,
    cx: x + w / 2,
    cy: y + h / 2,
    isLounge: Boolean(opts.isLounge),
    isEntrance: Boolean(opts.isEntrance),
    isHub: Boolean(opts.isHub),
    isGhost: Boolean(opts.isGhost),
    hubKind: opts.hubKind || "",
    doorSide,
    door: { x: doorX, y: doorY },
    ports: {
      top: { x: x + w / 2, y },
      bottom: { x: x + w / 2, y: y + h },
      left: { x, y: y + h / 2 },
      right: { x: x + w, y: y + h / 2 },
    },
  };
}

export function mountVillageCanvas(canvasEl, store) {
  const ctx = canvasEl.getContext("2d");
  const container = canvasEl.parentElement;

  let width = 960;
  let height = 700;
  let dpr = window.devicePixelRatio || 1;

  // Zoom & Pan state
  let scale = 1;
  let panX = 0;
  let panY = 0;
  let transformListener = null;

  // Sprite sheet loading
  const spriteImg = new Image();
  let spriteReady = false;
  let spriteFailed = false;
  spriteImg.onload = () => {
    spriteReady = spriteImg.naturalWidth > 0 && spriteImg.naturalHeight > 0;
  };
  spriteImg.onerror = () => {
    spriteFailed = true;
    spriteReady = false;
  };
  spriteImg.src = SPRITE_URL;

  const castSheets = {};
  const loadCast = (agent) => {
    const entry = { ready: false, img: null, manifest: null };
    castSheets[agent] = entry;
    fetch(`${CAST_DIR}/agent_${agent}.local.json?v=${CAST_VERSION}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((manifest) => {
        if (!manifest?.rows) return;
        const img = new Image();
        img.onload = () => {
          entry.img = img;
          entry.manifest = manifest;
          entry.ready = img.naturalWidth > 0;
        };
        img.src = `${CAST_DIR}/agent_${agent}.local.png?v=${CAST_VERSION}`;
      })
      .catch(() => {});
  };
  // Sheets are local-only; ask the server which exist so a PC without them logs no 404s (D6).
  fetch("/api/casts", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : { agents: [] }))
    .then((data) => (data.agents || []).filter((a) => CAST_AGENTS.includes(a)).forEach(loadCast))
    .catch(() => {});

  function castFor(char) {
    const entry = castSheets[char.agent];
    return entry?.ready ? entry : null;
  }

  // Hand-drawn furniture prop atlas (assets/props/furniture_atlas.png + .json).
  // Built from assets/props/sheets/*.png via scripts/build_furniture_atlas.py.
  const PROP_OUTLINE = "#3D2E28";
  const furnitureAtlas = { ready: false, img: null, props: null };
  fetch("/assets/props/furniture_atlas.json?v=1", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : null))
    .then((manifest) => {
      if (!manifest?.props) return;
      const img = new Image();
      img.onload = () => {
        furnitureAtlas.img = img;
        furnitureAtlas.props = manifest.props;
        furnitureAtlas.ready = img.naturalWidth > 0;
      };
      img.src = `/assets/props/furniture_atlas.png?v=${manifest.revision || manifest.version || 1}`;
    })
    .catch(() => {});

  function drawSoftShadow(cx, cy, rx, ry) {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(2, rx), Math.max(1.5, ry), 0, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(61, 46, 40, 0.13)";
    ctx.fill();
    ctx.restore();
  }

  function drawSoftRect(x, y, w, h, r, fill, opts = {}) {
    const { outline = PROP_OUTLINE, lw = 1.35, shadow = false } = opts;
    if (shadow) {
      drawSoftShadow(x + w / 2 + 1, y + h + 1, w * 0.48, Math.max(3, h * 0.18));
    }
    drawRoundedRect(ctx, x, y, w, h, r);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (outline && lw > 0) {
      ctx.strokeStyle = outline;
      ctx.lineWidth = lw;
      ctx.lineJoin = "round";
      ctx.stroke();
    }
  }

  function drawAtlasProp(id, x, y, opts = {}) {
    if (!furnitureAtlas.ready || !furnitureAtlas.props?.[id]) return false;
    const rec = furnitureAtlas.props[id];
    const fScale = isFloorView() && !opts.noFloorScale ? (opts.floorScale ?? FLOOR_PROP_SCALE) : 1;
    let dw = (opts.w || 0) * fScale;
    let dh = (opts.h || 0) * fScale;
    if (dw && !dh) dh = (rec.h * dw) / rec.w;
    else if (dh && !dw) dw = (rec.w * dh) / rec.h;
    else if (!dw && !dh) {
      dw = rec.w * 0.35 * fScale;
      dh = rec.h * 0.35 * fScale;
    }
    const maxW = opts.maxW !== undefined ? opts.maxW : dw;
    const maxH = opts.maxH !== undefined ? opts.maxH * fScale : dh;
    const fitScale = Math.max(0, Math.min(1, maxW / Math.max(1, dw), maxH / Math.max(1, dh)));
    dw *= fitScale;
    dh *= fitScale;
    const dx = opts.anchor === "center" ? x - dw / 2 : opts.anchor === "tr" ? x - dw : x;
    const dy = opts.anchor === "center" ? y - dh / 2 : opts.anchor === "bl" ? y - dh : y;

    ctx.save();
    if (opts.alpha !== undefined) ctx.globalAlpha *= opts.alpha;
    if (opts.shadow !== false) {
      drawSoftShadow(dx + dw / 2, dy + dh * 0.88, dw * 0.42, Math.max(3, dh * 0.15));
    }
    if (opts.flipX) {
      ctx.translate(dx + dw, dy);
      ctx.scale(-1, 1);
      ctx.drawImage(furnitureAtlas.img, rec.x, rec.y, rec.w, rec.h, 0, 0, dw, dh);
    } else {
      ctx.drawImage(furnitureAtlas.img, rec.x, rec.y, rec.w, rec.h, dx, dy, dw, dh);
    }
    ctx.restore();
    return { dx, dy, dw, dh };
  }

  const propHitBoxes = [];
  let resolvedFloorRooms = [];
  let gridMetrics = {
    padX: 20,
    padTop: 12,
    availW: 912,
    availH: 640,
    cellW: 912 / GRID_COLS,
    cellH: 640 / GRID_ROWS,
  };

  function drawDeclarativeProps(rect, roomId, state) {
    const props = resolveRoomProps(roomId, state.layout, state.topology);
    props.sort((a, b) => (a.z ?? 10) - (b.z ?? 10));
    const floorTop = rect.y + WALL_TOP_H;
    const floorH = Math.max(20, rect.h - WALL_TOP_H);
    const maxPropW = rect.w * 0.88;
    const maxPropH = floorH * 0.88;

    for (const item of props) {
      const meta = PROP_CATALOG[item.propId];
      const baseW = meta?.defaultW || 40;
      const itemScale = Math.max(0.5, Math.min(2.0, Number(item.scale) || 1.0));
      const targetW = baseW * itemScale;
      const cx = rect.x + (item.rx ?? 0.5) * rect.w;
      const cy = floorTop + (item.ry ?? 0.5) * floorH;

      const box = drawAtlasProp(item.propId, cx, cy, {
        w: targetW,
        maxW: maxPropW,
        maxH: maxPropH / FLOOR_PROP_SCALE,
        anchor: "center",
        flipX: Boolean(item.flipX),
        shadow: meta?.isRug ? false : undefined,
      });

      if (box) {
        propHitBoxes.push({
          roomId,
          uid: item.uid,
          propId: item.propId,
          x: box.dx,
          y: box.dy,
          w: box.dw,
          h: box.dh,
          rx: item.rx,
          ry: item.ry,
          scale: itemScale,
          flipX: Boolean(item.flipX),
          z: item.z ?? 10,
        });
      } else {
        const fw = Math.min(targetW * FLOOR_PROP_SCALE, maxPropW);
        const fh = Math.min(fw * 0.7, maxPropH);
        const dx = cx - fw / 2;
        const dy = cy - fh / 2;
        drawSoftRect(dx, dy, fw, fh, 5, "#EDE4D7");
        propHitBoxes.push({
          roomId,
          uid: item.uid,
          propId: item.propId,
          x: dx,
          y: dy,
          w: fw,
          h: fh,
          rx: item.rx,
          ry: item.ry,
          scale: itemScale,
          flipX: Boolean(item.flipX),
          z: item.z ?? 10,
        });
      }
    }
  }

  // Delegation links already on screen when the page opened should not all fire "send" at once.
  const seenDelegations = new Set();
  let delegationsPrimed = false;

  const roomRects = new Map();
  const hubRects = new Map();
  const stairsRects = new Map();
  const secretaries = [];
  const jobQueue = [];
  const lastJobAt = new Map();
  let lastDispatchAt = -Infinity;
  let currentFloor = store.getState().activeFloor || "1F";
  const isFloorView = () => currentFloor !== "ALL";
  let hasEntrance = false;
  let entranceRect = { x: 24, y: 14, w: 80, h: 86 };
  let corridorInfo = {
    topCorridorY: 130,
    midCorridorY: 460,
    leftSpineX: 360,
    rightSpineX: 640,
    centerSpineX: 500,
    rowCorridorsY: [],
    hubCorridorY: 130,
    loungeCorridorY: 460,
    branches: [],
    padX: 24,
    padTop: 14,
    availW: 912,
    availH: 640,
    worldW: 960,
    worldH: 700,
  };

  // Character runtime state with waypoint queue
  const charInstances = new Map();
  if (store.getState().isDemo) {
    window.__villageChars = charInstances; // demo-only inspection hooks
    window.__villageMotion = (char) => resolveMotion(char, performance.now());
  }
  let drawOrderChars = [];

  let rafId = null;
  let lastFrameTime = performance.now();
  let spriteFrame = 0;
  let frameAccMs = 0;
  let hoveredKey = null;

  // Panning pointer state
  let isPointerDown = false;
  let isPanning = false;
  let panStartX = 0;
  let panStartY = 0;
  let panOriginX = 0;
  let panOriginY = 0;

  function emitTransform() {
    if (transformListener) {
      transformListener(getTransform());
    }
  }

  function clampPan() {
    const scaledW = width * scale;
    const scaledH = height * scale;
    const margin = 120;
    const minX = Math.min(margin, width - scaledW - margin);
    const maxX = Math.max(width - margin, margin);
    const minY = Math.min(margin, height - scaledH - margin);
    const maxY = Math.max(height - margin, margin);
    panX = Math.max(minX, Math.min(maxX, panX));
    panY = Math.max(minY, Math.min(maxY, panY));
  }

  function setZoom(nextScale, pivotX = width / 2, pivotY = height / 2) {
    const clamped = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
    if (Math.abs(clamped - scale) < 0.001) return;
    const worldX = (pivotX - panX) / scale;
    const worldY = (pivotY - panY) / scale;
    scale = clamped;
    panX = pivotX - worldX * scale;
    panY = pivotY - worldY * scale;
    clampPan();
    emitTransform();
  }

  function zoomBy(delta) {
    setZoom(scale + delta, width / 2, height / 2);
  }

  function resetZoom() {
    scale = 1;
    panX = 0;
    panY = 0;
    emitTransform();
  }

  function getTransform() {
    return { scale, panX, panY, worldW: width, worldH: height };
  }

  function resize() {
    if (!container) return;
    const rect = container.getBoundingClientRect();
    width = Math.max(480, Math.floor(rect.width));
    height = Math.max(360, Math.floor(rect.height));
    dpr = window.devicePixelRatio || 1;
    canvasEl.width = Math.floor(width * dpr);
    canvasEl.height = Math.floor(height * dpr);
    canvasEl.style.width = `${width}px`;
    canvasEl.style.height = `${height}px`;
    computeLayout(store.getState());
    clampPan();
    emitTransform();
  }

  function computeLayout(state) {
    const prevFloor = currentFloor;
    roomRects.clear();
    hubRects.clear();
    stairsRects.clear();
    currentFloor = state.activeFloor || "1F";
    const floorChanged = prevFloor !== currentFloor;

    const projects = state.topology?.projects || [];
    const hubs = state.topology?.hubs || [
      { id: "hub:mcp", name: HUB_META["hub:mcp"].name, kind: "mcp", items: [] },
      { id: "hub:skills", name: HUB_META["hub:skills"].name, kind: "skills", items: [] },
      { id: "hub:auth", name: HUB_META["hub:auth"].name, kind: "auth", items: [] },
    ];
    const hubsById = new Map(hubs.map((h) => [h.id, h]));

    const padX = 20;
    const padTop = 12;
    const padBottom = 42;
    const availW = Math.max(440, width - padX * 2);
    const availH = Math.max(420, height - padTop - padBottom);

    const px = (nx) => Math.round(padX + nx * availW);
    const py = (ny) => Math.round(padTop + ny * availH);
    const pw = (nw) => Math.round(nw * availW);
    const ph = (nh) => Math.round(nh * availH);

    if (currentFloor !== "ALL") {
      const floorSpec = FLOOR_LAYOUTS[currentFloor] || FLOOR_LAYOUTS["1F"];
      const cellW = availW / GRID_COLS;
      const cellH = availH / GRID_ROWS;
      gridMetrics = { padX, padTop, availW, availH, cellW, cellH };

      hasEntrance = false;

      const resolved = resolveAllRooms(projects, state.layout, state.topology);
      const floorRooms = resolved?.byFloor?.[currentFloor] || [];
      resolvedFloorRooms = floorRooms;

      let loungeRect = null;
      for (const spec of floorRooms) {
        const rx = Math.round(padX + spec.gx * cellW);
        const ry = Math.round(padTop + spec.gy * cellH);
        const rw = Math.round(spec.gw * cellW);
        const rh = Math.round(spec.gh * cellH);

        if (spec.isHub) {
          const hub = hubsById.get(spec.id);
          hubRects.set(
            spec.id,
            makeRoomRect(spec.id, rx, ry, rw, rh, {
              isHub: true,
              hubKind: hub?.kind || spec.id.replace("hub:", ""),
              doorSide: spec.doorSide || "bottom",
            })
          );
        } else if (spec.isLounge) {
          loungeRect = makeRoomRect("Lounge", rx, ry, rw, rh, {
            isLounge: true,
            doorSide: spec.doorSide || "bottom",
          });
          roomRects.set("Lounge", loungeRect);
        } else if (spec.isEntrance) {
          roomRects.set(
            "Entrance",
            makeRoomRect("Entrance", rx, ry, rw, rh, {
              isEntrance: true,
              doorSide: spec.doorSide || "bottom",
            })
          );
        } else {
          const proj = projects.find((p) => p.id === spec.id);
          roomRects.set(
            spec.id,
            makeRoomRect(spec.id, rx, ry, rw, rh, {
              doorSide: spec.doorSide || "top",
              zone: proj?.zone || "standalone",
              isGhost: Boolean(spec.ghost),
            })
          );
        }
      }

      if (floorSpec.elevator) {
        const elv = floorSpec.elevator;
        const gap = 6;
        const cabW = Math.round(Math.max(84, Math.min(114, availW * 0.115)));
        const panelW = Math.round(Math.max(30, Math.min(38, cabW * 0.33)));
        const totalW = cabW + gap + panelW;
        const cabH = Math.round(Math.min(totalW * 1.04, ph(0.26)));
        const ex = px(0.97) - totalW;
        const ey = py(0.03);
        const panelX = ex + cabW + gap;
        const panelH = Math.min(cabH - 22, 84);
        const panelY = ey + Math.round((cabH - panelH) / 2) + 8;
        const btnPad = 4;
        const btnGap = 5;
        const btnW = panelW - btnPad * 2;
        const btnH = Math.max(24, Math.floor((panelH - btnPad * 2 - btnGap) / 2));
        const upBtn = {
          x: panelX + btnPad,
          y: panelY + btnPad,
          w: btnW,
          h: btnH,
        };
        const downBtn = {
          x: panelX + btnPad,
          y: panelY + btnPad + btnH + btnGap,
          w: btnW,
          h: btnH,
        };
        const cabRect = makeRoomRect("elevator", ex, ey, cabW, cabH, {
          doorSide: elv.doorSide || "bottom",
        });
        stairsRects.set("elevator", {
          ...cabRect,
          isElevator: true,
          isStair: true,
          floor: elv.floor,
          upFloor: elv.upFloor,
          downFloor: elv.downFloor,
          shortLabel: "ELV",
          panelRect: { x: panelX, y: panelY, w: panelW, h: panelH },
          upBtn,
          downBtn,
        });
      }

      if (currentFloor === "B1") {
        const midY = py(0.445);
        corridorInfo = {
          floor: "B1",
          topCorridorY: midY,
          upperMidCorridorY: midY,
          lowerCorridorY: midY,
          midCorridorY: midY,
          leftOuterSpineX: px(0.02),
          midLeftSpineX: px(0.50),
          leftSpineX: px(0.02),
          rightSpineX: px(0.84),
          centerSpineX: px(0.50),
          rowCorridorsY: [midY],
          hubCorridorY: midY,
          loungeCorridorY: midY,
          verticalCorridorsX: [px(0.02), px(0.50), px(0.84)],
          houseRightX: px(0.985),
          houseBottomY: py(0.97),
          px,
          py,
          pw,
          ph,
          padX,
          padTop,
          availW,
          availH,
          worldW: width,
          worldH: height,
        };
      } else if (currentFloor === "1F") {
        const topCorridorY = py(0.405);
        const lowerCorridorY = py(0.965);
        corridorInfo = {
          floor: "1F",
          topCorridorY,
          upperMidCorridorY: topCorridorY,
          lowerCorridorY,
          midCorridorY: lowerCorridorY,
          leftOuterSpineX: px(0.012),
          midLeftSpineX: px(0.506),
          leftSpineX: px(0.012),
          rightSpineX: px(0.982),
          centerSpineX: px(0.506),
          rowCorridorsY: [topCorridorY, lowerCorridorY],
          hubCorridorY: topCorridorY,
          loungeCorridorY: topCorridorY,
          verticalCorridorsX: [px(0.012), px(0.506), px(0.982)],
          loungeRect,
          houseRightX: px(0.988),
          houseBottomY: py(0.98),
          px,
          py,
          pw,
          ph,
          padX,
          padTop,
          availW,
          availH,
          worldW: width,
          worldH: height,
        };
      } else {
        // 2F / 3F
        const midY = py(0.465);
        const hasTerrace = currentFloor === "2F";
        corridorInfo = {
          floor: currentFloor,
          topCorridorY: midY,
          upperMidCorridorY: midY,
          lowerCorridorY: midY,
          midCorridorY: midY,
          leftOuterSpineX: px(0.02),
          midLeftSpineX: px(0.40),
          leftSpineX: px(0.02),
          rightSpineX: px(0.84),
          centerSpineX: px(0.40),
          rowCorridorsY: [midY],
          hubCorridorY: midY,
          loungeCorridorY: midY,
          verticalCorridorsX: [px(0.02), px(0.40), px(0.84)],
          houseRightX: px(0.985),
          houseBottomY: py(0.97),
          terraceX: hasTerrace ? px(0.42) : 0,
          terraceY: hasTerrace ? py(0.53) : 0,
          terraceW: hasTerrace ? pw(0.55) : 0,
          terraceH: hasTerrace ? ph(0.41) : 0,
          px,
          py,
          pw,
          ph,
          padX,
          padTop,
          availW,
          availH,
          worldW: width,
          worldH: height,
        };
      }

      syncCharacters(state);

      if (secretaries.length > 0) {
        const loungeRect = roomRects.get("Lounge");
        const fallbackRect =
          loungeRect ||
          stairsRects.get("elevator") ||
          Array.from(roomRects.values())[0];
        for (const sec of secretaries) {
          if (sec.phase === "idle" || (floorChanged && sec.phase === "returning")) {
            sec.homeX = null;
            sec.homeY = null;
          }
        }
        for (const sec of secretaries) {
          if (!fallbackRect) continue;
          const slotIdx = Number.isFinite(sec.idx) ? sec.idx : 0;
          if (sec.phase === "idle" || (floorChanged && sec.phase === "returning")) {
            sec.waypoints = [];
            sec.phase = "idle";
            sec.job = null;
            sec.location = fallbackRect.id;
            if (loungeRect) {
              const spot = loungeSpot(slotIdx, state.layout);
              sec.x = spot.x;
              sec.y = spot.y;
              sec.homeX = spot.x;
              sec.homeY = spot.y;
            } else {
              sec.x = fallbackRect.cx + (slotIdx - 1) * 26;
              sec.y = fallbackRect.cy;
              sec.homeX = sec.x;
              sec.homeY = sec.y;
            }
            sec.targetX = sec.x;
            sec.targetY = sec.y;
          } else if (floorChanged) {
            sec.waypoints = [];
            const anchor = resolveFloorTarget(sec.location || fallbackRect.id);
            if (anchor.rect) {
              sec.location = anchor.id;
              sec.x = anchor.rect.cx;
              sec.y = anchor.rect.cy;
              sec.targetX = sec.x;
              sec.targetY = sec.y;
            }
          }
        }
      }
      return;
    }

    hasEntrance = true;

    // 1) Top Entrance Gate + 3 Hub Rooms (Auth near Entrance, MCP center, Skills right)
    entranceRect = {
      x: px(0.005),
      y: py(0.005),
      w: pw(0.098),
      h: ph(0.13),
    };

    const topHubSpecs = [
      { id: "hub:auth", nx: 0.12, ny: 0.0, nw: 0.25, nh: 0.135, kind: "auth" },
      { id: "hub:mcp", nx: 0.39, ny: 0.0, nw: 0.29, nh: 0.135, kind: "mcp" },
      { id: "hub:skills", nx: 0.70, ny: 0.0, nw: 0.30, nh: 0.135, kind: "skills" },
    ];
    for (const spec of topHubSpecs) {
      const hub = hubsById.get(spec.id);
      hubRects.set(
        spec.id,
        makeRoomRect(spec.id, px(spec.nx), py(spec.ny), pw(spec.nw), ph(spec.nh), {
          isHub: true,
          hubKind: hub?.kind || spec.kind,
          doorSide: "bottom",
        })
      );
    }

    // 2) Central Main Living Room (Lounge)
    const loungeRect = makeRoomRect("Lounge", px(0.395), py(0.405), pw(0.30), ph(0.28), {
      isLounge: true,
      doorSide: "top",
    });
    roomRects.set("Lounge", loungeRect);

    // 3) Project Rooms in Architectural Wings with Tiered Sizes (Lv.1..Lv.5)
    const unplaced = [];
    for (const proj of projects) {
      const slot = FLOORPLAN_SLOTS[proj.id];
      if (slot) {
        roomRects.set(
          proj.id,
          makeRoomRect(proj.id, px(slot.nx), py(slot.ny), pw(slot.nw), ph(slot.nh), {
            doorSide: slot.doorSide,
            zone: slot.zone,
          })
        );
      } else {
        unplaced.push(proj);
      }
    }

    // Fallback placement for any unknown extra projects
    if (unplaced.length > 0) {
      unplaced.forEach((proj, idx) => {
        const rx = px(0.755 + (idx % 2) * 0.115);
        const ry = py(0.935 + Math.floor(idx / 2) * 0.08);
        roomRects.set(
          proj.id,
          makeRoomRect(proj.id, rx, ry, pw(0.11), ph(0.075), {
            doorSide: "left",
            zone: "standalone",
          })
        );
      });
    }

    const topCorridorY = py(0.162);
    const upperMidCorridorY = py(0.380);
    const lowerCorridorY = py(0.712);
    const leftOuterSpineX = px(0.012);
    const midLeftSpineX = px(0.375);
    const rightSpineX = px(0.715);
    const annexBranchYs = [py(0.325), py(0.585), py(0.825)];

    corridorInfo = {
      topCorridorY,
      upperMidCorridorY,
      lowerCorridorY,
      midCorridorY: lowerCorridorY,
      leftOuterSpineX,
      midLeftSpineX,
      leftSpineX: leftOuterSpineX,
      rightSpineX,
      centerSpineX: midLeftSpineX,
      annexBranchYs,
      hubCorridorY: topCorridorY,
      rowCorridorsY: [topCorridorY, upperMidCorridorY, lowerCorridorY],
      loungeCorridorY: upperMidCorridorY,
      verticalCorridorsX: [leftOuterSpineX, midLeftSpineX, rightSpineX],
      loungeRect,
      houseRightX: px(0.722),
      houseBottomY: py(0.982),
      hubBottomY: py(0.145),
      gardenX: px(0.728),
      gardenY: py(0.178),
      gardenW: pw(0.272),
      gardenH: ph(0.805),
      px,
      py,
      pw,
      ph,
      padX,
      padTop,
      availW,
      availH,
      worldW: width,
      worldH: height,
    };

    if (secretaries.length > 0) {
      const loungeRect = roomRects.get("Lounge");
      const fallbackRect =
        loungeRect ||
        stairsRects.get("stairs:B1->1F") ||
        stairsRects.get("stairs:2F->1F") ||
        Array.from(roomRects.values())[0];
      for (const sec of secretaries) {
        if (!fallbackRect) continue;
        const slotIdx = Number.isFinite(sec.idx) ? sec.idx : 0;
        if (sec.phase === "idle" || (floorChanged && sec.phase === "returning")) {
          sec.waypoints = [];
          sec.phase = "idle";
          sec.job = null;
          sec.location = fallbackRect.id;
          if (loungeRect) {
            sec.x = Math.round(loungeRect.x + loungeRect.w * (0.14 + slotIdx * 0.14));
            sec.y = Math.round(loungeRect.y + WALL_TOP_H + Math.max(44, (loungeRect.h - WALL_TOP_H) * 0.24));
          } else {
            sec.x = fallbackRect.cx + (slotIdx - 1) * 26;
            sec.y = fallbackRect.cy;
          }
          sec.targetX = sec.x;
          sec.targetY = sec.y;
        } else if (floorChanged) {
          sec.waypoints = [];
          const anchor = resolveFloorTarget(sec.location || fallbackRect.id);
          if (anchor.rect) {
            sec.location = anchor.id;
            sec.x = anchor.rect.cx;
            sec.y = anchor.rect.cy;
            sec.targetX = sec.x;
            sec.targetY = sec.y;
          }
        }
      }
    }

    syncCharacters(state);
  }

  const WORK_EXTRA_PROPS = new Set(["dual_server", "server_rack", "inbox_sorter", "vault_safe"]);
  const SINGLE_SEAT_PROPS = new Set(["armchair", "cushion_yellow", "floor_pouf", "office_chair"]);

  function estimatePropSize(rect, p, meta) {
    const bodyH = Math.max(40, rect.h - WALL_TOP_H);
    const scale = Number.isFinite(p.scale) ? p.scale : 1;
    const fScale = isFloorView() ? FLOOR_PROP_SCALE : 1;
    const atlasRec = furnitureAtlas.props?.[p.propId];
    const ratio = atlasRec && atlasRec.w > 0 ? atlasRec.h / atlasRec.w : meta.isRug ? 0.56 : 0.78;
    let dw = (meta.defaultW || 48) * scale * fScale;
    let dh = dw * ratio;
    const maxW = rect.w * 0.88;
    const maxH = bodyH * 0.88;
    const fit = Math.min(1, maxW / Math.max(1, dw), maxH / Math.max(1, dh));
    dw *= fit;
    dh *= fit;
    return { dw, dh };
  }

  function collectFurnitureSpots(rect, layout) {
    const props = resolveRoomProps(rect.id, layout, store.getState().topology);
    const bodyTop = rect.y + WALL_TOP_H;
    const bodyH = Math.max(40, rect.h - WALL_TOP_H);
    const minX = rect.x + 28;
    const maxX = Math.max(minX, rect.x + rect.w - 28);
    const minY = bodyTop + 28;
    const maxY = Math.max(minY, rect.y + rect.h - 28);
    const clampPt = (x, y) => ({
      x: Math.round(Math.max(minX, Math.min(maxX, x))),
      y: Math.round(Math.max(minY, Math.min(maxY, y))),
    });

    const workSpots = [];
    const restRugSpots = [];
    const restSeatSpots = [];
    const restSecondary = [];

    for (const p of props) {
      const meta = PROP_CATALOG[p.propId];
      if (!meta) continue;
      const px = rect.x + p.rx * rect.w;
      const py = bodyTop + p.ry * bodyH;
      const { dw, dh } = estimatePropSize(rect, p, meta);

      if (meta.category === "desks" || WORK_EXTRA_PROPS.has(p.propId)) {
        const cap = dw >= 100 ? 2 : 1;
        const frontY = py + Math.max(18, Math.min(28, dh * 0.44));
        if (cap === 2) {
          const dx = Math.max(36, dw * 0.28);
          workSpots.push(clampPt(px - dx, frontY));
          workSpots.push(clampPt(px + dx, frontY));
        } else {
          workSpots.push(clampPt(px, frontY));
        }
      } else if (p.propId === "sofa_3seat") {
        // Long sofa: up to 2 agents based on rendered width
        const cap = dw >= 100 ? 2 : 1;
        if (cap === 2) {
          const dx = Math.max(38, dw * 0.28);
          restSeatSpots.push(clampPt(px - dx, py - 4));
          restSeatSpots.push(clampPt(px + dx, py - 4));
        } else {
          restSeatSpots.push(clampPt(px, py - 4));
        }
      } else if (meta.isRug && p.propId !== "welcome_mat") {
        // Rug: capacity scales with rendered width (up to 3 in wide triangle to prevent nameplate overlap)
        const cap = Math.min(3, Math.max(1, Math.floor(dw / 68)));
        if (cap >= 3) {
          const dx = Math.max(54, dw * 0.34);
          const dyTop = Math.max(14, dh * 0.22);
          const dyBot = Math.max(20, dh * 0.28);
          restRugSpots.push(clampPt(px - dx, py - dyTop));
          restRugSpots.push(clampPt(px + dx, py - dyTop));
          restRugSpots.push(clampPt(px, py + dyBot));
        } else if (cap === 2) {
          const dx = Math.max(42, dw * 0.28);
          restRugSpots.push(clampPt(px - dx, py - 8));
          restRugSpots.push(clampPt(px + dx, py + 12));
        } else {
          restRugSpots.push(clampPt(px, py));
        }
      } else if (SINGLE_SEAT_PROPS.has(p.propId)) {
        // Small armchair / cushion / floor pouf / chair: strictly 1 agent
        const targetList = p.propId === "office_chair" ? restSecondary : restSeatSpots;
        targetList.push(clampPt(px, py - 2));
      } else if (meta.category === "seating") {
        restSecondary.push(clampPt(px, py - 2));
      }
    }

    return {
      workSpots,
      restSpots: [...restRugSpots, ...restSeatSpots, ...restSecondary],
      restSeatSpots: [...restSeatSpots, ...restSecondary, ...restRugSpots],
    };
  }

  function spotsConflict(a, b, total) {
    const minDx = total >= 5 ? 68 : 82;
    const minDy = total >= 5 ? 46 : 54;
    return Math.abs(a.x - b.x) < minDx && Math.abs(a.y - b.y) < minDy;
  }

  function getInteractiveSeatPosition(rect, item, idx, total, layout, usedSpots) {
    if (isFloorView() && !rect.isEntrance) {
      const isWorking = !item.isRepresentative && ["thinking", "building", "waiting", "error"].includes(item.state);
      const { workSpots, restSpots } = collectFurnitureSpots(rect, layout);
      const preferred = isWorking ? workSpots : restSpots;
      for (const pt of preferred) {
        if (!usedSpots.some((u) => spotsConflict(u, pt, total))) {
          usedSpots.push(pt);
          return pt;
        }
      }
    }
    const fallback = getSeatPosition(rect, idx, total);
    usedSpots.push(fallback);
    return fallback;
  }

  function getSeatPosition(rect, idx, total) {
    if (rect.isLounge) {
      // 8 non-overlapping seats (2 rows x 4 columns) around sofas & central rug
      const cols = 4;
      const col = idx % cols;
      const row = Math.floor(idx / cols) % 2;
      const colFracs = [0.16, 0.38, 0.62, 0.84];
      const rowFracs = [0.44, 0.78];
      const sx = rect.x + rect.w * colFracs[col];
      const sy = rect.y + WALL_TOP_H + (rect.h - WALL_TOP_H) * rowFracs[row];
      return { x: sx, y: sy };
    }

    const bodyTop = rect.y + WALL_TOP_H + 16;
    const bodyH = Math.max(40, rect.h - WALL_TOP_H - 20);
    if (total === 1) {
      return {
        x: rect.x + rect.w * 0.58,
        y: bodyTop + bodyH * 0.58,
      };
    }
    if (total >= 3) {
      const cols = total <= 4 ? 2 : Math.min(3, total);
      const rows = Math.ceil(total / cols);
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const leftBound = rect.x + Math.min(36, rect.w * 0.18);
      const rightBound = rect.x + rect.w - 20;
      const sx = leftBound + ((col + 0.5) / cols) * Math.max(40, rightBound - leftBound);
      // Two rows need ~60px between them (sprite + nameplate); push rows apart and stagger the back row.
      const sy = bodyTop + bodyH * (rows === 1 ? 0.58 : row === 0 ? 0.26 : 0.86);
      if (rows > 1 && row === 0) return { x: sx - Math.min(14, (rightBound - leftBound) / (cols * 6)), y: sy };
      return { x: sx, y: sy };
    }
    const leftBound = rect.x + Math.min(54, rect.w * 0.25);
    const rightBound = rect.x + rect.w - 28;
    const sx = leftBound + ((idx + 0.5) / total) * Math.max(36, rightBound - leftBound);
    const sy = bodyTop + bodyH * (idx % 2 === 0 ? 0.54 : 0.68);
    return { x: sx, y: sy };
  }

  function getDoorEntryPoint(rect) {
    const offset = 13;
    if (rect.doorSide === "bottom") return { x: rect.door.x, y: rect.door.y + offset };
    if (rect.doorSide === "left") return { x: rect.door.x - offset, y: rect.door.y };
    if (rect.doorSide === "right") return { x: rect.door.x + offset, y: rect.door.y };
    return { x: rect.door.x, y: rect.door.y - offset };
  }

  function rectFor(id) {
    return roomRects.get(id) || hubRects.get(id) || stairsRects.get(id) || roomRects.get("Lounge");
  }

  function stairForFloor(targetFloor) {
    if (currentFloor === "ALL") return null;
    return stairsRects.get("elevator") || null;
  }

  function resolveFloorTarget(roomId) {
    if (currentFloor === "ALL") {
      return { id: roomId, rect: rectFor(roomId), viaStair: false };
    }
    const st = store.getState();
    const targetFloor = getRoomFloor(roomId, st.topology, st.layout);
    if (targetFloor === currentFloor && (roomRects.has(roomId) || hubRects.has(roomId))) {
      return { id: roomId, rect: rectFor(roomId), viaStair: false };
    }
    const stair = stairForFloor(targetFloor);
    if (stair) {
      return { id: stair.id, rect: stair, viaStair: true };
    }
    return { id: roomId, rect: rectFor(roomId), viaStair: false };
  }

  function hubSlotPosition(rect, slot) {
    const fracs = [0.5, 0.3, 0.7, 0.18, 0.82];
    const f = fracs[slot % fracs.length];
    return {
      x: Math.round(rect.x + rect.w * f),
      y: Math.round(rect.y + WALL_TOP_H + (rect.h - WALL_TOP_H) * 0.6),
    };
  }

  function isHubWorking(char) {
    return Boolean(
      char.activeHub &&
        HUB_WORK[char.activeHub] &&
        ACTIVE_STATES.has(char.state) &&
        !(char.updatedAt && Date.now() - Date.parse(char.updatedAt) > TEN_MIN_MS)
    );
  }

  // Workers stay in their own room. They only walk when their session moves to another project.
  function updateCharacterRoutes(now) {
    const selectedId = store.getState().selectedSessionId;
    for (const char of charInstances.values()) {
      char.hubWorking = isHubWorking(char);
      if (char.waypoints.length > 0) continue;
      if (char.location !== char.project) {
        char.waypoints = buildWaypoints(char.location, char.project, char.seatX, char.seatY);
        char.location = char.project;
        continue;
      }
      const idleLooking =
        resolveSpriteRow(char.state, char.updatedAt) === STATE_TO_ROW.idle &&
        char.state !== "standby" &&
        !(char.sessionId && char.sessionId === selectedId) &&
        hoveredKey !== char.key;
      if (!idleLooking) {
        char.nextSnackAt = Math.max(char.nextSnackAt || 0, now + SNACK_GAP_MIN_MS);
        continue;
      }
      if (!prefersReducedMotion && now >= char.nextSnackAt && !(char.emote && now < char.emote.until)) {
        char.emote = { row: MOTION_ROW.snack, until: now + SNACK_MS };
        char.nextSnackAt = now + SNACK_GAP_MIN_MS + Math.random() * (SNACK_GAP_MAX_MS - SNACK_GAP_MIN_MS);
      }
    }
  }

  // ---- Secretary dororongs --------------------------------------------------------------
  // Jobs come only from live state:
  //   hub  : a session is calling a skill/MCP/auth hub -> fetch a folder from that hub, bring it to the worker.
  //   link : an agent delegates to an agent in another room -> carry the brief from room to room.
  if (store.getState().isDemo) window.__villageSecretaries = { secretaries, jobQueue }; // demo-only inspection hook

  function shortRoom(id) {
    return id.length > 14 ? `${id.slice(0, 13)}…` : id;
  }

  function workerSpot(char, side) {
    return { x: char.seatX + side * 24, y: char.seatY + 4 };
  }

  function charForLinkEnd(sessionId, agent) {
    if (sessionId && charInstances.has(sessionId)) return charInstances.get(sessionId);
    if (agent && charInstances.has(`rep:${agent}`)) return charInstances.get(`rep:${agent}`);
    if (agent) {
      for (const ch of charInstances.values()) if (ch.agent === agent && ch.sessionId) return ch;
    }
    return null;
  }

  function jobBusy(key) {
    return jobQueue.some((j) => j.key === key) || secretaries.some((s) => s.job?.key === key);
  }

  function pushJob(job, now, cooldown) {
    if (jobBusy(job.key)) return;
    if (now - (lastJobAt.get(job.key) ?? -Infinity) < cooldown) return;
    lastJobAt.set(job.key, now);
    jobQueue.push(job);
    while (jobQueue.length > MAX_JOB_QUEUE) jobQueue.shift();
  }

  function collectJobs(state, now) {
    if (prefersReducedMotion) return;
    const projectIds = new Set((state.topology?.projects || []).map((p) => p.id));
    for (const ch of charInstances.values()) {
      if (!ch.sessionId || !ch.hubWorking || ch.moving || !projectIds.has(ch.project)) continue;
      const work = HUB_WORK[ch.activeHub];
      pushJob(
        {
          key: `hub:${ch.sessionId}:${ch.activeHub}`,
          kind: "hub",
          from: ch.activeHub,
          to: ch.project,
          toChar: ch.key,
          rooms: [ch.project],
          chip: `${work.icon} ${work.place} → ${shortRoom(ch.project)}`,
        },
        now,
        HUB_JOB_COOLDOWN_MS
      );
    }
    for (const link of state.agentLinks || []) {
      if (link.type !== "delegation") continue;
      const a = charForLinkEnd(link.from_session, link.from_agent);
      const b = charForLinkEnd(link.to_session, link.to_agent);
      // Same-room co-work needs no errand; only cross-room delegations get a courier.
      if (!a || !b || a === b || a.project === b.project) continue;
      if (!projectIds.has(a.project) || !projectIds.has(b.project)) continue;
      pushJob(
        {
          key: `link:${link.id || `${a.key}>${b.key}`}`,
          kind: "link",
          from: a.project,
          fromChar: a.key,
          to: b.project,
          toChar: b.key,
          rooms: [a.project, b.project],
          chip: `📨 ${shortRoom(a.project)} → ${shortRoom(b.project)}`,
        },
        now,
        LINK_JOB_COOLDOWN_MS
      );
    }
  }

  function loungeSpot(idx, layout = store.getState().layout) {
    const lounge = roomRects.get("Lounge");
    if (lounge) {
      if (isFloorView()) {
        const occupied = [];
        for (const ch of charInstances.values()) {
          if (ch.project === "Lounge") {
            occupied.push({ x: ch.seatX ?? ch.x, y: ch.seatY ?? ch.y });
          }
        }
        for (const other of secretaries) {
          if (
            other.idx !== idx &&
            (other.phase === "idle" || other.phase === "returning") &&
            other.homeX !== null &&
            other.homeY !== null
          ) {
            occupied.push({ x: other.homeX ?? other.x, y: other.homeY ?? other.y });
          }
        }
        const { restSeatSpots } = collectFurnitureSpots(lounge, layout);
        for (const pt of restSeatSpots) {
          const taken = occupied.some((u) => Math.abs(u.x - pt.x) < 56 && Math.abs(u.y - pt.y) < 42);
          if (!taken) return pt;
        }
      }
      return {
        x: Math.round(lounge.x + lounge.w * (0.1 + idx * 0.14)),
        y: Math.round(lounge.y + WALL_TOP_H + 24),
      };
    }
    const stair = stairsRects.values().next().value;
    if (stair) return { x: stair.cx, y: stair.cy };
    return { x: Math.round(width * 0.5), y: Math.round(height * 0.5) };
  }

  function moveSecretary(s, moveDt) {
    let budget = RUN_SPEED * SECRETARY_SPEED_FACTOR * moveDt;
    while (budget > 0 && s.waypoints.length > 0) {
      const wp = s.waypoints[0];
      const ddx = wp.x - s.x;
      const ddy = wp.y - s.y;
      const dist = Math.hypot(ddx, ddy);
      if (Math.abs(ddx) > 0.5) s.facing = ddx > 0 ? 1 : -1;
      if (dist <= budget) {
        s.x = wp.x;
        s.y = wp.y;
        budget -= dist;
        s.waypoints.shift();
      } else {
        s.x += (ddx / dist) * budget;
        s.y += (ddy / dist) * budget;
        budget = 0;
      }
    }
    s.moving = s.waypoints.length > 0;
  }

  function goTo(s, toId, spot) {
    const target = resolveFloorTarget(toId);
    s.waypoints = buildWaypoints(s.location, target.id, spot.x, spot.y);
    s.location = target.id;
  }

  function pickupSpot(job, s) {
    const target = resolveFloorTarget(job.from);
    if (target.viaStair) {
      return { x: target.rect.cx, y: target.rect.cy };
    }
    if (job.kind === "hub") return hubSlotPosition(hubRects.get(job.from), s.idx);
    const src = charInstances.get(job.fromChar);
    return src ? workerSpot(src, 1) : getDoorEntryPoint(rectFor(job.from));
  }

  function dropoffSpot(job) {
    const target = resolveFloorTarget(job.to);
    if (target.viaStair) {
      return { x: target.rect.cx, y: target.rect.cy };
    }
    const dst = charInstances.get(job.toChar);
    return dst && dst.location === job.to ? workerSpot(dst, -1) : getDoorEntryPoint(rectFor(job.to));
  }

  function updateSecretaries(state, now, moveDt) {
    if (secretaries.length === 0 && !roomRects.get("Lounge") && stairsRects.size === 0) return;
    while (secretaries.length < SECRETARY_COUNT) {
      const idx = secretaries.length;
      const spot = loungeSpot(idx);
      secretaries.push({
        idx,
        x: spot.x,
        y: spot.y,
        homeX: spot.x,
        homeY: spot.y,
        facing: -1,
        moving: false,
        location: "Lounge",
        waypoints: [],
        phase: "idle",
        job: null,
        pauseUntil: 0,
        animPhase: idx * 3,
        idleRow: 0,
        idleUntil: now + 4000 + idx * 2500,
      });
    }
    collectJobs(state, now);

    for (const s of secretaries) {
      if (s.waypoints.length > 0) {
        moveSecretary(s, moveDt);
        if (!s.moving) s.pauseUntil = now + SECRETARY_PAUSE_MS;
        continue;
      }
      s.moving = false;
      if (now < s.pauseUntil) continue;
      if (s.phase === "to-pickup") {
        s.phase = "to-dropoff";
        goTo(s, s.job.to, dropoffSpot(s.job));
        continue;
      }
      if (s.phase === "to-dropoff") {
        s.job = null;
        s.phase = "free";
      }
      if (jobQueue.length > 0 && now - lastDispatchAt >= DISPATCH_GAP_MS) {
        lastDispatchAt = now;
        s.job = jobQueue.shift();
        s.phase = "to-pickup";
        s.homeX = null;
        s.homeY = null;
        goTo(s, s.job.from, pickupSpot(s.job, s));
      } else if (s.phase === "free" && jobQueue.length === 0) {
        s.phase = "returning";
        const spot = loungeSpot(s.idx);
        s.homeX = spot.x;
        s.homeY = spot.y;
        goTo(s, "Lounge", spot);
      } else if (s.phase === "returning") {
        s.phase = "idle";
      }
      if (s.phase === "idle" && now >= s.idleUntil) {
        // Lounge downtime: snack, nap, a little dance, a cheer — or just sit.
        s.idleRow = prefersReducedMotion ? 0 : SECRETARY_IDLE_ROWS[Math.floor(Math.random() * SECRETARY_IDLE_ROWS.length)];
        s.idleUntil = now + 5000 + Math.random() * 7000;
      }
    }
  }

  function secretaryRow(s, carrying) {
    const job = s.job;
    const src = job ? (job.kind === "hub" ? job.from : "link") : null;
    if (carrying) return s.moving ? CARRY_ROW[src] ?? MOTION_ROW.courier : DELIVERED_ROW;
    if (s.phase === "to-pickup") {
      if (s.moving) return MOTION_ROW.sprint;
      return job.kind === "hub" ? HUB_ROW[job.from] ?? 0 : MOTION_ROW.reading; // grabbing the item
    }
    if (s.phase === "returning" && s.moving) return MOTION_ROW.dance; // heart-paw walk home
    if (s.phase === "idle") return s.idleRow;
    return 0;
  }

  function secretaryVisibleOnFloor(s) {
    if (currentFloor === "ALL") return true;
    if (s.job) {
      const st = store.getState();
      const fromFl = getRoomFloor(s.job.from, st.topology, st.layout);
      const toFl = getRoomFloor(s.job.to, st.topology, st.layout);
      return fromFl === currentFloor || toFl === currentFloor;
    }
    return currentFloor === "1F";
  }

  function drawSecretary(s, focusRoom) {
    if (!secretaryVisibleOnFloor(s)) return;
    const floorView = isFloorView();
    const k = charSizeFactor(store.getState());
    const size = (floorView ? 51 : 35) * k; // heads ~0.8 of the agents' so errand runners read as helpers
    const cx = Math.round(s.x);
    const cy = Math.round(s.y);
    const carrying = s.phase === "to-dropoff";
    const touchesFocus = !focusRoom || !s.job || s.job.rooms.includes(focusRoom);
    ctx.save();
    ctx.globalAlpha = touchesFocus ? 1 : 0.28;

    ctx.beginPath();
    ctx.ellipse(cx, cy + (floorView ? 18 : 13) * k, (floorView ? 19 : 14) * k, (floorView ? 7 : 5) * k, 0, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(120, 113, 108, 0.18)";
    ctx.fill();

    const row = secretaryRow(s, carrying);
    const frames = ROW_FRAME_COUNTS[row] || SPRITE_COLS;
    const frame = (spriteFrame + s.animPhase) % frames;
    const sx = frame * SPRITE_CELL_W;
    const sy = row * SPRITE_CELL_H;
    const dh = Math.round(size * (SPRITE_CELL_H / SPRITE_CELL_W));
    const dx = cx - size / 2;
    const dy = cy - size + (floorView ? 20 : 14) * k;
    ctx.save();
    if (!spriteReady || spriteFailed) {
      const motion = carrying ? "carry" : s.moving ? "run" : "idle";
      drawBlobCharacter(ctx, cx, cy + (floorView ? 16 : 11) * k, Math.round(size * 0.75), "#A8763E", motion, performance.now() + s.animPhase * 137);
    } else if (s.moving && s.facing > 0) {
      ctx.translate(dx + size, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(spriteImg, sx, sy, SPRITE_CELL_W, SPRITE_CELL_H, 0, dy, size, dh);
    } else {
      ctx.drawImage(spriteImg, sx, sy, SPRITE_CELL_W, SPRITE_CELL_H, dx, dy, size, dh);
    }
    ctx.restore();

    ctx.font = `700 ${floorView ? 9.5 : 8}px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
    const tag = "비서";
    const tagW = ctx.measureText(tag).width + 8;
    const tagY = cy + (floorView ? 21 : 15) * k;
    drawRoundedRect(ctx, cx - tagW / 2, tagY, tagW, floorView ? 13 : 11, 6);
    ctx.fillStyle = "#FFFDF9";
    ctx.fill();
    ctx.strokeStyle = "#A8A29E";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#57534E";
    ctx.textBaseline = "middle";
    ctx.fillText(tag, cx - tagW / 2 + 4, tagY + (floorView ? 7 : 6));

    // Errand chip: what is being carried, from where to where.
    if (s.job && touchesFocus) {
      ctx.font = `600 ${floorView ? 10 : 8.5}px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
      const text = s.job.chip;
      const tw = ctx.measureText(text).width + 10;
      const worldW = corridorInfo.worldW || width;
      const lx = Math.max(4, Math.min(worldW - tw - 4, cx - tw / 2));
      drawRoundedRect(ctx, lx, dy - (floorView ? 19 : 16), tw, floorView ? 15 : 13, 7);
      ctx.fillStyle = "rgba(255, 253, 249, 0.95)";
      ctx.fill();
      ctx.strokeStyle = s.job.kind === "hub" ? "#7C3AED" : "#3B82F6";
      ctx.stroke();
      ctx.fillStyle = "#1C1917";
      ctx.fillText(text, lx + 5, dy - (floorView ? 11.5 : 9.5));
    }
    ctx.restore();
  }

  function buildWaypoints(fromRoomId, toRoomId, targetX, targetY) {
    const fromRect = rectFor(fromRoomId);
    const toRect = rectFor(toRoomId);
    if (!fromRect || !toRect || fromRoomId === toRoomId) {
      return [{ x: targetX, y: targetY }];
    }

    const exitPt = getDoorEntryPoint(fromRect);
    const enterPt = getDoorEntryPoint(toRect);
    const { topCorridorY, upperMidCorridorY, lowerCorridorY, rightSpineX, leftOuterSpineX } = corridorInfo;
    const horizBands = [topCorridorY, upperMidCorridorY, lowerCorridorY];
    const nearestH = (y) =>
      horizBands.reduce((best, c) => (Math.abs(c - y) < Math.abs(best - y) ? c : best), horizBands[0]);

    const h1 = fromRect.doorSide === "left" ? exitPt.y : nearestH(exitPt.y);
    const h2 = toRect.doorSide === "left" ? enterPt.y : nearestH(enterPt.y);
    const spineX =
      fromRect.doorSide === "left" || toRect.doorSide === "left"
        ? rightSpineX
        : Math.abs(exitPt.x - leftOuterSpineX) + Math.abs(enterPt.x - leftOuterSpineX) <
            Math.abs(exitPt.x - rightSpineX) + Math.abs(enterPt.x - rightSpineX)
          ? leftOuterSpineX
          : rightSpineX;

    if (Math.abs(h1 - h2) < 18 && fromRect.doorSide !== "left" && toRect.doorSide !== "left") {
      return [exitPt, { x: exitPt.x, y: h1 }, { x: enterPt.x, y: h1 }, enterPt, { x: targetX, y: targetY }];
    }
    return [
      exitPt,
      { x: fromRect.doorSide === "left" ? rightSpineX : exitPt.x, y: h1 },
      { x: spineX, y: h1 },
      { x: spineX, y: h2 },
      { x: toRect.doorSide === "left" ? rightSpineX : enterPt.x, y: h2 },
      enterPt,
      { x: targetX, y: targetY },
    ];
  }

  function syncCharacters(state) {
    const sessions = state.sessions || [];
    // Spawned subagents = the child end of a session-to-session delegation (Codex spawn edges, AGY parent chat, CLI).
    const subagentIds = new Set(
      (state.agentLinks || [])
        .filter((l) => l.type === "delegation" && l.from_session && l.to_session && l.from_session !== l.to_session)
        .map((l) => l.to_session)
    );
    const projectIds = new Set((state.topology?.projects || []).map((p) => p.id));
    const activeByAgent = new Map(AGENT_TYPES.map((a) => [a, 0]));
    const desired = [];

    for (const s of sessions) {
      const agent = AGENT_META[s.agent] ? s.agent : "claude";
      activeByAgent.set(agent, (activeByAgent.get(agent) || 0) + 1);
      const targetRoom = projectIds.has(s.project) ? s.project : "Lounge";
      desired.push({
        key: s.session_id,
        sessionId: s.session_id,
        isRepresentative: false,
        agent,
        state: s.state || "idle",
        project: targetRoom,
        floor: getRoomFloor(targetRoom, state.topology, state.layout),
        activeHub: s.active_hub || "",
        tool: s.tool || "",
        summary: s.summary || "",
        updatedAt: s.updated_at || "",
        isSubagent: subagentIds.has(s.session_id),
        errorStreak: trailingErrors(s.history, s.state || "idle"),
      });
    }

    // Lounge placeholders only for agents installed on this PC (server: agents_present).
    // Demo mode / older servers send no list, so every agent keeps its placeholder there.
    const present = Array.isArray(state.agentsPresent) ? new Set(state.agentsPresent) : null;
    for (const agent of AGENT_TYPES) {
      if ((activeByAgent.get(agent) || 0) === 0 && (!present || present.has(agent))) {
        desired.push({
          key: `rep:${agent}`,
          sessionId: null,
          isRepresentative: true,
          agent,
          state: agent === "muse" ? "standby" : "idle",
          project: "Lounge",
          floor: getRoomFloor("Lounge", state.topology, state.layout),
          activeHub: "",
          tool: "",
          summary: agent === "muse" ? "원격 브리지 대기 (standby)" : "중앙 거실 대기 중",
          updatedAt: "",
        });
      }
    }

    const byRoom = new Map();
    for (const item of desired) {
      if (!byRoom.has(item.project)) byRoom.set(item.project, []);
      byRoom.get(item.project).push(item);
    }

    const activeKeys = new Set();
    for (const [roomId, items] of byRoom.entries()) {
      const rect = roomRects.get(roomId);
      const usedSpots = [];

      items.forEach((item, idx) => {
        activeKeys.add(item.key);
        item.roomIdx = idx;
        item.roomTotal = items.length;
        const seat = rect
          ? getInteractiveSeatPosition(rect, item, idx, items.length, state.layout, usedSpots)
          : { x: width * 0.5, y: height * 0.5 };
        const existing = charInstances.get(item.key);

        if (existing) {
          existing.sessionId = item.sessionId;
          existing.isRepresentative = item.isRepresentative;
          existing.agent = item.agent;
          existing.floor = item.floor;
          const nowPerf = performance.now();
          if (ACTIVE_STATES.has(existing.state) && item.state === "idle" && !item.isRepresentative) {
            setEmote(existing, "done", nowPerf);
          }
          if (existing.state !== item.state) existing.stateSince = Date.now();
          const testText = `${item.tool || ""} ${item.summary || ""}`;
          if (!item.isRepresentative && testText !== existing.lastTestText && TEST_CONTEXT_RE.test(testText)) {
            if (TEST_FAIL_RE.test(testText)) setEmote(existing, "testFail", nowPerf);
            else if (TEST_PASS_RE.test(testText)) setEmote(existing, "testPass", nowPerf);
          }
          existing.lastTestText = testText;
          existing.errorStreak = item.errorStreak;
          existing.state = item.state;
          existing.activeHub = item.activeHub;
          existing.tool = item.tool;
          existing.summary = item.summary;
          existing.updatedAt = item.updatedAt;
          existing.isSubagent = item.isSubagent;
          existing.roomIdx = idx;
          existing.roomTotal = items.length;

          // Room changes and hub trips are routed per frame in updateCharacterRoutes().
          existing.project = item.project;
          if (rect) {
            existing.seatX = seat.x;
            existing.seatY = seat.y;
            if (existing.location === item.project) {
              if (existing.waypoints.length === 0) {
                existing.targetX = seat.x;
                existing.targetY = seat.y;
              } else {
                existing.waypoints[existing.waypoints.length - 1] = { x: seat.x, y: seat.y };
              }
            }
          }
        } else {
          charInstances.set(item.key, {
            ...item,
            location: item.project,
            seatX: seat.x,
            seatY: seat.y,
            x: seat.x,
            y: seat.y,
            targetX: seat.x,
            targetY: seat.y,
            waypoints: [],
            moving: false,
            facing: -1,
            hubWorking: false,
            stateSince: Date.parse(item.updatedAt) || Date.now(),
            lastTestText: `${item.tool || ""} ${item.summary || ""}`,
            nextSnackAt: performance.now() + 8000 + Math.random() * 30000,
            animPhase: Math.floor(Math.random() * 8),
            hitRect: { x: seat.x - 24, y: seat.y - 40, w: 48, h: 64 },
          });
        }
      });
    }

    for (const key of charInstances.keys()) {
      if (!activeKeys.has(key)) {
        charInstances.delete(key);
      }
    }

    const nowPerf = performance.now();
    for (const link of state.agentLinks || []) {
      if (link.type !== "delegation") continue;
      const id = link.id || `${link.from_session}>${link.to_session || link.to_agent}`;
      if (seenDelegations.has(id)) continue;
      seenDelegations.add(id);
      if (!delegationsPrimed) continue;
      const from = charForLinkEnd(link.from_session, link.from_agent);
      const to = charForLinkEnd(link.to_session, link.to_agent);
      if (from && !from.isRepresentative) setEmote(from, "send", nowPerf);
      if (to && to !== from) setEmote(to, "recv", nowPerf);
    }
    // Prime only once sessions exist, so links already present at page load stay quiet.
    if ((state.sessions || []).length > 0) delegationsPrimed = true;
  }

  function drawWindowSegment(x1, y1, x2, y2) {
    const isHoriz = Math.abs(y1 - y2) < 1;
    ctx.save();
    if (isHoriz) {
      const x = Math.min(x1, x2);
      const w = Math.abs(x2 - x1);
      ctx.fillStyle = "#BAE6FD";
      ctx.fillRect(x, y1 - 3, w, 6);
      ctx.strokeStyle = "#0284C7";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, y1 - 1.5);
      ctx.lineTo(x + w, y1 - 1.5);
      ctx.moveTo(x, y1 + 1.5);
      ctx.lineTo(x + w, y1 + 1.5);
      ctx.stroke();
      ctx.strokeStyle = "#475569";
      ctx.strokeRect(x, y1 - 3, w, 6);
    } else {
      const y = Math.min(y1, y2);
      const h = Math.abs(y2 - y1);
      ctx.fillStyle = "#BAE6FD";
      ctx.fillRect(x1 - 3, y, 6, h);
      ctx.strokeStyle = "#0284C7";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x1 - 1.5, y);
      ctx.lineTo(x1 - 1.5, y + h);
      ctx.moveTo(x1 + 1.5, y);
      ctx.lineTo(x1 + 1.5, y + h);
      ctx.stroke();
      ctx.strokeStyle = "#475569";
      ctx.strokeRect(x1 - 3, y, 6, h);
    }
    ctx.restore();
  }

  function drawOfficeBackground() {
    // Warm architectural wood floor planks
    ctx.fillStyle = "#EAE1D2";
    ctx.fillRect(0, 0, width, height);

    const tileW = 36;
    const tileH = 18;
    ctx.fillStyle = "#E2D6C3";
    for (let y = 0; y < height; y += tileH) {
      const rowOffset = (Math.floor(y / tileH) % 2) * (tileW / 2);
      for (let x = -tileW; x < width + tileW; x += tileW) {
        if ((Math.floor((x + rowOffset) / tileW) + Math.floor(y / tileH)) % 2 === 0) {
          ctx.fillRect(x + rowOffset, y, tileW - 1, tileH - 1);
        }
      }
    }

    ctx.strokeStyle = "rgba(184, 166, 140, 0.25)";
    ctx.lineWidth = 1;
    for (let y = 0; y < height; y += tileH) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    const {
      padX,
      padTop,
      availW,
      topCorridorY,
      upperMidCorridorY,
      lowerCorridorY,
      leftOuterSpineX,
      midLeftSpineX,
      rightSpineX,
      houseRightX,
      houseBottomY,
      hubBottomY,
      gardenX,
      gardenY,
      gardenW,
      gardenH,
      terraceX,
      terraceY,
      terraceW,
      terraceH,
    } = corridorInfo;

    const band = 18;
    const fillCorridorRect = (cx, cy, cw, ch) => {
      ctx.fillStyle = "#F6F0E6";
      ctx.fillRect(cx, cy, cw, ch);
      ctx.strokeStyle = "#DDD2C0";
      ctx.lineWidth = 1;
      ctx.strokeRect(cx, cy, cw, ch);
    };

    if (currentFloor !== "ALL") {
      const wallLeft = Math.max(8, padX - 8);
      const wallTop = Math.max(6, padTop - 6);
      const wallRight = (houseRightX || padX + availW) + 4;
      const wallBottom = (houseBottomY || height - 30) + 4;

      if (currentFloor === "B1") {
        // Basement slate-tinted outer border + central corridor
        drawRoundedRect(ctx, wallLeft, wallTop, wallRight - wallLeft, wallBottom - wallTop, 10);
        ctx.fillStyle = "rgba(203, 213, 225, 0.22)";
        ctx.fill();
        ctx.lineWidth = 6;
        ctx.strokeStyle = "#475569";
        ctx.stroke();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#E2E8F0";
        ctx.stroke();

        fillCorridorRect(wallLeft + 6, topCorridorY - band / 2, wallRight - wallLeft - 12, band);
        ctx.fillStyle = "#E2E8F0";
        ctx.fillRect(wallLeft + 14, topCorridorY - 2.5, wallRight - wallLeft - 28, 5);

        ctx.save();
        ctx.font = "700 11px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillStyle = "rgba(51, 65, 85, 0.85)";
        ctx.textBaseline = "middle";
        ctx.fillText("B1 기반·설비층 · HUBS & UTILITY", wallLeft + 18, topCorridorY);
        ctx.restore();
      } else if (currentFloor === "1F") {
        drawRoundedRect(ctx, wallLeft, wallTop, wallRight - wallLeft, wallBottom - wallTop, 10);
        ctx.lineWidth = 6;
        ctx.strokeStyle = "#6B5B4B";
        ctx.stroke();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#F5EFE6";
        ctx.stroke();

        // Main horizontal corridor + bottom corridor + vertical spine between Knowledge Core and Studio
        fillCorridorRect(wallLeft + 6, topCorridorY - band / 2, wallRight - wallLeft - 12, band);
        fillCorridorRect(midLeftSpineX - band / 2, topCorridorY - band / 2, band, lowerCorridorY - topCorridorY + band);
        fillCorridorRect(wallLeft + 6, lowerCorridorY - band / 2, midLeftSpineX - wallLeft, band);

        ctx.fillStyle = "#EDE4D6";
        ctx.fillRect(wallLeft + 14, topCorridorY - 2.5, wallRight - wallLeft - 28, 5);
        ctx.fillRect(midLeftSpineX - 2.5, topCorridorY, 5, lowerCorridorY - topCorridorY);

        drawWindowSegment(wallLeft, wallTop + 130, wallLeft, wallTop + 210);
        drawWindowSegment(wallLeft, wallTop + 340, wallLeft, wallTop + 440);
        drawWindowSegment(wallRight, wallTop + 300, wallRight, wallTop + 420);
        drawWindowSegment(wallLeft + 260, wallTop, wallLeft + 380, wallTop);

        ctx.save();
        ctx.font = "700 10.5px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillStyle = "rgba(107, 91, 75, 0.82)";
        ctx.textBaseline = "middle";
        ctx.fillText("KNOWLEDGE CORE · 지식 코어", wallLeft + 20, topCorridorY);
        ctx.fillText("STUDIO · 스튜디오·작업실", midLeftSpineX + 20, topCorridorY);
        ctx.restore();
      } else if (currentFloor === "2F") {
        // 2F Main Annex Shell + Rooftop Terrace Garden
        drawRoundedRect(ctx, wallLeft, wallTop, wallRight - wallLeft, wallBottom - wallTop, 10);
        ctx.lineWidth = 6;
        ctx.strokeStyle = "#786552";
        ctx.stroke();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#F5EFE6";
        ctx.stroke();

        fillCorridorRect(wallLeft + 6, topCorridorY - band / 2, wallRight - wallLeft - 12, band);
        ctx.fillStyle = "#EDE4D6";
        ctx.fillRect(wallLeft + 14, topCorridorY - 2.5, wallRight - wallLeft - 28, 5);

        drawWindowSegment(wallLeft, wallTop + 90, wallLeft, wallTop + 190);
        drawWindowSegment(wallLeft, wallTop + 340, wallLeft, wallTop + 430);
        drawWindowSegment(wallLeft + 180, wallTop, wallLeft + 310, wallTop);

        // Rooftop / Terrace Garden Corner (2F bottom-right)
        if (terraceX && terraceW > 0) {
          ctx.save();
          drawRoundedRect(ctx, terraceX, terraceY, terraceW, terraceH, 12);
          ctx.fillStyle = "#E3EDD6";
          ctx.fill();
          ctx.strokeStyle = "#B7CE9E";
          ctx.lineWidth = 2;
          ctx.stroke();

          // Warm wooden deck strip on left side of terrace
          drawRoundedRect(ctx, terraceX + 12, terraceY + 34, terraceW * 0.44, terraceH - 48, 8);
          ctx.fillStyle = "#DFC8A8";
          ctx.fill();
          ctx.strokeStyle = "#B89B74";
          ctx.lineWidth = 1.4;
          ctx.stroke();

          // Grass tufts
          ctx.fillStyle = "rgba(101, 163, 13, 0.16)";
          for (let gx = terraceX + terraceW * 0.5; gx < terraceX + terraceW - 18; gx += 38) {
            for (let gy = terraceY + 38; gy < terraceY + terraceH - 18; gy += 38) {
              ctx.beginPath();
              ctx.arc(gx + ((gy * 5) % 9), gy, 2.6, 0, Math.PI * 2);
              ctx.fill();
            }
          }

          drawAtlasProp("olive_tree", terraceX + terraceW - 46, terraceY + terraceH - 14, { w: 40, maxH: 64, anchor: "bl" });
          drawAtlasProp("bamboo_pot", terraceX + terraceW - 88, terraceY + 46, { w: 28, maxH: 54 });
          drawAtlasProp("camellia_pot", terraceX + terraceW * 0.52, terraceY + terraceH - 16, { w: 32, maxH: 46, anchor: "bl" });
          drawAtlasProp("shrub_peach", terraceX + terraceW - 28, terraceY + 44, { w: 24, anchor: "center" });
          drawAtlasProp("shrub_yellow", terraceX + terraceW * 0.64, terraceY + 52, { w: 24, anchor: "center" });
          drawAtlasProp("writing_bench", terraceX + 26, terraceY + 52, { w: 48, maxH: 28 });
          drawAtlasProp("floor_pouf", terraceX + 34, terraceY + terraceH - 22, { w: 30, anchor: "bl" });
          drawAtlasProp("floor_lamp", terraceX + terraceW * 0.36, terraceY + 46, { h: 40 });

          ctx.font = "700 11px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
          ctx.fillStyle = "rgba(63, 98, 18, 0.9)";
          ctx.textBaseline = "middle";
          ctx.fillText("ROOFTOP TERRACE · 옥상 테라스 정원", terraceX + 14, terraceY + 16);
          ctx.restore();
        }

        ctx.save();
        ctx.font = "700 10.5px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillStyle = "rgba(107, 91, 75, 0.85)";
        ctx.textBaseline = "middle";
        ctx.fillText("2F 독립·별채층 · STANDALONE ANNEXES", wallLeft + 18, topCorridorY);
        ctx.restore();
      } else if (currentFloor === "3F") {
        // 3F attic: local-only rooms. Dashed inner line hints "not every PC has these".
        drawRoundedRect(ctx, wallLeft, wallTop, wallRight - wallLeft, wallBottom - wallTop, 10);
        ctx.fillStyle = "rgba(226, 232, 240, 0.28)";
        ctx.fill();
        ctx.lineWidth = 6;
        ctx.strokeStyle = "#6B7280";
        ctx.stroke();
        ctx.save();
        ctx.setLineDash([8, 6]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#F1F5F9";
        ctx.stroke();
        ctx.restore();

        fillCorridorRect(wallLeft + 6, topCorridorY - band / 2, wallRight - wallLeft - 12, band);
        ctx.fillStyle = "#E5E7EB";
        ctx.fillRect(wallLeft + 14, topCorridorY - 2.5, wallRight - wallLeft - 28, 5);

        drawWindowSegment(wallLeft, wallTop + 90, wallLeft, wallTop + 190);
        drawWindowSegment(wallLeft + 180, wallTop, wallLeft + 310, wallTop);

        ctx.save();
        ctx.font = "700 10.5px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillStyle = "rgba(75, 85, 99, 0.85)";
        ctx.textBaseline = "middle";
        ctx.fillText("3F 로컬 전용층 · LOCAL-ONLY (이 PC에 없는 방은 반투명)", wallLeft + 18, topCorridorY);
        ctx.restore();
      }
      return;
    }

    // Garden / Courtyard zone for Standalone Annexes (Bottom-Right)
    if (gardenX && gardenW > 0) {
      ctx.save();
      drawRoundedRect(ctx, gardenX, gardenY, gardenW + 10, gardenH, 12);
      ctx.fillStyle = "#E3EDD6";
      ctx.fill();
      ctx.strokeStyle = "#C3D4AE";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Subtle grass tufts & garden bushes
      ctx.fillStyle = "rgba(101, 163, 13, 0.14)";
      for (let gx = gardenX + 16; gx < gardenX + gardenW; gx += 34) {
        for (let gy = gardenY + 18; gy < gardenY + gardenH - 12; gy += 36) {
          ctx.beginPath();
          ctx.arc(gx + ((gy * 7) % 11), gy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const bushSpots = [
        [gardenX + 11, gardenY + 32],
        [gardenX + gardenW - 10, gardenY + gardenH - 14],
        [gardenX + 18, gardenY + gardenH - 14],
        [gardenX + gardenW - 14, gardenY + 26],
      ];
      for (const [index, [bx, by]] of bushSpots.entries()) {
        const shrub = index % 2 === 0 ? "shrub_peach" : "shrub_yellow";
        if (drawAtlasProp(shrub, bx, by, { w: 19, anchor: "center" })) continue;
        drawSoftShadow(bx, by + 5, 8.5, 3.5);
        ctx.fillStyle = "#7CB342";
        ctx.beginPath();
        ctx.arc(bx, by, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = PROP_OUTLINE;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = "#A3D977";
        ctx.beginPath();
        ctx.arc(bx - 2, by - 2, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#FBCFE8";
        ctx.beginPath();
        ctx.arc(bx + 2.5, by - 1.5, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#FEF08A";
        ctx.beginPath();
        ctx.arc(bx - 2.5, by + 2, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Connected Wooden Corridors (Surrounding Lounge without crossing it)
    const corridorBand = 18;

    // Horizontal corridors
    fillCorridorRect(leftOuterSpineX - corridorBand / 2, topCorridorY - corridorBand / 2, availW - (leftOuterSpineX - padX) + corridorBand / 2, corridorBand);
    fillCorridorRect(leftOuterSpineX - corridorBand / 2, upperMidCorridorY - corridorBand / 2, rightSpineX - leftOuterSpineX + corridorBand, corridorBand);
    fillCorridorRect(leftOuterSpineX - corridorBand / 2, lowerCorridorY - corridorBand / 2, rightSpineX - leftOuterSpineX + corridorBand, corridorBand);

    // Vertical corridor spines
    fillCorridorRect(leftOuterSpineX - corridorBand / 2, topCorridorY - corridorBand / 2, corridorBand, lowerCorridorY - topCorridorY + corridorBand);
    fillCorridorRect(midLeftSpineX - corridorBand / 2, upperMidCorridorY - corridorBand / 2, corridorBand, lowerCorridorY - upperMidCorridorY + corridorBand);
    fillCorridorRect(rightSpineX - corridorBand / 2, topCorridorY - corridorBand / 2, corridorBand, (houseBottomY || lowerCorridorY + 120) - topCorridorY - 12);

    // Soft center runner strip inside corridors
    ctx.fillStyle = "#EDE4D6";
    ctx.fillRect(leftOuterSpineX, topCorridorY - 2.5, availW - (leftOuterSpineX - padX), 5);
    ctx.fillRect(leftOuterSpineX, upperMidCorridorY - 2.5, rightSpineX - leftOuterSpineX, 5);
    ctx.fillRect(leftOuterSpineX, lowerCorridorY - 2.5, rightSpineX - leftOuterSpineX, 5);
    ctx.fillRect(leftOuterSpineX - 2.5, topCorridorY, 5, lowerCorridorY - topCorridorY);
    ctx.fillRect(midLeftSpineX - 2.5, upperMidCorridorY, 5, lowerCorridorY - upperMidCorridorY);
    ctx.fillRect(rightSpineX - 2.5, topCorridorY, 5, (houseBottomY || lowerCorridorY + 120) - topCorridorY - 16);

    // Stepping stones from rightSpineX into each Standalone Annex
    for (const id of ["household-double-entry-app", "Korean", "Travel"]) {
      const r = roomRects.get(id);
      if (!r) continue;
      const sx = rightSpineX + 10;
      const ex = r.x - 4;
      const sy = r.door.y;
      ctx.fillStyle = "#D6CEC2";
      for (let x = sx; x < ex; x += 10) {
        drawRoundedRect(ctx, x, sy - 4, 7, 8, 2);
        ctx.fill();
      }
    }

    // Thick Outer Architectural House Wall (L-shaped main house)
    const wallLeft = Math.max(6, padX - 8);
    const wallTop = Math.max(4, padTop - 6);
    const wallRightTop = padX + availW + 6;
    const wallRightMain = houseRightX || rightSpineX + 10;
    const wallHubBottom = (hubBottomY || topCorridorY) + 14;
    const wallBottom = (houseBottomY || lowerCorridorY + 140) + 4;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(wallLeft, wallTop);
    ctx.lineTo(wallRightTop, wallTop);
    ctx.lineTo(wallRightTop, wallHubBottom);
    ctx.lineTo(wallRightMain, wallHubBottom);
    ctx.lineTo(wallRightMain, wallBottom);
    ctx.lineTo(wallLeft, wallBottom);
    ctx.closePath();
    ctx.lineWidth = 6;
    ctx.strokeStyle = "#6B5B4B";
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#F5EFE6";
    ctx.stroke();
    ctx.restore();

    // Sky-blue double-line glass windows along outer walls
    drawWindowSegment(wallLeft, wallTop + 140, wallLeft, wallTop + 210);
    drawWindowSegment(wallLeft, wallTop + 310, wallLeft, wallTop + 390);
    drawWindowSegment(wallLeft, wallTop + 490, wallLeft, wallTop + 560);
    drawWindowSegment(wallLeft + 90, wallBottom, wallLeft + 170, wallBottom);
    drawWindowSegment(wallLeft + 290, wallBottom, wallLeft + 370, wallBottom);
    drawWindowSegment(wallLeft + 480, wallBottom, wallLeft + 550, wallBottom);
    drawWindowSegment(wallLeft + 420, wallTop, wallLeft + 510, wallTop);
    drawWindowSegment(wallLeft + 710, wallTop, wallLeft + 800, wallTop);

    // Subtle Zone Labels
    ctx.save();
    ctx.font = "700 9.5px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillStyle = "rgba(107, 91, 75, 0.78)";
    ctx.textBaseline = "middle";
    ctx.fillText("UTILITY · 윤활유·설비실", leftOuterSpineX + 14, topCorridorY);
    ctx.fillText("KNOWLEDGE CORE · 지식 코어 (안방/서재)", leftOuterSpineX + 14, upperMidCorridorY);
    ctx.fillText("STUDIO · 스튜디오·작업실", leftOuterSpineX + 14, lowerCorridorY);
    if (gardenX) {
      ctx.fillStyle = "rgba(77, 124, 15, 0.85)";
      ctx.fillText("STANDALONE · 독립 별채", gardenX + 12, gardenY + 12);
    }
    ctx.restore();
  }

  function drawEntranceGate() {
    const r = entranceRect;
    ctx.save();
    drawRoundedRect(ctx, r.x, r.y, r.w, r.h, 8);
    ctx.fillStyle = "#DFD6C7";
    ctx.fill();
    ctx.strokeStyle = "#8C7B68";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Stone entrance tiles
    ctx.fillStyle = "#D2C7B5";
    ctx.fillRect(r.x + 5, r.y + 5, r.w - 10, r.h - 10);

    // Shoe rack on left wall (soft-chibi rounded style)
    if (!drawAtlasProp("shoe_rack", r.x + 6, r.y + 22, { w: 18 })) {
      drawSoftRect(r.x + 7, r.y + 24, 15, 25, 3, "#C68B59", { lw: 1.2, shadow: true });
      drawSoftRect(r.x + 9, r.y + 27, 4.5, 5, 1.5, "#93C5FD", { lw: 0.9 });
      drawSoftRect(r.x + 15, r.y + 27, 4.5, 5, 1.5, "#93C5FD", { lw: 0.9 });
      drawSoftRect(r.x + 9, r.y + 36, 4.5, 5, 1.5, "#FCA5A5", { lw: 0.9 });
      drawSoftRect(r.x + 15, r.y + 36, 4.5, 5, 1.5, "#FCA5A5", { lw: 0.9 });
    }

    drawAtlasProp("umbrella_stand", r.x + r.w - 24, r.y + 20, { h: 24 });

    // Welcome mat (preserve natural aspect ratio so sprite never squashes)
    const matW = Math.min(36, r.w - 28);
    const mx = r.x + r.w - matW - 8;
    const my = r.y + r.h - 24;
    if (!drawAtlasProp("welcome_mat", mx, my, { w: matW, shadow: false })) {
      drawSoftRect(mx, my, matW, 14, 4, "#C26D3A", { lw: 1.2 });
      drawSoftRect(mx + 2, my + 2, matW - 4, 10, 2.5, null, { outline: "#FDE68A", lw: 1 });
    }

    // Open front door leaf + swing arc at bottom threshold
    const doorPivotX = r.x + r.w - 12;
    const doorPivotY = r.y + r.h - 2;
    ctx.strokeStyle = "rgba(120, 113, 108, 0.55)";
    ctx.setLineDash([3, 2]);
    ctx.beginPath();
    ctx.arc(doorPivotX, doorPivotY, 18, Math.PI, Math.PI * 1.45);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = "#5C3A24";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(doorPivotX, doorPivotY);
    ctx.lineTo(doorPivotX - 15, doorPivotY - 12);
    ctx.stroke();

    // Gate label
    ctx.fillStyle = "#1C1917";
    ctx.font = "700 9px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("현관 GATE", r.x + r.w / 2, r.y + 14);

    ctx.restore();
  }

  function drawInternalPassages() {
    for (const [idA, idB] of INTERNAL_PASSAGES) {
      const a = roomRects.get(idA);
      const b = roomRects.get(idB);
      if (!a || !b) continue;

      // Horizontal adjacency (side-by-side)
      const hGap = b.x - (a.x + a.w);
      if (hGap >= -2 && hGap <= 28 && Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y) + WALL_TOP_H + 16) {
        const x1 = a.x + a.w;
        const x2 = b.x;
        const topY = Math.max(a.y, b.y) + WALL_TOP_H + 14;
        const botY = Math.min(a.y + a.h, b.y + b.h) - 12;
        const passH = Math.min(26, botY - topY);
        const py = (topY + botY) / 2 - passH / 2;

        ctx.save();
        ctx.fillStyle = "#F5EFE6";
        ctx.fillRect(x1 - 2, py, x2 - x1 + 4, passH);
        ctx.fillStyle = "#B89F82";
        ctx.fillRect(x1 - 2, py - 2, x2 - x1 + 4, 2);
        ctx.fillRect(x1 - 2, py + passH, x2 - x1 + 4, 2);
        ctx.restore();
        continue;
      }

      // Vertical adjacency (top-bottom shared wall, e.g., knowledge-inbox <-> personal-notes)
      const vGap = b.y - (a.y + a.h);
      if (vGap >= -2 && vGap <= 20 && Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) + 24) {
        const y1 = a.y + a.h;
        const y2 = b.y;
        const leftX = Math.max(a.x, b.x) + 18;
        const rightX = Math.min(a.x + a.w, b.x + b.w) - 18;
        const passW = Math.min(28, rightX - leftX);
        const px = (leftX + rightX) / 2 - passW / 2;

        ctx.save();
        ctx.fillStyle = "#F5EFE6";
        ctx.fillRect(px, y1 - 2, passW, y2 - y1 + WALL_TOP_H + 4);
        ctx.fillStyle = "#B89F82";
        ctx.fillRect(px - 2, y1 - 2, 2, y2 - y1 + WALL_TOP_H + 4);
        ctx.fillRect(px + passW, y1 - 2, 2, y2 - y1 + WALL_TOP_H + 4);
        ctx.restore();
      }
    }
  }

  function drawElevator(elv) {
    const { x, y, w, h, floor, upFloor, downFloor, panelRect, upBtn, downBtn } = elv;
    const ink = "#4A3730";
    const upHovered = hoveredKey === "elv:up";
    const downHovered = hoveredKey === "elv:down";

    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // 1) Elevator housing shell (flat pastel storybook style matching Dororong rooms)
    drawRoundedRect(ctx, x + 2, y + 3, w, h, 9);
    ctx.fillStyle = "rgba(74, 55, 48, 0.09)";
    ctx.fill();

    drawRoundedRect(ctx, x, y, w, h, 9);
    ctx.fillStyle = "#F5EEE6";
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = ink;
    ctx.stroke();

    // Soft top fascia strip
    ctx.save();
    drawRoundedRect(ctx, x, y, w, h, 9);
    ctx.clip();
    ctx.fillStyle = "#E6DBCE";
    ctx.fillRect(x, y, w, 26);
    ctx.fillStyle = "#D2C3B0";
    ctx.fillRect(x, y + 25, w, 2);
    ctx.restore();

    // 2) Top floor display indicator ("B1" / "1F" / "2F")
    const dispW = Math.min(w - 18, 56);
    const dispH = 16;
    const dispX = x + (w - dispW) / 2;
    const dispY = y + 5;
    drawRoundedRect(ctx, dispX, dispY, dispW, dispH, 5);
    ctx.fillStyle = "#4A3730";
    ctx.fill();

    ctx.font = "700 10px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillStyle = "#FDE68A";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(floor || "1F", x + w / 2, dispY + dispH / 2 + 0.5);

    // 3) Double sliding pastel doors (slide open when a secretary is riding/waiting)
    const secretaryUsing = secretaries.some(
      (s) => secretaryVisibleOnFloor(s) && s.job && Math.hypot(s.x - elv.cx, s.y - elv.cy) < 52
    );
    const framePadX = Math.max(8, Math.round(w * 0.09));
    const doorTop = y + 32;
    const doorBot = y + h - 9;
    const doorAreaW = w - framePadX * 2;
    const doorAreaH = Math.max(36, doorBot - doorTop);
    const midX = x + w / 2;

    // Outer door frame
    drawRoundedRect(ctx, x + framePadX - 2, doorTop - 2, doorAreaW + 4, doorAreaH + 4, 6);
    ctx.fillStyle = "#DFD3C3";
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = ink;
    ctx.stroke();

    // Warm elevator interior behind sliding doors
    drawRoundedRect(ctx, x + framePadX, doorTop, doorAreaW, doorAreaH, 4);
    ctx.fillStyle = secretaryUsing ? "#FEF6E4" : "#D6CEC2";
    ctx.fill();

    // Left & right sliding door leaves
    const leafW = doorAreaW / 2;
    const slide = secretaryUsing ? leafW * 0.68 : 0;
    const doorFill = upHovered || downHovered ? "#EDF5F1" : "#E3ECE8";

    ctx.save();
    drawRoundedRect(ctx, x + framePadX, doorTop, doorAreaW, doorAreaH, 4);
    ctx.clip();

    const leftX = x + framePadX - slide;
    const rightX = midX + 0.5 + slide;
    drawRoundedRect(ctx, leftX, doorTop, leafW - 0.5, doorAreaH, 3);
    ctx.fillStyle = doorFill;
    ctx.fill();
    drawRoundedRect(ctx, rightX, doorTop, leafW - 0.5, doorAreaH, 3);
    ctx.fillStyle = doorFill;
    ctx.fill();

    // Subtle vertical pastel sheen on each door leaf
    ctx.fillStyle = "rgba(255, 253, 249, 0.65)";
    ctx.fillRect(leftX + 4, doorTop + 5, Math.max(3, leafW * 0.18), doorAreaH - 10);
    ctx.fillRect(rightX + 4, doorTop + 5, Math.max(3, leafW * 0.18), doorAreaH - 10);

    // Cute rounded door windows
    const winW = Math.max(8, leafW * 0.48);
    const winH = Math.max(12, Math.min(24, doorAreaH * 0.34));
    const winY = doorTop + Math.max(6, doorAreaH * 0.15);
    for (const wx of [leftX + (leafW - winW) / 2, rightX + (leafW - winW) / 2]) {
      drawRoundedRect(ctx, wx, winY, winW, winH, 3);
      ctx.fillStyle = "#FFF9F2";
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = "rgba(74, 55, 48, 0.55)";
      ctx.stroke();
    }

    // Center door seam line(s)
    ctx.beginPath();
    if (slide > 0.5) {
      ctx.moveTo(leftX + leafW - 0.5, doorTop);
      ctx.lineTo(leftX + leafW - 0.5, doorTop + doorAreaH);
      ctx.moveTo(rightX, doorTop);
      ctx.lineTo(rightX, doorTop + doorAreaH);
    } else {
      ctx.moveTo(midX, doorTop);
      ctx.lineTo(midX, doorTop + doorAreaH);
    }
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = ink;
    ctx.stroke();
    ctx.restore();

    drawRoundedRect(ctx, x + framePadX, doorTop, doorAreaW, doorAreaH, 4);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = ink;
    ctx.stroke();

    // Bottom threshold mat facing the corridor
    const matW = Math.min(doorAreaW * 0.72, 54);
    drawRoundedRect(ctx, midX - matW / 2, y + h - 5, matW, 7, 3);
    ctx.fillStyle = "#F3E5D4";
    ctx.fill();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = "rgba(74, 55, 48, 0.45)";
    ctx.stroke();

    // 4) Side Call Button Plate (right next to the elevator)
    drawRoundedRect(ctx, panelRect.x + 1, panelRect.y + 2, panelRect.w, panelRect.h, 8);
    ctx.fillStyle = "rgba(74, 55, 48, 0.08)";
    ctx.fill();

    drawRoundedRect(ctx, panelRect.x, panelRect.y, panelRect.w, panelRect.h, 8);
    ctx.fillStyle = "#FFF9F2";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = ink;
    ctx.stroke();

    const drawTriangleBtn = (btn, dir, targetFloor, isHovered) => {
      const enabled = Boolean(targetFloor);
      const isUp = dir === "up";
      const cx = btn.x + btn.w / 2;
      const cy = btn.y + btn.h / 2;

      drawRoundedRect(ctx, btn.x, btn.y, btn.w, btn.h, 6);
      if (!enabled) {
        ctx.fillStyle = "#EFECE7";
      } else if (isHovered) {
        ctx.fillStyle = isUp ? "#FEF3C7" : "#E0E7FF";
      } else {
        ctx.fillStyle = isUp ? "#FBE4E6" : "#ECE8F6";
      }
      ctx.fill();

      ctx.lineWidth = isHovered && enabled ? 1.8 : 1.25;
      ctx.strokeStyle = !enabled
        ? "rgba(74, 55, 48, 0.22)"
        : isHovered
          ? isUp
            ? "#D97706"
            : "#4F46E5"
          : ink;
      ctx.stroke();

      // Triangle glyph (▲ or ▼)
      const triR = Math.max(5.5, Math.min(btn.w, btn.h) * 0.25);
      const triCy = enabled ? cy - 4.5 : cy;
      ctx.beginPath();
      if (isUp) {
        ctx.moveTo(cx, triCy - triR);
        ctx.lineTo(cx + triR * 1.1, triCy + triR * 0.75);
        ctx.lineTo(cx - triR * 1.1, triCy + triR * 0.75);
      } else {
        ctx.moveTo(cx, triCy + triR);
        ctx.lineTo(cx + triR * 1.1, triCy - triR * 0.75);
        ctx.lineTo(cx - triR * 1.1, triCy - triR * 0.75);
      }
      ctx.closePath();
      ctx.fillStyle = !enabled
        ? "rgba(74, 55, 48, 0.2)"
        : isHovered
          ? isUp
            ? "#D97706"
            : "#4F46E5"
          : ink;
      ctx.fill();

      // Tiny target floor text underneath the triangle when enabled
      if (enabled) {
        ctx.font = "700 8.5px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillStyle = isHovered ? (isUp ? "#B45309" : "#4338CA") : ink;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(targetFloor, cx, btn.y + btn.h - 6.5);
      }
    };

    drawTriangleBtn(upBtn, "up", upFloor, upHovered);
    drawTriangleBtn(downBtn, "down", downFloor, downHovered);

    ctx.restore();
  }

  function drawPorts(rect, highlightColor) {
    const portEntries = Object.values(rect.ports);
    for (const pt of portEntries) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = "#FFFDF9";
      ctx.fill();
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = highlightColor || "#9C8E7B";
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 1.7, 0, Math.PI * 2);
      ctx.fillStyle = highlightColor || "#78716C";
      ctx.fill();
    }
  }

  function draw25DRoomShell(rect, palette, borderColor, borderWidth) {
    ctx.fillStyle = "rgba(28, 25, 23, 0.08)";
    drawRoundedRect(ctx, rect.x + 2, rect.y + 4, rect.w, rect.h, 8);
    ctx.fill();

    drawRoundedRect(ctx, rect.x, rect.y, rect.w, rect.h, 8);
    ctx.fillStyle = palette.floor;
    ctx.fill();

    ctx.save();
    ctx.clip();

    if (palette.tileAlt) {
      const ts = 16;
      ctx.fillStyle = palette.tileAlt;
      for (let ty = rect.y + WALL_TOP_H; ty < rect.y + rect.h; ty += ts) {
        for (let tx = rect.x; tx < rect.x + rect.w; tx += ts) {
          if ((Math.floor(tx / ts) + Math.floor(ty / ts)) % 2 === 0) {
            ctx.fillRect(tx, ty, ts, ts);
          }
        }
      }
    }

    // 2.5D top wall
    ctx.fillStyle = palette.wallFace;
    ctx.fillRect(rect.x, rect.y, rect.w, WALL_TOP_H);
    ctx.fillStyle = palette.wallTop;
    ctx.fillRect(rect.x, rect.y, rect.w, 3);
    ctx.fillStyle = palette.baseboard;
    ctx.fillRect(rect.x, rect.y + WALL_TOP_H - 3, rect.w, 3);

    // Doorway opening on corridor side
    const doorLen = 24;
    if (rect.doorSide === "top") {
      const dx = rect.door.x - doorLen / 2;
      ctx.fillStyle = "#F6F0E6";
      ctx.fillRect(dx, rect.y, doorLen, WALL_TOP_H);
      ctx.fillStyle = "#D6C7B2";
      ctx.fillRect(dx - 2, rect.y, 2, WALL_TOP_H);
      ctx.fillRect(dx + doorLen, rect.y, 2, WALL_TOP_H);
    } else if (rect.doorSide === "bottom") {
      const dx = rect.door.x - doorLen / 2;
      ctx.fillStyle = "#F6F0E6";
      ctx.fillRect(dx, rect.y + rect.h - 4, doorLen, 4);
    } else if (rect.doorSide === "left") {
      const dy = rect.door.y - doorLen / 2;
      ctx.fillStyle = "#F6F0E6";
      ctx.fillRect(rect.x, dy, 4, doorLen);
    } else if (rect.doorSide === "right") {
      const dy = rect.door.y - doorLen / 2;
      ctx.fillStyle = "#F6F0E6";
      ctx.fillRect(rect.x + rect.w - 4, dy, 4, doorLen);
    }

    // Lounge also gets side/bottom thresholds to feel like a central hub
    if (rect.isLounge) {
      ctx.fillStyle = "#F6F0E6";
      ctx.fillRect(rect.cx - 12, rect.y + rect.h - 4, 24, 4);
      ctx.fillRect(rect.x, rect.cy - 12, 4, 24);
      ctx.fillRect(rect.x + rect.w - 4, rect.cy - 12, 4, 24);
    }

    ctx.restore();

    drawRoundedRect(ctx, rect.x, rect.y, rect.w, rect.h, 8);
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = borderWidth;
    ctx.stroke();
  }

  function drawHubFurniture(rect, now) {
    const blink = Math.floor(now / 420) % 3;
    const x = rect.x + 12;
    const y = rect.y + WALL_TOP_H + 21;
    const w = rect.w - 24;
    const h = rect.y + rect.h - y - 6;

    if (rect.hubKind === "mcp") {
      // Soft cable tray strip
      drawSoftRect(rect.x + 12, rect.y + rect.h - 14, rect.w - 24, 6, 3, "#334155", { lw: 1 });
      const rackCount = 3;
      const rackW = Math.min(36, Math.floor((w - 52) / rackCount));
      const rackH = Math.min(42, h - 8);
      for (let r = 0; r < rackCount; r += 1) {
        const rx = x + 6 + r * (rackW + 10);
        const ry = y + 2;
        if (!drawAtlasProp("server_rack", rx, ry, { w: rackW, maxH: rackH })) {
          drawSoftRect(rx, ry, rackW, rackH, 5, "#475569", { lw: 1.3, shadow: true });
          for (let s = 0; s < 3; s += 1) {
            const sy = ry + 5 + s * 11;
            drawSoftRect(rx + 4, sy, rackW - 8, 7, 2, "#334155", { lw: 0.9 });
            ctx.fillStyle = (r + s + blink) % 2 === 0 ? "#67E8F9" : "#6EE7B7";
            ctx.beginPath();
            ctx.arc(rx + 8, sy + 3.5, 1.8, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = (s + blink) % 3 === 0 ? "#FDE047" : "#64748B";
            ctx.beginPath();
            ctx.arc(rx + rackW - 8, sy + 3.5, 1.8, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      drawAtlasProp("plant_monstera", rect.x + rect.w - 36, rect.y + rect.h - 38, { w: 28 });
    } else if (rect.hubKind === "skills") {
      const shelfCount = 3;
      const shelfW = Math.min(42, Math.floor((w - 64) / shelfCount));
      const bookColors = ["#FCA5A5", "#93C5FD", "#6EE7B7", "#FDE047", "#C4B5FD", "#FBCFE8"];
      for (let i = 0; i < shelfCount; i += 1) {
        const bx = x + 4 + i * (shelfW + 8);
        const by = y + 2;
        if (!drawAtlasProp("library_bookshelf", bx, by, { w: shelfW, maxH: h - 2 })) {
          drawSoftRect(bx, by, shelfW, 34, 5, "#D99B66", { lw: 1.3, shadow: true });
          drawSoftRect(bx + 3, by + 16, shelfW - 6, 2, 1, "#9A6238", { lw: 0 });
          for (let b = 0; b < 5; b += 1) {
            drawSoftRect(bx + 4 + b * 6, by + 4, 4.5, 10, 1, bookColors[(i * 3 + b) % bookColors.length], { lw: 0.8 });
            drawSoftRect(bx + 4 + b * 6, by + 19, 4.5, 11, 1, bookColors[(i * 2 + b + 2) % bookColors.length], { lw: 0.8 });
          }
        }
      }
      const tx = rect.x + rect.w - 58;
      const ty = y + 12;
      drawAtlasProp("floor_lamp", tx - 16, y + 4, { h: Math.min(38, h - 4) });
      if (!drawAtlasProp("reading_table", tx, ty, { w: 42, maxH: h - 12 })) {
        drawSoftRect(tx, ty, 40, 22, 5, "#DDA169", { lw: 1.3, shadow: true });
        drawSoftRect(tx + 12, ty + 4, 16, 10, 2, "#FFFDF9", { lw: 1 });
      }
    } else if (rect.hubKind === "auth") {
      const vx = x + 8;
      const vy = y + 2;
      if (!drawAtlasProp("vault_safe", vx, vy, { w: 40, maxH: h - 2 })) {
        drawSoftRect(vx, vy, 38, 40, 7, "#94A3B8", { lw: 1.4, shadow: true });
        drawSoftRect(vx + 4, vy + 4, 30, 32, 5, "#CBD5E1", { lw: 1 });
        ctx.beginPath();
        ctx.arc(vx + 19, vy + 20, 8, 0, Math.PI * 2);
        ctx.fillStyle = "#F1F5F9";
        ctx.fill();
        ctx.strokeStyle = PROP_OUTLINE;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(vx + 13, vy + 20);
        ctx.lineTo(vx + 25, vy + 20);
        ctx.moveTo(vx + 19, vy + 14);
        ctx.lineTo(vx + 19, vy + 26);
        ctx.stroke();
      }

      const sx = vx + 52;
      const sy = vy + 6;
      if (!drawAtlasProp("padlock_locker", sx, sy, { w: 28, maxH: h - 5 })) {
        drawSoftRect(sx, sy, 26, 28, 5, "#64748B", { lw: 1.3, shadow: true });
        drawSoftRect(sx + 7, sy + 12, 12, 10, 3, "#FDE047", { lw: 1.2 });
        ctx.strokeStyle = "#F59E0B";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sx + 13, sy + 11, 4, Math.PI, 0);
        ctx.stroke();
      }
      drawAtlasProp("rubber_plant", rect.x + rect.w - 36, rect.y + rect.h - 7, { w: 29, maxH: 36, anchor: "bl" });
    }
  }

  function drawProjectFurniture(rect, project, isActive, now) {
    const id = project?.id || rect.id;
    const fx = rect.x + 10;
    const fy = rect.y + WALL_TOP_H + 22;
    const rw = rect.w;
    const rh = rect.h - WALL_TOP_H - 26;
    const blink = Math.floor(now / 360) % 2 === 0;
    const rightX = rect.x + rw - 10;
    const botY = rect.y + rect.h - 8;

    if (id === "Agent visualization") {
      drawAtlasProp("rug_oval", rect.x + rw * 0.52, rect.y + WALL_TOP_H + (rect.h - WALL_TOP_H) * 0.62, {
        w: Math.min(120, rw * 0.48),
        anchor: "center",
        shadow: false,
      });
      const tableW = Math.min(78, rw * 0.40);
      if (!drawAtlasProp("village_drafting_table", fx, fy, { w: tableW, maxH: 54 })) {
        drawAtlasProp("corkboard", fx, fy, { w: Math.min(48, rw * 0.24) });
      }
      drawAtlasProp("bookshelf_tangerine", rightX - Math.min(42, rw * 0.19), fy - 2, { w: Math.min(40, rw * 0.18) });
      drawAtlasProp("floor_lamp", rightX - Math.min(62, rw * 0.27), fy - 4, { h: Math.min(44, rh * 0.42) });
      drawAtlasProp("office_chair", fx + 8, botY, { w: 27, anchor: "bl" });
      drawAtlasProp("cushion_yellow", rightX - Math.min(68, rw * 0.30), botY, {
        w: Math.min(30, rw * 0.15),
        anchor: "bl",
      });
      drawAtlasProp("camellia_pot", rightX - Math.min(32, rw * 0.17), botY, {
        w: Math.min(32, rw * 0.16),
        maxH: 42,
        anchor: "bl",
      });
      return;
    }

    if (id === "personal-wiki") {
      drawAtlasProp("rug_oval", rect.x + rw * 0.54, rect.y + WALL_TOP_H + (rect.h - WALL_TOP_H) * 0.62, {
        w: Math.min(96, rw * 0.56),
        anchor: "center",
        shadow: false,
        alpha: 0.88,
      });
      const deskW = Math.min(76, rw * 0.53);
      if (!drawAtlasProp("wiki_reading_desk", fx, fy, { w: deskW, maxH: 58 })) {
        drawAtlasProp("study_desk", fx, fy, { w: deskW, maxH: 58 });
      }
      // Weather window (blue sky + sun + cloud)
      const wx = rightX - 30;
      if (!drawAtlasProp("weather_window", wx, fy, { w: 30 })) {
        drawSoftRect(wx, fy, 28, 24, 5, "#BAE6FD", { lw: 1.3, shadow: true });
        ctx.fillStyle = "#FDE047";
        ctx.beginPath();
        ctx.arc(wx + 9, fy + 8, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = PROP_OUTLINE;
        ctx.lineWidth = 0.9;
        ctx.stroke();
        drawSoftRect(wx + 12, fy + 12, 12, 6, 3, "#FFFFFF", { lw: 0.9 });
      }
      drawAtlasProp("olive_tree", rightX - 32, botY, { w: 31, maxH: 49, anchor: "bl" });
    } else if (id === "knowledge-inbox") {
      const sorterW = Math.min(62, rw * 0.45);
      if (!drawAtlasProp("inbox_sorter", fx, fy, { w: sorterW, maxH: Math.min(48, rh * 0.55) })) {
        drawAtlasProp("mailbox_blue", fx + 2, fy, { w: 24 });
      }
      drawAtlasProp("news_rack", fx + 8, botY, { w: 32, maxH: 29, anchor: "bl" });
      drawAtlasProp("floor_lamp", rightX - 24, fy, { h: Math.min(38, rh * 0.45) });
    } else if (id === "sovits-control-bridge") {
      drawAtlasProp("rug_oval", rect.x + rw * 0.56, rect.y + WALL_TOP_H + (rect.h - WALL_TOP_H) * 0.64, {
        w: Math.min(104, rw * 0.46),
        anchor: "center",
        shadow: false,
      });
      // Acoustic foam panel wall
      if (!drawAtlasProp("acoustic_panel", fx, fy, { w: 54, maxH: 27, shadow: false })) {
        drawSoftRect(fx, fy, 54, 18, 4, "#475569", { lw: 1.3, shadow: true });
        for (let i = 0; i < 4; i += 1) {
          drawSoftRect(fx + 4 + i * 12, fy + 4, 9, 10, 2, "#64748B", { lw: 0.9 });
        }
      }
      // Studio desk + speakers + condenser mic + waveform monitor
      const dy = fy + 31;
      if (!drawAtlasProp("audio_desk", fx, dy, { w: 72, maxH: botY - dy })) {
        drawSoftRect(fx + 8, dy + 14, 48, 16, 4, "#C68B59", { lw: 1.3, shadow: true });
        drawSoftRect(fx, dy + 2, 11, 16, 3, "#44403C", { lw: 1.2 });
        drawSoftRect(fx + 53, dy + 2, 11, 16, 3, "#44403C", { lw: 1.2 });
        ctx.fillStyle = isActive ? "#C4B5FD" : "#78716C";
        ctx.beginPath();
        ctx.arc(fx + 5.5, dy + 10, 3, 0, Math.PI * 2);
        ctx.arc(fx + 58.5, dy + 10, 3, 0, Math.PI * 2);
        ctx.fill();
        drawSoftRect(fx + 14, dy + 1, 22, 14, 3, "#334155", { lw: 1.2 });
        ctx.fillStyle = isActive ? (blink ? "#6EE7B7" : "#C4B5FD") : "#64748B";
        ctx.fillRect(fx + 17, dy + 7, 4, 3);
        ctx.fillRect(fx + 22, dy + 4, 4, 7);
        ctx.fillRect(fx + 27, dy + 5, 4, 5);
        // Condenser mic stand
        drawSoftRect(fx + 41, dy + 5, 3, 11, 1, "#64748B", { lw: 0.9 });
        drawSoftRect(fx + 38, dy, 9, 7, 3, isActive && blink ? "#F9A8D4" : "#E2E8F0", { lw: 1.1 });
      }
      drawAtlasProp("office_chair", fx + 66, botY, { w: 26, anchor: "bl" });
      drawAtlasProp("bamboo_pot", rightX - 22, botY, { w: 22, maxH: 50, anchor: "bl" });
      drawAtlasProp("bookshelf_tangerine", rightX - 38, fy - 2, { w: 34 });
    } else if (id === "streamdeck-setup") {
      // Desk + 15-key colorful LED Stream Deck + 4 rotary dials
      if (!drawAtlasProp("streamdeck_desk", fx, fy + 6, { w: 68 })) {
        drawSoftRect(fx, fy + 8, 62, 26, 5, "#DDA169", { lw: 1.3, shadow: true });
        drawSoftRect(fx + 4, fy + 11, 26, 17, 3, "#334155", { lw: 1.1 });
        const keyColors = ["#93C5FD", "#6EE7B7", "#FDE047", "#FBCFE8", "#C4B5FD"];
        for (let r = 0; r < 3; r += 1) {
          for (let c = 0; c < 5; c += 1) {
            ctx.fillStyle = isActive
              ? keyColors[(r + c + (blink ? 1 : 0)) % keyColors.length]
              : "#64748B";
            ctx.fillRect(fx + 6.5 + c * 4.4, fy + 13.5 + r * 4.4, 3, 3);
          }
        }
        for (let d = 0; d < 4; d += 1) {
          const dx = fx + 38 + (d % 2) * 12;
          const dy = fy + 16 + Math.floor(d / 2) * 10;
          ctx.beginPath();
          ctx.arc(dx, dy, 4, 0, Math.PI * 2);
          ctx.fillStyle = "#475569";
          ctx.fill();
          ctx.strokeStyle = PROP_OUTLINE;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      }
      drawAtlasProp("office_chair", fx + 18, botY - 34, { w: 30 });
      drawAtlasProp("cushion_yellow", rightX - 38, botY - 32, { w: 32 });
      drawAtlasProp("floor_lamp", rightX - 26, fy - 2, { h: Math.min(40, rh * 0.42) });
    } else if (id === "household-double-entry-app") {
      drawAtlasProp("rug_oval", rect.x + rw * 0.56, rect.y + WALL_TOP_H + (rect.h - WALL_TOP_H) * 0.62, {
        w: Math.min(96, rw * 0.45),
        anchor: "center",
        shadow: false,
      });
      // Rising financial chart board
      if (!drawAtlasProp("chart_board", fx + 2, fy, { w: 48, maxH: 28 })) {
        drawSoftRect(fx + 2, fy, 46, 24, 5, "#FFFDF9", { lw: 1.3, shadow: true });
        drawSoftRect(fx + 8, fy + 14, 6, 7, 1.5, "#86EFAC", { lw: 0.8 });
        drawSoftRect(fx + 16, fy + 11, 6, 10, 1.5, "#86EFAC", { lw: 0.8 });
        drawSoftRect(fx + 24, fy + 8, 6, 13, 1.5, "#6EE7B7", { lw: 0.8 });
        drawSoftRect(fx + 32, fy + 4, 6, 17, 1.5, "#93C5FD", { lw: 0.8 });
      }
      // Double-entry ledger + calculator desk
      if (!drawAtlasProp("ledger_desk", fx + 2, fy + 32, { w: 62, maxH: botY - fy - 32 })) {
        drawSoftRect(fx + 2, fy + 30, 58, 20, 5, "#DDA169", { lw: 1.3, shadow: true });
        drawSoftRect(fx + 8, fy + 33, 22, 13, 2, "#FFFDF9", { lw: 1 });
        ctx.fillStyle = "#CBD5E1";
        ctx.fillRect(fx + 18.5, fy + 34, 1.5, 11);
        drawSoftRect(fx + 35, fy + 33, 13, 13, 3, "#64748B", { lw: 1 });
        // Tiny pink piggy bank
        ctx.beginPath();
        ctx.arc(fx + 53, fy + 39, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = "#FBCFE8";
        ctx.fill();
        ctx.strokeStyle = PROP_OUTLINE;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      drawAtlasProp("rubber_plant", rightX - 31, botY, { w: 31, maxH: 42, anchor: "bl" });
      drawAtlasProp("bookshelf_tangerine", rightX - 36, fy - 2, { w: 32 });
    } else if (id === "Settings") {
      // Dual server racks (Win <-> Linux green LED) + red toolbox
      if (!drawAtlasProp("dual_server", fx, fy, { w: 44, maxH: 36 })) {
        drawSoftRect(fx, fy, 18, 30, 4, "#475569", { lw: 1.3, shadow: true });
        drawSoftRect(fx + 26, fy, 18, 30, 4, "#475569", { lw: 1.3, shadow: true });
        ctx.fillStyle = "#4ADE80";
        ctx.beginPath();
        ctx.arc(fx + 6, fy + 8, 2.5, 0, Math.PI * 2);
        ctx.arc(fx + 32, fy + 8, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#34D399";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(fx + 18, fy + 13);
        ctx.lineTo(fx + 26, fy + 13);
        ctx.stroke();
      }
      if (!drawAtlasProp("toolbox_red", fx + 48, fy + 16, { w: 22 })) {
        drawSoftRect(fx + 48, fy + 17, 18, 13, 3, "#F87171", { lw: 1.2, shadow: true });
        drawSoftRect(fx + 53, fy + 14, 8, 3.5, 1.5, "#CBD5E1", { lw: 1 });
      }
      drawAtlasProp("bookshelf_tangerine", rightX - 36, fy - 2, { w: 32 });
    } else if (id === "Automation") {
      if (!drawAtlasProp("timer_terminal", fx + 2, fy, { w: 48, maxH: 44 })) {
        // Gear / timer panel
        drawSoftRect(fx + 2, fy, 38, 19, 5, "#475569", { lw: 1.3, shadow: true });
        ctx.fillStyle = isActive && blink ? "#FDE047" : "#CBD5E1";
        ctx.beginPath();
        ctx.arc(fx + 14, fy + 9.5, 5, 0, Math.PI * 2);
        ctx.arc(fx + 27, fy + 9.5, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = PROP_OUTLINE;
        ctx.lineWidth = 1;
        ctx.stroke();
        // Batch execution terminal desk
        drawSoftRect(fx + 2, fy + 24, 46, 17, 4, "#CBD5E1", { lw: 1.2, shadow: true });
        drawSoftRect(fx + 8, fy + 16, 28, 13, 3, "#334155", { lw: 1.2 });
        ctx.fillStyle = "#6EE7B7";
        ctx.fillRect(fx + 11, fy + 19, 15, 2);
        ctx.fillRect(fx + 11, fy + 23, 11, 2);
      }
      drawAtlasProp("office_chair", fx + 52, fy + 18, { w: 26 });
      drawAtlasProp("floor_lamp", rightX - 24, fy - 2, { h: Math.min(36, rh * 0.6) });
    } else if (id === "mcp-making") {
      // Protocol test bench + multi-port hub box
      if (!drawAtlasProp("workbench_hub", fx, fy + 4, { w: 60 })) {
        drawSoftRect(fx, fy + 12, 56, 19, 4, "#94A3B8", { lw: 1.3, shadow: true });
        drawSoftRect(fx + 4, fy + 2, 24, 13, 3, "#334155", { lw: 1.2 });
        drawSoftRect(fx + 6, fy + 4, 20, 9, 2, isActive ? "#67E8F9" : "#64748B", { lw: 0 });
        drawSoftRect(fx + 32, fy + 15, 20, 11, 3, "#475569", { lw: 1.1 });
        for (let p = 0; p < 4; p += 1) {
          ctx.fillStyle = (p + (blink ? 1 : 0)) % 2 === 0 ? "#6EE7B7" : "#FDE047";
          ctx.beginPath();
          ctx.arc(fx + 35 + p * 4.5, fy + 20.5, 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      drawAtlasProp("office_chair", fx + 60, fy + 12, { w: 26 });
      drawAtlasProp("corner_plant", rightX - 28, fy + 4, { w: 26, maxH: 34 });
    } else if (id === "personal-notes") {
      drawAtlasProp("bookshelf_tangerine", fx, fy - 2, { w: 28 });
      if (!drawAtlasProp("study_desk", fx + 32, botY, { w: 38, maxH: botY - fy, anchor: "bl" })) {
        drawSoftRect(fx + 32, fy + 14, 30, 16, 4, "#DDA169", { lw: 1.2, shadow: true });
        drawSoftRect(fx + 49, fy + 5, 9, 6, 2, "#FEF08A", { lw: 1 });
        drawSoftRect(fx + 52.5, fy + 11, 2, 5, 1, "#64748B", { lw: 0 });
      }
      drawAtlasProp("cushion_yellow", rightX - 28, fy + 8, { w: 24 });
    } else if (id === "Korean") {
      // Wall Hangul frame ("가나다")
      if (!drawAtlasProp("hangul_frame", fx + 2, fy, { w: 40, maxH: 21, shadow: false })) {
        drawSoftRect(fx + 2, fy, 38, 18, 4, "#FFFDF9", { lw: 1.3, shadow: true });
        ctx.fillStyle = PROP_OUTLINE;
        ctx.font = "700 8.5px Pretendard, sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillText("가나다", fx + 8, fy + 9.5);
      }
      drawAtlasProp("bookshelf_tangerine", rightX - 34, fy - 2, { w: 30 });
      if (!drawAtlasProp("writing_bench", fx + 2, fy + 24, { w: 38, maxH: 22 })) {
        drawSoftRect(fx + 2, fy + 24, 38, 14, 4, "#DDA169", { lw: 1.2, shadow: true });
      }
      drawAtlasProp("cushion_yellow", rightX - 34, botY - 30, { w: 28 });
    } else if (id === "Travel") {
      drawAtlasProp("rug_oval", rect.x + rw * 0.56, rect.y + WALL_TOP_H + (rect.h - WALL_TOP_H) * 0.62, {
        w: Math.min(82, rw * 0.42),
        anchor: "center",
        shadow: false,
      });
      // World map frame
      if (!drawAtlasProp("world_map", fx + 2, fy, { w: 36, maxH: 24, shadow: false })) {
        drawSoftRect(fx + 2, fy, 34, 18, 4, "#BAE6FD", { lw: 1.3, shadow: true });
        drawSoftRect(fx + 6, fy + 4, 9, 6, 2, "#86EFAC", { lw: 0.7 });
        drawSoftRect(fx + 19, fy + 6, 11, 7, 2, "#86EFAC", { lw: 0.7 });
      }
      // Yellow rolling suitcase
      if (!drawAtlasProp("suitcase_yellow", fx + 40, fy + 6, { w: 20 })) {
        drawSoftRect(fx + 44, fy + 4, 7, 4, 1.5, "#92400E", { lw: 1 });
        drawSoftRect(fx + 40, fy + 8, 15, 17, 4, "#FDE047", { lw: 1.3, shadow: true });
        drawSoftRect(fx + 43, fy + 8, 2, 17, 0, "#B45309", { lw: 0 });
        drawSoftRect(fx + 50, fy + 8, 2, 17, 0, "#B45309", { lw: 0 });
      }
      if (!drawAtlasProp("writing_bench", fx + 4, fy + 27, { w: 28, maxH: 18 })) {
        drawSoftRect(fx + 4, fy + 22, 28, 12, 4, "#DDA169", { lw: 1.2, shadow: true });
      }
      drawAtlasProp("olive_tree", rightX - 29, botY, { w: 28, maxH: 43, anchor: "bl" });
    } else {
      // Generic studio desk fallback
      if (!drawAtlasProp("desk_dual", fx, fy + 6, { w: 54 })) {
        drawSoftRect(fx, fy + 12, 42, 16, 4, "#DDA169", { lw: 1.3, shadow: true });
        drawSoftRect(fx + 10, fy, 20, 12, 3, "#475569", { lw: 1.2 });
      }
    }
  }

  function drawLoungeFurniture(rect) {
    const cx = rect.cx;
    const cy = rect.y + WALL_TOP_H + (rect.h - WALL_TOP_H) * 0.56;

    const rugW = Math.min(182, rect.w * 0.68);
    const rugOpts = { w: rugW, maxH: rect.h * 0.55, anchor: "center", shadow: false };
    if (
      !drawAtlasProp("lounge_rug", cx, cy + 4, rugOpts) &&
      !drawAtlasProp("rug_oval", cx, cy + 4, rugOpts)
    ) {
      ctx.beginPath();
      ctx.ellipse(cx, cy + 4, rugW / 2, Math.min(52, rect.h * 0.27), 0, 0, Math.PI * 2);
      ctx.fillStyle = "#F5E6D3";
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = "#D4B595";
      ctx.stroke();
    }

    // Wall TV / Fireplace console on top wall (right of doorway)
    const tvX = Math.min(rect.x + rect.w - 64, cx + 22);
    const tvY = rect.y + WALL_TOP_H + 4;
    if (!drawAtlasProp("tv_console", tvX, tvY, { w: 48 })) {
      drawSoftRect(tvX, tvY, 46, 13, 4, "#78553A", { lw: 1.2, shadow: true });
      drawSoftRect(tvX + 6, tvY + 2, 34, 7, 2, "#334155", { lw: 1 });
      drawSoftRect(tvX + 9, tvY + 3.5, 28, 4, 1.5, "#7DD3FC", { lw: 0 });
    }

    // Welcome mat at top doorway
    if (!drawAtlasProp("welcome_mat", cx - 16, rect.y + WALL_TOP_H + 3, { w: 32, h: 9, shadow: false })) {
      drawSoftRect(cx - 16, rect.y + WALL_TOP_H + 3, 32, 8, 3, "#C26D3A", { lw: 1.1 });
    }

    // 3-seater sofa (bottom) + 1-seater armchair (right) + side sofa (left)
    const drawSofa = (sx, sy, sw, sh) => {
      drawSoftRect(sx, sy, sw, sh, 6, "#F08A6C", { lw: 1.35, shadow: true });
      drawSoftRect(sx + 3, sy + 2, sw - 6, 5.5, 3, "#D96F52", { lw: 0.9 });
    };
    const sofaY = cy + 24;
    if (!drawAtlasProp("sofa_3seat", cx - 40, sofaY, { w: 80, maxH: rect.y + rect.h - sofaY - 5 })) {
      drawSofa(cx - 38, cy + 28, 76, 18);
    }
    if (!drawAtlasProp("armchair", rect.x + rect.w - 42, cy + 12, { w: 28 })) {
      drawSofa(rect.x + rect.w - 40, cy + 14, 26, 22);
    }
    if (!drawAtlasProp("armchair", rect.x + 14, cy - 14, { w: 28, flipX: true })) {
      drawSofa(rect.x + 14, cy - 14, 34, 20);
    }

    // Coffee table
    if (!drawAtlasProp("coffee_table", cx - 24, cy - 9, { w: 48 })) {
      drawSoftRect(cx - 22, cy - 7, 44, 16, 5, "#DDA169", { lw: 1.3, shadow: true });
      drawSoftRect(cx - 8, cy - 2, 10, 6, 2, "#FFFDF9", { lw: 0.9 });
    }

    // Cozy atlas props in Lounge corners
    drawAtlasProp("corner_plant", rect.x + 10, rect.y + WALL_TOP_H + 18, { w: 27, maxH: 32 });
    const treeX = rect.x + rect.w - 13;
    const treeY = rect.y + WALL_TOP_H + 22;
    if (!drawAtlasProp("christmas_tree", treeX, treeY, { h: Math.min(66, rect.h * 0.42), anchor: "tr" })) {
      drawAtlasProp("bookshelf_tangerine", treeX - 27, treeY, { w: 30 });
    }
    drawAtlasProp("floor_lamp", rect.x + 12, rect.y + rect.h - 46, { h: 38 });
    drawAtlasProp("floor_pouf", rect.x + 34, rect.y + rect.h - 31, { w: 30 });
  }

  function drawHubRoom(rect, hub, state, now) {
    const isSelected = state.selectedProjectId === rect.id;
    const palettes = {
      mcp: {
        floor: "#2B3340",
        tileAlt: "#333D4D",
        wallTop: "#64748B",
        wallFace: "#475569",
        baseboard: "#1E293B",
        titleColor: "#F8FAFC",
      },
      skills: {
        floor: "#EBD9C4",
        tileAlt: "#E4CEB5",
        wallTop: "#FFFDF9",
        wallFace: "#D7C2A8",
        baseboard: "#A68968",
        titleColor: "#1C1917",
      },
      auth: {
        floor: "#CBD5E1",
        tileAlt: "#B8C4D4",
        wallTop: "#F1F5F9",
        wallFace: "#94A3B8",
        baseboard: "#475569",
        titleColor: "#0F172A",
      },
    };
    const pal = palettes[rect.hubKind] || palettes.skills;
    const borderColor = isSelected ? "#6366F1" : "#64748B";
    draw25DRoomShell(rect, pal, borderColor, isSelected ? 2.6 : 1.4);
    if (isFloorView()) {
      drawDeclarativeProps(rect, rect.id, state);
    } else {
      drawHubFurniture(rect, now);
    }

    ctx.save();
    ctx.font = `700 ${isFloorView() ? 13 : 11}px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
    ctx.textBaseline = "middle";
    const label = hub?.name || HUB_META[rect.id]?.name || rect.id;
    const count = (hub?.items || []).length;
    const fullTitle = `${label} (${count})`;
    const tw = ctx.measureText(fullTitle).width;
    drawRoundedRect(ctx, rect.x + 8, rect.y + WALL_TOP_H + 4, tw + 14, isFloorView() ? 20 : 17, 5);
    ctx.fillStyle = rect.hubKind === "mcp" ? "rgba(15, 23, 42, 0.86)" : "rgba(255, 253, 249, 0.9)";
    ctx.fill();
    ctx.fillStyle = pal.titleColor;
    ctx.fillText(fullTitle, rect.x + 15, rect.y + WALL_TOP_H + (isFloorView() ? 14 : 12.5));
    ctx.restore();

    drawPorts(rect, isSelected ? "#6366F1" : "#64748B");
  }

  function drawRoom(rect, project, state, activeCount, now) {
    const filtering = isFilterActive(state.filters, state.search);
    const matched = rect.isLounge || rect.isEntrance ? !filtering : matchesProjectFilters(project, state.filters, state.search);
    const isSelected = state.selectedProjectId === rect.id;

    ctx.save();
    if (rect.isGhost) {
      // Project folder is not on this PC (shared layout from another PC): faint, no ports.
      ctx.globalAlpha = 0.35;
    } else if (filtering && !matched) {
      ctx.globalAlpha = 0.3;
    }

    const pal = rect.isEntrance
      ? {
          floor: "#DFD6C7",
          tileAlt: "#D5CAB8",
          wallTop: "#EFE8DC",
          wallFace: "#C7BAA6",
          baseboard: "#9E907C",
        }
      : rect.isLounge
        ? {
            floor: "#EFE6D8",
            tileAlt: "#E8DEC9",
            wallTop: "#FFFDF9",
            wallFace: "#D7CBB8",
            baseboard: "#B8AA95",
          }
        : {
            floor: "#FAF6EE",
            tileAlt: "#F4EFE4",
            wallTop: "#FFFDF9",
            wallFace: "#DFD4C3",
            baseboard: "#BFB09B",
          };

    let borderColor = rect.isEntrance ? "#8C7B68" : "#D6C9B6";
    let borderWidth = rect.isEntrance ? 1.5 : 1.3;
    if (isSelected) {
      borderColor = "#1C1917";
      borderWidth = 2.6;
    } else if (filtering && matched && !rect.isLounge && !rect.isEntrance) {
      borderColor = "#B45309";
      borderWidth = 2.1;
    } else if (activeCount > 0 && !rect.isLounge && !rect.isEntrance) {
      borderColor = "#D97757";
      borderWidth = 1.9;
    }

    draw25DRoomShell(rect, pal, borderColor, borderWidth);

    if (isFloorView()) {
      drawDeclarativeProps(rect, rect.id, state);
    } else if (rect.isLounge) {
      drawLoungeFurniture(rect);
    } else {
      drawProjectFurniture(rect, project, activeCount > 0, now);
    }

    // Room title on floor just below baseboard
    const floorView = isFloorView();
    const titleY = rect.y + WALL_TOP_H + (floorView ? 12 : 10);
    ctx.fillStyle = "#1C1917";
    ctx.font = `700 ${floorView ? 13 : 11}px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
    ctx.textBaseline = "middle";
    const title = rect.isEntrance ? "현관 · GATE" : rect.isLounge ? "중앙 거실 · Lounge" : project?.name || rect.id;
    const reserveRight = rect.isEntrance ? 12 : rect.isLounge ? 64 : 48;
    const maxTitleW = Math.max(40, rect.w - reserveRight - 14);
    let displayTitle = title;
    while (displayTitle.length > 3 && ctx.measureText(displayTitle).width > maxTitleW) {
      displayTitle = displayTitle.slice(0, -2) + "…";
    }
    ctx.fillText(displayTitle, rect.x + 10, titleY);

    if (!rect.isLounge && !rect.isEntrance && project) {
      const tier = inferProjectSizeTier(project);
      const badgeText = `Lv.${tier}`;
      ctx.font = `700 ${floorView ? 10.5 : 9}px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
      const tw = ctx.measureText(badgeText).width;
      const bw = tw + 10;
      const bx = rect.x + rect.w - bw - 8;
      drawRoundedRect(ctx, bx, titleY - (floorView ? 8.5 : 7.5), bw, floorView ? 17 : 15, 4);
      ctx.fillStyle = tier >= 4 ? "#FEF3C7" : "#EFE7DA";
      ctx.fill();
      ctx.fillStyle = tier >= 4 ? "#B45309" : "#57534E";
      ctx.fillText(badgeText, bx + 5, titleY + 0.5);
    } else if (rect.isLounge) {
      ctx.font = `600 ${floorView ? 10.5 : 9.5}px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
      ctx.fillStyle = "#78716C";
      const hint = "Main Hall";
      const hw = ctx.measureText(hint).width;
      ctx.fillText(hint, rect.x + rect.w - hw - 10, titleY);
    }

    if (rect.isGhost) {
      ctx.globalAlpha = 0.85;
      ctx.font = "600 10px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      ctx.fillStyle = "#57534E";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("이 PC에 없음", rect.x + rect.w / 2, rect.y + rect.h / 2 + 8);
    } else if (!rect.isLounge && !rect.isEntrance) {
      drawPorts(rect, isSelected ? "#1C1917" : "#9C8E7B");
    }

    ctx.restore();
  }

  function boxesOverlap(a, b, pad = 4) {
    return !(
      a.x + a.w + pad <= b.x ||
      b.x + b.w + pad <= a.x ||
      a.y + a.h + pad <= b.y ||
      b.y + b.h + pad <= a.y
    );
  }

  function drawCharacter(char, state, placedBubbles, visibleBubbleKeys) {
    const meta = AGENT_META[char.agent] || AGENT_META.claude;
    const isSelected = Boolean(char.sessionId && state.selectedSessionId === char.sessionId);
    const isHovered = hoveredKey === char.key;
    const isStandby = char.state === "standby";
    const atHome = char.location === char.project && !char.moving;
    const roomRect = char.moving ? null : rectFor(char.location);
    const isCompactCrowded = atHome && (char.roomTotal || 1) >= 3 && !roomRect?.isLounge;

    const cast = castFor(char);
    // Crowded rooms (3+): cast sprites drop to 1.0x so rows don't overlap.
    // Crowded rooms used to shrink characters to ~0.65x; removed 2026-11-30 so every Dororong keeps its size.
    const castScale = char.isSubagent ? CAST_SUB_SCALE : CAST_SCALE;
    const floorCharScale = isFloorView() ? FLOOR_CHAR_SCALE : 1;
    const charScale = (cast ? castScale : 1) * floorCharScale * charSizeFactor(state);
    const spriteSize = Math.round(46 * charScale);
    const cx = char.x;
    const cy = char.y;

    ctx.save();
    if (isStandby) {
      ctx.globalAlpha = 0.58;
    }

    // Agent floor aura ellipse
    ctx.beginPath();
    ctx.ellipse(cx, cy + Math.round(15 * charScale), Math.round(17 * charScale), Math.round(6 * charScale), 0, 0, Math.PI * 2);
    ctx.fillStyle = meta.color + "33";
    ctx.fill();
    ctx.lineWidth = isSelected ? 2.2 : isHovered ? 1.8 : 1.2;
    ctx.strokeStyle = isSelected ? "#1C1917" : meta.color;
    ctx.stroke();

    // Dororong HQ Sprite (raw drawImage, NO vector lines over eyes/cheeks)
    const dx = Math.round(cx - spriteSize / 2);
    const dy = Math.round(cy - spriteSize + Math.round(17 * charScale));
    if (char.moving) {
      // Little dust puffs kicked up behind the runner.
      const puffPhase = (spriteFrame + (char.animPhase || 0)) % 4;
      ctx.fillStyle = "rgba(168, 148, 122, 0.35)";
      for (let i = 0; i < 2; i += 1) {
        const off = 12 + i * 7 + puffPhase * 1.5;
        ctx.beginPath();
        ctx.arc(cx - char.facing * off, cy + 13 - i * 2, 2.6 - i * 0.6 + (puffPhase % 2) * 0.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (cast) {
      // Each motion row is a con loop played at its own speed; it never stands still.
      const nowMs = performance.now();
      const motion = resolveMotion(char, nowMs);
      const info = cast.manifest.rows[motion] || cast.manifest.rows.idle;
      const cell = cast.manifest.cell;
      const frame = (Math.floor(nowMs / info.frameMs) + (char.animPhase || 0)) % info.frames;
      const rowScale = Number(info.scale) > 0 ? Number(info.scale) : 1;
      const drawSize = Math.round(spriteSize * rowScale);
      const sdx = Math.round(cx - drawSize / 2);
      const sdy = Math.round(cy + Math.round(17 * charScale) - drawSize);
      const flip = char.moving && char.facing > 0;
      ctx.save();
      if (flip) {
        ctx.translate(sdx + drawSize, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(cast.img, frame * cell, info.row * cell, cell, cell, flip ? 0 : sdx, sdy, drawSize, drawSize);
      ctx.restore();
    } else if (spriteReady && !spriteFailed) {
      const row = resolveCharacterRow(char, performance.now());
      const frames = ROW_FRAME_COUNTS[row] || SPRITE_COLS;
      const sx = ((spriteFrame + (char.animPhase || 0)) % frames) * SPRITE_CELL_W;
      const sy = row * SPRITE_CELL_H;
      const dh = Math.round(spriteSize * (SPRITE_CELL_H / SPRITE_CELL_W));
      // Sheet art faces left; mirror while running right.
      const flip = char.moving && char.facing > 0;
      if (flip) {
        ctx.save();
        ctx.translate(dx + spriteSize, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(spriteImg, sx, sy, SPRITE_CELL_W, SPRITE_CELL_H, flip ? 0 : dx, dy, spriteSize, dh);
      if (flip) ctx.restore();
    } else {
      // No sheet installed: code-drawn stand-in that still shows every motion.
      const nowMs = performance.now() + (char.animPhase || 0) * 137;
      const motion = char.moving ? "run" : resolveMotion(char, performance.now());
      const blobSize = Math.round(spriteSize * (char.isSubagent ? 0.6 : 0.75));
      drawBlobCharacter(ctx, cx, cy + Math.round(14 * charScale), blobSize, meta.color, motion, nowMs);
      ctx.textAlign = "left";
    }

    // Nameplate pill
    const floorView = isFloorView();
    const labelText = char.isRepresentative ? `${meta.label} (${char.state})` : meta.label;
    ctx.font = `700 ${floorView ? (isCompactCrowded ? 9.5 : 11) : isCompactCrowded ? 8.5 : 9.5}px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
    const lw = ctx.measureText(labelText).width;
    const pillW = lw + (floorView ? 12 : 10);
    const pillH = floorView ? (isCompactCrowded ? 14 : 16) : isCompactCrowded ? 13 : 14;
    const pillX = cx - pillW / 2;
    const pillY = cy + Math.round(19 * charScale);

    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 7);
    ctx.fillStyle = isSelected ? "#1C1917" : "#FFFDF9";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = meta.color;
    ctx.stroke();

    ctx.fillStyle = isSelected ? "#FFFDF9" : "#1C1917";
    ctx.textBaseline = "middle";
    ctx.fillText(labelText, pillX + 5, pillY + pillH / 2 + 0.5);

    // Progressive-disclosure speech bubble:
    // - Hover/Selected: full 2-line summary bubble
    // - Active (thinking/building/waiting/error) & unfocused: compact 1-line status chip
    // - Idle/sleeping/standby & unfocused: hidden (clean Zzz + nameplate only)
    const isFocusedChar = isSelected || hoveredKey === char.key;
    const isActiveWork = ["thinking", "building", "waiting", "error"].includes(char.state);
    let bubbleSource = "";
    let isCompactChip = false;
    const hubChip = char.hubWorking ? HUB_WORK[char.activeHub]?.chip : "";
    const emoteChip = char.emote?.chip && performance.now() < char.emote.until ? char.emote.chip : "";
    // Crowded rooms show only the most important chip(s); hover/select always shows the full bubble.
    const chipAllowed = isFocusedChar || !visibleBubbleKeys || visibleBubbleKeys.has(char.key);
    if (isFocusedChar && !char.isRepresentative) {
      bubbleSource = char.summary || (char.tool ? `tool: ${char.tool}` : "");
    } else if (!chipAllowed) {
      bubbleSource = "";
    } else if (emoteChip && !char.isRepresentative) {
      isCompactChip = true;
      bubbleSource = emoteChip;
    } else if (hubChip && !char.isRepresentative) {
      isCompactChip = true;
      bubbleSource = hubChip;
    } else if (isActiveWork && !char.isRepresentative) {
      isCompactChip = true;
      if (char.state === "thinking") bubbleSource = "💭 추론 중";
      else if (char.state === "waiting") bubbleSource = "✋ 승인 대기";
      else if (char.state === "error") bubbleSource = "❗ 오류";
      else bubbleSource = char.tool ? `🔧 ${char.tool}` : "⚙ 작업 중";
    }
    if (bubbleSource) {
      ctx.font = isCompactChip
        ? `600 ${floorView ? 9.5 : 8.5}px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`
        : `500 ${floorView ? 10 : 9}px Pretendard, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
      const maxBubbleW = isCompactChip ? (floorView ? 106 : 84) : floorView ? 164 : 132;
      const maxLines = isCompactChip ? 1 : 2;
      const lines = wrapTextLines(ctx, bubbleSource, maxBubbleW - 10, maxLines);
      if (lines.length > 0) {
        const textW = Math.max(...lines.map((l) => ctx.measureText(l).width));
        const bw = Math.min(maxBubbleW, textW + 10);
        const lineH = floorView ? 12.5 : 11;
        const bh = lines.length * lineH + 5;
        const roomLeft = roomRect ? roomRect.x + 6 : 8;
        const roomRight = roomRect ? roomRect.x + roomRect.w - bw - 6 : width - bw - 8;
        const minTop = roomRect ? roomRect.y + WALL_TOP_H + 18 : 6;

        const baseBx = Math.max(roomLeft, Math.min(Math.max(roomLeft, roomRight), cx - bw / 2));
        const baseBy = Math.max(minTop, dy - bh - 2);

        const candidates = [
          { x: baseBx, y: baseBy },
          { x: baseBx, y: Math.max(minTop, baseBy - bh - 4) },
          { x: Math.max(8, baseBx - 24), y: baseBy },
          { x: Math.min(width - bw - 8, baseBx + 24), y: baseBy },
        ];

        let chosen = candidates[0];
        for (const cand of candidates) {
          const box = { x: cand.x, y: cand.y, w: bw, h: bh };
          if (!placedBubbles.some((b) => boxesOverlap(box, b, 4))) {
            chosen = cand;
            break;
          }
        }
        placedBubbles.push({ x: chosen.x, y: chosen.y, w: bw, h: bh });

        drawRoundedRect(ctx, chosen.x, chosen.y, bw, bh, isCompactChip ? 7 : 5.5);
        ctx.fillStyle = isCompactChip ? "rgba(255, 253, 249, 0.92)" : "rgba(255, 253, 249, 0.98)";
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = isFocusedChar ? "#1C1917" : meta.color;
        ctx.stroke();

        ctx.fillStyle = "#1C1917";
        ctx.textBaseline = "top";
        lines.forEach((line, idx) => {
          ctx.fillText(line, chosen.x + 5, chosen.y + 3 + idx * lineH);
        });
      }
    }

    ctx.restore();

    char.hitRect = {
      x: cx - Math.round(24 * charScale),
      y: dy,
      w: Math.round(48 * charScale),
      h: pillY + pillH - dy,
    };
  }

  function computeVisibleBubbleKeys(chars, state) {
    const byRoom = new Map();
    for (const ch of chars) {
      if (ch.isRepresentative) continue;
      if (!byRoom.has(ch.project)) byRoom.set(ch.project, []);
      byRoom.get(ch.project).push(ch);
    }

    const visible = new Set();
    for (const items of byRoom.values()) {
      if (items.length < 3) {
        items.forEach((c) => visible.add(c.key));
        continue;
      }
      // Always show selected or hovered
      for (const c of items) {
        if ((c.sessionId && state.selectedSessionId === c.sessionId) || hoveredKey === c.key) {
          visible.add(c.key);
        }
      }
      // Add one chip: needs-attention first (error, approval, fresh emote), then active work, newest first.
      const nowPerf = performance.now();
      const rank = (c) =>
        (c.emote?.chip && nowPerf < c.emote.until ? 6 : 0) +
        ({ error: 5, waiting: 4, building: 3, thinking: 2 }[c.state] ?? 0);
      const sorted = [...items].sort((a, b) => rank(b) - rank(a) || Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
      if (sorted.length > 0 && rank(sorted[0]) > 0) visible.add(sorted[0].key);
    }
    return visible;
  }

  function renderFrame(now) {
    const rawDt = (now - lastFrameTime) / 1000;
    const dt = Math.min(0.05, rawDt);
    const moveDt = Math.min(0.25, rawDt); // keep corridor runs on time even when the tab is throttled
    lastFrameTime = now;

    frameAccMs += dt * 1000;
    if (frameAccMs >= FRAME_INTERVAL_MS) {
      spriteFrame = (spriteFrame + 1) % SPRITE_COLS;
      frameAccMs %= FRAME_INTERVAL_MS;
    }

    updateCharacterRoutes(now);
    updateSecretaries(store.getState(), now, moveDt);

    const lerpFactor = 1 - Math.exp(-10 * dt);
    for (const char of charInstances.values()) {
      if (char.waypoints.length > 0) {
        // Constant-speed run along the corridor polyline.
        let budget = RUN_SPEED * moveDt;
        while (budget > 0 && char.waypoints.length > 0) {
          const wp = char.waypoints[0];
          const ddx = wp.x - char.x;
          const ddy = wp.y - char.y;
          const dist = Math.hypot(ddx, ddy);
          if (Math.abs(ddx) > 0.5) char.facing = ddx > 0 ? 1 : -1;
          if (dist <= budget) {
            char.x = wp.x;
            char.y = wp.y;
            budget -= dist;
            char.waypoints.shift();
          } else {
            char.x += (ddx / dist) * budget;
            char.y += (ddy / dist) * budget;
            budget = 0;
          }
        }
        char.moving = char.waypoints.length > 0;
        char.targetX = char.x;
        char.targetY = char.y;
        if (!char.moving) char.facing = -1;
        continue;
      }
      char.moving = false;
      char.x += (char.targetX - char.x) * lerpFactor;
      char.y += (char.targetY - char.y) * lerpFactor;
    }

    const state = store.getState();
    const projectMap = new Map((state.topology?.projects || []).map((p) => [p.id, p]));
    const hubMap = new Map((state.topology?.hubs || []).map((h) => [h.id, h]));
    const activeCountByRoom = new Map();
    for (const s of state.sessions || []) {
      const rId = roomRects.has(s.project) ? s.project : "Lounge";
      activeCountByRoom.set(rId, (activeCountByRoom.get(rId) || 0) + 1);
    }

    ctx.save();
    propHitBoxes.length = 0;
    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, width, height);

    ctx.translate(panX, panY);
    ctx.scale(scale, scale);

    drawOfficeBackground();
    if (hasEntrance) {
      drawEntranceGate();
    }

    for (const elv of stairsRects.values()) {
      drawElevator(elv);
    }

    for (const rect of hubRects.values()) {
      drawHubRoom(rect, hubMap.get(rect.id), state, now);
    }

    for (const rect of roomRects.values()) {
      drawRoom(rect, projectMap.get(rect.id), state, activeCountByRoom.get(rect.id) || 0, now);
    }

    drawInternalPassages();

    const selectedSession = (state.sessions || []).find((s) => s.session_id === state.selectedSessionId);
    const focusRoom =
      state.selectedProjectId && state.selectedProjectId !== "Lounge"
        ? state.selectedProjectId
        : selectedSession && selectedSession.project !== "Lounge"
          ? selectedSession.project
          : null;
    for (const s of secretaries) drawSecretary(s, focusRoom);

    const chars = Array.from(charInstances.values()).filter(
      (ch) => currentFloor === "ALL" || ch.floor === currentFloor
    );
    chars.sort((a, b) => {
      const aSel = a.sessionId && a.sessionId === state.selectedSessionId ? 1 : 0;
      const bSel = b.sessionId && b.sessionId === state.selectedSessionId ? 1 : 0;
      return aSel - bSel || a.y - b.y; // front (lower) characters draw over back ones
    });
    drawOrderChars = chars;
    const placedBubbles = [];
    const visibleBubbleKeys = computeVisibleBubbleKeys(chars, state);
    for (const char of chars) {
      drawCharacter(char, state, placedBubbles, visibleBubbleKeys);
    }

    if (state.editMode) {
      layoutEditor.renderOverlay(ctx, state);
    }

    ctx.restore();
    rafId = requestAnimationFrame(renderFrame);
  }

  function screenToWorld(clientX, clientY) {
    const rect = canvasEl.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - panX) / scale,
      y: (sy - panY) / scale,
      sx,
      sy,
    };
  }

  function hitTest(clientX, clientY) {
    const { x, y } = screenToWorld(clientX, clientY);

    for (let i = drawOrderChars.length - 1; i >= 0; i -= 1) {
      const ch = drawOrderChars[i];
      const hr = ch.hitRect;
      if (hr && x >= hr.x && x <= hr.x + hr.w && y >= hr.y && y <= hr.y + hr.h) {
        return { type: "char", char: ch };
      }
    }

    for (const elv of stairsRects.values()) {
      const { upBtn, downBtn, upFloor, downFloor } = elv;
      if (upFloor && upBtn && x >= upBtn.x && x <= upBtn.x + upBtn.w && y >= upBtn.y && y <= upBtn.y + upBtn.h) {
        return { type: "stair", stair: { id: "elv:up", targetFloor: upFloor } };
      }
      if (downFloor && downBtn && x >= downBtn.x && x <= downBtn.x + downBtn.w && y >= downBtn.y && y <= downBtn.y + downBtn.h) {
        return { type: "stair", stair: { id: "elv:down", targetFloor: downFloor } };
      }
      if (x >= elv.x && x <= elv.x + elv.w && y >= elv.y && y <= elv.y + elv.h) {
        const singleTarget = upFloor && !downFloor ? upFloor : downFloor && !upFloor ? downFloor : null;
        if (singleTarget) {
          return {
            type: "stair",
            stair: { id: upFloor ? "elv:up" : "elv:down", targetFloor: singleTarget },
          };
        }
      }
    }

    for (const hub of hubRects.values()) {
      if (x >= hub.x && x <= hub.x + hub.w && y >= hub.y && y <= hub.y + hub.h) {
        return { type: "hub", hub };
      }
    }

    for (const room of roomRects.values()) {
      if (room.isGhost) continue;
      if (x >= room.x && x <= room.x + room.w && y >= room.y && y <= room.y + room.h) {
        return { type: "room", room };
      }
    }
    return null;
  }

  const layoutEditor = createLayoutEditor({
    store,
    getContext: () => ({
      ctx,
      canvasEl,
      screenToWorld,
      getGridMetrics: () => gridMetrics,
      getRoomRects: () => roomRects,
      getHubRects: () => hubRects,
      getPropHitBoxes: () => propHitBoxes,
      getResolvedFloorRooms: () => resolvedFloorRooms,
    }),
  });

  function onPointerDown(ev) {
    if (store.getState().editMode && layoutEditor.onPointerDown(ev)) {
      return;
    }
    if (ev.button !== 0 && ev.button !== 1) return;
    isPointerDown = true;
    isPanning = false;
    panStartX = ev.clientX;
    panStartY = ev.clientY;
    panOriginX = panX;
    panOriginY = panY;
  }

  function onPointerMove(ev) {
    if (store.getState().editMode) {
      if (layoutEditor.onPointerMove(ev)) {
        return;
      }
      if (!isPointerDown) return;
    }
    if (isPointerDown) {
      const dx = ev.clientX - panStartX;
      const dy = ev.clientY - panStartY;
      if (!isPanning && Math.hypot(dx, dy) > 4) {
        isPanning = true;
        canvasEl.style.cursor = "grabbing";
      }
      if (isPanning) {
        panX = panOriginX + dx;
        panY = panOriginY + dy;
        clampPan();
        emitTransform();
        return;
      }
    }

    const hit = hitTest(ev.clientX, ev.clientY);
    hoveredKey =
      hit?.type === "char" ? hit.char.key : hit?.type === "stair" ? hit.stair.id : null;
    canvasEl.style.cursor = hit ? "pointer" : "grab";
  }

  function onPointerUp(ev) {
    if ((store.getState().editMode || layoutEditor.isDragging()) && layoutEditor.onPointerUp(ev)) {
      return;
    }
    if (!isPointerDown) return;
    const wasPanning = isPanning;
    isPointerDown = false;
    isPanning = false;

    if (wasPanning) {
      const hit = hitTest(ev.clientX, ev.clientY);
      canvasEl.style.cursor = hit ? "pointer" : "grab";
      return;
    }

    if (store.getState().editMode) return;

    const hit = hitTest(ev.clientX, ev.clientY);
    if (!hit) {
      store.clearSelection();
      return;
    }
    if (hit.type === "char") {
      if (hit.char.sessionId) {
        store.selectSession(hit.char.sessionId);
      } else {
        store.selectProject("Lounge");
      }
      return;
    }
    if (hit.type === "stair") {
      store.setFloor(hit.stair.targetFloor);
      return;
    }
    if (hit.type === "hub") {
      store.selectProject(hit.hub.id);
      return;
    }
    if (hit.type === "room") {
      store.selectProject(hit.room.id);
    }
  }

  function onWheel(ev) {
    ev.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const pivotX = ev.clientX - rect.left;
    const pivotY = ev.clientY - rect.top;
    const factor = ev.deltaY < 0 ? 1.1 : 0.91;
    setZoom(scale * factor, pivotX, pivotY);
  }

  const unsubscribe = store.subscribe((nextState) => {
    computeLayout(nextState);
  });

  const resizeObserver = new ResizeObserver(() => resize());
  if (container) resizeObserver.observe(container);

  canvasEl.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  canvasEl.addEventListener("wheel", onWheel, { passive: false });
  canvasEl.addEventListener("dragover", layoutEditor.onDragOver);
  canvasEl.addEventListener("dragleave", layoutEditor.onDragLeave);
  canvasEl.addEventListener("drop", layoutEditor.onDrop);
  window.addEventListener("keydown", layoutEditor.onKeyDown);

  resize();
  rafId = requestAnimationFrame(renderFrame);

  return {
    getRoomRects: () => roomRects,
    getHubRects: () => hubRects,
    getStairsRects: () => stairsRects,
    getActiveFloor: () => currentFloor,
    getCharacterPositions: () => charInstances,
    getPropHitBoxes: () => propHitBoxes,
    getTransform,
    getCorridorInfo: () => corridorInfo,
    getInternalPassages: () => INTERNAL_PASSAGES,
    zoomBy,
    resetZoom,
    setTransformListener(fn) {
      transformListener = fn;
      emitTransform();
    },
    destroy() {
      if (rafId !== null) cancelAnimationFrame(rafId);
      unsubscribe();
      resizeObserver.disconnect();
      canvasEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      canvasEl.removeEventListener("wheel", onWheel);
      canvasEl.removeEventListener("dragover", layoutEditor.onDragOver);
      canvasEl.removeEventListener("dragleave", layoutEditor.onDragLeave);
      canvasEl.removeEventListener("drop", layoutEditor.onDrop);
      window.removeEventListener("keydown", layoutEditor.onKeyDown);
    },
  };
}
