# Mineradio 界面与粒子视觉分析（以及我们怎么用）

> 来源：下载研究 [2128cz/Mineradio](https://github.com/2128cz/Mineradio)（dev/lrss3）与原版 [XxHuberrr/Mineradio-paused](https://github.com/XxHuberrr/Mineradio-paused) / [官网](https://mineradio.cn)。Mineradio 是 Windows Electron 沉浸式音乐播放器（GPL-3.0，v2.2.0）。

## 1. 它是什么、怎么搭的

- **形态**：Electron 桌面应用，整页一个全屏「舞台」，UI 元素像 HUD 一样浮在 3D 场景之上：顶部细条、底部播放条、右侧可折叠面板（`#fx-panel`、`#playlist-panel`），中间是 Three.js 渲染的粒子世界与歌词舞台。
- **技术栈**（`public/index.html`、`package.json`）：Three.js r128、GSAP、music-tempo（节拍/频谱分析）、Google Fonts（`Inter`、`JetBrains Mono`、`Cinzel Decorative`、`Noto Sans SC`）。
- **代码组织**：`public/js/modules/` 按域拆分——`00-state`、`01-scene`（轨道自由相机 / 聚焦电影镜头）、`02-visual`（粒子、歌词星河、halo ring、galaxy blackhole、neon-fuji 等视觉预设）、`03-beat`、`04-shelf`（3D 歌单架）、`05-playback`、`06-lyrics`、`07-fx`、`08-account`、`10-shell`、`11-main-loop`。CSS 单文件 1.9 万行，全部靠 CSS 变量换肤。
- **视觉预设**：`18-halo-ring-preset.js`（3.8k 行，圆环频谱 + 放射光束 + 歌词沿环排布，自带 30fps 帧门与节拍前瞻 1.2s）、`19-galaxy-blackhole-preset.js`（3k 行，银河黑洞）、`21-neon-fuji-preset.js` 等；预设可保存/下载/分享。

## 2. UI 样式要点（我们能学的）

- **全屏舞台优先**：几乎不做卡片盒子堆叠，场景就是界面；控制项用**悬浮玻璃胶囊**（`backdrop-filter: blur(14px) saturate(1.18)`、`rgba(8,12,16,.56)`、细边 `rgba(255,255,255,.15)`、内高光 `inset 0 1px 0 rgba(255,255,255,.09)`）。
- **强调色变量化**：`--fc-accent` / `--fc-accent-rgb` 贯穿 hover、focus、选中态（边框、底色 13% 透明度、发光），整站换肤只需改变量。
- **克制的动效**：`transition: opacity .18s ease, transform .22s cubic-bezier(.16,1,.3,1)` —— 只动 `opacity/transform`，缓动统一用近「快出慢停」的弹性曲线；hover 是 `translateY(-1px)` 的微抬。
- **低噪声文字**：说明文字 11px、`rgba(235,244,250,.62)`、行高 1.55；标签用等宽字体（JetBrains Mono）做数值/状态，正文 Inter / Noto Sans SC。
- **浮层分层**：内容层、HUD 层（不拦截粒子交互——`UI_HIT_SELECTOR` 命中 UI 时粒子不响应）、弹窗层、桌面壁纸模式层，各有自己的 z-index 与显隐过渡。

## 3. 动效与粒子手法（源码级）

- **指针粒子**（`02-visual/00-pointer-cover-particles.js`，1188 行）：鼠标 NDC 射线打到粒子平面，换算成粒子本地坐标（限制在 ±8.5 内），hover 产生推挤/旋转；拖动阈值 6px；`isPointerOverUi()` 保证划过 UI 不触发。
- **音频驱动**：`music-tempo` 做节拍/能量分析；`03-beat` 模块产出 beat 时间表；视觉用 **前瞻调度**（`HALO_BEAT_LOOKAHEAD = 1.2s`、`HALO_TRAVEL_FAST = 0.55s` 让光束在节拍落地）避免闪烁。
- **性能策略**：粒子/光环层自己的帧门（HALO 30fps）；`'lighter'` 叠加代替双缓冲辉光；每层只做一次光栅化；`prefers-reduced-motion` 304 处过渡/模糊处理。
- **歌词舞台**：`03-lyrics-star-river.js`（星河歌词）、`13-lyrics-mesh-build.js`（歌词网格）、`14-stage-lyrics-rendering.js`——文字本身成为粒子几何体。

## 4. 许可与我们的做法

Mineradio 是 **GPL-3.0**。直接把它的代码并进我们的 MIT 项目会让整体必须改成 GPL-3.0 并附带完整源码义务，所以我们**不复制它的代码**，而是**借鉴设计语言并用 MIT 代码重新实现**：

- 重做 SplatCard 视觉：极光渐变背景 + 玻璃拟态（blur+saturate）侧栏/面板/胶囊、统一 `--fc-accent` 风格强调色、统一的 `cubic-bezier(.16,1,.3,1)` 动效、更细的字体层级（Inter/Noto Sans SC/JetBrains Mono 栈）、底部浮动工具坞（dock），保留全部功能与 ID。
- 新增 **AI 配乐 + 环形频谱视觉**（借鉴它的「频谱圆环 + 节拍脉冲 + 玻璃 HUD」思路）：
  - `src/music.ts`：纯 WebAudio 的本地生成式配乐（风格：静谧/梦境/史诗/雨夜，按提示词做确定性种子，可无限循环，无外部依赖/无需密钥；也支持后续接外部音乐 API）。
  - `src/visualizer.ts`：圆形频谱环（对数分箱 40Hz–12kHz 风格、平滑、节拍脉冲、闲置呼吸），粒子颜色与主题强调色一致，叠加在 3D 卡片之上、HUD 之下。
  - 粒子能量联动：萤火/雪花/樱瓣随音乐低频能量微微增强（`AmbientLayer.setView` 增加 energy 参数）。
  - 配乐随作品发布：社区帖子的 `meta.music` 记下风格与提示词，重播时按同一风格重新生成；作品卡片显示 ♫。
- 保留 Mineradio 的「预设换肤」理念：我们的「时间/氛围/配乐风格」就是可组合的视觉预设。
