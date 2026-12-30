# 生产部署（单机 → 云）

## 快速自托管（Docker Compose）
1. `pnpm install && pnpm setup && pnpm build`
2. `.env` 填入 Key：`MESHY_API_KEY / SEED3D_API_KEY / SEEDWORLD_API_KEY / WORLD_CMD / EMBED_API_URL+EMBED_API_KEY`
3. `docker compose up -d --build` → 打开 `http://<host>:8080`
- 网关 `deploy/nginx.conf`：`/api`→sharp(8787)、`/community-api`→community(8788)、`/assets-api`→asset(8789)、`/vector-api`→vector(8790)，前端静态 + SPA 回退 + gzip
- 数据卷：`splat-data`（Job/生成物）、`comm-data`（社区 sqlite+上传）、`assets-data`（分享页海报/原图）、`vector-data`（向量库）
- 对外只暴露 8080（nginx）；后端只在内网；HTTPS 用 Cloudflare/Caddy 在前层终结

## 生产升级路线（多实例/团队）
- 数据库换 Postgres：community/assets/jobs 表结构直接迁；向量换 pgvector（或 Qdrant/Milvus），接口 `/vector-api/*` 不变
- 对象存储 + CDN：`assets-data` → OSS/S3 + CDN；nginx 直出改为 302/重定向或 CDN 域名
- 网关：nginx → 云 API Gateway/ALB，统一 LAAP JWT 鉴权、限流、配额、审计日志
- 任务队列：sharp_server 的线程池 → Redis/RQ/Celery + GPU 节点池；长任务（Seed3D/Meshy/SeedWorld）单独队列与重试
- 监控：OpenTelemetry（trace/metric/log）+ 错误上报 + 关键漏斗埋点
- 安全：密钥只放平台 Secret；上传大小/魔数校验已有，补病毒扫描与内容审核；CORS 收紧到正式域名；备份数据卷
- 合规：用户协议/隐私/内容规范/AI 生成标识/ICP 备案（参照 [LAAP_SPATIAL_STRATEGY.md](LAAP_SPATIAL_STRATEGY.md)）
