"""Optional, failure-isolated Muse bridge adapter."""
import json
import re
import subprocess
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

_LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def is_safe_muse_url(url: object, has_token: bool) -> bool:
    """Allow https:// always, and http:// only for exact loopback hostnames when sending a token."""
    if not isinstance(url, str):
        return False
    parsed = urlsplit(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    if has_token and parsed.scheme != "https":
        return parsed.hostname.lower() in _LOCAL_HOSTS
    return True

_SECRET_PATTERNS = re.compile(
    r"(?:Bearer\s+[A-Za-z0-9._-]{16,}|(?:sk|ghp|gho|xoxb|xoxp|AIza)[A-Za-z0-9_-]{12,})",
    re.IGNORECASE,
)


def _redact_summary(text: str, max_len: int = 180) -> str:
    if not isinstance(text, str):
        return ""
    cleaned = _SECRET_PATTERNS.sub("[REDACTED]", text).strip()
    return cleaned[:max_len]


def redact_text(text: str) -> str:
    """Mask token-looking substrings without truncating (task output, Muse messages)."""
    if not isinstance(text, str):
        return ""
    return _SECRET_PATTERNS.sub("[REDACTED]", text)


def _bridge_base_url(config: dict) -> str:
    base = config.get("tasks_base_url")
    if isinstance(base, str) and base.strip():
        return base.strip().rstrip("/")
    status_url = config.get("status_url")
    if isinstance(status_url, str) and status_url.strip():
        stripped = status_url.strip()
        if stripped.endswith("/status"):
            return stripped[: -len("/status")].rstrip("/")
        return stripped.rstrip("/")
    return ""


def _readme_description(proj_dir: Path) -> str:
    """First prose line of README.md (skips headings, badges, HTML, code fences)."""
    readme = proj_dir / "README.md"
    try:
        lines = readme.read_text(encoding="utf-8", errors="replace").splitlines()[:80]
    except OSError:
        return ""
    in_fence = False
    for raw in lines:
        line = raw.strip()
        if line.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence or not line or line.startswith(("#", "<", "![", "[!", "|", ">", "---")):
            continue
        return redact_text(line)[:240]
    return ""


def _open_tasks(proj_dir: Path, limit: int = 5) -> list[str]:
    """Rows of TASKS.md whose status column is not 완료/done (ID 상태: 범위)."""
    try:
        lines = (proj_dir / "TASKS.md").read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    items = []
    for line in lines:
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < 4 or not cells[0] or cells[0] in ("ID", "id") or set(cells[0]) <= set("-: "):
            continue
        status = cells[1]
        if not status or "완료" in status or status.lower() in ("done", "completed"):
            continue
        items.append(redact_text(f"{cells[0]} [{status}] {cells[-1]}")[:200])
        if len(items) >= limit:
            break
    return items


def _git_project_facts(proj_dir: Path) -> tuple[int, str, str]:
    """(uncommitted file count excluding *.local.*, last commit ISO time, last commit subject)."""
    def run(args):
        return subprocess.run(
            ["git", *args],
            cwd=str(proj_dir),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=3,
            shell=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )

    dirty, when, subject = 0, "", ""
    try:
        st = run(["status", "--short"])
        if st.returncode == 0:
            dirty = sum(1 for ln in st.stdout.splitlines() if len(ln) > 3 and ".local." not in ln.lower())
        lg = run(["log", "-1", "--format=%cI%x1f%s"])
        if lg.returncode == 0 and "\x1f" in lg.stdout:
            when, subject = lg.stdout.strip().split("\x1f", 1)
    except (OSError, subprocess.SubprocessError):
        pass
    return dirty, when[:64], redact_text(subject)[:160]


def build_project_map(workspace_root: Path | None) -> list[dict]:
    """One entry per projects/<name> folder that is a git repo or has AGENTS.md."""
    if not workspace_root:
        return []
    root = Path(workspace_root) / "projects"
    try:
        dirs = sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith("."))
    except OSError:
        return []
    projects = []
    for proj_dir in dirs:
        if not ((proj_dir / ".git").exists() or (proj_dir / "AGENTS.md").is_file()):
            continue
        if not _SAFE_PROJECT_RE.match(proj_dir.name) or ".." in proj_dir.name:
            continue
        dirty, when, subject = _git_project_facts(proj_dir) if (proj_dir / ".git").exists() else (0, "", "")
        projects.append(
            {
                "project": proj_dir.name,
                "description": _readme_description(proj_dir),
                "open_tasks": _open_tasks(proj_dir),
                "git_dirty_count": dirty,
                "last_commit_at": when,
                "last_commit_subject": subject,
            }
        )
    return projects[:60]


def _derive_snapshot_url(config: dict) -> str:
    base = config.get("tasks_base_url")
    if isinstance(base, str) and base.strip():
        return base.strip().rstrip("/") + "/local-snapshot"
    status_url = config.get("status_url")
    if isinstance(status_url, str) and status_url.strip():
        stripped = status_url.strip()
        if stripped.endswith("/status"):
            return stripped[: -len("/status")].rstrip("/") + "/local-snapshot"
        return stripped.rstrip("/") + "/local-snapshot"
    return ""


_SPOKEN_HISTORY_DEFAULT = Path("projects") / "sovits-control-bridge" / "logs" / "spoken-history.jsonl"
_SAFE_PROJECT_RE = re.compile(r"^[^/\\\x00-\x1f]{1,80}$")


def _resolve_spoken_history_path(config: dict, workspace_root: Path | None) -> Path | None:
    raw = config.get("spoken_history_path")
    if raw is False:
        return None
    if isinstance(raw, str) and raw.strip():
        return Path(raw.strip()).expanduser()
    if workspace_root:
        return Path(workspace_root) / _SPOKEN_HISTORY_DEFAULT
    return None


def _read_spoken_tail(path: Path, limit: int = 5, max_bytes: int = 65536) -> list[dict]:
    try:
        size = path.stat().st_size
        with path.open("rb") as f:
            f.seek(max(0, size - max_bytes))
            chunk = f.read().decode("utf-8", errors="replace")
    except OSError:
        return []
    records = []
    for line in chunk.splitlines()[-(limit * 2):]:
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if isinstance(obj, dict) and (obj.get("spoken_text") or obj.get("text")):
            records.append(obj)
    return records[-limit:]


def build_voice_bridge_session(records: list[dict]) -> dict | None:
    """Expose recent voice-bridge lines (agent final answers read aloud) as a pseudo local session."""
    if not records:
        return None

    def _label(rec: dict) -> str:
        source = str(rec.get("source") or "").strip()
        hint = str(rec.get("session_hint") or "").strip()
        return "@".join(x for x in (source, hint) if x)

    def _text(rec: dict) -> str:
        return " ".join(str(rec.get("spoken_text") or rec.get("text") or "").split())

    latest = records[-1]
    hint = str(latest.get("session_hint") or "").strip()
    project = hint if hint and ".." not in hint and _SAFE_PROJECT_RE.match(hint) else "Lounge"
    label = _label(latest)
    return {
        "session_id": "voice-bridge",
        "agent": "voice-bridge",
        "state": "idle",
        "project": project,
        "tool": label,
        "summary": (f"[{label}] " if label else "") + _text(latest),
        "active_hub": "",
        "updated_at": str(latest.get("ts") or ""),
        "history": [
            {"ts": str(r.get("ts") or ""), "state": "idle", "tool": _label(r), "summary": _text(r)}
            for r in records
        ],
    }

_SESSION_FIELDS =("state", "project", "tool", "summary", "active_hub", "updated_at", "history")
_TASK_FIELDS = (
    "id",
    "from_session",
    "target_agent",
    "project",
    "prompt_preview",
    "mode",
    "priority",
    "status",
    "claimed_by",
    "summary",
    "exit_code",
    "error",
    "created_at",
    "claimed_at",
    "started_at",
    "completed_at",
    "updated_at",
)


def build_muse_agent_links(muse_sessions: list[dict], muse_tasks: list[dict], local_sessions: list[dict]) -> list[dict]:
    """Synthesize delegation & hub-call links for Muse sessions and active tasks."""
    links = []
    seen = set()

    for session in muse_sessions:
        hub = session.get("active_hub")
        sid = session.get("session_id")
        if sid and hub in ("hub:mcp", "hub:skills", "hub:auth"):
            key = ("hub-call", sid, hub)
            if key not in seen:
                seen.add(key)
                tool = session.get("tool") or "muse-bridge"
                links.append(
                    {
                        "id": f"muse-hub:{sid}:{hub}",
                        "from_session": sid,
                        "to_hub": hub,
                        "type": "hub-call",
                        "label": f"Muse MCP · {tool}",
                    }
                )

    for task in muse_tasks:
        if task.get("status") not in ("pending", "claimed", "running"):
            continue
        from_sid = str(task.get("from_session") or "muse:default")
        if not from_sid.startswith("muse:"):
            from_sid = "muse:" + from_sid
        target_agent = task.get("target_agent") or ""
        project = task.get("project") or ""
        # Link to an active local session matching agent & project if present
        target_session = next(
            (
                s
                for s in local_sessions
                if s.get("agent") == target_agent and s.get("project") == project
            ),
            None,
        )
        if target_session:
            key = ("delegation", from_sid, target_session["session_id"])
            if key not in seen:
                seen.add(key)
                links.append(
                    {
                        "id": f"muse-task:{task.get('id', '')}",
                        "from_session": from_sid,
                        "to_session": target_session["session_id"],
                        "from_agent": "muse",
                        "to_agent": target_agent,
                        "type": "delegation",
                        "label": f"Muse 지시 · {target_agent} ({task.get('status')})",
                    }
                )
    return links


class MusePoller:
    def __init__(self, config_path: Path, timeout_sec: float = 3.0):
        self.config_path = Path(config_path)
        self.timeout_sec = timeout_sec
        self.poll_interval_sec = 10.0
        self._last_pushed_payload = None
        self._last_pushed_at = 0.0
        self._git_cache: dict[str, tuple[float, str]] = {}
        self._last_projects_payload = None
        self._last_projects_at = 0.0

    def push_project_map(self, workspace_root: Path | None, force: bool = False, interval_sec: float = 600.0) -> bool:
        """Upload the project map to D1 (local_projects) at most every interval_sec, sooner only when forced."""
        now = time.monotonic()
        if not force and self._last_projects_at and (now - self._last_projects_at) < interval_sec:
            return False
        try:
            config = json.loads(self.config_path.read_text(encoding="utf-8"))
            if not config.get("enabled") or config.get("sync_local_status") is False:
                return False
            if config.get("sync_project_map") is False:
                return False
            url = _bridge_base_url(config)
            has_token = bool(config.get("bearer_token"))
            if not url or not is_safe_muse_url(url, has_token):
                return False
            url += "/local-projects"
            worker_id = str((config.get("dispatch") or {}).get("worker_id") or "local-pc")[:80]
            payload = {"worker_id": worker_id, "projects": build_project_map(workspace_root)}
            self._last_projects_at = now  # also throttles retries after a failure
            if not force and payload == self._last_projects_payload:
                return False
            headers = {"Content-Type": "application/json", "User-Agent": "AgentVillage-MuseBridge/1.0"}
            if has_token:
                headers["Authorization"] = "Bearer " + config["bearer_token"]
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            with urlopen(Request(url, data=body, headers=headers, method="POST"), timeout=self.timeout_sec) as resp:
                json.load(resp)
            self._last_projects_payload = payload
            return True
        except (OSError, ValueError, TypeError, KeyError, AttributeError, UnicodeError, OverflowError):
            return False

    def _git_dirty_summary(self, workspace_root: Path | None, project: str) -> str:
        if not workspace_root or not project or project == "Lounge":
            return ""
        if "/" in project or "\\" in project or ".." in project:
            return ""
        now = time.monotonic()
        cached = self._git_cache.get(project)
        if cached and (now - cached[0]) < 15.0:
            return cached[1]
        proj_dir = (Path(workspace_root) / "projects" / project).resolve()
        if not (proj_dir / ".git").exists():
            self._git_cache[project] = (now, "")
            return ""
        try:
            proc = subprocess.run(
                ["git", "status", "--short"],
                cwd=str(proj_dir),
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=1.5,
                shell=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if proc.returncode != 0:
                summary = ""
            else:
                files = []
                for line in proc.stdout.splitlines():
                    if len(line) < 4:
                        continue
                    fname = line[3:].strip().strip('"')
                    if not fname or ".local." in fname.lower():
                        continue
                    files.append(fname)
                if not files:
                    summary = "clean"
                else:
                    shown = ", ".join(files[:5])
                    extra = f" (+{len(files) - 5})" if len(files) > 5 else ""
                    summary = f"{len(files)} changed: {shown}{extra}"[:240]
        except (OSError, subprocess.SubprocessError):
            summary = ""
        self._git_cache[project] = (now, summary)
        return summary

    def push_local_snapshot(
        self,
        local_sessions: list[dict],
        force: bool = False,
        workspace_root: Path | None = None,
    ) -> bool:
        """Mirror sanitized local agent sessions to Cloudflare D1 for remote Muse inspection."""
        try:
            config = json.loads(self.config_path.read_text(encoding="utf-8"))
            if not config.get("enabled") or config.get("sync_local_status") is False:
                return False
            url = _derive_snapshot_url(config)
            has_token = bool(config.get("bearer_token"))
            if not is_safe_muse_url(url, has_token):
                return False
            headers = {
                "Content-Type": "application/json",
                "User-Agent": "AgentVillage-MuseBridge/1.0",
            }
            if has_token:
                headers["Authorization"] = "Bearer " + config["bearer_token"]

            worker_id = str((config.get("dispatch") or {}).get("worker_id") or "local-pc")[:80]
            sessions_to_push = list(local_sessions)
            spoken_path = _resolve_spoken_history_path(config, workspace_root)
            voice_session = build_voice_bridge_session(_read_spoken_tail(spoken_path)) if spoken_path else None
            if voice_session:
                sessions_to_push.append(voice_session)
            sanitized = []
            for s in sessions_to_push:
                if not isinstance(s, dict) or not s.get("session_id") or s.get("agent") == "muse":
                    continue
                project = str(s.get("project") or "Lounge")[:80]
                raw_hist = s.get("history") if isinstance(s.get("history"), list) else []
                recent_history = []
                for h in raw_hist[-5:]:
                    if not isinstance(h, dict):
                        continue
                    recent_history.append(
                        {
                            "ts": str(h.get("ts") or "")[:64],
                            "state": str(h.get("state") or "idle")[:24],
                            "tool": str(h.get("tool") or "")[:60],
                            "summary": _redact_summary(h.get("summary") or "", 140),
                        }
                    )
                sanitized.append(
                    {
                        "session_id": str(s["session_id"])[:120],
                        "agent": str(s.get("agent") or "")[:40],
                        "state": str(s.get("state") or "idle")[:24],
                        "project": project,
                        "tool": str(s.get("tool") or "")[:80],
                        "summary": _redact_summary(s.get("summary") or "", 300),
                        "active_hub": str(s.get("active_hub") or "")[:40],
                        "recent_history": recent_history,
                        "git_dirty_summary": self._git_dirty_summary(workspace_root, project),
                        "updated_at": str(s.get("updated_at") or "")[:64],
                    }
                )
            # Keep the voice-bridge row first so the 50-session cap never drops it.
            sanitized.sort(key=lambda item: (item["session_id"] != "voice-bridge", item["session_id"]))
            payload = {"worker_id": worker_id, "sessions": sanitized[:50]}
            now = time.monotonic()
            if not force and payload == self._last_pushed_payload and (now - self._last_pushed_at) < 60.0:
                return False

            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            req = Request(url, data=body, headers=headers, method="POST")
            with urlopen(req, timeout=self.timeout_sec) as response:
                json.load(response)
            self._last_pushed_payload = payload
            self._last_pushed_at = now
            return True
        except (OSError, ValueError, TypeError, KeyError, AttributeError, UnicodeError, OverflowError):
            return False

    def poll_snapshot(self) -> dict:
        try:
            config = json.loads(self.config_path.read_text(encoding="utf-8"))
            if "poll_interval_sec" in config:
                self.poll_interval_sec = max(2.0, float(config["poll_interval_sec"]))
            if not config.get("enabled"):
                return {"sessions": [], "tasks": []}
            url = config["status_url"]
            has_token = bool(config.get("bearer_token"))
            if not is_safe_muse_url(url, has_token):
                return {"sessions": [], "tasks": []}
            headers = {"User-Agent": "AgentVillage-MuseBridge/1.0"}
            if has_token:
                headers["Authorization"] = "Bearer " + config["bearer_token"]
            with urlopen(Request(url, headers=headers), timeout=self.timeout_sec) as response:
                data = json.load(response)
            sessions = []
            for session in data.get("sessions", []):
                if not isinstance(session, dict) or not session.get("session_id"):
                    continue
                item = {key: session[key] for key in _SESSION_FIELDS if key in session}
                sid = str(session["session_id"])
                if sid in ("local-poller", "muse:local-poller"):
                    continue  # 하트비트 행: 마을 캐릭터로 그리지 않는다
                item.update(session_id=sid if sid.startswith("muse:") else "muse:" + sid, agent="muse")
                item.setdefault("state", "idle")
                item.setdefault("project", "Lounge")
                sessions.append(item)

            tasks = []
            for task in data.get("tasks", []):
                if not isinstance(task, dict) or not task.get("id"):
                    continue
                t_item = {key: task[key] for key in _TASK_FIELDS if key in task}
                from_sid = str(t_item.get("from_session") or "default")
                t_item["from_session"] = from_sid if from_sid.startswith("muse:") else "muse:" + from_sid
                tasks.append(t_item)

            return {"sessions": sessions, "tasks": tasks}
        except (OSError, ValueError, TypeError, KeyError, AttributeError, UnicodeError, OverflowError):
            return {"sessions": [], "tasks": []}

    def poll_once(self) -> list[dict]:
        return self.poll_snapshot()["sessions"]
