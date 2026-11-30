"""Optional, failure-isolated Muse bridge adapter."""
import json
import re
import subprocess
import time
from pathlib import Path
from urllib.request import Request, urlopen

_SECRET_PATTERNS = re.compile(
    r"(?:Bearer\s+[A-Za-z0-9._-]{16,}|(?:sk|ghp|gho|xoxb|xoxp|AIza)[A-Za-z0-9_-]{12,})",
    re.IGNORECASE,
)


def _redact_summary(text: str, max_len: int = 180) -> str:
    if not isinstance(text, str):
        return ""
    cleaned = _SECRET_PATTERNS.sub("[REDACTED]", text).strip()
    return cleaned[:max_len]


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

_SESSION_FIELDS = ("state", "project", "tool", "summary", "active_hub", "updated_at", "history")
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
            if not isinstance(url, str) or not url.startswith(("http://", "https://")):
                return False
            is_local_http = url.startswith(("http://127.0.0.1", "http://localhost"))
            headers = {
                "Content-Type": "application/json",
                "User-Agent": "AgentVillage-MuseBridge/1.0",
            }
            if config.get("bearer_token"):
                if not url.startswith("https://") and not is_local_http:
                    return False
                headers["Authorization"] = "Bearer " + config["bearer_token"]

            worker_id = str((config.get("dispatch") or {}).get("worker_id") or "local-pc")[:80]
            sanitized = []
            for s in local_sessions:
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
            sanitized.sort(key=lambda item: item["session_id"])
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
            if not isinstance(url, str) or not url.startswith(("http://", "https://")):
                return {"sessions": [], "tasks": []}
            is_local_http = url.startswith(("http://127.0.0.1", "http://localhost"))
            headers = {"User-Agent": "AgentVillage-MuseBridge/1.0"}
            if config.get("bearer_token"):
                if not url.startswith("https://") and not is_local_http:
                    return {"sessions": [], "tasks": []}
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
