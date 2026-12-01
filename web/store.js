import {
  DEFAULT_ROOM_LAYOUT,
  GRID_COLS,
  GRID_ROWS,
  PROP_CATALOG,
  arrangeFloorGrid,
  getEffectiveRoomFloor,
  resolveAllRooms,
  resolveRoomProps,
} from "./default-layout.js";

export const AGENT_TYPES = ["claude", "codex", "antigravity", "muse"];

export const AGENT_META = {
  claude: { label: "Claude", color: "#D97757", short: "C" },
  codex: { label: "Codex", color: "#10A37F", short: "X" },
  antigravity: { label: "AGY", color: "#3B82F6", short: "A" },
  muse: { label: "Muse", color: "#8B5CF6", short: "M" },
};

export const HUB_META = {
  "hub:mcp": {
    id: "hub:mcp",
    name: "MCP 서버실",
    kind: "mcp",
    kicker: "Infrastructure Hub · MCP",
    description: "전역 공용 MCP 서버 9종과 프로젝트별 MCP 연결 상태를 관제합니다.",
  },
  "hub:skills": {
    id: "hub:skills",
    name: "스킬 도서관",
    kind: "skills",
    kicker: "Infrastructure Hub · Skills",
    description: "에이전트 워크플로우와 도메인별 재사용 스킬 아카이브입니다.",
  },
  "hub:auth": {
    id: "hub:auth",
    name: "인증 금고",
    kind: "auth",
    kicker: "Infrastructure Hub · Auth",
    description: "Bitwarden·Keyring·Cloudflare Secrets 등 프로젝트 인증 경계를 관리합니다.",
  },
};

export const FLOOR_ORDER = ["3F", "2F", "1F", "B1", "ALL"];

export const FLOOR_META = {
  B1: {
    id: "B1",
    short: "B1 기반",
    label: "B1 기반·설비층",
    desc: "공용 허브 3실(인증·MCP·스킬) · 윤활유·설비 프로젝트 3실",
  },
  "1F": {
    id: "1F",
    short: "1F 메인",
    label: "1F 메인·스튜디오층",
    desc: "현관 GATE · 중앙 거실 · 지식 코어 · 스튜디오",
  },
  "2F": {
    id: "2F",
    short: "2F 별채",
    label: "2F 독립·별채층",
    desc: "독립 프로젝트 3실 · 옥상 테라스 정원",
  },
  "3F": {
    id: "3F",
    short: "3F 로컬",
    label: "3F 로컬 전용층",
    desc: "PC마다 다른 프로젝트(집 전용·회사 전용). 이 PC에 폴더가 없으면 반투명",
  },
  ALL: {
    id: "ALL",
    short: "전체",
    label: "전체 보기",
    desc: "전체 1장 조감도 레이아웃",
  },
};

export const DEFAULT_FLOOR_ASSIGNMENTS = {
  // B1: 공용 허브 3실 + 설비 프로젝트 3실
  "hub:auth": "B1",
  "hub:mcp": "B1",
  "hub:skills": "B1",
  "mcp-making": "B1",
  Settings: "B1",
  Automation: "B1",

  // 1F: 현관 + 중앙 거실 + 지식 코어 3실 + 스튜디오 3실
  Entrance: "1F",
  Lounge: "1F",
  "personal-wiki": "1F",
  "knowledge-inbox": "1F",
  "personal-notes": "1F",
  "Agent visualization": "1F",
  "sovits-control-bridge": "1F",
  "streamdeck-setup": "1F",

  // 2F: 독립 프로젝트 3실
  "household-double-entry-app": "2F",
  Korean: "2F",
  Travel: "2F",
};

export function getRoomFloor(roomId, topology = null, layout = null) {
  return getEffectiveRoomFloor(roomId, topology, layout);
}

export const ZONE_META = {
  knowledge_core: {
    id: "knowledge_core",
    label: "지식 코어 · 안방/서재",
    short: "지식 코어",
    desc: "개인 지식 · 브리핑 · 메모 스위트",
  },
  utility: {
    id: "utility",
    label: "윤활유 · 설비실",
    short: "설비실",
    desc: "MCP 제작 · PC 설정 · 자동화 인프라",
  },
  studio: {
    id: "studio",
    label: "스튜디오 · 작업실",
    short: "스튜디오",
    desc: "시각화 · 음성 브리지 · 컨트롤 덱",
  },
  standalone: {
    id: "standalone",
    label: "독립 별채 · 개별 방",
    short: "독립 별채",
    desc: "가계부 · 한글화 · 여행 개별 공간",
  },
};

export const PROJECT_SIZE_TIER_DEFAULTS = {
  "personal-wiki": 5,
  "knowledge-inbox": 5,
  "Agent visualization": 5,
  "sovits-control-bridge": 4,
  "household-double-entry-app": 4,
  Settings: 3,
  Automation: 3,
  "mcp-making": 3,
  "streamdeck-setup": 3,
  "personal-notes": 2,
  Korean: 2,
  Travel: 1,
};

export const PROJECT_ZONE_DEFAULTS = {
  "personal-wiki": "knowledge_core",
  "knowledge-inbox": "knowledge_core",
  "personal-notes": "knowledge_core",
  "mcp-making": "utility",
  Settings: "utility",
  Automation: "utility",
  "Agent visualization": "studio",
  "sovits-control-bridge": "studio",
  "streamdeck-setup": "studio",
  "household-double-entry-app": "standalone",
  Korean: "standalone",
  Travel: "standalone",
};

export function inferProjectSizeTier(project) {
  const rawTier = Number(project?.size_tier);
  if (Number.isInteger(rawTier) && rawTier >= 1 && rawTier <= 5) {
    return rawTier;
  }
  const id = project?.id || project?.name || "";
  if (PROJECT_SIZE_TIER_DEFAULTS[id]) {
    return PROJECT_SIZE_TIER_DEFAULTS[id];
  }
  const score =
    (project?.mcps?.length || 0) * 2 +
    (project?.routines?.length || 0) * 2 +
    (project?.skills?.length || 0) +
    (project?.apis?.length || 0);
  if (score >= 9) return 5;
  if (score >= 6) return 4;
  if (score >= 4) return 3;
  if (score >= 2) return 2;
  return 1;
}

export function inferProjectZone(project) {
  if (
    project?.zone &&
    ["knowledge_core", "utility", "studio", "standalone"].includes(project.zone)
  ) {
    return project.zone;
  }
  const id = project?.id || project?.name || "";
  if (PROJECT_ZONE_DEFAULTS[id]) {
    return PROJECT_ZONE_DEFAULTS[id];
  }
  const theme = inferProjectTheme(project);
  if (theme === "audio" || theme === "hardware" || theme === "web") return "studio";
  if (theme === "infra") return "utility";
  if (theme === "knowledge") return "knowledge_core";
  return "standalone";
}

export function inferProjectTheme(project) {
  if (project?.theme && ["web", "infra", "audio", "hardware", "knowledge"].includes(project.theme)) {
    return project.theme;
  }
  const text = [
    project?.id || "",
    project?.name || "",
    project?.description || "",
    ...(project?.mcps || []),
    ...(project?.skills || []),
  ]
    .join(" ")
    .toLowerCase();

  if (text.includes("sovits") || text.includes("audio") || text.includes("voice")) return "audio";
  if (text.includes("streamdeck") || text.includes("hardware") || text.includes("dial")) return "hardware";
  if (
    text.includes("notes") ||
    text.includes("wiki") ||
    text.includes("travel") ||
    text.includes("korean") ||
    text.includes("obsidian") ||
    text.includes("knowledge")
  ) {
    return "knowledge";
  }
  if (
    text.includes("mcp-making") ||
    text.includes("automation") ||
    text.includes("settings") ||
    text.includes("infra") ||
    text.includes("worker")
  ) {
    return "infra";
  }
  return "web";
}

function buildFallbackHubsAndLinks(projects, globalMcps) {
  const mcpSet = new Set();
  const skillSet = new Set();
  const authSet = new Set();

  for (const m of globalMcps || []) {
    const name = typeof m === "string" ? m : m?.name;
    if (name) mcpSet.add(name);
  }

  const hubLinks = [];
  for (const p of projects) {
    const pMcps = (p.mcps || []).filter(Boolean);
    const pSkills = (p.skills || []).filter(Boolean);
    const pAuths = (p.auth || []).filter(Boolean);

    pMcps.forEach((m) => mcpSet.add(m));
    pSkills.forEach((s) => skillSet.add(s));
    pAuths.forEach((a) => authSet.add(a));

    if (pMcps.length > 0) {
      hubLinks.push({ from: p.id, to: "hub:mcp", kind: "mcp", items: pMcps, count: pMcps.length });
    }
    if (pSkills.length > 0) {
      hubLinks.push({ from: p.id, to: "hub:skills", kind: "skills", items: pSkills, count: pSkills.length });
    }
    if (pAuths.length > 0) {
      hubLinks.push({ from: p.id, to: "hub:auth", kind: "auth", items: pAuths, count: pAuths.length });
    }
  }

  const hubs = [
    {
      id: "hub:mcp",
      name: HUB_META["hub:mcp"].name,
      kind: "mcp",
      items: Array.from(mcpSet).sort((a, b) => a.localeCompare(b, "ko")),
    },
    {
      id: "hub:skills",
      name: HUB_META["hub:skills"].name,
      kind: "skills",
      items: Array.from(skillSet).sort((a, b) => a.localeCompare(b, "ko")),
    },
    {
      id: "hub:auth",
      name: HUB_META["hub:auth"].name,
      kind: "auth",
      items: Array.from(authSet).sort((a, b) => a.localeCompare(b, "ko")),
    },
  ];

  // Shared MCP/Auth links between projects (limit noise to meaningful pairs)
  const sharedLinks = [];
  for (let i = 0; i < projects.length; i += 1) {
    for (let j = i + 1; j < projects.length; j += 1) {
      const a = projects[i];
      const b = projects[j];
      const sharedMcps = (a.mcps || []).filter((m) => (b.mcps || []).includes(m));
      if (sharedMcps.length > 0) {
        sharedLinks.push({
          from: a.id,
          to: b.id,
          type: "shared-mcp",
          items: sharedMcps,
          label: `공용 MCP: ${sharedMcps.join(", ")}`,
        });
      }
    }
  }

  return { hubs, hubLinks, sharedLinks };
}

export function normalizeTopology(raw) {
  const base = raw || {};
  const projects = (base.projects || []).map((p) => ({
    ...p,
    theme: inferProjectTheme(p),
    size_tier: inferProjectSizeTier(p),
    zone: inferProjectZone(p),
  }));
  const mcps = base.mcps || [];
  const relations = base.relations || [];
  const fallback = buildFallbackHubsAndLinks(projects, mcps);

  const rawHubs = Array.isArray(base.hubs) && base.hubs.length > 0 ? base.hubs : fallback.hubs;
  const hubsById = new Map(rawHubs.map((h) => [h.id, h]));
  for (const fb of fallback.hubs) {
    if (!hubsById.has(fb.id)) {
      hubsById.set(fb.id, fb);
    }
  }
  const orderedHubIds = ["hub:mcp", "hub:skills", "hub:auth"];
  const hubs = orderedHubIds.map((id) => {
    const h = hubsById.get(id);
    return {
      ...h,
      name: h.name || HUB_META[id].name,
      kind: h.kind || HUB_META[id].kind,
      items: Array.isArray(h.items) ? h.items : [],
    };
  });

  const hub_links =
    Array.isArray(base.hub_links) && base.hub_links.length > 0 ? base.hub_links : fallback.hubLinks;
  const shared_links =
    Array.isArray(base.shared_links) && base.shared_links.length > 0 ? base.shared_links : fallback.sharedLinks;

  return {
    generated_at: base.generated_at || null,
    workspace_root: base.workspace_root || "",
    mcps,
    projects,
    relations,
    hubs,
    hub_links,
    shared_links,
  };
}

const DEMO_TOPOLOGY = normalizeTopology({
  generated_at: "2026-11-26T09:00:00Z",
  workspace_root: "AgentWorkspace",
  mcps: [
    { name: "qmd", scope: "shared" },
    { name: "chrome-devtools", scope: "shared" },
    { name: "playwright", scope: "shared" },
    { name: "context7", scope: "shared" },
    { name: "sequential-thinking", scope: "shared" },
    { name: "github", scope: "shared" },
    { name: "cloudflare", scope: "shared" },
    { name: "obsidian", scope: "shared" },
    { name: "telegram", scope: "shared" },
  ],
  projects: [
    {
      id: "Agent visualization",
      name: "Agent visualization",
      theme: "web",
      has_git: true,
      description: "에이전트 4종(Claude·Codex·AGY·Muse) 실시간 작업 및 프로젝트·MCP·스킬·루틴 X-Ray 시각화",
      mcps: ["playwright", "chrome-devtools"],
      skills: ["frontend-design", "antislop", "codex-delegate"],
      auth: ["Localhost 127.0.0.1 (인증 없음)", "Meta Account (muse.ai 원격 상태 옵션)"],
      apis: ["Local SSE /api/events", "Muse Remote Status GET (옵션)"],
      routines: ["로컬 JSONL 증분 워처 (1.5s)", "Muse 원격 폴러 (10s)"],
    },
    {
      id: "knowledge-inbox",
      name: "knowledge-inbox",
      theme: "web",
      has_git: true,
      description: "텔레그램 스크랩·AI 업데이트·GitHub 주간 트렌딩 정적 웹 리더 + 브리핑 저장소",
      mcps: ["qmd", "chrome-devtools"],
      skills: ["modern-web-guidance", "last30days"],
      auth: ["Cloudflare Zero Trust Access (Email OTP)", "GitHub gh keyring"],
      apis: ["GitHub REST API", "Cloudflare D1"],
      routines: ["Cloudflare Pages + D1", "GitHub Actions: deploy-reader.yml", "GitHub Actions: weekly-trending.yml"],
    },
    {
      id: "personal-wiki",
      name: "personal-wiki",
      theme: "knowledge",
      has_git: true,
      description: "개인 세컨 브레인 대시보드(일정·건강·날씨·메일·브리핑) + telegram-curator Worker",
      mcps: ["telegram", "cloudflare", "qmd"],
      skills: ["daily-briefing", "cloudflare-workers"],
      auth: ["Bitwarden: Telegram API - AgentWorkspace", "Bitwarden: Daily MCP - AgentWorkspace", "Cloudflare Workers Secrets"],
      apis: ["Telegram Bot API", "KMA Weather API", "Google Tasks / Gmail", "Naver Mail IMAP"],
      routines: ["Cloudflare Workers (telegram-curator)", "Cloudflare D1 + KV", "Claude 일일 브리핑 루틴"],
    },
    {
      id: "personal-notes",
      name: "personal-notes",
      theme: "knowledge",
      has_git: true,
      description: "일반 메모·템플릿·제품 비교·생활 계산 기본 보관함 (Obsidian Markdown)",
      mcps: ["obsidian", "qmd"],
      skills: ["knowledge-capture"],
      auth: ["GitHub Private Repo (gh keyring)"],
      apis: [],
      routines: ["Windows Task Scheduler: vault-sync (15m)", "Obsidian Git auto-pull (10m)"],
    },
    {
      id: "Automation",
      name: "Automation",
      theme: "infra",
      has_git: true,
      description: "개인 자동화 스크립트(텔레그램 스캔 등) 및 운영 기록 관리",
      mcps: ["telegram"],
      skills: ["python-automation"],
      auth: ["Bitwarden: Telegram API - AgentWorkspace (scripts/bitwarden-vault)"],
      apis: ["Telegram Client/Bot API"],
      routines: ["Python 온디맨드 자동화 스크립트"],
    },
    {
      id: "Settings",
      name: "Settings",
      theme: "infra",
      has_git: true,
      description: "PC 폴더·프로젝트 표준 구조, 링크 점검, Obsidian 공유 목차 및 멀티 PC 동기화 관리",
      mcps: ["github"],
      skills: ["workspace-hygiene"],
      auth: ["GitHub Private Repo (gh keyring)", "Bitwarden CLI"],
      apis: [],
      routines: ["Windows Task Scheduler: vault-sync (15m)", "Linux systemd timer: vault-sync (15m)"],
    },
    {
      id: "mcp-making",
      name: "mcp-making",
      theme: "infra",
      has_git: true,
      description: "커스텀 MCP 서버·스킬 제작 설계·검증·운영 사례 저장소",
      mcps: ["cloudflare", "context7"],
      skills: ["mcp-builder"],
      auth: ["OAuth 2.0 / Cloudflare Workers Secrets"],
      apis: ["MCP JSON-RPC / Streamable HTTP"],
      routines: ["원격 MCP 배포 및 스모크 검증"],
    },
    {
      id: "Korean",
      name: "Korean",
      theme: "knowledge",
      has_git: true,
      description: "Antigravity 데스크톱 앱 한글화 번역 사전 및 패치 도구",
      mcps: [],
      skills: ["i18n-patch"],
      auth: ["GitHub Private Repo (gh keyring)"],
      apis: [],
      routines: ["앱 업데이트 후 수동 한글 패치 적용"],
    },
    {
      id: "sovits-control-bridge",
      name: "sovits-control-bridge",
      theme: "audio",
      has_git: true,
      description: "에이전트 텍스트 출력 → GPT-SoVITS 음성 브리지 및 도로롱 데스크톱 펫",
      mcps: ["chrome-devtools"],
      skills: ["audio-bridge"],
      auth: ["Localhost 127.0.0.1:18088"],
      apis: ["GPT-SoVITS Local HTTP API"],
      routines: ["agent_voice_watcher.py (Claude·Codex·AGY 통합 감시)", "sovits-tray.pyw 상주 트레이"],
    },
    {
      id: "household-double-entry-app",
      name: "household-double-entry-app",
      theme: "web",
      has_git: true,
      description: "복식부기 개인 가계부 웹 앱",
      mcps: ["playwright"],
      skills: ["test-driven-development"],
      auth: ["로컬 장부 데이터 (GitHub Private)"],
      apis: ["시장 시세 프록시 (옵션)"],
      routines: ["Playwright UI/터치 회귀 테스트"],
    },
    {
      id: "streamdeck-setup",
      name: "streamdeck-setup",
      theme: "hardware",
      has_git: true,
      description: "Stream Deck 에이전트 모델·강도 다이얼 및 사용량 플러그인 관리",
      mcps: [],
      skills: ["streamdeck-plugin"],
      auth: ["로컬 Stream Deck 플러그인"],
      apis: ["Windows UIA / Stream Deck WebSocket"],
      routines: ["Antigravity 일일 릴리스·모델 대조 점검 (sidecar)"],
    },
    {
      id: "Travel",
      name: "Travel",
      theme: "knowledge",
      has_git: true,
      description: "여행 일정·숙소·맛집 리서치 및 기록 저장소",
      mcps: ["obsidian"],
      skills: ["travel-research"],
      auth: ["GitHub Private Repo (gh keyring)"],
      apis: [],
      routines: ["Obsidian 볼트 동기화 (15m)"],
    },
  ],
  relations: [
    { from: "personal-wiki", to: "knowledge-inbox", label: "Telegram 승인 스크랩 커밋", type: "data-flow" },
    { from: "sovits-control-bridge", to: "Agent visualization", label: "도로롱 HQ 시트 · JSONL 파서 패턴", type: "shared-infra" },
    { from: "knowledge-inbox", to: "Agent visualization", label: "WORKSPACE-INVENTORY.md 인벤토리", type: "data-flow" },
    { from: "Settings", to: "personal-notes", label: "공유-저장소.md 색인 및 링크 표준", type: "shared-infra" },
    { from: "mcp-making", to: "personal-wiki", label: "Cloudflare Workers 원격 MCP 패턴", type: "shared-infra" },
    { from: "streamdeck-setup", to: "knowledge-inbox", label: "일일 에이전트 릴리스 정보 공유", type: "data-flow" },
    { from: "Automation", to: "personal-notes", label: "자동 스캔·정리 기록 보관", type: "data-flow" },
  ],
});

function createDemoState() {
  const now = Date.now();
  const iso = (offsetSec) => new Date(now - offsetSec * 1000).toISOString();

  const sessions = [
    {
      session_id: "antigravity:demo-1",
      agent: "antigravity",
      state: "building",
      project: "Agent visualization",
      active_hub: "hub:mcp",
      tool: "playwright",
      summary: "v2 2.5D 오피스 캔버스 & 포트 배선 실화면 검증 중",
      updated_at: iso(5),
      history: [
        { ts: iso(90), state: "thinking", tool: "", summary: "v2 프런트엔드 설계와 포트 라우팅 경로 계산" },
        { ts: iso(35), state: "building", tool: "write_file", summary: "2.5D 픽셀 오피스 + 허브 존 캔버스 구현" },
        { ts: iso(5), state: "building", tool: "playwright", summary: "v2 2.5D 오피스 캔버스 & 포트 배선 실화면 검증 중" },
      ],
    },
    {
      session_id: "codex:demo-1",
      agent: "codex",
      state: "building",
      project: "Agent visualization",
      active_hub: "",
      tool: "apply_patch",
      summary: "백엔드 v2 허브/협업 링크 스키마 & SSE 엔드포인트 테스트 중",
      updated_at: iso(11),
      history: [
        { ts: iso(95), state: "thinking", tool: "", summary: "hub_links · agent_links 계약 스키마 대조" },
        { ts: iso(40), state: "building", tool: "write_file", summary: "tests/test_server.py SSE v2 스냅샷 테스트 작성" },
        { ts: iso(11), state: "building", tool: "apply_patch", summary: "백엔드 v2 허브/협업 링크 스키마 & SSE 엔드포인트 테스트 중" },
      ],
    },
    {
      session_id: "claude:demo-1",
      agent: "claude",
      state: "thinking",
      project: "personal-wiki",
      active_hub: "hub:skills",
      tool: "qmd",
      summary: "아침 브리핑 요약 및 v2 아키텍처 교차 리뷰 검토 중",
      updated_at: iso(18),
      history: [
        { ts: iso(150), state: "building", tool: "telegram", summary: "telegram-curator 최근 승인 스크랩 4건 조회" },
        { ts: iso(18), state: "thinking", tool: "qmd", summary: "아침 브리핑 요약 및 v2 아키텍처 교차 리뷰 검토 중" },
      ],
    },
    {
      session_id: "codex:demo-2",
      agent: "codex",
      state: "thinking",
      project: "knowledge-inbox",
      active_hub: "",
      tool: "rg",
      summary: "주간 GitHub 트렌딩 워크플로우 캐시 키 점검 중",
      updated_at: iso(28),
      history: [
        { ts: iso(120), state: "building", tool: "read_file", summary: ".github/workflows/weekly-trending.yml 확인" },
        { ts: iso(28), state: "thinking", tool: "rg", summary: "주간 GitHub 트렌딩 워크플로우 캐시 키 점검 중" },
      ],
    },
    {
      session_id: "antigravity:demo-2",
      agent: "antigravity",
      state: "building",
      project: "sovits-control-bridge",
      active_hub: "",
      tool: "edit_file",
      summary: "도로롱 HQ 스프라이트 상태 매핑 및 오디오 큐 디바운스 조정",
      updated_at: iso(8),
      history: [
        { ts: iso(80), state: "thinking", tool: "", summary: "agent_voice_watcher.py 미러링 지연 원인 분석" },
        { ts: iso(8), state: "building", tool: "edit_file", summary: "도로롱 HQ 스프라이트 상태 매핑 및 오디오 큐 디바운스 조정" },
      ],
    },
  ];

  const agent_links = [
    {
      id: "link:delegation-codex",
      from_session: "antigravity:demo-1",
      to_session: "codex:demo-1",
      from_agent: "antigravity",
      to_agent: "codex",
      type: "delegation",
      label: "Codex CLI 위임",
    },
    {
      id: "link:delegation-claude",
      from_session: "antigravity:demo-1",
      to_session: "claude:demo-1",
      from_agent: "antigravity",
      to_agent: "claude",
      type: "delegation",
      label: "교차 리뷰",
    },
    {
      id: "link:cowork-av",
      from_session: "antigravity:demo-1",
      to_session: "codex:demo-1",
      project: "Agent visualization",
      type: "co-work",
      label: "공동작업 · Agent visualization",
    },
    {
      id: "link:hub-mcp",
      from_session: "antigravity:demo-1",
      to_hub: "hub:mcp",
      type: "hub-call",
      label: "MCP 호출 · playwright",
    },
    {
      id: "link:hub-skills",
      from_session: "claude:demo-1",
      to_hub: "hub:skills",
      type: "hub-call",
      label: "스킬 조회 · daily-briefing",
    },
  ];

  return { sessions, agent_links };
}

export function isFilterActive(filters, search) {
  return Boolean(
    filters.mcp ||
      filters.auth ||
      filters.skill ||
      filters.routine ||
      (search && search.trim().length > 0)
  );
}

export function matchesProjectFilters(project, filters, search) {
  if (!project) return false;
  if (filters.mcp && !(project.mcps || []).includes(filters.mcp)) return false;
  if (filters.auth && !(project.auth || []).includes(filters.auth)) return false;
  if (filters.skill && !(project.skills || []).includes(filters.skill)) return false;
  if (filters.routine && !(project.routines || []).includes(filters.routine)) return false;

  const q = (search || "").trim().toLowerCase();
  if (q) {
    const haystack = [
      project.id,
      project.name,
      project.description,
      project.theme,
      project.zone,
      project.size_tier ? `lv.${project.size_tier}` : "",
      ...(project.mcps || []),
      ...(project.skills || []),
      ...(project.auth || []),
      ...(project.apis || []),
      ...(project.routines || []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
}

export const CHAR_SCALE_MIN = 1;
export const CHAR_SCALE_MAX = 2;

export function createStore() {
  const isDemo = new URLSearchParams(window.location.search).get("demo") === "1";

  let state = {
    topology: normalizeTopology({}),
    sessions: [],
    agentLinks: [],
    museTasks: [],
    filters: { mcp: "", auth: "", skill: "", routine: "" },
    search: "",
    layers: {
      dataFlow: true,
      sharedInfra: true,
      hubs: false,
      collab: true,
    },
    activeFloor: "1F",
    selectedProjectId: null,
    selectedSessionId: null,
    layout: {
      version: 1,
      grid: { cols: GRID_COLS, rows: GRID_ROWS },
      rooms: {},
      props: {},
    },
    editMode: false,
    gridSnap: true,
    selectedEditRoomId: null,
    selectedEditPropUid: null,
    editorTab: "catalog",
    saveStatus: "idle",
    canUndo: false,
    canRedo: false,
    connectionStatus: isDemo ? "demo" : "connecting",
    isRefreshing: false,
    lastError: null,
    isDemo,
  };

  const listeners = new Set();
  const MAX_UNDO_STEPS = 50;
  let undoStack = [];
  let redoStack = [];
  let saveDebounceTimer = null;
  let eventSource = null;
  let reconnectTimer = null;
  let backoffMs = 1000;
  let agentCycleIndex = {};

  function cloneLayout(data) {
    if (typeof structuredClone === "function") {
      return structuredClone(data);
    }
    return JSON.parse(JSON.stringify(data));
  }

  function normalizeLayout(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      version: 1,
      grid: {
        cols: Number(src.grid?.cols) || GRID_COLS,
        rows: Number(src.grid?.rows) || GRID_ROWS,
      },
      rooms: src.rooms && typeof src.rooms === "object" && !Array.isArray(src.rooms) ? src.rooms : {},
      props: src.props && typeof src.props === "object" && !Array.isArray(src.props) ? src.props : {},
      ...(src.settings && typeof src.settings === "object" && !Array.isArray(src.settings) ? { settings: src.settings } : {}),
      ...(Array.isArray(src.removedRooms) && src.removedRooms.length ? { removedRooms: src.removedRooms } : {}),
    };
  }

  function notify() {
    for (const fn of listeners) {
      fn(state);
    }
  }

  function setState(patch) {
    state = { ...state, ...patch };
    notify();
  }

  function upsertSession(session) {
    if (!session || !session.session_id) return;
    const idx = state.sessions.findIndex((s) => s.session_id === session.session_id);
    const next = [...state.sessions];
    if (idx >= 0) {
      next[idx] = session;
    } else {
      next.push(session);
    }
    setState({ sessions: next });
  }

  function removeSession(sessionId) {
    if (!sessionId) return;
    const next = state.sessions.filter((s) => s.session_id !== sessionId);
    const nextLinks = state.agentLinks.filter(
      (l) => l.from_session !== sessionId && l.to_session !== sessionId
    );
    const patch = { sessions: next, agentLinks: nextLinks };
    if (state.selectedSessionId === sessionId) {
      patch.selectedSessionId = null;
    }
    setState(patch);
  }

  async function fetchTopology(refresh = false) {
    if (isDemo) {
      setState({ topology: DEMO_TOPOLOGY, isRefreshing: false });
      return;
    }
    setState({ isRefreshing: true });
    try {
      const url = refresh ? "/api/topology?refresh=1" : "/api/topology";
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await res.json();
      setState({ topology: normalizeTopology(raw), isRefreshing: false, lastError: null });
    } catch (err) {
      setState({ isRefreshing: false, lastError: String(err) });
    }
  }

  async function fetchStateSnapshot() {
    if (isDemo) {
      const demo = createDemoState();
      setState({ sessions: demo.sessions, agentLinks: demo.agent_links });
      return;
    }
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      const patch = {};
      if (Array.isArray(data.sessions)) patch.sessions = data.sessions;
      if (Array.isArray(data.agent_links)) patch.agentLinks = data.agent_links;
      if (Array.isArray(data.muse_tasks)) patch.museTasks = data.muse_tasks;
      if (Array.isArray(data.agents_present)) patch.agentsPresent = data.agents_present;
      if (Object.keys(patch).length > 0) setState(patch);
    } catch {
      // SSE will populate when available
    }
  }

  function scheduleReconnect() {
    if (isDemo || reconnectTimer) return;
    const delay = backoffMs;
    backoffMs = Math.min(backoffMs * 2, 15000);
    setState({ connectionStatus: "reconnecting" });
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      connectSSE();
    }, delay);
  }

  function connectSSE() {
    if (isDemo) {
      setState({ connectionStatus: "demo" });
      return;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    setState({ connectionStatus: state.connectionStatus === "reconnecting" ? "reconnecting" : "connecting" });

    const es = new EventSource("/api/events");
    eventSource = es;

    es.onopen = () => {
      backoffMs = 1000;
      setState({ connectionStatus: "connected", lastError: null });
    };

    es.addEventListener("snapshot", (ev) => {
      backoffMs = 1000;
      try {
        const data = JSON.parse(ev.data);
        setState({
          sessions: Array.isArray(data.sessions) ? data.sessions : [],
          agentLinks: Array.isArray(data.agent_links) ? data.agent_links : state.agentLinks,
          museTasks: Array.isArray(data.muse_tasks) ? data.muse_tasks : state.museTasks,
          agentsPresent: Array.isArray(data.agents_present) ? data.agents_present : state.agentsPresent,
          connectionStatus: "connected",
        });
      } catch {
        // ignore malformed payload
      }
    });

    // A session started in a newly discovered Git repo: reload the room list (D1).
    es.addEventListener("topology", () => {
      fetchTopology(false);
    });

    es.addEventListener("session_upsert", (ev) => {
      try {
        const session = JSON.parse(ev.data);
        upsertSession(session);
      } catch {
        // ignore
      }
    });

    es.addEventListener("session_removed", (ev) => {
      try {
        const data = JSON.parse(ev.data);
        removeSession(data.session_id);
      } catch {
        // ignore
      }
    });

    es.onerror = () => {
      es.close();
      if (eventSource === es) {
        eventSource = null;
      }
      scheduleReconnect();
    };
  }

  function destroy() {
    if (saveDebounceTimer) {
      clearTimeout(saveDebounceTimer);
      saveDebounceTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    listeners.clear();
  }

  let layoutLoaded = isDemo;
  let localLayoutDirty = false;
  let saveInFlight = false;
  let savePending = false;
  let saveSeq = 0;

  async function flushLayoutSave() {
    if (isDemo) {
      setState({ saveStatus: "saved" });
      return true;
    }
    if (!layoutLoaded) {
      setState({ saveStatus: "error" });
      return false;
    }
    if (saveInFlight) {
      savePending = true;
      return true;
    }
    saveInFlight = true;
    const mySeq = ++saveSeq;
    const snapshot = cloneLayout(state.layout);
    setState({ saveStatus: "saving" });
    let ok = false;
    try {
      const res = await fetch("/api/layout", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(snapshot),
      });
      ok = res.ok;
    } catch {
      ok = false;
    } finally {
      saveInFlight = false;
    }
    if (savePending) {
      savePending = false;
      return flushLayoutSave();
    }
    if (mySeq === saveSeq && !saveDebounceTimer) {
      setState({ saveStatus: ok ? "saved" : "error" });
    }
    return ok;
  }

  async function saveLayoutNow() {
    return flushLayoutSave();
  }

  function scheduleLayoutSave() {
    if (!layoutLoaded && !isDemo) {
      setState({ saveStatus: "error" });
      return;
    }
    if (saveDebounceTimer) {
      clearTimeout(saveDebounceTimer);
    }
    setState({ saveStatus: "saving" });
    saveDebounceTimer = window.setTimeout(() => {
      saveDebounceTimer = null;
      flushLayoutSave();
    }, 450);
  }

  function mutateLayout(mutatorFn, opts = {}) {
    const pushUndo = opts.pushUndo !== false;
    const schedule = opts.schedule !== false;
    localLayoutDirty = true;
    const prev = cloneLayout(opts.undoLayout || state.layout);
    const next = normalizeLayout(cloneLayout(state.layout));
    mutatorFn(next);
    if (pushUndo) {
      undoStack.push(prev);
      if (undoStack.length > MAX_UNDO_STEPS) {
        undoStack.shift();
      }
      redoStack = [];
    }
    setState({
      layout: next,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
    });
    if (schedule) {
      scheduleLayoutSave();
    }
  }

  function resolveBaseRoomSpec(nextLayout, roomId) {
    if (nextLayout.rooms[roomId]) {
      return { ...nextLayout.rooms[roomId] };
    }
    const resolved = resolveAllRooms(state.topology?.projects || [], nextLayout, state.topology);
    const found = resolved?.byId?.get(roomId);
    if (found) {
      return {
        floor: found.floor,
        gx: found.gx,
        gy: found.gy,
        gw: found.gw,
        gh: found.gh,
        doorSide: found.doorSide || "top",
      };
    }
    if (DEFAULT_ROOM_LAYOUT[roomId]) {
      return { ...DEFAULT_ROOM_LAYOUT[roomId] };
    }
    return {
      floor: getRoomFloor(roomId, state.topology, nextLayout),
      gx: 2,
      gy: 2,
      gw: 5,
      gh: 4,
      doorSide: "top",
    };
  }

  function ensurePropsList(nextLayout, roomId) {
    if (!Array.isArray(nextLayout.props[roomId])) {
      nextLayout.props[roomId] = resolveRoomProps(roomId, nextLayout, state.topology);
    }
    return nextLayout.props[roomId];
  }

  function getLocalRoomIds() {
    const ids = new Set(["hub:auth", "hub:mcp", "hub:skills", "Entrance", "Lounge"]);
    for (const p of state.topology?.projects || []) {
      if (p?.id) ids.add(p.id);
    }
    return Array.from(ids);
  }

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async init() {
      await fetchTopology(false);
      await fetchStateSnapshot();
      connectSSE();
    },
    async loadLayout() {
      if (isDemo) {
        layoutLoaded = true;
        return true;
      }
      try {
        const res = await fetch("/api/layout", { cache: "no-store" });
        if (!res.ok) {
          layoutLoaded = false;
          setState({ saveStatus: "error" });
          return false;
        }
        const raw = await res.json();
        layoutLoaded = true;
        if (!localLayoutDirty) {
          setState({ layout: normalizeLayout(raw), saveStatus: "idle" });
        }
        return true;
      } catch {
        layoutLoaded = false;
        setState({ saveStatus: "error" });
        return false;
      }
    },
    async setEditMode(enabled) {
      const next = Boolean(enabled);
      if (state.editMode === next) return;
      if (next && !layoutLoaded && !isDemo) {
        const ok = await this.loadLayout();
        if (!ok) return;
      }
      const patch = {
        editMode: next,
        selectedEditPropUid: null,
      };
      if (next) {
        if (state.activeFloor === "ALL") {
          patch.activeFloor = "1F";
        }
        patch.selectedEditRoomId = state.selectedProjectId || state.selectedEditRoomId || null;
      } else {
        patch.selectedEditRoomId = null;
      }
      setState(patch);
    },
    setGridSnap(enabled) {
      setState({ gridSnap: Boolean(enabled) });
    },
    setEditorTab(tab) {
      if (!["catalog", "room", "prop", "chars"].includes(tab)) return;
      setState({ editorTab: tab });
    },
    selectEditTarget(roomId, propUid = null) {
      const patch = {
        selectedEditRoomId: roomId || null,
        selectedEditPropUid: propUid || null,
      };
      if (propUid) {
        patch.editorTab = "prop";
      } else if (state.editorTab === "prop") {
        patch.editorTab = roomId ? "room" : "catalog";
      }
      setState(patch);
    },
    mutateLayout,
    updateRoomLayout(roomId, patch, opts = {}) {
      if (!roomId || !patch) return;
      mutateLayout((next) => {
        const cur = resolveBaseRoomSpec(next, roomId);
        next.rooms[roomId] = { ...cur, ...patch };
      }, opts);
    },
    moveRoomToFloor(roomId, floor, opts = {}) {
      if (!roomId || !["B1", "1F", "2F", "3F"].includes(floor)) return;
      const switchFloor = opts.switchFloor !== false;
      mutateLayout((next) => {
        const cur = resolveBaseRoomSpec(next, roomId);
        next.rooms[roomId] = { ...cur, floor };
      });
      if (switchFloor && state.activeFloor !== floor) {
        setState({ activeFloor: floor });
      }
    },
    // Character size relative to the default Dororong size (1 = default, up to 2x). Saved in data/layout.json.
    // While dragging the slider pass { pushUndo: false, schedule: false }; on release call it plainly to save.
    setCharScale(value, opts = {}) {
      const v = Math.min(CHAR_SCALE_MAX, Math.max(CHAR_SCALE_MIN, Math.round(Number(value) * 100) / 100));
      if (!Number.isFinite(v)) return;
      mutateLayout((next) => {
        const settings = { ...(next.settings || {}) };
        if (v === 1) delete settings.charScale;
        else settings.charScale = v;
        if (Object.keys(settings).length) next.settings = settings;
        else delete next.settings;
      }, opts);
    },
    autoArrangeFloor(floor = state.activeFloor) {
      if (!["B1", "1F", "2F", "3F"].includes(floor)) return;
      mutateLayout((next) => {
        const resolved = resolveAllRooms(state.topology?.projects || [], next, state.topology);
        const floorRooms = resolved?.byFloor?.[floor] || [];
        const arranged = arrangeFloorGrid(floorRooms, state.topology);
        for (const [roomId, spec] of Object.entries(arranged)) {
          next.rooms[roomId] = { ...spec };
        }
      });
    },
    addRoomProp(roomId, propId, rx = 0.5, ry = 0.5) {
      if (!roomId || !propId) return;
      const uid = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const clampedRx = Math.max(0.04, Math.min(0.96, Number(rx) || 0.5));
      const clampedRy = Math.max(0.04, Math.min(0.96, Number(ry) || 0.5));
      const isRug = Boolean(PROP_CATALOG[propId]?.isRug);
      mutateLayout((next) => {
        const list = ensurePropsList(next, roomId);
        const maxZ = list.reduce((m, p) => Math.max(m, p.z ?? 10), 9);
        list.push({
          uid,
          propId,
          rx: clampedRx,
          ry: clampedRy,
          scale: 1.0,
          flipX: false,
          z: isRug ? 0 : maxZ + 1,
        });
      });
      setState({
        selectedEditRoomId: roomId,
        selectedEditPropUid: uid,
        editorTab: "prop",
      });
    },
    updateRoomProp(roomId, uid, patch, opts = {}) {
      if (!roomId || !uid || !patch) return;
      mutateLayout((next) => {
        const list = ensurePropsList(next, roomId);
        const idx = list.findIndex((p) => p.uid === uid);
        if (idx >= 0) {
          list[idx] = { ...list[idx], ...patch };
        }
      }, opts);
    },
    transferRoomProp(fromRoomId, toRoomId, uid, rx, ry) {
      if (!fromRoomId || !toRoomId || !uid) return;
      if (fromRoomId === toRoomId) {
        this.updateRoomProp(fromRoomId, uid, {
          rx: Math.max(0.04, Math.min(0.96, rx)),
          ry: Math.max(0.04, Math.min(0.96, ry)),
        });
        return;
      }
      let finalUid = uid;
      mutateLayout((next) => {
        const src = ensurePropsList(next, fromRoomId);
        const idx = src.findIndex((p) => p.uid === uid);
        if (idx < 0) return;
        const [item] = src.splice(idx, 1);
        const dst = ensurePropsList(next, toRoomId);
        if (dst.some((p) => p.uid === item.uid)) {
          finalUid = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        }
        const maxZ = dst.reduce((m, p) => Math.max(m, p.z ?? 10), 9);
        dst.push({
          ...item,
          uid: finalUid,
          rx: Math.max(0.04, Math.min(0.96, rx)),
          ry: Math.max(0.04, Math.min(0.96, ry)),
          z: item.z === 0 ? 0 : maxZ + 1,
        });
      });
      setState({
        selectedEditRoomId: toRoomId,
        selectedEditPropUid: finalUid,
        editorTab: "prop",
      });
    },
    deleteRoomProp(roomId, uid) {
      if (!roomId || !uid) return;
      mutateLayout((next) => {
        const list = ensurePropsList(next, roomId);
        next.props[roomId] = list.filter((p) => p.uid !== uid);
      });
      if (state.selectedEditPropUid === uid) {
        setState({
          selectedEditPropUid: null,
          editorTab: state.editorTab === "prop" ? "room" : state.editorTab,
        });
      }
    },
    duplicateRoomProp(roomId, uid) {
      if (!roomId || !uid) return;
      const newUid = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      let duplicated = false;
      mutateLayout((next) => {
        const list = ensurePropsList(next, roomId);
        const orig = list.find((p) => p.uid === uid);
        if (!orig) return;
        const maxZ = list.reduce((m, p) => Math.max(m, p.z ?? 10), 9);
        list.push({
          ...orig,
          uid: newUid,
          rx: Math.min(0.94, (orig.rx ?? 0.5) + 0.06),
          ry: Math.min(0.94, (orig.ry ?? 0.5) + 0.06),
          z: orig.z === 0 ? 0 : maxZ + 1,
        });
        duplicated = true;
      });
      if (duplicated) {
        setState({
          selectedEditRoomId: roomId,
          selectedEditPropUid: newUid,
          editorTab: "prop",
        });
      }
    },
    reorderRoomProp(roomId, uid, dir) {
      if (!roomId || !uid) return;
      mutateLayout((next) => {
        const list = ensurePropsList(next, roomId);
        const item = list.find((p) => p.uid === uid);
        if (!item) return;
        if (dir === "front") {
          const maxZ = list.reduce((m, p) => Math.max(m, p.z ?? 10), 0);
          item.z = maxZ + 1;
        } else {
          const minZ = list.reduce((m, p) => Math.min(m, p.z ?? 10), 10);
          if (minZ <= 0) {
            for (const p of list) {
              if (p.uid !== uid) p.z = (p.z ?? 0) + 1;
            }
            item.z = 0;
          } else {
            item.z = minZ - 1;
          }
        }
      });
    },
    // Ghost room (folder not on this PC): drop it from the shared layout entirely.
    removeRoomFromLayout(roomId) {
      if (!roomId || !Object.hasOwn(state.layout?.rooms || {}, roomId)) return;
      mutateLayout((next) => {
        delete next.rooms[roomId];
        delete next.props[roomId];
        next.removedRooms = Array.from(new Set([...(next.removedRooms || []), roomId])).sort();
      });
      setState({ selectedEditRoomId: null, selectedEditPropUid: null });
    },
    resetRoomProps(roomId) {
      if (!roomId) return;
      mutateLayout((next) => {
        delete next.props[roomId];
      });
      setState({
        selectedEditPropUid: null,
        editorTab: state.editorTab === "prop" ? "room" : state.editorTab,
      });
    },
    resetFloorLayout(floor) {
      if (!["B1", "1F", "2F", "3F"].includes(floor)) return;
      const localIds = getLocalRoomIds();
      mutateLayout((next) => {
        for (const id of localIds) {
          const curFloor = getRoomFloor(id, state.topology, next);
          const defFloor = getRoomFloor(id, state.topology, null);
          if (curFloor === floor || defFloor === floor) {
            delete next.rooms[id];
            delete next.props[id];
          }
        }
      });
      setState({ selectedEditRoomId: null, selectedEditPropUid: null });
    },
    resetAllLocalLayout() {
      const localIds = getLocalRoomIds();
      mutateLayout((next) => {
        for (const id of localIds) {
          delete next.rooms[id];
          delete next.props[id];
        }
      });
      setState({ selectedEditRoomId: null, selectedEditPropUid: null });
    },
    undoLayout() {
      if (undoStack.length === 0) return;
      redoStack.push(cloneLayout(state.layout));
      const prev = undoStack.pop();
      setState({
        layout: normalizeLayout(prev),
        canUndo: undoStack.length > 0,
        canRedo: redoStack.length > 0,
        selectedEditPropUid: null,
      });
      scheduleLayoutSave();
    },
    redoLayout() {
      if (redoStack.length === 0) return;
      undoStack.push(cloneLayout(state.layout));
      const next = redoStack.pop();
      setState({
        layout: normalizeLayout(next),
        canUndo: undoStack.length > 0,
        canRedo: redoStack.length > 0,
        selectedEditPropUid: null,
      });
      scheduleLayoutSave();
    },
    retrySaveLayout() {
      if (saveDebounceTimer) {
        clearTimeout(saveDebounceTimer);
        saveDebounceTimer = null;
      }
      saveLayoutNow(state.layout);
    },
    connectSSE,
    refreshTopology: () => fetchTopology(true),
    setFilter(key, val) {
      setState({
        filters: { ...state.filters, [key]: val || "" },
      });
    },
    clearFilters() {
      setState({
        filters: { mcp: "", auth: "", skill: "", routine: "" },
        search: "",
      });
    },
    setSearch(q) {
      setState({ search: q || "" });
    },
    toggleLayer(layerKey, forceBool) {
      if (!(layerKey in state.layers)) return;
      const nextVal = typeof forceBool === "boolean" ? forceBool : !state.layers[layerKey];
      setState({
        layers: { ...state.layers, [layerKey]: nextVal },
      });
    },
    setFloor(floorId) {
      if (!FLOOR_META[floorId]) return;
      if (state.editMode && floorId === "ALL") return;
      if (state.activeFloor === floorId) return;
      setState({ activeFloor: floorId });
    },
    selectProject(id) {
      const nextFloor =
        id && state.activeFloor !== "ALL"
          ? getRoomFloor(id, state.topology, state.layout)
          : state.activeFloor;
      setState({
        activeFloor: nextFloor,
        selectedProjectId: id || null,
        selectedSessionId: null,
      });
    },
    selectSession(id) {
      const session = state.sessions.find((s) => s.session_id === id);
      const roomId = session ? session.project || "Lounge" : state.selectedProjectId;
      const nextFloor =
        roomId && state.activeFloor !== "ALL"
          ? getRoomFloor(roomId, state.topology, state.layout)
          : state.activeFloor;
      setState({
        activeFloor: nextFloor,
        selectedSessionId: id || null,
        selectedProjectId: roomId,
      });
    },
    clearSelection() {
      setState({ selectedProjectId: null, selectedSessionId: null });
    },
    focusAgent(agentType) {
      const matching = state.sessions.filter((s) => s.agent === agentType);
      if (matching.length === 0) {
        const nextFloor =
          state.activeFloor !== "ALL"
            ? getRoomFloor("Lounge", state.topology, state.layout)
            : "ALL";
        setState({ activeFloor: nextFloor, selectedProjectId: "Lounge", selectedSessionId: null });
        return;
      }
      const prevIdx = agentCycleIndex[agentType] ?? -1;
      const nextIdx = (prevIdx + 1) % matching.length;
      agentCycleIndex[agentType] = nextIdx;
      const target = matching[nextIdx];
      const roomId = target.project || "Lounge";
      const nextFloor =
        state.activeFloor !== "ALL"
          ? getRoomFloor(roomId, state.topology, state.layout)
          : "ALL";
      setState({
        activeFloor: nextFloor,
        selectedSessionId: target.session_id,
        selectedProjectId: roomId,
      });
    },
    destroy,
  };
}
