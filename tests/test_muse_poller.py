import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from backend.muse_poller import MusePoller, build_muse_agent_links


class MuseTests(unittest.TestCase):
    def test_muse_poller_missing_config_and_timeout_isolation(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "config.json"
            poller = MusePoller(path)
            self.assertEqual(poller.poll_once(), [])
            path.write_text('{"enabled": false}', encoding="utf-8")
            self.assertEqual(poller.poll_once(), [])
            path.write_text('{"enabled": true, "status_url": "http://localhost/status"}', encoding="utf-8")
            for error in (TimeoutError(), OSError(), ValueError()):
                with patch("backend.muse_poller.urlopen", side_effect=error):
                    self.assertEqual(poller.poll_once(), [])
            path.write_text('{invalid', encoding="utf-8")
            self.assertEqual(poller.poll_once(), [])

    def test_muse_poller_parses_remote_sessions_and_tasks(self):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                body = json.dumps(
                    {
                        "sessions": [
                            {
                                "session_id": "one",
                                "project": "alpha",
                                "state": "building",
                                "active_hub": "hub:mcp",
                                "tool": "dispatch_local_task",
                            },
                            {"session_id": "muse:local-poller", "state": "idle", "summary": "heartbeat"},
                        ],
                        "tasks": [
                            {
                                "id": "task_1",
                                "from_session": "one",
                                "target_agent": "codex",
                                "project": "alpha",
                                "status": "running",
                                "summary": "running tests",
                            }
                        ],
                    }
                ).encode()
                self.send_response(200)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                path = Path(temp) / "config.json"
                path.write_text(
                    json.dumps({"enabled": True, "status_url": f"http://127.0.0.1:{http.server_port}/status"}),
                    encoding="utf-8",
                )
                poller = MusePoller(path)
                snap = poller.poll_snapshot()
                self.assertEqual([s["session_id"] for s in snap["sessions"]], ["muse:one"])  # 하트비트 행 제외
                self.assertEqual(snap["sessions"][0]["active_hub"], "hub:mcp")
                self.assertEqual(snap["tasks"][0]["id"], "task_1")
                self.assertEqual(snap["tasks"][0]["from_session"], "muse:one")

                links = build_muse_agent_links(
                    snap["sessions"],
                    snap["tasks"],
                    [{"session_id": "codex:abc", "agent": "codex", "project": "alpha"}],
                )
                types = {l["type"] for l in links}
                self.assertIn("hub-call", types)
                self.assertIn("delegation", types)
        finally:
            http.shutdown()
            http.server_close()
            thread.join()

    def test_push_local_snapshot_dedup_and_redacts_secrets(self):
        received = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                received.append((self.path, body))
                resp = json.dumps({"ok": True, "count": len(body.get("sessions", []))}).encode()
                self.send_response(200)
                self.end_headers()
                self.wfile.write(resp)

            def log_message(self, *args):
                pass

        http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                path = Path(temp) / "config.json"
                path.write_text(
                    json.dumps(
                        {
                            "enabled": True,
                            "status_url": f"http://127.0.0.1:{http.server_port}/status",
                            "dispatch": {"worker_id": "test-pc"},
                        }
                    ),
                    encoding="utf-8",
                )
                poller = MusePoller(path)
                sessions = [
                    {
                        "session_id": "claude:1",
                        "agent": "claude",
                        "state": "building",
                        "project": "alpha",
                        "summary": "checking Bearer supersecrettoken123456 and sk-abcd1234567890",
                        "history": [
                            {"ts": "2026-11-26T07:59:00Z", "state": "thinking", "tool": "read_file", "summary": "Bearer secret9999999999999999"}
                        ],
                    },
                    {"session_id": "muse:skip", "agent": "muse", "state": "idle", "project": "Lounge"},
                ]
                self.assertTrue(poller.push_local_snapshot(sessions))
                # Identical payload within 60s should be deduplicated
                self.assertFalse(poller.push_local_snapshot(sessions))
                self.assertEqual(len(received), 1)
                self.assertEqual(received[0][0], "/local-snapshot")
                sent_sessions = received[0][1]["sessions"]
                self.assertEqual(len(sent_sessions), 1)
                self.assertNotIn("supersecrettoken123456", sent_sessions[0]["summary"])
                self.assertNotIn("sk-abcd1234567890", sent_sessions[0]["summary"])
                self.assertIn("[REDACTED]", sent_sessions[0]["summary"])
                self.assertEqual(len(sent_sessions[0]["recent_history"]), 1)
                self.assertIn("[REDACTED]", sent_sessions[0]["recent_history"][0]["summary"])
        finally:
            http.shutdown()
            http.server_close()
            thread.join()

    def test_push_local_snapshot_includes_voice_bridge_lines(self):
        received = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                received.append(json.loads(self.rfile.read(length).decode("utf-8")))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"ok": true}')

            def log_message(self, *args):
                pass

        http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                history = Path(temp) / "spoken-history.jsonl"
                lines = [
                    {"ts": f"2026-12-01T10:0{i}:00+0900", "source": "codex", "session_hint": "alpha", "spoken_text": f"line {i}"}
                    for i in range(7)
                ]
                lines[-1]["spoken_text"] = "done with Bearer supersecrettoken123456"
                history.write_text("\n".join(json.dumps(x) for x in lines) + "\nnot json\n", encoding="utf-8")
                path = Path(temp) / "config.json"
                path.write_text(
                    json.dumps(
                        {
                            "enabled": True,
                            "status_url": f"http://127.0.0.1:{http.server_port}/status",
                            "spoken_history_path": str(history),
                        }
                    ),
                    encoding="utf-8",
                )
                self.assertTrue(MusePoller(path).push_local_snapshot([]))
                sessions = received[0]["sessions"]
                self.assertEqual(len(sessions), 1)
                voice = sessions[0]
                self.assertEqual(voice["session_id"], "voice-bridge")
                self.assertEqual(voice["project"], "alpha")
                self.assertTrue(voice["summary"].startswith("[codex@alpha] done with"))
                self.assertIn("[REDACTED]", voice["summary"])
                self.assertEqual([h["summary"] for h in voice["recent_history"][:4]], ["line 2", "line 3", "line 4", "line 5"])
                self.assertEqual(len(voice["recent_history"]), 5)

                path.write_text(json.dumps({"enabled": True, "status_url": f"http://127.0.0.1:{http.server_port}/status", "spoken_history_path": False}), encoding="utf-8")
                self.assertTrue(MusePoller(path).push_local_snapshot([{"session_id": "c:1", "agent": "claude"}]))
                self.assertEqual([s["session_id"] for s in received[1]["sessions"]], ["c:1"])
        finally:
            http.shutdown()
            http.server_close()
            thread.join()

    def test_is_safe_muse_url_rejects_spoofed_localhost_prefix(self):
        from backend.muse_poller import is_safe_muse_url

        self.assertTrue(is_safe_muse_url("https://muse.example.com/status", True))
        self.assertTrue(is_safe_muse_url("http://127.0.0.1:8787/status", True))
        self.assertTrue(is_safe_muse_url("http://localhost:8787/status", True))
        self.assertFalse(is_safe_muse_url("http://localhost.example.com/status", True))
        self.assertFalse(is_safe_muse_url("http://127.0.0.1.evil.test/status", True))
        self.assertFalse(is_safe_muse_url("ftp://localhost/status", False))


class Av40ProjectMapTest(unittest.TestCase):
    def test_build_project_map_reads_readme_and_open_tasks(self):
        from backend.muse_poller import build_project_map

        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            alpha = ws / "projects" / "alpha"
            alpha.mkdir(parents=True)
            (alpha / "AGENTS.md").write_text("rules", encoding="utf-8")
            (alpha / "README.md").write_text(
                "# Alpha\n\n![badge](x)\n\nAlpha keeps notes. token sk-" + "B" * 20 + "\n", encoding="utf-8"
            )
            (alpha / "TASKS.md").write_text(
                "| ID | 상태 | 담당 | 범위 |\n|---|---|---|---|\n"
                "| A-2 | 진행 중 | Claude | 새 기능 |\n| A-1 | 완료 | Codex | 옛 일 |\n",
                encoding="utf-8",
            )
            (ws / "projects" / "no-marker").mkdir()
            projects = build_project_map(ws)
            self.assertEqual([p["project"] for p in projects], ["alpha"])
            self.assertTrue(projects[0]["description"].startswith("Alpha keeps notes."))
            self.assertNotIn("sk-BBBB", projects[0]["description"])
            self.assertEqual(projects[0]["open_tasks"], ["A-2 [진행 중] 새 기능"])

    def test_push_project_map_throttles_and_respects_opt_out(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            (ws / "projects" / "alpha" / "AGENTS.md").write_text("x", encoding="utf-8")
            cfg = ws / "muse.json"
            cfg.write_text(
                json.dumps({"enabled": True, "status_url": "https://bridge.example/status", "bearer_token": "t" * 20}),
                encoding="utf-8",
            )
            poller = MusePoller(cfg)
            calls = []

            class Resp:
                def __enter__(self):
                    return self

                def __exit__(self, *a):
                    return False

                def read(self, *a):
                    return b'{"ok": true}'

            def fake_urlopen(req, timeout=None):
                calls.append(req.full_url)
                return Resp()

            with patch("backend.muse_poller.urlopen", fake_urlopen):
                self.assertTrue(poller.push_project_map(ws))
                self.assertFalse(poller.push_project_map(ws))  # within interval
                self.assertEqual(calls, ["https://bridge.example/local-projects"])
                cfg.write_text(
                    json.dumps({"enabled": True, "status_url": "https://bridge.example/status", "sync_project_map": False}),
                    encoding="utf-8",
                )
                self.assertFalse(poller.push_project_map(ws, force=True))
