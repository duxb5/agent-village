#!/usr/bin/env bash
# Agent Village on Linux/macOS: ./village.sh [start|stop|status|run] [--port N] [--no-browser]
cd "$(dirname "$0")" || exit 1
PY="$(command -v python3 || command -v python)"
if [ -z "$PY" ]; then
  echo "Agent Village needs Python 3.11 or newer: https://www.python.org/downloads/"
  exit 1
fi
exec "$PY" village.py "$@"
