#!/usr/bin/env python3
"""SplatCard 向量检索服务（轻量生产级接口）：文本/向量入库、cosine top-k 检索。
默认用本地哈希 embedding（256 维，零依赖，可跑通链路）；配置 EMBED_API_URL(+EMBED_API_KEY, EMBED_MODEL) 后
走 OpenAI 兼容 /embeddings 做真实语义向量。存储 SQLite；生产可平移到 pgvector / Qdrant / Milvus（接口不变）。"""
import argparse, hashlib, json, math, os, re, secrets, sqlite3, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("VECTOR_DATA", str(ROOT / "data" / "vector")))
DB = DATA / "vector.db"
DIM = 256


def db():
    DATA.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB), timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, text TEXT, meta TEXT, vector TEXT, created_at REAL)")
    conn.commit()
    return conn


def _tok(text: str) -> list:
    text = text.lower()
    words = re.findall(r"[a-z0-9]+", text)
    zh = re.findall(r"[\u4e00-\u9fff]", text)
    grams = [a + b for a, b in zip(zh, zh[1:])]
    return words + zh + grams


def local_embed(text: str) -> list:
    v = [0.0] * DIM
    for w in _tok(text):
        h = int(hashlib.blake2b(w.encode("utf-8"), digest_size=8).hexdigest(), 16)
        idx = h % DIM
        sign = 1.0 if (h >> 8) & 1 else -1.0
        v[idx] += sign
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


def embed(text: str) -> list:
    url = os.environ.get("EMBED_API_URL", "").strip()
    key = os.environ.get("EMBED_API_KEY", "").strip()
    if url and key:
        model = os.environ.get("EMBED_MODEL", "text-embedding-3-small")
        body = json.dumps({"model": model, "input": text}).encode()
        req = urllib.request.Request(url, data=body, headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=30) as r:
            j = json.loads(r.read().decode())
        vec = j["data"][0]["embedding"]
        n = math.sqrt(sum(x * x for x in vec)) or 1.0
        return [x / n for x in vec]
    return local_embed(text)


def cosine(a, b) -> float:
    if len(a) != len(b):
        return 0.0
    return sum(x * y for x, y in zip(a, b))


def _cors(h):
    h.send_header("Access-Control-Allow-Origin", "*")
    h.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
    h.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")


class H(BaseHTTPRequestHandler):
    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code); _cors(self)
        self.send_header("Content-Type", "application/json; charset=utf-8"); self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)
    def log_message(self, fmt, *a):
        sys.stderr.write("[vector_server] " + fmt % a + "\n")
    def do_OPTIONS(self):
        self.send_response(204); _cors(self); self.end_headers()
    def do_GET(self):
        p = self.path.split("?")[0]
        if p in ("/vector-api/health", "/health", "/vector-api"):
            conn = db(); n = conn.execute("SELECT COUNT(*) c FROM items").fetchone()["c"]; conn.close()
            self._json(200, {"ok": True, "count": n, "dim": DIM, "backend": "sqlite", "externalEmbed": bool(os.environ.get("EMBED_API_URL") and os.environ.get("EMBED_API_KEY"))})
            return
        self._json(404, {"ok": False, "error": "not found"})
    def do_POST(self):
        p = self.path.split("?")[0]
        pick = lambda prefix: p[len(prefix):] if p.startswith(prefix) else None
        route = None
        for prefix in ("/vector-api/", "/"):
            rest = pick(prefix)
            if rest in ("search", "upsert", "embed", "delete"):
                route = rest; break
        if not route:
            self._json(404, {"ok": False, "error": "not found"}); return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
            if route == "embed":
                text = str(payload.get("text") or "")
                vec = embed(text)
                self._json(200, {"ok": True, "vector": vec, "dim": len(vec)}); return
            if route == "upsert":
                text = str(payload.get("text") or "")
                vec = payload.get("vector")
                if not isinstance(vec, list) or not vec:
                    vec = embed(text)
                n = math.sqrt(sum(x * x for x in vec)) or 1.0
                vec = [x / n for x in vec]
                iid = str(payload.get("id") or secrets.token_hex(8))[:64]
                meta = payload.get("meta") or {}
                conn = db()
                conn.execute("INSERT OR REPLACE INTO items (id, text, meta, vector, created_at) VALUES (?,?,?,?,?)",
                             (iid, text[:2000], json.dumps(meta, ensure_ascii=False)[:4000], json.dumps(vec), time.time()))
                conn.commit(); c = conn.execute("SELECT COUNT(*) c FROM items").fetchone()["c"]; conn.close()
                self._json(200, {"ok": True, "id": iid, "count": c}); return
            if route == "search":
                q = payload.get("vector")
                if not isinstance(q, list) or not q:
                    q = embed(str(payload.get("text") or ""))
                k = max(1, min(50, int(payload.get("k") or 8)))
                conn = db()
                rows = conn.execute("SELECT id, text, meta, vector FROM items").fetchall()
                conn.close()
                scored = []
                for r in rows:
                    try:
                        v = json.loads(r["vector"])
                        s = cosine(q, v) if len(v) == len(q) else 0.0
                        scored.append((s, r))
                    except Exception:
                        pass
                scored.sort(key=lambda t: -t[0])
                hits = [{"id": r["id"], "score": round(s, 4), "text": r["text"], "meta": json.loads(r["meta"] or "{}")} for s, r in scored[:k]]
                self._json(200, {"ok": True, "hits": hits}); return
            if route == "delete":
                iid = str(payload.get("id") or "")
                conn = db(); conn.execute("DELETE FROM items WHERE id=?", (iid,)); conn.commit(); conn.close()
                self._json(200, {"ok": True}); return
        except Exception as exc:  # noqa: BLE001
            sys.stderr.write(f"[vector_server] error: {exc}\n")
            self._json(400, {"ok": False, "error": str(exc)})


def main():
    ap = argparse.ArgumentParser(description="SplatCard vector service")
    ap.add_argument("--port", type=int, default=8790)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--data-dir", default="")
    a = ap.parse_args()
    if a.data_dir:
        global DATA, DB
        DATA = Path(a.data_dir); DB = DATA / "vector.db"
    db().close()
    print(f"[vector_server] listening on http://{a.host}:{a.port}", flush=True)
    ThreadingHTTPServer((a.host, a.port), H).serve_forever()


if __name__ == "__main__":
    main()
