// Declarative default layout for Agent Village floor views.
//
// Pure ES module (no DOM, no imports) so it runs in the browser and under `node --test`.
//
// Coordinate model (matches data/layout.json schema v1):
// - Rooms live on a GRID_COLS x GRID_ROWS grid per floor. gx/gy/gw/gh are multiples of 0.5.
// - Props use rx/ry normalized to the room's floor area (x..x+w, y+WALL_TOP_H..y+h); (rx, ry)
//   is the CENTER of the prop sprite. Rendered width = defaultW * scale * FLOOR_PROP_SCALE.
// - z orders drawing (low first). Rugs use 0, regular furniture 10+.

export const GRID_COLS = 24;
export const GRID_ROWS = 16;

// Top-right elevator + call buttons. Fixed, never editable, never overlapped by rooms.
export const ELEVATOR_GRID_LOCK = Object.freeze({ gx: 19, gy: 0, gw: 5, gh: 6 });

export const FLOOR_IDS = Object.freeze(["B1", "1F", "2F", "3F"]);
// 3F: rooms for projects that exist only on some PCs (e.g. home-only `wine`, work-PC-only repos).
export const LOCAL_FLOOR_ID = "3F";
export const DOOR_SIDES = Object.freeze(["top", "bottom", "left", "right"]);
export const HUB_IDS = Object.freeze(["hub:auth", "hub:mcp", "hub:skills"]);
export const LOUNGE_ID = "Lounge";
export const ENTRANCE_ID = "Entrance";

// Same project under different folder names on different PCs ("Agent visualization" vs "agent-visualization").
export const roomAliasKey = (id) => String(id ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-");

/**
 * Layout keys that belong to projects whose folder is not on this PC (ghost rooms). Only computed when a
 * real topology is given; keys hidden on purpose here (topology.hidden: exclude/auto_hidden) and keys that
 * match a present project under another spelling are not ghosts.
 */
export function ghostRoomIds(projects = [], customLayout = null, topology = null) {
  const rooms = customLayout?.rooms;
  if (!rooms || typeof rooms !== "object" || !Array.isArray(topology?.projects)) return [];
  const present = new Set([...HUB_IDS, ENTRANCE_ID, LOUNGE_ID].map(roomAliasKey));
  for (const p of [...(Array.isArray(projects) ? projects : []), ...topology.projects]) {
    const id = typeof p === "string" ? p : p?.id ?? p?.name;
    if (typeof id === "string" && id) present.add(roomAliasKey(id));
  }
  const hidden = new Set((Array.isArray(topology.hidden) ? topology.hidden : []).map(roomAliasKey));
  return Object.keys(rooms)
    .filter((id) => !present.has(roomAliasKey(id)) && !hidden.has(roomAliasKey(id)) && customRoom(id, customLayout))
    .sort();
}

export const PROP_CATEGORIES = Object.freeze([
  Object.freeze({ id: "desks", label: "책상·작업" }),
  Object.freeze({ id: "seating", label: "의자·소파" }),
  Object.freeze({ id: "storage", label: "수납·장비" }),
  Object.freeze({ id: "plants", label: "식물·정원" }),
  Object.freeze({ id: "lighting_rugs", label: "러그·조명" }),
  Object.freeze({ id: "decor", label: "벽면·소품" }),
]);

// [propId, 한국어 이름, category, defaultW, isRug]
const CATALOG_ROWS = [
  ["study_desk", "공부 책상", "desks", 40],
  ["village_drafting_table", "제도 작업대", "desks", 68],
  ["wiki_reading_desk", "위키 열람 책상", "desks", 64],
  ["desk_dual", "듀얼 모니터 책상", "desks", 54],
  ["workbench_hub", "허브 작업대", "desks", 60],
  ["reading_table", "독서 테이블", "desks", 42],
  ["audio_desk", "오디오 믹싱 데스크", "desks", 64],
  ["ledger_desk", "장부 책상", "desks", 58],
  ["streamdeck_desk", "스트림덱 책상", "desks", 68],
  ["writing_bench", "좌식 글쓰기 책상", "desks", 38],
  ["coffee_table", "커피 테이블", "desks", 48],
  ["timer_terminal", "타이머 터미널", "desks", 48],
  ["office_chair", "사무용 의자", "seating", 26],
  ["armchair", "1인 안락의자", "seating", 28],
  ["cushion_yellow", "노란 방석", "seating", 28],
  ["floor_pouf", "바닥 푸프", "seating", 30],
  ["sofa_3seat", "3인 소파", "seating", 80],
  ["bookshelf_tangerine", "귤색 책장", "storage", 32],
  ["library_bookshelf", "도서관 책장", "storage", 40],
  ["vault_safe", "금고", "storage", 40],
  ["padlock_locker", "자물쇠 사물함", "storage", 28],
  ["server_rack", "서버 랙", "storage", 30],
  ["dual_server", "듀얼 서버", "storage", 44],
  ["toolbox_red", "빨간 공구함", "storage", 22],
  ["mailbox_red", "빨간 우체통", "storage", 24],
  ["mailbox_blue", "파란 우체통", "storage", 24],
  ["inbox_sorter", "우편 분류함", "storage", 50],
  ["news_rack", "신문 거치대", "storage", 30],
  ["shoe_rack", "신발장", "storage", 36],
  ["umbrella_stand", "우산꽂이", "storage", 16],
  ["suitcase_yellow", "노란 여행가방", "storage", 20],
  ["tv_console", "TV 콘솔", "storage", 48],
  ["plant_monstera", "몬스테라 화분", "plants", 28],
  ["corner_plant", "코너 화분", "plants", 26],
  ["christmas_tree", "크리스마스 트리", "plants", 36],
  ["olive_tree", "올리브 나무", "plants", 30],
  ["rubber_plant", "고무나무", "plants", 29],
  ["bamboo_pot", "대나무 화분", "plants", 22],
  ["camellia_pot", "동백 화분", "plants", 30],
  ["shrub_peach", "복숭아색 관목", "plants", 36],
  ["shrub_yellow", "노란 관목", "plants", 36],
  ["floor_lamp", "스탠드 조명", "lighting_rugs", 17],
  ["rug_oval", "타원 러그", "lighting_rugs", 96, true],
  ["lounge_rug", "거실 러그", "lighting_rugs", 160, true],
  ["welcome_mat", "현관 매트", "lighting_rugs", 32, true],
  ["acoustic_panel", "흡음 패널", "decor", 40],
  ["hangul_frame", "한글 액자", "decor", 32],
  ["world_map", "세계 지도", "decor", 30],
  ["chart_board", "차트 보드", "decor", 36],
  ["weather_window", "날씨 창문", "decor", 30],
  ["corkboard", "코르크 게시판", "decor", 40],
  ["calendar_board", "달력 보드", "decor", 32],
];

export const PROP_CATALOG = Object.freeze(
  Object.fromEntries(
    CATALOG_ROWS.map(([id, name, category, defaultW, isRug]) => [
      id,
      Object.freeze(isRug ? { id, name, category, defaultW, isRug: true } : { id, name, category, defaultW }),
    ])
  )
);

const room = (floor, gx, gy, gw, gh, doorSide) => Object.freeze({ floor, gx, gy, gw, gh, doorSide });

// Quantized from the hand-tuned FLOOR_LAYOUTS normalized slots in village-canvas.js.
export const DEFAULT_ROOM_LAYOUT = Object.freeze({
  // B1: 공용 허브 3실 (상단) + 설비 프로젝트 3실 (하단)
  "hub:auth": room("B1", 0.5, 0.5, 5.5, 5.5, "bottom"),
  "hub:mcp": room("B1", 6.5, 0.5, 5.5, 5.5, "bottom"),
  "hub:skills": room("B1", 12.5, 0.5, 6, 5.5, "bottom"),
  "mcp-making": room("B1", 0.5, 8.5, 7, 6.5, "top"),
  Settings: room("B1", 8.5, 8.5, 7, 6.5, "top"),
  Automation: room("B1", 16.5, 8.5, 7, 6.5, "top"),
  // 1F: 현관 + 중앙 거실 + 지식 코어 3실 + 스튜디오 3실
  Entrance: room("1F", 0.5, 0.5, 3.5, 5, "bottom"),
  Lounge: room("1F", 4.5, 0.5, 14, 5.5, "bottom"),
  "personal-wiki": room("1F", 0.5, 7, 5.5, 8, "top"),
  "knowledge-inbox": room("1F", 6, 7, 5.5, 4.5, "top"),
  "personal-notes": room("1F", 6, 11.5, 5.5, 3.5, "bottom"),
  "Agent visualization": room("1F", 12.5, 7, 11, 4, "top"),
  "sovits-control-bridge": room("1F", 12.5, 11.5, 5.5, 3.5, "top"),
  "streamdeck-setup": room("1F", 18, 11.5, 5.5, 3.5, "top"),
  // 2F: 독립 프로젝트 3실
  "household-double-entry-app": room("2F", 0.5, 0.5, 8.5, 5.5, "bottom"),
  Korean: room("2F", 9.5, 0.5, 8.5, 5.5, "bottom"),
  Travel: room("2F", 0.5, 8.5, 8.5, 6.5, "top"),
});

// [propId, rx, ry, scale, flipX?] in draw order. Extracted from drawHubFurniture /
// drawProjectFurniture / drawLoungeFurniture by replaying their placements on the grid rooms above.
const PROP_ROWS = {
  "hub:auth": [
    ["vault_safe", 0.22, 0.25, 1],
    ["padlock_locker", 0.39, 0.27, 1],
    ["rubber_plant", 0.94, 0.85, 0.93],
  ],
  "hub:mcp": [
    ["server_rack", 0.19, 0.24, 1.2],
    ["server_rack", 0.39, 0.24, 1.2],
    ["server_rack", 0.58, 0.24, 1.2],
    ["plant_monstera", 0.94, 0.94, 1],
  ],
  "hub:skills": [
    ["library_bookshelf", 0.19, 0.23, 1.05],
    ["library_bookshelf", 0.38, 0.23, 1.05],
    ["library_bookshelf", 0.57, 0.23, 1.05],
    ["floor_lamp", 0.77, 0.23, 0.98],
    ["reading_table", 0.9, 0.24, 1],
  ],
  "mcp-making": [
    ["workbench_hub", 0.19, 0.22, 1],
    ["office_chair", 0.3, 0.21, 1],
    ["corner_plant", 0.94, 0.17, 1],
  ],
  Settings: [
    ["dual_server", 0.15, 0.17, 1],
    ["toolbox_red", 0.25, 0.18, 1],
    ["bookshelf_tangerine", 0.93, 0.17, 1],
  ],
  Automation: [
    ["timer_terminal", 0.16, 0.18, 1],
    ["office_chair", 0.27, 0.23, 1],
    ["floor_lamp", 0.93, 0.17, 0.92],
  ],
  Entrance: [
    ["shoe_rack", 0.28, 0.36, 1],
    ["umbrella_stand", 0.76, 0.34, 1],
    ["welcome_mat", 0.52, 0.8, 1],
  ],
  Lounge: [
    ["lounge_rug", 0.5, 0.58, 1.14],
    ["tv_console", 0.6, 0.17, 1],
    ["welcome_mat", 0.52, 0.04, 1],
    ["sofa_3seat", 0.54, 0.79, 1],
    ["armchair", 0.96, 0.69, 1],
    ["armchair", 0.06, 0.58, 1, true],
    ["coffee_table", 0.52, 0.6, 1],
    ["corner_plant", 0.05, 0.18, 1.04],
    ["christmas_tree", 0.91, 0.31, 1.47],
    ["floor_lamp", 0.04, 0.93, 0.98],
    ["floor_pouf", 0.1, 0.93, 1],
  ],
  "personal-wiki": [
    ["rug_oval", 0.54, 0.62, 1],
    ["wiki_reading_desk", 0.27, 0.19, 1.08],
    ["weather_window", 0.93, 0.12, 1],
    ["olive_tree", 0.93, 0.9, 1.03],
  ],
  "knowledge-inbox": [
    ["inbox_sorter", 0.19, 0.32, 0.87],
    ["news_rack", 0.18, 0.84, 1.05],
    ["floor_lamp", 0.91, 0.27, 0.98],
  ],
  "personal-notes": [
    ["bookshelf_tangerine", 0.13, 0.3, 0.88],
    ["study_desk", 0.3, 0.75, 0.95],
    ["cushion_yellow", 0.92, 0.3, 0.86],
  ],
  "Agent visualization": [
    ["rug_oval", 0.52, 0.62, 1.25],
    ["village_drafting_table", 0.12, 0.39, 0.91],
    ["bookshelf_tangerine", 0.96, 0.32, 1.25],
    ["floor_lamp", 0.88, 0.31, 1.13],
    ["office_chair", 0.08, 0.8, 1.04],
    ["cushion_yellow", 0.89, 0.85, 1.07],
    ["camellia_pot", 0.96, 0.81, 1.07],
  ],
  "sovits-control-bridge": [
    ["rug_oval", 0.56, 0.64, 1.08],
    ["acoustic_panel", 0.13, 0.3, 0.7],
    ["audio_desk", 0.28, 0.64, 1.13],
    ["office_chair", 0.41, 0.78, 1],
    ["bamboo_pot", 0.94, 0.78, 1],
    ["bookshelf_tangerine", 0.91, 0.33, 1.06],
  ],
  "streamdeck-setup": [
    ["streamdeck_desk", 0.27, 0.41, 1],
    ["office_chair", 0.22, 0.9, 1.15],
    ["cushion_yellow", 0.9, 0.85, 1.14],
    ["floor_lamp", 0.91, 0.36, 1.03],
  ],
  "household-double-entry-app": [
    ["rug_oval", 0.56, 0.62, 1],
    ["chart_board", 0.1, 0.19, 0.91],
    ["ledger_desk", 0.17, 0.35, 1.07],
    ["rubber_plant", 0.96, 0.83, 1.07],
    ["bookshelf_tangerine", 0.94, 0.2, 1],
  ],
  Korean: [
    ["hangul_frame", 0.08, 0.16, 0.75],
    ["bookshelf_tangerine", 0.94, 0.19, 0.94],
    ["writing_bench", 0.11, 0.25, 1],
    ["cushion_yellow", 0.94, 0.91, 1],
  ],
  Travel: [
    ["rug_oval", 0.56, 0.62, 0.85],
    ["world_map", 0.09, 0.15, 0.93],
    ["suitcase_yellow", 0.18, 0.18, 1],
    ["writing_bench", 0.1, 0.21, 0.74],
    ["olive_tree", 0.95, 0.88, 0.93],
  ],
};

function buildProps(prefix, rows) {
  let order = 10;
  return Object.freeze(
    rows.map(([propId, rx, ry, scale, flipX = false], i) =>
      Object.freeze({
        uid: `${prefix}:${i + 1}`,
        propId,
        rx,
        ry,
        scale,
        flipX,
        z: PROP_CATALOG[propId]?.isRug ? 0 : order++,
      })
    )
  );
}

export const DEFAULT_ROOM_PROPS = Object.freeze(
  Object.fromEntries(Object.entries(PROP_ROWS).map(([roomId, rows]) => [roomId, buildProps(`def:${roomId}`, rows)]))
);

// Default furniture for unknown / third-party projects.
export const GENERIC_ROOM_PROPS = buildProps("generic", [
  ["desk_dual", 0.3, 0.32, 1],
  ["office_chair", 0.32, 0.66, 1],
  ["floor_lamp", 0.88, 0.3, 1],
  ["plant_monstera", 0.88, 0.76, 1],
]);

// Furniture for auto-placed rooms by project theme (backend first-run structuring sets `theme`).
// Same footprint as the generic preset: a desk where working Dororongs sit, a seat, and side pieces.
export const THEMED_ROOM_PROPS = Object.freeze({
  knowledge: buildProps("theme:knowledge", [
    ["reading_table", 0.3, 0.32, 1],
    ["armchair", 0.32, 0.68, 1],
    ["library_bookshelf", 0.72, 0.28, 1],
    ["bookshelf_tangerine", 0.9, 0.3, 1],
    ["floor_lamp", 0.9, 0.78, 1],
  ]),
  infra: buildProps("theme:infra", [
    ["workbench_hub", 0.3, 0.32, 1],
    ["office_chair", 0.32, 0.66, 1],
    ["server_rack", 0.78, 0.28, 1],
    ["toolbox_red", 0.9, 0.78, 1],
  ]),
  web: buildProps("theme:web", [
    ["desk_dual", 0.3, 0.32, 1],
    ["office_chair", 0.32, 0.66, 1],
    ["corkboard", 0.78, 0.18, 1],
    ["plant_monstera", 0.88, 0.76, 1],
  ]),
  audio: buildProps("theme:audio", [
    ["audio_desk", 0.32, 0.32, 1],
    ["office_chair", 0.32, 0.68, 1],
    ["acoustic_panel", 0.8, 0.2, 1],
    ["floor_pouf", 0.86, 0.74, 1],
  ]),
  hardware: buildProps("theme:hardware", [
    ["streamdeck_desk", 0.32, 0.32, 1],
    ["office_chair", 0.32, 0.68, 1],
    ["toolbox_red", 0.84, 0.3, 1],
    ["floor_lamp", 0.9, 0.78, 1],
  ]),
});

// ---------------------------------------------------------------------------
// Floor resolution

// Mirrors store.js inferProjectTheme/inferProjectZone so this module stays import-free.
function inferZone(project) {
  const zone = project?.zone;
  if (["knowledge_core", "utility", "studio", "standalone"].includes(zone)) return zone;
  let theme = project?.theme;
  if (!["web", "infra", "audio", "hardware", "knowledge"].includes(theme)) {
    const text = [project?.id || "", project?.name || "", project?.description || "", ...(project?.mcps || []), ...(project?.skills || [])]
      .join(" ")
      .toLowerCase();
    const has = (...words) => words.some((w) => text.includes(w));
    if (has("sovits", "audio", "voice")) theme = "audio";
    else if (has("streamdeck", "hardware", "dial")) theme = "hardware";
    else if (has("notes", "wiki", "travel", "korean", "obsidian", "knowledge")) theme = "knowledge";
    else if (has("mcp-making", "automation", "settings", "infra", "worker")) theme = "infra";
    else theme = "web";
  }
  if (theme === "audio" || theme === "hardware" || theme === "web") return "studio";
  if (theme === "infra") return "utility";
  if (theme === "knowledge") return "knowledge_core";
  return "standalone";
}

const isHalfStep = (v) => typeof v === "number" && Number.isFinite(v) && v * 2 === Math.round(v * 2);

function isValidRoomSpec(spec) {
  return Boolean(
    spec &&
      typeof spec === "object" &&
      FLOOR_IDS.includes(spec.floor) &&
      DOOR_SIDES.includes(spec.doorSide) &&
      ["gx", "gy", "gw", "gh"].every((k) => isHalfStep(spec[k])) &&
      spec.gw >= 3 &&
      spec.gh >= 3 &&
      spec.gx >= 0 &&
      spec.gy >= 0 &&
      spec.gx + spec.gw <= GRID_COLS &&
      spec.gy + spec.gh <= GRID_ROWS
  );
}

function customRoom(roomId, customLayout) {
  const rooms = customLayout?.rooms;
  if (!rooms || typeof rooms !== "object" || !Object.hasOwn(rooms, roomId)) return null;
  return isValidRoomSpec(rooms[roomId]) ? rooms[roomId] : null;
}

function findProject(roomId, topology) {
  const list = Array.isArray(topology?.projects) ? topology.projects : [];
  return list.find((p) => p && (p.id ?? p.name) === roomId) || null;
}

function floorFor(roomId, project, customLayout) {
  const custom = customRoom(roomId, customLayout);
  if (custom) return custom.floor;
  if (project && FLOOR_IDS.includes(project.floor)) return project.floor;
  if (Object.hasOwn(DEFAULT_ROOM_LAYOUT, roomId)) return DEFAULT_ROOM_LAYOUT[roomId].floor;
  if (project) {
    const zone = inferZone(project);
    if (zone === "utility") return "B1";
    if (zone === "knowledge_core" || zone === "studio") return "1F";
    return "2F";
  }
  return "1F";
}

/**
 * Effective floor of a room: custom layout > topology project floor > default seed > zone inference.
 */
export function getEffectiveRoomFloor(roomId, topology = null, customLayout = null) {
  return floorFor(roomId, findProject(roomId, topology), customLayout);
}

// ---------------------------------------------------------------------------
// Room resolution & deterministic auto-layout

const overlaps = (a, b, gap = 0) =>
  a.gx < b.gx + b.gw + gap && b.gx < a.gx + a.gw + gap && a.gy < b.gy + b.gh + gap && b.gy < a.gy + a.gh + gap;

const AUTO_SIZES = [
  [6, 5],
  [5, 4],
];
// D2: auto-placed rooms follow the project's size_tier (1..5, from first-run structuring).
// No tier keeps the original 6x5 -> 5x4 fallback so existing layouts don't move.
const AUTO_SIZES_BY_TIER = {
  1: [[5, 4], [4.5, 3.5], [4, 3]],
  2: [[5, 4], [4.5, 3.5]],
  3: AUTO_SIZES,
  4: [[7, 5], [6, 5], [5, 4]],
  5: [[8, 5.5], [7, 5], [6, 5], [5, 4]],
};
// Every tier may shrink to the smallest sizes before giving up (overflow), so a mix of big rooms
// that fragments the floor still leaves the small rooms a slot.
const SHRINK_SIZES = [[4.5, 3.5], [4, 3]];
const autoSizesFor = (tier) => {
  const own = AUTO_SIZES_BY_TIER[Number.isInteger(tier) ? Math.max(1, Math.min(5, tier)) : 3];
  return [...own, ...SHRINK_SIZES.filter(([w, h]) => !own.some(([ow, oh]) => ow === w && oh === h))];
};
const AUTO_GAP = 0.5;

// The column under the elevator is the first gap a top-down scan finds, so on a nearly empty floor
// every new room used to land squeezed in that corner. It is tried last (D6).
const ELEVATOR_COLUMN = { gx: ELEVATOR_GRID_LOCK.gx, gy: 0, gw: ELEVATOR_GRID_LOCK.gw, gh: GRID_ROWS };

function scanFreeSlot(occupied, gw, gh, gap, avoidElevatorColumn = false) {
  // Scanline: rows top -> bottom, columns left -> right, on the 0.5 grid.
  for (let gy = 0; gy + gh <= GRID_ROWS; gy += 0.5) {
    for (let gx = 0; gx + gw <= GRID_COLS; gx += 0.5) {
      const cand = { gx, gy, gw, gh };
      if (overlaps(cand, ELEVATOR_GRID_LOCK)) continue;
      if (avoidElevatorColumn && overlaps(cand, ELEVATOR_COLUMN)) continue;
      if (occupied.some((o) => overlaps(cand, o, gap))) continue;
      return cand;
    }
  }
  return null;
}

function findAutoSlot(occupied, overflowIndex, sizes = AUTO_SIZES) {
  for (const avoid of [true, false]) {
    for (const [gw, gh] of sizes) {
      // Prefer a corridor gap between rooms; squeeze tight only when the floor is crowded.
      const slot = scanFreeSlot(occupied, gw, gh, AUTO_GAP, avoid) || scanFreeSlot(occupied, gw, gh, 0, avoid);
      if (slot) return { ...slot, overflow: false };
    }
  }
  // Floor is full: stack deterministically inside the grid (never on the elevator) and flag it
  // so the editor can warn and the user can move the room.
  const [gw, gh] = sizes[sizes.length - 1];
  const candidates = [];
  for (let gy = 0; gy + gh <= GRID_ROWS; gy += 1) {
    for (let gx = 0; gx + gw <= GRID_COLS; gx += 1) {
      const cand = { gx, gy, gw, gh };
      if (!overlaps(cand, ELEVATOR_GRID_LOCK)) candidates.push(cand);
    }
  }
  return { ...candidates[(overflowIndex * 7) % candidates.length], overflow: true };
}

function roomKind(roomId) {
  if (HUB_IDS.includes(roomId)) return "hub";
  if (roomId === LOUNGE_ID) return "lounge";
  if (roomId === ENTRANCE_ID) return "entrance";
  return "project";
}

const projectId = (p) => (typeof p === "string" ? p : p?.id ?? p?.name);

/**
 * Resolve every visible room (3 hubs + Entrance + Lounge + given projects) to a grid spec.
 * Order of precedence: valid customLayout.rooms entry > default seed (if still on its default
 * floor) > deterministic auto-placement (sorted by id) into free cells of the effective floor.
 * Keys in customLayout for projects not present here become ghost rooms (`ghost: true`, drawn faint) when
 * a topology is given; without one they are ignored. Either way the caller preserves them.
 *
 * @returns {{ byFloor: Record<"B1"|"1F"|"2F"|"3F", object[]>, byId: Map<string, object> }}
 */
export function resolveAllRooms(projects = [], customLayout = null, topology = null) {
  const entries = new Map();
  for (const id of [...HUB_IDS, ENTRANCE_ID, LOUNGE_ID]) entries.set(id, null);
  for (const p of Array.isArray(projects) ? projects : []) {
    const id = projectId(p);
    if (typeof id !== "string" || !id || entries.has(id)) continue;
    entries.set(id, typeof p === "object" ? p : null);
  }
  const ghosts = new Set(ghostRoomIds(projects, customLayout, topology));
  for (const id of ghosts) entries.set(id, null);

  const byFloor = { B1: [], "1F": [], "2F": [], "3F": [] };
  const byId = new Map();
  const pending = [];
  const place = (spec) => {
    const full = {
      ...spec,
      isHub: spec.kind === "hub",
      isLounge: spec.kind === "lounge",
      isEntrance: spec.kind === "entrance",
      isAuto: spec.source === "auto",
    };
    byFloor[full.floor].push(full);
    byId.set(full.id, full);
  };

  for (const [id, ownProject] of entries) {
    const project = findProject(id, topology) || ownProject;
    const floor = floorFor(id, project, customLayout);
    const base = { id, kind: roomKind(id), floor };
    if (ghosts.has(id)) base.ghost = true;
    const custom = customRoom(id, customLayout);
    const seed = Object.hasOwn(DEFAULT_ROOM_LAYOUT, id) ? DEFAULT_ROOM_LAYOUT[id] : null;
    if (custom) {
      place({ ...base, gx: custom.gx, gy: custom.gy, gw: custom.gw, gh: custom.gh, doorSide: custom.doorSide, source: "custom" });
    } else if (seed && seed.floor === floor) {
      place({ ...base, gx: seed.gx, gy: seed.gy, gw: seed.gw, gh: seed.gh, doorSide: seed.doorSide, source: "default" });
    } else {
      pending.push({ ...base, tier: project?.size_tier });
    }
  }

  // Bigger rooms first so they get space; then by id for a stable result.
  const tierOf = (b) => (Number.isInteger(b.tier) ? b.tier : 3);
  pending.sort((a, b) => tierOf(b) - tierOf(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const overflowCount = { B1: 0, "1F": 0, "2F": 0, "3F": 0 };
  for (const base of pending) {
    const slot = findAutoSlot(byFloor[base.floor], overflowCount[base.floor], autoSizesFor(base.tier));
    if (slot.overflow) overflowCount[base.floor] += 1;
    const doorSide = slot.gy + slot.gh / 2 < GRID_ROWS / 2 ? "bottom" : "top";
    const { tier: _tier, ...rest } = base;
    const spec = { ...rest, gx: slot.gx, gy: slot.gy, gw: slot.gw, gh: slot.gh, doorSide, source: "auto" };
    if (slot.overflow) spec.overflow = true;
    place(spec);
  }
  return { byFloor, byId };
}

// ---------------------------------------------------------------------------
// Props

const cloneProps = (list) => list.map((p) => ({ ...p }));

/**
 * Props for a room: customLayout.props[roomId] (an explicit [] means "intentionally empty") >
 * default seed > themed preset (topology project theme) > generic preset. Always returns fresh copies.
 */
export function resolveRoomProps(roomId, customLayout = null, topology = null) {
  const props = customLayout?.props;
  if (props && typeof props === "object" && Object.hasOwn(props, roomId) && Array.isArray(props[roomId])) {
    return cloneProps(props[roomId]);
  }
  if (Object.hasOwn(DEFAULT_ROOM_PROPS, roomId)) return cloneProps(DEFAULT_ROOM_PROPS[roomId]);
  const theme = findProject(roomId, topology)?.theme;
  if (theme && Object.hasOwn(THEMED_ROOM_PROPS, theme)) return cloneProps(THEMED_ROOM_PROPS[theme]);
  return cloneProps(GENERIC_ROOM_PROPS);
}

/** Grid spec -> normalized [0..1] rect (nx, ny, nw, nh) for the canvas' available area. */
export function gridToNormalized(spec) {
  return { nx: spec.gx / GRID_COLS, ny: spec.gy / GRID_ROWS, nw: spec.gw / GRID_COLS, nh: spec.gh / GRID_ROWS };
}

const snapHalf = (v) => Math.round(v * 2) / 2;

const TIER_WIDTH_WEIGHT = Object.freeze({ 1: 0.72, 2: 0.85, 3: 1.0, 4: 1.22, 5: 1.48 });
const TIER_SINGLE_MAX_W = Object.freeze({ 1: 7.0, 2: 8.5, 3: 10.5, 4: 12.5, 5: 15.0 });

function splitBandWeightedX(items, startX, totalW, gap = 0.5, weightOf = () => 1, maxSingleWOf = null) {
  const count = items.length;
  if (count <= 0) return [];
  if (count === 1 && maxSingleWOf) {
    const cap = maxSingleWOf(items[0]);
    const gw = snapHalf(Math.max(3, Math.min(totalW, cap || totalW)));
    return [{ gx: snapHalf(startX), gw }];
  }
  const usableUnits = Math.max(count * 4, Math.round((totalW - gap * (count - 1)) * 2));
  const minUnits = count * 6 <= usableUnits ? 6 : Math.max(4, Math.floor(usableUnits / count));
  const extraUnits = Math.max(0, usableUnits - minUnits * count);

  const weights = items.map((it) => Math.max(0.1, Number(weightOf(it)) || 1));
  const sumW = weights.reduce((a, b) => a + b, 0);
  const rawExtras = weights.map((w) => (extraUnits * w) / sumW);
  const floors = rawExtras.map((v) => Math.floor(v));
  let rem = extraUnits - floors.reduce((a, b) => a + b, 0);
  const order = rawExtras
    .map((v, idx) => ({ idx, frac: v - floors[idx], w: weights[idx] }))
    .sort((a, b) => b.frac - a.frac || b.w - a.w || a.idx - b.idx);
  for (let i = 0; i < rem && i < order.length; i += 1) {
    floors[order[i].idx] += 1;
  }

  const out = [];
  let x = startX;
  for (let i = 0; i < count; i += 1) {
    const gw = snapHalf((minUnits + floors[i]) / 2);
    out.push({ gx: snapHalf(x), gw });
    x = snapHalf(x + gw + gap);
  }
  return out;
}

/**
 * Deterministically snap and pack all rooms on one floor into clean 0.5-grid rows/columns
 * while keeping the elevator lock (gx 19..24, gy 0..6) and a central horizontal corridor clear.
 * Project room widths scale proportionally with size_tier (Lv.1..Lv.5).
 *
 * @param {object[]} floorRooms - Resolved room specs on a single floor.
 * @param {object|null} [topology] - Optional topology for size_tier lookup.
 * @returns {Record<string, {floor: string, gx: number, gy: number, gw: number, gh: number, doorSide: string}>}
 */
export function arrangeFloorGrid(floorRooms = [], topology = null) {
  if (!Array.isArray(floorRooms) || floorRooms.length === 0) return {};
  const floor = floorRooms[0].floor || "1F";
  const result = {};

  const tierOf = (r) => {
    const raw = findProject(r.id, topology)?.size_tier ?? r.size_tier ?? 3;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(1, Math.min(5, Math.round(n))) : 3;
  };
  const weightOf = (r) => {
    if (r.kind && r.kind !== "project") return 1;
    return TIER_WIDTH_WEIGHT[tierOf(r)] || 1;
  };

  const shared = floorRooms.filter((r) => r.kind && r.kind !== "project");
  const projects = floorRooms.filter((r) => !r.kind || r.kind === "project");

  // Stable order: Entrance -> Lounge -> Hubs -> Projects (higher Lv first for prime rows, then gy/gx/id)
  const sharedRank = (id) => {
    if (id === ENTRANCE_ID) return 0;
    if (id === LOUNGE_ID) return 1;
    const h = HUB_IDS.indexOf(id);
    return h >= 0 ? 2 + h : 10;
  };
  shared.sort((a, b) => sharedRank(a.id) - sharedRank(b.id) || (a.id < b.id ? -1 : 1));
  projects.sort(
    (a, b) =>
      tierOf(b) - tierOf(a) ||
      (a.gy ?? 0) - (b.gy ?? 0) ||
      (a.gx ?? 0) - (b.gx ?? 0) ||
      (a.id < b.id ? -1 : 1)
  );

  const maxSingleWOf = (r) => {
    if (r.kind && r.kind !== "project") return null;
    return TIER_SINGLE_MAX_W[tierOf(r)] || 10.5;
  };

  const placeRow = (items, startX, totalW, gy, gh, doorSide, gap = 0.5) => {
    const slots = splitBandWeightedX(items, startX, totalW, gap, weightOf, maxSingleWOf);
    items.forEach((item, idx) => {
      result[item.id] = {
        floor,
        gx: slots[idx].gx,
        gy: snapHalf(gy),
        gw: slots[idx].gw,
        gh: snapHalf(gh),
        doorSide,
      };
    });
  };

  let remainingProjects = projects;

  if (shared.length > 0) {
    // Place shared rooms across top band (gx 0.5..18.5, gy 0.5..6.0) avoiding the elevator.
    const hasEntrance = shared.some((r) => r.id === ENTRANCE_ID);
    const hasLounge = shared.some((r) => r.id === LOUNGE_ID);
    if (shared.length === 2 && hasEntrance && hasLounge) {
      result[ENTRANCE_ID] = { floor, gx: 0.5, gy: 0.5, gw: 3.5, gh: 5, doorSide: "bottom" };
      result[LOUNGE_ID] = { floor, gx: 4.5, gy: 0.5, gw: 14, gh: 5.5, doorSide: "bottom" };
    } else {
      placeRow(shared, 0.5, 18, 0.5, 5.5, "bottom", 0.5);
    }
  } else {
    // No shared rooms (e.g. 2F): put up to 2 projects in the top band (gx 0.5..18.5).
    const topCount = projects.length <= 2 ? projects.length : Math.min(2, Math.ceil(projects.length / 2));
    const topItems = projects.slice(0, topCount);
    remainingProjects = projects.slice(topCount);
    placeRow(topItems, 0.5, 18, 0.5, 5.5, "bottom", 0.5);
  }

  // Place remaining projects in bottom band (gx 0.5..23.5, gy 7.0..15.0).
  const n = remainingProjects.length;
  if (n === 0) {
    return Object.values(result).every((room) => room.gw >= 3 && room.gh >= 3 && room.gx + room.gw <= 18.5) ? result : {};
  }

  if (n <= 3) {
    // Single spacious row; if no shared rooms and <=2 items, align to 18-col width with top band.
    const bandW = shared.length === 0 && n <= 2 ? 18 : 23;
    const gy = shared.length === 0 ? 8.0 : 7.5;
    const gh = shared.length === 0 ? 7.0 : 7.5;
    placeRow(remainingProjects, 0.5, bandW, gy, gh, "top", 0.5);
  } else {
    const row1Count = Math.ceil(n / 2);
    const row1 = remainingProjects.slice(0, row1Count);
    const row2 = remainingProjects.slice(row1Count);
    placeRow(row1, 0.5, 23, 7.0, 4.0, "top", 0.5);
    placeRow(row2, 0.5, 23, 11.5, 3.5, "top", 0.5);
  }

  return Object.values(result).every((room) => room.gw >= 3 && room.gh >= 3 && room.gx + room.gw <= 23.5) ? result : {};
}
