import json
import tempfile
import unittest
from pathlib import Path

from backend.config import load_config


class ConfigTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)

    def test_without_config_or_agentworkspace_uses_session_discovery_only(self):
        cfg = load_config(self.home / "missing.json", home=self.home)
        self.assertIsNone(cfg.workspace_root)
        self.assertEqual(cfg.project_roots, [])
        self.assertTrue(cfg.discover_from_sessions)
        self.assertEqual(cfg.agents, ["claude", "codex", "antigravity"])

    def test_without_config_keeps_agentworkspace_layout_when_present(self):
        (self.home / "AgentWorkspace/projects").mkdir(parents=True)
        cfg = load_config(self.home / "missing.json", home=self.home)
        self.assertEqual(cfg.workspace_root, self.home / "AgentWorkspace")
        self.assertEqual(cfg.project_roots, [self.home / "AgentWorkspace/projects"])

    def test_config_file_expands_home_and_filters_agents(self):
        path = self.home / "village.local.json"
        path.write_text(json.dumps({
            "project_roots": ["~/code", "~/work/repos"],
            "agents": ["codex", "unknown"],
            "discover_from_sessions": False,
        }), encoding="utf-8")
        cfg = load_config(path, home=self.home)
        self.assertEqual(cfg.project_roots, [self.home / "code", self.home / "work/repos"])
        self.assertEqual(cfg.agents, ["codex"])
        self.assertFalse(cfg.discover_from_sessions)
        self.assertIsNone(cfg.workspace_root)

    def test_broken_config_falls_back_to_defaults(self):
        path = self.home / "village.local.json"
        path.write_text("{not json", encoding="utf-8")
        cfg = load_config(path, home=self.home)
        self.assertEqual(cfg.project_roots, [])
        self.assertTrue(cfg.discover_from_sessions)


class ServerConfigTests(unittest.TestCase):
    """D1 end to end: config file only, no AgentWorkspace."""

    def test_server_builds_rooms_from_config_and_discovered_repos(self):
        from server import create_server
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / "code/app-one/.git").mkdir(parents=True)
        (root / "elsewhere/side/.git").mkdir(parents=True)
        cfg = root / "village.local.json"
        cfg.write_text(json.dumps({"project_roots": [str(root / "code")]}), encoding="utf-8")
        server = create_server(port=0, project_root=root, config_path=cfg, sources={})
        self.addCleanup(server.server_close)
        self.assertIsNone(server.workspace_root)
        self.assertEqual([p["name"] for p in server.topology["projects"]], ["app-one"])
        self.assertTrue(server.watcher.discover_repos)
        self.assertEqual(server.watcher._discover(str(root / "elsewhere/side")), "side")
        self.assertEqual(sorted(p["name"] for p in server.scan()["projects"]), ["app-one", "side"])


    def test_first_run_writes_local_topology_once_and_adds_discovered_repos(self):
        from server import create_server
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        for i in range(3):
            (root / f"code/app{i}/.git").mkdir(parents=True)
            (root / f"code/app{i}/index.js").write_text("x", encoding="utf-8")
        (root / "elsewhere/side/.git").mkdir(parents=True)
        cfg = root / "village.local.json"
        cfg.write_text(json.dumps({"project_roots": [str(root / "code")]}), encoding="utf-8")
        server = create_server(port=0, project_root=root, config_path=cfg, sources={})
        self.addCleanup(server.server_close)
        local = root / "data/topology.local.json"
        plan = json.loads(local.read_text(encoding="utf-8"))
        self.assertEqual(sorted(plan["projects"]), ["app0", "app1", "app2"])
        self.assertTrue(all(p.get("floor") in ("B1", "1F", "2F") for p in server.topology["projects"]))
        server.watcher._discover(str(root / "elsewhere/side"))
        server.refresh_topology()
        self.assertIn("side", json.loads(local.read_text(encoding="utf-8"))["projects"])
        self.assertIn("side", [p["name"] for p in server.topology["projects"]])


    def test_casts_endpoint_lists_only_sheets_present_on_this_pc(self):
        import threading
        import urllib.request
        from server import create_server
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        sheets = root / "assets/sprites/dororong"
        sheets.mkdir(parents=True)
        (sheets / "agent_codex.local.json").write_text("{}", encoding="utf-8")
        (sheets / "agent_codex.local.png").write_bytes(b"x")
        (sheets / "agent_claude.local.json").write_text("{}", encoding="utf-8")  # png missing -> not listed
        cfg = root / "village.local.json"
        cfg.write_text(json.dumps({"project_roots": []}), encoding="utf-8")
        server = create_server(port=0, project_root=root, config_path=cfg, sources={})
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        with urllib.request.urlopen(f"http://127.0.0.1:{server.server_address[1]}/api/casts") as res:
            self.assertEqual(json.loads(res.read()), {"agents": ["codex"]})


    def test_snapshot_lists_only_agents_installed_on_this_pc(self):
        from server import create_server
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / "claude-logs").mkdir()
        cfg = root / "village.local.json"
        cfg.write_text(json.dumps({"project_roots": []}), encoding="utf-8")
        sources = {"claude": root / "claude-logs", "codex": root / "no-codex", "antigravity": [root / "no-agy", root / "no-agy-cli"]}
        server = create_server(port=0, project_root=root, config_path=cfg, sources=sources, codex_db_path=root / "missing.sqlite")
        self.addCleanup(server.server_close)
        self.assertEqual(server.snapshot()["agents_present"], ["claude"])  # Muse bridge not configured either
        (root / "data").mkdir(exist_ok=True)
        (root / "data/muse-bridge.local.json").write_text(json.dumps({"enabled": True}), encoding="utf-8")
        self.assertEqual(server.snapshot()["agents_present"], ["claude", "muse"])


if __name__ == "__main__":
    unittest.main()
