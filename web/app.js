import { AGENT_TYPES, createStore, getRoomFloor, isFilterActive } from "./store.js";
import { mountVillageCanvas } from "./village-canvas.js";
import { mountRelationsOverlay } from "./relations-overlay.js";
import { mountInspector } from "./inspector.js";

const CONN_LABELS = {
  connected: "실시간 연결됨",
  connecting: "연결 중...",
  reconnecting: "재연결 중...",
  demo: "데모 모드",
  error: "연결 오류",
};

function populateSelect(selectEl, prefix, values, currentValue) {
  const sorted = Array.from(values).sort((a, b) => a.localeCompare(b, "ko"));
  const prev = currentValue || "";
  selectEl.innerHTML = "";

  const defaultOpt = document.createElement("option");
  defaultOpt.value = "";
  defaultOpt.textContent = `${prefix}: 전체`;
  selectEl.appendChild(defaultOpt);

  for (const val of sorted) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = val;
    selectEl.appendChild(opt);
  }

  selectEl.value = sorted.includes(prev) ? prev : "";
  selectEl.classList.toggle("is-filtered", Boolean(selectEl.value));
}

function collectFilterOptions(topology) {
  const mcps = new Set();
  const auths = new Set();
  const skills = new Set();
  const routines = new Set();

  for (const m of topology?.mcps || []) {
    const name = typeof m === "string" ? m : m?.name;
    if (name) mcps.add(name);
  }
  for (const p of topology?.projects || []) {
    for (const m of p.mcps || []) mcps.add(m);
    for (const a of p.auth || []) auths.add(a);
    for (const s of p.skills || []) skills.add(s);
    for (const r of p.routines || []) routines.add(r);
  }
  return { mcps, auths, skills, routines };
}

function bootstrap() {
  const store = createStore();

  const canvasEl = document.getElementById("village-canvas");
  const svgEl = document.getElementById("relations-svg");
  const inspectorEl = document.getElementById("inspector-panel");

  const connBadgeEl = document.getElementById("conn-status");
  const layerBtnEls = Array.from(document.querySelectorAll(".layer-btn"));
  const filterMcpEl = document.getElementById("filter-mcp");
  const filterAuthEl = document.getElementById("filter-auth");
  const filterSkillEl = document.getElementById("filter-skill");
  const filterRoutineEl = document.getElementById("filter-routine");
  const clearFiltersBtn = document.getElementById("btn-clear-filters");
  const searchInputEl = document.getElementById("search-input");
  const refreshBtn = document.getElementById("btn-refresh");
  const agentChipEls = Array.from(document.querySelectorAll(".agent-chip"));
  const floorBtnEls = Array.from(document.querySelectorAll(".floor-btn"));

  const zoomOutBtn = document.getElementById("btn-zoom-out");
  const zoomResetBtn = document.getElementById("btn-zoom-reset");
  const zoomInBtn = document.getElementById("btn-zoom-in");

  const editModeBtn = document.getElementById("btn-edit-mode");
  const editToolbarEl = document.getElementById("edit-toolbar");
  const editUndoBtn = document.getElementById("btn-edit-undo");
  const editRedoBtn = document.getElementById("btn-edit-redo");
  const editSnapBtn = document.getElementById("btn-edit-snap");
  const editResetFloorBtn = document.getElementById("btn-edit-reset-floor");
  const editResetAllBtn = document.getElementById("btn-edit-reset-all");
  const editSaveStatusEl = document.getElementById("edit-save-status");
  const editRetryBtn = document.getElementById("btn-edit-retry");
  const editDoneBtn = document.getElementById("btn-edit-done");

  const villageCanvas = mountVillageCanvas(canvasEl, store);
  const relationsOverlay = mountRelationsOverlay(svgEl, store, villageCanvas);
  mountInspector(inspectorEl, store);

  villageCanvas.setTransformListener((tf) => {
    if (zoomResetBtn) {
      zoomResetBtn.textContent = `${Math.round((tf?.scale || 1) * 100)}%`;
    }
    relationsOverlay.syncTransform();
  });

  let lastTopologyRef = null;

  function syncToolbar(state) {
    connBadgeEl.textContent = CONN_LABELS[state.connectionStatus] || state.connectionStatus;
    connBadgeEl.className = `conn-badge conn-${state.connectionStatus}`;

    const counts = new Map(AGENT_TYPES.map((a) => [a, 0]));
    for (const s of state.sessions || []) {
      counts.set(s.agent, (counts.get(s.agent) || 0) + 1);
    }
    for (const chip of agentChipEls) {
      const agent = chip.dataset.agent;
      const count = counts.get(agent) || 0;
      chip.classList.toggle("is-active", count > 0);
      const countEl = chip.querySelector(".agent-count");
      if (countEl) {
        countEl.textContent = count > 1 ? `×${count}` : count === 1 ? "●" : "";
      }
    }

    // Floor switcher sync + active/working agent counts per floor
    const floorCounts = { B1: { total: 0, working: 0 }, "1F": { total: 0, working: 0 }, "2F": { total: 0, working: 0 }, "3F": { total: 0, working: 0 }, ALL: { total: 0, working: 0 } };
    const workingStates = new Set(["building", "thinking", "waiting", "error"]);
    for (const s of state.sessions || []) {
      const fl = getRoomFloor(s.project || "Lounge", state.topology, state.layout);
      const isWorking = workingStates.has(s.state);
      if (floorCounts[fl]) {
        floorCounts[fl].total += 1;
        if (isWorking) floorCounts[fl].working += 1;
      }
      floorCounts.ALL.total += 1;
      if (isWorking) floorCounts.ALL.working += 1;
    }
    for (const btn of floorBtnEls) {
      const fl = btn.dataset.floor;
      const isActive = state.activeFloor === fl;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
      const stat = floorCounts[fl] || { total: 0, working: 0 };
      const dotEl = btn.querySelector(".floor-dot");
      const countEl = btn.querySelector(".floor-count");
      if (dotEl) {
        dotEl.classList.toggle("is-working", stat.working > 0);
        dotEl.classList.toggle("has-sessions", stat.total > 0 && stat.working === 0);
      }
      if (countEl) {
        countEl.textContent = stat.working > 0 ? String(stat.working) : stat.total > 0 ? String(stat.total) : "";
      }
    }

    // 4 connection layer toggles
    for (const btn of layerBtnEls) {
      const key = btn.dataset.layer;
      const active = Boolean(state.layers?.[key]);
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }

    if (state.topology !== lastTopologyRef) {
      lastTopologyRef = state.topology;
      const opts = collectFilterOptions(state.topology);
      populateSelect(filterMcpEl, "MCP", opts.mcps, state.filters.mcp);
      populateSelect(filterAuthEl, "인증", opts.auths, state.filters.auth);
      populateSelect(filterSkillEl, "스킬", opts.skills, state.filters.skill);
      populateSelect(filterRoutineEl, "루틴", opts.routines, state.filters.routine);
    } else {
      filterMcpEl.value = state.filters.mcp;
      filterAuthEl.value = state.filters.auth;
      filterSkillEl.value = state.filters.skill;
      filterRoutineEl.value = state.filters.routine;
      filterMcpEl.classList.toggle("is-filtered", Boolean(state.filters.mcp));
      filterAuthEl.classList.toggle("is-filtered", Boolean(state.filters.auth));
      filterSkillEl.classList.toggle("is-filtered", Boolean(state.filters.skill));
      filterRoutineEl.classList.toggle("is-filtered", Boolean(state.filters.routine));
    }

    if (searchInputEl.value !== state.search) {
      searchInputEl.value = state.search;
    }

    clearFiltersBtn.hidden = !isFilterActive(state.filters, state.search);
    refreshBtn.classList.toggle("is-loading", Boolean(state.isRefreshing));

    if (editModeBtn) {
      editModeBtn.setAttribute("aria-pressed", String(Boolean(state.editMode)));
      editModeBtn.classList.toggle("is-active", Boolean(state.editMode));
    }
    if (editToolbarEl) {
      editToolbarEl.hidden = !state.editMode;
    }
    if (editUndoBtn) editUndoBtn.disabled = !state.canUndo;
    if (editRedoBtn) editRedoBtn.disabled = !state.canRedo;
    if (editSnapBtn) {
      const snap = Boolean(state.gridSnap);
      editSnapBtn.classList.toggle("is-active", snap);
      editSnapBtn.setAttribute("aria-pressed", String(snap));
      editSnapBtn.textContent = snap ? "격자 스냅 ON" : "격자 스냅 OFF";
    }
    if (editSaveStatusEl) {
      const st = state.saveStatus || "idle";
      const labels = {
        idle: "자동 저장 대기",
        saving: "저장 중...",
        saved: "자동 저장됨",
        error: "저장 실패",
      };
      editSaveStatusEl.textContent = labels[st] || st;
      editSaveStatusEl.className = `edit-save-badge save-${st}`;
    }
    if (editRetryBtn) {
      editRetryBtn.hidden = state.saveStatus !== "error";
    }
  }

  for (const chip of agentChipEls) {
    chip.addEventListener("click", () => {
      store.focusAgent(chip.dataset.agent);
    });
  }

  for (const btn of layerBtnEls) {
    btn.addEventListener("click", () => {
      store.toggleLayer(btn.dataset.layer);
    });
  }

  for (const btn of floorBtnEls) {
    btn.addEventListener("click", () => {
      store.setFloor(btn.dataset.floor);
    });
  }

  window.addEventListener("keydown", (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable) {
      return;
    }
    if (ev.key === "1") store.setFloor("B1");
    else if (ev.key === "2") store.setFloor("1F");
    else if (ev.key === "3") store.setFloor("2F");
    else if (ev.key === "4") store.setFloor("3F");
    else if (ev.key === "0") store.setFloor("ALL");
  });

  zoomOutBtn?.addEventListener("click", () => villageCanvas.zoomBy(-0.15));
  zoomResetBtn?.addEventListener("click", () => villageCanvas.resetZoom());
  zoomInBtn?.addEventListener("click", () => villageCanvas.zoomBy(0.15));

  filterMcpEl.addEventListener("change", (ev) => store.setFilter("mcp", ev.target.value));
  filterAuthEl.addEventListener("change", (ev) => store.setFilter("auth", ev.target.value));
  filterSkillEl.addEventListener("change", (ev) => store.setFilter("skill", ev.target.value));
  filterRoutineEl.addEventListener("change", (ev) => store.setFilter("routine", ev.target.value));
  clearFiltersBtn.addEventListener("click", () => store.clearFilters());
  searchInputEl.addEventListener("input", (ev) => store.setSearch(ev.target.value));
  refreshBtn.addEventListener("click", () => store.refreshTopology());

  editModeBtn?.addEventListener("click", () => store.setEditMode(!store.getState().editMode));
  editDoneBtn?.addEventListener("click", () => store.setEditMode(false));
  editUndoBtn?.addEventListener("click", () => store.undoLayout());
  editRedoBtn?.addEventListener("click", () => store.redoLayout());
  editSnapBtn?.addEventListener("click", () => store.setGridSnap(!store.getState().gridSnap));
  editResetFloorBtn?.addEventListener("click", () => {
    const fl = store.getState().activeFloor;
    if (fl && fl !== "ALL") store.resetFloorLayout(fl);
  });
  editResetAllBtn?.addEventListener("click", () => store.resetAllLocalLayout());
  editRetryBtn?.addEventListener("click", () => store.retrySaveLayout());

  store.subscribe((state) => {
    syncToolbar(state);
  });

  syncToolbar(store.getState());
  store.loadLayout();
  store.init();
}

bootstrap();
