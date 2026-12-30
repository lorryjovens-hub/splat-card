# v7：Meshy 图片转 3D（Image to 3D）集成 + 面板布局分组

来源文章：公众号「AI应用分享：用 Meshy 把 2D 图片一键变成 3D 模型」——Meshy 的 Image to 3D：上传 2D 图 → AI 推测立体形态 → 生成带贴图 3D 网格（GLB/OBJ/FBX/STL/3MF/USDZ）。提示：单图看不到背面，AI 会推测重建；Meshy5 有免费额度、Meshy6 导出收费。

## 集成方式（第四种引擎「Meshy 网格」）

- **后端代理**（`server/sharp_server.py`）：
  - `GET /api/meshy/health` → `{ok, meshy, mock, hasKey}`（启动后端且设 `MESHY_API_KEY` 或 `--mock` 时为 true）
  - `POST /api/meshy`（body=图片字节）→ 调 `https://api.meshy.ai/openapi/v2/image-to-3d` 创建任务、轮询到 `SUCCEEDED`、下载 GLB → 返回 `{ok, mock, taskId, glb(base64), formats}`；轮询超时 15 分钟；`--mock` 时返回内置立方体 GLB（含顶点色），无密钥也能跑通链路
- **前端**（`src/meshy.ts`）：`detectMeshy(baseUrl)`、`runMeshy(image, baseUrl)`、`meshToGaussians(glb, 18000)`——最小 GLB/GLTF 解析（POSITION / COLOR_0 / TEXCOORD_0 / indices / baseColor 贴图），按三角形面积权重随机采样 18000 个点，保留贴图颜色（或顶点色），归一化到卡片尺寸（最大边 0.9），生成等方高斯交给 `SplatViewer` 渲染
- **引擎 UI**：`#seg-engine` 新增「Meshy 网格」按钮（后端检测就绪后启用）；生成后 `#btn-glb` 可下载 `{name}.glb` 网格；`info-engine` 显示「Meshy 网格」/「Meshy 网格（mock）」
- 注意：Meshy 为收费/额度制第三方服务；本仓库不含任何密钥，`MESHY_API_KEY` 由你本机环境变量提供

## 面板布局优化

右侧面板（`.panel`）改为三组可折叠 `<details class="pg">`：
1. **素材与 AI 作画**：AI 作画、提示词、比例、上传区
2. **3D 生成（引擎）**：统计、立体感、画质、引擎（浏览器深度 / SHARP / 世界模型 / Meshy 网格）、GLB 下载
3. **视觉与氛围**：时间、氛围粒子、雪景球、徽章、生成特效

每组的 `summary` 带旋转箭头与玻璃分组卡片样式，手机上减少滚动长度。

## 验证

- 单测 `tests/meshy.test.ts`：mock GLB（立方体+顶点色）→ 采样 3000 高斯，坐标在 ±1 内、颜色 0..1、协方差/不透明度有效；非 GLB 报错。
- `v2-e2e` 新增步骤 `3b meshy engine`：切到 Meshy（mock 后端）→ `info-engine` 含 Meshy、`details.pg` 3 组、`#btn-glb` 显示、高斯数量更新。


## v7.1：Meshy 在静态线上站点也可用（设置页）

- 设置（`#/settings`）新增「Meshy 图生 3D」卡片：`#meshy-base`（自建后端地址，留空=同站 `/api`）、`#meshy-key`（Meshy API Key，保存到本机 `localStorage['splatcard.meshy']`）
- `detectMeshy` 探测顺序：同站代理 → 自定义后端 `/api/meshy/health` → 直连 Key；`runMeshy` 依次尝试代理、自定义后端，最后用 Key 在浏览器直连 `https://api.meshy.ai/openapi/v2/image-to-3d`（POST 创建 → 每 5s 轮询 → 下载 GLB）
- 工具栏也按功能分组（操作 / 视角 / 导出 / 沉浸交互），组间用细线分隔
