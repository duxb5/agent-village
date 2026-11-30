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
