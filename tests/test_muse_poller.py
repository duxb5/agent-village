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
