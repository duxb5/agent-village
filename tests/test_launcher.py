import json
import socket
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import village


class _OtherApp(BaseHTTPRequestHandler):
    def do_GET(self):
        body = json.dumps({"app": "something-else"}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class PortTests(unittest.TestCase):
    def test_busy_port_moves_to_next_free_one(self):
        with socket.socket() as busy:
            busy.bind(("127.0.0.1", 0))
            busy.listen()
            port = busy.getsockname()[1]
            self.assertFalse(village.port_is_free(port))
            self.assertNotEqual(village.pick_port(port, tries=20), port)

    def test_other_app_on_port_is_not_village(self):
        server = HTTPServer(("127.0.0.1", 0), _OtherApp)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)  # cleanups run last-in first-out: shutdown, then close
        self.addCleanup(server.shutdown)
        self.assertFalse(village.is_village(server.server_address[1]))
        self.assertFalse(village.is_village(_free_port()))

    def test_old_python_gets_a_plain_message(self):
        msg = village.python_problem((3, 9, 7))
        self.assertIn("3.11", msg)
        self.assertIsNone(village.python_problem((3, 12, 0)))


class StartStopTests(unittest.TestCase):
    def test_start_then_stop_a_real_server(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        state = Path(tmp.name) / "village.run.local.json"
        log = Path(tmp.name) / "village.local.log"
        port = _free_port()
        result = village.start(port=port, open_browser=False, state_path=state, log_path=log, timeout=20)
        self.addCleanup(lambda: village.stop(state_path=state))
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["port"], port)
        self.assertTrue(village.is_village(port))
        again = village.start(port=port, open_browser=False, state_path=state, log_path=log, timeout=20)
        self.assertTrue(again["already_running"])
        self.assertEqual(village.status(state_path=state)["port"], port)
        self.assertTrue(village.stop(state_path=state)["stopped"])
        self.assertFalse(village.is_village(port))
        self.assertFalse(state.exists())

    def test_stop_never_kills_a_process_that_is_not_village(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        state = Path(tmp.name) / "village.run.local.json"
        server = HTTPServer(("127.0.0.1", 0), _OtherApp)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)  # cleanups run last-in first-out: shutdown, then close
        self.addCleanup(server.shutdown)
        import os
        state.write_text(json.dumps({"pid": os.getpid(), "port": server.server_address[1]}), encoding="utf-8")
        result = village.stop(state_path=state)
        self.assertFalse(result["stopped"])  # this test process is still alive
        self.assertFalse(state.exists())  # stale record cleaned up

    def test_start_records_health_pid_when_launcher_is_a_shim(self):
        """Windows venv pythonw.exe spawns a child server; start() must record /api/health's PID."""
        from unittest import mock

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        state = Path(tmp.name) / "village.run.local.json"
        log = Path(tmp.name) / "village.local.log"
        port = _free_port()

        class _FakeProc:
            pid = 11111
            returncode = None

            def poll(self):
                return None

        health_calls = [None, {"app": "agent-village", "port": port, "pid": 22222}]
        with (
            mock.patch.object(village.subprocess, "Popen", return_value=_FakeProc()),
            mock.patch.object(village, "health", side_effect=lambda p, timeout=0.8: health_calls.pop(0) if health_calls else None),
            mock.patch.object(village, "port_is_free", return_value=True),
        ):
            result = village.start(port=port, open_browser=False, state_path=state, log_path=log, timeout=5)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["pid"], 22222)
        saved = json.loads(state.read_text(encoding="utf-8"))
        self.assertEqual(saved["pid"], 22222)

    def test_stop_blocks_when_muse_tasks_are_running_unless_forced(self):
        from unittest import mock

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        state = Path(tmp.name) / "village.run.local.json"
        port = _free_port()
        state.write_text(json.dumps({"pid": 33333, "port": port}), encoding="utf-8")
        active_info = {
            "app": "agent-village",
            "port": port,
            "pid": 33333,
            "active_tasks": [{"id": "task_01", "agent": "codex", "project": "nest-hub"}],
        }

        with (
            mock.patch.object(village, "health", return_value=active_info),
            mock.patch.object(village.os, "kill") as kill_mock,
        ):
            blocked = village.stop(state_path=state)
            self.assertFalse(blocked["stopped"])
            self.assertTrue(blocked["blocked"])
            self.assertIn("task_01", blocked["reason"])
            kill_mock.assert_not_called()
            self.assertTrue(state.exists())

        health_seq = [active_info, None, None]
        with (
            mock.patch.object(village, "health", side_effect=lambda p, timeout=0.8: health_seq.pop(0) if health_seq else None),
            mock.patch.object(village.os, "kill") as kill_mock,
        ):
            forced = village.stop(state_path=state, force=True)
            self.assertTrue(forced["stopped"])
            kill_mock.assert_called_once()
            self.assertFalse(state.exists())


if __name__ == "__main__":
    unittest.main()
