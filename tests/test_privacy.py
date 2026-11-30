"""D5: with default settings Agent Village never talks to anything outside this PC.

Every socket connect to a non-loopback address and every subprocess start is recorded while a real
server runs its poll loop (watcher, Muse poller, Muse dispatcher, first-run structuring). A second
test turns the Muse bridge on to prove the guard really sees outbound attempts.
"""
import json
import socket
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

LOOPBACK = {"127.0.0.1", "localhost", "::1"}


class _Guard:
    def __init__(self):
        self.outbound = []
        self.processes = []
        real_connect = socket.socket.connect
        real_connect_ex = socket.socket.connect_ex
        real_popen_init = subprocess.Popen.__init__
        real_getaddrinfo = socket.getaddrinfo
        guard = self

        def getaddrinfo(host, *a, **kw):  # a DNS lookup already leaves the PC
            if host is not None and str(host) not in LOOPBACK:
                guard.outbound.append((host, "dns"))
                raise socket.gaierror("blocked by privacy test")
            return real_getaddrinfo(host, *a, **kw)

        def connect(sock, address):
            guard._check(address)
            return real_connect(sock, address)

        def connect_ex(sock, address):
            guard._check(address)
            return real_connect_ex(sock, address)

        def popen_init(proc, args, *a, **kw):
            guard.processes.append(args)
            return real_popen_init(proc, args, *a, **kw)

        self.patches = [
            mock.patch.object(socket.socket, "connect", connect),
            mock.patch.object(socket.socket, "connect_ex", connect_ex),
            mock.patch.object(subprocess.Popen, "__init__", popen_init),
            mock.patch.object(socket, "getaddrinfo", getaddrinfo),
        ]

    def _check(self, address):
        host = address[0] if isinstance(address, tuple) else str(address)
        if host not in LOOPBACK:
            self.outbound.append(address)
            raise OSError("blocked by privacy test")

    def __enter__(self):
        for p in self.patches:
            p.start()
        return self

    def __exit__(self, *exc):
        for p in self.patches:
            p.stop()


def _run_server(root: Path, muse_config: dict | None, seconds: float = 3.5):
    from server import create_server
    (root / "logs").mkdir(exist_ok=True)
    (root / "code/app/.git").mkdir(parents=True, exist_ok=True)
    cfg = root / "village.local.json"
    cfg.write_text(json.dumps({"project_roots": [str(root / "code")]}), encoding="utf-8")
    muse_path = root / "muse.local.json"
    if muse_config is not None:
        muse_path.write_text(json.dumps(muse_config), encoding="utf-8")
    server = create_server(port=0, project_root=root, config_path=cfg, sources={"claude": root / "logs"},
                           codex_db_path=root / "none.sqlite", muse_config_path=muse_path)
    try:
        time.sleep(seconds)  # poll loop: watcher + Muse poll + Muse dispatch ticks
        server.refresh_topology()
    finally:
        server.stop_event.set()
        server.server_close()


class PrivacyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_default_settings_send_nothing_and_run_no_programs(self):
        with _Guard() as guard:
            _run_server(self.root, muse_config=None)
        self.assertEqual(guard.outbound, [])
        self.assertEqual(guard.processes, [])

    def test_guard_catches_outbound_when_muse_bridge_is_enabled(self):
        with _Guard() as guard:
            _run_server(self.root, muse_config={"enabled": True, "status_url": "https://example.invalid/status",
                                                "poll_interval_sec": 2})
        self.assertTrue(guard.outbound or guard.processes, "guard should see the enabled bridge reach out")


if __name__ == "__main__":
    unittest.main()
