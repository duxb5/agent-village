"""Local-only Agent Village HTTP and event server."""
import sys

if sys.version_info < (3, 11):  # tomllib and newer typing below need 3.11+
    sys.exit("Agent Village needs Python 3.11 or newer (found %d.%d). Install it from https://www.python.org/downloads/ and run again." % sys.version_info[:2])

import argparse
import json
import mimetypes
import os
import queue
import select
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from backend.agent_launcher import MAX_OPEN_AGENT_BYTES, open_or_focus_agent
from backend.config import load_config
from backend.layout_store import (
    MAX_LAYOUT_BYTES,
    delete_layout,
    load_prop_allowlist,
    read_layout,
    validate_layout,
    write_layout_atomic,
)
from backend.muse_dispatcher import MuseDispatcher, is_safe_task_id
from backend.muse_poller import MusePoller, build_muse_agent_links
from backend.scanner import _json, list_repos, scan_workspace
from backend.structure import add_discovered, ensure_local_topology, refine_with_agent, write_local_topology
from backend.watcher import DEFAULT_SOURCES, SessionWatcher


class VillageServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, workspace_root, project_root, sources=None, overrides_path=None, muse_config_path=None, agy_mcp_path=None, codex_db_path=None, layout_path=None,
                 project_roots=None, discover_repos=False, local_topology_path=None, first_run_agent=None):
        super().__init__(address, Handler)
        self.workspace_root = Path(workspace_root) if workspace_root else None
        self.project_roots = project_roots
        self.project_root = Path(project_root)
        self.overrides_path = Path(overrides_path or self.project_root / "data/topology.overrides.json")
        self.agy_mcp_path = agy_mcp_path
        self.layout_path = Path(layout_path or self.project_root / "data/layout.json")
        self.allowed_props = load_prop_allowlist(self.project_root / "assets/props/furniture_atlas.json")
        # D2: first start on this PC -> structure the repos once into data/topology.local.json (gitignored).
        self.local_topology_path = Path(local_topology_path or self.project_root / "data/topology.local.json")
        self.first_run_agent = first_run_agent
        # Hand-written overrides describe the owner's AgentWorkspace projects; only there are they
        # left out of the first-run plan. Elsewhere every repo is planned (field-level merge keeps them).
        self._known_projects = set(_json(self.overrides_path).get("projects", {})) if self.workspace_root else set()
        ensure_local_topology(self.local_topology_path, self._repos(), self._known_projects)
        self.topology = self.scan()
        self.watcher = SessionWatcher(sources if sources is not None else DEFAULT_SOURCES, [p["name"] for p in self.topology["projects"]], codex_db_path=codex_db_path,
                                      discover_repos=discover_repos)
        self.watcher.discover_ignore = {os.path.normcase(str(Path(p))) for p in [self.workspace_root, *(project_roots or [])] if p}
        if self.workspace_root:
            # Inside the owner's workspace, only configured project roots hold rooms; other repos are tooling.
            self.watcher.discover_ignore_under = [os.path.normcase(str(self.workspace_root))]
        self.muse_config_path = Path(muse_config_path or self.project_root / "data/muse-bridge.local.json")
        self._muse_enabled_cache = (None, False)
        self.muse = MusePoller(self.muse_config_path)
        self.muse_dispatcher = MuseDispatcher(self.muse_config_path, self.workspace_root or self.project_root)
        self.muse_sessions = {}
        self.muse_tasks = []
        self.subscribers = set()
        self.lock = threading.RLock()
        self.stop_event = threading.Event()
        self.worker = threading.Thread(target=self._poll, daemon=True)
        self.worker.start()
        if self.first_run_agent and not _json(self.local_topology_path).get("agent_tried"):
            threading.Thread(target=self._agent_structure_pass, daemon=True).start()

    def _repos(self):
        watcher = getattr(self, "watcher", None)
        return list_repos(self.workspace_root, self.project_roots, dict(watcher.discovered_repos) if watcher else None, _json(self.overrides_path))

    def scan(self):
        watcher = getattr(self, "watcher", None)
        return scan_workspace(self.workspace_root, self.overrides_path, self.agy_mcp_path,
                              project_roots=self.project_roots, extra_repos=dict(watcher.discovered_repos) if watcher else None,
                              local_overrides_path=self.local_topology_path)

    def refresh_topology(self):
        """Add heuristic entries for newly discovered repos, rescan, and keep watcher names in sync."""
        add_discovered(self.local_topology_path, dict(self.watcher.discovered_repos), self._known_projects)
        self.topology = self.scan()
        return self.topology

    def _agent_structure_pass(self):
        """Opt-in (first_run_agent): let the user's agent CLI refine the first-run plan once."""
        try:
            with self.lock:
                plan = _json(self.local_topology_path)
                repos = self._repos()
            refined = refine_with_agent(plan, repos, self.first_run_agent) if plan else plan
            if not refined:
                return
            with self.lock:
                # Re-read the latest file inside the lock so repos discovered while the CLI ran are preserved.
                latest = _json(self.local_topology_path) or {}
                merged = dict(latest)
                latest_projects = dict(latest.get("projects") or {})
                for name, meta in (refined.get("projects") or {}).items():
                    if isinstance(meta, dict):
                        base = dict(latest_projects.get(name) or {})
                        base.update(meta)
                        latest_projects[name] = base
                merged["projects"] = latest_projects
                merged["agent_tried"] = True
                write_local_topology(self.local_topology_path, merged)
                self.topology = self.scan()
                self._publish({"event": "topology", "generated_at": self.topology["generated_at"]})
        except Exception as exc:
            print(f"[agent-village] first-run structure pass error: {exc}", file=sys.stderr)

    def snapshot(self):
        snapshot = self.watcher.get_snapshot()
        local_sessions = snapshot["sessions"]
        muse_sessions = list(self.muse_sessions.values())
        muse_links = build_muse_agent_links(muse_sessions, self.muse_tasks, local_sessions)
        return {
            "sessions": local_sessions + muse_sessions,
            "agent_links": snapshot["agent_links"] + muse_links,
            "muse_tasks": list(self.muse_tasks),
            "agents_present": self.agents_present(),
        }

    def agents_present(self):
        """Agents installed on this PC: their log folder exists (Codex also via its state DB), Muse when
        its bridge is enabled. The UI only gives these a Lounge placeholder character."""
        present = [agent for agent, paths in self.watcher.sources.items() if any(Path(p).exists() for p in paths)]
        if "codex" not in present and "codex" in self.watcher.sources and self.watcher.codex_db_path.is_file():
            present.append("codex")
        try:
            mtime = self.muse_config_path.stat().st_mtime_ns
        except OSError:
            mtime = None
        cached_mtime, muse_enabled = self._muse_enabled_cache
        if mtime != cached_mtime:
            muse_enabled = bool(_json(self.muse_config_path).get("enabled")) if mtime is not None else False
            self._muse_enabled_cache = (mtime, muse_enabled)
        if muse_enabled:
            present.append("muse")
        order = ["claude", "codex", "antigravity", "muse"]
        return sorted(set(present), key=lambda a: order.index(a) if a in order else len(order))

    def _publish(self, event):
        for subscriber in tuple(self.subscribers):
            try:
                subscriber.put_nowait(event)
            except queue.Full:
                self.subscribers.discard(subscriber)
                while True:
                    try:
                        subscriber.get_nowait()
                    except queue.Empty:
                        break
                try:
                    subscriber.put_nowait(None)
                except queue.Full:
                    pass

    def _poll(self):
        next_muse = 0.0
        next_dispatch = 0.0
        last_links = []
        known_repos = 0
        while not self.stop_event.is_set():
            try:
                with self.lock:
                    events = self.watcher.poll_once()
                    if len(self.watcher.discovered_repos) != known_repos:
                        # D1: a session started in a new Git repo -> add its room and tell clients.
                        known_repos = len(self.watcher.discovered_repos)
                        self.refresh_topology()
                        self._publish({"event": "topology", "generated_at": self.topology["generated_at"]})
                    for event in events:
                        self._publish(event)
                    snapshot = self.snapshot()
                    if events or snapshot["agent_links"] != last_links:
                        self._publish({"event": "snapshot", **snapshot})
                    last_links = snapshot["agent_links"]
                now_mono = time.monotonic()
                if now_mono >= next_muse:
                    with self.lock:
                        local_sessions = list(self.watcher.get_snapshot()["sessions"])
                    self.muse.push_local_snapshot(local_sessions, workspace_root=self.workspace_root)
                    self.muse.push_project_map(self.workspace_root)
                    muse_data = self.muse.poll_snapshot()
                    sessions = muse_data["sessions"]
                    tasks = muse_data["tasks"]
                    with self.lock:
                        new = {item["session_id"]: item for item in sessions}
                        tasks_changed = tasks != self.muse_tasks
                        sessions_changed = new != self.muse_sessions
                        for sid in self.muse_sessions.keys() - new.keys():
                            self._publish({"event": "session_removed", "session_id": sid})
                        for sid, item in new.items():
                            if self.muse_sessions.get(sid) != item:
                                self._publish({"event": "session_upsert", **item})
                        self.muse_sessions = new
                        self.muse_tasks = tasks
                        if tasks_changed or sessions_changed:
                            snap = self.snapshot()
                            self._publish({"event": "snapshot", **snap})
                            last_links = snap["agent_links"]
                    next_muse = now_mono + max(2.0, float(getattr(self.muse, "poll_interval_sec", 10)))
                if now_mono >= next_dispatch:
                    self.muse_dispatcher.tick_async()
                    next_dispatch = now_mono + max(2.0, float(getattr(self.muse_dispatcher, "poll_interval_sec", 5)))
            except Exception as exc:
                print(f"[agent-village] poll loop error: {exc}", file=sys.stderr)
            self.stop_event.wait(1.5)

    def server_close(self):
        self.stop_event.set()
        super().server_close()


# Oversized bodies up to this size are read and dropped before the 413 reply.
MAX_DRAIN_BYTES = 4 * 1024 * 1024
DRAIN_TIMEOUT_SEC = 5


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _json(self, value, status=200):
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _allowed_host(self):
        host_header = (self.headers.get("Host") or "").strip().lower()
        if host_header:
            hostname = host_header.split(":", 1)[0]
            if hostname not in ("127.0.0.1", "localhost"):
                return False
        origin = (self.headers.get("Origin") or "").strip().lower()
        if origin:
            origin_host = (urlsplit(origin).hostname or "").lower()
            if origin_host not in ("127.0.0.1", "localhost"):
                return False
        return True

    def do_GET(self):
        if not self._allowed_host():
            self.send_error(403, "Forbidden host")
            return
        url = urlsplit(self.path)
        path = unquote(url.path)
        if path == "/api/health":
            # Lets village.py tell this app apart from anything else on the port (and stop only us).
            self._json({
                "app": "agent-village",
                "port": self.server.server_address[1],
                "pid": os.getpid(),
                "active_tasks": self.server.muse_dispatcher.active_tasks(),
            })
            return
        if path == "/api/casts":
            # Which per-agent character sheets exist on this PC (they are local-only), so the UI asks
            # only for those instead of logging 404s on a friend's PC.
            base = self.server.project_root / "assets/sprites/dororong"
            agents = [a for a in ("claude", "codex", "antigravity", "muse")
                      if (base / f"agent_{a}.local.json").is_file() and (base / f"agent_{a}.local.png").is_file()]
            self._json({"agents": agents})
            return
        if path == "/api/topology":
            if parse_qs(url.query).get("refresh") == ["1"]:
                scanned = self.server.scan()
                with self.server.lock:
                    self.server.topology = scanned
                    self.server.watcher.project_names = sorted((p["name"] for p in scanned["projects"]), key=len, reverse=True)
                    payload = scanned
            else:
                with self.server.lock:
                    payload = self.server.topology
            self._json(payload)
        elif path == "/api/state":
            with self.server.lock:
                payload = self.server.snapshot()
            self._json(payload)
        elif path == "/api/events":
            self._events()
        elif path == "/api/layout":
            with self.server.lock:
                payload = read_layout(self.server.layout_path)
            self._json(payload)
        elif path.startswith("/api/muse-tasks/") and path.endswith("/log"):
            task_id = path[len("/api/muse-tasks/") : -len("/log")]
            if not is_safe_task_id(task_id):
                self._json({"ok": False, "error": "Invalid task_id"}, 400)
                return
            raw_offset = parse_qs(url.query).get("offset", ["0"])[0]
            try:
                offset = max(0, int(raw_offset))
            except ValueError:
                offset = 0
            data = self.server.muse_dispatcher.run_logs.read(task_id, offset=offset)
            if data is None:
                with self.server.lock:
                    task_item = next(
                        (t for t in self.server.muse_tasks if str(t.get("id") or "") == task_id),
                        None,
                    )
                self._json(
                    {
                        "exists": False,
                        "task_id": task_id,
                        "task": task_item,
                        "events": [],
                        "final": None,
                        "next_offset": 0,
                    }
                )
            else:
                self._json({"exists": True, **data})
        else:
            self._static(path)

    def _reject(self, status, message):
        # The request body may be unread; never reuse this connection.
        self.close_connection = True
        self._json({"ok": False, "error": message}, status)

    def _reject_oversize(self, length, message):
        # Read (and drop) a moderately oversized body first. Closing the socket while the
        # client is still sending makes it see a connection reset instead of the 413.
        if length <= MAX_DRAIN_BYTES:
            try:
                self.connection.settimeout(DRAIN_TIMEOUT_SEC)
                remaining = length
                while remaining > 0:
                    chunk = self.rfile.read(min(65536, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
            except OSError:
                pass
        self._reject(413, message)

    def do_POST(self):
        if not self._allowed_host():
            self._reject(403, "Forbidden host or origin")
            return
        if unquote(urlsplit(self.path).path) != "/api/open-agent":
            self._reject(404, "Not found")
            return
        content_type = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            self._reject(415, "Content-Type must be application/json")
            return
        if self.headers.get("Transfer-Encoding"):
            self._reject(400, "Chunked bodies are not supported")
            return
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            self._reject(411, "Content-Length required")
            return
        try:
            length = int(raw_length)
        except ValueError:
            self._reject(400, "Invalid Content-Length")
            return
        if length < 0:
            self._reject(400, "Invalid Content-Length")
            return
        if length > MAX_OPEN_AGENT_BYTES:
            self._reject_oversize(length, f"Body exceeds {MAX_OPEN_AGENT_BYTES} bytes")
            return
        body = self.rfile.read(length)
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            self._json({"ok": False, "error": str(exc)}, 400)
            return
        if not isinstance(payload, dict):
            self._json({"ok": False, "error": "JSON object required"}, 400)
            return
        agent = payload.get("agent")
        project_name = payload.get("project") if isinstance(payload.get("project"), str) else None
        project_path = None
        if project_name:
            with self.server.lock:
                projects = (self.server.topology or {}).get("projects") or []
                repos = self.server._repos()
            if project_name in repos:
                project_path = Path(repos[project_name])
            else:
                for p in projects:
                    if p.get("id") == project_name or p.get("name") == project_name:
                        raw_p = p.get("path")
                        if isinstance(raw_p, str) and raw_p:
                            project_path = Path(raw_p)
                        elif p.get("name") in repos:
                            project_path = Path(repos[p["name"]])
                        break
        if project_path is None:
            project_path = self.server.workspace_root or self.server.project_root
        launcher = getattr(self.server, "open_agent_fn", open_or_focus_agent)
        try:
            result = launcher(agent, project_name, project_path)
        except ValueError as exc:
            self._json({"ok": False, "error": str(exc)}, 400)
            return
        except OSError as exc:
            self._json({"ok": False, "error": str(exc)}, 500)
            return
        self._json(result, 200 if result.get("ok") else 404)

    def do_PUT(self):
        if not self._allowed_host():
            self._reject(403, "Forbidden host or origin")
            return
        if unquote(urlsplit(self.path).path) != "/api/layout":
            self._reject(404, "Not found")
            return
        content_type = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            self._reject(415, "Content-Type must be application/json")
            return
        if self.headers.get("Transfer-Encoding"):
            self._reject(400, "Chunked bodies are not supported")
            return
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            self._reject(411, "Content-Length required")
            return
        try:
            length = int(raw_length)
        except ValueError:
            self._reject(400, "Invalid Content-Length")
            return
        if length < 0:
            self._reject(400, "Invalid Content-Length")
            return
        if length > MAX_LAYOUT_BYTES:
            self._reject_oversize(length, f"Layout exceeds {MAX_LAYOUT_BYTES} bytes")
            return
        body = self.rfile.read(length)
        try:
            payload = json.loads(body.decode("utf-8"))
            layout = validate_layout(payload, self.server.allowed_props)
        except (UnicodeDecodeError, ValueError) as exc:
            # json.JSONDecodeError is a ValueError subclass.
            self._json({"ok": False, "error": str(exc)}, 400)
            return
        try:
            with self.server.lock:
                saved_at = write_layout_atomic(self.server.layout_path, layout)
        except OSError:
            self._json({"ok": False, "error": "Failed to save layout"}, 500)
            return
        self._json({"ok": True, "saved_at": saved_at})

    def do_DELETE(self):
        if not self._allowed_host():
            self._reject(403, "Forbidden host or origin")
            return
        if unquote(urlsplit(self.path).path) != "/api/layout":
            self._reject(404, "Not found")
            return
        try:
            with self.server.lock:
                deleted = delete_layout(self.server.layout_path)
        except OSError:
            self._json({"ok": False, "error": "Failed to delete layout"}, 500)
            return
        self._json({"ok": True, "deleted": deleted})

    def _events(self):
        subscriber = queue.Queue(maxsize=64)
        with self.server.lock:
            self.server.subscribers.add(subscriber)
            snapshot = self.server.snapshot()
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self._event("snapshot", snapshot)
            last = time.monotonic()
            while not self.server.stop_event.is_set():
                # FIN is readable even when there are no events to write.
                readable, _, _ = select.select([self.connection], [], [], 0)
                if readable and not self.connection.recv(1, socket.MSG_PEEK):
                    break
                try:
                    event = subscriber.get(timeout=0.25)
                    if event is None:
                        break
                except queue.Empty:
                    event = None
                if event:
                    self._event(event["event"], {k: v for k, v in event.items() if k != "event"})
                if time.monotonic() - last >= 15:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
                    last = time.monotonic()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            with self.server.lock:
                self.server.subscribers.discard(subscriber)
            self.close_connection = True

    def _event(self, name, data):
        self.wfile.write(("event: " + name + "\ndata: " + json.dumps(data, ensure_ascii=False) + "\n\n").encode("utf-8"))
        self.wfile.flush()

    def _static(self, path):
        if path == "/":
            path = "/web/index.html"
        parts = path.replace("\\", "/").split("/")
        if ".." in parts or len(parts) < 3 or parts[1] not in ("web", "assets"):
            self.send_error(404)
            return
        root = (self.server.project_root / parts[1]).resolve()
        target = (self.server.project_root / path.lstrip("/")).resolve()
        if not target.is_relative_to(root) or not target.is_file():
            self.send_error(404)
            return
        try:
            data = target.read_bytes()
        except OSError:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(target.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def create_server(host="127.0.0.1", port=18090, workspace_root=None, project_root=None, config_path=None, **kwargs) -> ThreadingHTTPServer:
    if host != "127.0.0.1":
        raise ValueError("Agent Village only binds to 127.0.0.1")
    project_root = Path(project_root or Path(__file__).resolve().parent)
    config = load_config(config_path or project_root / "data/village.local.json")
    if workspace_root is None:
        # D1: no fixed ~/AgentWorkspace; data/village.local.json (or its defaults) decides.
        workspace_root = config.workspace_root
        kwargs.setdefault("project_roots", config.project_roots)
        if "sources" not in kwargs:
            kwargs["sources"] = {agent: path for agent, path in DEFAULT_SOURCES.items() if agent in config.agents}
    kwargs.setdefault("discover_repos", config.discover_from_sessions)
    kwargs.setdefault("first_run_agent", config.first_run_agent)
    return VillageServer((host, port), workspace_root, project_root, **kwargs)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=18090)
    parser.add_argument("--config", type=Path, default=None, help="settings file (default: data/village.local.json)")
    args = parser.parse_args()
    server = create_server(port=args.port, config_path=args.config)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
