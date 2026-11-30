import json
import os
import sqlite3
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from backend.watcher import SessionWatcher


class WatcherTests(unittest.TestCase):
    def test_codex_worktree_maps_project_via_git_origin_url(self):
        db = self.root / "state.sqlite"
        conn = sqlite3.connect(db)
        try:
            with conn:
                conn.execute("CREATE TABLE threads (id TEXT, rollout_path TEXT, updated_at REAL, cwd TEXT, name TEXT, title TEXT, model TEXT, originator TEXT, archived INTEGER, git_origin_url TEXT)")
                conn.execute("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", ("one", "", time.time(), "/scratch/wt-v2-backend", "", "", "", "", 0, "https://github.com/duxb5/agent-visualization.git"))
        finally:
            conn.close()
        watcher = SessionWatcher({"codex": self.root}, ["Agent visualization"], codex_db_path=db)
        watcher.poll_once()
        self.assertEqual(watcher.get_snapshot()["sessions"][0]["project"], "Agent visualization")

    def test_codex_jsonl_repo_hints_map_worktrees(self):
        watcher = SessionWatcher({"codex": self.root}, ["Agent visualization"], codex_db_path=self.root / "missing.sqlite")
        for i, payload in enumerate(({"git_origin_url": "https://github.com/duxb5/AGENT_visualization.git"}, {"repo": {"url": "git@github.com:duxb5/agent-visualization.git"}})):
            self.append(self.root / f"repo{i}.jsonl", {"type": "session_meta" if i else "turn_context", "payload": {"cwd": "/scratch/wt-v2-backend", **payload}})
        watcher.poll_once()
        self.assertEqual([s["project"] for s in watcher.get_snapshot()["sessions"]], ["Agent visualization"] * 2)

    def test_watcher_maps_agy_project_from_transcript_content(self):
        path = self.root / "conversation/.system_generated/logs/transcript.jsonl"
        path.parent.mkdir(parents=True)
        self.append(path, {"type": "PLANNER_RESPONSE", "content": "read projects/knowledge-inbox/README.md"})
        watcher = SessionWatcher({"antigravity": self.root}, ["inbox", "knowledge-inbox"])
        watcher.poll_once()
        self.assertEqual(watcher.get_snapshot()["sessions"][0]["project"], "knowledge-inbox")
        self.assertEqual(watcher._project("/projects/knowledge-inbox/inbox"), "knowledge-inbox")

    def test_watcher_reads_codex_sqlite_threads_and_extended_cwd(self):
        db = self.root / "state.sqlite"
        conn = sqlite3.connect(db)
        try:
            with conn:
                conn.execute("CREATE TABLE threads (id TEXT, rollout_path TEXT, updated_at REAL, cwd TEXT, name TEXT, title TEXT, model TEXT, originator TEXT, archived INTEGER)")
                conn.execute("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", ("one", "", time.time(), r"\\?\C:\Users\jun\AgentWorkspace\projects\Automation", "세션 퇴장 후 재입장 자동화", "", "", "", 0))
        finally:
            conn.close()
        watcher = SessionWatcher({"codex": self.root}, ["Automation"], codex_db_path=db)
        watcher.poll_once()
        session = watcher.get_snapshot()["sessions"][0]
        self.assertEqual((session["project"], session["state"], session["summary"]), ("Automation", "thinking", "세션 퇴장 후 재입장 자동화"))

    def test_codex_database_forces_old_rollout_and_links_threads(self):
        db = self.root / "state.sqlite"
        rollout = self.root / "old.jsonl"
        self.append(rollout, {"type": "user"})
        os.utime(rollout, (time.time() - 4000, time.time() - 4000))
        conn = sqlite3.connect(db)
        try:
            with conn:
                conn.execute("CREATE TABLE threads (id TEXT, rollout_path TEXT, updated_at REAL, cwd TEXT, name TEXT, title TEXT, model TEXT, originator TEXT, archived INTEGER)")
                conn.execute("CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT)")
                for thread_id, path in (("parent", str(rollout)), ("child", "")):
                    conn.execute("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", (thread_id, path, time.time() - 1000, "/projects/Automation", "fallback", "", "", "", 0))
                conn.execute("INSERT INTO thread_spawn_edges VALUES ('parent', 'child', 'running')")
        finally:
            conn.close()
        watcher = SessionWatcher({"codex": self.root}, ["Automation"], codex_db_path=db)
        watcher.poll_once()
        snapshot = watcher.get_snapshot()
        self.assertEqual(len(snapshot["sessions"]), 2)
        self.assertTrue(all(s["project"] == "Automation" and s["summary"] == "fallback" for s in snapshot["sessions"]))
        self.assertEqual(len([link for link in snapshot["agent_links"] if link["type"] == "delegation"]), 1)

    def test_watcher_detects_cli_delegation_and_hub_call(self):
        path = self.root / "s.jsonl"
        for command, target in (("codex.exe exec", "codex"), ("claude.exe --model opus", "claude"), ("agy --model x", "antigravity")):
            self.append(path, {"type": "function_call", "name": "shell", "arguments": json.dumps({"command": command})})
            self.watcher.poll_once()
            link = next(x for x in self.watcher.get_snapshot()["agent_links"] if x["type"] == "delegation")
            self.assertEqual(link["to_agent"], target)
            self.assertIsNone(link["to_session"])
        self.append(path, {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "invoke_subagent", "input": {}}]}})
        self.watcher.poll_once()
        self.assertEqual(self.watcher.get_snapshot()["sessions"][0]["delegating_to"]["kind"], "subagent")
        self.append(path, {"type": "function_call", "name": "playwright_navigate", "arguments": "{}"})
        self.watcher.poll_once()
        snapshot = self.watcher.get_snapshot()
        self.assertTrue(any(x["type"] == "hub-call" and x["to_hub"] == "hub:mcp" for x in snapshot["agent_links"]))
        self.assertEqual(snapshot["sessions"][0]["delegating_to"]["kind"], "subagent")

    def test_claude_skill_tool_routes_to_skills_hub(self):
        path = self.root / "skill.jsonl"
        self.append(path, {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Skill", "input": {"skill": "sprite-reference"}}]}})
        self.watcher.poll_once()
        session = self.watcher.get_snapshot()["sessions"][0]
        self.assertEqual(session["active_hub"], "hub:skills")
        self.append(path, {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "mcp__qmd__query", "input": {}}]}})
        self.watcher.poll_once()
        self.assertEqual(self.watcher.get_snapshot()["sessions"][0]["active_hub"], "hub:mcp")

    def test_active_hub_sticky_after_fast_follow_up_calls(self):
        path = self.root / "sticky.jsonl"
        base = time.time() - 60

        def call(offset, name, arguments):
            ts = datetime.fromtimestamp(base + offset, timezone.utc).isoformat()
            self.append(path, {"type": "function_call", "timestamp": ts, "name": name, "arguments": json.dumps(arguments)})
            self.watcher.poll_once()
            return self.watcher.get_snapshot()

        def hub(snapshot):
            return snapshot["sessions"][0]["active_hub"]

        self.assertEqual(hub(call(0, "read_file", {"path": "C:/x/.claude/skills/coding/SKILL.md"})), "hub:skills")
        snap = call(1.2, "shell", {"command": "ls"})
        self.assertEqual(hub(snap), "hub:skills", "non-hub call within 8s keeps the hub")
        self.assertEqual(snap["sessions"][0]["active_tool_target"], "read_file")
        self.assertTrue(any(x["type"] == "hub-call" and x["to_hub"] == "hub:skills" for x in snap["agent_links"]))
        self.assertEqual(hub(call(7.5, "shell", {"command": "ls"})), "hub:skills")
        self.assertEqual(hub(call(8.5, "shell", {"command": "ls"})), "", "expires 8s after the hub call")
        self.assertEqual(hub(call(9, "mcp__qmd__query", {})), "hub:mcp")
        self.assertEqual(hub(call(10, "Skill", {"skill": "x"})), "hub:skills", "a new hub call replaces the old one")
        ts = datetime.fromtimestamp(base + 11, timezone.utc).isoformat()
        self.append(path, {"type": "assistant", "timestamp": ts, "message": {"role": "assistant", "stop_reason": "end_turn", "content": [{"type": "text", "text": "done"}]}})
        self.watcher.poll_once()
        self.assertEqual(hub(self.watcher.get_snapshot()), "", "idle clears the hub")
        self.assertEqual(hub(call(12, "shell", {"command": "ls"})), "", "idle does not revive the hub")

    def test_watcher_detects_cowork_in_same_project(self):
        for name in ("a", "b"):
            self.append(self.root / (name + ".jsonl"), {"type": "user", "cwd": "/projects/personal-wiki"})
        self.watcher.poll_once()
        links = self.watcher.get_snapshot()["agent_links"]
        self.assertEqual(len([x for x in links if x["type"] == "co-work" and x["project"] == "personal-wiki"]), 1)

    def test_delegation_prefers_same_project_and_expires(self):
        codex = self.root / "codex"
        claude = self.root / "claude"
        codex.mkdir()
        claude.mkdir()
        self.watcher = SessionWatcher({"codex": codex, "claude": claude}, ["personal-wiki", "knowledge-inbox"], codex_db_path=self.root / "missing.sqlite")
        self.append(codex / "source.jsonl", {"type": "function_call", "name": "shell", "arguments": '{"command":"claude.exe"}', "cwd": "/projects/personal-wiki"})
        for project in ("personal-wiki", "knowledge-inbox"):
            self.append(claude / (project + ".jsonl"), {"type": "user", "cwd": "/projects/" + project})
        self.watcher.poll_once()
        snapshot = self.watcher.get_snapshot()
        link = next(x for x in snapshot["agent_links"] if x["type"] == "delegation")
        target = next(s for s in snapshot["sessions"] if s["session_id"] == link["to_session"])
        self.assertEqual(target["project"], "personal-wiki")
        self.watcher.delegation_times[link["from_session"]] -= 301
        self.assertFalse(any(x["type"] == "delegation" for x in self.watcher.get_snapshot()["agent_links"]))

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.watcher = SessionWatcher({"codex": self.root}, ["knowledge-inbox", "personal-wiki"], codex_db_path=self.root / "missing.sqlite")

    def append(self, path, obj):
        with path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(obj) + "\n")

    def test_multi_session_clones_for_same_agent(self):
        for i, name in enumerate(("knowledge-inbox", "personal-wiki")):
            self.append(self.root / f"{i}.jsonl", {"type": "turn_context", "payload": {"cwd": "/projects/" + name}})
        self.watcher.poll_once()
        sessions = self.watcher.get_snapshot()["sessions"]
        self.assertEqual({s["project"] for s in sessions}, {"knowledge-inbox", "personal-wiki"})
        self.assertEqual(len({s["session_id"] for s in sessions}), 2)

    def test_incremental_tail_and_corrupted_jsonl_line_ignored(self):
        path = self.root / "s.jsonl"
        self.append(path, {"type": "user"})
        self.watcher.poll_once()
        with path.open("ab") as f:
            f.write(b'broken\n{"type":"assistant","content":"part')
        self.assertEqual(self.watcher.poll_once(), [])
        with path.open("ab") as f:
            f.write(b'ial"}\n')
        self.assertEqual(self.watcher.poll_once()[0]["summary"], "partial")
        self.assertEqual(self.watcher.poll_once(), [])

    def test_summary_preserved_unmasked_and_error_scope(self):
        path = self.root / "s.jsonl"
        self.append(path, {"type": "assistant", "content": "real work summary"})
        self.append(path, {"type": "tool_result", "content": "test failed"})
        events = self.watcher.poll_once()
        self.assertEqual(events[0]["summary"], "real work summary")
        self.assertEqual(events[-1]["state"], "building")
        self.append(path, {"type": "system", "level": "ERROR"})
        self.assertEqual(self.watcher.poll_once()[-1]["state"], "error")

    def test_session_expiration_emits_removed(self):
        path = self.root / "s.jsonl"
        self.append(path, {"type": "user"})
        self.watcher.poll_once()
        sid = self.watcher.get_snapshot()["sessions"][0]["session_id"]
        self.watcher.activity[sid] -= 901
        self.assertEqual(self.watcher.poll_once(), [{"event": "session_removed", "session_id": sid}])

    def test_history_limit_and_explicit_waiting(self):
        path = self.root / "s.jsonl"
        for i in range(15):
            self.append(path, {"type": "assistant", "content": str(i)})
        self.append(path, {"type": "approval_required"})
        self.watcher.poll_once()
        session = self.watcher.get_snapshot()["sessions"][0]
        self.assertEqual(len(session["history"]), 12)
        self.assertEqual(session["state"], "waiting")

    def test_claude_tool_failure_is_building(self):
        path = self.root / "s.jsonl"
        self.append(path, {"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "is_error": True, "content": "SECRET_ENV_OUTPUT"}]}})
        event = self.watcher.poll_once()[0]
        self.assertEqual(event["state"], "building")
        self.assertNotIn("SECRET_ENV_OUTPUT", event["summary"])

    def test_claude_end_turn_transitions_to_idle(self):
        path = self.root / "s.jsonl"
        self.append(path, {"type": "assistant", "message": {"role": "assistant", "stop_reason": "end_turn", "content": [{"type": "text", "text": "완료했습니다"}]}})
        event = self.watcher.poll_once()[0]
        self.assertEqual(event["state"], "idle")
        self.assertEqual(event["summary"], "완료했습니다")

    def test_agy_subagent_inherits_parent_room_and_links(self):
        parent_id = "abcde71a-68b3-409f-8cf8-35104452405b"
        child_id = "11111111-2222-3333-4444-555555555555"
        parent_path = self.root / parent_id / ".system_generated/logs/transcript.jsonl"
        child_path = self.root / child_id / ".system_generated/logs/transcript.jsonl"
        parent_path.parent.mkdir(parents=True)
        child_path.parent.mkdir(parents=True)
        self.append(parent_path, {"type": "PLANNER_RESPONSE", "content": "editing projects/Agent visualization/server.py"})
        self.append(child_path, {"type": "GENERIC", "content": f'Message sent to "{parent_id}".'})
        watcher = SessionWatcher({"antigravity": self.root}, ["Agent visualization"], codex_db_path=self.root / "missing.sqlite")
        watcher.poll_once()
        snapshot = watcher.get_snapshot()
        by_id = {s["session_id"]: s for s in snapshot["sessions"]}
        child_session = next(s for s in by_id.values() if child_id in s["session_id"])
        parent_session = next(s for s in by_id.values() if parent_id in s["session_id"])
        self.assertEqual(child_session["project"], "Agent visualization")
        self.assertTrue(any(l["type"] == "delegation" and l["from_session"] == parent_session["session_id"] and l["to_session"] == child_session["session_id"] for l in snapshot["agent_links"]))

    def test_claude_worktree_cwd_maps_to_parent_project(self):
        projects_dir = self.root / "projects"
        wt_dir = projects_dir / ".wt-test"
        sub_dir = wt_dir / "backend"
        sub_dir.mkdir(parents=True)
        main_gitdir = projects_dir / "Agent visualization" / ".git" / "worktrees" / ".wt-test"
        (wt_dir / ".git").write_text(f"gitdir: {main_gitdir.as_posix()}\n", encoding="utf-8")

        claude_dir = self.root / "claude"
        claude_dir.mkdir()
        self.append(claude_dir / "wt.jsonl", {"type": "user", "cwd": str(wt_dir), "message": {"role": "user", "content": "hi"}})
        self.append(claude_dir / "sub.jsonl", {"type": "user", "cwd": str(sub_dir), "message": {"role": "user", "content": "sub"}})

        watcher = SessionWatcher({"claude": claude_dir}, ["Agent visualization"], codex_db_path=self.root / "missing.sqlite")
        watcher.poll_once()
        sessions = watcher.get_snapshot()["sessions"]
        self.assertEqual(len(sessions), 2)
        self.assertTrue(all(s["project"] == "Agent visualization" for s in sessions))
        self.assertEqual(watcher._project(rf"\\?\{sub_dir}"), "Agent visualization")


class WatcherRepoDiscoveryTests(unittest.TestCase):
    """D1: rooms come from the session's git top-level folder, wherever it lives."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.logs = self.root / "logs"
        self.logs.mkdir()
        self.repo = self.root / "somewhere" / "my-app"
        (self.repo / ".git").mkdir(parents=True)
        (self.repo / "src" / "deep").mkdir(parents=True)
        (self.root / "plain").mkdir()

    def run_session(self, cwd, discover=True):
        watcher = SessionWatcher({"codex": self.logs}, [], codex_db_path=self.root / "missing.sqlite", discover_repos=discover)
        path = self.logs / "s.jsonl"
        path.write_text(json.dumps({"type": "session_meta", "payload": {"cwd": str(cwd)}}) + "\n"
                        + json.dumps({"type": "event_msg", "payload": {"type": "agent_reasoning", "text": "hi"}}) + "\n", encoding="utf-8")
        watcher.poll_once()
        return watcher

    def test_subdirectory_cwd_maps_to_repo_root_name(self):
        watcher = self.run_session(self.repo / "src" / "deep")
        self.assertEqual(watcher.get_snapshot()["sessions"][0]["project"], "my-app")
        self.assertEqual(watcher.discovered_repos, {"my-app": self.repo})

    def test_non_repo_cwd_stays_in_lounge(self):
        watcher = self.run_session(self.root / "plain")
        self.assertEqual(watcher.get_snapshot()["sessions"][0]["project"], "Lounge")
        self.assertEqual(watcher.discovered_repos, {})

    def test_discovery_can_be_turned_off(self):
        watcher = self.run_session(self.repo, discover=False)
        self.assertEqual(watcher.get_snapshot()["sessions"][0]["project"], "Lounge")

    def test_container_folders_are_not_rooms(self):
        watcher = SessionWatcher({"codex": self.logs}, [], codex_db_path=self.root / "missing.sqlite", discover_repos=True)
        watcher.discover_ignore = {__import__("os").path.normcase(str(self.repo))}
        self.assertIsNone(watcher._discover(str(self.repo / "src")))

    def test_repos_inside_a_workspace_are_tooling_not_rooms(self):
        watcher = SessionWatcher({"codex": self.logs}, [], codex_db_path=self.root / "missing.sqlite", discover_repos=True)
        watcher.discover_ignore_under = [__import__("os").path.normcase(str(self.root / "somewhere"))]
        self.assertIsNone(watcher._discover(str(self.repo)))
