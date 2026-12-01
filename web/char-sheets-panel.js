// Dororong character sprite sheet & frame-by-frame inspector for Edit Mode.

const CAST_DIR = "/assets/sprites/dororong";
const CAST_VERSION = "5";
const availableCasts = fetch("/api/casts", { cache: "no-store" })
  .then((res) => {
    if (!res.ok) throw new Error("cast list unavailable");
    return res.json();
  })
  .then((data) => Array.isArray(data.agents) ? data.agents : null)
  .catch(() => null);
const BASE_SHEET_URL = "/assets/sprites/dororong/spritesheet_motions.png?v=motions-192-v4";

const AGENT_TABS = [
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "antigravity", label: "AGY" },
  { id: "muse", label: "Muse" },
  { id: "base", label: "비서(기본)" },
];

const MOTION_LABELS = {
  idle: "휴식",
  work: "작업",
  think: "추론",
  thinkLong: "오래 추론",
  wait: "승인 대기",
  error: "오류",
  errorBig: "연속 오류",
  done: "완료",
  testPass: "테스트 통과",
  testFail: "테스트 실패",
  send: "위임 보냄",
  recv: "위임 받음",
  idleLong: "오래 쉼",
  sleep: "잠",
  sleepDeep: "깊은 잠",
  sub: "서브에이전트",
};

const BASE_ROWS = [
  { key: "r0", label: "기본 대기", row: 0, frames: 6, frameMs: 140 },
  { key: "r1", label: "걷기/일반", row: 1, frames: 8, frameMs: 140 },
  { key: "r2", label: "추론", row: 2, frames: 8, frameMs: 140 },
  { key: "r3", label: "배달 완료(하트)", row: 3, frames: 8, frameMs: 140 },
  { key: "r4", label: "기본 모션4", row: 4, frames: 6, frameMs: 140 },
  { key: "r5", label: "기본 모션5", row: 5, frames: 8, frameMs: 140 },
  { key: "r6", label: "잠/대기", row: 6, frames: 6, frameMs: 140 },
  { key: "r7", label: "작업", row: 7, frames: 6, frameMs: 140 },
  { key: "r10", label: "달리기(sprint)", row: 10, frames: 8, frameMs: 140 },
  { key: "r11", label: "읽기(reading)", row: 11, frames: 6, frameMs: 140 },
  { key: "r12", label: "타이핑(typing)", row: 12, frames: 6, frameMs: 140 },
  { key: "r13", label: "열쇠(key)", row: 13, frames: 6, frameMs: 140 },
  { key: "r14", label: "간식(snack)", row: 14, frames: 6, frameMs: 140 },
  { key: "r15", label: "응원(cheer)", row: 15, frames: 6, frameMs: 140 },
  { key: "r16", label: "땀(sweat)", row: 16, frames: 6, frameMs: 140 },
  { key: "r17", label: "혼란(confused)", row: 17, frames: 6, frameMs: 140 },
  { key: "r18", label: "배달(courier)", row: 18, frames: 8, frameMs: 140 },
  { key: "r19", label: "귀가 춤(dance)", row: 19, frames: 8, frameMs: 140 },
  { key: "r20", label: "책 운반(스킬)", row: 20, frames: 8, frameMs: 140 },
  { key: "r21", label: "디스크 운반(MCP)", row: 21, frames: 8, frameMs: 140 },
  { key: "r22", label: "열쇠 운반(인증)", row: 22, frames: 8, frameMs: 140 },
  { key: "r23", label: "편지 운반(위임)", row: 23, frames: 8, frameMs: 140 },
];

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const sheetCache = new Map();

function loadSheet(agentId, onReady) {
  const existing = sheetCache.get(agentId);
  if (existing) {
    if (existing.status === "loading" && onReady) existing.callbacks.push(onReady);
    return existing;
  }

  const entry = {
    status: "loading",
    img: null,
    cellW: 128,
    cellH: 128,
    motions: [],
    callbacks: onReady ? [onReady] : [],
  };
  sheetCache.set(agentId, entry);

  const finish = () => {
    const cbs = entry.callbacks.splice(0);
    for (const cb of cbs) cb();
  };

  if (agentId === "base") {
    entry.cellW = 192;
    entry.cellH = 208;
    entry.motions = BASE_ROWS.map((r) => ({ ...r, source: "spritesheet_motions" }));
    const img = new Image();
    img.onload = () => {
      entry.img = img;
      entry.status = "ready";
      finish();
    };
    img.onerror = () => {
      entry.status = "missing";
      finish();
    };
    img.src = BASE_SHEET_URL;
    return entry;
  }

  availableCasts.then((agents) => {
    if (agents && !agents.includes(agentId)) return null;
    return fetch(`${CAST_DIR}/agent_${agentId}.local.json?v=${CAST_VERSION}`, { cache: "no-store" });
  })
    .then((res) => (res?.ok ? res.json() : null))
    .then((manifest) => {
      if (!manifest?.rows) {
        entry.status = "missing";
        finish();
        return;
      }
      entry.cellW = manifest.cell || 128;
      entry.cellH = manifest.cell || 128;
      entry.motions = Object.entries(manifest.rows)
        .map(([key, info]) => ({
          key,
          label: MOTION_LABELS[key] || key,
          row: info.row,
          frames: info.frames || 1,
          frameMs: info.frameMs || 100,
          source: info.source || "",
        }))
        .sort((a, b) => a.row - b.row);

      const img = new Image();
      img.onload = () => {
        entry.img = img;
        entry.status = "ready";
        finish();
      };
      img.onerror = () => {
        entry.status = "missing";
        finish();
      };
      img.src = `${CAST_DIR}/agent_${agentId}.local.png?v=${CAST_VERSION}`;
    })
    .catch(() => {
      entry.status = "missing";
      finish();
    });

  return entry;
}

export function createCharSheetsController(panelEl, requestRender) {
  let activeAgent = "claude";
  let activeMotionKey = null;
  let bgMode = "checker"; // checker | dark | magenta
  let copiedKey = "";
  let rafId = null;

  function stopAnim() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function renderHtml() {
    const entry = loadSheet(activeAgent, requestRender);

    const agentPills = AGENT_TABS.map(
      (a) =>
        `<button type="button" class="cat-pill ${activeAgent === a.id ? "is-active" : ""}" data-sheet-agent="${a.id}">${esc(a.label)}</button>`
    ).join("");

    const bgBtns = [
      { id: "checker", label: "체크" },
      { id: "dark", label: "어두운" },
      { id: "magenta", label: "마젠타" },
    ]
      .map(
        (b) =>
          `<button type="button" class="sheet-bg-btn ${bgMode === b.id ? "is-active" : ""}" data-sheet-bg="${b.id}">${b.label}</button>`
      )
      .join("");

    let contentHtml = "";
    if (entry.status === "loading") {
      contentHtml = `<p class="empty-note">시트를 불러오는 중...</p>`;
    } else if (entry.status === "missing") {
      contentHtml = `<p class="empty-note">로컬 캐릭터 시트(<code>agent_${esc(activeAgent)}.local.png</code>)가 없습니다. 기본 시트를 사용 중입니다.</p>`;
    } else {
      const selectedMotion = entry.motions.find((m) => m.key === activeMotionKey) || null;
      let filmstripHtml = "";
      if (selectedMotion) {
        const framesHtml = Array.from({ length: selectedMotion.frames }, (_, fIdx) => {
          return `
            <div class="sheet-frame-cell bg-${bgMode}" title="프레임 #${fIdx}">
              <canvas class="sheet-frame-canvas" width="52" height="52" data-sheet-row="${selectedMotion.row}" data-sheet-frame="${fIdx}"></canvas>
              <span class="sheet-frame-idx">#${fIdx}</span>
            </div>
          `;
        }).join("");

        const copyId = `${activeAgent}:${selectedMotion.key}`;
        filmstripHtml = `
          <section class="xray-section sheet-filmstrip-box">
            <div class="sheet-filmstrip-head">
              <div>
                <strong>${esc(selectedMotion.label)}</strong>
                <span class="sheet-meta-inline">${esc(selectedMotion.key)} · row ${selectedMotion.row} · ${selectedMotion.frames}f · ${selectedMotion.frameMs}ms</span>
                ${selectedMotion.source ? `<div class="sheet-source-tag">source: <code>${esc(selectedMotion.source)}</code></div>` : ""}
              </div>
              <div class="sheet-filmstrip-actions">
                <button type="button" class="editor-mini-btn" data-sheet-copy="${esc(selectedMotion.key)}">${copiedKey === copyId ? "복사됨!" : "📋 정보 복사"}</button>
                <button type="button" class="editor-mini-btn" data-sheet-close="1">닫기</button>
              </div>
            </div>
            <div class="sheet-filmstrip-grid">${framesHtml}</div>
          </section>
        `;
      }

      const cardsHtml = entry.motions
        .map((m) => {
          const isSel = activeMotionKey === m.key;
          return `
            <button type="button" class="sheet-motion-card ${isSel ? "is-selected" : ""}" data-sheet-motion="${esc(m.key)}" title="클릭해 프레임별 상세 검사">
              <div class="sheet-preview-wrap bg-${bgMode}">
                <canvas class="sheet-anim-canvas" width="60" height="60" data-anim-row="${m.row}" data-anim-frames="${m.frames}" data-anim-ms="${m.frameMs}"></canvas>
              </div>
              <div class="sheet-motion-title">${esc(m.label)}</div>
              <div class="sheet-motion-sub">${esc(m.key)} · ${m.frames}f</div>
              ${m.source ? `<div class="sheet-motion-src">${esc(m.source)}</div>` : ""}
            </button>
          `;
        })
        .join("");

      contentHtml = `
        ${filmstripHtml}
        <div class="sheet-motion-grid">${cardsHtml}</div>
      `;
    }

    return `
      <div class="editor-hint-banner">동작을 클릭하면 모든 프레임을 펼쳐서 깨진 프레임·배경을 확인할 수 있습니다.</div>
      <div class="editor-cat-pills" role="group" aria-label="캐릭터 선택">${agentPills}</div>
      <div class="sheet-toolbar-row">
        <span class="sheet-toolbar-label">검사 배경</span>
        <div class="sheet-bg-group">${bgBtns}</div>
      </div>
      ${contentHtml}
    `;
  }

  function paintStaticFrames(entry) {
    if (!entry || entry.status !== "ready" || !entry.img) return;
    const canvases = panelEl.querySelectorAll("canvas.sheet-frame-canvas");
    for (const cv of canvases) {
      const row = Number(cv.dataset.sheetRow);
      const frame = Number(cv.dataset.sheetFrame);
      const c = cv.getContext("2d");
      c.clearRect(0, 0, cv.width, cv.height);
      c.imageSmoothingEnabled = true;
      c.imageSmoothingQuality = "high";
      const scale = Math.min((cv.width - 4) / entry.cellW, (cv.height - 4) / entry.cellH);
      const dw = entry.cellW * scale;
      const dh = entry.cellH * scale;
      const dx = (cv.width - dw) / 2;
      const dy = (cv.height - dh) / 2;
      c.drawImage(entry.img, frame * entry.cellW, row * entry.cellH, entry.cellW, entry.cellH, dx, dy, dw, dh);
    }
  }

  function startAnimLoop() {
    stopAnim();
    const entry = sheetCache.get(activeAgent);
    if (!entry || entry.status !== "ready" || !entry.img) return;
    paintStaticFrames(entry);

    const tick = (now) => {
      const canvases = panelEl.querySelectorAll("canvas.sheet-anim-canvas");
      if (canvases.length === 0) {
        rafId = null;
        return;
      }
      for (const cv of canvases) {
        const row = Number(cv.dataset.animRow);
        const frames = Math.max(1, Number(cv.dataset.animFrames) || 1);
        const ms = Math.max(20, Number(cv.dataset.animMs) || 100);
        const frame = Math.floor(now / ms) % frames;
        const c = cv.getContext("2d");
        c.clearRect(0, 0, cv.width, cv.height);
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = "high";
        const scale = Math.min((cv.width - 4) / entry.cellW, (cv.height - 4) / entry.cellH);
        const dw = entry.cellW * scale;
        const dh = entry.cellH * scale;
        const dx = (cv.width - dw) / 2;
        const dy = (cv.height - dh) / 2;
        c.drawImage(entry.img, frame * entry.cellW, row * entry.cellH, entry.cellW, entry.cellH, dx, dy, dw, dh);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function handleClick(btn) {
    if (btn.dataset.sheetAgent) {
      activeAgent = btn.dataset.sheetAgent;
      activeMotionKey = null;
      requestRender();
      return true;
    }
    if (btn.dataset.sheetBg) {
      bgMode = btn.dataset.sheetBg;
      requestRender();
      return true;
    }
    if (btn.dataset.sheetMotion) {
      activeMotionKey = activeMotionKey === btn.dataset.sheetMotion ? null : btn.dataset.sheetMotion;
      requestRender();
      return true;
    }
    if (btn.dataset.sheetClose) {
      activeMotionKey = null;
      requestRender();
      return true;
    }
    if (btn.dataset.sheetCopy) {
      const entry = sheetCache.get(activeAgent);
      const m = entry?.motions?.find((x) => x.key === btn.dataset.sheetCopy);
      if (m) {
        const text = `${activeAgent} / ${m.key} (${m.label}, row ${m.row}, source: ${m.source || "base"}, ${m.frames}f, ${m.frameMs}ms)`;
        navigator.clipboard?.writeText(text).catch(() => {});
        copiedKey = `${activeAgent}:${m.key}`;
        requestRender();
        window.setTimeout(() => {
          if (copiedKey === `${activeAgent}:${m.key}`) {
            copiedKey = "";
            requestRender();
          }
        }, 1400);
      }
      return true;
    }
    return false;
  }

  return {
    getSig: () => `${activeAgent}:${activeMotionKey || ""}:${bgMode}:${copiedKey}`,
    renderHtml,
    afterRender: startAnimLoop,
    stopAnim,
    handleClick,
  };
}
