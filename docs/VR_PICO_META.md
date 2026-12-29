# VR 观看：PICO / Meta 硬件生态与 SDK 集成调研

> 2026-12 调研 · 面向 SplatCard（单图 → 3D 高斯卡片）在 VR 头显里观看。
> 先说结论，再展开。

## 结论

1. **近期最省力的路径：WebXR，不用装任何 SDK。** 本站已经内置了 `immersive-vr` 会话（「进入 VR」按钮）。PICO 与 Meta Quest 的系统浏览器都支持 WebXR，打开 `https://splat.laap.cn`（或现在的 GitHub Pages 地址）→ 点「进入 VR」→ 卡片悬在眼前 1.6 米处，头显 6DoF 观看，手柄摇杆绕卡片转。迭代零打包、零审核等待。
2. **要上商店：把网页做成 PWA。** Meta Horizon Store 现在接受 **2D PWA 与沉浸式 WebXR PWA**（官方文档：PWA 需遵守与原生 App 相同的政策与 VRC 检查）；PICO 官方也正式支持 Web App（PICO 浏览器 / PICO Store 的 Web 应用形态）。PWA 打包一轮，两个商店都能投。
3. **再做原生壳：** 只有需要系统级能力（手部/眼动追踪、场景网格、透视混合、商店推荐位、离线大资源）时，才做原生：
   - **PICO**：PICO Unity Integration SDK（v3.3.0+ 起支持 Unity OpenXR 路线，改用 PICO Unity OpenXR SDK 文档，两套不能混用）或 PICO Native/OpenXR SDK。
   - **Meta**：Unity + OpenXR（Meta XR SDK / XR Plug-in Management）。
   - 原生版建议直接用 Unity/UE 渲染高斯（或内嵌本网页的渲染核心），而不是在 Android WebView 里等 WebXR——多数 WebView 不提供 WebXR 运行时。
4. **市场选择：** 国内用户 / 合规与内容生态优先 → **PICO 4 Ultra**（PICO OS 6、PICO Store 国内站）；海外与存量 → **Meta Quest 3 / 3S**（Quest Browser、Horizon Store）。两边 Web 路径是同一套代码，不用选边。

---

## 一、PICO 生态

### 硬件与系统
- 主力一体机：**PICO 4 Ultra**（国内主推，彩色双目透视、双 6DoF 手柄、手势追踪）。PICO 也在推进 **PICO OS 6 / Spatial Engine / Spatial Editor / Spatial SDK** 的空间应用路线（2026 年官方文档已上线）。
- 显示/刷新率、视场角等规格以官方产品页为准（不同批次/地区版本可能有差异），选型时按最新规格表核对。
- 浏览器：**PICO Browser**（基于 Chromium 的 XR 浏览器），支持 WebXR、Web App；PICO Store 里也能装 Wolvic 等第三方浏览器。

### 开发路径（按投入从低到高）
| 路径 | 适用 | 要点 |
| --- | --- | --- |
| **WebXR（本站默认）** | 快速验证、免安装分发 | `navigator.xr.requestSession('immersive-vr')`，WebGL2 逐眼渲染。PICO 官方有 WebXR 文档（developer.picoxr.com/document/web/）。 |
| **Web App / PWA** | 想进 PICO 商店但不想碰 Unity | 网页 + manifest + 离线缓存，作为 Web 应用上架；PICO 官方博客《PICO 正式支持 Web App 和 Web 开发者》描述了这套能力（WebXR Layers、App 形态）。 |
| **PICO Unity OpenXR SDK** | 原生一体机 App | Unity + XR Plug-in Management + PICO OpenXR provider；渲染、交互、环境感知、平台服务（账号/支付/好友/成就）。SDK 3.3.0 起支持 Unity OpenXR，需按 PICO 的 OpenXR 文档体系，不要和旧 Pxr_ 系列混用。 |
| **PICO Unity Integration SDK（旧路线，OS 5）** | 维护老项目 | PICO 文档站的 PC/一体机 SDK，提供 `PXR_` 系列 API。新项目不建议。 |
| **PICO Spatial / Spatial SDK** | 空间应用（PICO OS 6） | 面向 Spatial Engine 的空间容器/空间状态，属于更深的系统集成，当前阶段用不上。 |

### PICO 上架流程（原生）
1. 在 **PICO 开发者平台**（`developer-cn.picoxr.com`，国内）注册开发者、创建应用；
2. 本地用 PICO Unity SDK 构建 APK，真机或 **PICO Emulator** 验证；
3. 在控制台「我的应用 → 提交 → 分发渠道」上传版本（普通 XR 应用），填写包名、权限、素材；
4. 审核通过后在 PICO Store 分发（国内商店与海外商店是两套平台/账号体系，分别提交）。

### PICO 上的 WebXR 注意事项
- 只能通过 **HTTPS** 访问才允许进入 immersive 会话（localhost 例外）。
- PICO 4 Ultra 上 HTTP 模式不支持，必须 HTTPS（WebXR 规范同样要求安全上下文）。
- 建议在头显里用 **PICO Browser** 打开本站；第三方浏览器（如 Wolvic）也支持 WebXR，但手柄映射/性能需要逐个验证。

---

## 二、Meta 生态

### 硬件与系统
- **Quest 3 / Quest 3S**（Horizon OS），双 6DoF 手柄 + 手势追踪，彩色透视（Quest 3 更强）。
- 系统浏览器 **Meta Quest Browser** 支持三类内容：普通 2D 网站、屏幕内 3D 网站、**沉浸式 WebXR**。
- Meta 在 2026 年推出 **IWSDK**（Immersive Web SDK）与 **IWER**（Immersive Web Emulation Runtime，无需头显就能在桌面模拟 Quest 跑 WebXR）—— 后者正是本仓库 e2e 测试用来验证 VR 入口的工具。

### 开发路径
| 路径 | 适用 | 要点 |
| --- | --- | --- |
| **WebXR（本站默认）** | 快速验证、免安装 | Quest Browser 原生 WebXR；用 `navigator.xr.isSessionSupported` 做能力检测，不要用 UA 判断。 |
| **PWA（2D / 沉浸式 WebXR）** | 上 Horizon Store 又不想写原生 | 官方 PWA 文档：Horizon Store 已支持 2D PWA 与沉浸式 WebXR PWA（Hybrid 稍后）；PWA 要遵守同样的政策与 VRC。 |
| **Meta XR SDK + Unity** | 原生 Quest App | Unity 2022.3 LTS 左右版本 + XR Plug-in Management → OpenXR provider（或 Meta XR All-in-One SDK），Build & Run 到设备（需开启开发者模式 + adb）。 |
| **Unreal / 原生 OpenXR** | 高性能渲染 | UE 的 OpenXR 插件 / 原生 OpenXR，接入 Quest 的扩展（手部、透视、场景）。 |

### Meta 上架流程（PWA 路线，与本项目最匹配）
1. 把 `dist/` 做成 PWA（`manifest.webmanifest`、图标、Service Worker、`display: standalone`/全屏、HTTPS）；
2. 按 Horizon Store 的 **PWA 技术要求**自检（页面必须能在 Quest Browser 里打开、能进入 immersive 会话、支持返回/启动路径等）；
3. 在 Meta 开发者后台创建应用、提交 PWA URL 与素材、通过 VRC 与政策审核；
4. 原生路线则是 Unity/UE 构建 APK 上传 Horizon Store（App Lab/Horizon Store）。

---

## 三、SplatCard 已经做了什么（WebXR 实现细节）

`src/viewer.ts` 里新增：

- `SplatViewer.isVRSupported()`：`navigator.xr.isSessionSupported('immersive-vr')`（能力检测，不猜 UA）。
- `SplatViewer.enterVR()`：
  - `requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] })`
  - `gl.makeXRCompatible()` → `XRWebGLLayer` → `session.updateRenderState({ baseLayer })`
  - 参考空间用 `local`（起点在头显当前位置），卡片放在眼前 **1.6m**、与视线同高（`XR_SCENE_OFFSET`）
  - 暂停 2D 的 rAF 循环，改由 `session.requestAnimationFrame` 驱动；会话结束自动回到 2D
- **逐眼渲染**：`xrCameraFromView(view.transform.matrix, view.projectionMatrix, W, H)` 把 WebXR 的视图/投影矩阵转成本渲染器的相机参数（支持非对称视锥、主点偏移），每只眼睛独立排序、独立视口绘制。
- **手柄**：读取 `xr-standard` 手柄 `axes[2]/axes[3]` 摇杆，左右转 yaw、上下调 pitch，绕卡片观察。
- 进入/退出由页面上的「进入 VR」按钮控制；不支持的浏览器会给出明确提示。
- 单测：`tests/xr.test.ts` 验证投影矩阵 → 焦距/主点/基向量的推导（含非对称视锥、场景偏移）。
- 无头验证：`scripts/ui-e2e.mjs` 用 IWER 模拟 Quest 3，验证 `isSessionSupported` 与进入/退出会话。

### 在 PICO / Quest 上怎么试
1. 头显浏览器打开站点（HTTPS）→ 等示例卡片出来（或点「更换图片」选一张自己的图）；
2. 点底部 **「进入 VR」** → 进入沉浸会话，卡片悬在眼前；转头可看全卡片，手柄摇杆可绕转；
3. 按系统 Home 键退出沉浸会话会回到网页；
4. 性能建议：头显里先用「快速」画质（约 5 万高斯，双眼 10 万实例/帧）验证帧率，再往上调；20 万高斯双眼同屏是桌面 GPU 级别的工作量，移动 XR 芯片上大概率要降画质或做 LOD（后续工作）。

---

## 四、路线图（建议）

- **P0（已完成）**：WebXR 入口 + 逐眼投影 + 摇杆观察；LAAP 统一身份登录；LAAP 生态标识；隔空手势（MediaPipe Hand Landmarker，摄像头 21 点：捏合拖动 / 双手缩放 / 张开切换自动旋转 / 握拳复位）。
- **P1（1–2 周）**：
  - `splat.laap.cn` 上线（Cloudflare DNS CNAME → GitHub Pages，见 README「部署」）；
  - 隔空手势（摄像头 MediaPipe Hand Landmarker）已上线网页版（见 `docs/GESTURE.md`）；头显内改用 **WebXR hand-tracking**（`optionalFeatures: ['hand-tracking']` + `frame.getJointPose`，与手势动作共用 `onMove/onZoom/onToggleAuto/onReset` 回调）；
  - PWA：manifest、图标、Service Worker（离线打开外壳 + 缓存模型/wasm）、`display: standalone`；
  - 头显实测与自动画质（按设备/帧率切换高斯数量）；
  - VR 内的轻量 UI（退出、换图、画质），或在退出后回网页操作；
  - 可选：WebXR Layers（`quad`/`composition` 层）降低合成开销。
- **P2（商店）**：Meta Horizon Store PWA 提交（先 VRC 自检）；PICO Store Web App / PICO 开发者平台提交；隐私政策与 LAAP 账号说明。
- **P3（原生，按需）**：Unity + PICO OpenXR SDK / Meta XR SDK 的原生壳，原生渲染器（如 Unity/UE 的高斯泼溅插件），接入 LAAP 统一身份（`www.laap.cn/api/v1/auth`）与设备激活（`deviceIdentity.activateDevice`，一机一码 → 头显成为 LAAPer 的一具身体）。

---

## 五、选型建议

| 关注点 | PICO | Meta Quest |
| --- | --- | --- |
| 国内销售/合规 | 国内商店与开发者平台齐全（`developer-cn.picoxr.com`、PICO Store） | 国内直连与商店不便 |
| 海外存量 | 有但不是主流 | Quest Store 存量最大，PWA 商店支持明确 |
| WebXR 浏览器 | PICO Browser（Chromium XR） | Quest Browser（WebXR + PWA 商店） |
| 原生 SDK | PICO Unity/OpenXR SDK、Spatial SDK | Meta XR SDK、OpenXR、IWSDK/IWER |
| 我们的建议 | 国内先发用 PICO 头显实测；原生能力需求出现时再用 PICO OpenXR SDK | 海外/上架练手先做 PWA，通过后再考虑原生 |

**一句话**：先把 WebXR + PWA + LAAP 账号跑顺，再按市场决定原生壳投 PICO 还是 Meta。

---

## 参考资料

- PICO WebXR 概念：<https://developer.picoxr.com/document/web/introduce-webxr-standards/>
- PICO 正式支持 Web App 和 Web 开发者：<https://developer-cn.picoxr.com/blog/web/>
- PICO 开发者文档（Unity / PICO Unity Integration SDK / PICO Unity OpenXR SDK）：<https://developer-cn.picoxr.com/document/?platform=unity>
- PICO 上传版本（普通 XR 应用）：<https://developer-cn.picoxr.com/document/distribute/upload-a-build/>
- Meta Quest Browser 概览：<https://latest.developers.meta.com/vr/documentation/web/>
- Meta WebXR 概览：<https://trunkstable.developers.meta.com/horizon/llmstxt/documentation/web/webxr-overview.md>
- Meta PWA 总览：<https://prod.developers.meta.com/horizon/documentation/web/pwa-overview/>
- Meta PWA + WebXR 入门：<https://developers.meta.com/vr/documentation/web/pwa-webxr-gs/>
- Meta Unity 入门（Quest）：<https://alpha.developers.meta.com/horizon/documentation/unity/unity-tutorial-hello-vr/>
- IWER（Meta 的 WebXR 模拟运行时）：<https://github.com/meta-quest/immersive-web-emulation-runtime>
