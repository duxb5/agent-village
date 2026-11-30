"""Outbound polling task dispatcher: executes Muse-queued tasks on local CLIs."""
import argparse
import json
import os
import shutil
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen

VALID_AGENTS = ("claude", "codex", "antigravity")
VALID_MODES = ("workspace_write", "read_only")


def _is_safe_url(url: str, has_token: bool) -> bool:
    if not isinstance(url, str) or not url.startswith(("http://", "https://")):
        return False
    if has_token:
        is_local = url.startswith(("http://127.0.0.1", "http://localhost"))
        if not url.startswith("https://") and not is_local:
            return False
    return True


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
) -> list[str]:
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
    if agent == "claude":
        perm = "acceptEdits" if mode == "workspace_write" else "plan"
        return [exe, "-p", prompt, "--permission-mode", perm]
    if agent == "codex":
        sandbox = "workspace-write" if mode == "workspace_write" else "read-only"
        return [exe, "exec", "-s", sandbox, prompt]
    if agent == "antigravity":
        agy_mode = "accept-edits" if mode == "workspace_write" else "plan"
        return [exe, "-p", prompt, "--mode", agy_mode]
    raise ValueError(f"Unsupported agent: {agent}")


def default_subprocess_runner(cmd: list[str], cwd: Path, timeout_sec: float) -> tuple[int, str, str]:
    proc = subprocess.run(
        cmd,
        cwd=str(cwd),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout_sec,
        shell=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return int(proc.returncode), proc.stdout or "", proc.stderr or ""


class MuseDispatcher:
    """Failure-isolated outbound poller that claims and executes Muse tasks locally."""

    def __init__(
        self,
        config_path: Path,
        workspace_root: Path,
        http_timeout_sec: float = 5.0,
        runner=None,
        cli_resolver=_resolve_cli,
    ):
        self.config_path = Path(config_path)
        self.workspace_root = Path(workspace_root)
        self.http_timeout_sec = http_timeout_sec
        self.runner = runner or default_subprocess_runner
        self.cli_resolver = cli_resolver
        self.poll_interval_sec = 5.0
        self._lock = threading.Lock()
        self._active_workers = 0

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

    def execute_task(self, task: dict, cfg: dict) -> dict:
        task_id = str(task.get("id") or "")
        ok, reason, cwd = self.validate_task(task, cfg)
        if not ok or cwd is None:
            result = {"status": "rejected", "error": reason, "summary": f"거부됨: {reason}"[:400]}
            try:
                self._post_json(cfg, f"/tasks/{task_id}/result", result)
            except OSError:
                pass
            return result

        agent = str(task["target_agent"])
        project = str(task["project"])
        mode = str(task.get("mode") or cfg["default_mode"])
        prompt = str(task["prompt"])

        try:
            self._post_json(
                cfg,
                f"/tasks/{task_id}/progress",
                {"summary": f"{agent}@{project} 실행 시작 ({mode})"},
            )
        except OSError:
            pass

        try:
            cmd = build_agent_command(
                agent,
                prompt,
                mode,
                cli_resolver=self.cli_resolver,
                cli_paths=cfg.get("cli_paths"),
            )
            exit_code, stdout, stderr = self.runner(cmd, cwd, cfg["timeout_sec"])
            combined = stdout.strip()
            if stderr.strip():
                combined = (combined + "\n\n[stderr]\n" + stderr.strip()).strip()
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
                    "error": (stderr.strip() or f"Process exited with code {exit_code}")[:2000],
                }
        except subprocess.TimeoutExpired:
            payload = {
                "status": "failed",
                "exit_code": None,
                "summary": f"{agent}@{project} 시간 초과 ({int(cfg['timeout_sec'])}s)",
                "output": "",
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

        try:
            self._post_json(cfg, f"/tasks/{task_id}/result", payload)
        except OSError:
            pass
        return payload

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
