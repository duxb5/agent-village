import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  GRID_COLS,
  GRID_ROWS,
  ELEVATOR_GRID_LOCK,
  PROP_CATEGORIES,
  PROP_CATALOG,
  DEFAULT_ROOM_LAYOUT,
  DEFAULT_ROOM_PROPS,
  GENERIC_ROOM_PROPS,
  arrangeFloorGrid,
  getEffectiveRoomFloor,
  resolveAllRooms,
  ghostRoomIds,
  resolveRoomProps,
} from "../web/default-layout.js";

const atlas = JSON.parse(readFileSync(new URL("../assets/props/furniture_atlas.json", import.meta.url), "utf8"));

const KNOWN_ROOMS = [
  "hub:auth", "hub:mcp", "hub:skills", "Entrance", "Lounge",
  "mcp-making", "Settings", "Automation",
  "personal-wiki", "knowledge-inbox", "personal-notes",
  "Agent visualization", "sovits-control-bridge", "streamdeck-setup",
  "household-double-entry-app", "Korean", "Travel",
];
const KNOWN_PROJECTS = KNOWN_ROOMS.filter((id) => !id.startsWith("hub:") && id !== "Lounge" && id !== "Entrance");
const FLOORS = ["B1", "1F", "2F"];

const overlaps = (a, b) => a.gx < b.gx + b.gw && b.gx < a.gx + a.gw && a.gy < b.gy + b.gh && b.gy < a.gy + a.gh;
const isHalfStep = (v) => Number.isFinite(v) && v * 2 === Math.round(v * 2);

function assertValidRect(spec, label) {
  for (const key of ["gx", "gy", "gw", "gh"]) assert.ok(isHalfStep(spec[key]), `${label}.${key} on 0.5 grid`);
  assert.ok(spec.gw >= 3 && spec.gh >= 3, `${label} at least 3x3`);
  assert.ok(spec.gx >= 0 && spec.gx + spec.gw <= GRID_COLS, `${label} inside columns`);
  assert.ok(spec.gy >= 0 && spec.gy + spec.gh <= GRID_ROWS, `${label} inside rows`);
  assert.ok(!overlaps(spec, ELEVATOR_GRID_LOCK), `${label} avoids elevator`);
}

function assertNoOverlapPerFloor(byFloor) {
  for (const floor of FLOORS) {
    const rooms = byFloor[floor];
    for (let i = 0; i < rooms.length; i += 1) {
      for (let j = i + 1; j < rooms.length; j += 1) {
        assert.ok(!overlaps(rooms[i], rooms[j]), `${floor}: ${rooms[i].id} overlaps ${rooms[j].id}`);
      }
    }
  }
}

test("grid constants", () => {
  assert.equal(GRID_COLS, 24);
  assert.equal(GRID_ROWS, 16);
  assert.deepEqual(ELEVATOR_GRID_LOCK, { gx: 19, gy: 0, gw: 5, gh: 6 });
});

test("prop catalog matches the 52-prop atlas 1-to-1", () => {
  const atlasKeys = Object.keys(atlas.props).sort();
  assert.equal(atlasKeys.length, 52);
  assert.deepEqual(Object.keys(PROP_CATALOG).sort(), atlasKeys);
  const categoryIds = new Set(PROP_CATEGORIES.map((c) => c.id));
  assert.deepEqual([...categoryIds], ["desks", "seating", "storage", "plants", "lighting_rugs", "decor"]);
  for (const c of PROP_CATEGORIES) assert.ok(c.label && /[가-힣]/.test(c.label), `${c.id} has Korean label`);
  for (const [key, item] of Object.entries(PROP_CATALOG)) {
    assert.equal(item.id, key);
    assert.ok(categoryIds.has(item.category), `${key} category`);
    assert.ok(typeof item.name === "string" && /[가-힣]/.test(item.name), `${key} Korean name`);
    assert.ok(Number.isFinite(item.defaultW) && item.defaultW > 0, `${key} defaultW`);
    if ("isRug" in item) assert.equal(typeof item.isRug, "boolean");
  }
  for (const c of PROP_CATEGORIES) {
    assert.ok(Object.values(PROP_CATALOG).some((item) => item.category === c.id), `${c.id} not empty`);
  }
  assert.ok(PROP_CATALOG.rug_oval.isRug && PROP_CATALOG.lounge_rug.isRug);
});

test("default room layout covers all 16 rooms on a clean grid", () => {
  assert.deepEqual(Object.keys(DEFAULT_ROOM_LAYOUT).sort(), [...KNOWN_ROOMS].sort());
  const byFloor = { B1: [], "1F": [], "2F": [] };
  for (const [id, spec] of Object.entries(DEFAULT_ROOM_LAYOUT)) {
    assert.ok(FLOORS.includes(spec.floor), `${id} floor`);
    assert.ok(["top", "bottom", "left", "right"].includes(spec.doorSide), `${id} doorSide`);
    assertValidRect(spec, id);
    byFloor[spec.floor].push({ id, ...spec });
  }
  assertNoOverlapPerFloor(byFloor);
  assert.equal(DEFAULT_ROOM_LAYOUT["hub:skills"].floor, "B1");
  assert.equal(DEFAULT_ROOM_LAYOUT.Lounge.floor, "1F");
  assert.equal(DEFAULT_ROOM_LAYOUT.Travel.floor, "2F");
});

test("default room props cover all 16 rooms with valid instances", () => {
  assert.deepEqual(Object.keys(DEFAULT_ROOM_PROPS).sort(), [...KNOWN_ROOMS].sort());
  for (const [roomId, props] of Object.entries(DEFAULT_ROOM_PROPS)) {
    assert.ok(props.length > 0, `${roomId} has props`);
    assert.equal(new Set(props.map((p) => p.uid)).size, props.length, `${roomId} unique uids`);
    for (const p of props) {
      assert.ok(p.propId in atlas.props, `${roomId}: ${p.propId} in atlas`);
      assert.ok(p.rx >= 0 && p.rx <= 1 && p.ry >= 0 && p.ry <= 1, `${roomId}: ${p.uid} coords`);
      assert.ok(p.scale >= 0.5 && p.scale <= 2, `${roomId}: ${p.uid} scale`);
      assert.equal(typeof p.flipX, "boolean");
      assert.ok(Number.isInteger(p.z));
      assert.equal(p.z === 0, Boolean(PROP_CATALOG[p.propId].isRug), `${roomId}: rugs z=0, others z>=10`);
    }
  }
  assert.ok(DEFAULT_ROOM_PROPS["personal-wiki"].some((p) => p.propId === "wiki_reading_desk"));
  assert.ok(DEFAULT_ROOM_PROPS["hub:mcp"].filter((p) => p.propId === "server_rack").length === 3);
  assert.ok(DEFAULT_ROOM_PROPS.Lounge.some((p) => p.propId === "armchair" && p.flipX));
});

test("generic props for unknown projects", () => {
  assert.deepEqual(
    GENERIC_ROOM_PROPS.map((p) => p.propId).sort(),
    ["desk_dual", "floor_lamp", "office_chair", "plant_monstera"]
  );
  assert.deepEqual(resolveRoomProps("never-seen-project", null), GENERIC_ROOM_PROPS);
  assert.deepEqual(resolveRoomProps("never-seen-project", { props: {} }), GENERIC_ROOM_PROPS);
});

test("resolveRoomProps respects explicit empty arrays and deep-clones", () => {
  assert.deepEqual(resolveRoomProps("personal-wiki", { props: { "personal-wiki": [] } }), []);
  const fromDefault = resolveRoomProps("personal-wiki", {});
  assert.deepEqual(fromDefault, DEFAULT_ROOM_PROPS["personal-wiki"]);
  fromDefault[0].rx = 0.01;
  assert.notEqual(DEFAULT_ROOM_PROPS["personal-wiki"][0].rx, 0.01);
  const custom = { props: { Korean: [{ uid: "a", propId: "sofa_3seat", rx: 0.5, ry: 0.5, scale: 1, flipX: false, z: 10 }] } };
  const resolved = resolveRoomProps("Korean", custom);
  resolved[0].rx = 0.9;
  assert.equal(custom.props.Korean[0].rx, 0.5);
  const generic = resolveRoomProps("x", null);
  generic[0].rx = 0.01;
  assert.notEqual(GENERIC_ROOM_PROPS[0].rx, 0.01);
});

test("getEffectiveRoomFloor precedence", () => {
  const topology = { projects: KNOWN_PROJECTS.map((id) => ({ id, name: id })) };
  assert.equal(getEffectiveRoomFloor("hub:skills", topology, null), "B1");
  assert.equal(getEffectiveRoomFloor("Lounge", topology, null), "1F");
  assert.equal(getEffectiveRoomFloor("Korean", topology, {}), "2F");
  const custom = { rooms: { "hub:skills": { floor: "1F", gx: 0, gy: 0, gw: 4, gh: 4, doorSide: "bottom" } } };
  assert.equal(getEffectiveRoomFloor("hub:skills", topology, custom), "1F");
  const loungeUp = { rooms: { Lounge: { floor: "2F", gx: 10, gy: 8, gw: 8, gh: 5, doorSide: "top" } } };
  assert.equal(getEffectiveRoomFloor("Lounge", topology, loungeUp), "2F");
  const topoFloor = { projects: [{ id: "Korean", floor: "B1" }] };
  assert.equal(getEffectiveRoomFloor("Korean", topoFloor, null), "B1");
  assert.equal(getEffectiveRoomFloor("infra-scripts", { projects: [{ id: "infra-scripts" }] }, null), "B1");
  assert.equal(getEffectiveRoomFloor("my-wiki", { projects: [{ id: "my-wiki" }] }, null), "1F");
  assert.equal(getEffectiveRoomFloor("ledger", { projects: [{ id: "ledger", zone: "standalone" }] }, null), "2F");
  const badCustom = { rooms: { Korean: { floor: "ALL" } } };
  assert.equal(getEffectiveRoomFloor("Korean", topology, badCustom), "2F");
});

test("resolveAllRooms places the 12 known projects at their defaults", () => {
  const projects = KNOWN_PROJECTS.map((id) => ({ id, name: id }));
  const { byFloor, byId } = resolveAllRooms(projects, null, { projects });
  assert.equal(byId.size, 17);
  for (const id of KNOWN_ROOMS) {
    const spec = byId.get(id);
    const def = DEFAULT_ROOM_LAYOUT[id];
    assert.deepEqual(
      { floor: spec.floor, gx: spec.gx, gy: spec.gy, gw: spec.gw, gh: spec.gh, doorSide: spec.doorSide },
      def,
      id
    );
    assert.equal(spec.source, "default");
  }
  assert.equal(byFloor.B1.length + byFloor["1F"].length + byFloor["2F"].length, 17);
  assertNoOverlapPerFloor(byFloor);
});

test("foreign workspace with 5 unknown projects auto-places without overlap", () => {
  const names = ["alpha", "beta", "gamma", "delta", "epsilon"];
  const projects = names.map((id) => ({ id, name: id }));
  const topology = { projects };
  const first = resolveAllRooms(projects, null, topology);
  const second = resolveAllRooms([...projects].reverse(), null, topology);
  assert.equal(first.byId.size, 5 + 5, "5 projects + 3 hubs + Entrance + Lounge");
  for (const id of names) {
    const spec = first.byId.get(id);
    assert.equal(spec.source, "auto");
    assert.equal(spec.floor, getEffectiveRoomFloor(id, topology, null));
    assertValidRect(spec, id);
    assert.ok(!spec.overflow, `${id} fits without overflow`);
    const again = second.byId.get(id);
    assert.deepEqual([again.gx, again.gy, again.gw, again.gh], [spec.gx, spec.gy, spec.gw, spec.gh], "deterministic");
    assert.deepEqual(resolveRoomProps(id, null), GENERIC_ROOM_PROPS);
  }
  assertNoOverlapPerFloor(first.byFloor);
});

test("auto layout tries 6x5 first and falls back to 5x4", () => {
  const names = Array.from({ length: 6 }, (_, i) => `proj-${i}`);
  const projects = names.map((id) => ({ id, zone: "studio" }));
  const { byId, byFloor } = resolveAllRooms(projects, null, { projects });
  const sizes = names.map((id) => `${byId.get(id).gw}x${byId.get(id).gh}`);
  assert.equal(sizes[0], "6x5");
  assert.ok(sizes.every((s) => s === "6x5" || s === "5x4"), sizes.join(","));
  for (const id of names) assertValidRect(byId.get(id), id);
  assertNoOverlapPerFloor(byFloor);
});

test("auto layout avoids known rooms and customized rooms on the same floor", () => {
  const projects = [...KNOWN_PROJECTS, "new-app", "blog"].map((id) => ({ id, zone: id.includes("-app") || id === "blog" ? "standalone" : undefined }));
  const custom = {
    rooms: { Korean: { floor: "2F", gx: 9.5, gy: 8.5, gw: 8, gh: 6.5, doorSide: "top" } },
    props: {},
  };
  const { byId, byFloor } = resolveAllRooms(projects, custom, { projects });
  assert.equal(byId.get("Korean").source, "custom");
  assert.equal(byId.get("Korean").gy, 8.5);
  for (const id of ["new-app", "blog"]) {
    assert.equal(byId.get(id).floor, "2F");
    assertValidRect(byId.get(id), id);
  }
  assertNoOverlapPerFloor(byFloor);
});

test("cross-floor Hub/Lounge override moves them between floors", () => {
  const projects = KNOWN_PROJECTS.map((id) => ({ id }));
  const custom = {
    rooms: {
      "hub:skills": { floor: "1F", gx: 0.5, gy: 0.5, gw: 4, gh: 5.5, doorSide: "bottom" },
      Lounge: { floor: "2F", gx: 10, gy: 8.5, gw: 13.5, gh: 6.5, doorSide: "top" },
    },
  };
  const { byId, byFloor } = resolveAllRooms(projects, custom, { projects });
  assert.equal(byId.get("hub:skills").floor, "1F");
  assert.equal(byId.get("Lounge").floor, "2F");
  assert.ok(byFloor["1F"].some((r) => r.id === "hub:skills"));
  assert.ok(!byFloor.B1.some((r) => r.id === "hub:skills"));
  assert.ok(byFloor["2F"].some((r) => r.id === "Lounge"));
  assert.ok(!byFloor["1F"].some((r) => r.id === "Lounge"));
  assert.equal(byId.get("hub:skills").kind, "hub");
  assert.equal(byId.get("Lounge").kind, "lounge");
});

test("room whose effective floor differs from its default slot is auto-placed", () => {
  const projects = [{ id: "Korean", floor: "B1" }];
  const { byId, byFloor } = resolveAllRooms(projects, null, { projects });
  const korean = byId.get("Korean");
  assert.equal(korean.floor, "B1");
  assert.equal(korean.source, "auto");
  assertValidRect(korean, "Korean");
  assertNoOverlapPerFloor(byFloor);
});

test("projects may be strings, invalid custom rooms fall back, other-PC keys ignored", () => {
  const custom = {
    rooms: {
      Settings: { floor: "B1", gx: 22, gy: 0, gw: 6, gh: 3, doorSide: "top" },
      "other-pc-only": { floor: "1F", gx: 0, gy: 7, gw: 6, gh: 8, doorSide: "top" },
    },
  };
  const { byId } = resolveAllRooms(["Settings", "Settings"], custom, null);
  assert.equal(byId.get("Settings").source, "default");
  assert.ok(!byId.has("other-pc-only"));
  assert.equal(byId.size, 6);
});

test("crowded floor never overlaps the elevator and flags overflow", () => {
  const projects = Array.from({ length: 30 }, (_, i) => ({ id: `p${String(i).padStart(2, "0")}`, zone: "standalone" }));
  const { byId } = resolveAllRooms(projects, null, { projects });
  for (const { id } of projects) {
    const spec = byId.get(id);
    assert.equal(spec.floor, "2F");
    assertValidRect(spec, id);
  }
  assert.ok(projects.some(({ id }) => byId.get(id).overflow), "some rooms overflow when floor is full");
});

test("D2: auto rooms are sized by size_tier and big rooms are placed first", () => {
  const projects = [
    { id: "tiny", floor: "2F", size_tier: 1 },
    { id: "huge", floor: "2F", size_tier: 5 },
    { id: "plain", floor: "2F" },
  ];
  const { byId } = resolveAllRooms(projects, null, { projects });
  const area = (id) => byId.get(id).gw * byId.get(id).gh;
  assert.ok(area("huge") > area("plain"), "tier 5 bigger than default");
  assert.ok(area("plain") > area("tiny"), "default bigger than tier 1");
  assert.equal(byId.get("plain").gw, 6, "no tier keeps the old 6x5 size");
  assert.equal(byId.get("plain").gh, 5);
});

test("D2: a first-run plan within the floor budgets (backend/structure.py) fits without overflow", () => {
  // Area per tier 15.75/20/30/35/44 cells; budgets B1 182, 1F 182, 2F 283 (backend/structure.py).
  const tiersByFloor = { B1: [5, 4, 3, 2, 1, 1], "1F": [5, 4, 3, 2, 1, 1], "2F": [5, 4, 3, 3, 2, 2, 1, 1, 1] };
  const plan = [];
  for (const [floor, tiers] of Object.entries(tiersByFloor)) {
    tiers.forEach((tier, i) => plan.push({ id: `${floor}-r${i}`, floor, size_tier: tier }));
  }
  const { byFloor } = resolveAllRooms(plan, null, { projects: plan });
  for (const floor of FLOORS) {
    assert.equal(byFloor[floor].filter((r) => r.overflow).length, 0, `${floor} overflow`);
  }
});

test("D6: on a nearly empty floor auto rooms fill left/center first, not the elevator column", () => {
  const projects = [{ id: "solo", floor: "1F", size_tier: 1 }, { id: "duo", floor: "B1", size_tier: 2 }];
  const { byId } = resolveAllRooms(projects, null, { projects });
  for (const id of ["solo", "duo"]) {
    const r = byId.get(id);
    assert.ok(r.gx + r.gw <= ELEVATOR_GRID_LOCK.gx, `${id} at gx ${r.gx} should stay left of the elevator column`);
  }
  assert.ok(byId.get("solo").gw >= 5, "tier 1 gets 5x4 when the floor has room");
});

test("auto rooms get furniture by project theme; saved and seeded furniture still win", () => {
  const topology = { projects: [
    { id: "notes", theme: "knowledge" }, { id: "ops", theme: "infra" }, { id: "site", theme: "web" },
    { id: "voice", theme: "audio" }, { id: "board", theme: "hardware" }, { id: "plain" },
  ] };
  const ids = (roomId, layout = null) => resolveRoomProps(roomId, layout, topology).map((p) => p.propId);
  assert.ok(ids("notes").includes("library_bookshelf"));
  assert.ok(ids("ops").includes("server_rack"));
  assert.ok(ids("site").includes("desk_dual"));
  assert.ok(ids("voice").includes("audio_desk"));
  assert.ok(ids("board").includes("streamdeck_desk"));
  assert.deepEqual(resolveRoomProps("plain", null, topology), GENERIC_ROOM_PROPS);
  assert.deepEqual(ids("notes", { props: { notes: [] } }), [], "saved (even empty) furniture wins");
  assert.deepEqual(resolveRoomProps("Settings", null, { projects: [{ id: "Settings", theme: "knowledge" }] }),
    resolveRoomProps("Settings", null), "seeded rooms keep their seed");
  for (const theme of ["knowledge", "infra", "web", "audio", "hardware"]) {
    const list = resolveRoomProps("x", null, { projects: [{ id: "x", theme }] });
    for (const p of list) assert.ok(atlas.frames?.[p.propId] || atlas[p.propId] || PROP_CATALOG[p.propId], `${theme}: ${p.propId} exists`);
    assert.ok(list.some((p) => PROP_CATALOG[p.propId]?.category === "desks"), `${theme} has a desk for working dororongs`);
  }
});

test("arrangeFloorGrid snaps every room to 0.5 grid without overlap or elevator collision", () => {
  const overlap = (a, b) =>
    a.gx < b.gx + b.gw && a.gx + a.gw > b.gx && a.gy < b.gy + b.gh && a.gy + a.gh > b.gy;
  const isHalf = (v) => Number.isFinite(v) && Math.abs(v * 2 - Math.round(v * 2)) < 1e-9;

  const scenarios = [
    // 2F with 2 and 4 projects (no shared rooms)
    [
      { id: "Korean", kind: "project", floor: "2F", gx: 9.5, gy: 0.5 },
      { id: "wine", kind: "project", floor: "2F", gx: 9.5, gy: 8.5 },
    ],
    [
      { id: "household-double-entry-app", kind: "project", floor: "2F", gx: 0.5, gy: 0.5 },
      { id: "Korean", kind: "project", floor: "2F", gx: 9.5, gy: 0.5 },
      { id: "Travel", kind: "project", floor: "2F", gx: 0.5, gy: 8.5 },
      { id: "wine", kind: "project", floor: "2F", gx: 9.5, gy: 8.5 },
    ],
    // 1F with Entrance + Lounge + 5 projects
    [
      { id: "Entrance", kind: "entrance", floor: "1F" },
      { id: "Lounge", kind: "lounge", floor: "1F" },
      { id: "personal-wiki", kind: "project", floor: "1F", gx: 0.5, gy: 7 },
      { id: "knowledge-inbox", kind: "project", floor: "1F", gx: 6, gy: 7 },
      { id: "personal-notes", kind: "project", floor: "1F", gx: 6, gy: 11.5 },
      { id: "agent-visualization", kind: "project", floor: "1F", gx: 12.5, gy: 7 },
      { id: "sovits-control-bridge", kind: "project", floor: "1F", gx: 12.5, gy: 11.5 },
    ],
    // B1 with 3 hubs + 3 projects
    [
      { id: "hub:auth", kind: "hub", floor: "B1" },
      { id: "hub:mcp", kind: "hub", floor: "B1" },
      { id: "hub:skills", kind: "hub", floor: "B1" },
      { id: "mcp-making", kind: "project", floor: "B1", gx: 0.5, gy: 8.5 },
      { id: "Settings", kind: "project", floor: "B1", gx: 8.5, gy: 8.5 },
      { id: "Automation", kind: "project", floor: "B1", gx: 16.5, gy: 8.5 },
    ],
  ];

  for (const rooms of scenarios) {
    const arranged = arrangeFloorGrid(rooms);
    const list = Object.entries(arranged).map(([id, spec]) => ({ id, ...spec }));
    assert.equal(list.length, rooms.length);
    for (const r of list) {
      assert.ok(isHalf(r.gx) && isHalf(r.gy) && isHalf(r.gw) && isHalf(r.gh), `${r.id} must snap to 0.5`);
      assert.ok(r.gx >= 0 && r.gy >= 0 && r.gx + r.gw <= GRID_COLS && r.gy + r.gh <= GRID_ROWS, `${r.id} inside grid`);
      assert.ok(!overlap(r, ELEVATOR_GRID_LOCK), `${r.id} must not overlap elevator`);
    }
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        assert.ok(!overlap(list[i], list[j]), `${list[i].id} overlaps ${list[j].id}`);
      }
    }
  }
});

test("arrangeFloorGrid keeps rooms at least 3 by 3 or leaves the floor unchanged", () => {
  const shared = [
    { id: "Entrance", kind: "entrance", floor: "1F" },
    { id: "Lounge", kind: "lounge", floor: "1F" },
  ];
  const projects = Array.from({ length: 9 }, (_, i) => ({ id: `project-${i}`, kind: "project", floor: "1F" }));
  const result = arrangeFloorGrid([...shared, ...projects]);
  assert.equal(Object.keys(result).length, 11);
  for (const room of Object.values(result)) assert.ok(room.gw >= 3 && room.gh >= 3);
  assert.deepEqual(arrangeFloorGrid([...shared, ...projects, ...projects.map((p) => ({ ...p, id: `${p.id}-extra` }))]), {});
});

test("arrangeFloorGrid allocates wider rooms to higher size_tier projects", () => {
  const rooms = [
    { id: "Lounge", kind: "lounge", floor: "1F", gx: 4.5, gy: 0.5, gw: 14, gh: 5.5 },
    { id: "big", kind: "project", floor: "1F", gx: 0, gy: 8, gw: 5, gh: 5 },
    { id: "mid", kind: "project", floor: "1F", gx: 6, gy: 8, gw: 5, gh: 5 },
    { id: "small", kind: "project", floor: "1F", gx: 12, gy: 8, gw: 5, gh: 5 },
  ];
  const topology = {
    projects: [
      { id: "big", size_tier: 5 },
      { id: "mid", size_tier: 3 },
      { id: "small", size_tier: 1 },
    ],
  };
  const arranged = arrangeFloorGrid(rooms, topology);
  assert.ok(arranged.big.gw > arranged.mid.gw, `Lv.5 (${arranged.big.gw}) > Lv.3 (${arranged.mid.gw})`);
  assert.ok(arranged.mid.gw > arranged.small.gw, `Lv.3 (${arranged.mid.gw}) > Lv.1 (${arranged.small.gw})`);

  // Single Lv.1 room on its own row should stay compact rather than stretching across all 18 cols
  const twoF = arrangeFloorGrid(
    [
      { id: "big", kind: "project", floor: "2F", gx: 0, gy: 0, gw: 5, gh: 5 },
      { id: "mid", kind: "project", floor: "2F", gx: 6, gy: 0, gw: 5, gh: 5 },
      { id: "small", kind: "project", floor: "2F", gx: 0, gy: 8, gw: 5, gh: 5 },
    ],
    topology
  );
  assert.ok(twoF.small.gw <= 7.5, `lone Lv.1 room capped (${twoF.small.gw})`);
  assert.ok(twoF.big.gw > twoF.mid.gw, `2F Lv.5 (${twoF.big.gw}) > Lv.3 (${twoF.mid.gw})`);
});

test("AV-45: layout rooms whose folder is missing here become ghost rooms (aliases and hidden excluded)", () => {
  const custom = {
    rooms: {
      wine: { floor: "3F", gx: 0.5, gy: 7, gw: 6, gh: 4, doorSide: "top" },
      "work-only": { floor: "3F", gx: 7, gy: 7, gw: 6, gh: 4, doorSide: "top" },
      "Agent visualization": { floor: "1F", gx: 0.5, gy: 7, gw: 6, gh: 4, doorSide: "top" },
      "hidden-here": { floor: "2F", gx: 0.5, gy: 7, gw: 6, gh: 4, doorSide: "top" },
    },
  };
  const projects = [{ id: "wine" }, { id: "agent-visualization" }];
  const topology = { projects, hidden: ["hidden-here"] };
  assert.deepEqual(ghostRoomIds(projects, custom, topology), ["work-only"]);
  const { byId, byFloor } = resolveAllRooms(projects, custom, topology);
  assert.equal(byId.get("work-only").ghost, true);
  assert.equal(byId.get("work-only").floor, "3F");
  assert.ok(!byId.get("wine").ghost);
  assert.ok(!byId.has("Agent visualization"));
  assert.ok(!byId.has("hidden-here"));
  assert.ok(byFloor["3F"].some((r) => r.id === "wine"));
  // No topology (e.g. demo): other-PC keys stay ignored.
  assert.deepEqual(ghostRoomIds(projects, custom, null), []);
});
