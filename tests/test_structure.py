import json
import os
import tempfile
import time
import unittest
from pathlib import Path

from backend.structure import (
    FLOOR_CAPACITY,
    add_discovered,
    room_load,
    ensure_local_topology,
    inspect_repo,
    plan_structure,
    refine_with_agent,
)


def make_repo(root: Path, name: str, files: dict[str, str], age_days: float = 0) -> Path:
    repo = root / name
    (repo / ".git").mkdir(parents=True)
    (repo / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    for rel, text in files.items():
        path = repo / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    stamp = time.time() - age_days * 86400
    os.utime(repo / ".git" / "HEAD", (stamp, stamp))
    return repo


class InspectTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_themes_from_file_mix(self):
        cases = {
            "notes": ({f"n{i}.md": "# note" for i in range(8)}, "knowledge"),
            "infra": ({"Dockerfile": "FROM x", ".github/workflows/ci.yml": "on: push", "deploy.sh": "echo"}, "infra"),
            "voice": ({"a.wav": "x", "b.wav": "x", "tts.py": "print()"}, "audio"),
            "board": ({"main.ino": "void setup(){}", "README.md": "firmware"}, "hardware"),
            "site": ({"index.html": "<p>", "app.js": "x", "style.css": "a{}"}, "web"),
        }
        for name, (files, theme) in cases.items():
            info = inspect_repo(make_repo(self.root, name, files))
            self.assertEqual(info["theme"], theme, name)

    def test_readme_line_and_size_tier(self):
        small = inspect_repo(make_repo(self.root, "small", {"README.md": "# Title\n\nA tiny helper for parsing logs.\n"}))
        big = inspect_repo(make_repo(self.root, "big", {f"src/f{i}.py": "x" for i in range(400)}))
        self.assertEqual(small["description"], "A tiny helper for parsing logs.")
        self.assertLess(small["size_tier"], big["size_tier"])
        self.assertTrue(1 <= small["size_tier"] <= 5 and 1 <= big["size_tier"] <= 5)

    def test_skips_dependency_folders(self):
        info = inspect_repo(make_repo(self.root, "deps", {"app.js": "x", **{f"node_modules/p/{i}.js": "x" for i in range(50)}}))
        self.assertEqual(info["files"], 1)


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_many_web_repos_are_spread_over_floors_within_capacity(self):
        repos = {f"web{i:02d}": make_repo(self.root, f"web{i:02d}", {"app.js": "x"}, age_days=i) for i in range(20)}
        plan = plan_structure(repos, known=set())
        for floor, cap in FLOOR_CAPACITY.items():
            load = sum(room_load(p) for p in plan["projects"].values() if p["floor"] == floor)
            self.assertLessEqual(load, cap)
        self.assertEqual(len(plan["projects"]), 20)
        self.assertEqual(plan["auto_hidden"], [])

    def test_least_recent_repos_are_hidden_when_house_is_full(self):
        # one-file repos are tier 1: as many as each floor's area budget holds
        total = sum(int(cap / room_load({"size_tier": 1})) for cap in FLOOR_CAPACITY.values())
        repos = {f"r{i:02d}": make_repo(self.root, f"r{i:02d}", {"a.md": "x"}, age_days=i) for i in range(total + 4)}
        plan = plan_structure(repos, known=set())
        self.assertEqual(len(plan["projects"]), total)
        self.assertEqual(sorted(plan["auto_hidden"]), [f"r{i:02d}" for i in range(total, total + 4)])

    def test_known_projects_are_left_alone(self):
        repos = {"mine": make_repo(self.root, "mine", {"a.js": "x"}), "new": make_repo(self.root, "new", {"a.js": "x"})}
        plan = plan_structure(repos, known={"mine"})
        self.assertEqual(list(plan["projects"]), ["new"])

    def test_ensure_local_topology_writes_once(self):
        repos = {"one": make_repo(self.root, "one", {"a.js": "x"})}
        path = self.root / "topology.local.json"
        self.assertTrue(ensure_local_topology(path, repos, known=set()))
        first = path.read_text(encoding="utf-8")
        repos["two"] = make_repo(self.root, "two", {"b.js": "x"})
        self.assertFalse(ensure_local_topology(path, repos, known=set()))
        self.assertEqual(path.read_text(encoding="utf-8"), first)
        self.assertEqual(json.loads(first)["generated_by"], "heuristic")


    def test_discovered_repo_makes_room_by_hiding_least_recent(self):
        total = sum(int(cap / room_load({"size_tier": 1})) for cap in FLOOR_CAPACITY.values())
        repos = {f"r{i:02d}": make_repo(self.root, f"r{i:02d}", {"a.md": "x"}, age_days=i) for i in range(total)}
        path = self.root / "topology.local.json"
        ensure_local_topology(path, repos, known=set())
        before = json.loads(path.read_text(encoding="utf-8"))["projects"]
        big = make_repo(self.root, "live-big", {f"s/{i}.js": "x" for i in range(1300)})
        self.assertTrue(add_discovered(path, {"live-big": big}, known=set()))
        plan = json.loads(path.read_text(encoding="utf-8"))
        self.assertIn("live-big", plan["projects"])
        for floor, cap in FLOOR_CAPACITY.items():
            load = sum(room_load(p) for p in plan["projects"].values() if p["floor"] == floor)
            self.assertLessEqual(load, cap, floor)
        hidden = plan["auto_hidden"]
        floor = plan["projects"]["live-big"]["floor"]
        same_floor = sorted((n for n, e in before.items() if e["floor"] == floor), key=lambda n: before[n]["last_active"])
        self.assertEqual(hidden, sorted(same_floor[:len(hidden)]))  # the oldest rooms on that floor
        self.assertTrue(hidden)


class AgentRefineTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repos = {n: make_repo(self.root, n, {"app.js": "x"}) for n in ("api", "web", "docs")}
        self.plan = plan_structure(self.repos, known=set())

    def runner_returning(self, text):
        calls = []

        def runner(cmd, cwd, timeout):
            calls.append(cmd)
            return 0, text, ""

        return runner, calls

    def test_valid_agent_answer_is_merged_and_junk_is_dropped(self):
        answer = "Sure! here it is:\n" + json.dumps({
            "projects": {
                "docs": {"zone": "knowledge_core", "description": "사용자 문서 사이트", "size_tier": 2},
                "api": {"zone": "not-a-zone", "description": "x" * 500, "size_tier": 99},
                "ghost": {"zone": "utility"},
            },
            "relations": [
                {"from": "web", "to": "api", "label": "REST 호출", "type": "data-flow"},
                {"from": "web", "to": "ghost", "label": "x", "type": "data-flow"},
            ],
        }) + "\nDone."
        runner, calls = self.runner_returning(answer)
        refined = refine_with_agent(self.plan, self.repos, "claude", runner=runner, cli_resolver=lambda a: "claude")
        self.assertEqual(refined["generated_by"], "agent:claude")
        self.assertEqual(refined["projects"]["docs"]["zone"], "knowledge_core")
        self.assertEqual(refined["projects"]["docs"]["description"], "사용자 문서 사이트")
        self.assertNotEqual(refined["projects"]["api"]["zone"], "not-a-zone")
        self.assertLessEqual(len(refined["projects"]["api"]["description"]), 80)
        self.assertTrue(1 <= refined["projects"]["api"]["size_tier"] <= 5)
        self.assertNotIn("ghost", refined["projects"])
        self.assertEqual(refined["relations"], [{"from": "web", "to": "api", "label": "REST 호출", "type": "data-flow"}])
        self.assertEqual(calls[0][0], "claude")

    def test_agent_failure_keeps_heuristic_plan(self):
        runner, _ = self.runner_returning("I cannot do that")
        refined = refine_with_agent(self.plan, self.repos, "codex", runner=runner, cli_resolver=lambda a: "codex")
        self.assertEqual(refined["generated_by"], "heuristic")
        self.assertEqual(refined["projects"], self.plan["projects"])

    def test_missing_cli_keeps_heuristic_plan(self):
        refined = refine_with_agent(self.plan, self.repos, "claude", runner=None, cli_resolver=lambda a: None)
        self.assertEqual(refined["generated_by"], "heuristic")


if __name__ == "__main__":
    unittest.main()
