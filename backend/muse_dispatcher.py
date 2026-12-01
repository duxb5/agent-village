"""Outbound polling task dispatcher: executes Muse-queued tasks on local CLIs."""
import argparse
import inspect
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen

from backend.muse_poller import is_safe_muse_url, redact_text

VALID_AGENTS = ("claude", "codex", "antigravity")
VALID_MODES = ("workspace_write", "read_only")

_SAFE_TASK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
MAX_RUN_LOG_BYTES = 512 * 1024
MAX_RUN_LINE_CHARS = 8192
MAX_RUN_LOG_FILES = 100
MAX_FINAL_OUTPUT_BYTES = 128 * 1024


def _accepts_on_line(func) -> bool:
    """True when the runner takes an `on_line` keyword (or **kwargs) for streaming output."""
    try:
        params = inspect.signature(func).parameters.values()
    except (TypeError, ValueError):
        return False
    return any(p.name == "on_line" or p.kind is inspect.Parameter.VAR_KEYWORD for p in params)


def is_safe_task_id(task_id: str) -> bool:
    return isinstance(task_id, str) and bool(_SAFE_TASK_ID_RE.match(task_id))


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _truncate_utf8(text: str, max_bytes: int) -> str:
    raw = text.encode("utf-8")
    if len(raw) <= max_bytes:
        return text
    return raw[:max_bytes].decode("utf-8", errors="ignore")


def _coerce_text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


class TaskRunLog:
    """Append-only JSONL run log per Muse task under <config_dir>/muse-runs/<task_id>.jsonl."""

    def __init__(
        self,
        runs_dir: Path,
        max_bytes: int = MAX_RUN_LOG_BYTES,
        max_line_chars: int = MAX_RUN_LINE_CHARS,
        max_files: int = MAX_RUN_LOG_FILES,
    ):
        self.runs_dir = Path(runs_dir)
        self.max_bytes = max_bytes
        self.max_line_chars = max_line_chars
        self.max_files = max_files
        self._lock = threading.Lock()
        self._active: dict[str, dict] = {}

    def _path_for(self, task_id: str) -> Path | None:
        if not is_safe_task_id(task_id):
            return None
        root = self.runs_dir.resolve()
        target = (root / f"{task_id}.jsonl").resolve()
        if not target.is_relative_to(root) or target.parent != root:
            return None
        return target

    def _prune_locked(self) -> int:
        try:
            entries = []
            for p in self.runs_dir.glob("*.jsonl"):
                try:
                    entries.append((p.stat().st_mtime_ns, p))
                except OSError:
                    continue
        except OSError:
            return 0
        if len(entries) <= self.max_files:
            return 0
        entries.sort(key=lambda item: item[0], reverse=True)
        removed = 0
        for _, path in entries[self.max_files :]:
            if path.stem in self._active:
                continue
            try:
                path.unlink()
                removed += 1
            except OSError:
                pass
        return removed

    def prune(self) -> int:
        with self._lock:
            return self._prune_locked()

    def start(self, task_id: str, meta: dict | None = None) -> bool:
        path = self._path_for(task_id)
        if path is None:
            return False
        raw_meta = meta if isinstance(meta, dict) else {}
        clean_meta: dict = {}
        for k, v in raw_meta.items():
            if isinstance(v, str):
                clean_meta[k] = redact_text(v)[:4000]
            elif isinstance(v, (int, float, bool)) or v is None:
                clean_meta[k] = v
        record = {"type": "meta", "ts": _utc_now(), "task_id": task_id, **clean_meta}
        encoded = (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8")
        with self._lock:
            try:
                self.runs_dir.mkdir(parents=True, exist_ok=True)
                with open(path, "wb") as fh:
                    fh.write(encoded)
                self._active[task_id] = {"bytes": len(encoded), "truncated": False}
            except OSError:
                return False
            self._prune_locked()
        return True

    def append(self, task_id: str, stream: str, text: str) -> bool:
        path = self._path_for(task_id)
        if path is None:
            return False
        stream_name = "stderr" if stream == "stderr" else "stdout"
        cleaned = redact_text(_coerce_text(text)).rstrip("\r\n")
        if len(cleaned) > self.max_line_chars:
            cleaned = cleaned[: self.max_line_chars] + "…"
        record = {"type": "line", "ts": _utc_now(), "stream": stream_name, "text": cleaned}
        encoded = (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8")
        with self._lock:
            state = self._active.get(task_id)
            if state is None:
                try:
                    existing_size = path.stat().st_size if path.is_file() else 0
                except OSError:
                    existing_size = 0
                state = {"bytes": existing_size, "truncated": False}
                self._active[task_id] = state
            if state["truncated"]:
                return False
            if state["bytes"] + len(encoded) > self.max_bytes:
                trunc_rec = {
                    "type": "truncated",
                    "ts": _utc_now(),
                    "reason": f"max_bytes ({self.max_bytes}) reached",
                }
                trunc_encoded = (json.dumps(trunc_rec, ensure_ascii=False) + "\n").encode("utf-8")
                try:
                    self.runs_dir.mkdir(parents=True, exist_ok=True)
                    with open(path, "ab") as fh:
                        fh.write(trunc_encoded)
                    state["bytes"] += len(trunc_encoded)
                except OSError:
                    pass
                state["truncated"] = True
                return False
            try:
                self.runs_dir.mkdir(parents=True, exist_ok=True)
                with open(path, "ab") as fh:
                    fh.write(encoded)
                state["bytes"] += len(encoded)
                return True
            except OSError:
                return False

    def finish(self, task_id: str, payload: dict) -> bool:
        path = self._path_for(task_id)
        if path is None:
            return False
        raw = payload if isinstance(payload, dict) else {}
        output = _truncate_utf8(redact_text(_coerce_text(raw.get("output"))), MAX_FINAL_OUTPUT_BYTES)
        summary = redact_text(_coerce_text(raw.get("summary")))[:1000]
        error = redact_text(_coerce_text(raw.get("error")))[:4000]
        record: dict = {
            "type": "final",
            "ts": _utc_now(),
            "status": raw.get("status"),
            "exit_code": raw.get("exit_code"),
            "summary": summary,
            "output": output,
            "error": error,
        }
        if raw.get("resumable"):
            record["resumable"] = True
        if raw.get("session_note"):
            record["session_note"] = redact_text(_coerce_text(raw.get("session_note")))[:1000]
        encoded = (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8")
        with self._lock:
            try:
                self.runs_dir.mkdir(parents=True, exist_ok=True)
                with open(path, "ab") as fh:
                    fh.write(encoded)
                ok = True
            except OSError:
                ok = False
            self._active.pop(task_id, None)
        return ok

    def read(self, task_id: str, offset: int = 0) -> dict | None:
        path = self._path_for(task_id)
        if path is None or not path.is_file():
            return None
        try:
            start = max(0, int(offset))
        except (TypeError, ValueError):
            start = 0
        meta = None
        final = None
        truncated = False
        all_events: list[dict] = []
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as fh:
                for raw_line in fh:
                    raw_line = raw_line.strip()
                    if not raw_line:
                        continue
                    try:
                        rec = json.loads(raw_line)
                    except ValueError:
                        continue
                    if not isinstance(rec, dict):
                        continue
                    kind = rec.get("type")
                    if kind == "meta":
                        meta = rec
                    elif kind == "line":
                        all_events.append(rec)
                    elif kind == "truncated":
                        truncated = True
                    elif kind == "final":
                        final = rec
        except OSError:
            return None
        return {
            "task_id": task_id,
            "meta": meta,
            "events": all_events[start:],
            "final": final,
            "next_offset": len(all_events),
            "truncated": truncated,
        }


def _is_safe_url(url: str, has_token: bool) -> bool:
    return is_safe_muse_url(url, has_token)


def _derive_base_url(config: dict) -> str:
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


def _fallback_cli_paths(agent: str) -> list[Path]:
    home = Path.home()
    local_app = Path(os.environ.get("LOCALAPPDATA") or (home / "AppData/Local"))
    if agent == "codex":
        paths = []
        codex_bin = local_app / "OpenAI/Codex/bin"
        if codex_bin.is_dir():
            exes = sorted(
                codex_bin.glob("*/codex.exe"),
                key=lambda p: p.stat().st_mtime,
                reverse=True,
            )
            paths.extend(exes)
        paths.append(home / ".codex/.sandbox-bin/codex.exe")
        return paths
    if agent == "claude":
        return [home / ".local/bin/claude.exe", home / ".local/bin/claude"]
    if agent == "antigravity":
        return [local_app / "agy/bin/agy.exe", home / ".local/bin/agy"]
    return []


def _resolve_cli(agent: str, cli_paths: dict | None = None) -> str | None:
    if isinstance(cli_paths, dict):
        override = cli_paths.get(agent)
        if isinstance(override, str) and override.strip() and Path(override.strip()).is_file():
            return override.strip()
    candidates = {
        "claude": ("claude", "claude.exe"),
        "codex": ("codex", "codex.cmd", "codex.exe"),
        "antigravity": ("agy", "agy.exe"),
    }.get(agent, ())
    for name in candidates:
        found = shutil.which(name)
        if found:
            return found
    for path in _fallback_cli_paths(agent):
        if path.is_file():
            return str(path)
    return None


def build_agent_command(
    agent: str,
    prompt: str,
    mode: str = "workspace_write",
    cli_resolver=_resolve_cli,
    cli_paths: dict | None = None,
    session: dict | None = None,
) -> list[str]:
    """session (optional): {"new_id": uuid} starts a named claude session, {"resume_id": id} resumes
    a claude/codex session, {"last_message_file": path} makes codex write its final answer there."""
    if agent not in VALID_AGENTS:
        raise ValueError(f"Unsupported agent: {agent}")
    if mode not in VALID_MODES:
        raise ValueError(f"Unsupported mode: {mode}")
    try:
        exe = cli_resolver(agent, cli_paths) if cli_paths is not None else cli_resolver(agent)
    except TypeError:
        exe = cli_resolver(agent)
    if not exe:
        raise FileNotFoundError(f"Local CLI for '{agent}' not found on PATH")
    session = session or {}
    if agent == "claude":
        perm = "acceptEdits" if mode == "workspace_write" else "plan"
        cmd = [exe, "-p", prompt, "--permission-mode", perm]
        if session.get("resume_id"):
            cmd += ["--resume", str(session["resume_id"])]
        elif session.get("new_id"):
            cmd += ["--session-id", str(session["new_id"])]
        return cmd
    if agent == "codex":
        sandbox = "workspace-write" if mode == "workspace_write" else "read-only"
        if not session:
            return [exe, "exec", "-s", sandbox, prompt]
        extra = ["--json"]
        if session.get("last_message_file"):
            extra += ["-o", str(session["last_message_file"])]
        if session.get("resume_id"):
            # `exec resume` has no -s flag; the sandbox goes through a config override.
            return [exe, "exec", "resume", *extra, "-c", f'sandbox_mode="{sandbox}"', str(session["resume_id"]), prompt]
        return [exe, "exec", "-s", sandbox, *extra, prompt]
    if agent == "antigravity":
        agy_mode = "accept-edits" if mode == "workspace_write" else "plan"
        cmd = [exe, "-p", prompt, "--mode", agy_mode]
        if mode == "workspace_write":
            # 헤드리스(-p)에서는 command 권한 프롬프트에 답할 수 없어 자동 거부된다.
            # 디스패처가 띄우는 쓰기 모드 실행에만 적용하고 read_only(plan)에는 넣지 않는다.
            cmd.append("--dangerously-skip-permissions")
        return cmd
    raise ValueError(f"Unsupported agent: {agent}")


def _decode_output_line(raw: bytes) -> str:
    """Decode a subprocess output line as UTF-8, falling back to CP949 on Windows."""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        if os.name == "nt":
            try:
                return raw.decode("cp949")
            except UnicodeDecodeError:
                pass
        return raw.decode("utf-8", errors="replace")


def _subprocess_utf8_env(base_env: dict[str, str] | None = None) -> dict[str, str]:
    env = dict(os.environ if base_env is None else base_env)
    env.setdefault("PYTHONUTF8", "1")
    env.setdefault("PYTHONIOENCODING", "utf-8")
    if os.name == "nt":
        env.setdefault("WSL_UTF8", "1")
    return env


def default_subprocess_runner(
    cmd: list[str], cwd: Path, timeout_sec: float, on_line=None
) -> tuple[int, str, str]:
    proc = subprocess.Popen(
        cmd,
        cwd=str(cwd),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        shell=False,
        env=_subprocess_utf8_env(),
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    stdout_buf: list[str] = []
    stderr_buf: list[str] = []

    def _reader(pipe, stream_name: str, buf: list[str]) -> None:
        try:
            for raw_line in iter(pipe.readline, b""):
                line = _decode_output_line(raw_line).replace("\r\n", "\n")
                buf.append(line)
                if callable(on_line):
                    try:
                        on_line(stream_name, line)
                    except Exception:
                        pass
        except (OSError, ValueError):
            pass
        finally:
            try:
                pipe.close()
            except OSError:
                pass

    t_out = threading.Thread(target=_reader, args=(proc.stdout, "stdout", stdout_buf), daemon=True)
    t_err = threading.Thread(target=_reader, args=(proc.stderr, "stderr", stderr_buf), daemon=True)
    t_out.start()
    t_err.start()

    try:
        proc.wait(timeout=timeout_sec)
    except subprocess.TimeoutExpired:
        if os.name == "nt":
            try:
                subprocess.run(
                    ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=5,
                    shell=False,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except (OSError, subprocess.SubprocessError):
                pass
        try:
            proc.kill()
        except OSError:
            pass
        try:
            proc.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            pass
        t_out.join(timeout=2.0)
        t_err.join(timeout=2.0)
        raise subprocess.TimeoutExpired(
            cmd,
            timeout_sec,
            output="".join(stdout_buf),
            stderr="".join(stderr_buf),
        )

    t_out.join(timeout=2.0)
    t_err.join(timeout=2.0)
    return int(proc.returncode), "".join(stdout_buf), "".join(stderr_buf)


def _notify_config(raw) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    return {
        "enabled": raw.get("enabled") is True,
        "thread": str(raw.get("thread") or "").strip()[:120],
        "cli_path": str(raw.get("cli_path") or "").strip(),
        "max_output_chars": max(200, min(4000, int(raw.get("max_output_chars", 1500)))),
        "timeout_sec": max(5.0, min(120.0, float(raw.get("timeout_sec", 45.0)))),
        "reply_wait_sec": max(10, min(300, int(raw.get("reply_wait_sec", 90)))),
    }


def parse_codex_thread_id(stdout: str) -> str:
    """Thread/session id from `codex exec --json` JSONL events ("" when absent)."""
    for line in (stdout or "").splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        for key in ("thread_id", "session_id"):
            value = event.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        msg = event.get("msg")
        if isinstance(msg, dict) and isinstance(msg.get("session_id"), str):
            return msg["session_id"].strip()
    return ""


def codex_text_from_jsonl(stdout: str) -> str:
    """Fallback readable text when the -o file is missing: agent messages from JSONL events."""
    texts = []
    for line in (stdout or "").splitlines():
        line = line.strip()
        if not line.startswith("{"):
            if line:
                texts.append(line)
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        item = event.get("item") if isinstance(event, dict) else None
        if isinstance(item, dict) and isinstance(item.get("text"), str) and "message" in str(item.get("type", "")):
            texts.append(item["text"])
    return "\n".join(texts).strip()


class AgentSessionStore:
    """task_id -> agent session id, so a follow-up task (continue_from) can resume it."""

    MAX_ENTRIES = 300

    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def _load(self) -> dict:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def get(self, task_id: str) -> dict | None:
        if not task_id:
            return None
        with self._lock:
            entry = self._load().get(task_id)
        return entry if isinstance(entry, dict) and entry.get("session_id") else None

    def put(self, task_id: str, agent: str, project: str, session_id: str) -> None:
        if not (task_id and session_id):
            return
        with self._lock:
            data = self._load()
            data[task_id] = {
                "agent": agent,
                "project": project,
                "session_id": session_id,
                "saved_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
            if len(data) > self.MAX_ENTRIES:
                oldest = sorted(data, key=lambda k: str(data[k].get("saved_at", "")))
                for key in oldest[: len(data) - self.MAX_ENTRIES]:
                    data.pop(key, None)
            try:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.path.with_suffix(".tmp")
                tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
                os.replace(tmp, self.path)
            except OSError:
                pass


def _resolve_muse_cli(override: str = "") -> str | None:
    if override and Path(override).is_file():
        return override
    found = shutil.which("muse-cli")
    if found:
        return found
    candidate = Path.home() / ".local/bin" / ("muse-cli.exe" if os.name == "nt" else "muse-cli")
    return str(candidate) if candidate.is_file() else None


def format_muse_result_message(task: dict, payload: dict, max_output: int = 1500) -> str:
    """Short, redacted result note sent back into the Muse chat."""
    task_id = str(task.get("id") or "")
    status = str(payload.get("status") or "")
    label = {"completed": "완료", "failed": "실패", "rejected": "거부"}.get(status, status)
    head = f"{task.get('target_agent') or ''}@{task.get('project') or ''} · {label}"
    exit_code = payload.get("exit_code")
    if exit_code not in (None, 0):
        head += f" (종료 코드 {exit_code})"
    lines = [f"[로컬 작업 결과] {task_id}", head]
    if payload.get("session_note"):
        lines.append(str(payload["session_note"]))
    summary = redact_text(str(payload.get("summary") or "")).strip()
    if summary:
        lines.append(f"요약: {summary[:400]}")
    body = redact_text(str(payload.get("output") or payload.get("error") or "")).strip()
    if body:
        if len(body) > max_output:
            body = "…" + body[-max_output:]
        lines += ["---", body, "---"]
    if status == "completed" and payload.get("resumable"):
        lines.append(f'이어서 시키려면 dispatch_local_task에 continue_from="{task_id}"를 넣으면 같은 세션으로 이어집니다.')
    lines.append("전체 결과는 local_tasks에서 이 task_id로 조회할 수 있습니다. 추가 작업은 꼭 필요할 때만 맡겨 주세요.")
    return "\n".join(lines)


def default_muse_sender(cmd: list[str], timeout_sec: float) -> tuple[int, str]:
    env = dict(os.environ, PYTHONUTF8="1")
    proc = subprocess.run(
        cmd,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout_sec,
        shell=False,
        env=env,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    # Full stdout on success (history is searched for the delivered message); stderr tail on failure.
    if proc.returncode == 0:
        return 0, proc.stdout or ""
    return int(proc.returncode), (proc.stderr or proc.stdout or "").strip()[-300:]


class MuseDispatcher:
    """Failure-isolated outbound poller that claims and executes Muse tasks locally."""

    def __init__(
        self,
        config_path: Path,
        workspace_root: Path,
        http_timeout_sec: float = 5.0,
        runner=None,
        cli_resolver=_resolve_cli,
        muse_sender=None,
        session_store_path: Path | None = None,
    ):
        self.config_path = Path(config_path)
        self.workspace_root = Path(workspace_root)
        self.http_timeout_sec = http_timeout_sec
        self.runner = runner or default_subprocess_runner
        self.cli_resolver = cli_resolver
        self.muse_sender = muse_sender or default_muse_sender
        self.sessions = AgentSessionStore(
            session_store_path or (self.config_path.parent / "muse-agent-sessions.local.json")
        )
        self.run_logs = TaskRunLog(self.config_path.parent / "muse-runs")
        self.last_notify: dict = {}
        self.notify_verify_delay_sec = 5.0
        self.notify_async = True
        self._sleep = time.sleep
        self.poll_interval_sec = 5.0
        self._lock = threading.Lock()
        self._active_workers = 0
        self._active_tasks: dict[str, dict] = {}

    def active_tasks(self) -> list[dict]:
        """Snapshot of Muse tasks currently executing in this dispatcher."""
        with self._lock:
            return [dict(item) for item in self._active_tasks.values()]

    def load_config(self) -> dict | None:
        try:
            raw = json.loads(self.config_path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict) or not raw.get("enabled"):
                return None
            dispatch = raw.get("dispatch")
            if not isinstance(dispatch, dict) or not dispatch.get("enabled"):
                return None
            base_url = _derive_base_url(raw)
            token = str(raw.get("bearer_token") or "")
            if not _is_safe_url(base_url, bool(token)):
                return None
            self.poll_interval_sec = max(2.0, float(dispatch.get("poll_interval_sec", 5.0)))
            allowed_agents = [a for a in dispatch.get("allowed_agents", list(VALID_AGENTS)) if a in VALID_AGENTS]
            allowed_projects = [str(p).strip() for p in dispatch.get("allowed_projects", []) if str(p).strip()]
            default_mode = str(dispatch.get("default_mode", "workspace_write"))
            if default_mode not in VALID_MODES:
                default_mode = "workspace_write"
            return {
                "base_url": base_url,
                "bearer_token": token,
                "worker_id": str(dispatch.get("worker_id") or "local-pc")[:80],
                "default_mode": default_mode,
                "allow_write": bool(dispatch.get("allow_write", default_mode == "workspace_write")),
                "allowed_agents": allowed_agents,
                "allowed_projects": allowed_projects,
                "max_concurrent": max(1, min(4, int(dispatch.get("max_concurrent", 1)))),
                "timeout_sec": max(10.0, min(1800.0, float(dispatch.get("timeout_sec", 300.0)))),
                "max_output_chars": max(500, min(32000, int(dispatch.get("max_output_chars", 16000)))),
                "cli_paths": dispatch.get("cli_paths") if isinstance(dispatch.get("cli_paths"), dict) else {},
                "resume_sessions": dispatch.get("resume_sessions", True) is not False,
                "muse_notify": _notify_config(raw.get("muse_notify")),
            }
        except (OSError, ValueError, TypeError, KeyError, AttributeError, UnicodeError):
            return None

    def _post_json(self, cfg: dict, path: str, payload: dict) -> dict | None:
        url = cfg["base_url"] + path
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "AgentVillage-MuseBridge/1.0",
        }
        if cfg["bearer_token"]:
            headers["Authorization"] = "Bearer " + cfg["bearer_token"]
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = Request(url, data=data, headers=headers, method="POST")
        with urlopen(req, timeout=self.http_timeout_sec) as resp:
            return json.load(resp)

    def validate_task(self, task: dict, cfg: dict) -> tuple[bool, str, Path | None]:
        agent = str(task.get("target_agent") or "")
        if agent not in cfg["allowed_agents"]:
            return False, f"Agent '{agent}' is not in allowed_agents", None
        project = str(task.get("project") or "").strip()
        if not project or "/" in project or "\\" in project or ".." in project:
            return False, f"Invalid project name: '{project}'", None
        allow_all = "*" in cfg["allowed_projects"]
        if not allow_all and project not in cfg["allowed_projects"]:
            return False, f"Project '{project}' is not in allowed_projects", None
        projects_root = (self.workspace_root / "projects").resolve()
        cwd = (projects_root / project).resolve()
        if not cwd.is_relative_to(projects_root) or cwd == projects_root or not cwd.is_dir():
            return False, f"Project directory does not exist under projects/: '{project}'", None
        mode = str(task.get("mode") or cfg["default_mode"])
        if mode not in VALID_MODES:
            return False, f"Invalid mode: '{mode}'", None
        if mode == "workspace_write" and not cfg["allow_write"]:
            return False, "workspace_write is disabled by local policy", None
        prompt = str(task.get("prompt") or "").strip()
        if not prompt:
            return False, "Empty prompt", None
        return True, "", cwd

    def _plan_session(self, task: dict, cfg: dict, agent: str, project: str) -> tuple[dict, str]:
        """Pick how this run relates to agent sessions: resume, start a named one, or plain."""
        if not cfg.get("resume_sessions", True) or agent not in ("claude", "codex"):
            note = ""
            if str(task.get("continue_from") or "").strip():
                note = f"이어하기 불가: {agent}는 세션 이어하기를 지원하지 않아 새로 시작했습니다."
            return {}, note
        session: dict = {}
        note = ""
        continue_from = str(task.get("continue_from") or "").strip()
        if continue_from:
            prev = self.sessions.get(continue_from)
            if prev and prev.get("agent") == agent and prev.get("project") == project:
                session["resume_id"] = prev["session_id"]
                note = f"{continue_from}의 세션을 이어서 실행했습니다."
            elif prev:
                note = f"이어하기 불가: {continue_from}은 {prev.get('agent')}@{prev.get('project')} 작업이라 새로 시작했습니다."
            else:
                note = f"이어하기 불가: {continue_from}의 세션 기록이 없어 새로 시작했습니다."
        if agent == "claude" and "resume_id" not in session:
            session["new_id"] = str(uuid.uuid4())
        return session, note

    def notify_muse(self, task: dict, payload: dict, cfg: dict) -> bool:
        """Best-effort: post the result into the Muse chat with muse-cli so Muse can act on it."""
        ncfg = cfg.get("muse_notify") or {}
        if not ncfg.get("enabled"):
            return False
        exe = _resolve_muse_cli(ncfg.get("cli_path") or "")
        if not exe:
            self.last_notify = {"ok": False, "error": "muse-cli not found"}
            return False
        text = format_muse_result_message(task, payload, ncfg.get("max_output_chars", 1500))
        thread_args = ["--thread", ncfg["thread"]] if ncfg.get("thread") else []
        reply_wait = int(ncfg.get("reply_wait_sec", 90))
        # `--wait 0` is fire-and-forget: while the woken VM is still starting (pending_init) the message
        # is silently dropped although send exits 0 (seen 2026-12-01). Waiting for the reply keeps the
        # connection open until the VM takes the message.
        cmd = [exe, "send", "--wait", str(reply_wait), *thread_args, text]
        timeout = ncfg.get("timeout_sec", 45.0)
        marker = f"[로컬 작업 결과] {task.get('id') or ''}"
        history_cmd = [exe, "history", "--limit", "20", *thread_args]

        def in_history() -> bool:
            hcode, history = self.muse_sender(history_cmd, timeout)
            return hcode == 0 and marker in history

        delivered, detail, attempts = False, "", 0
        try:
            # The Muse VM sleeps when idle (gateway 502). Wake, send and wait for the reply, then confirm
            # the message is in the chat history; resend once only if it is really missing.
            for _ in range(2):
                attempts += 1
                self.muse_sender([exe, "wake"], timeout)
                code, detail = self.muse_sender(cmd, reply_wait + timeout)
                for _ in range(3):
                    if in_history():
                        delivered = True
                        break
                    self._sleep(self.notify_verify_delay_sec)
                if delivered:
                    break
                if code == 0:
                    detail = "sent but not found in chat history"
        except (OSError, subprocess.SubprocessError, ValueError) as exc:
            detail = f"{type(exc).__name__}: {exc}"
        self.last_notify = {
            "ok": delivered,
            "task_id": task.get("id"),
            "attempts": attempts,
            "error": "" if delivered else detail[:300],
        }
        self._log_notify(self.last_notify)
        return delivered

    def _log_notify(self, entry: dict) -> None:
        """Append one line per notification to data/muse-notify.local.log (Git-ignored)."""
        try:
            line = json.dumps(
                {"ts": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), **entry}, ensure_ascii=False
            )
            with open(self.config_path.parent / "muse-notify.local.log", "a", encoding="utf-8") as fh:
                fh.write(line + "\n")
        except OSError:
            pass

    def _finish(self, task: dict, cfg: dict, payload: dict) -> dict:
        task_id = str(task.get("id") or "")
        posted = {k: payload[k] for k in ("status", "exit_code", "summary", "output", "error") if k in payload}
        try:
            self._post_json(cfg, f"/tasks/{task_id}/result", posted)
        except OSError:
            pass
        if self.notify_async:
            # Waiting for Muse's reply can take a minute; never hold up the next local task for it.
            threading.Thread(target=self.notify_muse, args=(task, payload, cfg), daemon=True).start()
        else:
            self.notify_muse(task, payload, cfg)
        return payload

    def execute_task(self, task: dict, cfg: dict) -> dict:
        task_id = str(task.get("id") or "")
        ok, reason, cwd = self.validate_task(task, cfg)
        if not ok or cwd is None:
            result = {"status": "rejected", "error": reason, "summary": f"거부됨: {reason}"[:400]}
            self.run_logs.start(
                task_id,
                {
                    "agent": str(task.get("target_agent") or ""),
                    "project": str(task.get("project") or ""),
                    "mode": str(task.get("mode") or cfg.get("default_mode") or ""),
                    "prompt": str(task.get("prompt") or ""),
                },
            )
            self.run_logs.finish(task_id, result)
            return self._finish(task, cfg, result)

        agent = str(task["target_agent"])
        project = str(task["project"])
        mode = str(task.get("mode") or cfg["default_mode"])
        prompt = str(task["prompt"])
        session, session_note = self._plan_session(task, cfg, agent, project)

        with self._lock:
            self._active_tasks[task_id] = {
                "id": task_id,
                "agent": agent,
                "project": project,
                "mode": mode,
                "started_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
        try:
            return self._run_validated_task(task, cfg, cwd, task_id, agent, project, mode, prompt, session, session_note)
        finally:
            with self._lock:
                self._active_tasks.pop(task_id, None)

    def _run_validated_task(
        self,
        task: dict,
        cfg: dict,
        cwd: Path,
        task_id: str,
        agent: str,
        project: str,
        mode: str,
        prompt: str,
        session: dict,
        session_note: str,
    ) -> dict:
        self.run_logs.start(
            task_id,
            {
                "agent": agent,
                "project": project,
                "mode": mode,
                "prompt": prompt,
                "continue_from": str(task.get("continue_from") or ""),
                "session_note": session_note,
            },
        )

        try:
            self._post_json(
                cfg,
                f"/tasks/{task_id}/progress",
                {"summary": f"{agent}@{project} 실행 시작 ({mode}{', 이어하기' if session.get('resume_id') else ''})"},
            )
        except OSError:
            pass

        last_msg_path = None
        if agent == "codex" and session is not None and cfg.get("resume_sessions", True):
            fd, tmp_name = tempfile.mkstemp(prefix="muse-codex-", suffix=".txt")
            os.close(fd)
            last_msg_path = Path(tmp_name)
            session = {**session, "last_message_file": str(last_msg_path)}

        def _on_line(stream: str, line: str) -> None:
            self.run_logs.append(task_id, stream, line)

        session_id = ""
        full_output = ""
        try:
            cmd = build_agent_command(
                agent,
                prompt,
                mode,
                cli_resolver=self.cli_resolver,
                cli_paths=cfg.get("cli_paths"),
                session=session or None,
            )
            # Decide streaming support BEFORE running: retrying on TypeError would run the task twice
            # whenever the command itself raised a TypeError (a write task could apply edits twice).
            if _accepts_on_line(self.runner):
                exit_code, stdout, stderr = self.runner(cmd, cwd, cfg["timeout_sec"], on_line=_on_line)
            else:
                exit_code, stdout, stderr = self.runner(cmd, cwd, cfg["timeout_sec"])
                for line in (stdout or "").splitlines():
                    self.run_logs.append(task_id, "stdout", line)
                for line in (stderr or "").splitlines():
                    self.run_logs.append(task_id, "stderr", line)
            if agent == "codex" and last_msg_path is not None:
                session_id = session.get("resume_id") or parse_codex_thread_id(stdout)
                try:
                    final = last_msg_path.read_text(encoding="utf-8", errors="replace").strip()
                except OSError:
                    final = ""
                stdout = final or codex_text_from_jsonl(stdout)
            elif agent == "claude":
                session_id = session.get("resume_id") or session.get("new_id") or ""
            combined = stdout.strip()
            if stderr.strip():
                combined = (combined + "\n\n[stderr]\n" + stderr.strip()).strip()
            combined = redact_text(combined)
            full_output = combined
            truncated = combined[: cfg["max_output_chars"]]
            first_line = next((line.strip() for line in combined.splitlines() if line.strip()), "")
            if exit_code == 0:
                payload = {
                    "status": "completed",
                    "exit_code": exit_code,
                    "summary": (first_line or f"{agent}@{project} 작업 완료")[:400],
                    "output": truncated,
                    "error": "",
                }
            else:
                payload = {
                    "status": "failed",
                    "exit_code": exit_code,
                    "summary": (first_line or f"{agent}@{project} 종료 코드 {exit_code}")[:400],
                    "output": truncated,
                    "error": redact_text(stderr.strip() or f"Process exited with code {exit_code}")[:2000],
                }
        except subprocess.TimeoutExpired as exc:
            part_out = _coerce_text(exc.output).strip()
            part_err = _coerce_text(exc.stderr).strip()
            partial = part_out
            if part_err:
                partial = (partial + "\n\n[stderr]\n" + part_err).strip()
            partial = redact_text(partial)
            full_output = partial
            payload = {
                "status": "failed",
                "exit_code": None,
                "summary": f"{agent}@{project} 시간 초과 ({int(cfg['timeout_sec'])}s)",
                "output": partial[: cfg["max_output_chars"]],
                "error": f"Timed out after {int(cfg['timeout_sec'])}s",
            }
        except (FileNotFoundError, ValueError, OSError) as exc:
            payload = {
                "status": "failed",
                "exit_code": None,
                "summary": f"{agent}@{project} 실행 실패: {exc}"[:400],
                "output": "",
                "error": str(exc)[:2000],
            }
        finally:
            if last_msg_path is not None:
                try:
                    last_msg_path.unlink()
                except OSError:
                    pass

        if session_id and payload.get("exit_code") is not None:
            self.sessions.put(task_id, agent, project, session_id)
            payload["resumable"] = True
        if session_note:
            payload["session_note"] = session_note
        self.run_logs.finish(task_id, {**payload, "output": full_output})
        return self._finish(task, cfg, payload)

    def _send_heartbeat(self, cfg: dict, claimed: int, error: str = "") -> None:
        """Best-effort: record this polling cycle as muse_sessions 'local-poller' via the Worker."""
        polled_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        if error:
            state = "error"
            result = f"오류: {error[:200]}"
        else:
            state = "idle"
            result = f"가져간 작업 {claimed}건"
        summary = f"마지막 폴링 {polled_at} · {result}"
        try:
            self._post_json(cfg, "/heartbeat", {"state": state, "summary": summary})
        except (OSError, ValueError, TypeError):
            pass

    def poll_and_dispatch_once(self) -> dict | None:
        cfg = self.load_config()
        if not cfg:
            return None
        try:
            resp = self._post_json(
                cfg,
                "/tasks/claim",
                {
                    "worker_id": cfg["worker_id"],
                    "allowed_agents": cfg["allowed_agents"],
                    "allowed_projects": cfg["allowed_projects"],
                },
            )
        except (OSError, ValueError, TypeError) as exc:
            self._send_heartbeat(cfg, 0, f"{type(exc).__name__}: {exc}")
            return None
        task = resp.get("task") if isinstance(resp, dict) else None
        if not isinstance(task, dict) or not task.get("id"):
            self._send_heartbeat(cfg, 0)
            return None
        self._send_heartbeat(cfg, 1)
        return self.execute_task(task, cfg)

    def tick_async(self) -> bool:
        """Non-blocking dispatch trigger safe to call from server polling loop."""
        cfg = self.load_config()
        if not cfg:
            return False
        with self._lock:
            if self._active_workers >= cfg["max_concurrent"]:
                return False
            self._active_workers += 1

        def _worker():
            try:
                self.poll_and_dispatch_once()
            except Exception:
                pass
            finally:
                with self._lock:
                    self._active_workers = max(0, self._active_workers - 1)

        threading.Thread(target=_worker, daemon=True).start()
        return True


def main():
    parser = argparse.ArgumentParser(description="Muse Bridge local outbound task dispatcher")
    parser.add_argument(
        "--config",
        default=str(Path(__file__).resolve().parent.parent / "data/muse-bridge.local.json"),
    )
    parser.add_argument("--workspace-root", default=str(Path.home() / "AgentWorkspace"))
    parser.add_argument("--once", action="store_true", help="Poll and execute at most one task then exit")
    args = parser.parse_args()

    dispatcher = MuseDispatcher(Path(args.config), Path(args.workspace_root))
    if args.once:
        dispatcher.poll_and_dispatch_once()
        return

    try:
        while True:
            dispatcher.poll_and_dispatch_once()
            time.sleep(dispatcher.poll_interval_sec)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
