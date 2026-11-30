import { AGENT_META, AGENT_TYPES, FLOOR_META, HUB_META, ZONE_META, getRoomFloor, inferProjectSizeTier, inferProjectZone } from "./store.js";
import { createEditorPanel } from "./editor-panel.js";

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatTime(isoStr) {
  if (!isoStr) return "—";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return esc(isoStr);
  return d.toLocaleTimeString("ko-KR", { hour12: false });
}

function renderSessionCard(session) {
  const meta = AGENT_META[session.agent] || AGENT_META.claude;
  const stateCls = `state-${esc(session.state || "idle")}`;
  return `
    <div class="session-card-row">
      <button type="button" class="session-card" data-select-session="${esc(session.session_id)}">
        <div class="session-card-top">
          <span class="agent-pill">
            <span class="agent-pill-dot" style="background:${meta.color}"></span>
            <span>${esc(meta.label)}</span>
          </span>
          <span class="state-badge ${stateCls}">${esc(session.state || "idle")}</span>
        </div>
        <div class="session-summary-preview">${esc(session.summary || (session.tool ? `tool: ${session.tool}` : "요약 없음"))}</div>
      </button>
      <button
        type="button"
        class="session-open-btn"
        data-open-agent="${esc(session.agent || "claude")}"
        data-open-project="${esc(session.project || "")}"
        title="${esc(meta.label)} 창으로 전환 또는 실행"
      >열기 ↗</button>
    </div>
  `;
}

function renderSessionView(session, state) {
  const meta = AGENT_META[session.agent] || AGENT_META.claude;
  const stateCls = `state-${esc(session.state || "idle")}`;
  const history = Array.isArray(session.history) ? [...session.history].reverse() : [];
  const roomName = session.project || "Lounge";

  const allLinks = state.agentLinks || [];
  const relatedLinks = allLinks.filter(
    (l) => l.from_session === session.session_id || l.to_session === session.session_id
  );
  const sessionsById = new Map((state.sessions || []).map((s) => [s.session_id, s]));
  const museTasks =
    session.agent === "muse"
      ? (state.museTasks || []).filter(
          (t) => !t.from_session || t.from_session === session.session_id
        )
      : [];

  return `
    <div class="inspector-header">
      <div class="inspector-title-wrap">
        <div class="inspector-kicker">에이전트 세션</div>
        <h2 class="inspector-title">
          <span class="agent-pill">
            <span class="agent-pill-dot" style="background:${meta.color}"></span>
            <span>${esc(meta.label)}</span>
          </span>
        </h2>
      </div>
      <div class="inspector-actions">
        <button
          type="button"
          class="icon-btn icon-btn-open"
          data-open-agent="${esc(session.agent || "claude")}"
          data-open-project="${esc(roomName)}"
          title="${esc(meta.label)} 창으로 전환 또는 실행"
        >열기 ↗</button>
        <button type="button" class="icon-btn" data-select-project="${esc(roomName)}">방 보기</button>
        <button type="button" class="icon-btn" data-clear-selection="1">닫기</button>
      </div>
    </div>

    <section class="xray-section">
      <h3 class="xray-section-title">세션 정보</h3>
      <div class="meta-grid">
        <div class="meta-label">상태</div>
        <div class="meta-value"><span class="state-badge ${stateCls}">${esc(session.state || "idle")}</span></div>
        <div class="meta-label">현재 방</div>
        <div class="meta-value">
          <button type="button" class="chip chip-btn" data-select-project="${esc(roomName)}">${esc(roomName)}</button>
        </div>
        ${
          session.active_hub
            ? `<div class="meta-label">활성 허브</div>
               <div class="meta-value">
                 <button type="button" class="chip chip-btn" data-select-project="${esc(session.active_hub)}">${esc(HUB_META[session.active_hub]?.name || session.active_hub)}</button>
               </div>`
            : ""
        }
        <div class="meta-label">호출 툴</div>
        <div class="meta-value meta-mono">${esc(session.tool || "—")}</div>
        <div class="meta-label">최근 갱신</div>
        <div class="meta-value meta-mono">${formatTime(session.updated_at)}</div>
        <div class="meta-label">세션 ID</div>
        <div class="meta-value meta-mono">${esc(session.session_id)}</div>
      </div>
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">현재 작업 요약</h3>
      <div class="summary-box">${esc(session.summary || "기록된 요약 텍스트가 없습니다.")}</div>
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>협업 / 위임 연결</span>
        <span class="xray-count">${relatedLinks.length}</span>
      </h3>
      ${
        relatedLinks.length > 0
          ? `<div class="xray-list">
              ${relatedLinks
                .map((link) => {
                  if (link.type === "hub-call") {
                    const hubLabel = HUB_META[link.to_hub]?.name || link.to_hub;
                    return `
                      <button type="button" class="relation-btn" data-select-project="${esc(link.to_hub)}">
                        <div class="relation-head">
                          <span>→ ${esc(hubLabel)}</span>
                          <span class="relation-type">hub-call</span>
                        </div>
                        <span class="relation-label">${esc(link.label || "")}</span>
                      </button>
                    `;
                  }
                  const isOutgoing = link.from_session === session.session_id;
                  const peerId = isOutgoing ? link.to_session : link.from_session;
                  const peer = sessionsById.get(peerId);
                  const peerMeta = peer ? AGENT_META[peer.agent] : null;
                  const peerLabel = peerMeta ? `${peerMeta.label} (${peer.project || "Lounge"})` : peerId;
                  const dirPrefix = link.type === "co-work" ? "↔" : isOutgoing ? "→" : "←";
                  return `
                    <button type="button" class="relation-btn" data-select-session="${esc(peerId)}">
                      <div class="relation-head">
                        <span>${dirPrefix} ${esc(peerLabel)}</span>
                        <span class="relation-type">${esc(link.type)}</span>
                      </div>
                      <span class="relation-label">${esc(link.label || "")}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>`
          : `<p class="empty-note">현재 활성화된 협업·위임 연결이 없습니다.</p>`
      }
    </section>

    ${
      session.agent === "muse"
        ? `<section class="xray-section">
            <h3 class="xray-section-title">
              <span>로컬 지시 큐 (dispatch_local_task)</span>
              <span class="xray-count">${museTasks.length}</span>
            </h3>
            ${
              museTasks.length > 0
                ? `<ul class="timeline-list">
                    ${museTasks
                      .slice(0, 8)
                      .map((task) => {
                        const targetMeta = AGENT_META[task.target_agent] || { label: task.target_agent || "agent" };
                        const st = task.status || "pending";
                        const badgeCls =
                          st === "completed"
                            ? "state-idle"
                            : st === "running" || st === "claimed"
                              ? "state-building"
                              : st === "failed" || st === "rejected"
                                ? "state-error"
                                : "state-waiting";
                        return `
                          <li class="timeline-item">
                            <div class="timeline-item-head">
                              <span class="state-badge ${badgeCls}">${esc(st)} · ${esc(targetMeta.label)}</span>
                              <span class="timeline-ts">${formatTime(task.updated_at || task.created_at)}</span>
                            </div>
                            <div class="meta-mono">${esc(task.project || "—")} (${esc(task.mode || "workspace_write")})</div>
                            <div>${esc(task.summary || task.prompt_preview || "—")}</div>
                          </li>
                        `;
                      })
                      .join("")}
                  </ul>`
                : `<p class="empty-note">최근 로컬 지시 작업이 없습니다.</p>`
            }
          </section>`
        : ""
    }

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>최근 활동 타임라인</span>
        <span class="xray-count">${history.length}</span>
      </h3>
      ${
        history.length > 0
          ? `<ul class="timeline-list">
              ${history
                .map(
                  (item) => `
                  <li class="timeline-item">
                    <div class="timeline-item-head">
                      <span class="state-badge state-${esc(item.state || "idle")}">${esc(item.state || "idle")}${item.tool ? ` · ${esc(item.tool)}` : ""}</span>
                      <span class="timeline-ts">${formatTime(item.ts)}</span>
                    </div>
                    <div>${esc(item.summary || "—")}</div>
                  </li>
                `
                )
                .join("")}
            </ul>`
          : `<p class="empty-note">기록된 활동 타임라인이 없습니다.</p>`
      }
    </section>
  `;
}

function renderHubView(hub, state) {
  const meta = HUB_META[hub.id] || {
    id: hub.id,
    name: hub.name || hub.id,
    kind: hub.kind || "mcp",
    kicker: "Infrastructure Hub",
    description: "",
  };
  const projects = state.topology?.projects || [];
  const items = hub.items || [];

  const fieldMap = {
    mcp: "mcps",
    skills: "skills",
    auth: "auth",
  };
  const projField = fieldMap[meta.kind] || "mcps";

  const callingSessions = (state.sessions || []).filter((s) => s.active_hub === hub.id);

  const floorId = getRoomFloor(hub.id, state.topology, state.layout);
  const floorShort = FLOOR_META[floorId]?.short || floorId;

  return `
    <div class="inspector-header">
      <div class="inspector-title-wrap">
        <div class="inspector-kicker">
          <span>${esc(meta.kicker)}</span>
          <span class="inspector-tier-badge">${esc(floorShort)}</span>
        </div>
        <h2 class="inspector-title">${esc(hub.name || meta.name)}</h2>
        ${meta.description ? `<p class="inspector-desc">${esc(meta.description)}</p>` : ""}
      </div>
      <div class="inspector-actions">
        <button type="button" class="icon-btn" data-clear-selection="1">전체 요약</button>
      </div>
    </div>

    ${
      callingSessions.length > 0
        ? `<section class="xray-section">
            <h3 class="xray-section-title">
              <span>현재 호출 중인 에이전트</span>
              <span class="xray-count">${callingSessions.length}</span>
            </h3>
            <div class="xray-list">${callingSessions.map(renderSessionCard).join("")}</div>
          </section>`
        : ""
    }

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>보유 항목 &amp; 연결 프로젝트</span>
        <span class="xray-count">${items.length}</span>
      </h3>
      ${
        items.length > 0
          ? `<div class="xray-list">
              ${items
                .map((itemName) => {
                  const usingProjects = projects.filter((p) => (p[projField] || []).includes(itemName));
                  return `
                    <div class="hub-item-card">
                      <div class="hub-item-head">
                        <span>${esc(itemName)}</span>
                        <span class="xray-count">${usingProjects.length}개 프로젝트</span>
                      </div>
                      ${
                        usingProjects.length > 0
                          ? `<div class="chip-list">
                              ${usingProjects
                                .map(
                                  (p) =>
                                    `<button type="button" class="chip chip-btn" data-select-project="${esc(p.id)}" ${
                                      meta.kind === "mcp"
                                        ? `data-hub-filter-kind="mcp" data-hub-filter-val="${esc(itemName)}"`
                                        : meta.kind === "skills"
                                        ? `data-hub-filter-kind="skill" data-hub-filter-val="${esc(itemName)}"`
                                        : ""
                                    }>${esc(p.name || p.id)}</button>`
                                )
                                .join("")}
                            </div>`
                          : `<p class="empty-note">현재 연결된 프로젝트가 없습니다.</p>`
                      }
                    </div>
                  `;
                })
                .join("")}
            </div>`
          : `<p class="empty-note">등록된 항목이 없습니다.</p>`
      }
    </section>
  `;
}

function renderProjectView(project, state) {
  const sessions = (state.sessions || []).filter((s) => s.project === project.id);
  const relations = (state.topology?.relations || []).filter(
    (r) => r.from === project.id || r.to === project.id
  );
  const activeMcpFilter = state.filters?.mcp || "";
  const activeSkillFilter = state.filters?.skill || "";

  const mcps = project.mcps || [];
  const auths = project.auth || [];
  const skills = project.skills || [];
  const apis = project.apis || [];
  const routines = project.routines || [];
  const sizeTier = inferProjectSizeTier(project);
  const zoneId = inferProjectZone(project);
  const zoneLabel = ZONE_META[zoneId]?.short || ZONE_META[zoneId]?.label || zoneId;
  const floorId = getRoomFloor(project.id, state.topology, state.layout);
  const floorShort = FLOOR_META[floorId]?.short || floorId;

  return `
    <div class="inspector-header">
      <div class="inspector-title-wrap">
        <div class="inspector-kicker">
          <span>Project ${project.has_git ? "· Git" : ""} ${project.theme ? `· ${esc(project.theme)}` : ""}</span>
          <span class="inspector-tier-badge">${esc(floorShort)} · Lv.${sizeTier} · ${esc(zoneLabel)}</span>
        </div>
        <h2 class="inspector-title">${esc(project.name || project.id)}</h2>
        ${project.description ? `<p class="inspector-desc">${esc(project.description)}</p>` : ""}
      </div>
      <div class="inspector-actions">
        <button type="button" class="icon-btn" data-clear-selection="1">전체 요약</button>
      </div>
    </div>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>① 현재 활성 에이전트</span>
        <span class="xray-count">${sessions.length}</span>
      </h3>
      ${
        sessions.length > 0
          ? `<div class="xray-list">${sessions.map(renderSessionCard).join("")}</div>`
          : `<p class="empty-note">현재 이 방에서 작업 중인 에이전트가 없습니다.</p>`
      }
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>② MCP</span>
        <span class="xray-count">${mcps.length}</span>
      </h3>
      ${
        mcps.length > 0
          ? `<div class="chip-list">
              ${mcps
                .map(
                  (m) =>
                    `<button type="button" class="chip chip-btn ${activeMcpFilter === m ? "is-selected" : ""}" data-toggle-mcp="${esc(m)}">${esc(m)}</button>`
                )
                .join("")}
            </div>`
          : `<p class="empty-note">연결된 MCP가 없습니다.</p>`
      }
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>③ 인증 방식</span>
        <span class="xray-count">${auths.length}</span>
      </h3>
      ${
        auths.length > 0
          ? `<ul class="xray-list">${auths.map((a) => `<li class="xray-list-item">${esc(a)}</li>`).join("")}</ul>`
          : `<p class="empty-note">등록된 인증 메타데이터가 없습니다.</p>`
      }
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>④ 주요 스킬</span>
        <span class="xray-count">${skills.length}</span>
      </h3>
      ${
        skills.length > 0
          ? `<div class="chip-list">
              ${skills
                .map(
                  (sk) =>
                    `<button type="button" class="chip chip-btn ${activeSkillFilter === sk ? "is-selected" : ""}" data-toggle-skill="${esc(sk)}">${esc(sk)}</button>`
                )
                .join("")}
            </div>`
          : `<p class="empty-note">연결된 주요 스킬이 없습니다.</p>`
      }
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>⑤ 외부 API</span>
        <span class="xray-count">${apis.length}</span>
      </h3>
      ${
        apis.length > 0
          ? `<ul class="xray-list">${apis.map((api) => `<li class="xray-list-item">${esc(api)}</li>`).join("")}</ul>`
          : `<p class="empty-note">연결된 외부 API가 없습니다.</p>`
      }
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>⑥ 자동화 루틴</span>
        <span class="xray-count">${routines.length}</span>
      </h3>
      ${
        routines.length > 0
          ? `<ul class="xray-list">${routines.map((rt) => `<li class="xray-list-item">${esc(rt)}</li>`).join("")}</ul>`
          : `<p class="empty-note">등록된 자동화 루틴이 없습니다.</p>`
      }
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>⑦ 연관 프로젝트</span>
        <span class="xray-count">${relations.length}</span>
      </h3>
      ${
        relations.length > 0
          ? `<div class="xray-list">
              ${relations
                .map((rel) => {
                  const isOutgoing = rel.from === project.id;
                  const targetId = isOutgoing ? rel.to : rel.from;
                  const dirLabel = isOutgoing ? `→ ${targetId}` : `← ${targetId}`;
                  return `
                    <button type="button" class="relation-btn" data-select-project="${esc(targetId)}">
                      <div class="relation-head">
                        <span>${esc(dirLabel)}</span>
                        <span class="relation-type">${esc(rel.type || "data-flow")}</span>
                      </div>
                      <span class="relation-label">${esc(rel.label || "")}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>`
          : `<p class="empty-note">연관된 프로젝트가 없습니다.</p>`
      }
    </section>
  `;
}

function renderLoungeView(state) {
  const projectIds = new Set((state.topology?.projects || []).map((p) => p.id));
  const loungeSessions = (state.sessions || []).filter((s) => !projectIds.has(s.project));
  const activeAgents = new Set((state.sessions || []).map((s) => s.agent));
  const idleAgents = AGENT_TYPES.filter((a) => !activeAgents.has(a));

  return `
    <div class="inspector-header">
      <div class="inspector-title-wrap">
        <div class="inspector-kicker">Waiting Room</div>
        <h2 class="inspector-title">Lounge (General)</h2>
        <p class="inspector-desc">활성 세션이 없는 대표 에이전트와 프로젝트 미분류 세션이 머무는 공간입니다.</p>
      </div>
      <div class="inspector-actions">
        <button type="button" class="icon-btn" data-clear-selection="1">전체 요약</button>
      </div>
    </div>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>라운지 활성 세션</span>
        <span class="xray-count">${loungeSessions.length}</span>
      </h3>
      ${
        loungeSessions.length > 0
          ? `<div class="xray-list">${loungeSessions.map(renderSessionCard).join("")}</div>`
          : `<p class="empty-note">프로젝트 미분류 활성 세션이 없습니다.</p>`
      }
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>대기 중인 대표 에이전트</span>
        <span class="xray-count">${idleAgents.length}</span>
      </h3>
      ${
        idleAgents.length > 0
          ? `<div class="chip-list">
              ${idleAgents
                .map((a) => {
                  const meta = AGENT_META[a];
                  return `<span class="chip"><span class="agent-pill-dot" style="background:${meta.color}"></span>${esc(meta.label)} (${a === "muse" ? "standby" : "idle"})</span>`;
                })
                .join("")}
            </div>`
          : `<p class="empty-note">모든 에이전트 타입이 프로젝트 방에서 작업 중입니다.</p>`
      }
    </section>
  `;
}

function renderEcosystemSummary(state) {
  const projects = state.topology?.projects || [];
  const mcps = state.topology?.mcps || [];
  const relations = state.topology?.relations || [];
  const hubs = state.topology?.hubs || [];
  const sessions = state.sessions || [];
  const activeMcpFilter = state.filters?.mcp || "";

  return `
    <div class="inspector-header">
      <div class="inspector-title-wrap">
        <div class="inspector-kicker">Agent Village</div>
        <h2 class="inspector-title">Ecosystem Overview</h2>
        <p class="inspector-desc">허브 방, 프로젝트 방, 또는 캐릭터를 클릭해 상세 정보를 확인하세요.</p>
      </div>
    </div>

    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-value">${projects.length}</div>
        <div class="stat-label">프로젝트 방</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${sessions.length}</div>
        <div class="stat-label">활성 세션</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${mcps.length}</div>
        <div class="stat-label">전역 MCP</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${relations.length}</div>
        <div class="stat-label">프로젝트 연관선</div>
      </div>
    </div>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>공용 인프라 허브 존</span>
        <span class="xray-count">${hubs.length}</span>
      </h3>
      <div class="chip-list">
        ${hubs
          .map(
            (h) =>
              `<button type="button" class="chip chip-btn" data-select-project="${esc(h.id)}">${esc(h.name)} (${(h.items || []).length})</button>`
          )
          .join("")}
      </div>
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>전역 MCP 빠른 필터</span>
        <span class="xray-count">${mcps.length}</span>
      </h3>
      ${
        mcps.length > 0
          ? `<div class="chip-list">
              ${mcps
                .map((m) => {
                  const name = typeof m === "string" ? m : m.name;
                  return `<button type="button" class="chip chip-btn ${activeMcpFilter === name ? "is-selected" : ""}" data-toggle-mcp="${esc(name)}">${esc(name)}</button>`;
                })
                .join("")}
            </div>`
          : `<p class="empty-note">감지된 전역 MCP가 없습니다.</p>`
      }
    </section>

    <section class="xray-section">
      <h3 class="xray-section-title">
        <span>현재 활성 세션</span>
        <span class="xray-count">${sessions.length}</span>
      </h3>
      ${
        sessions.length > 0
          ? `<div class="xray-list">${sessions.map(renderSessionCard).join("")}</div>`
          : `<p class="empty-note">현재 활성화된 로컬 세션이 없습니다.</p>`
      }
    </section>
  `;
}

export function mountInspector(panelEl, store) {
  const editorPanel = createEditorPanel(panelEl, store);

  function render(state) {
    if (state.editMode) {
      editorPanel.render(state);
      return;
    }

    if (state.selectedSessionId) {
      const session = (state.sessions || []).find((s) => s.session_id === state.selectedSessionId);
      if (session) {
        panelEl.innerHTML = renderSessionView(session, state);
        return;
      }
    }

    if (state.selectedProjectId) {
      if (state.selectedProjectId === "Lounge") {
        panelEl.innerHTML = renderLoungeView(state);
        return;
      }
      if (state.selectedProjectId.startsWith("hub:")) {
        const hub = (state.topology?.hubs || []).find((h) => h.id === state.selectedProjectId);
        if (hub) {
          panelEl.innerHTML = renderHubView(hub, state);
          return;
        }
      }
      const project = (state.topology?.projects || []).find((p) => p.id === state.selectedProjectId);
      if (project) {
        panelEl.innerHTML = renderProjectView(project, state);
        return;
      }
    }

    panelEl.innerHTML = renderEcosystemSummary(state);
  }

  async function handleOpenAgent(btn) {
    const agent = btn.dataset.openAgent;
    const project = btn.dataset.openProject || "";
    if (!agent || btn.disabled) return;
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "여는 중…";
    try {
      const res = await fetch("/api/open-agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent, project }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        btn.textContent = data.action === "focused" ? "전환됨 ✓" : "실행됨 ✓";
      } else {
        btn.textContent = "실패";
        if (data.error) btn.title = data.error;
      }
    } catch {
      btn.textContent = "실패";
    }
    setTimeout(() => {
      if (btn.isConnected) {
        btn.textContent = origText;
        btn.disabled = false;
      }
    }, 1600);
  }

  function onClick(ev) {
    if (store.getState().editMode) return;
    const target = ev.target.closest("button");
    if (!target || !panelEl.contains(target)) return;

    if (target.dataset.openAgent) {
      handleOpenAgent(target);
      return;
    }
    if (target.dataset.clearSelection) {
      store.clearSelection();
      return;
    }
    if (target.dataset.selectSession) {
      store.selectSession(target.dataset.selectSession);
      return;
    }
    if (target.dataset.selectProject) {
      if (target.dataset.hubFilterKind && target.dataset.hubFilterVal) {
        store.setFilter(target.dataset.hubFilterKind, target.dataset.hubFilterVal);
      }
      store.selectProject(target.dataset.selectProject);
      return;
    }
    if (target.dataset.toggleMcp) {
      const val = target.dataset.toggleMcp;
      const current = store.getState().filters.mcp;
      store.setFilter("mcp", current === val ? "" : val);
      return;
    }
    if (target.dataset.toggleSkill) {
      const val = target.dataset.toggleSkill;
      const current = store.getState().filters.skill;
      store.setFilter("skill", current === val ? "" : val);
    }
  }

  panelEl.addEventListener("click", onClick);
  const unsubscribe = store.subscribe(render);
  render(store.getState());

  return {
    destroy() {
      unsubscribe();
      panelEl.removeEventListener("click", onClick);
      editorPanel.destroy();
    },
  };
}
