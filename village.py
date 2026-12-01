#!/usr/bin/env python3
"""Agent Village launcher: one command on Windows, macOS and Linux.

  python village.py            start in the background (no window) and open the browser
  python village.py stop       stop it (only if the recorded process really is Agent Village)
  python village.py status     show whether it runs and on which port
  python village.py run        run in this terminal (Ctrl+C to quit)

Options: --port 18090, --no-browser, --config path/to/village.local.json
If the port is used by another program, the next free port is taken. Logs: data/village.local.log
"""
from __future__ import annotations

import sys

MIN_PYTHON = (3, 11)


def python_problem(version=None) -> str | None:
    version = tuple(version or sys.version_info)[:3]
    if version[:2] >= MIN_PYTHON:
        return None
    return (f"Agent Village needs Python {MIN_PYTHON[0]}.{MIN_PYTHON[1]} or newer (found {version[0]}.{version[1]}).\n"
            "Install it from https://www.python.org/downloads/ and run this again.")


import argparse  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import signal  # noqa: E402
import socket  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402
import urllib.request  # noqa: E402
import webbrowser  # noqa: E402
from pathlib import Path  # noqa: E402

ROOT = Path(__file__).resolve().parent
DEFAULT_PORT = 18090
STATE_PATH = ROOT / "data" / "village.run.local.json"
LOG_PATH = ROOT / "data" / "village.local.log"


def health(port: int, timeout: float = 0.8) -> dict | None:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=timeout) as res:
            value = json.loads(res.read().decode("utf-8"))
            return value if isinstance(value, dict) else None
    except Exception:
        return None


def is_village(port: int) -> bool:
    info = health(port)
    return bool(info and info.get("app") == "agent-village")


def port_is_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if os.name != "nt":
            # Match the server (allow_reuse_address): a port in TIME_WAIT right after `stop` is free to
            # reuse. Without this, every restart on Linux/macOS hopped to the next port. (Not on
            # Windows, where SO_REUSEADDR would let us bind over a live listener.)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def pick_port(port: int, tries: int = 10) -> int:
    for candidate in range(port, port + tries):
        if port_is_free(candidate):
            return candidate
    raise RuntimeError(f"no free port in {port}..{port + tries - 1}")


def _read_state(path: Path) -> dict | None:
    try:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None


def _background_python() -> str:
    """pythonw on Windows so no console window stays open; the same interpreter elsewhere."""
    exe = Path(sys.executable)
    if os.name == "nt":
        windowless = exe.with_name("pythonw.exe")
        if windowless.is_file():
            return str(windowless)
    return str(exe)


def _open(port: int, open_browser: bool) -> None:
    if open_browser:
        webbrowser.open(f"http://127.0.0.1:{port}/")


def start(port: int = DEFAULT_PORT, open_browser: bool = True, state_path: Path = STATE_PATH, log_path: Path = LOG_PATH,
          timeout: float = 15.0, config: str | None = None) -> dict:
    record = _read_state(state_path)
    for running in ([record["port"]] if record and isinstance(record.get("port"), int) else []) + [port]:
        if is_village(running):
            _open(running, open_browser)
            return {"ok": True, "already_running": True, "port": running}

    chosen = port if port_is_free(port) else pick_port(port + 1)
    cmd = [_background_python(), str(ROOT / "server.py"), "--port", str(chosen)]
    if config:
        cmd += ["--config", str(config)]
    Path(log_path).parent.mkdir(parents=True, exist_ok=True)
    log = open(log_path, "a", encoding="utf-8")
    log.write(f"\n--- start {time.strftime('%Y-%m-%d %H:%M:%S')} port {chosen}\n")
    log.flush()
    kwargs = {"cwd": str(ROOT), "stdin": subprocess.DEVNULL, "stdout": log, "stderr": subprocess.STDOUT}
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    else:
        kwargs["start_new_session"] = True
    proc = subprocess.Popen(cmd, **kwargs)
    log.close()

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        info = health(chosen)
        if info and info.get("app") == "agent-village":
            # Windows venv pythonw.exe is a shim whose child runs server.py; trust /api/health's real PID.
            server_pid = info["pid"] if isinstance(info.get("pid"), int) and info["pid"] > 0 else proc.pid
            Path(state_path).parent.mkdir(parents=True, exist_ok=True)
            Path(state_path).write_text(json.dumps({"pid": server_pid, "port": chosen, "started_at": time.time()}), encoding="utf-8")
            _open(chosen, open_browser)
            return {"ok": True, "already_running": False, "port": chosen, "pid": server_pid}
        if proc.poll() is not None:
            return {"ok": False, "port": chosen, "error": f"server exited (code {proc.returncode}); see {log_path}"}
        time.sleep(0.2)
    if proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=3)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    return {"ok": False, "port": chosen, "error": f"no answer within {timeout:.0f}s; see {log_path}"}


def stop(state_path: Path = STATE_PATH, timeout: float = 10.0, force: bool = False) -> dict:
    record = _read_state(state_path)
    if not record:
        return {"stopped": False, "reason": "no record of a running Agent Village"}
    pid, port = record.get("pid"), record.get("port")
    info = health(port) if isinstance(port, int) else None
    # Only end the process if the server on that port is Agent Village and reports the same pid.
    if not (info and info.get("app") == "agent-village" and info.get("pid") == pid):
        try:
            Path(state_path).unlink()
        except OSError:
            pass
        return {"stopped": False, "reason": "recorded process is not a running Agent Village (record removed)"}
    active = info.get("active_tasks") if isinstance(info.get("active_tasks"), list) else []
    if active and not force:
        summary = ", ".join(
            f"{t.get('id', '?')} ({t.get('agent', '?')}@{t.get('project', '?')})"
            if isinstance(t, dict) else str(t)
            for t in active
        )
        return {
            "stopped": False,
            "blocked": True,
            "port": port,
            "active_tasks": active,
            "reason": f"running Muse task(s): {summary}; pass --force to stop anyway",
        }
    try:
        Path(state_path).unlink()
    except OSError:
        pass
    os.kill(pid, signal.SIGTERM)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline and is_village(port):
        time.sleep(0.2)
    return {"stopped": not is_village(port), "port": port}


def status(state_path: Path = STATE_PATH) -> dict:
    record = _read_state(state_path) or {}
    port = record.get("port", DEFAULT_PORT)
    info = health(port)
    running = bool(info and info.get("app") == "agent-village")
    active = info.get("active_tasks") if running and isinstance(info.get("active_tasks"), list) else []
    return {"running": running, "port": port, "pid": record.get("pid"), "active_tasks": active}


def main(argv=None) -> int:
    problem = python_problem()
    if problem:
        print(problem, file=sys.stderr)
        return 1
    parser = argparse.ArgumentParser(description="Agent Village launcher")
    parser.add_argument("command", nargs="?", default="start", choices=("start", "stop", "status", "run"))
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--config", default=None)
    parser.add_argument("--force", "-f", action="store_true", help="Stop even when Muse tasks are running")
    args = parser.parse_args(argv)

    if args.command == "run":
        cmd = [sys.executable, str(ROOT / "server.py"), "--port", str(args.port)] + (["--config", args.config] if args.config else [])
        if not args.no_browser:
            import threading
            threading.Timer(1.5, lambda: _open(args.port, True)).start()
        return subprocess.call(cmd, cwd=str(ROOT))
    if args.command == "stop":
        result = stop(force=args.force)
        if result.get("blocked"):
            print(f"Refused to stop Agent Village: {result['reason']}", file=sys.stderr)
            return 2
        print("Agent Village stopped." if result["stopped"] else f"Nothing stopped: {result.get('reason', 'still running')}")
        return 0
    if args.command == "status":
        result = status()
        print(f"Agent Village is {'running' if result['running'] else 'not running'} (port {result['port']}).")
        if result.get("active_tasks"):
            names = ", ".join(
                f"{t.get('id', '?')} ({t.get('agent', '?')}@{t.get('project', '?')})"
                for t in result["active_tasks"]
                if isinstance(t, dict)
            )
            print(f"Active Muse tasks: {names}")
        return 0
    result = start(port=args.port, open_browser=not args.no_browser, config=args.config)
    if not result["ok"]:
        print(f"Agent Village did not start: {result['error']}", file=sys.stderr)
        return 1
    note = "already running" if result["already_running"] else "started"
    print(f"Agent Village {note}: http://127.0.0.1:{result['port']}/")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
