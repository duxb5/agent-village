import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from backend.muse_dispatcher import (
    MuseDispatcher,
    TaskRunLog,
    build_agent_command,
    default_subprocess_runner,
    is_safe_task_id,
)


class MuseDispatcherTests(unittest.TestCase):
    def test_build_agent_command_modes(self):
        resolver = lambda agent: f"/bin/{agent}"
        self.assertEqual(
            build_agent_command("claude", "fix bug", "workspace_write", cli_resolver=resolver),
            ["/bin/claude", "-p", "fix bug", "--permission-mode", "acceptEdits"],
        )
        self.assertEqual(
            build_agent_command("claude", "review", "read_only", cli_resolver=resolver),
            ["/bin/claude", "-p", "review", "--permission-mode", "plan"],
        )
        self.assertEqual(
            build_agent_command("codex", "run tests", "workspace_write", cli_resolver=resolver),
            ["/bin/codex", "exec", "-s", "workspace-write", "run tests"],
        )
        self.assertEqual(
            build_agent_command("codex", "inspect", "read_only", cli_resolver=resolver),
            ["/bin/codex", "exec", "-s", "read-only", "inspect"],
        )
        self.assertEqual(
            build_agent_command("antigravity", "build ui", "workspace_write", cli_resolver=resolver),
            ["/bin/antigravity", "-p", "build ui", "--mode", "accept-edits", "--dangerously-skip-permissions"],
        )
        self.assertEqual(
            build_agent_command("antigravity", "plan", "read_only", cli_resolver=resolver),
            ["/bin/antigravity", "-p", "plan", "--mode", "plan"],
        )

    def test_resolve_cli_override(self):
        from backend.muse_dispatcher import _resolve_cli

        with tempfile.TemporaryDirectory() as temp:
            fake = Path(temp) / "custom-codex.exe"
            fake.write_text("stub", encoding="utf-8")
            self.assertEqual(_resolve_cli("codex", {"codex": str(fake)}), str(fake))

    def test_validate_task_allowlist_and_traversal_guard(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            cfg_path = ws / "muse.json"
            dispatcher = MuseDispatcher(cfg_path, ws)
            cfg = {
                "allowed_agents": ["claude", "codex"],
                "allowed_projects": ["alpha"],
                "default_mode": "workspace_write",
                "allow_write": True,
            }

            ok, _, cwd = dispatcher.validate_task(
                {"target_agent": "codex", "project": "alpha", "prompt": "hi", "mode": "workspace_write"}, cfg
            )
            self.assertTrue(ok)
            self.assertEqual(cwd, (ws / "projects" / "alpha").resolve())

            ok_bad_proj, reason, _ = dispatcher.validate_task(
                {"target_agent": "codex", "project": "../alpha", "prompt": "hi"}, cfg
            )
            self.assertFalse(ok_bad_proj)
            self.assertIn("Invalid project", reason)

            ok_unlisted, reason, _ = dispatcher.validate_task(
                {"target_agent": "codex", "project": "beta", "prompt": "hi"}, cfg
            )
            self.assertFalse(ok_unlisted)
            self.assertIn("not in allowed_projects", reason)

            ok_agent, reason, _ = dispatcher.validate_task(
                {"target_agent": "antigravity", "project": "alpha", "prompt": "hi"}, cfg
            )
            self.assertFalse(ok_agent)
            self.assertIn("not in allowed_agents", reason)

    def test_poll_and_dispatch_end_to_end(self):
        recorded = {"claim": [], "progress": [], "result": [], "heartbeat": []}
        queue_tasks = [
            {
                "id": "task_100",
                "target_agent": "claude",
                "project": "alpha",
                "prompt": "check status",
                "mode": "workspace_write",
            }
        ]

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                if self.path == "/tasks/claim":
                    recorded["claim"].append(body)
                    task = queue_tasks.pop(0) if queue_tasks else None
                    resp = {"task": task}
                elif self.path == "/heartbeat":
                    recorded["heartbeat"].append(body)
                    resp = {"ok": True}
                elif self.path == "/tasks/task_100/progress":
                    recorded["progress"].append(body)
                    resp = {"ok": True}
                elif self.path == "/tasks/task_100/result":
                    recorded["result"].append(body)
                    resp = {"ok": True}
                else:
                    self.send_response(404)
                    self.end_headers()
                    return
                encoded = json.dumps(resp).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def log_message(self, *args):
                pass

        http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                ws = Path(temp)
                (ws / "projects" / "alpha").mkdir(parents=True)
                cfg_path = ws / "muse-bridge.local.json"
                cfg_path.write_text(
                    json.dumps(
                        {
                            "enabled": True,
                            "status_url": f"http://127.0.0.1:{http.server_port}/status",
                            "bearer_token": "bridge_local_token_123456",
                            "dispatch": {
                                "enabled": True,
                                "worker_id": "test-pc",
                                "default_mode": "workspace_write",
                                "allowed_agents": ["claude", "codex", "antigravity"],
                                "allowed_projects": ["alpha"],
                            },
                        }
                    ),
                    encoding="utf-8",
                )

                called_cmds = []

                def fake_runner(cmd, cwd, timeout_sec):
                    called_cmds.append((cmd, cwd))
                    return 0, "All checks passed\ndetails...", ""

                dispatcher = MuseDispatcher(
                    cfg_path,
                    ws,
                    runner=fake_runner,
                    cli_resolver=lambda a: f"/mock/{a}",
                )
                result = dispatcher.poll_and_dispatch_once()
                self.assertIsNotNone(result)
                self.assertEqual(result["status"], "completed")
                self.assertEqual(result["exit_code"], 0)
                self.assertEqual(len(recorded["progress"]), 1)
                self.assertEqual(len(recorded["result"]), 1)
                self.assertEqual(recorded["result"][0]["summary"], "All checks passed")
                self.assertEqual(called_cmds[0][0][:5], ["/mock/claude", "-p", "check status", "--permission-mode", "acceptEdits"])
                self.assertEqual(called_cmds[0][0][5], "--session-id")
                saved = dispatcher.sessions.get("task_100")
                self.assertEqual(saved["session_id"], called_cmds[0][0][6])
                self.assertEqual(len(recorded["heartbeat"]), 1)
                self.assertEqual(recorded["heartbeat"][0]["state"], "idle")
                self.assertIn("가져간 작업 1건", recorded["heartbeat"][0]["summary"])
                # 빈 큐 폴링도 하트비트를 남긴다
                self.assertIsNone(dispatcher.poll_and_dispatch_once())
                self.assertEqual(len(recorded["heartbeat"]), 2)
                self.assertIn("가져간 작업 0건", recorded["heartbeat"][1]["summary"])

                # 클레임 실패(서버 오류)는 state=error 하트비트
                dispatcher._post_json = lambda cfg, path, payload, _orig=dispatcher._post_json: (
                    (_ for _ in ()).throw(OSError("claim down")) if path == "/tasks/claim" else _orig(cfg, path, payload)
                )
                self.assertIsNone(dispatcher.poll_and_dispatch_once())
                self.assertEqual(recorded["heartbeat"][2]["state"], "error")
                self.assertIn("claim down", recorded["heartbeat"][2]["summary"])
        finally:
            http.shutdown()
            http.server_close()
            thread.join()


class Av40ContinuationAndNotifyTest(unittest.TestCase):
    def _dispatcher(self, ws, cfg_extra=None, runner=None, sender=None):
        cfg_path = ws / "muse-bridge.local.json"
        cfg = {
            "enabled": True,
            "status_url": "https://bridge.example/status",
            "bearer_token": "bridge_local_token_123456",
            "dispatch": {"enabled": True, "allowed_projects": ["alpha"], "default_mode": "read_only"},
        }
        cfg.update(cfg_extra or {})
        cfg_path.write_text(json.dumps(cfg), encoding="utf-8")
        d = MuseDispatcher(cfg_path, ws, runner=runner, cli_resolver=lambda a: f"/mock/{a}", muse_sender=sender)
        d._post_json = lambda cfg, path, payload: {"ok": True}
        d.notify_async = False
        return d

    def test_claude_follow_up_resumes_previous_session(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            cmds = []
            d = self._dispatcher(ws, runner=lambda cmd, cwd, t: (cmds.append(cmd), (0, "ok", ""))[1])
            cfg = d.load_config()
            first = d.execute_task({"id": "t1", "target_agent": "claude", "project": "alpha", "prompt": "a"}, cfg)
            self.assertTrue(first["resumable"])
            sid = cmds[0][cmds[0].index("--session-id") + 1]
            second = d.execute_task(
                {"id": "t2", "target_agent": "claude", "project": "alpha", "prompt": "b", "continue_from": "t1"}, cfg
            )
            self.assertEqual(cmds[1][-2:], ["--resume", sid])
            self.assertIn("t1의 세션을 이어서", second["session_note"])
            # 다른 에이전트로 이어하기를 요청하면 새로 시작하고 이유를 남긴다
            third = d.execute_task(
                {"id": "t3", "target_agent": "codex", "project": "alpha", "prompt": "c", "continue_from": "t1"}, cfg
            )
            self.assertIn("이어하기 불가", third["session_note"])
            self.assertNotIn("resume", cmds[2])

    def test_codex_commands_and_thread_id(self):
        from backend.muse_dispatcher import build_agent_command, parse_codex_thread_id
        resolver = lambda a, p=None: "/bin/codex"
        new = build_agent_command("codex", "x", "read_only", cli_resolver=resolver, session={"last_message_file": "o.txt"})
        self.assertEqual(new, ["/bin/codex", "exec", "-s", "read-only", "--json", "-o", "o.txt", "x"])
        res = build_agent_command("codex", "y", "workspace_write", cli_resolver=resolver, session={"resume_id": "abc"})
        self.assertEqual(res, ["/bin/codex", "exec", "resume", "--json", "-c", 'sandbox_mode="workspace-write"', "abc", "y"])
        out = 'noise\n{"type":"thread.started","thread_id":"0199-aa"}\n{"type":"turn.completed"}'
        self.assertEqual(parse_codex_thread_id(out), "0199-aa")
        self.assertEqual(parse_codex_thread_id("plain"), "")

    def _fake_muse(self, drop_first_send=False, fail_first_send=False):
        """Fake muse-cli: records calls; history returns every delivered message text."""
        state = {"calls": [], "delivered": [], "sends": 0}

        def sender(cmd, t):
            state["calls"].append(cmd[1])
            if cmd[1] == "send":
                state["sends"] += 1
                if fail_first_send and state["sends"] == 1:
                    return 1, "Refused WebSocket upgrade: 502"
                if not (drop_first_send and state["sends"] == 1):
                    state["delivered"].append(cmd[-1])
                state["last_send"] = cmd
                return 0, '{"sent": true}'
            if cmd[1] == "history":
                return 0, json.dumps([{"text": t} for t in state["delivered"]], ensure_ascii=False)
            return 0, ""

        return state, sender

    def test_result_is_redacted_and_sent_to_muse(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            secret = "sk-" + "A" * 30
            state, sender = self._fake_muse()
            d = self._dispatcher(
                ws,
                cfg_extra={"muse_notify": {"enabled": True, "cli_path": __file__, "thread": "side-1"}},
                runner=lambda cmd, cwd, t: (0, f"done\nkey={secret}", ""),
                sender=sender,
            )
            d._sleep = lambda s: None
            payload = d.execute_task({"id": "t9", "target_agent": "claude", "project": "alpha", "prompt": "a"}, d.load_config())
            self.assertNotIn(secret, payload["output"])
            self.assertEqual(state["calls"], ["wake", "send", "history"])
            self.assertEqual(state["last_send"][:6], [__file__, "send", "--wait", "90", "--thread", "side-1"])
            text = state["last_send"][-1]
            self.assertIn("[로컬 작업 결과] t9", text)
            self.assertIn('continue_from="t9"', text)
            self.assertNotIn(secret, text)
            self.assertTrue(d.last_notify["ok"])

    def test_dropped_send_is_detected_and_resent_after_wake(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            state, sender = self._fake_muse(drop_first_send=True)
            d = self._dispatcher(ws, cfg_extra={"muse_notify": {"enabled": True, "cli_path": __file__}},
                                 runner=lambda c, w, t: (0, "ok", ""), sender=sender)
            d._sleep = lambda s: None
            d.execute_task({"id": "t1", "target_agent": "claude", "project": "alpha", "prompt": "a"}, d.load_config())
            self.assertEqual(state["calls"], ["wake", "send", "history", "history", "history", "wake", "send", "history"])
            self.assertTrue(d.last_notify["ok"])
            self.assertEqual(len(state["delivered"]), 1)

    def test_502_send_retries_after_wake_and_reports_failure_when_never_delivered(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            state, sender = self._fake_muse(fail_first_send=True)
            d = self._dispatcher(ws, cfg_extra={"muse_notify": {"enabled": True, "cli_path": __file__}},
                                 runner=lambda c, w, t: (0, "ok", ""), sender=sender)
            d._sleep = lambda s: None
            d.execute_task({"id": "t1", "target_agent": "claude", "project": "alpha", "prompt": "a"}, d.load_config())
            self.assertEqual(state["calls"], ["wake", "send", "history", "history", "history", "wake", "send", "history"])
            self.assertTrue(d.last_notify["ok"])

            state2, sender2 = self._fake_muse()
            d.muse_sender = lambda cmd, t: (0, "[]") if cmd[1] == "history" else sender2(cmd, t)
            d.execute_task({"id": "t2", "target_agent": "claude", "project": "alpha", "prompt": "a"}, d.load_config())
            self.assertFalse(d.last_notify["ok"])
            self.assertIn("not found", d.last_notify["error"])

    def test_notify_disabled_by_default(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            sent = []
            d = self._dispatcher(ws, runner=lambda cmd, cwd, t: (0, "ok", ""), sender=lambda cmd, t: (sent.append(cmd), (0, ""))[1])
            d.execute_task({"id": "t1", "target_agent": "claude", "project": "alpha", "prompt": "a"}, d.load_config())
            self.assertEqual(sent, [])


    def test_notify_runs_in_background_and_is_logged(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            state, sender = self._fake_muse()
            d = self._dispatcher(ws, cfg_extra={"muse_notify": {"enabled": True, "cli_path": __file__}},
                                 runner=lambda c, w, t: (0, "ok", ""), sender=sender)
            d._sleep = lambda s: None
            d.notify_async = True
            d.execute_task({"id": "t5", "target_agent": "claude", "project": "alpha", "prompt": "a"}, d.load_config())
            for _ in range(100):
                if d.last_notify.get("task_id") == "t5":
                    break
                time.sleep(0.02)
            self.assertTrue(d.last_notify["ok"])
            log = (ws / "muse-notify.local.log").read_text(encoding="utf-8")
            self.assertIn('"task_id": "t5"', log)
            self.assertIn('"ok": true', log)


class Av42TaskRunLogAndStreamingTest(unittest.TestCase):
    def test_task_run_log_redaction_offset_and_bad_id(self):
        with tempfile.TemporaryDirectory() as temp:
            runs_dir = Path(temp) / "muse-runs"
            logs = TaskRunLog(runs_dir)
            secret = "sk-" + "Z" * 30

            for bad in ("", "../evil", "a/b", "bad.id", "x" * 81):
                self.assertFalse(is_safe_task_id(bad))
                self.assertFalse(logs.start(bad, {"prompt": "hi"}))
                self.assertFalse(logs.append(bad, "stdout", "line"))
                self.assertFalse(logs.finish(bad, {"status": "completed"}))
                self.assertIsNone(logs.read(bad))

            self.assertTrue(logs.start("task_01", {"agent": "claude", "project": "alpha", "prompt": f"use {secret}"}))
            self.assertTrue(logs.append("task_01", "stdout", f"hello {secret}"))
            self.assertTrue(logs.append("task_01", "stderr", "warn line"))
            self.assertTrue(logs.finish("task_01", {"status": "completed", "exit_code": 0, "output": f"ans {secret}"}))

            full = logs.read("task_01", offset=0)
            self.assertIsNotNone(full)
            self.assertEqual(full["task_id"], "task_01")
            self.assertNotIn(secret, full["meta"]["prompt"])
            self.assertEqual(len(full["events"]), 2)
            self.assertEqual(full["events"][0]["stream"], "stdout")
            self.assertNotIn(secret, full["events"][0]["text"])
            self.assertEqual(full["events"][1]["stream"], "stderr")
            self.assertEqual(full["events"][1]["text"], "warn line")
            self.assertEqual(full["next_offset"], 2)
            self.assertFalse(full["truncated"])
            self.assertEqual(full["final"]["status"], "completed")
            self.assertNotIn(secret, full["final"]["output"])

            inc = logs.read("task_01", offset=1)
            self.assertEqual(len(inc["events"]), 1)
            self.assertEqual(inc["events"][0]["text"], "warn line")
            self.assertEqual(inc["next_offset"], 2)

    def test_task_run_log_byte_cap_and_prune(self):
        with tempfile.TemporaryDirectory() as temp:
            runs_dir = Path(temp) / "muse-runs"
            logs = TaskRunLog(runs_dir, max_bytes=400, max_files=3)
            self.assertTrue(logs.start("cap_1", {"agent": "codex", "project": "alpha"}))
            appended = 0
            for i in range(20):
                if logs.append("cap_1", "stdout", f"line-{i}-" + ("a" * 80)):
                    appended += 1
            self.assertGreater(appended, 0)
            self.assertLess(appended, 20)
            logs.finish("cap_1", {"status": "completed", "exit_code": 0, "output": "done"})
            data = logs.read("cap_1")
            self.assertTrue(data["truncated"])
            self.assertEqual(data["final"]["status"], "completed")
            # Only one truncated record should exist in the JSONL file.
            raw_lines = (runs_dir / "cap_1.jsonl").read_text(encoding="utf-8").splitlines()
            trunc_count = sum(1 for ln in raw_lines if json.loads(ln).get("type") == "truncated")
            self.assertEqual(trunc_count, 1)

            # Prune keeps newest max_files and skips active ids.
            logs.start("active_task", {"agent": "claude"})
            for idx in range(5):
                tid = f"old_{idx}"
                p = runs_dir / f"{tid}.jsonl"
                p.write_text('{"type":"meta"}\n', encoding="utf-8")
                ts = time.time() - (100 - idx)
                os.utime(p, (ts, ts))
            logs.prune()
            remaining = {p.stem for p in runs_dir.glob("*.jsonl")}
            self.assertIn("active_task", remaining)
            self.assertLessEqual(len(remaining), 4)  # 3 newest + active_task if outside top 3

    def test_default_subprocess_runner_streaming_and_timeout_partial(self):
        with tempfile.TemporaryDirectory() as temp:
            cwd = Path(temp)
            seen = []
            code_ok = (
                "import sys; "
                "print('out-1', flush=True); "
                "print('err-1', file=sys.stderr, flush=True); "
                "print('out-2', flush=True)"
            )
            rc, out, err = default_subprocess_runner(
                [sys.executable, "-c", code_ok],
                cwd,
                10.0,
                on_line=lambda stream, line: seen.append((stream, line.strip())),
            )
            self.assertEqual(rc, 0)
            self.assertIn("out-1", out)
            self.assertIn("out-2", out)
            self.assertIn("err-1", err)
            self.assertIn(("stdout", "out-1"), seen)
            self.assertIn(("stderr", "err-1"), seen)

            # Timeout should raise TimeoutExpired with partial output preserved.
            code_timeout = (
                "import sys, time; "
                "print('partial-before-timeout', flush=True); "
                "time.sleep(10)"
            )
            with self.assertRaises(subprocess.TimeoutExpired) as ctx:
                default_subprocess_runner([sys.executable, "-c", code_timeout], cwd, 0.4)
            self.assertIn("partial-before-timeout", ctx.exception.output)

    def test_execute_task_legacy_3arg_runner_and_timeout_log(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            cfg_path = ws / "muse-bridge.local.json"
            cfg_path.write_text(
                json.dumps(
                    {
                        "enabled": True,
                        "status_url": "https://bridge.example/status",
                        "bearer_token": "bridge_local_token_123456",
                        "dispatch": {"enabled": True, "allowed_projects": ["alpha"], "default_mode": "read_only"},
                    }
                ),
                encoding="utf-8",
            )

            # Legacy 3-argument runner
            def legacy_runner(cmd, cwd, timeout_sec):
                return 0, "line one\nline two", "err one"

            d = MuseDispatcher(cfg_path, ws, runner=legacy_runner, cli_resolver=lambda a: f"/mock/{a}")
            d._post_json = lambda cfg, path, payload: {"ok": True}
            d.notify_async = False
            cfg = d.load_config()
            res = d.execute_task({"id": "legacy_1", "target_agent": "claude", "project": "alpha", "prompt": "hi"}, cfg)
            self.assertEqual(res["status"], "completed")
            log_data = d.run_logs.read("legacy_1")
            self.assertIsNotNone(log_data)
            self.assertEqual([e["text"] for e in log_data["events"]], ["line one", "line two", "err one"])
            self.assertEqual(log_data["final"]["status"], "completed")

            # Timeout runner preserving redacted partial output
            secret = "sk-" + "Q" * 30

            def timeout_runner(cmd, cwd, timeout_sec, on_line=None):
                if on_line:
                    on_line("stdout", f"partial {secret}\n")
                raise subprocess.TimeoutExpired(cmd, timeout_sec, output=f"partial {secret}\n", stderr="slow\n")

            d2 = MuseDispatcher(cfg_path, ws, runner=timeout_runner, cli_resolver=lambda a: f"/mock/{a}")
            d2._post_json = lambda cfg, path, payload: {"ok": True}
            d2.notify_async = False
            res2 = d2.execute_task({"id": "timeout_1", "target_agent": "claude", "project": "alpha", "prompt": "hi"}, cfg)
            self.assertEqual(res2["status"], "failed")
            self.assertIn("partial", res2["output"])
            self.assertNotIn(secret, res2["output"])
            log_data2 = d2.run_logs.read("timeout_1")
            self.assertEqual(log_data2["final"]["status"], "failed")
            self.assertNotIn(secret, log_data2["final"]["output"])

            # Rejected task also writes final run log
            rej = d2.execute_task({"id": "rej_1", "target_agent": "claude", "project": "forbidden", "prompt": "hi"}, cfg)
            self.assertEqual(rej["status"], "rejected")
            log_rej = d2.run_logs.read("rej_1")
            self.assertIsNotNone(log_rej)
            self.assertEqual(log_rej["final"]["status"], "rejected")


class Av42NoDoubleRunTest(unittest.TestCase):
    def test_type_error_inside_streaming_runner_runs_task_once(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            cfg_path = ws / "m.json"
            cfg_path.write_text(json.dumps({
                "enabled": True, "status_url": "https://b.example/status", "bearer_token": "x" * 20,
                "dispatch": {"enabled": True, "allowed_projects": ["alpha"]},
            }), encoding="utf-8")
            calls = []

            def runner(cmd, cwd, timeout_sec, on_line=None):
                calls.append(cmd)
                raise TypeError("boom inside the command")

            d = MuseDispatcher(cfg_path, ws, runner=runner, cli_resolver=lambda a: "/m/" + a)
            d._post_json = lambda cfg, path, payload: {"ok": True}
            d.notify_async = False
            with self.assertRaises(TypeError):
                d.execute_task({"id": "t1", "target_agent": "claude", "project": "alpha", "prompt": "a"}, d.load_config())
            self.assertEqual(len(calls), 1)
            self.assertEqual(d.active_tasks(), [])

    def test_active_tasks_tracked_during_execution_and_cleared_after(self):
        with tempfile.TemporaryDirectory() as temp:
            ws = Path(temp)
            (ws / "projects" / "alpha").mkdir(parents=True)
            cfg_path = ws / "m.json"
            cfg_path.write_text(json.dumps({
                "enabled": True, "status_url": "https://b.example/status", "bearer_token": "x" * 20,
                "dispatch": {"enabled": True, "allowed_projects": ["alpha"]},
            }), encoding="utf-8")
            observed = []

            def runner(cmd, cwd, timeout_sec, on_line=None):
                observed.append(d.active_tasks())
                return 0, "done", ""

            d = MuseDispatcher(cfg_path, ws, runner=runner, cli_resolver=lambda a: "/m/" + a)
            d._post_json = lambda cfg, path, payload: {"ok": True}
            d.notify_async = False
            d.execute_task({"id": "t_active", "target_agent": "codex", "project": "alpha", "prompt": "hi"}, d.load_config())
            self.assertEqual(len(observed), 1)
            self.assertEqual(len(observed[0]), 1)
            self.assertEqual(observed[0][0]["id"], "t_active")
            self.assertEqual(observed[0][0]["agent"], "codex")
            self.assertEqual(d.active_tasks(), [])

    def test_decode_output_line_and_utf8_env(self):
        from backend.muse_dispatcher import _decode_output_line, _subprocess_utf8_env
        self.assertEqual(_decode_output_line("한글 테스트\n".encode("utf-8")), "한글 테스트\n")
        if os.name == "nt":
            self.assertEqual(_decode_output_line("한글 CP949\r\n".encode("cp949")), "한글 CP949\r\n")
        env = _subprocess_utf8_env({})
        self.assertEqual(env["PYTHONUTF8"], "1")
        self.assertEqual(env["PYTHONIOENCODING"], "utf-8")
        if os.name == "nt":
            self.assertEqual(env["WSL_UTF8"], "1")


if __name__ == "__main__":
    unittest.main()
