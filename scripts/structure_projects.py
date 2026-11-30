"""Re-run the first-run project structuring by hand (D2).

The server does this automatically once (no AI) when data/topology.local.json is missing.
Use this to redo it, or to let your own agent CLI refine it:

  py scripts/structure_projects.py                 # heuristic only, rewrite data/topology.local.json
  py scripts/structure_projects.py --agent claude  # heuristic, then `claude -p` refines (uses your tokens;
                                                   # sends repo names, file types and README first lines)
  py scripts/structure_projects.py --agent codex --config path/to/village.local.json

Restart the server (or reload the page after it rescans) to see the new rooms.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.config import load_config  # noqa: E402
from backend.scanner import _json, list_repos  # noqa: E402
from backend.structure import plan_structure, refine_with_agent, write_local_topology  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--agent", choices=("claude", "codex"), help="let this agent CLI refine the plan once")
    parser.add_argument("--config", type=Path, default=ROOT / "data/village.local.json")
    parser.add_argument("--out", type=Path, default=ROOT / "data/topology.local.json")
    args = parser.parse_args()

    config = load_config(args.config)
    overrides = _json(ROOT / "data/topology.overrides.json")
    repos = list_repos(config.workspace_root, config.project_roots, None, overrides)
    known = set(overrides.get("projects", {})) if config.workspace_root else set()
    plan = plan_structure(repos, known)
    if args.agent:
        print(f"asking {args.agent} to refine {len(plan['projects'])} rooms ...")
        plan = refine_with_agent(plan, repos, args.agent)
        plan["agent_tried"] = True
        if plan["generated_by"] == "heuristic":
            print("agent answer was missing or invalid; kept the heuristic plan")
    write_local_topology(args.out, plan)
    floors = {}
    for name, entry in plan["projects"].items():
        floors.setdefault(entry["floor"], []).append(name)
    print(json.dumps({"generated_by": plan["generated_by"], "floors": floors, "hidden": plan["auto_hidden"]}, ensure_ascii=False, indent=1))
    print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
