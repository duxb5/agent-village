"""Build a topology from workspace metadata without exposing MCP configuration."""
import json
import re
import tomllib
from itertools import combinations
from datetime import datetime, timezone
from pathlib import Path


def _json(path):
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def _unique(values):
    result = []
    for value in values:
        if value not in result:
            result.append(value)
    return result


def _theme(project):
    text = " ".join([project["name"], project["description"], *project["routines"]]).casefold()
    for theme, words in (("audio", ("sovits",)), ("hardware", ("streamdeck",)),
                         ("web", ("knowledge-inbox", "personal-wiki", "household", "agent visualization")),
                         ("infra", ("settings", "automation", "mcp-making"))):
        if any(word in text for word in words):
            return theme
    return "knowledge"


def _inventory(path):
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return {}
    result, columns = {}, None
    for line in lines:
        if not line.strip().startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if cells and "프로젝트" in cells[0] and any("MCP" in c for c in cells):
            columns = next(i for i, c in enumerate(cells) if "MCP" in c)
            continue
        if columns is None or len(cells) <= columns or len(cells) < 2:
            continue
        names = re.findall(r"`([^`]+)`", cells[0])
        if names:
            result[names[0]] = (cells[1].replace("`", ""), re.findall(r"`([^`]+)`", cells[columns]))
    return result


def _routines(project):
    result = []
    for path in sorted(project.glob("wrangler*.toml")):
        try:
            with path.open("rb") as f:
                data = tomllib.load(f)
            if isinstance(data.get("name"), str):
                result.append("Cloudflare Worker: " + data["name"])
            for key in ("d1_databases", "kv_namespaces", "r2_buckets"):
                for item in data.get(key, []):
                    if isinstance(item, dict) and isinstance(item.get("binding"), str):
                        result.append("Cloudflare binding: " + item["binding"])
        except (OSError, ValueError, TypeError):
            continue
    for path in sorted((project / ".github" / "workflows").glob("*.yml")):
        try:
            content = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            continue
        result.append("GitHub Actions: " + path.name)
        name = re.search(r"(?m)^name:\s*([^#\n]+)", content)
        if name:
            result.append("GitHub Actions name: " + name.group(1).strip(" \"'"))
        trigger = re.search(r"(?m)^on:\s*([^#\n]+)", content)
        if trigger:
            result.append("GitHub Actions trigger: " + trigger.group(1).strip())
        else:
            block = re.search(r"(?m)^on:\s*\n((?:[ \t]+[^\n]*\n?)*)", content)
            if block:
                result.extend("GitHub Actions trigger: " + x for x in re.findall(r"(?m)^\s{2}([\w-]+):", block.group(1)))
    return result


def list_repos(workspace_root: Path | None, project_roots: list[Path] | None, extra_repos: dict[str, Path] | None,
               overrides: dict) -> dict[str, Path]:
    """name -> repo path for every Git repo that may become a room (before hiding)."""
    if project_roots is None:
        project_roots = [Path(workspace_root) / "projects"] if workspace_root else []
    paths = {}
    for root in (Path(r) for r in project_roots):
        if root.is_dir():
            for p in root.iterdir():
                if p.is_dir() and (p / ".git").exists() and p.name not in paths:
                    paths[p.name] = p
    for name, repo in (extra_repos or {}).items():
        paths.setdefault(name, Path(repo))
    first_root = Path(project_roots[0]) if project_roots else None
    for name in overrides.get("include", []):
        if isinstance(name, str) and Path(name).name == name and first_root:
            paths.setdefault(name, first_root / name)
    return paths


def merge_local_overrides(overrides: dict, local: dict) -> dict:
    """Repo overrides (hand-written) win per project; the first-run local file fills the rest (D2)."""
    merged = dict(overrides)
    projects = {k: dict(v) for k, v in (local.get("projects") or {}).items() if isinstance(v, dict)}
    for name, fields in overrides.get("projects", {}).items():
        # Field by field: hand-written values win, the local plan still supplies e.g. "floor".
        projects[name] = {**projects.get(name, {}), **(fields if isinstance(fields, dict) else {})}
    merged["projects"] = projects
    merged["relations"] = list(overrides.get("relations", [])) + [r for r in local.get("relations", []) if isinstance(r, dict)]
    merged["auto_hidden"] = [x for x in local.get("auto_hidden", []) if isinstance(x, str)]
    return merged


def scan_workspace(workspace_root: Path | None, overrides_path: Path, agy_mcp_path: Path | None = None,
                   project_roots: list[Path] | None = None, extra_repos: dict[str, Path] | None = None,
                   local_overrides_path: Path | None = None) -> dict:
    """project_roots: folders whose child Git repos become rooms (default: <workspace_root>/projects).
    extra_repos: name -> repo path discovered from live agent sessions. workspace_root may be None (D1)."""
    workspace_root = Path(workspace_root) if workspace_root else None
    overrides = _json(Path(overrides_path))
    if local_overrides_path:
        overrides = merge_local_overrides(overrides, _json(Path(local_overrides_path)))
    mcps = []
    mcp_sources = [(agy_mcp_path or Path.home() / ".gemini/antigravity/mcp_config.json", "antigravity")]
    if workspace_root:
        mcp_sources.insert(0, (workspace_root / ".mcp.json", "shared"))
    for path, scope in mcp_sources:
        servers = _json(Path(path)).get("mcpServers", {})
        if isinstance(servers, dict):
            mcps.extend({"name": name, "scope": scope} for name in servers if isinstance(name, str))
    mcps = _unique(mcps)
    mcp_names = {m["name"].casefold() for m in mcps}
    inventory = _inventory(workspace_root / "projects/knowledge-inbox/docs/WORKSPACE-INVENTORY.md") if workspace_root else {}
    excluded = {str(x).casefold() for x in overrides.get("exclude", [])}
    # Hidden by first-run structuring because the house was full; a live session brings it back.
    excluded |= {x.casefold() for x in overrides.get("auto_hidden", []) if x not in (extra_repos or {})}
    paths = list_repos(workspace_root, project_roots, extra_repos, overrides)
    projects = []
    for name, path in sorted(paths.items(), key=lambda p: p[0].casefold()):
        if name.casefold() in excluded:
            continue
        description, linked = inventory.get(name, ("", []))
        extra = overrides.get("projects", {}).get(name, {})
        project = {"id": name, "name": name, "has_git": (path / ".git").exists(), "description": extra.get("description", description)}
        for key in ("mcps", "skills", "auth", "apis", "routines"):
            base = ([x for x in linked if (x.casefold() in mcp_names) == (key == "mcps")] if key in ("mcps", "skills") else _routines(path) if key == "routines" else [])
            project[key] = _unique(base + extra.get(key, []))
        project["theme"] = extra["theme"] if extra.get("theme") in ("web", "infra", "audio", "hardware", "knowledge") else _theme(project)
        score = len(project["mcps"]) * 2 + len(project["routines"]) * 2 + len(project["skills"]) + len(project["auth"])
        tier = extra.get("size_tier", (score + 2) // 3)
        project["size_tier"] = max(1, min(5, tier if isinstance(tier, int) else 1))
        project["zone"] = extra.get("zone", {"web": "knowledge_core", "hardware": "studio", "audio": "studio", "knowledge": "knowledge_core"}.get(project["theme"], "utility"))
        if extra.get("floor") in ("B1", "1F", "2F", "3F"):
            project["floor"] = extra["floor"]
        projects.append(project)
    relations = list(overrides.get("relations", []))
    for name, extra in overrides.get("projects", {}).items():
        for relation in extra.get("relations", []):
            if isinstance(relation, dict):
                relations.append({"from": name, **relation})
    hubs = [
        {"id": "hub:mcp", "name": "MCP 서버실", "kind": "mcp", "items": sorted({m["name"] for m in mcps})},
        {"id": "hub:skills", "name": "스킬 도서관", "kind": "skills", "items": sorted({x for p in projects for x in p["skills"]})},
        {"id": "hub:auth", "name": "인증 금고", "kind": "auth", "items": sorted({x for p in projects for x in p["auth"]})},
    ]
    hub_links = []
    for project in projects:
        for kind, key in (("mcp", "mcps"), ("skills", "skills"), ("auth", "auth")):
            items = sorted(set(project[key]))
            if items:
                hub_links.append({"from": project["id"], "to": "hub:" + kind, "kind": kind, "items": items, "count": len(items)})
    shared_links = []
    for left, right in combinations(projects, 2):
        for key, kind, label in (("mcps", "shared-mcp", "공유 MCP"), ("auth", "shared-auth", "공유 인증")):
            items = sorted(set(left[key]) & set(right[key]))
            if items:
                shared_links.append({"from": left["id"], "to": right["id"], "type": kind, "items": items, "label": label + ": " + ", ".join(items)})
    return {"generated_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"), "workspace_root": workspace_root.name if workspace_root else "", "mcps": mcps, "projects": projects, "hidden": sorted(excluded), "relations": _unique(relations), "hubs": hubs, "hub_links": hub_links, "shared_links": shared_links}
