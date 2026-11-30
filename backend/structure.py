"""First-run project structuring for a new PC (D2).

The first time the server starts on a machine without data/topology.local.json, every Git repo that
will become a room is inspected cheaply (no git binary, no network):
file mix -> theme -> zone, file count -> room size tier, README first line -> description,
.git mtimes -> recency. Rooms are then spread over the three floors within their capacity; when the
house is full the least recently used repos are hidden (a repo an agent session runs in always shows).

Optionally (data/village.local.json: "first_run_agent": "claude" | "codex"), the user's own agent CLI
gets the same summary once and may refine descriptions, zones, sizes and relations. Its answer is
validated field by field; anything invalid falls back to the heuristic plan.
"""
from __future__ import annotations

import json
import os
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "env", "__pycache__", "dist", "build", ".next", "target",
             ".idea", ".vscode", ".cache", "vendor", ".pytest_cache", ".mypy_cache"}
MAX_FILES = 4000
ZONES = ("knowledge_core", "utility", "studio", "standalone")
FLOORS = ("B1", "1F", "2F")
ZONE_OF_THEME = {"knowledge": "knowledge_core", "infra": "utility", "web": "studio", "audio": "studio", "hardware": "studio"}
FLOOR_OF_ZONE = {"utility": "B1", "knowledge_core": "1F", "studio": "1F", "standalone": "2F"}
# Floor budgets in grid cells (web/default-layout.js: 24x16 grid per floor). Free area for project
# rooms: B1 and 1F keep their top ~6.5 rows for hubs / Entrance+Lounge (24 x 9.5 = 228), 2F has the
# whole floor minus the elevator (384 - 30 = 354). Budget = 80% of that, so mixed sizes still pack
# and rooms discovered later from live sessions find a slot. A room's load is its auto size by tier
# (AUTO_SIZES_BY_TIER first entry): 5x4, 5x4, 6x5, 7x5, 8x5.5.
FLOOR_CAPACITY = {"B1": 182.0, "1F": 182.0, "2F": 283.0}
TIER_WEIGHT = {1: 20.0, 2: 20.0, 3: 30.0, 4: 35.0, 5: 44.0}


def room_load(entry: dict) -> float:
    return TIER_WEIGHT.get(entry.get("size_tier"), 30.0)
SPILL_ORDER = {"B1": ("2F", "1F"), "1F": ("2F", "B1"), "2F": ("1F", "B1")}
TIER_STEPS = (20, 80, 300, 1200)  # files: <20 tier1, <80 tier2, <300 tier3, <1200 tier4, else 5

AUDIO_EXT = {".wav", ".mp3", ".ogg", ".flac", ".m4a"}
HARDWARE_EXT = {".ino", ".kicad_pcb", ".kicad_sch", ".stl", ".scad", ".hex"}
WEB_EXT = {".js", ".mjs", ".ts", ".tsx", ".jsx", ".html", ".css", ".vue", ".svelte"}
INFRA_NAMES = {"dockerfile", "docker-compose.yml", "compose.yml", "makefile", "wrangler.toml", "terraform.tf"}
INFRA_EXT = {".tf", ".sh", ".ps1", ".bat", ".cmd", ".service"}
DOC_EXT = {".md", ".markdown", ".txt", ".rst", ".canvas"}


def _description(repo: Path) -> str:
    for name in ("README.md", "readme.md", "README.MD", "README.txt", "README"):
        path = repo / name
        if not path.is_file():
            continue
        try:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            return ""
        for line in lines:
            text = line.strip()
            if not text or text.startswith(("#", "!", "<", "[!", "---", "```", "|", ">")):
                continue
            text = re.sub(r"[*_`]+", "", text)
            return text[:80]
    return ""


def _last_active(repo: Path) -> float:
    stamps = []
    for rel in (".git/HEAD", ".git/index", ".git/logs/HEAD", ".git/FETCH_HEAD"):
        try:
            stamps.append((repo / rel).stat().st_mtime)
        except OSError:
            pass
    return max(stamps, default=0.0)


def inspect_repo(repo: Path) -> dict:
    repo = Path(repo)
    exts, names, files = Counter(), set(), 0
    for dirpath, dirnames, filenames in os.walk(repo):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        rel_depth = len(Path(dirpath).relative_to(repo).parts)
        if rel_depth == 2 and Path(dirpath).parts[-2:] == (".github", "workflows"):
            names.add(".github/workflows")
        for filename in filenames:
            files += 1
            exts[Path(filename).suffix.lower()] += 1
            if rel_depth <= 1:
                names.add(filename.lower())
            if files >= MAX_FILES:
                break
        if files >= MAX_FILES:
            break
    total = max(1, sum(exts.values()))
    share = lambda group: sum(exts[e] for e in group) / total  # noqa: E731
    if share(AUDIO_EXT) >= 0.15:
        theme = "audio"
    elif share(HARDWARE_EXT) > 0:
        theme = "hardware"
    elif share(DOC_EXT) >= 0.6:
        theme = "knowledge"
    elif names & INFRA_NAMES or ".github/workflows" in names or share(INFRA_EXT) >= 0.3:
        theme = "infra" if share(WEB_EXT) < 0.3 else "web"
    elif share(WEB_EXT) > 0:
        theme = "web"
    else:
        theme = "web" if exts.get(".py") else "knowledge"
    tier = 1 + sum(files >= step for step in TIER_STEPS)
    return {
        "theme": theme,
        "files": files,
        "size_tier": tier,
        "description": _description(repo),
        "last_active": _last_active(repo),
        "top_ext": [e for e, _ in exts.most_common(5) if e],
    }


def _assign_floors(entries: list[tuple[str, dict]]) -> tuple[dict, list[str]]:
    """entries sorted most-recent first. Returns ({name: floor}, hidden_names)."""
    used = {f: 0.0 for f in FLOORS}
    floors, hidden = {}, []
    for name, entry in entries:
        want = FLOOR_OF_ZONE.get(entry["zone"], "2F")
        load = room_load(entry)
        for floor in (want, *SPILL_ORDER[want]):
            if used[floor] + load <= FLOOR_CAPACITY[floor] + 1e-9:
                used[floor] += load
                floors[name] = floor
                break
        else:
            hidden.append(name)
    return floors, hidden


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def plan_structure(repos: dict[str, Path], known: set[str]) -> dict:
    infos = {name: inspect_repo(path) for name, path in sorted(repos.items()) if name not in known}
    entries = sorted(infos.items(), key=lambda kv: (-kv[1]["last_active"], kv[0].casefold()))
    projects = {
        name: {"zone": ZONE_OF_THEME.get(info["theme"], "standalone"), "theme": info["theme"],
               "size_tier": info["size_tier"], "description": info["description"], "last_active": round(info["last_active"])}
        for name, info in entries
    }
    floors, hidden = _assign_floors([(name, projects[name]) for name, _ in entries])
    for name in hidden:
        projects.pop(name)
    for name, floor in floors.items():
        projects[name]["floor"] = floor
    return {"version": 1, "generated_by": "heuristic", "generated_at": _now_iso(),
            "projects": projects, "relations": [], "auto_hidden": sorted(hidden)}


def write_local_topology(path: Path, plan: dict) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def ensure_local_topology(path: Path, repos: dict[str, Path], known: set[str]) -> bool:
    """Write the heuristic plan once. Returns True if it wrote the file."""
    if Path(path).exists():
        return False
    write_local_topology(path, plan_structure(repos, known))
    return True


def add_discovered(path: Path, repos: dict[str, Path], known: set[str]) -> bool:
    """Place repos found later from live sessions (never re-plans existing rooms).

    A session's repo always gets a room: if every floor is full, the least recently active planned
    rooms on its preferred floor are hidden (moved to auto_hidden) until it fits. A repo that was
    hidden at first run comes back the same way."""
    try:
        plan = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    projects = plan.setdefault("projects", {})
    hidden = set(plan.get("auto_hidden", []))
    new = {name: p for name, p in repos.items() if name not in projects and name not in known}
    if not new:
        return False
    used = Counter()
    for entry in projects.values():
        used[entry.get("floor")] += room_load(entry)
    for name, repo in sorted(new.items()):
        info = inspect_repo(repo)
        zone = ZONE_OF_THEME.get(info["theme"], "standalone")
        want = FLOOR_OF_ZONE[zone]
        load = TIER_WEIGHT.get(info["size_tier"], 30.0)
        fits = lambda f: used[f] + load <= FLOOR_CAPACITY[f] + 1e-9  # noqa: E731
        floor = next((f for f in (want, *SPILL_ORDER[want]) if fits(f)), None)
        if floor is None:
            floor = want
            evictable = sorted((n for n, e in projects.items() if e.get("floor") == floor and n not in repos),
                               key=lambda n: (projects[n].get("last_active", 0), n.casefold()))
            for victim in evictable:
                if fits(floor):
                    break
                used[floor] -= room_load(projects.pop(victim))
                hidden.add(victim)
        used[floor] += load
        hidden.discard(name)
        projects[name] = {"zone": zone, "theme": info["theme"], "size_tier": info["size_tier"],
                          "description": info["description"], "last_active": round(info["last_active"]), "floor": floor}
    plan["auto_hidden"] = sorted(hidden)
    write_local_topology(path, plan)
    return True


# ---------------------------------------------------------------------------- optional agent pass

AGENT_PROMPT = """You are organizing a developer's local Git repositories into rooms of a small 3-floor house.
Answer with ONE JSON object only, no prose, no code fence:
{{"projects": {{"<name>": {{"zone": "knowledge_core|utility|studio|standalone", "description": "<= 40 chars, in the language of the README", "size_tier": 1-5}}}},
 "relations": [{{"from": "<name>", "to": "<name>", "label": "<= 30 chars", "type": "data-flow|shared-infra"}}]}}
Zones: knowledge_core = notes, docs, knowledge; utility = tooling, infra, automation, settings;
studio = apps, sites, media, hardware; standalone = everything else.
Only use these project names. Add a relation only when the summaries clearly suggest one (at most 8).
Projects:
{summary}
"""


def _extract_json(text: str) -> dict | None:
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        value = json.loads(text[start:end + 1])
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def refine_with_agent(plan: dict, repos: dict[str, Path], agent: str, runner=None, cli_resolver=None, timeout_sec: float = 240.0) -> dict:
    """Ask the user's agent CLI to refine the plan once. Any failure returns the plan unchanged."""
    from backend.muse_dispatcher import _resolve_cli, default_subprocess_runner  # reuse CLI discovery

    resolver = cli_resolver or _resolve_cli
    exe = resolver(agent) if agent in ("claude", "codex") else None
    names = list(plan.get("projects", {}))
    if not exe or not names:
        return plan
    infos = {n: inspect_repo(repos[n]) for n in names if n in repos}
    summary = json.dumps([{"name": n, "theme": plan["projects"][n].get("theme"), "files": infos.get(n, {}).get("files"),
                           "readme": plan["projects"][n].get("description", ""), "top_ext": infos.get(n, {}).get("top_ext", [])}
                          for n in names], ensure_ascii=False)
    prompt = AGENT_PROMPT.format(summary=summary)
    cmd = [exe, "-p", prompt, "--permission-mode", "plan"] if agent == "claude" else [exe, "exec", "-s", "read-only", prompt]
    try:
        code, out, _ = (runner or default_subprocess_runner)(cmd, Path.cwd(), timeout_sec)
    except Exception:
        return plan
    answer = _extract_json(out or "") if code == 0 else None
    if not answer:
        return plan

    refined = json.loads(json.dumps(plan))
    for name, fields in (answer.get("projects") or {}).items():
        if name not in refined["projects"] or not isinstance(fields, dict):
            continue
        target = refined["projects"][name]
        if fields.get("zone") in ZONES:
            target["zone"] = fields["zone"]
        if isinstance(fields.get("description"), str) and fields["description"].strip():
            target["description"] = fields["description"].strip()[:80]
        tier = fields.get("size_tier")
        if isinstance(tier, int) and not isinstance(tier, bool):
            target["size_tier"] = max(1, min(5, tier))
    relations = []
    for rel in answer.get("relations") or []:
        if (isinstance(rel, dict) and rel.get("from") in refined["projects"] and rel.get("to") in refined["projects"]
                and rel["from"] != rel["to"] and rel.get("type") in ("data-flow", "shared-infra")):
            relations.append({"from": rel["from"], "to": rel["to"], "label": str(rel.get("label", ""))[:30], "type": rel["type"]})
    refined["relations"] = relations[:8]
    # Zones may have changed: re-spread floors, keeping the same most-recent-first order.
    order = sorted(refined["projects"], key=lambda n: (-infos.get(n, {}).get("last_active", 0.0), n.casefold()))
    floors, hidden = _assign_floors([(n, refined["projects"][n]) for n in order])
    for name in hidden:
        refined["projects"].pop(name)
        refined["auto_hidden"] = sorted({*refined.get("auto_hidden", []), name})
    for name, floor in floors.items():
        refined["projects"][name]["floor"] = floor
    refined["generated_by"] = f"agent:{agent}"
    refined["generated_at"] = _now_iso()
    return refined
