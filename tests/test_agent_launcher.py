import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend.agent_launcher import _launch_app, open_or_focus_agent, select_best_window, validate_agent
from server import create_server


class AgentLauncherUnitTests(unittest.TestCase):
    def test_codex_prefers_desktop_over_terminal(self):
        windows = [(1, "WindowsTerminal.exe", "codex - project"),
                   (2, "codex-desktop.exe", "ChatGPT")]
        self.assertEqual(select_best_window(windows, "codex", "project")[0], 2)
        self.assertIsNone(select_best_window(windows[:1], "codex", "project"))

    def test_windows_codex_launches_packaged_app_not_cli(self):
        with (mock.patch("backend.agent_launcher.sys.platform", "win32"),
              mock.patch("backend.agent_launcher._find_windows_gui_exe", return_value=None),
              mock.patch("backend.agent_launcher.subprocess.run") as run,
              mock.patch("backend.agent_launcher._spawn_detached") as spawn):
            run.return_value.returncode = 0
            self.assertTrue(_launch_app("codex")["ok"])
            self.assertEqual(spawn.call_args.args[0], ["explorer.exe", r"shell:AppsFolder\OpenAI.Codex_2p2nqsd0c76g0!App"])
            spawn.reset_mock()
            run.return_value.returncode = 1
            self.assertFalse(_launch_app("codex")["ok"])
            spawn.assert_not_called()

    def test_validate_agent_allowlist(self):
        for name in ("claude", "Codex", "  ANTIGRAVITY ", "muse"):
            self.assertIn(validate_agent(name), {"claude", "codex", "antigravity", "muse"})
        for bad in ("", "cmd.exe", "powershell", "../claude", None, 123):
            with self.assertRaises(ValueError):
                validate_agent(bad)

    def test_select_best_window_skips_agent_village_and_prefers_project_and_process(self):
        windows = [
            (1, "chrome.exe", "Agent Village — Ecosystem Overview - Google Chrome"),
            (2, "WindowsTerminal.exe", "Claude Code - OtherProject"),
            (3, "WindowsTerminal.exe", "Claude Code - Agent visualization"),
            (4, "claude.exe", "Claude"),
        ]
        # Exact process match (100+50=150) beats terminal title+project (50+25=75)
        match = select_best_window(windows, "claude", "Agent visualization")
        self.assertEqual(match[0], 4)

        # When only terminals are open, prefers the one matching project_name
        match_term = select_best_window(windows[:3], "claude", "Agent visualization")
        self.assertEqual(match_term[0], 3)

        # Agent Village tab is never matched
        only_village = [(1, "chrome.exe", "Agent Village - Claude - Antigravity")]
        self.assertIsNone(select_best_window(only_village, "claude", "Agent visualization"))
        self.assertIsNone(select_best_window(only_village, "antigravity", "Agent visualization"))

    def test_open_or_focus_prefers_focus_before_launch(self):
        with (
            mock.patch("backend.agent_launcher._focus_window", return_value={"ok": True, "action": "focused", "agent": "claude", "window": "Claude"}) as m_focus,
            mock.patch("backend.agent_launcher._launch_app") as m_launch,
        ):
            res = open_or_focus_agent("claude", "Agent visualization", Path("."))
            self.assertEqual(res["action"], "focused")
            m_focus.assert_called_once()
            m_launch.assert_not_called()

    def test_open_or_focus_falls_back_to_launch(self):
        with (
            mock.patch("backend.agent_launcher._focus_window", return_value=None),
            mock.patch("backend.agent_launcher._launch_app", return_value={"ok": True, "action": "launched", "agent": "muse", "target": "https://muse.ai"}) as m_launch,
        ):
            res = open_or_focus_agent("muse", "Lounge", Path("."))
            self.assertEqual(res["action"], "launched")
        m_launch.assert_called_once()

    def test_linux_cli_launch_uses_terminal_or_fails_explicitly(self):
        with (
            mock.patch("backend.agent_launcher.sys.platform", "linux"),
            mock.patch("backend.agent_launcher.shutil.which", side_effect=lambda n: "/usr/bin/claude" if n == "claude" else ("/usr/bin/xterm" if n == "xterm" else None)),
            mock.patch("backend.agent_launcher._spawn_detached") as m_spawn,
        ):
            res = _launch_app("claude", Path("."))
            self.assertTrue(res["ok"])
            m_spawn.assert_called_once()
            self.assertEqual(m_spawn.call_args[0][0], ["/usr/bin/xterm", "-e", "/usr/bin/claude"])

        with (
            mock.patch("backend.agent_launcher.sys.platform", "linux"),
            mock.patch("backend.agent_launcher.shutil.which", side_effect=lambda n: "/usr/bin/claude" if n == "claude" else None),
            mock.patch("backend.agent_launcher._spawn_detached") as m_spawn,
        ):
            res = _launch_app("claude", Path("."))
            self.assertFalse(res["ok"])
            m_spawn.assert_not_called()

    def test_linux_ptyxis_uses_double_dash_and_codex_prefers_chatgpt_gui(self):
        with (
            mock.patch("backend.agent_launcher.sys.platform", "linux"),
            mock.patch("backend.agent_launcher.shutil.which", side_effect=lambda n: "/usr/bin/claude" if n == "claude" else ("/usr/bin/ptyxis" if n == "ptyxis" else None)),
            mock.patch("backend.agent_launcher._spawn_detached") as m_spawn,
        ):
            res = _launch_app("claude", Path("."))
            self.assertTrue(res["ok"])
            self.assertEqual(m_spawn.call_args[0][0], ["/usr/bin/ptyxis", "--new-window", "-d", ".", "--", "/usr/bin/claude"])

        with (
            mock.patch("backend.agent_launcher.sys.platform", "linux"),
            mock.patch("backend.agent_launcher.shutil.which", side_effect=lambda n: "/usr/bin/chatgpt" if n == "chatgpt" else None),
            mock.patch("backend.agent_launcher._spawn_detached") as m_spawn,
        ):
            res = _launch_app("codex", Path("."))
            self.assertTrue(res["ok"])
            self.assertEqual(res["target"], "chatgpt")
            m_spawn.assert_called_once_with(["/usr/bin/chatgpt"], cwd=Path("."))


class OpenAgentApiTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        tmp = Path(self._tmp.name)
        self.server = create_server(
            port=0,
            sources={},
            project_roots=[],
            discover_repos=False,
            codex_db_path=tmp / "none.sqlite",
            muse_config_path=tmp / "none.json",
            local_topology_path=tmp / "topology.local.json",
        )
        self.server.topology = {
            "projects": [{"id": "DemoProj", "name": "DemoProj"}],
            "hubs": [],
        }
        self.demo_repo = tmp / "DemoProj"
        self.demo_repo.mkdir()
        self.server._repos = lambda: {"DemoProj": self.demo_repo}
        self.calls = []

        def fake_open(agent, project_name, project_path):
            clean = validate_agent(agent)
            self.calls.append((clean, project_name, project_path))
            return {"ok": True, "action": "focused", "agent": clean, "window": f"{clean}-win"}

        self.server.open_agent_fn = fake_open
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self._tmp.cleanup()

    def _post(self, path, body, headers=None):
        hdrs = {"Content-Type": "application/json"}
        if headers:
            hdrs.update(headers)
        req = Request(f"http://127.0.0.1:{self.port}{path}", data=body, headers=hdrs, method="POST")
        return urlopen(req, timeout=5)

    def test_post_open_agent_success_and_topology_path(self):
        raw = json.dumps({"agent": "antigravity", "project": "DemoProj"}).encode("utf-8")
        with self._post("/api/open-agent", raw) as res:
            self.assertEqual(res.status, 200)
            data = json.loads(res.read().decode("utf-8"))
        self.assertTrue(data["ok"])
        self.assertEqual(data["action"], "focused")
        self.assertEqual(self.calls[0][0], "antigravity")
        self.assertEqual(self.calls[0][1], "DemoProj")
        self.assertEqual(self.calls[0][2], self.demo_repo)

    def test_post_open_agent_rejects_bad_agent_origin_and_content_type(self):
        with self.assertRaises(HTTPError) as ctx:
            self._post("/api/open-agent", json.dumps({"agent": "bad"}).encode("utf-8"))
        self.assertEqual(ctx.exception.code, 400)

        with self.assertRaises(HTTPError) as ctx:
            self._post("/api/open-agent", b'{"agent":"claude"}', headers={"Origin": "https://evil.example"})
        self.assertEqual(ctx.exception.code, 403)

        with self.assertRaises(HTTPError) as ctx:
            self._post("/api/open-agent", b'{"agent":"claude"}', headers={"Content-Type": "text/plain"})
        self.assertEqual(ctx.exception.code, 415)


if __name__ == "__main__":
    unittest.main()
