#!/usr/bin/env python3
"""可选的 SHARP 后端：把单张图片交给 apple/ml-sharp，返回标准 3DGS .ply。

只依赖 Python 标准库，不需要 FastAPI/Flask。

准备（只需要一次）：
    git clone https://github.com/apple/ml-sharp.git third_party/ml-sharp
    cd third_party/ml-sharp && pip install -r requirements.txt && pip install -e .
    cd ../.. && python server/sharp_server.py --sharp-repo third_party/ml-sharp --port 8787

接口：
    GET  /api/health -> {"ok": true, "sharp": true, "device": "cuda"}
    POST /api/sharp  -> body 为图片原始字节，Content-Type: image/*；返回 binary 3DGS .ply
    GET  /api/sharp?mock=1 同 POST 的 mock 模式（演示用，返回合成高斯）

前端默认在同源 /api 下探测它；开发时 Vite 会把 /api 代理到 http://127.0.0.1:8787。
"""
from __future__ import annotations

import argparse
import sqlite3
import uuid
import base64
import json
import struct
import time
import urllib.request
import shlex
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MAX_UPLOAD = 30 * 1024 * 1024
SHARP_C0 = 0.28209479177387814


def make_mock_ply(width: int = 64, height: int = 48) -> bytes:
    """合成一个小高斯场：一个带深浅的彩色平面，用来验证前端链路。"""
    n = width * height
    header = [
        "ply",
        "format binary_little_endian 1.0",
        f"element vertex {n}",
        "property float x",
        "property float y",
        "property float z",
        "property float f_dc_0",
        "property float f_dc_1",
        "property float f_dc_2",
        "property float opacity",
        "property float scale_0",
        "property float scale_1",
        "property float scale_2",
        "property float rot_0",
        "property float rot_1",
        "property float rot_2",
        "property float rot_3",
        "end_header",
        "",
    ]
    out = bytearray("\n".join(header).encode("ascii"))
    for j in range(height):
        for i in range(width):
            u = i / (width - 1) - 0.5
            v = j / (height - 1) - 0.5
            x = u * 2.0
            y = v * 2.0
            z = 2.0 + 0.25 * math.sin(u * 6.0) * math.cos(v * 5.0)
            r = 0.5 + 0.4 * math.sin(u * 3.0)
            g = 0.4 + 0.35 * math.cos(v * 2.0)
            b = 0.7 - 0.25 * (u * u + v * v)
            dc = [(c - 0.5) / SHARP_C0 for c in (r, g, b)]
            scale = math.log(0.045)
            out += struct.pack(
                "<14f", x, y, z, dc[0], dc[1], dc[2], 2.0, scale, scale, scale, 1.0, 0.0, 0.0, 0.0
            )
    return bytes(out)


def make_mock_glb() -> bytes:
    """生成一个带顶点色的立方体 GLB（无密钥时验证 Meshy → 采样 → 高斯链路）。"""
    pos = [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
           -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5]
    cols = []
    base = [(0.95, 0.55, 0.35), (0.95, 0.75, 0.35), (0.55, 0.8, 0.95), (0.65, 0.55, 0.95),
            (0.95, 0.45, 0.65), (0.45, 0.85, 0.65), (0.9, 0.85, 0.45), (0.75, 0.65, 0.95)]
    for c in base:
        cols.extend(c)
    idx = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
           1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]
    bin_data = struct.pack('<24f', *pos) + struct.pack('<24f', *cols) + struct.pack('<36H', *idx)
    bin_data += b'\x00' * ((4 - len(bin_data) % 4) % 4)
    gltf = {
        "asset": {"version": "2.0", "generator": "splatcard-mock"},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1}, "indices": 2}]}],
        "buffers": [{"byteLength": len(bin_data)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": 96},
            {"buffer": 0, "byteOffset": 96, "byteLength": 96},
            {"buffer": 0, "byteOffset": 192, "byteLength": 72, "target": 34963},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 8, "type": "VEC3", "min": [-0.5, -0.5, -0.5], "max": [0.5, 0.5, 0.5]},
            {"bufferView": 1, "componentType": 5126, "count": 8, "type": "VEC3"},
            {"bufferView": 2, "componentType": 5123, "count": 36, "type": "SCALAR"},
        ],
    }
    j = json.dumps(gltf).encode()
    j += b' ' * ((4 - len(j) % 4) % 4)
    total = 12 + 8 + len(j) + 8 + len(bin_data)
    return struct.pack('<4sII', b'glTF', 2, total) + struct.pack('<I4s', len(j), b'JSON') + j + struct.pack('<I4s', len(bin_data), b'BIN\x00') + bin_data


def run_meshy(data: bytes, mock: bool) -> dict:
    """调用 Meshy image-to-3d API（MESHY_API_KEY），返回 GLB base64；无密钥/--mock 时返回 mock GLB。"""
    if mock:
        return {"ok": True, "mock": True, "taskId": "mock-task", "glb": base64.b64encode(make_mock_glb()).decode(), "formats": ["glb"]}
    key = os.environ.get("MESHY_API_KEY", "").strip()
    if not key:
        raise RuntimeError("未配置 MESHY_API_KEY：在 meshy.ai 获取 API Key 后 export MESHY_API_KEY=... 再启动后端（或 --mock 试链路）")
    data_uri = "data:image/jpeg;base64," + base64.b64encode(data).decode()
    body = json.dumps({"image_url": data_uri, "should_texture": True, "enable_pbr": False}).encode()
    req = urllib.request.Request("https://api.meshy.ai/openapi/v2/image-to-3d", data=body,
                                 headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=60) as r:
        created = json.loads(r.read().decode())
    tid = created.get("result") or created.get("id")
    if not tid:
        raise RuntimeError("Meshy 未返回 task id：" + str(created)[:200])
    deadline = time.time() + 900
    result = None
    while time.time() < deadline:
        time.sleep(5)
        req = urllib.request.Request("https://api.meshy.ai/openapi/v2/image-to-3d/" + str(tid),
                                     headers={"Authorization": "Bearer " + key})
        with urllib.request.urlopen(req, timeout=60) as r:
            st = json.loads(r.read().decode())
        status = st.get("status")
        if status == "SUCCEEDED":
            result = st
            break
        if status in ("FAILED", "CANCELED"):
            raise RuntimeError("Meshy 任务失败：" + str(st.get("task_error") or status))
    if result is None:
        raise RuntimeError("Meshy 生成超时（15 分钟）")
    urls = result.get("model_urls") or {}
    glb_url = urls.get("glb")
    if not glb_url:
        raise RuntimeError("Meshy 结果没有 GLB 地址：" + str(list(urls.keys())))
    with urllib.request.urlopen(glb_url, timeout=180) as r:
        glb = r.read()
    return {"ok": True, "mock": False, "taskId": tid, "glb": base64.b64encode(glb).decode(), "formats": list(urls.keys())}

JOBS: dict = {}
JOBS_LOCK = threading.Lock()
_DB_LOCK = threading.Lock()
JOBS_DB_PATH = Path(os.environ.get("JOBS_DB", str(Path(__file__).resolve().parent.parent / "data" / "jobs" / "jobs.db")))
JOB_MAX_SECONDS = int(os.environ.get("JOB_TIMEOUT_SECONDS", "900"))


def _jobs_conn() -> sqlite3.Connection:
    JOBS_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(JOBS_DB_PATH), timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute(
        """CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, engine TEXT, status TEXT, progress REAL DEFAULT 0, stage TEXT DEFAULT '',
        created_at REAL, updated_at REAL, finished_at REAL, mock INTEGER DEFAULT 0,
        input_bytes INTEGER DEFAULT 0, error TEXT DEFAULT '', result_json TEXT DEFAULT '', duration_ms INTEGER DEFAULT 0
    )"""
    )
    return conn


def job_set(jid: str, **fields) -> None:
    now = time.time()
    with JOBS_LOCK:
        job = JOBS.setdefault(jid, {"id": jid})
        job.update(fields)
        job["updatedAt"] = now
        snap = dict(job)
    with _DB_LOCK:
        conn = _jobs_conn()
        try:
            conn.execute(
                "INSERT OR REPLACE INTO jobs (id, engine, status, progress, stage, created_at, updated_at, finished_at, mock, input_bytes, error, result_json, duration_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    snap.get("id"), snap.get("engine", ""), snap.get("status", "queued"),
                    float(snap.get("progress", 0) or 0), snap.get("stage", "") or "",
                    float(snap.get("createdAt", now) or now), now, float(snap.get("finishedAt", 0) or 0),
                    1 if snap.get("mock") else 0, int(snap.get("inputBytes", 0) or 0),
                    snap.get("error", "") or "",
                    json.dumps(snap["result"], ensure_ascii=False) if snap.get("result") else "",
                    int(snap.get("durationMs", 0) or 0),
                ),
            )
            conn.commit()
        finally:
            conn.close()


def _row_to_job(r: sqlite3.Row) -> dict:
    job = {
        "id": r["id"], "engine": r["engine"], "status": r["status"], "progress": r["progress"], "stage": r["stage"],
        "createdAt": r["created_at"], "updatedAt": r["updated_at"], "finishedAt": r["finished_at"],
        "mock": bool(r["mock"]), "inputBytes": r["input_bytes"], "error": r["error"], "durationMs": r["duration_ms"],
    }
    if r["result_json"]:
        try:
            job["result"] = json.loads(r["result_json"])
        except Exception:  # noqa: BLE001
            pass
    return job


def recover_jobs() -> None:
    """进程启动时从 SQLite 恢复历史任务；上次运行中/排队的任务标记中断。"""
    try:
        conn = _jobs_conn()
    except Exception:  # noqa: BLE001
        return
    try:
        rows = conn.execute("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 200").fetchall()
    finally:
        conn.close()
    for r in rows:
        job = _row_to_job(r)
        with JOBS_LOCK:
            JOBS[job["id"]] = job
        if job["status"] in ("queued", "running"):
            job_set(job["id"], status="failed", stage="中断", error="后端重启，任务中断", finishedAt=time.time())


def list_jobs(limit: int = 20) -> list:
    conn = _jobs_conn()
    try:
        rows = conn.execute("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (int(limit),)).fetchall()
    finally:
        conn.close()
    return [_row_to_job(r) for r in rows]


def run_seed3d(data: bytes, mock: bool) -> dict:
    """字节 Seed3D 1.0（图→3D 网格）。接法：--mock / SEED3D_CMD 模板({input}/{output}) / SEED3D_API_KEY(+SEED3D_API_URL/SEED3D_MODEL)。"""
    if mock:
        return {"ok": True, "mock": True, "taskId": "mock-seed3d", "glb": base64.b64encode(make_mock_glb()).decode(), "formats": ["glb"]}
    cmd_tpl = os.environ.get("SEED3D_CMD", "").strip()
    if cmd_tpl:
        with tempfile.TemporaryDirectory(prefix="splatcard-seed3d-") as tmp:
            src = Path(tmp) / "input.jpg"
            dst = Path(tmp) / "output.glb"
            src.write_bytes(data)
            args = [a.replace("{input}", str(src)).replace("{output}", str(dst)) for a in shlex.split(cmd_tpl)]
            proc = subprocess.run(args, capture_output=True, timeout=900)
            if proc.returncode != 0:
                raise RuntimeError("SEED3D_CMD 失败：" + proc.stderr.decode("utf-8", "ignore")[:300])
            if not dst.exists():
                raise RuntimeError("SEED3D_CMD 没有生成 {output}（应输出 GLB）")
            return {"ok": True, "mock": False, "taskId": "cmd", "glb": base64.b64encode(dst.read_bytes()).decode(), "formats": ["glb"]}
    key = os.environ.get("SEED3D_API_KEY", "").strip()
    if not key:
        raise RuntimeError("Seed3D 未配置：设 SEED3D_API_KEY（火山 Ark，按官方接入文档调整字段）或 SEED3D_CMD，或 --mock 试链路")
    url = os.environ.get("SEED3D_API_URL", "https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks").strip()
    model = os.environ.get("SEED3D_MODEL", "seed3d-1.0").strip()
    body = json.dumps({"model": model, "image": "data:image/jpeg;base64," + base64.b64encode(data).decode()}).encode()
    req = urllib.request.Request(url, data=body, headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=60) as r:
        created = json.loads(r.read().decode())
    tid = created.get("id") or created.get("task_id") or created.get("result")
    if not tid:
        raise RuntimeError("Seed3D 未返回任务 id（把返回字段对到 SEED3D_API_URL 的接口）：" + str(created)[:200])
    poll = url.rstrip("/") + "/" + str(tid)
    deadline = time.time() + 900
    glb_url = None
    while time.time() < deadline:
        time.sleep(5)
        req = urllib.request.Request(poll, headers={"Authorization": "Bearer " + key})
        with urllib.request.urlopen(req, timeout=60) as r:
            st = json.loads(r.read().decode())
        status = str(st.get("status") or st.get("state") or "").lower()
        if status in ("succeeded", "success", "completed"):
            out = st.get("model_urls") or st.get("output") or {}
            if isinstance(out, dict):
                glb_url = out.get("glb") or out.get("glb_url") or out.get("url")
            if not glb_url:
                glb_url = st.get("glb_url") or st.get("url")
            if not glb_url and isinstance(out, str) and out.startswith("http"):
                glb_url = out
            break
        if status in ("failed", "canceled", "cancelled"):
            raise RuntimeError("Seed3D 任务失败：" + str(st.get("error") or st)[:200])
    if not glb_url:
        raise RuntimeError("Seed3D 完成但没有 GLB 地址（按接口文档补解析）")
    with urllib.request.urlopen(glb_url, timeout=180) as r:
        glb = r.read()
    return {"ok": True, "mock": False, "taskId": str(tid), "glb": base64.b64encode(glb).decode(), "formats": ["glb"]}




WORLD_DIR = Path(os.environ.get("WORLD_DIR", str(Path(__file__).resolve().parent.parent / "data" / "world")))


def run_seedworld(data: bytes, mock: bool) -> dict:
    """豆包 Seed-World-1.0（火山 Ark）：文本/图像 → 4D 世界视频。--mock 只验证链路；真实调用需 SEEDWORLD_API_KEY。"""
    try:
        req = json.loads(data.decode("utf-8"))
    except Exception:  # noqa: BLE001
        req = {}
    prompt = str(req.get("prompt") or "").strip()
    image = req.get("image") or ""
    if mock:
        return {"ok": True, "mock": True, "prompt": prompt, "videoUrl": ""}
    key = os.environ.get("SEEDWORLD_API_KEY", "").strip()
    if not key:
        raise RuntimeError("未配置 SEEDWORLD_API_KEY：在火山方舟开通 Doubao-Seed-World-1.0 后，export SEEDWORLD_API_KEY=...（可设 SEEDWORLD_MODEL/SEEDWORLD_API_URL）")
    url = os.environ.get("SEEDWORLD_API_URL", "https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks").strip()
    model = os.environ.get("SEEDWORLD_MODEL", "doubao-seed-world-1.0").strip()
    content = []
    if prompt:
        content.append({"type": "text", "text": prompt})
    if isinstance(image, str) and image.startswith("data:image/"):
        content.append({"type": "image_url", "image_url": {"url": image}})
    body = json.dumps({"model": model, "content": content}).encode()
    r = urllib.request.Request(url, data=body, headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(r, timeout=60) as resp:
        created = json.loads(resp.read().decode())
    tid = created.get("id") or created.get("task_id") or created.get("result")
    if not tid:
        raise RuntimeError("SeedWorld 未返回任务 id（按 Ark 文档核对返回字段与请求体）")
    poll = url.rstrip("/") + "/" + str(tid)
    deadline = time.time() + 900
    video_url = ""
    while time.time() < deadline:
        time.sleep(5)
        r = urllib.request.Request(poll, headers={"Authorization": "Bearer " + key})
        with urllib.request.urlopen(r, timeout=60) as resp:
            st = json.loads(resp.read().decode())
        status = str(st.get("status") or st.get("state") or "").lower()
        if status in ("succeeded", "success", "completed"):
            content_obj = st.get("content") or st.get("output") or {}
            if isinstance(content_obj, dict):
                video_url = content_obj.get("video_url") or content_obj.get("url") or ""
            video_url = video_url or st.get("video_url") or ""
            break
        if status in ("failed", "canceled", "cancelled"):
            raise RuntimeError("SeedWorld 任务失败：" + str(st.get("error") or st)[:240])
    if not video_url:
        raise RuntimeError("SeedWorld 完成但没有视频地址（按 Ark 返回字段补解析）")
    WORLD_DIR.mkdir(parents=True, exist_ok=True)
    name = f"{tid}.mp4"
    with urllib.request.urlopen(video_url, timeout=300) as resp:
        (WORLD_DIR / name).write_bytes(resp.read())
    return {"ok": True, "mock": False, "prompt": prompt, "videoUrl": "/api/world-files/" + name, "taskId": str(tid)}


def start_job(engine: str, data: bytes, mock: bool) -> str:
    """统一异步任务（SQLite 持久化）：POST /api/generate?engine=... 返回 jobId，GET /api/jobs/{id} 轮询，POST /api/jobs/{id}/cancel 取消。"""
    jid = uuid.uuid4().hex[:16]
    now = time.time()
    job_set(jid, engine=engine, status="queued", progress=0.0, stage="排队中", createdAt=now, updatedAt=now, finishedAt=0, mock=mock, inputBytes=len(data), error="", durationMs=0)

    def run() -> None:
        started = time.time()
        job_set(jid, status="running", progress=0.15, stage=("Meshy 生成中" if engine == "meshy" else "Seed3D 生成中"))
        holder: dict = {}
        err: dict = {}

        def work() -> None:
            try:
                if engine == "meshy":
                    holder["r"] = run_meshy(data, mock)
                elif engine == "seed3d":
                    holder["r"] = run_seed3d(data, mock)
                elif engine == "seedworld":
                    holder["r"] = run_seedworld(data, mock)
                else:
                    raise RuntimeError("unknown engine: " + engine)
            except Exception as exc:  # noqa: BLE001
                err["e"] = exc

        t = threading.Thread(target=work, daemon=True)
        t.start()
        t.join(JOB_MAX_SECONDS)
        dur = int((time.time() - started) * 1000)
        with JOBS_LOCK:
            canceled = bool(JOBS.get(jid, {}).get("cancelRequested"))
            cur_status = JOBS.get(jid, {}).get("status")
        if cur_status == "canceled":
            job_set(jid, finishedAt=time.time(), durationMs=dur)
            return
        if t.is_alive():
            sys.stderr.write(f"[sharp_server] job {jid} timeout\n")
            job_set(jid, status="failed", stage="超时", error=f"任务超时（>{JOB_MAX_SECONDS}s）", finishedAt=time.time(), durationMs=dur)
            return
        if canceled:
            job_set(jid, status="canceled", stage="已取消", finishedAt=time.time(), durationMs=dur)
            return
        if "e" in err:
            e = err["e"]
            sys.stderr.write(f"[sharp_server] job {jid} failed: {e}\n")
            job_set(jid, status="failed", stage="失败", error=str(e), finishedAt=time.time(), durationMs=dur)
            return
        r = holder.get("r", {})
        if engine == "seedworld":
            result = {"kind": "world", "mock": r.get("mock", False), "videoUrl": r.get("videoUrl", ""), "prompt": r.get("prompt", "")}
        else:
            result = {"kind": "glb", "glb": r["glb"], "mock": r.get("mock", False), "taskId": r.get("taskId", ""), "formats": r.get("formats", [])}
        job_set(jid, status="succeeded", progress=1.0, stage="完成", result=result, finishedAt=time.time(), durationMs=dur)

    threading.Thread(target=run, daemon=True).start()
    return jid


class Handler(BaseHTTPRequestHandler):
    server_version = "SplatCardSharp/0.1"
    sharp_repo: Path
    device: str = "default"
    mock: bool = False
    lock = threading.Lock()

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _bytes(self, status: int, body: bytes, ctype: str = "application/octet-stream") -> None:
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?")[0]
        if path == "/api/health":
            self._json(200, {"ok": True, "sharp": True, "device": self.device, "mock": self.mock})
            return
        if path.startswith("/api/world-files/"):
            fn = Path(path.split("/api/world-files/", 1)[1]).name
            fp = WORLD_DIR / fn
            if not fp.is_file():
                self._json(404, {"ok": False, "error": "world file not found"})
                return
            self._bytes(200, fp.read_bytes(), "video/mp4")
            return
        if path == "/api/engines":
            self._json(200, {
                "ok": True,
                "engines": [
                    {"id": "meshy", "ready": bool(self.mock or os.environ.get("MESHY_API_KEY")), "mock": self.mock},
                    {"id": "seed3d", "ready": bool(self.mock or os.environ.get("SEED3D_API_KEY") or os.environ.get("SEED3D_CMD")), "mock": self.mock},
                    {"id": "seedworld", "ready": bool(self.mock or os.environ.get("SEEDWORLD_API_KEY")), "mock": self.mock},
                ],
            })
            return
        if path == "/api/jobs":
            try:
                q = self.path.split("limit=", 1)[1].split("&", 1)[0] if "limit=" in self.path else "20"
                limit = max(1, min(100, int(q)))
            except Exception:  # noqa: BLE001
                limit = 20
            self._json(200, {"ok": True, "jobs": list_jobs(limit)})
            return
        if path.startswith("/api/jobs/"):
            jid = path.split("/api/jobs/", 1)[1]
            with JOBS_LOCK:
                job = JOBS.get(jid)
            if not job:
                self._json(404, {"ok": False, "error": "job not found"})
                return
            self._json(200, {"ok": True, "job": job})
            return
        if path == "/api/meshy/health":
            self._json(200, {
                "ok": True,
                "meshy": bool(self.mock or os.environ.get("MESHY_API_KEY")),
                "mock": self.mock,
                "hasKey": bool(os.environ.get("MESHY_API_KEY")),
            })
            return
        if path == "/api/world/health":
            self._json(200, {
                "ok": True,
                "world": bool(self.mock or os.environ.get("WORLD_CMD")),
                "mock": self.mock,
                "cmd": bool(os.environ.get("WORLD_CMD")),
            })
            return
        if path in ("/", "/api"):
            self._json(200, {"name": "SplatCard SHARP backend", "endpoints": ["/api/health", "/api/sharp", "/api/world/health", "/api/world", "/api/meshy/health", "/api/meshy", "/api/engines", "/api/jobs/{id}", "/api/generate?engine="]})
            return
        self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?")[0]
        if path.startswith("/api/jobs/") and path.endswith("/cancel"):
            jid = path[len("/api/jobs/"):-len("/cancel")]
            with JOBS_LOCK:
                job = JOBS.get(jid)
                if job and job.get("status") in ("queued", "running"):
                    job["cancelRequested"] = True
            if not job:
                self._json(404, {"ok": False, "error": "job not found"})
                return
            if job.get("status") == "queued":
                job_set(jid, status="canceled", stage="已取消", finishedAt=time.time())
            self._json(200, {"ok": True, "status": (JOBS.get(jid) or {}).get("status", "canceled")})
            return
        if path not in ("/api/sharp", "/api/world", "/api/meshy") and not path.startswith("/api/generate"):
            self._json(404, {"ok": False, "error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0:
            self._json(400, {"ok": False, "error": "empty body"})
            return
        if length > MAX_UPLOAD:
            self._json(413, {"ok": False, "error": "image too large (>30MB)"})
            return
        data = self.rfile.read(length)
        try:
            if path == "/api/world":
                self._bytes(200, self.run_world(data))
                return
            if path == "/api/meshy":
                self._json(200, run_meshy(data, self.mock))
                return
            if path.startswith("/api/generate"):
                engine = "meshy"
                if "engine=" in self.path:
                    engine = self.path.split("engine=", 1)[1].split("&", 1)[0]
                if engine not in ("meshy", "seed3d", "seedworld"):
                    self._json(400, {"ok": False, "error": "unknown engine"})
                    return
                jid = start_job(engine, data, self.mock)
                self._json(202, {"ok": True, "jobId": jid, "engine": engine})
                return
            if self.mock:
                self._bytes(200, make_mock_ply())
                return
            ply = self.run_sharp(data)
            self._bytes(200, ply)
        except Exception as exc:  # noqa: BLE001
            sys.stderr.write(f"[sharp_server] error: {exc}\n")
            self._json(500, {"ok": False, "error": str(exc)})

    def run_sharp(self, data: bytes) -> bytes:
        repo = self.sharp_repo
        if not repo or not (repo / "src" / "sharp").exists():
            raise RuntimeError(
                "找不到 apple/ml-sharp 仓库：请先 git clone 到 third_party/ml-sharp，"
                "并用 --sharp-repo 指向它（或先用 --mock 做链路测试）"
            )
        sharp_bin = shutil.which("sharp")
        if sharp_bin is None:
            raise RuntimeError("没有找到 sharp 命令：请在 ml-sharp 仓库里执行 pip install -e .")
        with tempfile.TemporaryDirectory(prefix="splatcard-sharp-") as tmp:
            tmp_path = Path(tmp)
            suffix = ".jpg"
            ctype = (self.headers.get("Content-Type") or "").lower()
            if "png" in ctype:
                suffix = ".png"
            elif "webp" in ctype:
                suffix = ".webp"
            in_path = tmp_path / ("input" + suffix)
            in_path.write_bytes(data)
            out_dir = tmp_path / "out"
            out_dir.mkdir()
            cmd = [
                sharp_bin,
                "predict",
                "-i",
                str(in_path),
                "-o",
                str(out_dir),
                "--no-render",
                "--device",
                self.device,
            ]
            ckpt = os.environ.get("SHARP_CHECKPOINT")
            if ckpt:
                cmd += ["-c", ckpt]
            started = time.time()
            with self.lock:  # GPU 显存有限，串行推理
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
            if proc.returncode != 0:
                tail = (proc.stderr or proc.stdout or "")[-1500:]
                raise RuntimeError(f"sharp predict 退出码 {proc.returncode}：{tail}")
            plys = sorted(out_dir.rglob("*.ply"), key=lambda p: p.stat().st_mtime)
            if not plys:
                raise RuntimeError("sharp predict 没有产出 .ply")
            sys.stderr.write(
                f"[sharp_server] {in_path.name} -> {plys[-1].name} in {time.time() - started:.1f}s\n"
            )
            return plys[-1].read_bytes()

    def run_world(self, data: bytes) -> bytes:
        if self.mock:
            return make_mock_ply(72, 54)
        cmd_tpl = os.environ.get("WORLD_CMD", "").strip()
        if not cmd_tpl:
            raise RuntimeError(
                "WORLD_CMD 未配置：可以接 apple/ml-sharp、HunyuanWorld-Mirror 等输出 3DGS .ply 的命令"
                "（命令里用 {input} {output} 占位，例如 WORLD_CMD='python infer.py --in {input} --out {output}'）"
            )
        with tempfile.TemporaryDirectory(prefix="splatcard-world-") as tmp:
            tmp_path = Path(tmp)
            in_path = tmp_path / "input.jpg"
            in_path.write_bytes(data)
            out_path = tmp_path / "out.ply"
            cmd = shlex.split(cmd_tpl.format(input=str(in_path), output=str(out_path)))
            started = time.time()
            with self.lock:
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
            if proc.returncode != 0:
                tail = (proc.stderr or proc.stdout or "")[-1200:]
                raise RuntimeError(f"WORLD_CMD 退出码 {proc.returncode}：{tail}")
            if not out_path.exists():
                raise RuntimeError("WORLD_CMD 没有生成输出 .ply")
            sys.stderr.write(f"[world] done in {time.time() - started:.1f}s\n")
            return out_path.read_bytes()

    def log_message(self, fmt: str, *args) -> None:  # noqa: A003
        sys.stderr.write("[sharp_server] " + fmt % args + "\n")


def main() -> None:
    recover_jobs()
    parser = argparse.ArgumentParser(description="SplatCard SHARP backend")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument(
        "--sharp-repo",
        default=str(Path(__file__).resolve().parent.parent / "third_party" / "ml-sharp"),
        help="apple/ml-sharp 本地仓库路径",
    )
    parser.add_argument("--device", default="default", help="default / cuda / cpu / mps")
    parser.add_argument("--mock", action="store_true", help="不跑 SHARP，返回合成高斯用于联调")
    args = parser.parse_args()

    Handler.sharp_repo = Path(args.sharp_repo)
    Handler.device = args.device
    Handler.mock = args.mock

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    mode = "mock" if args.mock else args.device
    sys.stderr.write(f"[sharp_server] listening on http://{args.host}:{args.port} ({mode})\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
