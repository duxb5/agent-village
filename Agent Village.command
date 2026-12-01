#!/usr/bin/env bash
# macOS: double-click in Finder to start Agent Village (opens the browser).
cd "$(dirname "$0")" || exit 1
PY="$(command -v python3 || command -v python)"
if [ -z "$PY" ]; then
  echo "Agent Village needs Python 3.11 or newer: https://www.python.org/downloads/"
  read -r -p "Press Enter to close."
  exit 1
fi
"$PY" village.py start || read -r -p "Press Enter to close."
