# 隔空手势：MediaPipe Hand Landmarker 集成

> 2026-12 实现 · 摄像头隔空操作 SplatCard 的 3D 卡片。

## 灵感：PinchDrop

截图里的开源项目是 [xibihe/PinchDrop](https://github.com/xibihe/PinchDrop)（希彼赫，Apple Vision Pro 应用 + Mac 预览）：一张原始照片 + 一个**预先准备好的 3D 高斯场景**，在 Vision Pro 里"捏起照片里的颜色、张手展开场景"，本质是空间投送（AirDrop）玩法，需要 visionOS 26 SDK 与 Tesla/高斯模型素材；社区已有 PICO Space Pro 移植（PinchDrop_PSP，支持 SOG/PLY/SPLAT）和 Quest 版在开发。

我们把它搬到**纯网页**里：不需要 Vision Pro，也不依赖预烘焙的高斯模型——卡片本身由本站即时生成（Depth Anything V2 + WebGL2 3DGS 或 SHARP 后端），手势用摄像头 + Google MediaPipe 在浏览器里实时识别，手机/电脑都能玩；戴头显时则走 WebXR（见 `docs/VR_PICO_META.md`）。

## 用的模型

- **Google MediaPipe Hand Landmarker**（`@mediapipe/tasks-vision` 1.5.0 的浏览器运行时）：单帧输出**每只手 21 个关键点**（手腕、五指各关节、指尖），支持最多 2 只手、视频流模式 `detectForVideo`
- 资源全部**本地托管**在 `public/models/mediapipe/`（运行时由 `pnpm setup` 下载，不进 git）：
  - `vision_bundle.mjs`（168KB，MediaPipe Tasks Web 运行时，动态 import）
  - `wasm/vision_wasm_internal.js` + `wasm/vision_wasm_internal.wasm`（14MB，XNNPACK CPU 推理）
  - `hand_landmarker.task`（7.8MB，float16 手部关键点模型）
- **CPU 委托**：GPU 委托在软件渲染/纹理上限小的设备上会直接 abort wasm（且同页无法回退）；CPU 委托在手机上足以实时（每帧十几毫秒量级），无头测试也能跑通。

## 手势 → 操作

识别逻辑在 `src/gesture.ts`：
- `classifyHandPose(landmarks)` 是**纯函数**：用掌尺度（手腕→中指 MCP）归一化，算捏合比（拇指尖–食指尖距离 / 掌尺度）、伸出手指数、掌心/捏合点；
- `HandController`：`getUserMedia` → `HandLandmarker` → 每帧 `detectForVideo` → 状态机 → 回调；预览画布画镜像画面 + 骨架 + 状态文字。

| 手势 | 判定 | 动作 |
| --- | --- | --- |
| 单手捏合 + 移动 | 捏合比 < 0.42 | 拖动旋转卡片（`viewer.orbitBy`） |
| 双手都捏合、开合 | 两捏合点距离变化比例 | 缩放（分开 = 拉近，`viewer.zoomBy`） |
| 张开五指保持约 0.6s | 4 指伸展 | 切换自动旋转 |
| 握拳保持约 0.6s | 0 指伸展 | 重置视角（雪景球开启时同时摇一摇） |
| 张开手掌左右快划 | 单手掌心横移速度 > 1.6 屏宽/秒 | 切换 晨 / 午 / 夜 |
| 双手张开向中间合拢 | 两掌心距离 < 0.22 保持 260ms | 收成徽章（收藏册） |

- 坐标做了**自拍镜像**：手往右移，卡片跟着往右转（与屏幕方向一致）
- 阈值集中在 `src/gesture.ts`（`pinchRatio < 0.42`、伸展判定 `× 1.12`、`HOLD_MS = 600`），可按实际手感调
- 一次只处理优先级最高的动作：双手捏合缩放时不再触发单手拖动

## PinchDrop 玩法：照片 → 捏起颜色 → 张手展开

点 **「隔空手势」** 后默认走 PinchDrop 式的三步（`src/main.ts` 的状态机 `photo / collecting / collected / scene`，`src/pinchtake.ts` 粒子特效，`viewer.playUnfold()` 展开动画）：

1. **photo**：舞台显示当前照片（原图），旁边提示「捏一下照片，把颜色捏起来」；3D 画布暂时隐藏。
2. **捏合（pinch start）**：从照片上采样颜色的约 1500 个粒子从照片各处飞向捏合点并收拢（`pinch-fx` 画布，additive 混合 + 捏合点光晕），照片同步淡出、轻微模糊；状态变为 **collected**，提示「颜色已捏起 · 张开手掌展开 3D」。
3. **张开五指保持约 0.6s**：进入 **scene**——3D 画布淡入，同时渲染器从远处快速拉近（`playUnfold` 900ms，距离从 2.8× 收到 1×）并开启自动旋转，像"场景从手中展开"；之后回到常规手势（捏合拖动旋转、双手缩放、张开切自动旋转、握拳复位）。
4. 其他入口：照片浮层右上角 **「跳过 · 直接看 3D」** 直接展开场景；手势面板里的 **「重播：照片 → 3D」** 回到照片重来；关闭手势时若还在照片阶段会自动展开 3D。
5. 没有摄像头/不方便时也可以走这个面板的跳过按钮；之后换图（上传新照片）若手势仍开着，会自动回到照片阶段再捏一次。

> 说明：现在捏起的粒子来自**真实高斯点云**（`viewer.sampleGaussians`：按当前相机把高斯中心投影到屏幕并取该高斯的颜色），点云不可用时才退回照片取色。

## 生成成功的粒子聚合 / 消散特效（带开关）

生成完成时（非手势流程：`onImageReady`；PinchDrop 流程：展开瞬间 `revealScene(false)`）在 `pinch-fx` 画布上播一场浪漫粒子（`src/pinchtake.ts` 的 `bloom`，`main.ts` 的 `playSuccessFx`）：

- **聚合**（约 1.75s）：700–1500 个粒子从四周以弧线飞向舞台中央的圆角「卡片」区域，颜色取自照片（每粒 12% 概率混入暖金 `#ffd9a0` / 淡紫 `#c9b4ff` / 玫瑰 `#ffc2d1` / 月白 / 冰蓝星尘），additive 混合 + 中心暖光晕；聚拢后短暂停留并轻微闪烁
- **消散**（约 2.4s）：粒子向上飘、横向散开、边闪边淡出，部分带十字星芒，光晕退去
- 粒子用 32×32 的径向渐变 sprite 按颜色分桶缓存（不逐粒建渐变），手机也能跑；`bloom()` 返回 Promise，结束自动清屏
- **开关**：右侧控制面板「生成特效」按钮（`#btn-fx`，`粒子聚合消散 · 开 / 关`），默认开；状态存 `localStorage['splatcard.fx']`，关闭后立即清屏且不再播放
- 测试：`scripts/bloom-e2e.mjs`（空白页直接驱动 `bloom`，验证动画跑完并 resolve、画布尺寸正确）；`scripts/pinchtake-e2e.mjs` 验证开关切换与持久化

## 隐私与权限

- 摄像头**只在点「隔空手势」按钮时开启**，再点（或在面板关闭时）立即 `track.stop()` 并清空 `srcObject`；关闭后不残留任何视频
- 视频帧只在本机内存里喂给 MediaPipe，**不上传、不录制、不落盘**
- 需要 **HTTPS 或 localhost**（浏览器 `getUserMedia` 的硬性要求）；首次使用会弹摄像头权限
- 面板打开时显示镜像预览、骨架与当前手势 + 检测帧率（fps）

## 怎么试

1. 打开站点（HTTPS / localhost）→ 等示例卡片出来（或换一张自己的图）
2. 点底部 **「隔空手势」** → 允许摄像头 → 把手举到镜头前约 0.5–1 米
3. 捏合（拇指+食指像捏东西）并移动 → 卡片跟着转；两只手都捏住后拉开/合拢 → 缩放；五指张开保持半秒 → 自动旋转开关；握拳保持半秒 → 复位
4. 再点「关闭手势」恢复鼠标/触屏

## 测试

- `tests/gesture.test.ts`：合成 21 点手型 → `classifyHandPose` 判定（张开/捏合/握拳/指向）；验证骨架连线数
- `scripts/gesture-e2e.mjs`（`node scripts/gesture-e2e.mjs`）：Playwright 假摄像头（`--use-fake-device-for-media-stream`）直接驱动 `HandController`，验证 bundle/wasm/模型能加载、`detectForVideo` 循环回调状态（假视频里没有手 → hands=0）、`stop()` 释放
- 没有真手验证：真实手势判定精度/手感需要在有摄像头的设备上实测

## 已知限制与下一步

- 依赖光照与手部完整可见；遮挡、快速移动会丢帧；捏合阈值受手型大小影响（已用手掌尺度归一化，仍建议按场景微调）
- 双手缩放对两只手的追踪稳定性要求较高，必要时加 EMA 平滑（`smoothed = smoothed*0.7 + new*0.3`）
- VR 头显里**没有**摄像头给网页用（透视摄像头不给 WebXR 网页），所以头显内应走 **WebXR hand tracking**（`requestSession(..., { optionalFeatures: ['hand-tracking'] })` + `frame.getJointPose`）替代 MediaPipe；两者可以共用同一套动作回调（`onMove/onZoom/onToggleAuto/onReset`）
- 可扩展手势（后续）：胜利 ✌ → 导出 PNG；拇指+小指张开 → 切换 SHARP/浏览器引擎；"捏住并向外甩" → 导出/分享（PinchDrop 式"捏起-展开"）
- 模型/资源约 22MB，首次点按钮时加载（之后浏览器缓存 + 页面内复用 landmarker）；资源缺失时按钮会给出明确提示
