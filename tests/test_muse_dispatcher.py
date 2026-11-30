import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from backend.muse_dispatcher import MuseDispatcher, build_agent_command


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
            ["/bin/antigravity", "-p", "build ui", "--mode", "accept-edits"],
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
                self.assertEqual(called_cmds[0][0], ["/mock/claude", "-p", "check status", "--permission-mode", "acceptEdits"])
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


if __name__ == "__main__":
    unittest.main()
