# 向量检索服务（AI 搜索后端）

- `server/vector_server.py`（stdlib，端口 8790，`pnpm vector`）：
  - `GET /vector-api/health` → `{ok, count, dim, backend:"sqlite", externalEmbed}`
  - `POST /vector-api/embed` `{text}` → `{vector, dim}`（本地哈希 256 维；配置 `EMBED_API_URL`+`EMBED_API_KEY`(+`EMBED_MODEL`) 后走 OpenAI 兼容 /embeddings 真实语义向量）
  - `POST /vector-api/upsert` `{id?, text, vector?, meta?}`（无向量时自动 embed）
  - `POST /vector-api/search` `{text?|vector?, k}` → `{hits:[{id, score, text, meta}]}`（余弦相似度）
  - `POST /vector-api/delete` `{id}`
- 存储：SQLite `data/vector/vector.db`（表 items：id/text/meta/vector/created_at）
- 生产化路线：表结构/接口不变，把 sqlite 扫描换成 pgvector（Postgres）或 Qdrant / Milvus；embedding 换成 BGE-M3 / text-embedding-3 等模型；给 search 加 HNSW/IVF 索引与鉴权、限流。
- 可接入场景：作品语义搜索（社区/资产库）、相似卡片推荐、按提示词检索我的作品、AI 助手记忆。
