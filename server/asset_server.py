#!/usr/bin/env python3
"""SplatCard 资产服务（stdlib）：发布分享卡片（海报 + 原图 + 元数据），生成 /w/:id 分享页数据。
路由（均在 /assets-api 前缀下）：GET /health、POST /assets（JSON）、GET /assets/{id}、GET /files/{name}。"""
import argparse, base64, json, re, secrets, sqlite3, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data" / "assets"
DB = DATA / "assets.db"
MAX_FILE = 12 * 1024 * 1024
RE_DATA = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,(.+)$", re.S)


def db():
    DATA.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB), timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, title TEXT, prompt TEXT, meta TEXT, image_file TEXT, poster_file TEXT, created_at REAL, views INTEGER DEFAULT 0)")
    cols = [r[1] for r in conn.execute("PRAGMA table_info(assets)").fetchall()]
    if "owner" not in cols:
        conn.execute("ALTER TABLE assets ADD COLUMN owner TEXT DEFAULT ''")
    conn.commit()
    return conn


def decode(data_url, name_hint):
    m = RE_DATA.match(data_url or "")
    if not m:
        raise ValueError("image must be a jpeg/png/webp data URL")
    ext = "jpg" if m.group(1) in ("jpeg", "jpg") else m.group(1)
    raw = base64.b64decode(m.group(2))
    if len(raw) > MAX_FILE:
        raise ValueError("image too large (>12MB)")
    return raw, ext


class H(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code); self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8"); self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)
    def _bytes(self, code, body, ctype):
        self.send_response(code); self._cors()
        self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers(); self.wfile.write(body)
    def log_message(self, fmt, *args):
        sys.stderr.write("[asset_server] " + fmt % args + "\n")
    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()
    def do_GET(self):
        path = self.path.split("?")[0]
        p = path[len("/assets-api"):] if path.startswith("/assets-api") else path
        if p in ("/health", "/api/health"):
            conn = db(); n = conn.execute("SELECT COUNT(*) c FROM assets").fetchone()["c"]; conn.close()
            self._json(200, {"ok": True, "assets": n}); return
        if p == "/assets":
            try:
                limit = int(self.path.split("limit=", 1)[1].split("&", 1)[0]) if "limit=" in self.path else 12
            except Exception:  # noqa: BLE001
                limit = 12
            limit = max(1, min(60, limit))
            conn = db()
            rows = conn.execute("SELECT * FROM assets ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
            conn.close()
            self._json(200, {"ok": True, "assets": [self._dict(r) for r in rows]})
            return
        if p.startswith("/assets/"):
            aid = p[len("/assets/"):]
            conn = db(); row = conn.execute("SELECT * FROM assets WHERE id=?", (aid,)).fetchone()
            if not row:
                conn.close(); self._json(404, {"ok": False, "error": "asset not found"}); return
            conn.execute("UPDATE assets SET views = views + 1 WHERE id=?", (aid,)); conn.commit(); conn.close()
            self._json(200, {"ok": True, "asset": self._dict(row)}); return
        if p.startswith("/files/"):
            fn = Path(p[len("/files/"):]).name
            fp = DATA / fn
            if not fp.is_file():
                self._json(404, {"ok": False, "error": "file not found"}); return
            ext = fp.suffix.lower()
            ctype = "image/jpeg" if ext in (".jpg", ".jpeg") else "image/png" if ext == ".png" else "image/webp" if ext == ".webp" else "application/octet-stream"
            self._bytes(200, fp.read_bytes(), ctype); return
        self._json(404, {"ok": False, "error": "not found"})
    def _dict(self, row):
        return {"id": row["id"], "title": row["title"], "prompt": row["prompt"], "owner": row["owner"] if "owner" in row.keys() else "", "meta": json.loads(row["meta"] or "{}"),
                "image_url": "files/" + (row["image_file"] or ""), "poster_url": ("files/" + row["poster_file"]) if row["poster_file"] else "",
                "created_at": row["created_at"], "views": row["views"], "share_hash": "#/w/" + row["id"]}
    def do_DELETE(self):
        path = self.path.split("?")[0]
        p = path[len("/assets-api"):] if path.startswith("/assets-api") else path
        if not p.startswith("/assets/"):
            self._json(404, {"ok": False, "error": "not found"}); return
        aid = p[len("/assets/"):]
        owner = (self.headers.get("X-Owner-Id") or "").strip()
        conn = db()
        row = conn.execute("SELECT owner FROM assets WHERE id=?", (aid,)).fetchone()
        if not row:
            conn.close(); self._json(404, {"ok": False, "error": "asset not found"}); return
        stored = row["owner"] or ""
        if stored and owner != stored:
            conn.close(); self._json(403, {"ok": False, "error": "只有作者本人可以删除"}); return
        files = conn.execute("SELECT image_file, poster_file FROM assets WHERE id=?", (aid,)).fetchone()
        conn.execute("DELETE FROM assets WHERE id=?", (aid,))
        conn.commit(); conn.close()
        try:
            for fn in (files["image_file"], files["poster_file"]):
                if fn:
                    (DATA / Path(fn).name).unlink(missing_ok=True)
        except Exception:  # noqa: BLE001
            pass
        self._json(200, {"ok": True})
    def do_POST(self):
        path = self.path.split("?")[0]
        p = path[len("/assets-api"):] if path.startswith("/assets-api") else path
        if p != "/assets":
            self._json(404, {"ok": False, "error": "not found"}); return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_FILE * 2 + 1024 * 1024:
            self._json(400, {"ok": False, "error": "body missing or too large"}); return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            title = str(payload.get("title") or "未命名卡片")[:80]
            prompt = str(payload.get("prompt") or "")[:400]
            meta = payload.get("meta") or {}
            img_raw, img_ext = decode(payload.get("image"), "image")
            poster_raw, poster_ext = (None, None)
            if payload.get("poster"):
                poster_raw, poster_ext = decode(payload.get("poster"), "poster")
            aid = secrets.token_hex(6)
            img_name = f"{aid}.{img_ext}"
            poster_name = ""
            DATA.mkdir(parents=True, exist_ok=True)
            (DATA / img_name).write_bytes(img_raw)
            if poster_raw:
                poster_name = f"{aid}_poster.{poster_ext}"
                (DATA / poster_name).write_bytes(poster_raw)
            now = time.time()
            conn = db()
            owner = str(payload.get("owner") or "")[:64]
            conn.execute("INSERT INTO assets (id, title, prompt, meta, image_file, poster_file, created_at, owner) VALUES (?,?,?,?,?,?,?,?)",
                         (aid, title, prompt, json.dumps(meta, ensure_ascii=False), img_name, poster_name, now, owner))
            conn.commit()
            row = conn.execute("SELECT * FROM assets WHERE id=?", (aid,)).fetchone(); conn.close()
            self._json(201, {"ok": True, "asset": self._dict(row)})
        except Exception as exc:  # noqa: BLE001
            sys.stderr.write(f"[asset_server] error: {exc}\n")
            self._json(400, {"ok": False, "error": str(exc)})


def main():
    ap = argparse.ArgumentParser(description="SplatCard asset server")
    ap.add_argument("--port", type=int, default=8789)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--data-dir", default="")
    a = ap.parse_args()
    if a.data_dir:
        global DATA, DB
        DATA = Path(a.data_dir)
        DB = DATA / "assets.db"
    db().close()
    srv = ThreadingHTTPServer((a.host, a.port), H)
    print(f"[asset_server] listening on http://{a.host}:{a.port}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
