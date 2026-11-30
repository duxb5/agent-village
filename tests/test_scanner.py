import json
import tempfile
import unittest
from pathlib import Path

from backend.scanner import scan_workspace


class ScannerTests(unittest.TestCase):
    OWNER_OVERRIDES = Path(__file__).resolve().parents[1] / "data/topology.overrides.json"

    @unittest.skipUnless(OWNER_OVERRIDES.exists(), "owner-only overrides are not in the release build")
    def test_configured_projects_have_requested_zones_and_tiers(self):
        config = json.loads(self.OWNER_OVERRIDES.read_text(encoding="utf-8"))
        expected = {
            "personal-wiki": ("knowledge_core", 5), "knowledge-inbox": ("knowledge_core", 5), "personal-notes": ("knowledge_core", 2),
            "mcp-making": ("utility", 3), "Settings": ("utility", 3), "Automation": ("utility", 3),
            "Agent visualization": ("studio", 5), "sovits-control-bridge": ("studio", 4), "streamdeck-setup": ("studio", 3),
            "household-double-entry-app": ("standalone", 4), "Korean": ("standalone", 2), "Travel": ("standalone", 1),
        }
        self.assertEqual({name: (config["projects"][name]["zone"], config["projects"][name]["size_tier"]) for name in expected}, expected)

    def test_scan_assigns_size_tiers_and_zones(self):
        self.overrides.write_text(json.dumps({"include": ["sovits", "knowledge-inbox", "Travel", "Settings"], "projects": {"alpha": {"size_tier": 8, "zone": "utility"}, "Travel": {"size_tier": -2, "zone": "standalone"}}}), encoding="utf-8")
        projects = {p["name"]: p for p in self.scan()["projects"]}
        self.assertEqual((projects["alpha"]["size_tier"], projects["alpha"]["zone"]), (5, "utility"))
        self.assertEqual((projects["Travel"]["size_tier"], projects["Travel"]["zone"]), (1, "standalone"))
        self.assertEqual(projects["sovits"]["zone"], "studio")
        self.assertEqual(projects["knowledge-inbox"]["zone"], "knowledge_core")
        self.assertEqual(projects["Settings"]["zone"], "utility")
        self.assertTrue(all(1 <= p["size_tier"] <= 5 for p in projects.values()))
    def test_scan_generates_hubs_and_shared_links(self):
        (self.projects / "sovits" / ".git").mkdir(parents=True)
        (self.root / ".mcp.json").write_text('{"mcpServers":{"qmd":{"env":{"KEY":"SECRET123"}}}}', encoding="utf-8")
        self.overrides.write_text(json.dumps({"projects": {name: {"mcps": ["qmd"], "skills": ["coding"], "auth": ["GitHub Private Repo (gh keyring)"]} for name in ("alpha", "sovits")}}), encoding="utf-8")
        result = self.scan()
        self.assertEqual({h["id"] for h in result["hubs"]}, {"hub:mcp", "hub:skills", "hub:auth"})
        self.assertEqual(len(result["hub_links"]), 6)
        self.assertEqual({link["type"] for link in result["shared_links"]}, {"shared-mcp", "shared-auth"})
        self.assertTrue(all(link["items"] for link in result["shared_links"]))
        self.assertEqual({p["id"]: p["theme"] for p in result["projects"]}, {"alpha": "knowledge", "sovits": "audio"})
        self.assertNotIn("SECRET123", json.dumps(result))

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.projects = self.root / "projects"
        self.projects.mkdir()
        self.project = self.projects / "alpha"
        (self.project / ".git").mkdir(parents=True)
        self.overrides = self.root / "overrides.json"
        self.overrides.write_text('{}', encoding="utf-8")

    def scan(self):
        return scan_workspace(self.root, self.overrides, self.root / "agy.json")

    def test_scan_extracts_git_projects_and_excludes_non_git(self):
        (self.projects / "conversations").mkdir()
        (self.projects / "extra").mkdir()
        self.overrides.write_text(json.dumps({"include": ["extra"], "exclude": ["alpha"]}), encoding="utf-8")
        self.assertEqual([p["id"] for p in self.scan()["projects"]], ["extra"])
        self.overrides.write_text('{}', encoding="utf-8")
        self.assertEqual([p["id"] for p in self.scan()["projects"]], ["alpha"])

    def test_scan_mcp_never_leaks_env_or_secret_args(self):
        config = {"mcpServers": {"qmd": {"env": {"API_KEY": "SECRET123"}, "args": ["SECRET123"]}}}
        for path in (self.root / ".mcp.json", self.root / "agy.json"):
            path.write_text(json.dumps(config), encoding="utf-8")
        result = self.scan()
        self.assertNotIn("SECRET123", json.dumps(result))
        self.assertEqual(result["mcps"], [{"name": "qmd", "scope": "shared"}, {"name": "qmd", "scope": "antigravity"}])

    def test_scan_parses_wrangler_and_github_workflows(self):
        (self.project / "wrangler.toml").write_text('name = "worker"\n[[d1_databases]]\nbinding = "DB"\n', encoding="utf-8")
        workflows = self.project / ".github/workflows"
        workflows.mkdir(parents=True)
        (workflows / "job.yml").write_text('name: Build\non:\n  push:\n', encoding="utf-8")
        routines = self.scan()["projects"][0]["routines"]
        self.assertTrue(all(any(text in r for r in routines) for text in ("worker", "DB", "job.yml", "push")))

    def test_scan_merges_inventory_and_overrides(self):
        (self.root / ".mcp.json").write_text('{"mcpServers":{"qmd":{}}}', encoding="utf-8")
        inventory = self.projects / "knowledge-inbox/docs/WORKSPACE-INVENTORY.md"
        inventory.parent.mkdir(parents=True)
        inventory.write_text('| 프로젝트 | 역할 | 기술 | 자주 연계하는 스킬 · MCP |\n|---|---|---|---|\n| `alpha` | 설명 | x | `qmd`, `coding` |\n', encoding="utf-8")
        self.overrides.write_text(json.dumps({"projects": {"alpha": {"auth": ["oauth"], "apis": ["api"], "routines": ["job", "job"], "skills": ["coding"]}}, "relations": [{"from": "alpha", "to": "beta"}]}), encoding="utf-8")
        result = self.scan()
        p = result["projects"][0]
        self.assertEqual((p["mcps"], p["skills"], p["auth"], p["apis"], p["routines"]), (["qmd"], ["coding"], ["oauth"], ["api"], ["job"]))
        self.assertEqual(p["description"], "설명")
        self.assertEqual(len(result["relations"]), 1)


class ScannerProjectRootsTests(unittest.TestCase):
    """D1: projects can live anywhere; no AgentWorkspace required."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for repo in ("code/app-one", "code/app-two", "work/tool"):
            (self.root / repo / ".git").mkdir(parents=True)
        (self.root / "code/notes").mkdir()  # not a repo

    def test_scans_configured_roots_without_workspace(self):
        result = scan_workspace(None, self.root / "missing-overrides.json", self.root / "agy.json",
                                project_roots=[self.root / "code", self.root / "work", self.root / "nope"])
        self.assertEqual(sorted(p["name"] for p in result["projects"]), ["app-one", "app-two", "tool"])
        self.assertEqual(result["mcps"], [])

    def test_session_discovered_repos_join_the_topology(self):
        result = scan_workspace(None, self.root / "missing-overrides.json", self.root / "agy.json",
                                project_roots=[], extra_repos={"side-project": self.root / "elsewhere/side-project"})
        self.assertEqual([p["name"] for p in result["projects"]], ["side-project"])


class ScannerLocalTopologyTests(unittest.TestCase):
    """D2: first-run structuring writes data/topology.local.json; repo overrides still win."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for repo in ("code/mine", "code/fresh", "code/old"):
            (self.root / repo / ".git").mkdir(parents=True)
        self.overrides = self.root / "overrides.json"
        self.overrides.write_text(json.dumps({"projects": {"mine": {"zone": "utility", "description": "repo wins"}}}), encoding="utf-8")
        self.local = self.root / "topology.local.json"
        self.local.write_text(json.dumps({
            "projects": {"mine": {"zone": "standalone", "description": "local loses", "floor": "B1"},
                         "fresh": {"zone": "studio", "floor": "2F", "size_tier": 4, "description": "auto"}},
            "relations": [{"from": "fresh", "to": "mine", "label": "uses", "type": "data-flow"}],
            "auto_hidden": ["old"],
        }), encoding="utf-8")

    def scan(self, extra=None):
        return scan_workspace(None, self.overrides, self.root / "agy.json", project_roots=[self.root / "code"],
                              extra_repos=extra, local_overrides_path=self.local)

    def test_local_file_fills_unknown_projects_and_repo_overrides_win(self):
        projects = {p["name"]: p for p in self.scan()["projects"]}
        self.assertEqual(set(projects), {"mine", "fresh"})
        self.assertEqual((projects["mine"]["zone"], projects["mine"]["description"]), ("utility", "repo wins"))
        self.assertEqual(projects["mine"]["floor"], "B1")  # field-level merge keeps the planned floor
        self.assertEqual((projects["fresh"]["zone"], projects["fresh"]["floor"], projects["fresh"]["size_tier"]), ("studio", "2F", 4))
        self.assertIn({"from": "fresh", "to": "mine", "label": "uses", "type": "data-flow"}, self.scan()["relations"])

    def test_auto_hidden_repo_returns_when_a_session_runs_in_it(self):
        names = {p["name"] for p in self.scan(extra={"old": self.root / "code/old"})["projects"]}
        self.assertIn("old", names)
