# v5：Mineradio 原生舞台集成

## 做法

- `public/mineradio/`：Mineradio（2128cz/Mineradio，GPL-3.0）`public/` 原样放入（HTML/CSS 1.9 万行、`js/index-loader.js` 按序加载 100+ 模块、Three.js r128、GSAP、music-tempo、视觉预设与 resources）—— 保留它完整的粒子/歌词舞台/3D 歌单架/视觉预设界面。
- 在它的 `index.html` 里只加了两行：`splatbridge.css` 与 `splatbridge.js`（桥接层，放在 index-loader 之前，不修改 Mineradio 自身逻辑）。
- SplatCard 新增「舞台」导航（`#/stage`）：`stage-overlay` 固定层 + `iframe(mineradio/index.html?sc=1)` + 右上角「退出舞台」；`showView('stage')` 时底层保留创作页可见，保证 3D 画布有尺寸可截图。

## 桥接协议（postMessage，同源）

| 方向 | 消息 | 说明 |
| --- | --- | --- |
| Mineradio → 主应用 | `{source:'splatcard', type:'splat-ready'}` | 舞台加载完成（load + 1.5s 各发一次） |
| Mineradio → 主应用 | `{source:'splatcard', type:'splat-image'|'splat-generate', image:dataURL, title, prompt?}` | 桥接面板上传/AI 作画/点「转成 3D 卡片」 |
| 主应用 → Mineradio | `{source:'splatcard-host', type:'splat-state', image, title}` | 主应用回传当前作品图 |
| 主应用 → Mineradio | `{source:'splatcard-host', type:'splat-3d', png:dataURL, title}` | 3D 快照（`viewer.captureBlob()`），舞台中央显示并设为背景 |

## 桥接面板功能（Mineradio 舞台左上角浮层）

- 提示词输入 + **AI 作画**（Pollinations 免费通道）
- **上传图片**
- **转成 3D 卡片** → 主应用生成 → 快照贴回舞台
- 收起按钮；Esc 隐藏 3D 卡片

## 验证

- `scripts/stage-e2e.mjs`：进入 `#/stage` → Mineradio iframe 加载（title=Mineradio、桥接面板存在、12 个 canvas）→ 模拟 `splat-generate` → 主应用生成并回传 `data:image/png` 快照到 `#splatbridge-3d.show` → 退出舞台正常。通过。
- 无头环境 Mineradio 自身 3D canvas 报 `Error creating WebGL context`（SwiftShader 限制），真机/桌面 GPU 需要再确认；另外 Mineradio 的在线搜歌/音源依赖它自己的服务器或 Electron 代理，纯网页里可能不可用，待真机确认；粒子视觉与歌词舞台本身是本地渲染。

## 许可

Mineradio 采用 GPL-3.0。本项目整体（含 `public/mineradio/` 与桥接层）按 GPL-3.0 发布，仓库内 `LICENSE` 为 GPL-3.0 全文，`public/mineradio/LICENSE`、`NOTICE.md` 保留原声明与来源；源码公开：https://github.com/lorryjovens-hub/splat-card
