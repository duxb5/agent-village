"""Incrementally follow independent local agent sessions."""
import copy
import hashlib
import json
import os
import re
import sqlite3
import time
from contextlib import closing
from datetime import datetime, timezone
from itertools import combinations
from pathlib import Path

DEFAULT_SOURCES = {
    "claude": Path.home() / ".claude/projects",
    "codex": Path.home() / ".codex/sessions",
    "antigravity": [
        Path.home() / ".gemini/antigravity/brain",
        Path.home() / ".gemini/antigravity-cli/brain",
    ],
}

_SYSTEM_TAG_RE = re.compile(
    r"<(?:system-reminder|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>.*?</(?:system-reminder|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>|</?USER_REQUEST>",
    re.DOTALL | re.IGNORECASE,
)
# Keep a hub call visible briefly so fast follow-up tool calls do not hide it from the UI.
HUB_STICKY_SEC = 8.0
_PARENT_MSG_RE = re.compile(r'Message sent to \\?"([0-9a-f-]{36})\\?"', re.I)
_CHILD_CONV_RE = re.compile(r'\\?"conversationId\\?"\s*:\s*\\?"([0-9a-f-]{36})\\?"', re.I)


def _tool_calls(value):
    """Extract calls without interpreting ordinary message text as commands."""
    calls = []
    if isinstance(value, list):
        for item in value:
            calls.extend(_tool_calls(item))
    elif isinstance(value, dict):
        if value.get("type") in ("tool_use", "function_call") or "function" in value:
            call = value.get("function", value)
            if isinstance(call, dict):
                calls.append((str(call.get("name", "")), call.get("input", call.get("arguments", ""))))
        for key, item in value.items():
            if key not in ("input", "arguments", "function"):
                calls.extend(_tool_calls(item))
        if "tool_calls" in value and isinstance(value["tool_calls"], list):
            for call in value["tool_calls"]:
                if isinstance(call, dict) and "function" not in call and not call.get("type"):
                    calls.append((str(call.get("name", "")), call.get("input", call.get("arguments", ""))))
    return calls


def _classify_call(name, arguments):
    args = json.dumps(arguments, ensure_ascii=False) if not isinstance(arguments, str) else arguments
    text = (name + " " + args).casefold()
    if "bitwarden" in text:
        hub = "hub:auth"
    elif name.casefold() == "skill" or "skill.md" in text or ("read_file" in name.casefold() and re.search(r"(?:^|[/\\])skills(?:[/\\]|$)", args, re.I)):
        hub = "hub:skills"
    elif any(x in name.casefold() for x in ("mcp", "playwright", "browser_", "qmd", "figma", "chrome-devtools", "telegram", "pencil")):
        hub = "hub:mcp"
    else:
        hub = ""
    delegation = None
    if "invoke_subagent" in name.casefold():
        delegation = {"target_agent": "antigravity", "label": "서브에이전트 위임", "kind": "subagent"}
    else:
        for pattern, target, label in ((r"\bcodex(?:\.exe\b|\s+exec\b)", "codex", "Codex CLI 위임"),
                                       (r"\bclaude(?:\.exe\b|\s+--model\b)", "claude", "Claude CLI 리뷰/위임"),
                                       (r"\bagy\s+--model\b", "antigravity", "AGY CLI 병렬 위임")):
            if re.search(pattern, args, re.I):
                delegation = {"target_agent": target, "label": label, "kind": "cli-delegate"}
                break
    return hub, delegation


def _text(value):
    if isinstance(value, str):
        return _SYSTEM_TAG_RE.sub("", value)
    if isinstance(value, list):
        parts = []
        for x in value:
            if isinstance(x, dict) and x.get("type") == "tool_result":
                continue
            t = _text(x)
            if t:
                parts.append(t)
        return " ".join(parts)
    if isinstance(value, dict):
        if value.get("type") == "tool_result":
            return ""
        return _text(value.get("text", value.get("content", "")))
    return ""


def _parse_ts(raw, fallback_epoch):
    if isinstance(raw, str) and raw.strip():
        try:
            dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"), dt.timestamp()
        except ValueError:
            pass
    iso = datetime.fromtimestamp(fallback_epoch, timezone.utc).isoformat().replace("+00:00", "Z")
    return iso, fallback_epoch


class SessionWatcher:
    def __init__(self, sources: dict[str, Path], project_names: list[str], idle_expire_sec: int = 900, codex_db_path: Path | None = None,
                 discover_repos: bool = False):
        self.sources = {
            k: ([Path(p) for p in v] if isinstance(v, (list, tuple)) else [Path(v)])
            for k, v in sources.items()
        }
        self.project_names = sorted(project_names, key=len, reverse=True)
        self.idle_expire_sec = idle_expire_sec
        # D1: rooms for Git repos that agent sessions run in, wherever they live (name -> repo root).
        self.discover_repos = discover_repos
        self.discovered_repos = {}
        self.discover_ignore = set()  # normcase paths that are containers, not rooms (workspace root, project roots)
        self.discover_ignore_under = []  # normcase folders whose inner repos are tooling (e.g. AgentWorkspace/vendor/*), not rooms
        self._git_root_cache = {}
        self.offsets = {}
        self.sessions = {}
        self.activity = {}
        self.delegation_times = {}
        self.hub_times = {}
        self.codex_db_path = Path(codex_db_path) if codex_db_path is not None else Path.home() / ".codex/state_5.sqlite"
        self.db_edges = []
        self.conv_to_sid = {}
        self.parent_conv_by_sid = {}
        self.parent_conv_by_child_conv = {}
        self.agy_edges = []
        self._worktree_cache = {}

    def _id(self, agent, path):
        stem = path.parents[2].name if agent == "antigravity" and path.name == "transcript.jsonl" else path.stem
        norm = os.path.normcase(os.path.abspath(str(path).removeprefix("\\\\?\\")))
        suffix = hashlib.sha256(norm.encode("utf-8")).hexdigest()[:8]
        return f"{agent}:{stem}-{suffix}"

    def _match_project_hint(self, hint):
        raw = str(hint).casefold().replace("\\", "/")
        if raw.startswith("//?/"):
            raw = raw[4:]
        segments = [seg for seg in raw.split("/") if seg]
        for i, segment in enumerate(segments[:-1]):
            if segment == "projects":
                for name in self.project_names:
                    if segments[i + 1] == name.casefold():
                        return name
        for name in self.project_names:
            target = name.casefold()
            if target in segments:
                return name
        # Fallback for Claude encoded project dir names (e.g. C--Users-jun-AgentWorkspace-projects-Agent-visualization)
        normalized = raw.replace("-", " ").replace("_", " ")
        for name in self.project_names:
            norm_name = name.casefold().replace("-", " ").replace("_", " ")
            if f"projects {norm_name}" in normalized:
                return name
        return None

    def _worktree_project(self, hint):
        """Resolve a Git worktree path (or subdirectory) to its main repo project."""
        raw = str(hint).strip()
        if raw.startswith(("\\\\?\\", "//?/")):
            raw = raw[4:]
        if not raw or "\n" in raw or "\r" in raw or "\0" in raw:
            return None
        if raw.startswith(("http://", "https://", "git@", "ssh://", "\\\\", "//")):
            return None
        if not os.path.isabs(raw):
            return None
        cache_key = os.path.normcase(raw)
        if cache_key in self._worktree_cache:
            return self._worktree_cache[cache_key]

        matched = None
        try:
            cur = Path(raw)
            for _ in range(5):
                git_entry = cur / ".git"
                if git_entry.is_dir():
                    break
                if git_entry.is_file():
                    with git_entry.open("r", encoding="utf-8", errors="replace") as f:
                        first_line = f.readline().strip()
                    if first_line.lower().startswith("gitdir:"):
                        gitdir_raw = first_line[7:].strip()
                        if gitdir_raw:
                            gitdir_path = Path(gitdir_raw)
                            if not gitdir_path.is_absolute() and not gitdir_raw.startswith(("/", "\\")):
                                gitdir_str = os.path.normpath(str(git_entry.parent / gitdir_path))
                            else:
                                gitdir_str = os.path.normpath(gitdir_raw)
                            repo_root = re.split(r"[/\\]\.git(?:[/\\]|$)", gitdir_str, maxsplit=1)[0]
                            matched = self._match_project_hint(repo_root)
                    break
                parent = cur.parent
                if parent == cur:
                    break
                cur = parent
        except OSError:
            matched = None

        if matched:
            if len(self._worktree_cache) >= 512:
                self._worktree_cache.clear()
            self._worktree_cache[cache_key] = matched
        return matched

    def _project(self, hint):
        if not hint:
            return None
        return self._match_project_hint(hint) or self._worktree_project(hint)

    def _git_root(self, hint):
        """Top-level folder of the Git repo containing an absolute path (main repo for worktrees)."""
        raw = str(hint).strip()
        if raw.startswith(("\\\\?\\", "//?/")):
            raw = raw[4:]
        if not raw or "\n" in raw or "\r" in raw or "\0" in raw or not os.path.isabs(raw):
            return None
        key = os.path.normcase(raw)
        if key in self._git_root_cache:
            return self._git_root_cache[key]
        found = None
        try:
            cur = Path(raw)
            home = Path.home()
            for _ in range(40):
                entry = cur / ".git"
                if entry.is_dir():
                    found = cur
                    break
                if entry.is_file():
                    first = entry.read_text(encoding="utf-8", errors="replace").splitlines()[:1]
                    gitdir = first[0][7:].strip() if first and first[0].lower().startswith("gitdir:") else ""
                    if gitdir:
                        gitdir_path = Path(gitdir) if os.path.isabs(gitdir) else (cur / gitdir)
                        main = re.split(r"[/\\]\.git(?:[/\\]|$)", os.path.normpath(str(gitdir_path)), maxsplit=1)[0]
                        found = Path(main)
                    else:
                        found = cur
                    break
                if cur.parent == cur:
                    break
                cur = cur.parent
            if found is not None and os.path.normcase(str(found)) == os.path.normcase(str(home)):
                found = None  # a dotfiles repo at home is not a project room
        except OSError:
            found = None
        if len(self._git_root_cache) >= 512:
            self._git_root_cache.clear()
        self._git_root_cache[key] = found
        return found

    def _discover(self, hint):
        """Map a session cwd to a room named after its Git top-level folder (D1)."""
        if not self.discover_repos or not hint:
            return None
        root = self._git_root(hint)
        norm = os.path.normcase(str(root)) if root is not None else ""
        if root is None or not root.name or norm in self.discover_ignore:
            return None
        if any(norm.startswith(base.rstrip("\\/") + os.sep) for base in self.discover_ignore_under):
            return None
        name = root.name
        existing = next((n for n in self.project_names if n.casefold() == name.casefold()), None)
        if existing:
            return existing
        self.discovered_repos[name] = root
        self.project_names = sorted([*self.project_names, name], key=len, reverse=True)
        return name

    def _repo_project(self, hint):
        if isinstance(hint, dict):
            return next((match for key in ("git_origin_url", "url", "origin", "name", "repo")
                         if hint.get(key) and (match := self._repo_project(hint[key]))), None)
        if not isinstance(hint, str):
            return None
        repo = hint.strip().rstrip("/").replace("\\", "/").rsplit("/", 1)[-1].rsplit(":", 1)[-1]
        repo = re.sub(r"\.git$", "", repo, flags=re.IGNORECASE)
        normalized = re.sub(r"[\s_-]+", "", repo).casefold()
        if not normalized:
            return None
        return next((name for name in self.project_names
                       if re.sub(r"[\s_-]+", "", name).casefold() == normalized), None)

    def _record(self, agent, path, obj, sid):
        if not isinstance(obj, dict):
            return None
        payload = obj.get("payload") if isinstance(obj.get("payload"), dict) else {}
        message = obj.get("message") if isinstance(obj.get("message"), dict) else {}
        kind = str(payload.get("type") or obj.get("type") or "").lower()
        role = str(payload.get("role") or message.get("role") or "").lower()
        content = _text(payload.get("message") or payload.get("content") or message.get("content") or obj.get("content") or obj.get("summary") or "")
        tool = payload.get("name") or obj.get("tool") or ""
        blocks = message.get("content", [])
        if isinstance(blocks, list):
            for block in blocks:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    tool = block.get("name", "")
        tool_result = isinstance(blocks, list) and any(isinstance(block, dict) and block.get("type") == "tool_result" for block in blocks)
        calls = obj.get("tool_calls") or []
        if calls and not tool and isinstance(calls, list) and isinstance(calls[0], dict):
            tool = calls[0].get("name", "")
        tool_event = bool(tool or calls or tool_result or kind in ("function_call", "function_call_output", "tool_result", "tool_use", "generic"))
        level = str(obj.get("level") or payload.get("level") or "").upper()
        stop_reason = str(message.get("stop_reason") or payload.get("stop_reason") or "").lower()
        if not tool_event and (kind in ("error", "system_error", "agent_error") or level == "ERROR" and (kind in ("system", "agent", "log") or obj.get("type") in ("system", "agent"))):
            state = "error"
        elif kind in ("approval_required", "permission_request", "input_required", "waiting", "request_user_input"):
            state = "waiting"
        elif tool_event:
            state = "building"
        elif kind in ("user", "user_input", "user_message") or role == "user":
            state = "thinking"
        elif kind in ("task_complete", "turn_complete", "completed") or payload.get("phase") == "final" or stop_reason == "end_turn" or (kind == "planner_response" and obj.get("status") == "DONE"):
            state = "idle"
        elif kind in ("assistant", "agent_message", "planner_response", "reasoning") or role == "assistant":
            state = "thinking"
        elif kind in ("session_meta", "turn_context"):
            state = None
        else:
            return None
        previous = self.sessions.get(sid, {})
        project = next((match for hint in (obj.get("cwd"), payload.get("cwd"), obj.get("path"), payload.get("path")) if hint and (match := self._project(hint))), None)
        if not project:
            project = next((match for hint in (obj.get("git_origin_url"), payload.get("git_origin_url"), obj.get("repo"), payload.get("repo")) if hint and (match := self._repo_project(hint))), None)
        if not project:
            project = next((match for hint in (obj.get("cwd"), payload.get("cwd")) if hint and (match := self._discover(hint))), None)
        if agent == "antigravity":
            conv_id = path.parents[2].name if path.name == "transcript.jsonl" else path.stem
            self.conv_to_sid[conv_id] = sid
            serialized = json.dumps(obj, ensure_ascii=False).replace("\\\\", "/")
            parent_match = _PARENT_MSG_RE.search(serialized)
            if parent_match and parent_match.group(1) != conv_id:
                self.parent_conv_by_sid[sid] = parent_match.group(1)
            for child_match in _CHILD_CONV_RE.finditer(serialized):
                if child_match.group(1) != conv_id:
                    self.parent_conv_by_child_conv[child_match.group(1)] = conv_id
            if not project:
                for match in re.finditer(r"projects[/\\]+([^/\\\"'\n\r<>|]+)", serialized, re.I):
                    project = next((name for name in self.project_names if name.casefold() == match.group(1).casefold()), None)
                    if project:
                        break
        project = project or self._project(path) or previous.get("project", "Lounge")
        summary = " ".join(content.split())[:240] or previous.get("summary", "")
        raw_ts = obj.get("timestamp") or obj.get("created_at") or payload.get("timestamp")
        now_iso, ts_epoch = _parse_ts(raw_ts, time.time())
        parsed_calls = _tool_calls(obj)
        if tool and not parsed_calls:
            parsed_calls = [(str(tool), payload.get("arguments", payload.get("input", obj.get("arguments", obj.get("input", "")))))]
        active_hub, delegation = "", None
        for call_name, arguments in parsed_calls:
            hub, found = _classify_call(call_name, arguments)
            active_hub = hub or active_hub
            delegation = found or delegation
            if call_name:
                tool = call_name
        active_tool_target = str(tool) if active_hub else ""
        final_state = state or previous.get("state", "idle")
        if active_hub:
            self.hub_times[sid] = ts_epoch
        elif final_state == "idle":
            self.hub_times.pop(sid, None)
        elif previous.get("active_hub") and sid in self.hub_times and 0 <= ts_epoch - self.hub_times[sid] < HUB_STICKY_SEC:
            active_hub = previous["active_hub"]
            active_tool_target = previous.get("active_tool_target", "")
        if delegation:
            self.delegation_times[sid] = ts_epoch
        elif ts_epoch - self.delegation_times.get(sid, 0) < 300:
            delegation = previous.get("delegating_to")
        history = list(previous.get("history", []))
        if state is not None:
            history.append({"ts": now_iso, "state": state, "tool": str(tool), "summary": summary})
        return {"session_id": sid, "agent": agent, "state": final_state, "project": project, "tool": str(tool), "summary": summary, "updated_at": now_iso, "history": history[-12:], "active_hub": active_hub, "active_tool_target": active_tool_target, "delegating_to": delegation}, ts_epoch

    def poll_once(self) -> list[dict]:
        events = []
        now = time.time()
        rows, edges = [], []
        if "codex" in self.sources and self.codex_db_path.is_file():
            try:
                with closing(sqlite3.connect(self.codex_db_path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1.0)) as db:
                    columns = {row[1] for row in db.execute("PRAGMA table_info(threads)")}
                    origin_column = "git_origin_url" if "git_origin_url" in columns else "NULL"
                    rows = db.execute(f"SELECT id, rollout_path, updated_at, cwd, name, title, model, originator, {origin_column} FROM threads WHERE archived = 0 AND updated_at >= ? ORDER BY updated_at DESC LIMIT 20", (now - 1800,)).fetchall()
                    try:
                        edges = db.execute("SELECT parent_thread_id, child_thread_id, status FROM thread_spawn_edges").fetchall()
                    except sqlite3.Error:
                        pass
            except (sqlite3.Error, OSError, ValueError):
                pass
        db_paths = {Path(row[1]): row for row in rows if row[1] and Path(row[1]).is_file()}
        for agent, roots in self.sources.items():
            paths = []
            for root in roots:
                if not root.exists():
                    continue
                paths.extend(root.glob("*/.system_generated/logs/transcript.jsonl") if agent == "antigravity" else root.rglob("*.jsonl"))
            if agent == "codex":
                paths = list(dict.fromkeys(paths + list(db_paths)))
            for path in paths:
                try:
                    stat = path.stat()
                    if now - stat.st_mtime > 1800 and not (agent == "codex" and path in db_paths):
                        continue
                    offset = self.offsets.get(path, 0)
                    if stat.st_size < offset:
                        offset = 0
                    with path.open("rb") as f:
                        f.seek(offset)
                        while True:
                            line = f.readline()
                            if not line or not line.endswith(b"\n"):
                                break
                            offset = f.tell()
                            try:
                                record = json.loads(line)
                            except (ValueError, UnicodeError):
                                continue
                            sid = self._id(agent, path)
                            parsed = self._record(agent, path, record, sid)
                            if parsed is not None:
                                session, ts_epoch = parsed
                                self.sessions[sid] = session
                                self.activity[sid] = max(ts_epoch, stat.st_mtime)
                                events.append({"event": "session_upsert", **copy.deepcopy(session)})
                    self.offsets[path] = offset
                except OSError:
                    continue
        thread_sessions = {}
        for thread_id, rollout, updated, cwd, name, title, model, originator, git_origin_url in rows:
            try:
                updated_epoch = float(updated)
                if updated_epoch > 1e12:
                    updated_epoch /= 1000.0
            except (TypeError, ValueError):
                updated_epoch = now
            path = Path(rollout) if rollout else None
            sid = self._id("codex", path) if path in db_paths else f"codex:{thread_id}-db"
            thread_sessions[thread_id] = sid
            previous = self.sessions.get(sid, {})
            iso, _ = _parse_ts(None, updated_epoch)
            session = {"session_id": sid, "agent": "codex", "state": previous.get("state", "thinking" if now - updated_epoch <= 120 else "idle"), "project": self._project(cwd or "") or self._repo_project(git_origin_url) or self._discover(cwd) or previous.get("project", "Lounge"), "tool": previous.get("tool", ""), "summary": previous.get("summary") or name or title or "", "updated_at": iso, "history": previous.get("history", []), "active_hub": previous.get("active_hub", ""), "active_tool_target": previous.get("active_tool_target", ""), "delegating_to": previous.get("delegating_to")}
            if not previous or path not in db_paths:
                session["state"] = "thinking" if now - updated_epoch <= 120 else "idle"
            if session != previous:
                self.sessions[sid] = session
                events.append({"event": "session_upsert", **copy.deepcopy(session)})
            self.activity[sid] = max(self.activity.get(sid, 0), updated_epoch)
        self.db_edges = [(thread_sessions[p], thread_sessions[c], status) for p, c, status in edges if p in thread_sessions and c in thread_sessions]
        agy_edges = []
        sid_to_conv = {sid: conv for conv, sid in self.conv_to_sid.items()}
        for sid, session in list(self.sessions.items()):
            if session.get("agent") != "antigravity":
                continue
            conv_id = sid_to_conv.get(sid, "")
            parent_conv = self.parent_conv_by_sid.get(sid) or self.parent_conv_by_child_conv.get(conv_id)
            parent_sid = self.conv_to_sid.get(parent_conv) if parent_conv else None
            if parent_sid and parent_sid in self.sessions and parent_sid != sid:
                agy_edges.append((parent_sid, sid, "서브에이전트"))
                parent_proj = self.sessions[parent_sid].get("project")
                if session.get("project") == "Lounge" and parent_proj and parent_proj != "Lounge":
                    session["project"] = parent_proj
                    events.append({"event": "session_upsert", **copy.deepcopy(session)})
        self.agy_edges = agy_edges
        for sid, last in list(self.activity.items()):
            if sid not in thread_sessions.values() and now - last >= self.idle_expire_sec:
                del self.activity[sid]
                del self.sessions[sid]
                self.delegation_times.pop(sid, None)
                self.hub_times.pop(sid, None)
                self.parent_conv_by_sid.pop(sid, None)
                events.append({"event": "session_removed", "session_id": sid})
        return events

    def get_snapshot(self) -> dict:
        sessions = copy.deepcopy(list(self.sessions.values()))
        links = []
        present = {s["session_id"] for s in sessions}
        for parent, child, status in self.db_edges:
            if parent in present and child in present:
                links.append({"id": "delegation:db:" + parent + ":" + child, "from_session": parent, "to_session": child, "from_agent": "codex", "to_agent": "codex", "type": "delegation", "label": str(status or "delegation")})
        for parent, child, label in self.agy_edges:
            if parent in present and child in present:
                links.append({"id": "delegation:agy:" + parent + ":" + child, "from_session": parent, "to_session": child, "from_agent": "antigravity", "to_agent": "antigravity", "type": "delegation", "label": label})
        now = time.time()
        active = [s for s in sessions if s.get("state") in ("building", "thinking", "waiting")]
        for session in sessions:
            sid = session["session_id"]
            delegation = session.get("delegating_to")
            if delegation and now - self.delegation_times.get(sid, 0) >= 300:
                session["delegating_to"] = delegation = None
            if delegation:
                candidates = [s for s in active if s["session_id"] != sid and s["agent"] == delegation["target_agent"]]
                candidates.sort(key=lambda s: (s.get("project") == session.get("project"), self.activity.get(s["session_id"], 0)), reverse=True)
                target = candidates[0] if candidates else None
                links.append({"id": "delegation:" + sid, "from_session": sid, "to_session": target["session_id"] if target else None, "from_agent": session["agent"], "to_agent": delegation["target_agent"], "type": "delegation", "label": delegation["label"]})
            if session.get("active_hub") and session.get("state") in ("building", "thinking"):
                links.append({"id": "hub-call:" + sid, "from_session": sid, "to_hub": session["active_hub"], "type": "hub-call", "label": session.get("tool") or session["active_hub"]})
        for left, right in combinations(sorted(active, key=lambda s: s["session_id"]), 2):
            project = left.get("project")
            if project and project != "Lounge" and project == right.get("project"):
                links.append({"id": "co-work:" + left["session_id"] + ":" + right["session_id"], "from_session": left["session_id"], "to_session": right["session_id"], "project": project, "type": "co-work", "label": f"{project} 공동작업"})
        return {"sessions": sessions, "agent_links": links}
