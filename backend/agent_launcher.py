"""Focus an already-running agent app window, or launch it when not running."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import webbrowser
from pathlib import Path

ALLOWED_AGENTS = frozenset({"claude", "codex", "antigravity", "muse"})
MAX_OPEN_AGENT_BYTES = 4096
MUSE_URL = "https://muse.ai"

# Process names (lowercase) and title keywords per agent.
_WIN_PROCESS_NAMES: dict[str, tuple[str, ...]] = {
    "antigravity": ("antigravity.exe", "agy.exe"),
    "claude": ("claude.exe",),
    "codex": ("codex-desktop.exe",),
    "muse": (),
}
_TITLE_KEYWORDS: dict[str, tuple[str, ...]] = {
    "antigravity": ("antigravity",),
    "claude": ("claude",),
    "codex": ("codex",),
    "muse": ("muse",),
}
_IGNORE_TITLE_SUBSTRINGS = ("agent village",)


def validate_agent(agent: object) -> str:
    if not isinstance(agent, str):
        raise ValueError("agent must be a string")
    cleaned = agent.strip().lower()
    if cleaned not in ALLOWED_AGENTS:
        raise ValueError(f"unsupported agent: {agent!r}")
    return cleaned


def select_best_window(
    windows: list[tuple[int, str, str]],
    agent: str,
    project_name: str | None = None,
) -> tuple[int, str, str] | None:
    """Pick the best matching (hwnd, proc_name, title) for an agent.

    Scores exact process matches highest, then title keyword matches, with a bonus
    when the window title also mentions ``project_name``. Always skips Agent Village
    itself so clicking the open button never just re-focuses this dashboard.
    """
    proc_targets = _WIN_PROCESS_NAMES.get(agent, ())
    title_keywords = _TITLE_KEYWORDS.get(agent, ())
    proj_lower = (project_name or "").strip().lower()
    if proj_lower in ("", "lounge"):
        proj_lower = ""

    best: tuple[int, tuple[int, str, str]] | None = None
    for item in windows:
        hwnd, proc_name, title = item
        title_l = (title or "").lower()
        proc_l = (proc_name or "").lower()
        if not title_l or any(skip in title_l for skip in _IGNORE_TITLE_SUBSTRINGS):
            continue
        if agent == "codex" and proc_l and proc_l not in proc_targets:
            continue

        score = 0
        if proc_l in proc_targets:
            score += 100
        if any(kw in title_l for kw in title_keywords):
            score += 50
        if score == 0:
            continue
        if proj_lower and proj_lower in title_l:
            score += 25
        if best is None or score > best[0]:
            best = (score, item)
    return best[1] if best else None


def _enum_windows_win32() -> list[tuple[int, str, str]]:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

    # Explicit 64-bit safe prototypes so HANDLE/HWND values are never truncated to c_int.
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.restype = wintypes.BOOL
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextLengthW.restype = ctypes.c_int
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowTextW.restype = ctypes.c_int
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    results: list[tuple[int, str, str]] = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def callback(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if not title:
            return True

        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        proc_name = ""
        if pid.value:
            handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
            if handle:
                try:
                    pbuf = ctypes.create_unicode_buffer(512)
                    size = wintypes.DWORD(len(pbuf))
                    if kernel32.QueryFullProcessImageNameW(handle, 0, pbuf, ctypes.byref(size)):
                        proc_name = Path(pbuf.value).name
                        exe = pbuf.value.replace("/", "\\").lower()
                        if ("\\windowsapps\\openai.codex_" in exe and exe.endswith("\\app\\chatgpt.exe")) or (
                            exe.endswith("\\programs\\codex\\codex.exe")
                        ):
                            proc_name = "codex-desktop.exe"
                finally:
                    kernel32.CloseHandle(handle)
        results.append((int(hwnd), proc_name, title))
        return True

    user32.EnumWindows(callback, 0)
    return results


def _bring_to_front_win32(hwnd: int) -> bool:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    SW_RESTORE = 9

    user32.IsIconic.argtypes = [wintypes.HWND]
    user32.IsIconic.restype = wintypes.BOOL
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.ShowWindow.restype = wintypes.BOOL
    user32.GetForegroundWindow.argtypes = []
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    user32.AttachThreadInput.restype = wintypes.BOOL
    user32.BringWindowToTop.argtypes = [wintypes.HWND]
    user32.BringWindowToTop.restype = wintypes.BOOL
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.SetForegroundWindow.restype = wintypes.BOOL
    user32.SwitchToThisWindow.argtypes = [wintypes.HWND, wintypes.BOOL]
    user32.SwitchToThisWindow.restype = None
    kernel32.GetCurrentThreadId.argtypes = []
    kernel32.GetCurrentThreadId.restype = wintypes.DWORD

    target = wintypes.HWND(hwnd)
    if user32.IsIconic(target):
        user32.ShowWindow(target, SW_RESTORE)

    fg_hwnd = user32.GetForegroundWindow()
    fg_tid = user32.GetWindowThreadProcessId(fg_hwnd, None) if fg_hwnd else 0
    cur_tid = kernel32.GetCurrentThreadId()
    attached = False
    if fg_tid and fg_tid != cur_tid:
        attached = bool(user32.AttachThreadInput(cur_tid, fg_tid, True))
    try:
        user32.SwitchToThisWindow(target, True)
        user32.BringWindowToTop(target)
        ok = bool(user32.SetForegroundWindow(target))
    finally:
        if attached:
            user32.AttachThreadInput(cur_tid, fg_tid, False)
    return ok


def _focus_window(agent: str, project_name: str | None = None) -> dict | None:
    if sys.platform == "win32":
        try:
            windows = _enum_windows_win32()
            match = select_best_window(windows, agent, project_name)
            if match:
                hwnd, _proc, title = match
                _bring_to_front_win32(hwnd)
                return {"ok": True, "action": "focused", "agent": agent, "window": title}
        except OSError:
            return None
    elif sys.platform == "darwin":
        app_map = {"antigravity": "Antigravity", "claude": "Claude", "codex": "Codex"}
        app_name = app_map.get(agent)
        if app_name:
            check = subprocess.run(
                ["pgrep", "-x", app_name],
                capture_output=True,
                check=False,
            )
            if check.returncode == 0:
                subprocess.run(["open", "-a", app_name], check=False)
                return {"ok": True, "action": "focused", "agent": agent, "window": app_name}
    else:
        wmctrl = shutil.which("wmctrl")
        if wmctrl:
            proc = subprocess.run([wmctrl, "-l"], capture_output=True, text=True, check=False)
            if proc.returncode == 0:
                windows = []
                for idx, line in enumerate(proc.stdout.splitlines()):
                    parts = line.split(None, 3)
                    if len(parts) == 4:
                        windows.append((idx, "", parts[3]))
                match = select_best_window(windows, agent, project_name)
                if match:
                    subprocess.run([wmctrl, "-a", match[2]], check=False)
                    return {"ok": True, "action": "focused", "agent": agent, "window": match[2]}
    return None


def _find_windows_gui_exe(agent: str) -> Path | None:
    local = Path(os.environ.get("LOCALAPPDATA", ""))
    candidates: dict[str, list[Path]] = {
        "antigravity": [
            local / "Programs/Antigravity/Antigravity.exe",
            local / "Antigravity/Antigravity.exe",
        ],
        "claude": [
            local / "AnthropicClaude/claude.exe",
            local / "Programs/Claude/Claude.exe",
        ],
        "codex": [
            local / "Programs/Codex/Codex.exe",
        ],
    }
    for path in candidates.get(agent, ()):
        if path.is_file():
            return path
    return None


def _spawn_detached(argv: list[str], cwd: Path | None = None) -> None:
    kwargs: dict = {
        "cwd": str(cwd) if cwd and cwd.is_dir() else None,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "shell": False,
    }
    if sys.platform == "win32":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
    else:
        kwargs["start_new_session"] = True
    subprocess.Popen(argv, **kwargs)


def _launch_app(agent: str, project_path: Path | None = None) -> dict:
    if agent == "muse":
        webbrowser.open(MUSE_URL)
        return {"ok": True, "action": "launched", "agent": agent, "target": MUSE_URL}

    cwd = project_path if (project_path and project_path.is_dir()) else None

    if sys.platform == "win32":
        gui_exe = _find_windows_gui_exe(agent)
        if gui_exe:
            argv = [str(gui_exe)]
            if agent == "antigravity" and cwd:
                argv.append(str(cwd))
            _spawn_detached(argv, cwd=cwd)
            return {"ok": True, "action": "launched", "agent": agent, "target": gui_exe.name}

        if agent == "codex":
            result = subprocess.run(
                ["powershell", "-NoProfile", "-NonInteractive", "-Command",
                 "if (Get-AppxPackage -Name OpenAI.Codex) { exit 0 } else { exit 1 }"],
                capture_output=True, check=False,
            )
            if result.returncode == 0:
                _spawn_detached(["explorer.exe", r"shell:AppsFolder\OpenAI.Codex_2p2nqsd0c76g0!App"])
                return {"ok": True, "action": "launched", "agent": agent, "target": "Codex desktop"}
            return {"ok": False, "error": "Codex 데스크톱 앱을 찾지 못했습니다."}

        cli_names = {"antigravity": ("antigravity", "agy"), "claude": ("claude",), "codex": ("codex",)}
        cli_path = next((shutil.which(name) for name in cli_names[agent] if shutil.which(name)), None)
        if cli_path:
            wt = shutil.which("wt")
            if wt and agent in ("claude", "codex"):
                argv = [wt]
                if cwd:
                    argv.extend(["-d", str(cwd)])
                argv.append(cli_path)
                _spawn_detached(argv, cwd=cwd)
                return {"ok": True, "action": "launched", "agent": agent, "target": Path(cli_path).name}
            _spawn_detached([cli_path], cwd=cwd)
            return {"ok": True, "action": "launched", "agent": agent, "target": Path(cli_path).name}
        return {"ok": False, "error": f"{agent} 실행 파일을 찾지 못했습니다."}

    if sys.platform == "darwin":
        app_map = {"antigravity": "Antigravity", "claude": "Claude", "codex": "Codex"}
        app_name = app_map.get(agent)
        if app_name:
            res = subprocess.run(["open", "-a", app_name], capture_output=True, check=False)
            if res.returncode == 0:
                return {"ok": True, "action": "launched", "agent": agent, "target": app_name}
        return {"ok": False, "error": f"{agent} 앱을 찾지 못했습니다."}

    if agent == "codex":
        codex_gui = shutil.which("chatgpt")
        if codex_gui:
            _spawn_detached([codex_gui], cwd=cwd)
            return {"ok": True, "action": "launched", "agent": agent, "target": Path(codex_gui).name}

    cli_names = {"antigravity": ("antigravity", "agy"), "claude": ("claude",), "codex": ("codex",)}
    cli = next((shutil.which(name) for name in cli_names[agent] if shutil.which(name)), None)
    if not cli:
        return {"ok": False, "error": f"{agent} 실행 파일을 찾지 못했습니다."}
    if agent == "antigravity" and Path(cli).name == "antigravity":
        argv = [cli, str(cwd)] if cwd else [cli]
        _spawn_detached(argv, cwd=cwd)
        return {"ok": True, "action": "launched", "agent": agent, "target": Path(cli).name}
    term_argv = _linux_terminal_argv(cli, cwd)
    if not term_argv:
        return {"ok": False, "error": "Linux 터미널 에뮬레이터를 찾지 못했습니다."}
    _spawn_detached(term_argv, cwd=cwd)
    return {"ok": True, "action": "launched", "agent": agent, "target": Path(cli).name}


def _linux_terminal_argv(cli: str, cwd: Path | None = None) -> list[str] | None:
    """Build argv to launch an interactive CLI inside an available Linux terminal emulator."""
    candidates: list[tuple[str, list[str]]] = [
        ("ptyxis", ["--new-window"] + (["-d", str(cwd)] if cwd else []) + ["--", cli]),
        ("gnome-terminal", (["--working-directory", str(cwd)] if cwd else []) + ["--", cli]),
        ("konsole", (["--workdir", str(cwd)] if cwd else []) + ["-e", cli]),
        ("xfce4-terminal", (["--working-directory", str(cwd)] if cwd else []) + ["-e", cli]),
        ("alacritty", (["--working-directory", str(cwd)] if cwd else []) + ["-e", cli]),
        ("kitty", (["--directory", str(cwd)] if cwd else []) + [cli]),
        ("x-terminal-emulator", ["-e", cli]),
        ("xterm", ["-e", cli]),
    ]
    for name, args in candidates:
        exe = shutil.which(name)
        if exe:
            if name == "x-terminal-emulator" and Path(exe).resolve().name == "ptyxis":
                return [exe, "--new-window", *(["-d", str(cwd)] if cwd else []), "--", cli]
            return [exe, *args]
    return None


def open_or_focus_agent(
    agent: str,
    project_name: str | None = None,
    project_path: Path | None = None,
) -> dict:
    """Focus an already-running window for ``agent``, or launch the app if none is open."""
    clean_agent = validate_agent(agent)
    focused = _focus_window(clean_agent, project_name)
    if focused:
        return focused
    return _launch_app(clean_agent, project_path)
