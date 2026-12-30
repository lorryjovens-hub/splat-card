# LAAP 空间智能生态：系统级公司项目规划（2026-12）

> 定位一句话：**LAAP 空间智能层 = 把 2D 内容（图 / 文 / 音 / 视频）变成可进入、可交互、可分享、可变现的空间资产，并让 LAAP 的数字生命体拥有"空间身体 / 空间记忆 / 空间表达"。**

参考对标：流花 FloweRiver（floweriver.cn，广州流花科技有限公司，空间智能平台）的成熟 IA：首页 / 作品展示 / IP Studio / AI 创作（工作室 · 画布 · 图片转3D）/ 空间智能 / Workshop / 关于 / 个人中心 + 中英切换、联系销售、开始创作 CTA、法律四件套（用户协议/隐私/内容规范/AI 生成说明）、节日运营（新年 3D 礼物预设翻牌）、作品画廊、AI 助手入口。

## 一、业务线：三层 + 一个智能体层

| 层 | 产品 | 内容 |
| --- | --- | --- |
| L1 引擎 / SDK | SplatCard Engine（技术护城河） | 多后端图→空间管线（端侧深度 3DGS、SHARP、世界模型、Meshy、Seed3D、SeedWorld）；.splat/.ply/.glb 资产规范；手势/PinchDrop、WebXR、粒子/配乐/歌词舞台；性能预算与跨端渲染（Web / 移动 WebView / PICO·Quest） |
| L2 创作产品 | SplatCard Studio（Web） | 工作室（图→3D 卡片）、画布（节点式工作流：图→模型→场景→短片）、图片转 3D 资产库、模板/风格、礼物与分享页（/w/:id） |
| L3 平台 / 社区 | LAAP 空间社区 | 作品展示、合集、IP Studio（角色库）、Workshop 课程/活动、创作者分成与点数计费、企业版/私有化（联系销售） |
| L4 智能体层 | NEXUS / laapd / DSH 空间化身 | 数字生命体拥有"空间记忆"（NCR 存作品/空间元数据）、"空间表达"（生成并送出 3D 卡片/4D 世界）、"空间身体"（laapd 事件总线接 AR/可穿戴感知） |

## 二、怎么和 LAAP 生态联动（已存在的事实）

- **身份**：LAAP 统一账号 `laap.cn/api/v1/auth`（Bearer token，`/me` 返回 laaper_id）已是 SplatCard 登录与社区鉴权的根；可扩展 `splat profile`（作品数、空间资产数、tier、身体数已在 user 对象里）。
- **生态登记**：SplatCard 已在 LAAP-Ecosystem 登记册/官网矩阵；laap.cn 官网加「空间」入口，指向 `splat.laap.cn`（待 DNS）。
- **记忆**：NEXUS/NCR 把作品、生成记录、分享事件作为记忆条目（空间记忆）；数字生命体可在 DSH-GO 里"做一张卡片送给你"。
- **身体**：LAAP-OS / laapd 身体事件总线（ambient/attention/interrupt + 感知同意）未来接 AR/头显/手机姿态事件；SplatCard 的 WebXR/手势/隔空交互是它的空间端"感官输出"。
- **其他产品**：DSH-GO（对话→直接生成 3D 卡片/礼物分享）、DeepDive（语音驱动配乐/解说）、laap.cn 官网（展示矩阵/作品墙）、LAAP-OS（laapd 自带一个"空间画廊" App/小组件）。

## 三、生产级技术架构

```
[Web / 移动 WebView / PICO WebXR / 小程序分享页]
        │ HTTPS / WSS
[API Gateway]  鉴权(LAAP JWT) · 限流 · 配额 · 审计 · OpenTelemetry
        ├─ Identity/Profile (复用 laap.cn；空间 profile)
        ├─ Generation Service  统一 Job：queued/running/succeeded/failed/canceled
        │     providers: browser-depth(端侧) · sharp · world(HunyuanWorld-Mirror) · meshy · seed3d · seedworld(4D)
        │     队列(Redis/RQ) · GPU 池 · 超时/重试/成本计量
        ├─ Asset Service  上传/魔数校验/去重/缩略图/对象存储+CDN（.ply .splat .glb .webm .mp4）
        ├─ Realtime/Presence  WebSocket：协作画布、房间同看、评论即时、房间号
        ├─ Social/Community  作品/点赞/评论/关注/合集/礼物/分享短链/举报审核
        ├─ Commerce  点数套餐、微信/支付宝/Stripe、创作者分成、发票
        └─ Trust&Safety  内容审核、AI 标识、隐私（删除/导出）、法律页
[Postgres] 元数据  [Redis] 队列/缓存  [OSS/S3 + CDN] 资产  [GPU 推理池]
```

核心数据模型：`User(laaper_id)`、`Asset`、`GenerationJob`、`Work`（发布作品）、`Space/World`（4D 时间线）、`ShareLink/Gift`、`Comment/Like/Follow`、`Order/PointLedger`、`Lesson/Event`、`AuditLog`。

部署路线：单机 Docker Compose（Nginx/Caddy + API + Postgres + Redis + MinIO）→ 云上容器（K8s/ACK）+ 对象存储/CDN；GPU 推理用按量/抢占；前端静态资源走 CDN（自定义域名 `splat.laap.cn`）。可观测性：指标/日志/追踪/错误上报 + 漏斗埋点（上传→生成→导出→发布→分享）。

## 四、SeedWorld / Seed3D 集成方案

- **Seed3D 1.0**（字节 Seed，2025-10-23 发布，单图→高精度仿真级 3D 模型，DiT + SOTA 纹理，API 已上线）：作为生成管线新 provider `seed3d`，与 Meshy 同类但质量/纹理更强；后端 `POST /api/generate/seed3d`（`SEED3D_API_KEY`）→ 任务 → GLB/OBJ → 复用已有 GLB→高斯采样上卡片 + 下载。设置页加 provider 切换（Meshy / Seed3D）。
- **SeedWorld（豆包 Seed-World-1.0，火山方舟 Ark，2026-12-29 发布）**：可编程世界模型——图/视频/草图/3D 布局 → 4D 世界；精准控制空间布局、物体运动、相机视角、事件逻辑；原生音效；实时交互（键鼠/自然语言/拖拽轨迹）。**不与 3D 卡片混在一个引擎里**：新增「世界舞台 / 4D 画布」模式：
  1. 用户给图（1 张或多张）+ 轨迹/文字指令；
  2. 后端 Job 调火山 Ark Seed-World 会话（创建 session → 轮询状态 → 输出流/文件；会话可能长时，用 SSE/WS 推进度并处理超时/取消）；
  3. 前端在舞台嵌入/播放生成世界（视频流/WebRTC 或 mp4），并把我们的手势/XR/配乐/歌词当"导演层"叠加；
  4. 导出分享页/短片；结果入对象存储+CDN，元数据入 Postgres，计量计费。
  5. 合规：国内内容审核 + AI 生成标识 + 配额/成本控制。
- 引擎适配器：把现有 `/api/world`、`/api/meshy` 收敛为 `/api/generate {engine, input, options}` + `/api/jobs/:id`，前端引擎选择器随 provider 能力动态点亮（保持现有 mock 链路可测）。

## 五、生产级界面布局（学流花 + 工程化）

**流花的专业点**（直接可抄的结构，不抄素材）：① 一级导航 ≤7 项（首页/作品/IP Studio/AI 创作/空间智能/Workshop/关于）+ 语言切换 + "联系销售/开始创作"双 CTA + AI 助手入口；② 首页按"叙事节奏"分块：Hero 价值主张 → 三入口卡 → 运营活动（礼物可点选）→ 真实作品画廊 → 空间智能愿景 → Workshop → 合作 → 完整页脚（创作/探索/公司/规则/社交）；③ 统一设计系统（卡片/按钮/表单/画廊比例一致）；④ 信任设施齐全：备案、ICP、四类法律页、版权说明。

**SplatCard 生产级布局方案**：
- **信息架构**：`首页 Landing / 工作室 Studio / 画布 Canvas / 3D 资产 Library / 社区 Explore / 空间 Spatial（舞台·XR·世界模型） / 学 Workshop / 我的 Account`；顶部导航（桌面）+ 移动端底部 4–5 tab；创作页保持三栏：窄导航 rail、中央最大舞台、右侧属性面板（已折叠三组）、底部上下文工具栏（已分组 4 类）。
- **设计系统**：tokens（色板/字号/间距 4pt 网格/圆角/阴影/动效 180–260ms cubic-bezier(.16,1,.3,1)）；组件库（Button/Segmented/Input/Select/Card/Toast/Modal/Tabs/Steps/Skeleton/EmptyState/Tooltip）；明暗主题与对比度；focus-visible、键盘可达；移动断点（900/560）。
- **状态完整**：loading（骨架/进度/取消）、empty、error+重试、离线、配额耗尽、无权限；每个生成任务有清晰进度与可取消。
- **作品/画廊**：卡片含封面/引擎标签/高斯数/时长；详情页含 3D 预览、元数据、技术详情、同款创作、分享/送礼。
- **性能与增长**：首屏 ≤2s（CDN、AVIF/WebP、代码分割、懒加载）；Web Vitals；分享页 OG/预渲染 SSR；i18n 中英；埋点漏斗（上传→生成→导出→发布→分享）。
- **信任与运营**：用户协议/隐私/内容规范/AI 生成说明（参考流花四件套）；ICP 备案；客服/AI 助手浮层；节日模板/礼物预设；创作者榜单。

## 六、路线图（建议）

| 阶段 | 时间 | 目标 | 关键交付 |
| --- | --- | --- | --- |
| P0 已有 | 现在 | 单人可用引擎 + 社区原型 | 多后端管线、舞台、配乐、手势、XR、社区、Meshy |
| P1 基座 | 1–2 月 | 账号/资产/任务统一 | API Gateway + Job 队列 + 对象存储 + LAAP profile + 分享页 + Seed3D provider（含 mock） |
| P2 玩法 | 3–4 月 | 差异化传播点 | SeedWorld 4D 画布（Ark 会话）、节日礼物/画框穿行、协作画布、IP Studio、Workshop |
| P3 商业化 | 5–6 月 | 收入闭环 | 点数/订阅/企业版私有化、创作者分成、审核/合规体系、SLA/监控 |
| P4 生态化 | 6–12 月 | LAAP 空间智能常态 | 开放 API/SDK、智能体空间记忆/化身、laapd 空间身体（AR/头显）、生态插件市场 |

**风险**：外部模型涨价/停服（多 provider 抽象 + 可切本地）、国内合规（审核/备案/未成年）、GPU 成本（端侧优先 + 按量 GPU）、单点依赖 GitHub Pages（转对象存储/CDN + 自有域名）。
