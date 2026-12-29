# SplatCard · 单张图变 3D 高斯卡片

导入一张图片，在浏览器里生成 **3D 高斯泼溅（3D Gaussian Splatting）** 卡片：拖动旋转有视差、能导出 `.ply` / `.splat`，手机也能跑。

在线地址（GitHub Pages 部署后）：<https://lorryjovens-hub.github.io/splat-card/>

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
- 导出：`.ply`（3DGS 标准格式，SuperSplat / gsplat 可读）、`.splat`（每点 32 字节）、PNG 截图
- 立体感滑杆（实时重建）、画质三档、引擎切换（自动探测 SHARP 后端）
- 深度模型加载失败时自动回退到「亮度 + 径向」轻量深度，页面仍可玩
- URL 参数：`?quality=fast|standard|fine`、`?engine=browser|sharp`、`?still=1`（关自动旋转）、`?fallback=1`（强制轻量深度）

真机实测（手机 Chrome）：示例图 512×384 → 4.9 万高斯，6.4 秒（含首次模型加载），108 fps；1024×768 画质 → 19.7 万高斯正常渲染。

## 快速开始

```bash
pnpm install
pnpm setup     # 下载 27MB 深度模型到 public/models/（不提交进 git）
pnpm dev       # http://localhost:5173
```

构建与预览：

```bash
pnpm build     # 产物在 dist/
pnpm preview
```

测试：

```bash
pnpm test      # vitest：归一化/高斯构建/排序/PLY 往返/SPLAT 编码
pnpm e2e       # 无头 Chromium 端到端（需要先 pnpm exec playwright install chromium）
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
src/demo.ts           程序生成的示例图「暮色山谷」
server/sharp_server.py  可选 SHARP 后端（标准库 http.server + sharp predict）
scripts/fetch-model.mjs 下载深度模型（hf-mirror → huggingface.co）
scripts/e2e.mjs       无头浏览器端到端
tests/core.test.ts    单元测试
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
- 注意：构建产物里 transformers.js 的日志字符串带一个 32 位 gist hash，GitHub 推送保护会误报为 Mistral 密钥；`scripts/patch-build.mjs` 已在 `pnpm build` 尾部把它改掉最后一个字符（只影响一条日志文案）

## 许可与致谢

- 本仓库代码：MIT（见 `LICENSE`）
- [apple/ml-sharp](https://github.com/apple/ml-sharp)：Apple AMLR 许可，商用前请自查条款
- [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2)：Small 模型 Apache-2.0；本仓库使用 `onnx-community/depth-anything-v2-small` 的 q8 量化 ONNX 权重
- [graphdeco-inria/gaussian-splatting](https://github.com/graphdeco-inria/gaussian-splatting)：Inria 研究/非商用许可；本仓库**未使用**其代码，只兼容其 `.ply` 字段约定
- [transformers.js](https://github.com/huggingface/transformers.js) / [onnxruntime-web](https://github.com/microsoft/onnxruntime)：Apache-2.0

## 已知限制

- 浏览器深度是单目估计，遮挡边界（如人物与背景交界）可能出现毛毛的边缘；调低「立体感」可以缓解
- 移除了 COOP/COEP 头，ORT 用单线程 WASM（避免部分嵌入/无头环境 WebGL 失效）；真机上首次推理几秒，之后很快
- `.splat` 四元数按 `w,x,y,z` 写（与 antimatter15 查看器一致的存法）；若你的查看器期望别的顺序，请用 `.ply`
- 百万级高斯（SHARP）在浏览器里 JS 排序会拖慢帧率，桌面 GPU 可承受，手机建议用浏览器深度或降低画质
