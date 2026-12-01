"""Persist the user's Agent Village room/prop layout (data/layout.json).

Only non-secret placement data is stored: room ids, floors, grid coordinates,
atlas prop ids and their size/flip/order. Everything else is stripped.
"""
import copy
import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path

GRID_COLS = 24
GRID_ROWS = 16
MIN_ROOM_CELLS = 3
MAX_LAYOUT_BYTES = 512 * 1024
MAX_ID_LENGTH = 200
MAX_PROPS_PER_ROOM = 400
FLOORS = ("B1", "1F", "2F", "3F")
DOOR_SIDES = ("top", "bottom", "left", "right")
CHAR_SCALE_RANGE = (1.0, 2.0)  # editor slider: 1 = default Dororong size, up to 2x
EMPTY_LAYOUT = {"version": 1, "grid": {"cols": GRID_COLS, "rows": GRID_ROWS}, "rooms": {}, "props": {}}


def load_prop_allowlist(atlas_path: Path) -> set[str]:
    """Return the prop ids defined in furniture_atlas.json (empty set if unreadable)."""
    try:
        atlas = json.loads(Path(atlas_path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    props = atlas.get("props") if isinstance(atlas, dict) else None
    return {key for key in props if isinstance(key, str)} if isinstance(props, dict) else set()


def _number(value, where):
    # bool is an int subclass; reject it so `true` cannot pose as 1.
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{where} must be a finite number")
    return value


MAX_REMOVED_ROOMS = 500


def _room_id(key, where):
    if not isinstance(key, str) or not key.strip() or len(key) > MAX_ID_LENGTH:
        raise ValueError(f"{where} has an invalid room id")
    return key


def _validate_room(room_id, room):
    where = f"rooms[{room_id!r}]"
    if not isinstance(room, dict):
        raise ValueError(f"{where} must be an object")
    if room.get("floor") not in FLOORS:
        raise ValueError(f"{where}.floor must be one of {', '.join(FLOORS)}")
    if room.get("doorSide") not in DOOR_SIDES:
        raise ValueError(f"{where}.doorSide must be one of {', '.join(DOOR_SIDES)}")
    cells = {}
    for key in ("gx", "gy", "gw", "gh"):
        if key not in room:
            raise ValueError(f"{where}.{key} is required")
        value = _number(room[key], f"{where}.{key}")
        if value * 2 != int(value * 2):
            raise ValueError(f"{where}.{key} must be a multiple of 0.5")
        cells[key] = value
    if cells["gw"] < MIN_ROOM_CELLS or cells["gh"] < MIN_ROOM_CELLS:
        raise ValueError(f"{where} must be at least {MIN_ROOM_CELLS}x{MIN_ROOM_CELLS} cells")
    if cells["gx"] < 0 or cells["gx"] + cells["gw"] > GRID_COLS:
        raise ValueError(f"{where} exceeds the {GRID_COLS}-column grid")
    if cells["gy"] < 0 or cells["gy"] + cells["gh"] > GRID_ROWS:
        raise ValueError(f"{where} exceeds the {GRID_ROWS}-row grid")
    return {"floor": room["floor"], **cells, "doorSide": room["doorSide"]}


def _validate_prop(room_id, index, prop, allowed_props):
    where = f"props[{room_id!r}][{index}]"
    if not isinstance(prop, dict):
        raise ValueError(f"{where} must be an object")
    uid = prop.get("uid")
    if not isinstance(uid, str) or not uid or len(uid) > MAX_ID_LENGTH:
        raise ValueError(f"{where}.uid must be a non-empty string")
    prop_id = prop.get("propId")
    if not isinstance(prop_id, str) or prop_id not in allowed_props:
        raise ValueError(f"{where}.propId is not in furniture_atlas.json")
    rx = _number(prop.get("rx"), f"{where}.rx")
    ry = _number(prop.get("ry"), f"{where}.ry")
    if not (0 <= rx <= 1 and 0 <= ry <= 1):
        raise ValueError(f"{where}.rx/ry must be within [0, 1]")
    scale = _number(prop.get("scale", 1.0), f"{where}.scale")
    if not 0.5 <= scale <= 3.0:
        raise ValueError(f"{where}.scale must be within [0.5, 3.0]")
    flip = prop.get("flipX", False)
    if not isinstance(flip, bool):
        raise ValueError(f"{where}.flipX must be a boolean")
    z = prop.get("z", 0)
    if isinstance(z, bool) or not isinstance(z, int) or abs(z) > 100000:
        raise ValueError(f"{where}.z must be an integer")
    return {"uid": uid, "propId": prop_id, "rx": rx, "ry": ry, "scale": scale, "flipX": flip, "z": z}


def validate_layout(payload: dict, allowed_props: set[str]) -> dict:
    """Return a sanitized copy of payload or raise ValueError describing the problem."""
    if not isinstance(payload, dict):
        raise ValueError("layout must be a JSON object")
    version = payload.get("version")
    if isinstance(version, bool) or version != 1:
        raise ValueError("version must be 1")
    grid = payload.get("grid", EMPTY_LAYOUT["grid"])
    if not isinstance(grid, dict) or grid.get("cols") != GRID_COLS or grid.get("rows") != GRID_ROWS:
        raise ValueError(f"grid must be {GRID_COLS}x{GRID_ROWS}")
    rooms = payload.get("rooms", {})
    props = payload.get("props", {})
    if not isinstance(rooms, dict):
        raise ValueError("rooms must be an object")
    if not isinstance(props, dict):
        raise ValueError("props must be an object")

    clean_rooms = {_room_id(key, "rooms"): _validate_room(key, room) for key, room in rooms.items()}
    clean_props = {}
    for key, items in props.items():
        _room_id(key, "props")
        if not isinstance(items, list):
            raise ValueError(f"props[{key!r}] must be an array")
        if len(items) > MAX_PROPS_PER_ROOM:
            raise ValueError(f"props[{key!r}] has more than {MAX_PROPS_PER_ROOM} items")
        cleaned = [_validate_prop(key, i, item, allowed_props) for i, item in enumerate(items)]
        uids = [item["uid"] for item in cleaned]
        if len(uids) != len(set(uids)):
            raise ValueError(f"props[{key!r}] contains duplicate uid values")
        clean_props[key] = cleaned
    clean = {"version": 1, "grid": {"cols": GRID_COLS, "rows": GRID_ROWS}, "rooms": clean_rooms, "props": clean_props}
    settings = payload.get("settings")
    if settings is not None:
        if not isinstance(settings, dict):
            raise ValueError("settings must be an object")
        clean_settings = {}
        if "charScale" in settings:
            scale = _number(settings["charScale"], "settings.charScale")
            lo, hi = CHAR_SCALE_RANGE
            if not lo <= scale <= hi:
                raise ValueError(f"settings.charScale must be between {lo} and {hi}")
            clean_settings["charScale"] = round(float(scale), 3)
        if clean_settings:
            clean["settings"] = clean_settings
    # Rooms deliberately removed from the shared layout, so a cross-PC merge does not bring them back.
    removed = payload.get("removedRooms")
    if removed is not None:
        if not isinstance(removed, list) or len(removed) > MAX_REMOVED_ROOMS:
            raise ValueError(f"removedRooms must be an array of at most {MAX_REMOVED_ROOMS} ids")
        clean_removed = sorted({_room_id(x, "removedRooms") for x in removed} - set(clean_rooms))
        if clean_removed:
            clean["removedRooms"] = clean_removed
    return clean


def read_layout(path: Path) -> dict:
    """Read the saved layout, falling back to an empty layout if missing or unreadable."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return copy.deepcopy(EMPTY_LAYOUT)
    if not isinstance(data, dict) or data.get("version") != 1:
        return copy.deepcopy(EMPTY_LAYOUT)
    return data


def write_layout_atomic(path: Path, data: dict) -> str:
    """Write data via a sibling temp file + os.replace; return the ISO-8601 UTC save time."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    try:
        with tmp.open("w", encoding="utf-8", newline="\n") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def delete_layout(path: Path) -> bool:
    """Delete the saved layout; return True if a file was removed."""
    try:
        Path(path).unlink()
    except FileNotFoundError:
        return False
    return True
