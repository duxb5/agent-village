import {
  PROP_CATALOG,
  PROP_CATEGORIES,
  resolveAllRooms,
  resolveRoomProps,
} from "./default-layout.js";
import { HUB_META, CHAR_SCALE_MIN, CHAR_SCALE_MAX } from "./store.js";
import { createCharSheetsController } from "./char-sheets-panel.js";

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const thumbCache = new Map();
let atlasLoading = false;
let atlasLoaded = false;

function ensureAtlasThumbs(onReady) {
  if (atlasLoaded || atlasLoading) return;
  atlasLoading = true;

  Promise.all([
    fetch("/assets/props/furniture_atlas.json").then((r) => (r.ok ? r.json() : null)),
    new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = "/assets/props/furniture_atlas.png";
    }),
  ])
    .then(([meta, img]) => {
      if (!meta?.props || !img) return;
      const size = 48;
      const off = document.createElement("canvas");
      off.width = size;
      off.height = size;
      const octx = off.getContext("2d");
      if (!octx) return;

      for (const [propId, rec] of Object.entries(meta.props)) {
        octx.clearRect(0, 0, size, size);
        const scale = Math.min((size - 6) / rec.w, (size - 6) / rec.h);
        const dw = rec.w * scale;
        const dh = rec.h * scale;
        const dx = (size - dw) / 2;
        const dy = (size - dh) / 2;
        octx.drawImage(img, rec.x, rec.y, rec.w, rec.h, dx, dy, dw, dh);
        try {
          thumbCache.set(propId, off.toDataURL("image/png"));
        } catch {
          // ignore tainted canvas
        }
      }
      atlasLoaded = true;
      onReady?.();
    })
    .catch(() => {
      // ignore atlas load errors
    });
}

function getRoomDisplayName(roomId, state) {
  if (!roomId) return "선택 없음";
  if (roomId === "Entrance") return "현관 · GATE";
  if (roomId === "Lounge") return "중앙 거실 · Lounge";
  if (HUB_META[roomId]) return HUB_META[roomId].name;
  const proj = (state.topology?.projects || []).find((p) => p.id === roomId);
  return proj?.name || roomId;
}

export function createEditorPanel(panelEl, store) {
  let activeCategory = "all";
  let searchQuery = "";
  const charSheets = createCharSheetsController(panelEl, () => {
    const st = store.getState();
    if (st.editMode && st.editorTab === "chars") {
      render(st, true);
    }
  });

  ensureAtlasThumbs(() => {
    const st = store.getState();
    if (st.editMode && (st.editorTab === "catalog" || st.editorTab === "prop")) {
      render(st);
    }
  });

  function renderThumbHtml(propId) {
    const url = thumbCache.get(propId);
    if (url) {
      return `<img class="prop-thumb-img" src="${url}" alt="${esc(propId)}" draggable="false">`;
    }
    return `<span class="prop-thumb-placeholder">🪑</span>`;
  }

  function renderCatalogGrid(state) {
    const q = searchQuery.trim().toLowerCase();
    const items = Object.values(PROP_CATALOG).filter((item) => {
      if (activeCategory !== "all" && item.category !== activeCategory) return false;
      if (q) {
        const hay = `${item.name} ${item.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (items.length === 0) {
      return `<p class="empty-note">조건에 맞는 가구가 없습니다.</p>`;
    }

    return items
      .map(
        (item) => `
          <button type="button" class="catalog-card" draggable="true" data-prop-id="${esc(item.id)}" data-add-prop="${esc(item.id)}" title="${esc(item.name)} (${esc(item.id)})">
            <div class="catalog-thumb-wrap">${renderThumbHtml(item.id)}</div>
            <div class="catalog-card-name">${esc(item.name)}</div>
          </button>
        `
      )
      .join("");
  }

  function renderCatalogTab(state) {
    const roomLabel = state.selectedEditRoomId
      ? `선택된 방: <strong>${esc(getRoomDisplayName(state.selectedEditRoomId, state))}</strong> · 클릭 또는 드래그 배치`
      : `방을 먼저 클릭하거나 가구를 방 위로 드래그하세요.`;

    return `
      <div class="editor-hint-banner">${roomLabel}</div>
      <div class="editor-search-row">
        <input id="editor-prop-search" type="search" class="editor-search-input" placeholder="가구 이름·ID 검색..." value="${esc(searchQuery)}">
      </div>
      <div class="editor-cat-pills" role="group" aria-label="가구 카테고리">
        <button type="button" class="cat-pill ${activeCategory === "all" ? "is-active" : ""}" data-cat="all">전체 (${Object.keys(PROP_CATALOG).length})</button>
        ${PROP_CATEGORIES.map(
          (c) =>
            `<button type="button" class="cat-pill ${activeCategory === c.id ? "is-active" : ""}" data-cat="${esc(c.id)}">${esc(c.label)}</button>`
        ).join("")}
      </div>
      <div id="editor-catalog-grid" class="catalog-grid">
        ${renderCatalogGrid(state)}
      </div>
    `;
  }

  function renderFloorRoster(state, resolved) {
    const allRooms = [];
    for (const fl of ["3F", "2F", "1F", "B1"]) {
      for (const spec of resolved?.byFloor?.[fl] || []) {
        allRooms.push(spec);
      }
    }
    if (allRooms.length === 0) return "";

    return `
      <section class="xray-section">
        <h3 class="xray-section-title">
          <span>전체 방 층 배정</span>
          <span class="xray-count">${allRooms.length}</span>
        </h3>
        <div class="editor-floor-roster">
          ${allRooms
            .map((spec) => {
              const isSelected = state.selectedEditRoomId === spec.id;
              return `
                <div class="editor-roster-row ${isSelected ? "is-selected" : ""}">
                  <button type="button" class="editor-roster-name" data-select-roster-room="${esc(spec.id)}" data-roster-floor="${esc(spec.floor)}" title="${esc(getRoomDisplayName(spec.id, state))}">
                    ${esc(getRoomDisplayName(spec.id, state))}
                  </button>
                  <div class="editor-roster-floors">
                    ${["3F", "2F", "1F", "B1"]
                      .map(
                        (fl) =>
                          `<button type="button" class="editor-mini-btn ${spec.floor === fl ? "is-active" : ""}" data-assign-room-id="${esc(spec.id)}" data-assign-floor="${fl}">${fl}</button>`
                      )
                      .join("")}
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      </section>
    `;
  }

  function renderRoomTab(state) {
    const resolved = resolveAllRooms(state.topology?.projects || [], state.layout, state.topology);
    const activeFloor = state.activeFloor || "1F";
    const floorCount = (resolved?.byFloor?.[activeFloor] || []).length;

    const floorToolsHtml = `
      <section class="xray-section">
        <h3 class="xray-section-title">
          <span>현재 층 정렬</span>
          <span class="inspector-tier-badge">${esc(activeFloor)} · ${floorCount}개 방</span>
        </h3>
        <button type="button" class="editor-action-btn" data-auto-arrange-floor="${esc(activeFloor)}">
          ⊞ ${esc(activeFloor)} 격자·크기 자동 정렬
        </button>
        <div class="editor-sub-hint">엘리베이터와 복도를 피해 0.5칸 격자에 맞춰 정렬합니다. (Ctrl+Z 되돌리기)</div>
      </section>
    `;

    const roomId = state.selectedEditRoomId;
    let selectedRoomHtml = `<p class="empty-note">방을 선택하면 출입문 방향과 가구를 개별 편집할 수 있습니다.</p>`;

    if (roomId) {
      const spec = resolved?.byId?.get(roomId);
      const curFloor = spec?.floor || "1F";
      const curDoor = spec?.doorSide || "top";
      const gw = spec?.gw ?? 5;
      const gh = spec?.gh ?? 4;

      const doors = [
        { id: "top", label: "↑ 위" },
        { id: "bottom", label: "↓ 아래" },
        { id: "left", label: "← 왼쪽" },
        { id: "right", label: "→ 오른쪽" },
      ];

      selectedRoomHtml = `
        <section class="xray-section">
          <h3 class="xray-section-title">
            <span>선택된 방</span>
            <span class="inspector-tier-badge">${esc(curFloor)} · ${gw} × ${gh}</span>
          </h3>
          <div class="editor-room-name">${esc(getRoomDisplayName(roomId, state))}</div>
          ${
            spec?.ghost
              ? `<div class="editor-sub-hint">이 PC에 폴더가 없는 방입니다(다른 PC 배치). 옮길 수 있고, 더 안 쓰면 배치에서 지울 수 있습니다.</div>
                 <button type="button" class="editor-action-btn" data-remove-room-layout="1">배치에서 지우기</button>`
              : ""
          }
        </section>

        <section class="xray-section">
          <h3 class="xray-section-title"><span>층 이동</span></h3>
          <div class="editor-btn-group">
            ${["3F", "2F", "1F", "B1"]
              .map(
                (fl) =>
                  `<button type="button" class="editor-seg-btn ${curFloor === fl ? "is-active" : ""}" data-move-room-floor="${fl}">${fl}</button>`
              )
              .join("")}
          </div>
        </section>

        <section class="xray-section">
          <h3 class="xray-section-title"><span>출입문 방향</span></h3>
          <div class="editor-btn-group">
            ${doors
              .map(
                (d) =>
                  `<button type="button" class="editor-seg-btn ${curDoor === d.id ? "is-active" : ""}" data-set-door-side="${d.id}">${d.label}</button>`
              )
              .join("")}
          </div>
        </section>

        <section class="xray-section">
          <h3 class="xray-section-title"><span>방 가구 관리</span></h3>
          <button type="button" class="editor-action-btn" data-reset-room-props="1">이 방 가구 기본값 복원</button>
        </section>
      `;
    }

    return `${floorToolsHtml}${selectedRoomHtml}${renderFloorRoster(state, resolved)}`;
  }

  function renderPropTab(state) {
    const roomId = state.selectedEditRoomId;
    const uid = state.selectedEditPropUid;
    if (!roomId || !uid) {
      return `<p class="empty-note">방 안의 가구를 클릭해 선택하세요.</p>`;
    }
    const list = resolveRoomProps(roomId, state.layout, state.topology);
    const prop = list.find((p) => p.uid === uid);
    if (!prop) {
      return `<p class="empty-note">선택된 소품을 찾을 수 없습니다.</p>`;
    }
    const meta = PROP_CATALOG[prop.propId];
    const scale = Number(prop.scale || 1.0);

    return `
      <section class="xray-section">
        <div class="prop-inspector-head">
          <div class="prop-preview-box">${renderThumbHtml(prop.propId)}</div>
          <div>
            <div class="editor-room-name">${esc(meta?.name || prop.propId)}</div>
            <div class="meta-mono">${esc(prop.propId)} · z=${prop.z ?? 10}</div>
          </div>
        </div>
      </section>

      <section class="xray-section">
        <h3 class="xray-section-title">
          <span>크기 배율</span>
          <span id="editor-scale-val" class="xray-count">${scale.toFixed(2)}x</span>
        </h3>
        <input id="editor-prop-scale" type="range" min="1.0" max="3.0" step="0.05" value="${Math.max(1.0, Math.min(3.0, scale)).toFixed(2)}" class="editor-range">
      </section>

      <section class="xray-section">
        <h3 class="xray-section-title"><span>배치 &amp; 레이어</span></h3>
        <div class="editor-action-grid">
          <button type="button" class="editor-action-btn ${prop.flipX ? "is-active" : ""}" data-prop-flip="1">⇄ 좌우 반전</button>
          <button type="button" class="editor-action-btn" data-prop-dup="1">⧉ 복제</button>
          <button type="button" class="editor-action-btn" data-prop-z="front">▲ 맨 앞으로</button>
          <button type="button" class="editor-action-btn" data-prop-z="back">▼ 맨 뒤로</button>
        </div>
      </section>

      <section class="xray-section">
        <button type="button" class="editor-action-btn editor-action-danger" data-prop-del="1">✕ 소품 삭제 (Delete)</button>
      </section>
    `;
  }

  let lastRenderSig = "";
  let scaleDragBeforeLayout = null;
  let charScaleDragBeforeLayout = null;

  function renderCharSizeControl(state) {
    const v = Number(state.layout?.settings?.charScale) || 1;
    return `
      <section class="xray-section">
        <h3 class="xray-section-title">
          <span>캐릭터 크기</span>
          <span id="editor-char-scale-val" class="xray-count">${v.toFixed(2)}x</span>
        </h3>
        <input id="editor-char-scale" type="range" min="${CHAR_SCALE_MIN}" max="${CHAR_SCALE_MAX}" step="0.05" value="${v.toFixed(2)}" class="editor-range">
        <p class="empty-note">1x가 기본, 최대 2x. 모든 도로롱(서브에이전트·비서 포함)에 적용되고 방 배치와 함께 저장됩니다.</p>
        <div class="editor-action-grid">
          <button type="button" class="editor-action-btn" data-char-scale-reset="1">↺ 기본 크기로</button>
        </div>
      </section>
`;
  }

  function render(state, force = false) {
    const active = document.activeElement;
    if (
      !force &&
      active &&
      panelEl.contains(active) &&
      (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")
    ) {
      return;
    }

    const tab = state.editorTab || "catalog";
    const sig = [
      tab,
      state.activeFloor,
      state.selectedEditRoomId || "",
      state.selectedEditPropUid || "",
      activeCategory,
      tab === "chars" ? charSheets.getSig() : "",
      state.layout ? JSON.stringify(state.layout) : "",
    ].join("|");
    if (!force && sig === lastRenderSig) return;
    lastRenderSig = sig;

    const tabs = [
      { id: "catalog", label: "가구" },
      { id: "room", label: "방 설정" },
      { id: "prop", label: "소품" },
      { id: "chars", label: "캐릭터 시트" },
    ];

    let bodyHtml = "";
    if (tab === "room") bodyHtml = renderRoomTab(state);
    else if (tab === "prop") bodyHtml = renderPropTab(state);
    else if (tab === "chars") bodyHtml = renderCharSizeControl(state) + charSheets.renderHtml();
    else bodyHtml = renderCatalogTab(state);

    if (tab !== "chars") {
      charSheets.stopAnim();
    }

    panelEl.innerHTML = `
      <div class="inspector-header editor-drawer-header">
        <div class="inspector-title-wrap">
          <div class="inspector-kicker">Layout &amp; Asset Editor</div>
          <h2 class="inspector-title">🛠 방·가구·시트 편집기</h2>
        </div>
      </div>
      <div class="editor-tabs" role="tablist">
        ${tabs
          .map(
            (t) =>
              `<button type="button" role="tab" aria-selected="${tab === t.id}" class="editor-tab-btn ${tab === t.id ? "is-active" : ""}" data-editor-tab="${t.id}">${t.label}</button>`
          )
          .join("")}
      </div>
      <div class="editor-tab-body">
        ${bodyHtml}
      </div>
    `;

    if (tab === "chars") {
      charSheets.afterRender();
    }
  }

  function onClick(ev) {
    const state = store.getState();
    if (!state.editMode) return;
    const btn = ev.target.closest("button");
    if (!btn || !panelEl.contains(btn)) return;

    if (btn.dataset.editorTab) {
      store.setEditorTab(btn.dataset.editorTab);
      return;
    }
    if (btn.dataset.charScaleReset) {
      store.setCharScale(1);
      render(store.getState(), true);
      return;
    }
    if (charSheets.handleClick(btn)) {
      return;
    }
    if (btn.dataset.cat) {
      activeCategory = btn.dataset.cat;
      render(store.getState(), true);
      return;
    }
    if (btn.dataset.addProp) {
      const targetRoom = state.selectedEditRoomId;
      if (targetRoom) {
        store.addRoomProp(targetRoom, btn.dataset.addProp, 0.5, 0.5);
      }
      return;
    }
    if (btn.dataset.autoArrangeFloor) {
      store.autoArrangeFloor(btn.dataset.autoArrangeFloor);
      return;
    }
    if (btn.dataset.selectRosterRoom) {
      const fl = btn.dataset.rosterFloor;
      if (fl && state.activeFloor !== fl) {
        store.setFloor(fl);
      }
      store.selectEditTarget(btn.dataset.selectRosterRoom, null);
      return;
    }
    if (btn.dataset.assignRoomId && btn.dataset.assignFloor) {
      store.moveRoomToFloor(btn.dataset.assignRoomId, btn.dataset.assignFloor, { switchFloor: false });
      return;
    }
    if (btn.dataset.moveRoomFloor && state.selectedEditRoomId) {
      store.moveRoomToFloor(state.selectedEditRoomId, btn.dataset.moveRoomFloor);
      return;
    }
    if (btn.dataset.setDoorSide && state.selectedEditRoomId) {
      store.updateRoomLayout(state.selectedEditRoomId, { doorSide: btn.dataset.setDoorSide });
      return;
    }
    if (btn.dataset.removeRoomLayout && state.selectedEditRoomId) {
      if (window.confirm("이 방을 공유 배치에서 지울까요? (Ctrl+Z로 되돌릴 수 있습니다)")) {
        store.removeRoomFromLayout(state.selectedEditRoomId);
      }
      return;
    }
    if (btn.dataset.resetRoomProps && state.selectedEditRoomId) {
      store.resetRoomProps(state.selectedEditRoomId);
      return;
    }
    if (btn.dataset.propFlip && state.selectedEditRoomId && state.selectedEditPropUid) {
      const list = resolveRoomProps(state.selectedEditRoomId, state.layout, state.topology);
      const cur = list.find((p) => p.uid === state.selectedEditPropUid);
      if (cur) {
        store.updateRoomProp(state.selectedEditRoomId, state.selectedEditPropUid, {
          flipX: !cur.flipX,
        });
      }
      return;
    }
    if (btn.dataset.propZ && state.selectedEditRoomId && state.selectedEditPropUid) {
      store.reorderRoomProp(state.selectedEditRoomId, state.selectedEditPropUid, btn.dataset.propZ);
      return;
    }
    if (btn.dataset.propDup && state.selectedEditRoomId && state.selectedEditPropUid) {
      store.duplicateRoomProp(state.selectedEditRoomId, state.selectedEditPropUid);
      return;
    }
    if (btn.dataset.propDel && state.selectedEditRoomId && state.selectedEditPropUid) {
      store.deleteRoomProp(state.selectedEditRoomId, state.selectedEditPropUid);
    }
  }

  function onInput(ev) {
    const state = store.getState();
    if (!state.editMode) return;
    if (ev.target.id === "editor-prop-search") {
      searchQuery = ev.target.value || "";
      const grid = panelEl.querySelector("#editor-catalog-grid");
      if (grid) {
        grid.innerHTML = renderCatalogGrid(state);
      }
      return;
    }
    if (ev.target.id === "editor-char-scale") {
      if (!charScaleDragBeforeLayout) charScaleDragBeforeLayout = structuredClone(state.layout);
      const val = Number(ev.target.value);
      const label = panelEl.querySelector("#editor-char-scale-val");
      if (label) label.textContent = `${val.toFixed(2)}x`;
      store.setCharScale(val, { pushUndo: false, schedule: false });
      return;
    }
    if (ev.target.id === "editor-prop-scale") {
      const val = Number(ev.target.value);
      const label = panelEl.querySelector("#editor-scale-val");
      if (label) label.textContent = `${val.toFixed(2)}x`;
      if (state.selectedEditRoomId && state.selectedEditPropUid) {
        if (!scaleDragBeforeLayout) {
          scaleDragBeforeLayout = structuredClone(state.layout);
        }
        store.updateRoomProp(
          state.selectedEditRoomId,
          state.selectedEditPropUid,
          { scale: val },
          { pushUndo: false, schedule: false }
        );
      }
    }
  }

  function onChange(ev) {
    const state = store.getState();
    if (!state.editMode) return;
    if (ev.target.id === "editor-char-scale") {
      store.setCharScale(Number(ev.target.value), { undoLayout: charScaleDragBeforeLayout });
      charScaleDragBeforeLayout = null;
      return;
    }
    if (ev.target.id === "editor-prop-scale") {
      const val = Number(ev.target.value);
      if (state.selectedEditRoomId && state.selectedEditPropUid) {
        store.updateRoomProp(
          state.selectedEditRoomId,
          state.selectedEditPropUid,
          { scale: val },
          { undoLayout: scaleDragBeforeLayout }
        );
      }
      scaleDragBeforeLayout = null;
    }
  }

  function onDragStart(ev) {
    const state = store.getState();
    if (!state.editMode) return;
    const card = ev.target.closest("[data-prop-id]");
    if (!card || !ev.dataTransfer) return;
    const propId = card.dataset.propId;
    ev.dataTransfer.effectAllowed = "copy";
    ev.dataTransfer.setData("application/x-av-prop", propId);
    ev.dataTransfer.setData("text/plain", propId);
  }

  panelEl.addEventListener("click", onClick);
  panelEl.addEventListener("input", onInput);
  panelEl.addEventListener("change", onChange);
  panelEl.addEventListener("dragstart", onDragStart);

  return {
    render,
    destroy() {
      charSheets.stopAnim();
      panelEl.removeEventListener("click", onClick);
      panelEl.removeEventListener("input", onInput);
      panelEl.removeEventListener("change", onChange);
      panelEl.removeEventListener("dragstart", onDragStart);
    },
  };
}
