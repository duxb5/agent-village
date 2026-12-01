import copy
import http.client
import json
import shutil
import tempfile
import threading
import unittest
from pathlib import Path

from backend.layout_store import (
    EMPTY_LAYOUT,
    MAX_LAYOUT_BYTES,
    delete_layout,
    load_prop_allowlist,
    read_layout,
    validate_layout,
    write_layout_atomic,
)
from server import create_server

PROJECT_ROOT = Path(__file__).resolve().parents[1]
ATLAS = PROJECT_ROOT / "assets/props/furniture_atlas.json"


def valid_layout():
    return {
        "version": 1,
        "grid": {"cols": 24, "rows": 16},
        "rooms": {
            "personal-wiki": {"floor": "1F", "gx": 0, "gy": 7, "gw": 6, "gh": 8, "doorSide": "top"},
            "hub:skills": {"floor": "1F", "gx": 12.5, "gy": 0.5, "gw": 6, "gh": 5.5, "doorSide": "bottom"},
        },
        "props": {
            "personal-wiki": [
                {"uid": "p_1", "propId": "desk_dual", "rx": 0.5, "ry": 0.5, "scale": 1.2, "flipX": True, "z": 10},
            ],
            "Lounge": [],
        },
    }


class LayoutStoreUnitTests(unittest.TestCase):
    def setUp(self):
        self.allowed = load_prop_allowlist(ATLAS)

    def test_allowlist_has_all_52_atlas_props(self):
        atlas = json.loads(ATLAS.read_text(encoding="utf-8"))
        self.assertEqual(self.allowed, set(atlas["props"]))
        self.assertEqual(len(self.allowed), 52)

    def test_allowlist_missing_or_corrupt_atlas_is_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(load_prop_allowlist(Path(tmp) / "missing.json"), set())
            bad = Path(tmp) / "bad.json"
            bad.write_text("{not json", encoding="utf-8")
            self.assertEqual(load_prop_allowlist(bad), set())

    def test_validate_strips_unknown_keys_and_normalizes(self):
        payload = valid_layout()
        payload["extra"] = {"secret": "C:/Users/someone"}
        payload["rooms"]["personal-wiki"]["note"] = "dropped"
        payload["props"]["personal-wiki"][0]["junk"] = 1
        result = validate_layout(payload, self.allowed)
        self.assertNotIn("extra", result)
        self.assertNotIn("note", result["rooms"]["personal-wiki"])
        self.assertNotIn("junk", result["props"]["personal-wiki"][0])
        self.assertEqual(result["grid"], {"cols": 24, "rows": 16})
        self.assertEqual(result["props"]["Lounge"], [])

    def test_validate_defaults_optional_prop_fields(self):
        payload = valid_layout()
        payload["props"]["personal-wiki"] = [{"uid": "a", "propId": "rug_oval", "rx": 0, "ry": 1}]
        prop = validate_layout(payload, self.allowed)["props"]["personal-wiki"][0]
        self.assertEqual((prop["scale"], prop["flipX"], prop["z"]), (1.0, False, 0))

    def test_validate_keeps_character_size_setting_only(self):
        payload = valid_layout()
        payload["settings"] = {"charScale": 1.5, "other": "dropped"}
        self.assertEqual(validate_layout(payload, self.allowed)["settings"], {"charScale": 1.5})
        payload["settings"] = {"other": 1}
        self.assertNotIn("settings", validate_layout(payload, self.allowed))
        for bad in (0.5, 2.5, "2", True, float("nan")):
            payload["settings"] = {"charScale": bad}
            with self.assertRaises(ValueError, msg=bad):
                validate_layout(payload, self.allowed)
        payload["settings"] = [1.5]
        with self.assertRaises(ValueError):
            validate_layout(payload, self.allowed)

    def test_validate_accepts_missing_rooms_or_props_as_empty(self):
        result = validate_layout({"version": 1}, self.allowed)
        self.assertEqual(result, EMPTY_LAYOUT)

    def test_validate_removed_rooms_tombstones(self):
        payload = valid_layout()
        payload["removedRooms"] = ["old-repo", "personal-wiki", "old-repo"]
        # Present rooms cancel their own tombstone; duplicates collapse.
        self.assertEqual(validate_layout(payload, self.allowed)["removedRooms"], ["old-repo"])
        payload["removedRooms"] = "old-repo"
        with self.assertRaises(ValueError):
            validate_layout(payload, self.allowed)

    def test_validate_rejections(self):
        cases = {
            "not dict": lambda p: [],
            "version 2": lambda p: p.update(version=2),
            "version bool": lambda p: p.update(version=True),
            "rooms list": lambda p: p.update(rooms=[]),
            "props list": lambda p: p.update(props=[]),
            "grid mismatch": lambda p: p.update(grid={"cols": 30, "rows": 16}),
            "gw < 3": lambda p: p["rooms"]["personal-wiki"].update(gw=2),
            "gh < 3": lambda p: p["rooms"]["personal-wiki"].update(gh=2.5),
            "gx + gw > 24": lambda p: p["rooms"]["personal-wiki"].update(gx=20, gw=6),
            "gy + gh > 16": lambda p: p["rooms"]["personal-wiki"].update(gy=10, gh=8),
            "gx negative": lambda p: p["rooms"]["personal-wiki"].update(gx=-1),
            "gx not half step": lambda p: p["rooms"]["personal-wiki"].update(gx=0.3),
            "gx string": lambda p: p["rooms"]["personal-wiki"].update(gx="0"),
            "gx NaN": lambda p: p["rooms"]["personal-wiki"].update(gx=float("nan")),
            "bad floor": lambda p: p["rooms"]["personal-wiki"].update(floor="4F"),
            "bad doorSide": lambda p: p["rooms"]["personal-wiki"].update(doorSide="diagonal"),
            "missing gh": lambda p: p["rooms"]["personal-wiki"].pop("gh"),
            "room not dict": lambda p: p["rooms"].update(x="1F"),
            "empty room id": lambda p: p["rooms"].update({"": p["rooms"]["personal-wiki"]}),
            "props value not list": lambda p: p["props"].update(Lounge={}),
            "prop not dict": lambda p: p["props"]["Lounge"].append("desk_dual"),
            "unknown propId": lambda p: p["props"]["personal-wiki"][0].update(propId="not_in_atlas"),
            "scale 3.5": lambda p: p["props"]["personal-wiki"][0].update(scale=3.5),
            "scale 5.0": lambda p: p["props"]["personal-wiki"][0].update(scale=5.0),
            "scale 0.4": lambda p: p["props"]["personal-wiki"][0].update(scale=0.4),
            "rx 1.2": lambda p: p["props"]["personal-wiki"][0].update(rx=1.2),
            "ry negative": lambda p: p["props"]["personal-wiki"][0].update(ry=-0.1),
            "flipX string": lambda p: p["props"]["personal-wiki"][0].update(flipX="yes"),
            "z float": lambda p: p["props"]["personal-wiki"][0].update(z=1.5),
            "missing uid": lambda p: p["props"]["personal-wiki"][0].pop("uid"),
            "duplicate uid": lambda p: p["props"]["personal-wiki"].append(copy.deepcopy(p["props"]["personal-wiki"][0])),
        }
        for name, mutate in cases.items():
            with self.subTest(name):
                payload = valid_layout()
                replaced = mutate(payload)
                if isinstance(replaced, list):
                    payload = replaced
                with self.assertRaises(ValueError):
                    validate_layout(payload, self.allowed)

    def test_read_write_delete_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "data" / "layout.json"
            self.assertEqual(read_layout(path), EMPTY_LAYOUT)
            fresh = read_layout(path)
            fresh["rooms"]["x"] = 1
            self.assertEqual(EMPTY_LAYOUT["rooms"], {}, "read_layout must return a deep copy")
            data = validate_layout(valid_layout(), self.allowed)
            saved_at = write_layout_atomic(path, data)
            self.assertTrue(saved_at.endswith("Z"))
            self.assertEqual(read_layout(path), data)
            self.assertFalse(path.with_name(".layout.json.tmp").exists())
            self.assertTrue(delete_layout(path))
            self.assertFalse(delete_layout(path))
            self.assertEqual(read_layout(path), EMPTY_LAYOUT)

    def test_read_corrupt_file_returns_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "layout.json"
            path.write_text("{broken", encoding="utf-8")
            self.assertEqual(read_layout(path), EMPTY_LAYOUT)


class LayoutApiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / "web").mkdir()
        (self.root / "assets/props").mkdir(parents=True)
        shutil.copy(ATLAS, self.root / "assets/props/furniture_atlas.json")
        self.layout_path = self.root / "data/layout.json"
        self.server = create_server(port=0, workspace_root=self.root, project_root=self.root, sources={})
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, method, path="/api/layout", body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        hdrs = {"Content-Type": "application/json"} if body is not None else {}
        hdrs.update(headers or {})
        data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode("utf-8")
        try:
            conn.request(method, path, body=data, headers=hdrs)
            response = conn.getresponse()
            return response.status, response.read()
        finally:
            conn.close()

    def put(self, payload, **kw):
        return self.request("PUT", body=payload, **kw)

    def test_get_layout_default_empty(self):
        status, body = self.request("GET")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), EMPTY_LAYOUT)

    def test_put_and_get_layout_roundtrip(self):
        payload = valid_layout()
        payload["extra"] = "strip me"
        status, body = self.put(payload, headers={"Origin": "http://127.0.0.1:18090"})
        self.assertEqual(status, 200, body)
        result = json.loads(body)
        self.assertTrue(result["ok"])
        self.assertTrue(result["saved_at"])
        on_disk = json.loads(self.layout_path.read_text(encoding="utf-8"))
        self.assertNotIn("extra", on_disk)
        self.assertEqual(on_disk["rooms"]["personal-wiki"], {"floor": "1F", "gx": 0, "gy": 7, "gw": 6, "gh": 8, "doorSide": "top"})
        self.assertEqual(on_disk["props"]["personal-wiki"][0]["propId"], "desk_dual")
        self.assertFalse((self.root / "data/.layout.json.tmp").exists())
        status, body = self.request("GET")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), on_disk)

    def test_put_and_get_character_size(self):
        payload = valid_layout()
        payload["settings"] = {"charScale": 1.75}
        status, body = self.put(payload, headers={"Origin": "http://127.0.0.1:18090"})
        self.assertEqual(status, 200, body)
        status, body = self.request("GET")
        self.assertEqual(json.loads(body)["settings"], {"charScale": 1.75})
        payload["settings"] = {"charScale": 3}
        status, _ = self.put(payload, headers={"Origin": "http://127.0.0.1:18090"})
        self.assertEqual(status, 400)

    def test_put_accepts_json_content_type_with_charset(self):
        status, _ = self.put(valid_layout(), headers={"Content-Type": "application/json; charset=utf-8"})
        self.assertEqual(status, 200)

    def test_put_layout_rejects_invalid_schema_and_preserves_existing(self):
        self.assertEqual(self.put(valid_layout())[0], 200)
        original = self.layout_path.read_bytes()
        mutations = [
            lambda p: p.update(version=2),
            lambda p: p["rooms"]["personal-wiki"].update(gw=2),
            lambda p: p["rooms"]["personal-wiki"].update(gx=20, gw=6),
            lambda p: p["rooms"]["personal-wiki"].update(gy=10, gh=8),
            lambda p: p["rooms"]["personal-wiki"].update(floor="B2"),
            lambda p: p["rooms"]["personal-wiki"].update(doorSide="up"),
            lambda p: p["props"]["personal-wiki"][0].update(propId="not_in_atlas"),
            lambda p: p["props"]["personal-wiki"][0].update(scale=3.5),
            lambda p: p["props"]["personal-wiki"][0].update(scale=5.0),
            lambda p: p["props"]["personal-wiki"][0].update(rx=1.2),
        ]
        for i, mutate in enumerate(mutations):
            with self.subTest(i):
                payload = valid_layout()
                mutate(payload)
                status, body = self.put(payload)
                self.assertEqual(status, 400, body)
                self.assertIn("error", json.loads(body))
                self.assertEqual(self.layout_path.read_bytes(), original)
        for raw in (b"{not json", b"[]", b'"str"', "{\"version\": 1, \"x\": \"\udc80\"}".encode("utf-8", "surrogatepass")):
            with self.subTest(raw=raw):
                self.assertEqual(self.put(raw)[0], 400)
                self.assertEqual(self.layout_path.read_bytes(), original)

    def test_put_layout_rejects_bad_origin_and_oversize_body(self):
        self.assertEqual(self.put(valid_layout())[0], 200)
        original = self.layout_path.read_bytes()
        bad = valid_layout()
        bad["rooms"] = {}
        self.assertEqual(self.put(bad, headers={"Origin": "https://evil.example"})[0], 403)
        self.assertEqual(self.put(bad, headers={"Host": "evil.example:18090"})[0], 403)
        self.assertEqual(self.put(b"x" * (MAX_LAYOUT_BYTES + 1))[0], 413)
        self.assertEqual(self.layout_path.read_bytes(), original)

    def test_put_rejects_non_json_content_type(self):
        for ctype in ("text/plain", "application/x-www-form-urlencoded", "multipart/form-data"):
            with self.subTest(ctype):
                status, _ = self.put(valid_layout(), headers={"Content-Type": ctype})
                self.assertEqual(status, 415)
        self.assertFalse(self.layout_path.exists())

    def test_put_rejects_bad_content_length(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            conn.putrequest("PUT", "/api/layout")
            conn.putheader("Content-Type", "application/json")
            conn.putheader("Content-Length", "abc")
            conn.endheaders()
            response = conn.getresponse()
            response.read()
            self.assertEqual(response.status, 400)
        finally:
            conn.close()
        self.assertFalse(self.layout_path.exists())

    def test_delete_layout_removes_file(self):
        self.assertEqual(self.put(valid_layout())[0], 200)
        self.assertTrue(self.layout_path.exists())
        status, body = self.request("DELETE")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"ok": True, "deleted": True})
        self.assertFalse(self.layout_path.exists())
        self.assertEqual(json.loads(self.request("GET")[1]), EMPTY_LAYOUT)
        self.assertEqual(json.loads(self.request("DELETE")[1]), {"ok": True, "deleted": False})

    def test_delete_rejects_bad_origin(self):
        self.assertEqual(self.put(valid_layout())[0], 200)
        self.assertEqual(self.request("DELETE", headers={"Origin": "http://evil.example"})[0], 403)
        self.assertTrue(self.layout_path.exists())

    def test_put_delete_unknown_path_404(self):
        self.assertEqual(self.request("PUT", "/api/other", body=valid_layout())[0], 404)
        self.assertEqual(self.request("DELETE", "/api/other")[0], 404)

    def test_put_preserves_unknown_project_keys(self):
        payload = valid_layout()
        payload["rooms"]["other-pc-project"] = {"floor": "2F", "gx": 10, "gy": 8, "gw": 6, "gh": 5, "doorSide": "left"}
        self.assertEqual(self.put(payload)[0], 200)
        saved = json.loads(self.request("GET")[1])
        self.assertIn("other-pc-project", saved["rooms"])


if __name__ == "__main__":
    unittest.main()
