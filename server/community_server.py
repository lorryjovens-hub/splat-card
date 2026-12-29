#!/usr/bin/env python3
"""SplatCard 社区后端（零依赖：标准库 + sqlite3）。

路由（前缀 /community-api）：
  GET    /community-api/health
  GET    /community-api/posts?sort=new|hot&limit=30
  POST   /community-api/posts                {title, description?, prompt?, image, thumb?, meta?}
  DELETE /community-api/posts/{id}            （仅作者）
  POST   /community-api/posts/{id}/like       切换点赞
  GET    /community-api/posts/{id}/comments
  POST   /community-api/posts/{id}/comments   {text}
  GET    /community-api/uploads/{file}

鉴权：Authorization: Bearer <LAAP access_token>，服务端向 https://www.laap.cn/api/v1/auth/me 校验；
联调可用 --mock-auth（任意 token 视为演示用户）。
"""
import argparse
import base64
import json
import re
import secrets
import sqlite3
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

PREFIX = "/community-api"
MAX_BODY = 8 * 1024 * 1024
LOCK = threading.Lock()
DATA_DIR = Path("data/community")
MOCK_AUTH = False
IDENTITY_BASE = "https://www.laap.cn/api/v1/auth"
TOKEN_CACHE = {}


def db():
    conn = sqlite3.connect(DATA_DIR / "community.db")
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    (DATA_DIR / "uploads").mkdir(exist_ok=True)
    with db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT, laaper_id TEXT);
            CREATE TABLE IF NOT EXISTS posts (
              id TEXT PRIMARY KEY, user_id TEXT, title TEXT, description TEXT, prompt TEXT,
              image_file TEXT, thumb_file TEXT, meta TEXT, created_at INTEGER);
            CREATE TABLE IF NOT EXISTS likes (post_id TEXT, user_id TEXT, created_at INTEGER, PRIMARY KEY(post_id, user_id));
            CREATE TABLE IF NOT EXISTS comments (
              id TEXT PRIMARY KEY, post_id TEXT, user_id TEXT, text TEXT, created_at INTEGER);
            """
        )


def public_user(u):
    return {"name": u.get("name") or "用户", "laaper_id": u.get("laaper_id") or ""}


def verify_token(token):
    if not token:
        return None
    if MOCK_AUTH:
        return {"id": "mock-user", "name": "体验用户", "laaper_id": "LAAP-0000-0000"}
    now = time.time()
    hit = TOKEN_CACHE.get(token)
    if hit and hit[0] > now:
        return hit[1]
    try:
        req = urllib.request.Request(IDENTITY_BASE + "/me", headers={"Authorization": "Bearer " + token})
        with urllib.request.urlopen(req, timeout=8) as r:
            j = json.loads(r.read().decode("utf-8"))
        user = {
            "id": str(j.get("id") or j.get("laaper_id") or secrets.token_hex(4)),
            "name": str(j.get("username") or "用户"),
            "laaper_id": str(j.get("laaper_id") or ""),
        }
    except Exception:  # noqa: BLE001
        return None
    TOKEN_CACHE[token] = (now + 60, user)
    return user


def post_dict(conn, row, viewer_id):
    uid = row["user_id"]
    u = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    likes = conn.execute("SELECT COUNT(*) c FROM likes WHERE post_id=?", (row["id"],)).fetchone()["c"]
    comments = conn.execute("SELECT COUNT(*) c FROM comments WHERE post_id=?", (row["id"],)).fetchone()["c"]
    liked = bool(conn.execute("SELECT 1 FROM likes WHERE post_id=? AND user_id=?", (row["id"], viewer_id)).fetchone()) if viewer_id else False
    try:
        meta = json.loads(row["meta"] or "{}")
    except Exception:  # noqa: BLE001
        meta = {}
    return {
        "id": row["id"],
        "title": row["title"],
        "description": row["description"] or "",
        "prompt": row["prompt"] or "",
        "image_url": "uploads/" + row["image_file"],
        "thumb_url": "uploads/" + (row["thumb_file"] or row["image_file"]),
        "author": public_user(dict(u) if u else {}),
        "likes": likes,
        "liked": liked,
        "comments": comments,
        "mine": bool(viewer_id and uid == viewer_id),
        "created_at": row["created_at"],
        "meta": meta,
    }


def decode_data_url(data_url):
    m = re.match(r"^data:image/(jpeg|jpg|png|webp);base64,(.+)$", data_url or "", re.S)
    if not m:
        raise ValueError("图片必须是 jpeg/png/webp 的 dataURL")
    ext = "jpg" if m.group(1) in ("jpeg", "jpg") else m.group(1)
    raw = base64.b64decode(m.group(2))
    if len(raw) > 5 * 1024 * 1024:
        raise ValueError("图片太大（>5MB）")
    return ext, raw


class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")

    def _json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _bytes(self, status, body, ctype="application/octet-stream"):
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _user(self):
        h = self.headers.get("Authorization") or ""
        return verify_token(h[7:].strip() if h.startswith("Bearer ") else "")

    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):  # noqa: N802
        u = urlparse(self.path)
        path = u.path
        if not path.startswith(PREFIX):
            self._json(404, {"error": "not found"})
            return
        sub = path[len(PREFIX):]
        qs = parse_qs(u.query)
        me = self._user()
        viewer = me["id"] if me else None
        if sub == "/health":
            with db() as conn:
                n = conn.execute("SELECT COUNT(*) c FROM posts").fetchone()["c"]
            self._json(200, {"ok": True, "posts": n, "mockAuth": MOCK_AUTH})
            return
        if sub == "/posts":
            sort = (qs.get("sort") or ["new"])[0]
            limit = max(1, min(60, int((qs.get("limit") or ["30"])[0])))
            with db() as conn:
                if sort == "hot":
                    sql = (
                        "SELECT p.*, (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) AS hot "
                        "FROM posts p ORDER BY hot DESC, p.created_at DESC LIMIT ?"
                    )
                else:
                    sql = "SELECT p.* FROM posts p ORDER BY p.created_at DESC LIMIT ?"
                rows = conn.execute(sql, (limit,)).fetchall()
                posts = [post_dict(conn, r, viewer) for r in rows]
            self._json(200, {"posts": posts})
            return
        m = re.match(r"^/posts/([^/]+)/comments$", sub)
        if m:
            with db() as conn:
                rows = conn.execute(
                    "SELECT * FROM comments WHERE post_id=? ORDER BY created_at ASC", (m.group(1),)
                ).fetchall()
                out = []
                for r in rows:
                    usr = conn.execute("SELECT * FROM users WHERE id=?", (r["user_id"],)).fetchone()
                    out.append(
                        {"id": r["id"], "text": r["text"], "author": public_user(dict(usr) if usr else {}), "created_at": r["created_at"]}
                    )
            self._json(200, {"comments": out})
            return
        m = re.match(r"^/uploads/([A-Za-z0-9_.-]+)$", sub)
        if m:
            fp = DATA_DIR / "uploads" / m.group(1)
            if not fp.is_file() or fp.resolve().parent != (DATA_DIR / "uploads").resolve():
                self._json(404, {"error": "not found"})
                return
            ctype = "image/png" if fp.suffix == ".png" else "image/webp" if fp.suffix == ".webp" else "image/jpeg"
            self._bytes(200, fp.read_bytes(), ctype)
            return
        self._json(404, {"error": "not found"})

    def do_POST(self):  # noqa: N802
        path = urlparse(self.path).path
        if not path.startswith(PREFIX):
            self._json(404, {"error": "not found"})
            return
        sub = path[len(PREFIX):]
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length > MAX_BODY:
            self._json(400, {"error": "bad body"})
            return
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
        except Exception:  # noqa: BLE001
            self._json(400, {"error": "invalid json"})
            return
        me = self._user()
        if not me:
            self._json(401, {"error": "需要登录 LAAP 账号"})
            return
        with LOCK, db() as conn:
            conn.execute("INSERT OR REPLACE INTO users(id,name,laaper_id) VALUES(?,?,?)", (me["id"], me["name"], me["laaper_id"]))
            if sub == "/posts":
                title = str(body.get("title") or "").strip()[:80]
                if not title:
                    self._json(400, {"error": "缺少标题"})
                    return
                try:
                    ext, raw = decode_data_url(body.get("image"))
                except ValueError as e:
                    self._json(400, {"error": str(e)})
                    return
                pid = secrets.token_hex(6)
                img_name = f"{pid}.{ext}"
                (DATA_DIR / "uploads" / img_name).write_bytes(raw)
                thumb_name = img_name
                if body.get("thumb"):
                    try:
                        text_, traw = decode_data_url(body.get("thumb"))
                        thumb_name = f"{pid}_t.jpg"
                        (DATA_DIR / "uploads" / thumb_name).write_bytes(traw)
                    except ValueError:
                        pass
                now = int(time.time() * 1000)
                conn.execute(
                    "INSERT INTO posts(id,user_id,title,description,prompt,image_file,thumb_file,meta,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                    (
                        pid, me["id"], title, str(body.get("description") or "")[:500], str(body.get("prompt") or "")[:1000],
                        img_name, thumb_name, json.dumps(body.get("meta") or {}, ensure_ascii=False), now,
                    ),
                )
                row = conn.execute("SELECT * FROM posts WHERE id=?", (pid,)).fetchone()
                self._json(201, post_dict(conn, row, me["id"]))
                return
            m = re.match(r"^/posts/([^/]+)/like$", sub)
            if m:
                pid = m.group(1)
                if not conn.execute("SELECT 1 FROM posts WHERE id=?", (pid,)).fetchone():
                    self._json(404, {"error": "作品不存在"})
                    return
                if conn.execute("SELECT 1 FROM likes WHERE post_id=? AND user_id=?", (pid, me["id"])).fetchone():
                    conn.execute("DELETE FROM likes WHERE post_id=? AND user_id=?", (pid, me["id"]))
                    liked = False
                else:
                    conn.execute("INSERT OR IGNORE INTO likes(post_id,user_id,created_at) VALUES(?,?,?)", (pid, me["id"], int(time.time() * 1000)))
                    liked = True
                likes = conn.execute("SELECT COUNT(*) c FROM likes WHERE post_id=?", (pid,)).fetchone()["c"]
                self._json(200, {"liked": liked, "likes": likes})
                return
            m = re.match(r"^/posts/([^/]+)/comments$", sub)
            if m:
                pid = m.group(1)
                text = str(body.get("text") or "").strip()[:500]
                if not text:
                    self._json(400, {"error": "评论不能为空"})
                    return
                if not conn.execute("SELECT 1 FROM posts WHERE id=?", (pid,)).fetchone():
                    self._json(404, {"error": "作品不存在"})
                    return
                cid = secrets.token_hex(6)
                now = int(time.time() * 1000)
                conn.execute("INSERT INTO comments(id,post_id,user_id,text,created_at) VALUES(?,?,?,?,?)", (cid, pid, me["id"], text, now))
                self._json(201, {"id": cid, "text": text, "author": public_user(me), "created_at": now})
                return
        self._json(404, {"error": "not found"})

    def do_DELETE(self):  # noqa: N802
        path = urlparse(self.path).path
        m = re.match(r"^" + PREFIX + r"/posts/([^/]+)$", path)
        if not m:
            self._json(404, {"error": "not found"})
            return
        me = self._user()
        if not me:
            self._json(401, {"error": "需要登录 LAAP 账号"})
            return
        with LOCK, db() as conn:
            row = conn.execute("SELECT * FROM posts WHERE id=?", (m.group(1),)).fetchone()
            if not row:
                self._json(404, {"error": "作品不存在"})
                return
            if row["user_id"] != me["id"]:
                self._json(403, {"error": "只能删除自己的作品"})
                return
            for f in (row["image_file"], row["thumb_file"]):
                if f:
                    try:
                        (DATA_DIR / "uploads" / f).unlink(missing_ok=True)
                    except OSError:
                        pass
            conn.execute("DELETE FROM likes WHERE post_id=?", (row["id"],))
            conn.execute("DELETE FROM comments WHERE post_id=?", (row["id"],))
            conn.execute("DELETE FROM posts WHERE id=?", (row["id"],))
            self._json(200, {"ok": True})

    def log_message(self, fmt, *args):  # noqa: A003
        sys.stderr.write("[community] " + fmt % args + "\n")


def main():
    global DATA_DIR, MOCK_AUTH, IDENTITY_BASE
    ap = argparse.ArgumentParser(description="SplatCard community backend")
    ap.add_argument("--port", type=int, default=8788)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--data-dir", default=str(Path(__file__).resolve().parent.parent / "data" / "community"))
    ap.add_argument("--mock-auth", action="store_true", help="联调：任意 token 视为演示用户")
    ap.add_argument("--identity-base", default=IDENTITY_BASE)
    args = ap.parse_args()
    DATA_DIR = Path(args.data_dir)
    MOCK_AUTH = args.mock_auth
    IDENTITY_BASE = args.identity_base
    init_db()
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    sys.stderr.write(f"[community] listening on http://{args.host}:{args.port}/community-api (mock_auth={MOCK_AUTH}, data={DATA_DIR})\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
