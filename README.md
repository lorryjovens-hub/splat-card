# SplatCard · 单张图变 3D 高斯卡片（LAAP 生态项目）

导入一张图片，在浏览器里生成 **3D 高斯泼溅（3D Gaussian Splatting）** 卡片：拖动旋转有视差、能用**摄像头隔空手势**操作（MediaPipe 手部关键点）、能进入 **VR（WebXR）** 在头显里看、能导出 `.ply` / `.splat`，手机也能跑。

- 在线地址：<https://lorryjovens-hub.github.io/splat-card/>（LAAP 域名 `https://splat.laap.cn` 待 DNS 记录就绪，见「部署」）
- LAAP 官网：<https://laap.cn> · 统一账号：<https://app.laap.cn>（laap.cn 身份服务）
- 生态登记：LAAP-Ecosystem- 的 `docs/PROJECT_REGISTRY.md`

## LAAP 账号登录

顶部「登录」按钮走 **LAAP 统一身份**（与 laap.cn / app.laap.cn 同一套账号，实现见 `laap--official` 的 `convex/UNIFIED_IDENTITY_PROTOCOL.md`）：

- `POST https://www.laap.cn/api/v1/auth/login`（`username_or_email` + `password`）→ `access_token` / `refresh_token`
- `GET  https://www.laap.cn/api/v1/auth/me`（Bearer）→ 账号 + `laaper_id` + 身体清单（`bodies` / `body_count`）
- `POST /api/v1/auth/refresh` 自动续期；`POST /api/v1/auth/logout` 退出
- 会话保存在浏览器 `localStorage`（键 `splatcard.laap.session`），刷新后自动恢复；网络异常时保留本地会话
- 登录后账号面板显示用户名、邮箱、LAAPer ID、身体数量/在线数、等级
- 没有 LAAP 账号会跳转到 app.laap.cn 注册（本网站不保存密码）

> 按 LAAP 统一身份协议：一个账号 = 一个 LAAPer = 一个记忆大脑；每台设备是它的一具身体。未来头显/手机接入时，可用 `deviceIdentity.activateDevice` 把设备登记成一具身体。

## v7：Meshy 图片转 3D 引擎 + 面板折叠分组

- 新增第四种引擎 **Meshy 网格**：后端 `POST /api/meshy` 代理 Meshy Image-to-3D（`MESHY_API_KEY`，`--mock` 可跑通链路），前端把返回的 GLB 网格采样成 18,000 个高斯点（保留贴图/顶点色）交给我们的卡片渲染，并可下载 GLB（`#btn-glb`）
- 右侧面板重排为三组可折叠卡片（素材与 AI 作画 / 3D 生成（引擎）/ 视觉与氛围），手机滚动更短
- 设置页新增 Meshy 配置（后端地址 / API Key 直连，`localStorage['splatcard.meshy']`），静态线上站点填 Key 或后端地址即可启用；工具栏按「操作 / 视角 / 导出 / 沉浸交互」分组
- 详见 [`docs/MESHY.md`](docs/MESHY.md)

## v8.4：资产服务 + 分享页 `/w/:id`

- `server/asset_server.py`（`pnpm assets`）：发布分享卡片（海报+原图+meta，SQLite + 文件存储）；分享页 `#/w/<id>` 可看海报、下载、一键做同款
- 分享弹窗新增「发布分享页」

## v8：统一生成 Job 管线 + Seed3D + 任务中心

- 后端统一异步任务：`POST /api/generate?engine=meshy|seed3d` → `GET /api/jobs/{id}`（SQLite 持久化、取消、超时、进度/阶段/耗时），`GET /api/jobs?limit=` 任务列表，`POST /api/jobs/{id}/cancel`
- 新引擎「Seed3D 网格」（字节 Seed3D 1.0 图生 3D，mock / SEED3D_CMD / SEED3D_API_KEY）
- 设置页「生成任务（Job）」卡片：最近任务 + 刷新 + 取消；详情见 [`docs/V8.md`](docs/V8.md)

## v6：深度融合——直接改在 Mineradio 上

- **实时 3D 卡片进舞台**：进入「舞台」时，主应用的 WebGL 3D 高斯画布被**真正搬进 Mineradio 的 iframe 文档**（`adoptCanvasIntoStage`），实时渲染在它的粒子/歌词舞台之上（不是截图）；退出舞台时搬回原位
- **功能注入它的面板**：SplatCard 面板注入 Mineradio 自己的**视觉控制台 `#fx-panel`**（`splatbridge.js`），新增：AI 作画并转 3D、上传图片、转成 3D 卡片、**晨/午/夜**、**氛围粒子**（关/萤火/尘埃/雪花/樱瓣/星屑）、**生成特效 开/关**、**3D 卡片 显示/隐藏**；控件直接驱动主应用（`splat-control` 消息）
- 许可：延续 v5，全仓库 GPL-3.0（`LICENSE`），保留 `public/mineradio/LICENSE`、`NOTICE.md`

## v5：直接集成 Mineradio 原生舞台（iframe + 桥接）

- **舞台（#/stage，侧栏/底栏「舞台」）**：整页嵌入 Mineradio 的真实前端（其 `public/` 原样放在 `public/mineradio/`，Three.js 粒子/歌词舞台/3D 歌单架/视觉预设全部保留），不再是我们自己仿的样式
- **桥接面板**（`public/mineradio/splatbridge.js` / `.css`，浮在舞台左上角）：上传图片 / AI 作画（Pollinations 免费）/ **转成 3D 卡片** → postMessage 给主应用 → 主应用跑深度+3DGS → 回传 3D 快照 PNG，在 Mineradio 舞台中央显示，同时把原图设为舞台模糊背景；显示 `SplatCard × Mineradio 舞台` 面板（可收起）
- **主应用侧**（`src/main.ts`）：`stage-overlay` 固定层 + iframe；`view=stage` 时底层保留创作页（保证 3D 画布有尺寸可 `viewer.captureBlob()` 截图）；退出按钮回创作页
- **许可**：Mineradio 为 GPL-3.0，因此本仓库整体改为 GPL-3.0（`LICENSE` 为 GPL-3.0 全文），`public/mineradio/LICENSE`、`NOTICE.md` 保留原项目声明与来源；完整源码公开在 GitHub
- 说明：Mineradio 的粒子/歌词舞台为本地渲染；它的搜歌/在线音源依赖它自己的服务器/ Electron 代理，在纯网页 iframe 里未必可用（待真机确认）；我们的 AI 配乐 HUD、AI 作画、3D 卡片走桥接面板
- 详见 [`docs/V5_STAGE.md`](docs/V5_STAGE.md)

## v4：歌词舞台（播放态全屏沉浸）+ 3D 歌单架

- **歌词舞台**：点「▶ 配乐」或从歌单架播放后进入**播放态**——隐藏侧栏/顶栏/面板/工具栏，舞台全屏；左侧竖排歌词（本地 AI 歌词生成器 `src/lyrics.ts`，按风格 + 标题/提示词确定性生成 8 行，跟随配乐节拍逐行切换、当前行放大发光、逐字点亮、相邻行模糊），左上显示曲名/风格，下方保留配乐 HUD 可暂停退出
- **3D 歌单架**：新导航「歌单」（#/shelf）——环形 3D 封面卡片架（`src/shelf.ts`）：拖动 / 滚轮旋转、点侧边选中、点中心播放（或双击/按钮）；歌单 = 4 种配乐风格 + 本机徽章 + 社区最热作品；播放会载入该作品图片并进入歌词舞台
- 重播带配乐 `meta.music` 的社区作品也会自动进入播放态
- 详见 [`docs/MINERADIO_ANALYSIS.md`](docs/MINERADIO_ANALYSIS.md)

## v3：Mineraido 风格视觉 + 本地生成式配乐 + 环形频谱

- **界面重做**：借鉴 [Mineradio](https://github.com/XxHuberrr/Mineradio-paused)（GPL-3.0，只学设计不抄代码）——极光渐变背景、玻璃拟态侧栏/面板/胶囊、统一 `--fc-accent` 强调色与 `cubic-bezier(.16,1,.3,1)` 动效、底部浮动工具坞、Inter/Noto Sans SC/JetBrains Mono 字体层级
- **AI 配乐（本地生成）**：`src/music.ts` 用 WebAudio 实时合成氛围音乐（静谧/梦境/史诗/雨夜，按提示词确定性种子、无限循环、无需密钥/音频文件）；舞台左下角「配乐 HUD」可播放/暂停、切风格、调音量
- **环形频谱视觉**：`src/visualizer.ts` 48 根对数分箱频谱柱绕卡片一周（40Hz–12kHz 风格、低音脉冲、平滑），叠加在 3D 之上、HUD 之下；萤火/雪花/樱瓣随音乐能量增强
- **社区配乐**：发布作品时带上配乐风格（`meta.music`），作品卡片显示 ♫，重播时按同一风格重新生成
- 详细分析见 [`docs/MINERADIO_ANALYSIS.md`](docs/MINERADIO_ANALYSIS.md)

## v2：AI 生图 · 世界模型 · 社区 · 多页面

- **AI 作画 → 3D**：创作页「AI 作画 → 3D」输入提示词即可生成图片并直接变成 3D 卡片；默认 Pollinations 免费免密钥，也可在「设置」里配 OpenAI 兼容接口（endpoint / model / key，仅存本机）
- **世界模型后端**（可插拔）：引擎新增「世界模型」；`server/sharp_server.py` 提供 `/api/world`（`WORLD_CMD` 接 apple/ml-sharp、开源的 HunyuanWorld-Mirror 等输出 3DGS .ply 的命令；`--mock` 可联调）。调研：World Labs Marble API 将于 2027-01-08 停止，后继 Atlas；开源可选 HunyuanWorld-Mirror / HY-World 1.5
- **用户社区**：`server/community_server.py`（零依赖 sqlite 后端，LAAP token 鉴权）+ 社区页：发布当前卡片、点赞、评论、删除、重播 3D；本地联调 `pnpm community`
- **多页面横竖栏**：桌面左侧竖栏 / 手机底部横栏；视图：创作 / 社区 / 我的 / 设置（hash 路由 `#/create #/community #/me #/settings`）
- 详见 [`docs/V2.md`](docs/V2.md)

## 新玩法一览（全部已实现）

- **真·点云捏取**：手势捏照片时，粒子从真实 3D 高斯点云采样（位置 + 颜色），不再只是照片上的 2D 颜色
- **一图三时**：晨 / 午 / 夜三种光照（右侧「时间」或张开手掌左右快划切换）
- **活卡片**：氛围粒子（萤火 / 尘埃 / 雪花 / 樱瓣 / 星屑，随视角视差飘动）+ **导出 4 秒循环短片 WebM**（工具栏「导出短片」）
- **记忆雪景球**：卡片装进玻璃球、球里落雪；「摇一摇」或握拳会炸开再落下
- **双手合拢成徽章 + 收藏册**：手势或按钮把当前照片收成一枚徽章，本地收藏册（最多 12 枚），点击可重播
- **AR 放桌面**：支持 immersive-ar 的设备（如 Android Chrome + ARCore）工具栏出现「AR 放桌面」，手机绕桌看卡片

详细操作、实现与限制见 [`docs/PLAYS.md`](docs/PLAYS.md)。

## 隔空手势（MediaPipe Hand Landmarker）

点底部 **「隔空手势」** 开启摄像头（HTTPS 或 localhost 才行，只在本机处理、关闭即释放）。进入后先走 **PinchDrop 式玩法**：照片在眼前 → **捏一下**把照片的颜色捏起来（粒子飞向指尖）→ **张开手掌**，3D 场景从远处展开；之后的手势：

| 手势 | 动作 |
| --- | --- |
| 单手捏合（拇指+食指）并移动 | 拖动旋转卡片 |
| 双手都捏合，拉开 / 合拢 | 拉近放大 / 推远 |
| 张开五指保持约 0.6 秒 | 切换自动旋转 |
| 握拳保持约 0.6 秒 | 重置视角 |

- 模型：Google **MediaPipe Hand Landmarker**（`@mediapipe/tasks-vision` 1.5.0 运行时 + float16 模型，21 关键点/手，最多 2 手），资源本地托管在 `public/models/mediapipe/`，CPU 委托实时推理
- 代码：`src/gesture.ts`（纯函数 `classifyHandPose` + `HandController`：摄像头 → `detectForVideo` → 状态机 → `viewer.orbitBy / zoomBy / resetView`）；预览面板画镜像视频 + 骨架 + 当前手势/帧率
- 灵感来自开源项目 [xibihe/PinchDrop](https://github.com/xibihe/PinchDrop)（Vision Pro 上「捏起颜色、张手展开高斯场景」）；我们把它做成了纯网页版，无需预烘焙模型：照片浮层「跳过 · 直接看 3D」/ 手势面板「重播：照片 → 3D」可跳过或重来
- 完整说明、阈值、隐私、测试与 VR 内 WebXR hand-tracking 的演进方向见 [`docs/GESTURE.md`](docs/GESTURE.md)

## 在 VR 头显里看（WebXR）

站点已内置 **WebXR `immersive-vr`** 入口（「进入 VR」按钮），PICO 与 Meta Quest 的系统浏览器都支持，无需安装 SDK：

- PICO 4 Ultra 用 **PICO Browser** 打开站点 → 点「进入 VR」
- Meta Quest 3 / 3S 用 **Quest Browser** 打开站点 → 点「进入 VR」
- 卡片悬在眼前 1.6 米、与视线同高；转头看全卡片；**手柄摇杆**左右绕转观察（`xr-standard` 的 `axes[2]/axes[3]`）
- 每只眼睛独立投影/排序/绘制（`xrCameraFromView` 支持非对称视锥与主点偏移）
- 不支持的浏览器会提示原因；按系统 Home 键退出沉浸会话后回到网页

完整调研（PICO / Meta 硬件生态、SDK 选型、上架流程、路线图）见 [`docs/VR_PICO_META.md`](docs/VR_PICO_META.md)。要点：

- 近路：**WebXR + PWA**（Meta Horizon Store 支持 2D / 沉浸式 WebXR PWA；PICO 正式支持 Web App）
- 原生路线：PICO 用 **PICO Unity OpenXR SDK / PICO Spatial SDK**；Meta 用 **Meta XR SDK / OpenXR（Unity）**
- 头显里先用「快速」画质验证帧率（约 5 万高斯，双眼 10 万实例/帧）

## 视频里是怎么做到的？

抖音那条「凡人女性角色建模可行性分析，单张 4K 平面图 → 神经网络前馈秒出百万级 3D 高斯」的技术核心是 Apple 开源的 **SHARP**（[apple/ml-sharp](https://github.com/apple/ml-sharp)，ICLR 2026）：

- 给定**一张照片**，神经网络一次前馈，直接回归出上百万个 3D 高斯的参数（位置、协方差/尺度、旋转、不透明度、颜色球谐系数）；
- 输出标准 3DGS `.ply`，丢进任意 Gaussian Splatting 渲染器就能实时看视角变化；
- 另一张截图里的 [graphdeco-inria/gaussian-splatting](https://github.com/graphdeco-inria/gaussian-splatting) 是 3DGS 的**原始论文实现**——需要多视角照片 + COLMAP 训练，不是单图前馈。

本仓库做了两层，**默认路径不依赖 GPU / 服务器**：

| 引擎 | 原理 | 在哪跑 | 高斯量 | 效果 |
| --- | --- | --- | --- | --- |
| 浏览器深度（默认） | Depth Anything V2 Small 估计单目深度 → 每个采样点构建各向异性 3D 高斯 → 自写 WebGL2 3DGS 渲染器 | 浏览器（手机可用） | 快速≈5万 / 标准≈11万 / 精细≈20万 | 正视与中小角度转动（约 ±25°）有出框感 |
| SHARP 后端（可选） | 本机 HTTP 调用 `apple/ml-sharp` 一次前馈出百万级高斯，前端解析它的 `.ply` | 有 GPU（或耐心 CPU）的电脑 | 百万级 | 与视频里同款，细节与视角一致性最好 |

> 浏览器深度路径是「单目深度 + 高斯重建」的伪 3D；SHARP 才是视频里那条真正的单图前馈 3DGS 路线。单张图没有背面信息，转太大任何方案都会露馅。

## 功能

- 拖入 / 点击选择 / 粘贴图片（JPG · PNG · WebP），自动跑完整条链路
- 浏览器内深度估计（ONNX q8，27MB，Worker + WASM，首次加载后浏览器缓存）
- 每个采样点按深度梯度求表面法线，生成切于表面的盘状高斯（尺度、旋转四元数、协方差）
- 自写 WebGL2 3DGS 渲染器：EWA 协方差投影 `JΣJᵀ + 0.3I`、2×2 特征分解成各向异性 splat、每帧计数排序（远→近）、alpha 混合、超大 splat 钳制
- 交互：拖动旋转、滚轮/双指缩放、双击复位、自动摇摆
- **隔空手势**：摄像头 + Google MediaPipe Hand Landmarker（每手 21 点，最多 2 只手）—— 单手捏合拖动旋转、双手捏合开合缩放、张开五指保持 0.6s 切换自动旋转、握拳 0.6s 重置；视频只在本机，面板显示镜像预览 + 骨架
- 生成成功特效：粒子从四周聚拢成「卡片」→ 停留一瞬 → 化作星尘向上飘散（取照片颜色 + 暖金/淡紫/玫瑰/月白星尘）；右侧「生成特效」开关可随时关闭（默认开，存 `localStorage` 的 `splatcard.fx`）
- 导出：`.ply`（3DGS 标准格式，SuperSplat / gsplat 可读）、`.splat`（每点 32 字节）、PNG 截图
- 立体感滑杆（实时重建）、画质三档、引擎切换（自动探测 SHARP 后端）
- 深度模型加载失败时自动回退到「亮度 + 径向」轻量深度，页面仍可玩
- URL 参数：`?quality=fast|standard|fine`、`?engine=browser|sharp`、`?still=1`（关自动旋转）、`?fallback=1`（强制轻量深度）

真机实测（手机 Chrome）：示例图 512×384 → 4.9 万高斯，6.4 秒（含首次模型加载），108 fps；1024×768 画质 → 19.7 万高斯正常渲染。

## 快速开始

```bash
pnpm install
pnpm setup     # 下载深度模型（27MB）+ MediaPipe 手势运行时（bundle + wasm + 模型，约 22MB）到 public/models/
pnpm dev       # http://localhost:5173（http://localhost 才能用摄像头）
# 可选：本地后端（世界模型 mock / SHARP / 社区）
python3 server/sharp_server.py --mock      # 8787：/api/health /api/sharp /api/world
pnpm community                             # 8788：/community-api（--mock-auth 联调；正式去掉 --mock-auth 走 LAAP token 校验）
```

构建与预览：

```bash
pnpm build     # 产物在 dist/
pnpm preview
```

测试：

```bash
pnpm test      # vitest：30 个用例（高斯/排序/PLY/SPLAT + LAAP 身份 + XR 相机 + 手势分类 + 徽章存储）
pnpm e2e       # 无头 Chromium 端到端（需要先 pnpm exec playwright install chromium）
node scripts/ui-e2e.mjs  # mock 的 LAAP 登录 + IWER 模拟 Quest 进入/退出 VR
node scripts/gesture-e2e.mjs  # 假摄像头手势烟测（需先 pnpm build? 不需要，走 dev server）
```

`pnpm e2e` 用 SwiftShader 软件光栅化，高负载下 WebGL 可能丢上下文；以高斯数量、导出文件、控制台错误为准，画面效果请用真实 GPU 浏览器 / 手机确认（本项目已在真机 Chrome 上验证）。

## 可选的 SHARP 后端

需要本机有 `apple/ml-sharp`（模型 2.8GB，首次自动下载到 `~/.cache/torch/hub/checkpoints/`）。CPU 也能推理，NVIDIA GPU 最舒服。

```bash
git clone https://github.com/apple/ml-sharp.git third_party/ml-sharp
cd third_party/ml-sharp && pip install -r requirements.txt && pip install -e .
cd ../.. && python server/sharp_server.py --sharp-repo third_party/ml-sharp --device cuda --port 8787
pnpm dev
```

- 前端启动时探测 `/api/health`，成功后「引擎 → SHARP 后端」可用；Vite dev/preview 已把 `/api` 代理到 `http://127.0.0.1:8787`（可用 `SHARP_URL` 改地址）
- 不想装 SHARP、只想联调前端链路：`pnpm sharp:mock`（返回合成高斯 PLY）
- 后端只监听 `127.0.0.1`，只依赖 Python 标准库；上传限制 30MB，GPU 串行推理

## 数据流

```
图片 ──(默认) Web Worker: Depth Anything V2 Small (q8 ONNX, WASM) → 归一化深度图
     └─(可选) POST /api/sharp → apple/ml-sharp → 3DGS .ply → parsePly
                  ↓
        Gaussians { centers, cov(6), colors, opacity, scales, rotations }
                  ↓  (depth 引擎：buildFromDepth；SHARP：直接解析)
        SplatViewer (WebGL2)
          · RGBA32F 数据纹理（中心/协方差/颜色），避免每帧上传大数组
          · DepthSorter 计数排序（4096 桶，远→近）
          · 实例化四边形：顶点着色器做 EWA 投影、特征分解、3σ 扩张
          · 片元：exp(-0.5·|vLocal|²) × opacity，SRC_ALPHA 混合
```

## 目录

```
index.html            页面骨架
src/main.ts           UI 编排、上传/粘贴/拖放、导出、引擎切换
src/depth.worker.ts   浏览器端深度估计（AutoProcessor + AutoModelForDepthEstimation）
src/depth.ts          Worker 客户端
src/gaussian.ts       RGB-D → 高斯（法线、协方差、四元数）、深度归一化、兜底深度
src/sort.ts           4096 桶计数排序
src/viewer.ts         WebGL2 3DGS 渲染器（着色器 + 相机 + 交互）
src/ply.ts            SHARP / 标准 3DGS PLY 解析与归一化
src/export.ts         PLY / SPLAT 编码与下载
src/sharp.ts          SHARP 后端探测与调用
src/laap-auth.ts      LAAP 统一身份客户端（laap.cn /api/v1/auth）
src/gesture.ts        隔空手势：MediaPipe Hand Landmarker + 手势分类/状态机
src/pinchtake.ts      PinchDrop 玩法：捏起颜色粒子 / 生成成功聚合消散特效
src/ambient.ts        氛围粒子层（萤火/尘埃/雪花/樱瓣/星屑）
src/snowglobe.ts      记忆雪景球（玻璃球 + 雪花物理 + 摇一摇）
src/badges.ts         记忆徽章本地收藏册（localStorage）
src/music.ts          本地生成式配乐（WebAudio 合成 + AnalyserNode）
src/visualizer.ts     环形频谱视觉（48 根对数分箱）
src/lyrics.ts         本地 AI 歌词生成（按风格/标题确定性 8 行 + 时间轴）
src/shelf.ts          3D 歌单架（环形封面、拖拽旋转、点中心播放）
src/meshy.ts          Meshy 图生 3D：客户端 + GLB 解析 + 网格采样成高斯
src/demo.ts           程序生成的示例图「暮色山谷」
server/sharp_server.py  可选 SHARP 后端（标准库 http.server + sharp predict）
docs/VR_PICO_META.md  PICO / Meta 硬件生态与 SDK 集成调研
docs/GESTURE.md       隔空手势集成说明（PinchDrop 灵感 / MediaPipe / 手势映射）
docs/PLAYS.md         6 个新玩法说明（点云捏取 / 一图三时 / 活卡片 / 雪景球 / 徽章 / AR）
docs/V2.md            v2 说明（AI 生图、世界模型调研与接法、社区、多页架构）
docs/MINERADIO_ANALYSIS.md  Mineradio UI/动效/粒子分析与借鉴方式
docs/V5_STAGE.md      v5 Mineradio 舞台集成说明（iframe / 桥接协议 / 面板功能 / 许可）
docs/MESHY.md         v7 Meshy 图生 3D 集成 + 面板分组说明
scripts/fetch-model.mjs 下载深度模型（hf-mirror → huggingface.co）
scripts/fetch-mediapipe.mjs 下载 MediaPipe 手势 bundle/wasm/模型到 public/models/mediapipe
scripts/e2e.mjs       无头浏览器端到端（桌面 + 手机视口）
scripts/ui-e2e.mjs    UI 端到端：mock LAAP 登录，IWER 模拟 Quest 进入/退出 VR
scripts/gesture-e2e.mjs 假摄像头手势烟测（MediaPipe 加载 + 检测循环）
scripts/pinchtake-e2e.mjs 照片浮层 → 跳过 → 展开 3D 的 UI 烟测
scripts/bloom-e2e.mjs   生成成功粒子特效动画烟测
scripts/features-e2e.mjs  新玩法 UI 烟测（时间/氛围/雪景球/徽章/短片/AR 按钮）
scripts/v2-e2e.mjs     v2 端到端（AI 生图→3D、世界模型 mock、社区发布/点赞/评论/重播、多页路由、手机底栏）
scripts/stage-e2e.mjs  Mineradio 舞台集成烟测（iframe 加载、桥接面板、发图→3D 快照回传、退出）
tests/core.test.ts    核心单测（高斯/排序/PLY/SPLAT）
tests/laap-auth.test.ts  LAAP 登录/续期/恢复/退出
tests/xr.test.ts      WebXR 相机推导（非对称视锥、场景偏移）
tests/gesture.test.ts 手势分类（张开/捏合/握拳/指向）
tests/badges.test.ts  记忆徽章存储（收藏/上限/删除/损坏容错）
```

## 部署（GitHub Pages）

- `main` 分支是源码（不含 27MB 模型，clone 后跑 `pnpm setup`）；Pages 站点来自 `gh-pages` 分支的构建产物（含模型与 wasm，约 85MB）
- 本地重新部署：

```bash
pnpm setup && pnpm build          # 产物在 dist/
rm -rf /tmp/splat-pages && mkdir -p /tmp/splat-pages && cd /tmp/splat-pages
git init -b gh-pages && cp -r <repo>/dist/. . && touch .nojekyll
git add -A && git commit -m "deploy: SplatCard" && git remote add origin <repo-url> && git push -f origin gh-pages
gh api -X POST repos/<owner>/<repo>/pages --input - <<< '{"source":{"branch":"gh-pages","path":"/"}}'
```

- 也可以改用 GitHub Actions 自动部署（需要带 `workflow` 权限的 token 或网页端操作）：新建 `.github/workflows/deploy.yml`，步骤为 `pnpm install → pnpm setup → pnpm test → pnpm build → actions/upload-pages-artifact@v3 (path: dist) → actions/deploy-pages@v4`
- 换到别的主机：`pnpm setup && pnpm build` 后把 `dist/` 整个静态托管即可（所有路径相对）

### 绑定 LAAP 域名 `splat.laap.cn`

`laap.cn` 的 DNS 在 Cloudflare（官网由 Cloudflare Worker `laap-web` + Convex 提供，见 `laap--official` 的 `DEPLOY_RUNBOOK.md`）。本机没有 Cloudflare 凭据，需要两步（任一步都需要域名管理员）：

1. **DNS**：在 Cloudflare → laap.cn → DNS 新增记录
   `CNAME | splat | lorryjovens-hub.github.io | DNS only（灰云）`
   （走 Cloudflare 代理也可以，但需 SSL/TLS 为 Full；初次接入建议先灰云验证）
2. **GitHub Pages 自定义域**：把 `CNAME` 文件（内容 `splat.laap.cn`）放进 `gh-pages` 分支根目录（或 `dist/CNAME` 后重新部署），然后
   `gh api -X PUT repos/lorryjovens-hub/splat-card/pages -f cname=splat.laap.cn`
   GitHub 会校验 DNS 并签发证书（约几分钟）。

> 在 DNS 生效**之前不要**先设置 Pages 自定义域：GitHub 会让原来的 `github.io` 地址跳转到 `splat.laap.cn`，而域名又解析不到，站点会短暂打不开。
> 页面所有资源都是相对路径，切到自定义域后不需要改构建。
- 注意：构建产物里 transformers.js 的日志字符串带一个 32 位 gist hash，GitHub 推送保护会误报为 Mistral 密钥；`scripts/patch-build.mjs` 已在 `pnpm build` 尾部把它替换成普通文字（只影响一条日志文案）

## 许可与致谢

- 本仓库代码：MIT（见 `LICENSE`）
- LAAP 统一身份：按 `laap--official` 的 `convex/UNIFIED_IDENTITY_PROTOCOL.md` 接入 `laap.cn` 的身份服务，本仓库不持有任何账号/密钥
- [apple/ml-sharp](https://github.com/apple/ml-sharp)：Apple AMLR 许可，商用前请自查条款
- [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2)：Small 模型 Apache-2.0；本仓库使用 `onnx-community/depth-anything-v2-small` 的 q8 量化 ONNX 权重
- [graphdeco-inria/gaussian-splatting](https://github.com/graphdeco-inria/gaussian-splatting)：Inria 研究/非商用许可；本仓库**未使用**其代码，只兼容其 `.ply` 字段约定
- [transformers.js](https://github.com/huggingface/transformers.js) / [onnxruntime-web](https://github.com/microsoft/onnxruntime)：Apache-2.0

## 已知限制

- 浏览器深度是单目估计，遮挡边界（如人物与背景交界）可能出现毛毛的边缘；调低「立体感」可以缓解
- 移除了 COOP/COEP 头，ORT 用单线程 WASM（避免部分嵌入/无头环境 WebGL 失效）；真机上首次推理几秒，之后很快
- `.splat` 四元数按 `w,x,y,z` 写（与 antimatter15 查看器一致的存法）；若你的查看器期望别的顺序，请用 `.ply`
- 百万级高斯（SHARP）在浏览器里 JS 排序会拖慢帧率，桌面 GPU 可承受，手机建议用浏览器深度或降低画质
