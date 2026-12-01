import http.client
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path

from server import create_server


class ServerTests(unittest.TestCase):
    def test_server_state_includes_agent_links(self):
        status, body = self.request("/api/state")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["agent_links"], [])

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / "web").mkdir()
        (self.root / "assets").mkdir()
        (self.root / "web/index.html").write_text("hello", encoding="utf-8")
        (self.root / "assets/icon.txt").write_text("icon", encoding="utf-8")
        self.server = create_server(port=0, workspace_root=self.root, project_root=self.root, sources={})
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, path):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        conn.request("GET", path)
        response = conn.getresponse()
        result = response.status, response.read()
        conn.close()
        return result

    def test_topology_and_state_endpoints(self):
        for path, keys in (("/api/topology?refresh=1", {"projects", "mcps", "relations"}), ("/api/state", {"sessions"})):
            status, body = self.request(path)
            self.assertEqual(status, 200)
            self.assertTrue(keys <= json.loads(body).keys())

    def test_sse_snapshot_and_disconnect_cleanup(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        conn.request("GET", "/api/events")
        response = conn.getresponse()
        self.assertEqual(response.readline(), b"event: snapshot\n")
        payload = json.loads(response.readline().decode("utf-8").removeprefix("data: "))
        self.assertIn("sessions", payload)
        self.assertIn("agent_links", payload)
        response.close()
        conn.close()
        deadline = time.monotonic() + 3
        while self.server.subscribers and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertFalse(self.server.subscribers)

    def test_static_files_and_path_traversal_blocked(self):
        self.assertEqual(self.request("/")[1], b"hello")
        self.assertEqual(self.request("/assets/icon.txt")[1], b"icon")
        for path in ("/../server.py", "/web/%2e%2e/server.py"):
            self.assertIn(self.request(path)[0], (403, 404))

    def test_dns_rebinding_host_header_rejected(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        conn.request("GET", "/api/state", headers={"Host": "evil.example.com:18090"})
        response = conn.getresponse()
        response.read()
        conn.close()
        self.assertEqual(response.status, 403)

    def test_muse_task_log_endpoint(self):
        logs = self.server.muse_dispatcher.run_logs
        logs.start("task_abc", {"agent": "claude", "project": "alpha", "mode": "read_only"})
        logs.append("task_abc", "stdout", "first line")
        logs.append("task_abc", "stderr", "second line")
        logs.finish("task_abc", {"status": "completed", "exit_code": 0, "summary": "done", "output": "first line"})

        # Normal read
        status, body = self.request("/api/muse-tasks/task_abc/log")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertTrue(data["exists"])
        self.assertEqual(data["task_id"], "task_abc")
        self.assertEqual(len(data["events"]), 2)
        self.assertEqual(data["next_offset"], 2)
        self.assertEqual(data["final"]["status"], "completed")

        # Incremental offset read
        status, body = self.request("/api/muse-tasks/task_abc/log?offset=1")
        self.assertEqual(status, 200)
        inc = json.loads(body)
        self.assertTrue(inc["exists"])
        self.assertEqual(len(inc["events"]), 1)
        self.assertEqual(inc["events"][0]["text"], "second line")
        self.assertEqual(inc["next_offset"], 2)

        # Missing log file -> exists: false + matching task from server.muse_tasks or null
        self.server.muse_tasks = [{"id": "old_task", "status": "completed", "project": "alpha"}]
        status, body = self.request("/api/muse-tasks/old_task/log")
        self.assertEqual(status, 200)
        missing = json.loads(body)
        self.assertFalse(missing["exists"])
        self.assertEqual(missing["task_id"], "old_task")
        self.assertEqual(missing["task"]["project"], "alpha")
        self.assertEqual(missing["events"], [])
        self.assertIsNone(missing["final"])
        self.assertEqual(missing["next_offset"], 0)

        status, body = self.request("/api/muse-tasks/unknown_task/log")
        self.assertEqual(status, 200)
        self.assertIsNone(json.loads(body)["task"])

        # Traversal / invalid task id -> 400
        for bad_path in (
            "/api/muse-tasks/../secret/log",
            "/api/muse-tasks/%2e%2e/log",
            "/api/muse-tasks/bad.id/log",
        ):
            status, _ = self.request(bad_path)
            self.assertEqual(status, 400, bad_path)

        # Bad Host header -> 403
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        conn.request("GET", "/api/muse-tasks/task_abc/log", headers={"Host": "evil.example.com:18090"})
        response = conn.getresponse()
        response.read()
        conn.close()
        self.assertEqual(response.status, 403)
