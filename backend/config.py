"""Per-PC settings for Agent Village (D1: run without the owner's AgentWorkspace layout).

data/village.local.json (gitignored, optional):
{
  "workspace_root": "~/AgentWorkspace",        # optional: enables .mcp.json, skills and inventory extras
  "project_roots": ["~/code", "~/work"],       # folders whose child Git repos become rooms
  "discover_from_sessions": true,              # also add a room for any Git repo an agent session runs in
  "agents": ["claude", "codex", "antigravity"], # which local agent logs to watch
  "first_run_agent": null                      # "claude" | "codex": let that agent CLI refine the first-run room plan once
}
Without the file: if ~/AgentWorkspace/projects exists the old layout is kept, otherwise rooms come only
from session discovery.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

KNOWN_AGENTS = ["claude", "codex", "antigravity"]


@dataclass
class VillageConfig:
    workspace_root: Path | None = None
    project_roots: list[Path] = field(default_factory=list)
    discover_from_sessions: bool = True
    agents: list[str] = field(default_factory=lambda: list(KNOWN_AGENTS))
    first_run_agent: str | None = None  # opt-in: sends repo names + README first lines to that agent's provider


def _expand(value: str, home: Path) -> Path:
    text = str(value)
    if text == "~" or text.startswith(("~/", "~\\")):
        return home / text[2:] if len(text) > 1 else home
    return Path(text)


def load_config(path: Path | None, home: Path | None = None) -> VillageConfig:
    home = Path(home) if home else Path.home()
    raw = {}
    if path:
        try:
            value = json.loads(Path(path).read_text(encoding="utf-8"))
            raw = value if isinstance(value, dict) else {}
        except (OSError, ValueError):
            raw = {}

    if not raw:
        legacy = home / "AgentWorkspace"
        if (legacy / "projects").is_dir():
            return VillageConfig(workspace_root=legacy, project_roots=[legacy / "projects"])
        return VillageConfig()

    workspace = raw.get("workspace_root")
    workspace_root = _expand(workspace, home) if isinstance(workspace, str) and workspace.strip() else None
    roots = [_expand(r, home) for r in raw.get("project_roots", []) if isinstance(r, str) and r.strip()]
    if workspace_root and not roots and (workspace_root / "projects").is_dir():
        roots = [workspace_root / "projects"]
    agents = [a for a in raw.get("agents", KNOWN_AGENTS) if a in KNOWN_AGENTS] if isinstance(raw.get("agents", KNOWN_AGENTS), list) else list(KNOWN_AGENTS)
    return VillageConfig(
        workspace_root=workspace_root,
        project_roots=roots,
        discover_from_sessions=bool(raw.get("discover_from_sessions", True)),
        agents=agents,
        first_run_agent=raw.get("first_run_agent") if raw.get("first_run_agent") in ("claude", "codex") else None,
    )
