# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目定位

这是 EchoMusic（Electron + Vue 3 + Pinia 桌面音乐播放器）的一个 **插件子目录**：`plugins/folia-style`。仓库根在 `B:\git-workspace\EchoMusic`，本插件是根仓库跟踪的众多插件之一（`plugins/` 下与 `betterlyrics-engine`、`lyric-focus`、`Record-player` 等并列）。

插件的作用是替换宿主内置的歌词页——当宿主 `player.isLyricViewOpen` 变为 true 时，本插件挂载一个全屏覆盖层，在其中用 `<iframe>` 加载 `folia/bridge.html`（独立的可视化前端），通过 `postMessage` 与宿主双向通信。

歌词动画体系以 **folia-major（React 项目）歌词可视化模式的原生 JS 复刻**为主体，另有照片墙与波纹等外部/自研移植样式（当前共 **22 种模式**；背景系统含 7 种模式）。歌词数据不用原版的解析管线，而是沿用本插件现有获取方式：宿主 Pinia lyric store → `index.js` 归一化毫秒行 → postMessage → iframe 内适配为原版 Line 结构（秒）。

没有构建、没有测试、没有 lint 配置。所有 JS 都是运行时直接由宿主/浏览器执行的源码——修改后直接由 EchoMusic 加载即可，不需要打包。

## 目录结构（关键的部分）

```
manifest.json            # 插件元数据（id/version/capabilities/requires）
index.js                 # 宿主侧 ESM 模块，暴露 activate/deactivate
style.css                # 宿主侧样式（覆盖层容器 + 加载态）
TRANSPILE_GUIDE.md       # 模式转写规范（模式接口/frameState/工具库/React→原生对应规则）
INTEGRATION.md           # bridge.html 接入规范（历史文档，集成已完成，留作参考）
  folia/
  bridge.html            # iframe 内的完整前端（HTML + 内联主脚本）：
                         #   状态机 S、消息路由、模式/背景经注册表调度、主循环 tick、
                         #   设置菜单（已瘦身：播放控制/音量/队列 + 「歌词样式设置」入口）、FoliaBridge API
  css/base.css           # 基础样式（控制胶囊/设置菜单/队列面板；样式调节 UI 已迁至二级窗口）
  window/                # 歌词样式设置二级窗口（复刻 folia-major VisPlayground/StudioWindow）
    style-window.css       # 窗口外壳/舞台/样式架/设置列/控件套件样式（--fsw-* 主题变量）
    style-window.js        # 窗口主体：五页设置列（动画/背景/字体/字幕/全局）+ 开关窗 + 桥接回调
    thumb-sketches.js      # 样式架预生产的静态 SVG 简笔画（22 模式 + 随机），纯静态字符串，无实例/抓帧
    panel-kit.js           # 控件套件（行/滑条 draft-gate/开关/分段/网格选项/颜色/输入 + schema 渲染器）
    sample-stage.js        # 示例舞台：内置示例歌词 + 预览时钟（builtin）/ bridge 实时帧（live），模式实例管理
  runtime/               # 公共运行时（folia-major utils 的原生 JS 移植 + 自研动画引擎）
    color-mix.js           # 颜色混合/解析（colorWithAlpha/mixColors/parseColorChannels）
    grapheme-timing.js     # 字形级时间轴（splitLyricGraphemes/buildWordGraphemeTimings/buildLineGraphemeTimeline）
    word-segmentation.js   # Intl.Segmenter 词级分词
    render-hints.js        # 行渲染提示（normal/short/micro 三档，决定进出场与词揭示节奏）
    visualizer-runtime.js  # 行调度（activeLine/recentCompletedLine/upcomingLine/nextLines/preheat）
    sentence-layout.js     # 多行分句（标点/括号/西文块/CJK 空格分层切分，倾诉模式用）
    cjk-semantic-layout.js # CJK 语义布局单元 + 粘着标点（流光/云阶用）
    word-coloring.js       # 主题关键词上色（resolveWordColor/区间着色）
    oklab.js               # OKLab/OKLCH 转换与 sRGB 色域拟合（调谐关键字可读性求解用）
    anim.js                # framer-motion 等价引擎（spring 物理采样 + WAAPI 关键帧/补间）
    theme.js               # 封面取色主题链路（extractColors → 调色板分析 → 明暗五色主题 + 对比度求解）
    lyrics-data.js         # 行数据适配（宿主毫秒行 → 原版 Line 秒制 + renderHints 推导 + 行索引查找）
    frame-limiter.js       # 模式内限帧节拍器（波纹/米偌共用；节拍基准按整周期累加，见「帧循环与限帧」）
    tunings.js             # 样式参数数据层：22 模式 + 背景的 schema（键/label/范围/默认；可选 merge/normalize 跨字段钩子）+ 读写/归一化/持久化 + 外观 + 随机池
    subtitle-overlay.js    # 共享底部字幕（翻译/罗马音 + 下一句预览；读取 folia-appearance.subtitle 设置）
    registry.js            # 22 种模式注册表（id/label/文件清单/vendor 懒加载/旧 id 映射；switchMode 传 tuning，previewCreate 供预览舞台/场景表面第二实例用；smaa 为可选 vendor）
  modes/                 # 22 种模式；统一接口 create(tuning) → { id, mount, setTheme, setLines, setFontScale, [setTuning], tick(frameState), destroy }
    classic.js liuguang 已并入  # 流光（原版 classic，逐词弹性 + 双层发光，默认模式；tuning: wordSpacing）
    cadenza.js             # 心象（pretext 排版 + hero 强调 + 碰撞回避散落 + 指数平滑逐帧驱动；tuning: fontScale/widthRatio/motionAmount/glowIntensity 插件扩展）
    partita.js             # 云阶（分块 stagger + 引导线）
    tilt.js                # 倾诉（SentenceLayout 分句 + 斜体错落 + 逐字脉冲）
    fume.js                # 浮名（canvas 2D 文章布局 + 相机阅读）
    monet.js               # 莫奈（海报人像 + 歌词 rail + 频谱，原版 ~3400 行转写）
    sonnet/ + sonnet.js    # 商籁（Pixi WebGL 日系文字 PV，15 文件 ~10600 行；tuning 变化走重建）
    tempera/ + tempera.js  # 凝彩（Pixi 色块拼贴，14 文件 ~9400 行，复用 sonnet-core/sonnet-filters；运行时支持 setTuning 热更）
    lumiere/ + lumiere.js  # 绘光（Pixi 舞台灯光式歌词 PV，10 文件 ~9600 行，前置复用 sonnet-core 的纹理池工具；tuning 22 项可调，场景运行时 setTuning 热更）
    diorama/ + diorama.js  # 镜台（three.js 3D 歌词走廊，8 文件 ~5100 行；tuning 变化走重建）
    metaphor/ + metaphor.js # 隐喻（three.js 墨场/半调网点/砂纸颗粒，整首硬切分镜 + 19 种线稿；12 文件 ~4400 行；tuning 热更）
    claddagh.js            # 回环（椭圆环投影 + spring 自转）
    pendolo-core.js + pendolo.js  # 时计（表盘弧形歌词 + 机芯 canvas）
    cappella.js            # 群唱（聊天弹幕 + 表情/头像图；新消息生效）
    still.js               # 静止（低占用静态三行；无调参项）
    tune/ + tune.js        # 调谐（Pixi 网格着色器 + 位图字体像素歌词 + 像素小角色与桌宠小动作；18 文件 ~2600 行；自带 assets/tune/fusion-pixel-10px.fpx；tuning: character/scene/keywordColors 全程热更）
    wall/ + wall.js        # 照片墙（WebGPU only 卡片绘制 + CPU 命中检测 + 恒定 CSS 聚焦/悬停覆盖层；5 文件；tuning: quality/driftSpeed/cardScale/hoverLift 热更；依赖主程序队列 queue/queueIndex 与歌词）
    miro/ + miro.js        # 米偌（Canvas 2D 纸面波纹 + AnimCJK 中线逐笔手写与字体 source-in 墨形 + 可选轻量雪夜 WebGL2 街景飘雪；复用 nebbia-core/nebbia-glyphs；tuning 6 项热更）
  backgrounds/           # 7 种背景系统（与模式同构的注册表 + 实例接口）
    background-registry.js # 背景注册表（transparent/common/latent/monet/nomand/sora/url）
    transparent.js         # 透明背景：不绘制内容，scrim 透出宿主窗口毛玻璃/透明材质（参照主程序歌词页 rgba(0,0,0,0.55)）；支持 setOverlayOpacity 滑块覆盖值（透明面板「背景透明度」，仅作用本插件 scrim）
    paper-mount.js         # @paper-design/shaders core 适配层（uniforms 组装 + 图片预加载）
    common.js              # 底色 + 可选封面流体（blur 40px 交叉淡入）+ 几何音频响应 + 暗角
    latent.js              # MeshGradient + Dithering 双 shader + 音频响应
    monet-bg.js            # 封面 canvas 位图管线 + 分形噪声漂移
    nomand.js              # 5 种 Paper 图像滤镜（抖动/半调/镜头畸变/纸纹理/毛玻璃）
    sora.js                # twgl GLSL 星空粒子
    url.js                 # 网页 iframe 背景
  vendor/                # 预编译第三方库（从 CDN 下载 / esbuild 打包的 IIFE，按需懒加载）
    pixi.min.js            # PixiJS 8.20（window.PIXI）— 商籁/凝彩
    three.iife.js          # three 0.185（window.THREE）— 镜台/町景
    smaa.iife.js           # three 0.185 examples 的 SMAAPass（window.FoliaSmaa）— 町景抗锯齿；dev/build-smaa-vendor.mjs 生成
    pretext.iife.js        # @chenglou/pretext 0.0.8（window.Pretext）— 心象/浮名/莫奈/时计/群唱/回环/商籁/凝彩
    paper-shaders.iife.js  # @paper-design/shaders core（window.PaperShaders）— latent/nomand 背景
    twgl-full.min.js       # twgl.js 7（window.twgl）— 星野背景
  assets/                # 群唱模式表情/头像 PNG（cappella-emo/ cappella-avatar/）、调谐像素字体（tune/fusion-pixel-10px.fpx）与授权（licenses/tune/）
```

## 模式接口与 frameState（改模式前必读）

完整规范见 `TRANSPILE_GUIDE.md`。要点：

- 模式工厂签名 `create(tuning)`：`tuning` 为归一化后的样式参数对象（undefined 时用模式内置默认），由 `FoliaRegistry.switchMode`/`previewCreate` 从 `sharedState.tuning` 透传。模式内部按 `window.FoliaTunings.resolveModeTuning(modeId, config)` 归一化（schema 在 `runtime/tunings.js`），**必须声明为 createMode 作用域内的实例级变量**（预览舞台与主页面可能同时运行同一模式，模块级可变状态会互相污染）。
- 可选实例方法 `setTuning(partial)`：支持热更的模式实现它（classic/cadenza/partita/tilt/fume/monet 每帧/每行读取可安全热更；tempera/lumiere 转发给 Pixi 运行时；claddagh/pendolo/cappella 布局或消息构建时读取）。未实现的模式（sonnet/tempera 场景注入型/diorama/monet 构建期消费/still）由 bridge `applyModeTuning` 走销毁重建路径。
- 模式实例 `tick(frameState)` 每帧收到：`currentTime`（秒，含歌词矫正）、`dt`、`currentLineIndex`、`lines`（原版 Line 结构：`{startTime, endTime, words, fullText, translation, renderHints}`，秒制）、`theme`（五色 + animationIntensity）、`audioPower`（0~1）、`audioBands`（`{bass, lowMid, mid, vocal, treble}` 0~1；背景内部自行 ×255 还原原版值域）、`isPlaying`、`showText`、`songTitle/songArtist/songAlbum/coverUrl`。 另带主程序队列 `queue`（归一化曲目，含 title/artist/cover 等，照片墙样式用来铺照片卡片）与 `queueIndex`（当前曲目在队列中的下标）；预览/示例数据时桥接层会换成示例队列。纯音乐/无歌词阶段默认不调 `tick`，声明 `tickWithoutLyrics: true` 的模式（照片墙）会收到 `lines: []` 的帧继续驱动画面。
- 主循环行索引用 `FoliaLyricsData.findLatestActiveLineIndex`（renderEndTime 内视为活动行），与原版 `findLatestActiveLineIndex` 行为一致。
- 主题：切歌时 `FoliaTheme.buildThemeFromCover(coverUrl)` 异步取色生成；默认主题为原版"午夜墨染"（#09090b/#f4f4f5/#f4f4f5/#71717a）。
- 字体：模式内一律走 `window.foliaGetLyricFontFamily()`（bridge.html 由宿主 `echo-folia:appearance` 设置），判空回退 `theme.fontFamily || 'sans-serif'`；主歌词字重经 `window.foliaGetLyricFontWeight(fallback)`（样式设置窗口「字体」页全局覆盖，0=自动走模式内置字重；已接 classic/cadenza/partita/tilt/claddagh/miro，其余样式按自身设计字重渲染）。例外：调谐自带像素位图字体（`assets/tune/fusion-pixel-10px.fpx`，Fusion Pixel Font 子集，SIL OFL 1.1，授权在 `assets/licenses/tune/`），不读宿主歌词字体；字重取主题 `theme.fontWeight`（缺省 500）作为着色器笔画粗细。
- 字号缩放经 `setFontScale`（全部模式消费），值来自 `folia-appearance.fontScale`。

## 宿主 API（`ctx`）实际使用面

`index.js` 的 `activate(ctx)` 依赖以下宿主注入项，改动前先确认还在使用：

- `ctx.vue`：`defineComponent / h / ref / watch / onMounted / onBeforeUnmount`
- `ctx.ui.teleport(component, { id, className })`：挂载一个组件到宿主 DOM 顶层
- `ctx.router`：Vue Router 实例；`ctx.router.push({ name: 'artist-detail' | 'album-detail' })`
- `ctx.fs.getFileUrl(pluginRelativePath)`：把插件内文件转成 iframe 能加载的 URL
- `ctx.descriptor.directory`：本插件磁盘根，用于拼接 `folia/bridge.html`
- `ctx.manifest.version`
- `ctx.dispose(fn)`：注册卸载回调
- Stores：`ctx.stores.player / lyric / playlist / settings`（Pinia，`$subscribe` 可用）
- 便捷 facade：`ctx.player.{toggle,prev,next,seek,setVolume,setPlayMode,playTrack,playSong,playNext,toggleLyricView}`、`ctx.playlist.{remove,clear,activeQueue,getActiveQueue}`
- `ctx.audio.spectrum.subscribe({ fps, binCount, smoothing, scale, includeWaveform }, cb) → dispose`
- `ctx.input.touchpad.getStatus() / subscribe(handler, { onError }) → dispose`（capability: `nativeTouchpad`；Windows 精确式触控板原始触点，仅照片墙主模式激活时订阅，缺失时自动回退 wheel 平移）
- 全局 `window.electron.{platform, windowControl(action), miniPlayer.show()}`

宿主要求写在 `manifest.json` 的 `requires.echoMusicVersion` 与 `capabilities`（当前 `localFiles + audioSpectrum + nativeTouchpad`，宿主版本要求 `>=2.3.4-beta.3`）里；改动时同步更新。

## 双向消息协议（宿主 ↔ iframe）

所有消息带 `source` 字段区分方向；宿主发 `echo-folia-parent`，iframe 发 `echo-folia-child`。

宿主 → iframe（`index.js` 中 `postToFrame`）：
- `echo-folia:init`：iframe ready 后一次，携带 `pluginVersion / hostControls(含 nativeWindowControls/windowControlsInset) / windowBackground(窗口背景有效状态，含 keepOnBlur) / settings(动画模式+强度)`
- `echo-folia:host-controls`：宿主窗口能力变更（缩放/全屏等导致原生按钮预留宽度变化）时重推，iframe 据此重装右上角窗口控制按钮；宿主 >=2.3.2-beta.2 在 Windows/Linux 用原生 `titleBarOverlay` 按钮，插件据此不再自绘最小化/最大化/关闭，并把 mini+全屏 右移 `windowControlsInset` 避开原生按钮
- `echo-folia:window-background`：宿主窗口背景有效状态 `{ enabled, frosted, opacity, keepOnBlur, activeEnabled }`（读自 html class + `--app-background-opacity` + settings store 的 keepFrostedOnBlur/activeEnabled，由 init/设置变更/背景模式上报时推送），transparent 背景据此生成 scrim，透明面板据此同步三段开关与禁用态
- `echo-folia:snapshot`：完整状态（track / queue / playMode / isFavorited / coverBlur / climaxMarks / lyric.currentIndex 等），命令执行后与曲目/音量变化会强制重推
- `echo-folia:climax`：高潮标记（相对歌曲时长的比例 `[{start,end}]`，end 等于 start 表示单点；来自宿主 `stores.player.climaxMarks`，切歌后异步到位、变化时补推）。bridge 在底部进度条上标出最早一段的起止两个刻度（`#climax-start` / `#climax-end`，支持 end 时才画结束点）
- `echo-folia:lyrics`：归一化后的歌词行（毫秒；characters 逐字时间轴同为毫秒），带 dedupe key
- `echo-folia:position`：`{position_ms, duration_ms, is_playing, cause}`，5 秒心跳 + 事件驱动
- `echo-folia:spectrum`：`{bins, waveform, rms, peak, state, timePos}`；注意 S.bass/mid/treble 值域为 0~200（bins 均值/255*200），bridge 的 `normBand` 归一到 0~1 后才传给模式/背景
- `echo-folia:touchpad`：`TouchpadFrame` 原始触点帧（`{device, contacts:[{id,x,y,tip,confident}], scanTime?, widthMm?, heightMm?}`），仅照片墙主模式消费；抬手以 `tip:false` 标记，空数组只在宿主失焦/隐藏/停用补发
- `echo-folia:appearance`：歌词字体族变化时推送
- `echo-folia:wallpaper`：`{active, mode:'follow'|'lyric', clearBackground}` 壁纸状态推送（主窗口 active 恒 false）；首次快照经 `echo-folia:init` 的 `payload.wallpaper` 下发。壁纸「仅歌词」（clearBackground）时 bridge 挂 `html.folia-wallpaper-clear`、销毁背景实例并停喂背景/场景帧、只驱动主歌词模式；普通壁纸（active）挂 `html.folia-wallpaper-active` 隐藏所有控制按钮与底栏

iframe → 宿主（`bridge.html` 内 `parent.postMessage`）：
- `echo-folia:ready`：iframe 完成初始化
- `echo-folia:wallpaper-drawn`：壁纸窗口内首帧已驱动主模式渲染，宿主收到后才回 `echomusic:wallpaper-lyrics {available:true}` 接管歌词（避免提前卸载内置歌词造成空白）
- `echo-folia:wallpaper-support`：`{enabled}` 样式设置「全局」页「动态壁纸支持」开关变更通知，宿主写宿主窗口 localStorage `folia-wallpaperSupportEnabled`（默认 true），壁纸窗口 `index.js` 经 `storage` 事件实时挂载/卸载覆盖层并归还/声明歌词接管
- `echo-folia:background-mode`：每次 switchToBackground 后上报当前背景模式；宿主据此挂/摘 `body.folia-transparent-bg`（透明模式下 style.css 让出覆盖层背景、隐藏 `.main-layout`），并回推 `echo-folia:window-background`；宿主收到非 transparent 时结束毛玻璃临时接管
- `echo-folia:request-snapshot`：请求重推快照+歌词+位置
- `echo-folia:touchpad-need`：`{enabled}` 照片墙主模式激活/停用通知，宿主据此按需订阅/退订原生触控板（其他模式不读设备）
- `echo-folia:command`：受支持的 `command` 值在 `index.js` 的 `executeCommand` 里，包括
  `toggle-play/play/pause/prev/next/seek/volume/cycle-mode/set-mode/play-index/play-song/queue-play-next-song/queue-play-next-index/queue-remove-index/queue-clear/close/mini-player/window-control/open-artist/open-album/toggle-favorite/toggle-cover-blur/set-anim-mode/set-intensity/set-window-frosted-mode/set-window-transparency`

**歌词页专属透明度/毛玻璃临时接管**（`set-window-transparency` / `set-window-frosted-mode`）：透明背景面板的滑块与三段开关触发（off=关/foreground=仅前台/always=始终），宿主经 `settings.setWindowBackground` 直接改 settings store（渲染层 `persist.omit` 不落 localStorage；theme store 的偏好事实源不碰）。滑块值即主程序 transparency 语义；宿主未开窗口背景时接管会强制 `enabled: true`（否则窗口不透明、桌面无法透出），开毛玻璃与主程序设置页语义一致也带 `enabled: true`。首次接管时快照完整四字段 `{enabled, transparency, frosted, keepFrostedOnBlur}`，覆盖层卸载（onBeforeUnmount）/歌词页内切走透明背景时回写；唯一 IPC 通道（`window-background:set`）会写主进程设置文件，歌词页打开期间主进程文件含临时值属预期，主程序启动时 theme→settings 同步链路会自动纠正崩溃残留。iframe 侧在 init 后/切到透明背景时，若滑块有覆盖值而宿主未开窗口背景会自动发起接管（`ensureTransparentTakeover`）。

**改协议时两边都要改**：宿主 `index.js` + `folia/bridge.html`（搜 `echo-folia:` 就能找齐所有分支）。命令在宿主端通过 `commandQueue` 串行执行，命令完成后自动补发一次 snapshot + position。`set-anim-mode` 的 mode 值现在是原版模式 id（classic/cadenza/...），宿主只透传存储。

## iframe 内部架构（`folia/bridge.html`）

- 前半是模板 DOM：设置菜单（**已瘦身**：音乐/设置/播放列表三页；设置页仅保留「歌词样式设置」入口、播放模式/收藏大按钮、音量）、底部控制胶囊、`#folia-bg-host`（背景挂载，z1）、`#folia-mode-host`（模式挂载，z5）、`#win-controls` 窗口控制。
- 主脚本：状态机 `S`、歌词过滤（保留）、模式/背景注册表调度（`switchToMode/switchToBackground`，均携带保存的 tuning）、切歌钩子 `onSongMaybeChanged`（主题取色 + 每歌随机池抽取）、主循环 `tick`（进度条 + frameState 驱动模式 + 背景帧驱动 + 实时帧分发 `frameListeners`）、`applyModeTuning`（模式支持 setTuning 则热更，否则销毁重建）、字体工具（`foliaGetLyricFontWeight`）、外观应用（`applyFontScale/applyFontWeight/applyVisualizerOpacity`）。
- `window.FoliaBridge`：对样式设置窗口的桥接 API（状态快照 getState + 全部设置动作 setAnimMode/setIntensity/applyModeTuning/setBackgroundMode/applyBgTuning/setCoverBlur/透明接管/URL 背景增删选/字体三应用/歌词过滤/时间矫正/onFrame 实时帧订阅/setMainModePaused）。
- 窗口（`window/style-window.js`）暴露 `window.FoliaStyleWindow = { open, close, isOpen, onModeChange, onBackgroundChange, onCoverBlurChange, onTransparentStateChange, onLyricSettingsChange, onAppearanceChange }`；bridge 状态变化时调用对应回调刷新窗口控件。窗口打开时 `setMainModePaused(true)` 暂停主页面模式/背景 tick（GPU 让给预览舞台），关闭恢复。
- 时间轴：宿主 `position` 事件只在事件/心跳时发；iframe 用 `getLocalTimeMs()` 做本地外推，加上用户 `folia-timeOffset`（localStorage 存的歌词矫正秒数）得到 `effectiveLyricTimeMs()`——只影响歌词显示，绝不改真实播放进度。
- 设置存储（localStorage）：`folia-animMode`（模式 id，旧 id 自动经 `FoliaRegistry.resolveId` 映射）、`folia-intensity`（calm/normal/chaotic）、`folia-backgroundMode`（7 种背景）、`folia-randomModePerSong`（每歌随机开关）、`folia-randomPool`（随机池模式 id 数组，空 = 全部）、`folia-tuning-<modeId>`（22 种模式样式参数 JSON，schema 与归一化在 `runtime/tunings.js`）、`folia-bgtuning-<bgId>`（背景参数 JSON：common 的 opacity/暗角 + latent/monet/nomand 全套）、`folia-appearance`（字体 tab + 字幕 tab：fontScale/fontWeight/visualizerOpacity/subtitle{enabled,opacity,background,upcomingBlur,fontScale}）、`folia-timeOffset`、`folia-lyricFilterEnabled/folia-lyricFilterRegex`、`folia-coverBlur`、`folia-urlBackgrounds`（url 背景列表 JSON）、`folia-transparentOpacity`（透明背景滑块覆盖值 0~100）、`folia-transparentFrost`（毛玻璃三段持久选择 off/foreground/always，null=跟随宿主）、`folia-wallpaperSupportEnabled`（动态壁纸支持开关，默认 true；同时镜像写宿主窗口 localStorage 供壁纸窗口读取）。滑块与三段均为歌词页专属偏好：进入歌词页自动应用（接管宿主），退出歌词页由宿主回写快照还原，不写主程序持久设置；壁纸窗口内一律跳过窗口材质接管、设置回写与歌词网络请求。

壁纸窗口队列来源（照片墙等依赖 `queue` 的模式）：壁纸窗口不水合 `playlist` store，本地队列可能只有当前一首，因此 `index.js` 在壁纸模式用 `wallpaperQueue` 覆盖 `getQueueState()`——主窗口常驻经 `BroadcastChannel('folia-style-wallpaper-queue')` 监听激活队列签名广播归一化歌曲列表并应答 `request-queue`，壁纸窗口同时用只读 `window.electron.storage.getPlaybackSnapshot()`（激活队列原生全量水合，缺漏再调 `getPlaybackQueue`）做首次/兜底读取，队列更新后重推 `echo-folia:snapshot`。

壁纸帧率契约由 `bridge.html` 内直接处理：监听 `window` `message` 中 `channel==='echomusic:wallpaper-frame'`，包装 `window.requestAnimationFrame/cancelAnimationFrame` 按 `fps` 节流、`frozen` 停排帧并给根节点挂 `folia-wallpaper-frozen` 停 CSS 动画，每次收到设定即 `parent.postMessage({channel:'echomusic:wallpaper-frame-ack'})` 回执宿主 `pluginFrameGate`。未收到契约消息前保持原生 rAF 不变。

### 帧循环与限帧

- **原生 rAF 停摆看门狗**（`bridge.html` 的 `requestAnimationFrame` 包装，非壁纸帧控路径）：正常情况直通原生 rAF，不挂任何逐帧定时器，渲染对齐 vsync。有回调在等、而原生帧持续沉默时才判定停摆，改由定时器按最近测得的原生帧间隔排帧；原生帧一回来立即退出。进入与退出各打一条 `[Folia]` 控制台日志。阈值两档：运行中 `RAF_STALL_MS`（2500ms）；页面加载后一帧都没来过时 `RAF_FIRST_FRAME_STALL_MS`（300ms），避免刚打开歌词页就僵住两秒多。超时后隔 `RAF_STALL_CONFIRM_MS`（60ms）再确认一次才接管，防止主线程长任务刚结束时定时器抢在原生帧前面造成误判。
- **实测依据**（Electron 43.7.6 开发实例，75Hz 屏，探针借同源空白子框架取未包装的原生 rAF）。`bridge.html` 是跨进程子框架，下列所有状态里主页面与本页的 `document.hidden` 都是 `false`，所以它不能当判据：
  - 窗口露出：主页面与本页原生 rAF 都是 75 次/秒。先露出、再被其他窗口盖住，本页仍是 75。
  - 窗口最小化（文档此前在正常出帧）：两边都降到约 1 次/秒，`document.timeline` 照常走。这是合法降频，运行中阈值因此必须明显大于 1 秒；看门狗在这个状态不接管，渲染循环跟着降到 1 次/秒。
  - 窗口最小化期间才加载的文档：本页原生 rAF 为 0、`document.timeline` 增量为 0（主页面仍是 1 次/秒）。
  - 最小化后不激活地还原到其他窗口背后：主页面 75，本页原生 rAF 为 0、时间轴不走。
  - 之后窗口露出：本页自行恢复，但有延迟，测到过不足 1 秒，也测到过 4 秒以上。这段时间窗口可见而画面不动。
- **没有验证的部分**：主页面在这些状态下为什么照常出帧而子框架不出，没有通过改宿主代码确认。宿主 `src/main/windowBackgroundThrottling.ts` 对已显示的窗口关闭后台节流，是最可能的差异来源，但只是推测。用户最初报的「刚进歌词页不高亮」是否就是上面「露出后恢复延迟」那一种，也没有在不借助调试端口的真实操作里复现过。
- **代价**：停摆状态下看门狗以定时器排帧（实测约 35~50 次/秒），窗口没露出时这些帧没人看。旧实现（每次 rAF 都挂 18ms 定时器抢跑）在同样状态下也是如此，另外还会在最小化的合法降频状态下以约 33 次/秒空转，并在刷新率 ≤55Hz 的屏幕上让定时器每帧抢先、渲染不再对齐 vsync——不要改回去。要彻底不空转，需要宿主把窗口真实可见性告诉插件，插件自己判断不出来。
- **看门狗只救 rAF 驱动的逻辑**：停摆期间 `document.timeline` 同样冻结，依赖 WAAPI（`Anim.animateProps` / `el.animate`）或 CSS 动画的模式仍然不动，原生帧恢复后才继续。流光（classic）已改为 tick 内纯 JS 插值，其余模式未改。排查同类现象先在 iframe 里量原生 rAF 次数与 `document.timeline.currentTime` 增量，并核对窗口的真实状态（最小化、被盖住、刚还原）；用 `WindowFromPoint` 判断遮挡时注意置顶的透明覆盖窗口会干扰结果。
- **`cancelAnimationFrame` 按所在的表分流**，不按 id 数值大小：原生 id 逐次递增，长时间播放后会越过自定义 id 起点（一百万）。
- **模式内限帧**（`runtime/frame-limiter.js`，`FoliaFrameLimiter.create()` → `shouldRender(fps, force)` / `elapsedSec` / `reset()`）：波纹与米偌在各自 `tick` 内调用。放在模式内而不是 bridge 主循环，是因为模式实例同时被主循环、样式窗口预览舞台（`window/sample-stage.js`）和场景表面（`scenes/engine/scene-host.js`）驱动，只有实例内部节流三处口径才一致。节拍基准按整周期累加（落后不足两拍 `+= interval`，否则对齐当前时刻不追帧），刷新率不是目标帧率整数倍时长期平均帧率仍等于标称值；直接把基准设为当前时刻会丢余数（144Hz 限 60 实际只有 48）。新增需要限帧的模式照此接：schema 加 `frameRate` 分段项，`tick` 里 `fps > 0` 时调 `shouldRender`，`setTuning` 改档位时 `reset()`。
- 背景切换幂等（同 id 重复调用返回现有实例）；config 由 `buildBackgroundConfig(mode)` 组装（common 的 `useCoverColorBg` 跟随 `folia-coverBlur`，opacity/暗角来自 `folia-bgtuning-common`；latent/monet/nomand 整包来自 tuning；transparent/url 维持原专用通道）。背景参数变更经 `applyBgTuning` 销毁重建实例。

新增模式的路径：按 `TRANSPILE_GUIDE.md` 写 `modes/xxx.js`（工厂 `window.FoliaModeXxx.create(tuning)`，tuning 接线见模式接口一节）→ `runtime/registry.js` 注册（大体量模式用模块数组）→ `runtime/tunings.js` 加 schema（无可调参数则不加，窗口显示"这个样式没有参数"）。样式架与设置列由 schema 驱动，无需改窗口代码；新增模式还需在 `window/thumb-sketches.js` 的 `SKETCH_BODIES` 补一张对应简笔画（缺省回退 classic 简笔画）。vendor 依赖（pixi/three/pretext）由注册表在加载模式前自动懒加载。

### 波纹（ripple）约定

- `ripple`（order 145，`modes/ripple.js` + `modes/ripple/`）移植 QQ 音乐「动感波纹」WebGPU/WGSL 皮肤：自带不透明波纹底图（覆盖 `#folia-bg-host`），字体族/字重取 `foliaGetLyricFontFamily()` / `foliaGetLyricFontWeight(900)`（不打包源 TTF），音频频谱取主程序 `ctx.audio.spectrum`，配色默认 `palette:'theme'`（面板 label「主程序强调色」）取主程序 `themeStore.accentColor`（宿主 `index.js` 经 `init` / `echo-folia:appearance` 下发，`bridge.html` 暴露 `window.foliaGetHostAccentColor()`，按源 `tripleFromAccent` HSV 公式派生，灰阶低饱和回退星黛紫，另含原版 5 套预设；不取 Folia 主题点缀色 `accentHue`）。
- WGSL 与材质由 `dev/build-ripple-shaders.mjs` 从源 `index.html` 脚本提取生成 `modes/ripple/ripple-shaders.js`（产物入库、带源 SHA-256 校验与 vm 逐字符自校验，勿手改）；无第三方 vendor。**背景 simplex 断层修正**：源 `.cso` 反编译内联的两段 simplex 噪声在三角晶格边界有 hash/精度失真（画面呈多边形直线色彩断层），构建脚本 `patchBackgroundWgsl` 用同输入、同量纲的连续标准 Ashima `snoiseRipple` 替换两块（块1输出 `r0.z = snoise(r4.zw)*0.5+0.5`，块2输出 `r0.y = snoise(v2*20)/130`，经活跃性分析两块后段分别只读 `r0.z` / `r0.y`），其余 6 个文字着色器保持源原文不变。
- `index.js` 频谱 payload 除 `bins/rms/peak/state/timePos` 外透传 `minFrequency/maxFrequency/timestamp`；主窗口与壁纸窗口统一在 `isPlaying` / `seekTimestamp` 变化时立即推 `snapshot/position`（不等 5 秒心跳）。`bridge.html` 缓存 `spectrumFeed` 并在所有 `frameState`（含 `emptyFrameState`、`frameListeners`、场景 `sceneBuildFrameState`）透传 `audioSpectrum`（复用对象，模式须 tick 内现读；`previewData` 时为 `null`）、`playbackTime`（未加歌词矫正的真实播放秒数）、`seekSeq`、`isPreview`。
- 波纹实时音频律动（`modes/ripple/ripple-wave.js` 的 `createBeatDetector` + `createWaveBackground` live 分支）：① 事件 `t` 用逐帧外推的 `playbackMs`（不能用 `spec.timePos`——原生 `time-update` 每 250ms 才更新一次，会量化节拍时间）；**冷却与断流判定用频谱帧到达时刻 `spec.receivedAt`（单调时钟），不用播放时间**——宿主每 5 秒的位置心跳会把本地外推时间重新对时，实测单次可回跳三百多毫秒，拿播放时间算冷却会吞掉之后半秒的鼓点。同理 `ripple.js` 把跳变分两档：`seeked`（回退 >50ms 等）只重定位模拟游标，`hardSeek`（`seekSeq` / 曲目键变化，或回退 >450ms / 前跳 >900ms 兜底）才 `detector.reset()`。② 双频段正通量检测：底鼓 45~170Hz 与军鼓/中高频 170~1300Hz 各自独立自适应门槛（过去约 2s `mean+k×std+floor`，零前瞻帧立即触发），频段均值按对数 bin 的线性频率重叠宽度积分；底鼓给高亮慢扩圆环、军鼓给中亮快扩圆环并拉开 `i/s` 动态范围；灵敏度 0.5~2 映射门槛缩放，最小间隔（底鼓 190ms / 中高频 170ms / 全局 100ms）；帧到达间隔 >500ms 或播放时间倒退 >450ms 自动重播种。③ 不要改回原版针对 Web Audio `-100~-30dB` 字节频谱调出的 `smooth*1.16+0.04` 绝对能量阈值（在宿主 `-74~-6dB` 对数 bins 上几乎永不触发）。④ **live 与 sim 共用源原版的推进/消失机制，唯一区别是新圆环只在检测到节拍时产生**（不做任何按音频能量的连续调制，勿加回变速时钟、光斑呼吸、圆环亮度衰减；也不要让画面在无节拍时静止）：波纹时钟两种模式都按墙钟匀速推进，底波始终流动；`triggerLiveEvent` 与源节拍触发写法一致（轮转槽位，`amp=i*0.7+0.3`、`speed=s`、`acc=0`），之后每帧 `acc += 2*speed`、`amp` 不衰减，圆环带着原有强度向外走，走出波源包络（半径 0.8 屏高）自然不可见；曲线目标按最近一次节拍的年龄给出——1200ms 内取 `i*0.7+0.3` / `s*0.7+0.3` 且 `leftCircleR=0.27`，之后回到基线 0.3 并在 1200~1800ms 把 `leftCircleR` 线性收回 0.15。WGSL 中 `curveI` 按 `clamp(curveI*5+0.2, 0.2, 0.6)` 映射，输入 ≥0.08 即饱和，所以两种模式下左缘底波幅实际恒为上限。⑤ `wave.update` 在 `dtSec=0`（暂停）时沿用上一帧的模式与曲线输出、不推进任何状态，调用方此时传入的 `mode` 不起作用。⑥ **`audioDrive` 开启就只由音频驱动，任何情况下都不回退模拟律动**（样式预览、poster、频谱中断、无频谱来源都一样，勿加回兜底）：`ripple.js` 此时恒走 live，频谱帧超过 350ms 未更新或为空只是不喂检测器，底波照常流动但不产生新圆环；模拟律动（sim，固定 108 BPM 演示事件）仅在 `audioDrive` 关闭时使用。
- 波纹帧率限制（`tunings.js` ripple「渲染」组 `frameRate`：30 / 45 / 60 / 120 / 0，默认 0=无限制，label「无限制」）：只作用于 `modes/ripple.js` 的 `tick` 节流（共用 `FoliaFrameLimiter`，见「帧循环与限帧」；未产出首帧前不节流），跳过帧只更新 `lastFrameSnapshot` 不推进波形与 GPU；实际执行帧以距上次实际渲染的真实墙钟间隔（上限 0.1s）作 `dtOverride` 传入 `stepFrame` 保证扩散速度不变慢。`setTuning` 改 `frameRate` 时重置节拍器立即生效，渲染器就绪后的首帧强制渲染不受限。
- 波纹 GPU 性能与合成契约（真机 180Hz 屏 + 宿主 `transparent/layered` 毛玻璃窗口实测）：① 背景 pass（`AudioVisualizerEffect`）是重片元计算，原全分辨率单 draw 占约 12~13% GPU；现由 `ripple-gpu.js` 先画到 `BG_RENDER_SCALE=0.5` 的半分辨率离屏纹理，再用内联 `BG_BLIT_WGSL` 上采样管线（`getBlitPipeline` 按 device WeakMap 缓存、复用 `shared.bgl`/`pipelineLayout`）贴到主画布，文字层仍在主画布原分辨率叠加，画质不变（`ripple-shaders.js` 产物未改）。② `base.css` 中 `#settings-menu` / `#queue-panel` 非 `.open` 时必须 `visibility: hidden`（配 `visibility` 延迟过渡保留淡出/滑出动画）——仅靠 `opacity:0` 或 `translateX(100%)` 移出屏幕仍会让 `backdrop-filter` 参与合成。③ `.ctrl-progress-fill` 不加 `width` transition：在带 `backdrop-filter` 的控制胶囊内，`width` 过渡会在 180Hz 下每帧触发 layout/paint 并周期性打断毛玻璃离屏模糊缓存，形成“过山车”式 GPU 脉冲；现保持每 0.05% 阈值直接写 width（单步约 0.1px 无感）。④ 剩余底噪中约 14% 是每次 `context.getCurrentTexture()` 呈现的交换链/宿主透明窗口合成固有开销，与绘制频率成正比，非泄漏。
- 通用 GPU 模式钩子：根节点 `data-gpu-state` 取 `initializing/ready/unsupported/lost`。样式架缩略图已改为静态简笔画，不再离屏冻结实例；原先为冻结取帧准备的实例方法 `hasRenderedFrame()` / `renderForFreeze()` 已随之删除（波纹内部仍保留同名局部函数判断首帧）。

### 米偌（miro）移植约定

- `miro`（`order: 27.5`，紧跟雾笺 27 与上游相对顺序一致；`modes/miro.js` + `modes/miro/` 下 `miro-core`/`miro-strokes`/`miro-snow`/`miro-snow-glsl`），移植自 folia-major `src/components/visualizer/miro/`。纯原生 Canvas 2D + 雪夜 WebGL2，无第三方 vendor；`file` 前置包含 `modes/nebbia/nebbia-core.js`（`resolveNebbiaPalette`）与 `nebbia-glyphs.js`（AnimCJK 中线/字形缓存），由注册表懒加载并按路径去重，**不需要**在 `bridge.html` 加 script 标签。
- **手写笔画源（授权硬约束）**：上游米偌用 WebGPU 模型（`services/fontStrokes`）从字体光栅推理笔画轮廓，权重 `strokes-full6/own2` 为 **CC BY-NC-ND 4.0 且仅限 Folia 官方分发**，严禁移植到插件或依赖宿主私有 IPC。插件改用已随附的 AnimCJK `assets/nebbia-strokes.json`（APL，授权在 `licenses/nebbia-strokes/`），笔画遮罩改为「中线圆头笔刷 `setLineDash`」而不再依赖上游 `outlines`/`brush[k]`，随后用当前字体 `fillText` 以 `source-in` 取墨——因此笔锋/粗细跟随主程序歌词字体本身。仅 `isModelChar`（基本区汉字/假名/ー/々）手写，拉丁/标点按上游走线性淡入。笔顺数据 `loadNebbiaStrokes()` resolve 前只画淡入、**不调用冻结判定**，避免首行字被冻结成永久普通字。
- **行时间与驻留口径**：插件 `lyrics-data.js` 未标 `estimatedWordTiming` 且把 `endTime` 拉成下一行起点；`miro-core.normalizeMiroLines` 在模式内部补回（真实 `characters` 用末字 `endTime`，纯 LRC 用 `estimateLrcLineEndTime` 阅读时长封顶 + `estimatedWordTiming`）作为演唱结束时间供书写节奏用，不改全局适配层。行选择用 `FoliaLyricPhase.computeLyricPhase`（前奏 -1，其余取已开始的最后一行），不直接用 bridge 的 `currentLineIndex`。**页面退场按用户要求覆盖上游规则**：`miroPage.end` 取下一行 `startTime`（尾句取 `Infinity` 驻留到换曲/回退）——笔画写完后整句留在纸面，退场淡出在 `[next-exit, next]` 内完成并于 `next` 归零，与下一行入场不叠字；`miroTiming` 的书写结束 `finish` 仍按演唱 `line.endTime` 封顶，不把笔画拉长到驻留期。不要改回上游「间奏/唱完即消隐」。
- **尺寸/能量/透明度映射**：`audioPower` 按插件 `0~1` 传给 `drawMiroPaper` 的 `powerMax=1`；`setFontScale` 保存实例字号缩放（bridge frameState 不带 `lyricsFontScale`）；题注字号/开关读 `FoliaTunings.getAppearance().subtitle`（localStorage 读取统一 200ms 节流，勿每帧调 `getState()/getAppearance()/FoliaDualTheme.getState()`）。`tuning.transparent` 透出下方所选背景；主页面 `backgroundMode==='transparent'`（桌面透明）与壁纸「仅歌词」（根类 `folia-wallpaper-clear`）对应上游 `desktop`：隐藏纸面且强制不启用雪夜；缩略图（`config.previewMode`）恒画纸面。题注直接画在主行下方，主宿主（`#folia-mode-host`）下只调 `FoliaSubtitleOverlay.hide()`（不调全局 `destroy()`），非主宿主不动共享字幕。
- **雪夜着色器独立**：插件 `modes/nebbia/nebbia-glsl.js` 是旧版，缺 `uSnowNight/uSnowLight/snowGround/snowman` 分支；米偌用 `modes/miro/miro-snow-glsl.js`（由 `dev/build-miro-snow-glsl.mjs <folia-major 根目录> [上游 commit]` 提取拼装生成、产物入库勿手改；源目录必须显式给出，脚本不带默认路径；产物头部记输入 SHA-256 与上游修订——源目录是 git 仓库时自动取 HEAD，否则用第二个参数或 `FOLIA_MAJOR_COMMIT` 传入，都没有就只记 package.json 版本号。当前入库产物来自不带 .git 的 0.8.6 源码包，commit 未记录），不改动雾笺共享 GLSL。`NebbiaSnowFall` 精简内联在 `miro-snow.js`（避免拖入 `nebbia-snow.js` 顶层依赖链）；雪花用 2D 白圆点绘制；WebGL2 不可用时降级为 `#172236` 底色 + 渐变遮罩 + 飘雪（状态标记用 `data-snow-state`，不占用通用的 `data-gpu-state`）。上游为预览冻结取帧准备的 `preserveDrawingBuffer: true`、`ARRIVING_MARK` 与就绪判定在插件里没有消费方，已删除，移植新版时不要带回。
- **帧率限制**：`tunings.js` miro「渲染」组 `frameRate`（30 / 45 / 60 / 120 / 0，默认 0=无限制），在 `modes/miro.js` 的 `tick` 里经 `FoliaFrameLimiter` 节流 `drawFrame`；首帧与脏帧（尺寸、主题、调参变化）不等节拍。歌词进度取自外部时钟，跳帧不丢进度。
- **异常路径**：`drawFrame` 里的 `ctx.save()` 一律配 `try/finally` 出栈——绘制异常会被 `tick` 的 `catch` 吞掉并每 5 秒只打一次日志，不出栈的话画布状态栈每帧多一层。字体 `loadingdone` 监听注册在挂载宿主的 `ownerDocument` 上，移除时用同一个文档（`fontsDoc`）。
- **tunings schema 跨字段钩子**：`tunings.js` 支持可选 `schema.merge(held, patch, merged)`（`set` 落盘前调用，用于「打开雪夜顺带关背景透明」）与 `schema.normalize(out)`（`resolveBySchema` 末尾统一互斥收敛）；模式 `setTuning` 也按前后值对比维持 draft 热更互斥。雪夜开启时 `themeColorMix` 以 `visibleWhen: {key:'snowNight', neq:true}` 隐藏（上游为 disabled，panel-kit 无 disabled 控件）。

## 样式设置二级窗口（`folia/window/`）

复刻上游 folia-major VisPlayground：StudioWindow 外壳（暗层 + 居中 1240×780，头部返回 + 标题）、左侧舞台（真实渲染镜像 `FoliaBridge.mirrorRealRendering` 驱动主实例，无播放时切示例歌词数据 + 舞台暂停）、样式架（22 样式 + 随机，预生产静态 SVG 简笔画缩略图）、右侧 420px 设置列五页（动画/背景/字体/字幕/全局）。

- **draft/commit 语义**：滑条 input 只更新 draft 并经 `setTuning` 热更舞台实例（实时反馈），change（松手）才写 localStorage 并应用到主页面；不支持热更的模式松手后重建舞台与主页面实例。网格/开关/分段即时 commit。
- **缩略图**：始终使用预生产的静态简笔画（`window/thumb-sketches.js` 中按各模式视觉特征绘制的 160×100 SVG 线稿字符串，`FoliaThumbSketches.get(modeId)` 查表返回，`random` 为随机卡片图），**不再实时创建模式实例、离屏渲染冻结 DOM 或抓 canvas 位图**（原 `frozen-picture.js` 管线已删除）。配色经 `.fsw-sk-*` 类引用 `.fsw-shelf` 上的 `--thumb-*` CSS 变量（`syncThumbPalette` 用 `FoliaColorMix.mixColors` 从主题底色/主色/强调色派生浅底色块 `sf`、强调雾面 `tint`、弱字色 `mut`），主题变化时 `renderShelf()` 直接重挂静态 SVG 字符串，无实例、无 rAF、无额外 WebGL/WebGPU 上下文开销。
- **明确不做**：字体样式选择与自定义字体（字体族跟随宿主）、画布图片上传池（tempera layerImages）、背景自定义图片上传。
- **已知取舍**：cappella 头像来源对已渲染消息不回溯；字幕内容（翻译/罗马音）跟随宿主歌词页设置（iframe 内 secondary 为混合值，不可拆分）；字重全局覆盖接 classic/cadenza/partita/tilt/claddagh 与米偌（miro 经 `foliaGetLyricFontWeight(400)`），machi/花火/雾笺等按上游排版字重处理。

## 场景（`folia/scenes/`，与歌词模式/背景并列的第三类）

移植自 folia-major `src/components/scenes/`。场景 = 播放页变成的一个地方（当前只有「影厅」）：它自己画 3D 画面，把用户选的歌词样式与背景「借」去贴到场景表面（`matrix3d` 透视贴合），不再全屏渲染模式/背景。

- **三层并列**：`runtime/registry.js`（歌词模式）、`backgrounds/background-registry.js`（背景）、`scenes/scene-registry.js`（场景）。场景选择与设置存在 `folia-scene-id` / `folia-scene-options` / `folia-scene-prefs`（`scenes/scene-tunings.js`），样式窗口「场景」页签操作，不进外观配置码。
- **契约**：`scenes/definition.js`。清单是纯数据（`{format:1, engine:'^1.0', id, version, name, surfaces, lyrics, background, viewpoints, sound, quality, settings}`），坐标米制/Y 朝上/右手系；运行体 `frame({dt,now})` + 可选 `resize` + `dispose`；事件八类（songChange/blendStart/lineChange/phaseChange/play/pause/seek/queueEnd）；`load()` 第一次显示才调。
- **加载顺序**：bridge.html 启动时同步加载契约/注册表/设置存储/引擎/kit；每个场景的 `entry.js`（清单 + load 闭包）由 `FoliaSceneRegistry.ready()` 懒加载；运行体脚本（`scenes/cinema/*.js`）第一次显示场景时按 `SCENES[].files` 顺序懒加载（vendor 先于脚本）。新增场景：写 `scenes/<id>/entry.js` → 在 `scene-registry.js` 的 `SCENES` 登记 id/entry/files/vendor → 若加进内建名单同步改 `definition.js` 的 `BUILTIN_SCENE_IDS`（启动断言要求两者一致）。
- **影厅降级**：宿主无截屏 API → `ctx.surfaces.sample` 恒 null（影厅回落到封面三段色的放映光）；宿主无 PCM/音频注入 → `ctx.sound` 为 silent 实现（`scene-sound.js`，`setAcoustics` 调用点保留）；无自动混音 → `handoff` 恒 null；「歌单放完」用 snapshot 启发式（顺序播放停在最后一首结尾，`queue-end.js`）。
- **门控不变式**：场景 `running` 时主模式/背景实例被销毁，表面用 `FoliaRegistry.previewCreate` / `FoliaBackgrounds.previewCreate` 起第二实例；`switchToMode/switchToBackground/applyModeTuning/applyBgTuning/broadcastTheme/applyFontScale` 都先判 `sceneActive`；失败/退出由 `onSceneStatus` 恢复原样式（`ensureMainRendering`）。样式窗口打开时场景帧一并暂停（`setMainModePaused`）。
- **WebGL 上下文纪律**：场景 1 + 表面模式 ≤1 + 表面背景 ≤1；`threeStage.dispose()` 必 `forceContextLoss`；表面实例销毁后对残留 canvas 兜底 `WEBGL_lose_context`；`stop()` 先摘 `webglcontextlost` 监听再 dispose；context lost 只重载一次，第二次回退。
- **three examples addon**：影厅几何用到 `RoundedBoxGeometry` / `mergeGeometries`，由 `dev/build-three-addons-vendor.mjs` 从钉死 three@0.185.1 生成 `vendor/three-addons.iife.js`（`window.FoliaThreeAddons`，哈希钉死），产物入库；网络受限时 `NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:3770`。
- **帧循环**：bridge 的 `tick(now)` 末尾调 `sceneHost.frame(now, dt)`；场景帧不受歌词行门控（纯音乐也跑），dt 由场景自限 0.1s；场景 running 时暂停态也走 rAF（幕间/尘埃需要连续帧）。
- **设置 UI**：`window/scene-settings-panel.js`（场景页）+ `window/scene-seat-map.js`（通用座位图，只读视点锚点，不 import 场景代码）；场景不在样式窗口里实时预览（宿主只认播放页）。

## 照片墙（wall，移植自 KUGOU-WAVE 首页漫游墙）

来自参考客户端 KUGOU-WAVE 首页的「照片墙 / 封面漫游」漫游墙（MusicHome 的 RoamingQueueCollage，drift 展示），按需求只保留照片墙本身，去掉顶部模式切换、搜索条、详情面板/信息列及原版播放/收藏/加歌单等控件，按需求另加悬停卡片右下角的单击播放按钮，数据全部改由主程序提供：
- **数据源**：主程序播放队列（宿主快照 `queue` + `queueIndex`；空队列退化为当前曲目单张占位）作为卡片照片与标题/艺人；当前聚焦曲目承载实时歌词（`frameState.lines`）。点击非当前卡片通过 `FoliaBridge.sendCmd('play-index')` 让主程序切歌（预览/缩略图宿主不发命令）。
- **画面**：原版两态 morph——聚焦态为平面变宽变高卡片墙（间隙 8、聚焦列加宽到 560、聚焦卡片 560×560 方形居中），漫游态为方形卡片 3D 倾斜漂移墙（倾斜 12°、景深 160、间隙 38、缩放 1.18、各列按 32px/s 金比例扰动交替上下缓慢滚动）。横向为无限画布：36 列按整周期平铺，每帧各自包裹到离视口中心最近的一份拷贝（原版 Ws 的 turn 映射 + 上一帧 turn 迟滞），平移超过整周期后列在屏外换位；纵向行本身按连续相位无限滚动。相机矩阵、列/行节律、可见行裁剪、队列到卡片映射（互质步长 + 模逆）由 `modes/wall/wall-geometry.js` 与 `wall-scene.js` 计算，卡片的位置、漂移、形变与封面全部通过 `wall-gpu.js` 的 WebGPU 实例绘制，不再使用 DOM 卡片或 WAAPI 列漂移。CPU 按相机投影进行命中检测，CSS 仅承载聚焦歌词与单个悬停标题/艺人毛玻璃覆盖层。
- **聚焦卡片歌词**：`modes/wall/wall-lyrics.js` 复刻原版聚焦卡歌词区（遮色 veil、前后行淡显、当前行放大 + 逐字填充 `--fw-fill`、滚动窗口），逐字时间轴复用 `runtime/grapheme-timing.js`；翻译/下一句仍走共享 `FoliaSubtitleOverlay`。字体族/字重/字号缩放跟随插件外观设置。
- **交互**：默认聚焦当前曲目显示歌词；单击任意卡片延迟 100ms 放大聚焦该卡片（不切歌，双击过快时第二击会取消这次单击移位）、双击卡片播放该曲（非当前曲目发 play-index，当前曲目暂停时恢复播放）、Esc 收起为三维漫游漂移墙、再单击任意卡片回到聚焦、双击空白/Home 回正；右键画布在紧凑模式（聚焦卡片 / 平面紧密卡片墙）与稀疏模式（三维漫游方形照片墙）之间原位切换（形变期间锚定目标卡片屏幕位置，不移动镜头）；右下角悬浮「回到当前播放」按钮（仅主页面/场景表面显示，预览舞台与缩略图不挂 UI）可一键回焦当前曲目并回正视角；拖拽平移带惯性甩动与拖拽转角、滚轮/触控板缩放或平移、Windows 精确式触控板双指平移走宿主原生原始触点（`ctx.input.touchpad`，绕开系统轴向锁定，按两指重心毫米位移 ×10 px/mm 增量平移、抬手按末尾约 80ms 样本启动 inertia，手势期间及结束后屏蔽 wheel 平移约 150ms 且按连续事件间隔顺延覆盖系统惯性；缩放由同帧双指物理间距变化直接驱动，屏蔽系统合成的 ctrl+wheel；普通鼠标 ctrl+wheel 保留）、触屏双指缩放（以双指中点为锚并跟随双指平移，聚焦锁定时仍居中缩放；抬起一指无缝转为单指拖拽）、方向键平移、+/− 缩放。悬停显示歌名/艺人时，卡面右下角同时显示播放按钮；单击按钮与普通卡片单击一样延迟 100ms，先执行放大聚焦，再发送原双击播放命令，不进入墙面拖拽；按钮双击保留首击放大任务且不重复播放，原卡片双击逻辑不变。主页面与场景表面可播放，预览按钮禁用；按下时记录曲目身份，避免单实例悬停层换卡后误播。
- **调参**：`runtime/tunings.js` 的 `wall` schema——画质档位（自动/极致/高品质/均衡/流畅/省电，对应原版 ultra/high/medium/low/minimal 的 `tileLimit/wideTileLimit/overscan/tilt/depth/cullIntervalMs/animate/hoverLift`；自动档按 WebGPU 渲染器提供的 `hardwareInfo`（核心数、内存、适配器型号）打分，`navigator.getBattery()` 电池供电落到 `minimal` 并监听充放电切换；fallback 适配器不创建场景，只显示不支持 WebGPU 的提示）、漂移速度（0~3x）、卡片大小（0.7~1.4x，缩放整体相机）、悬停抬升（0~24px，按档位同比例缩放），`setTuning` 热更。
- **渲染与 DOM 边界**：仅支持 WebGPU，不创建 WebGL、Canvas 2D 或 DOM 卡片作为墙面降级方案。场景骨架为 `.fw-collage > canvas.fw-canvas + .fw-overlay-plane + .fw-edge`，相机 CSS 矩阵作用于原点为 `(0,0)`、宽高为零、`preserve-3d` 的覆盖 plane。plane 内恒定只有 `.fw-focus` 与单个 `.fw-face` 两个卡片覆盖层，不随卡片数量增加 DOM；focus 按 520px 布局再缩放，face 保留毛玻璃阴影与 `.18s` 入场，内部仅增加一个复用的原生 `.fw-face-play` 按钮；覆盖 plane 与 face 仍为 `pointer-events:none`，只有按钮为 `pointer-events:auto`，按钮事件与墙面点击、拖拽、双击隔离。focus 保留 `.52s` leaving 淡出与同步歌词；`minimal` 关闭覆盖层动画和 transition。返回按钮位于 root，层级高于画布、覆盖层和 edge。
- **WebGPU 契约与生命周期**：`window.FoliaWallGPU.create(canvas, { onLost }) → Promise<renderer>`；renderer 提供 `canvas`、`hardwareInfo: { cores, memoryGb, renderer, fallback }`、`render(camera, instances, { width, height, quality, now, preloadCovers })`、`destroy()`。注册表按 `wall-gpu.js → wall-geometry.js → wall-lyrics.js → wall-scene.js → wall.js` 加载，`vendor: []`。`wall.js` 的 mount 仍同步返回，先创建 root 与“正在初始化照片墙…”提示及游离 canvas，GPU 就绪后才创建聚焦歌词层与 `FoliaWallScene.create(root, { renderer, tuning, gradientFor, canPlay, onFocusChange, onTrackPick })`；scene 挂载 renderer.canvas 并在 scene.destroy 中回收 renderer。入口使用 mountedAlive + generation 门控异步回调，销毁未完成初始化的实例时回收晚到 renderer；初始化期间的歌词、主题、字号与调参在 ready 后回填，未 ready 的 tick 不推进队列缓存，首个 ready tick 正常同步队列。
- **局部失败提示**：API 不可用、无适配器、fallback、设备申请或上下文初始化失败时不创建 scene，提示“当前设备不支持 WebGPU / 照片墙需要 WebGPU 才能渲染，当前设备或显卡驱动不支持。请在歌词样式中切换到其它模式。”；设备丢失/绘制失败时清理 scene、歌词、focus 与返回按钮，提示“WebGPU 设备已丢失 / 照片墙无法继续显示，请切换到其它模式。”。提示使用 `role=status`、`aria-live=polite`、`--fw-tint` 与容器自适应字号。共享副字幕是无实例参数的单例，照片墙预览不更新它，销毁/失败仅隐藏本实例使用的宿主字幕，不调用全局 `FoliaSubtitleOverlay.destroy()`，不影响其它 19 种模式。
- **纹理与画质**：封面由 `createImageBitmap` 等比缩放并保留宽高比，`texture_2d_array` 以不超过设备限制的 32 层小页渐增分配；连续纹理页 run 分批绘制，不按页重排遮挡顺序。封面并发上限 6，过期请求取消、位图及时关闭；画质对应纹理边长 512/448/384/256/192 与 DPR 上限 2/2/1.5/1/1。LRU 闲置预算为 512/224/192/160/128；当前可见唯一封面超过预算时允许按页扩大驻留，避免满屏卡片永久变成占位，离开视口后释放超额槽位与空页。
- **裁剪与屏内保障**：逐列求扩展投影视锥与列带的交集，根据交集长度扫描行段，不再从整面墙的世界 AABB 顶部固定扫描 30 行。候选按真实屏幕投影区分屏内、外圈缓冲与预取；相机投影变化时及时重算。画质数量预算仅限制屏外预取，真正屏内的卡片超过预算时仍保留，避免强透视四角出现整片空缺；因此极端视角可能提高显存与绘制成本。跨近裁剪面的卡片保留可见多边形并继续提交 GPU，渐变颜色按数值记录缓存，避免卡片较多时逐帧重复解析。
- **最高画质封面预取**：ultra 将封面加载范围独立扩展到视口外约四分之三短边距离，按离视口的距离选择最多 256 张额外唯一封面，通过 `preloadCovers` 预取，不新增绘制实例或 DOM。真实绘制的请求优先，并发上限仍为 6，纯预取在离开范围或阻挡可见请求时可取消；已在屏外完成上传的封面首次进屏直接显示，不重启占位色块淡入。其它画质不启用额外预取。ultra 的更大缓存会增加显存占用。
- **缩略图**：照片墙的货架缩略图与其余模式一致，使用 `window/thumb-sketches.js` 预绘制的「封面卡片墙 + 中央聚焦卡歌词」静态简笔画，不再离屏启动 WebGPU 实例做冻结快照。
- **验证边界**：已在 Electron 的 NVIDIA 硬件适配器上验证着色器、封面 cover 裁切与透明、270 张唯一封面分页及回收、多实例单设备与设备丢失联动、缺失 API/空适配器/fallback/设备申请失败/上下文失败/初始化中销毁，以及缩略图冻结和缓存复制。聚焦覆盖层投影位置与旧版一致，测试舞台稳态 DOM 从 287 降至 21，未见 tile/lane 节点；此样本不能代替 ultra 满屏高刷新率、所有宿主窗口、长时间内存与真实触控板手感的完整验收。

## 上游三大样式移植（町景 / 花火 / 雾笺）

均整只移植自 folia-major（React+TS+Pixi/three/原生 WebGL2 → 原生 JS IIFE 模块目录 + 单入口），全部配置项开放（`runtime/tunings.js` schema 与上游 SettingsPanel/zh-CN 文案逐项对齐）。

- **町景 machi**（`folia/modes/machi/` 24 模块 + `scene-konbini/kowloon/station.js` 三场景 + `modes/machi.js`，vendor three）：正交 3D 微缩街景（三个场景按歌 seed 自动选），天空/天光/天气（雨雪雾/昼夜渐变）/湿地面（水洼+倒影+雨点闪光）/积雪/招牌（LED 屏逐字点亮、霓虹、のぼり旗、跑马灯）/车流/光柱/白气/后处理（墨线、贴地雾、bloom、横向光条、散景景深、色差暗角颗粒、FXAA/SMAA）。画质六项（分辨率/抗锯齿/阴影/倒影/辉光/自动降级）全接；SMAA 由 `vendor/smaa.iife.js`（three examples 打包，查找表解码完才启用、否则 FXAA 兜底）提供；取景控制条不移植（画布直接拖拽/右键平移/滚轮缩放，自定义视角松手停稳自动写回 tuning 对应场景）。
- **共享底座**（`folia/runtime/`）：`seed-hash.js`（FNV-1a/mulberry32，上游 visualizerSeedHash）、`theme-color-math.js`（hex 色彩数学）、`beatfx.js`（智能动感：上游 clock.ts 节拍时钟 + 主程序频谱实时节拍/鼓点检测，见「智能动感」节）。- **花火 hanabi**（`folia/modes/hanabi/` 34 模块 + `modes/hanabi.js`，vendor pixi 8.20.1 ≈ 上游 8.21）：整歌编译镜头程序（段落/转场/50 预设烟花/确定性编译）、文字引擎（图集/9 排版/12 字底块/17 入场 9 强调 7 退场逐字动画）、PV 拼贴、烟花闭式解（14 种 BURST_PRESETS 全有解）、夜空/画框/片尾卡、全屏辉光（副歌权重）、随拍开花与推镜（智能动感，接 FoliaBeatFx）、换歌两帧交接（PixiSongSwap）+ 段落场景缓存（retire 逐帧释放）。移植规范见 `folia/modes/hanabi/PORTING.md`。
- **移植差异通则**：- **花火 hanabi**（`folia/modes/hanabi/` 34 模块 + `modes/hanabi.js`，vendor pixi 8.20.1 ≈ 上游 8.21）：整歌编译镜头程序（段落/转场/50 预设烟花/确定性编译）、文字引擎（图集/9 排版/12 字底块/逐字动画）、PV 拼贴、烟花闭式解（14 种 BURST_PRESETS 全有解）、夜空/画框/片尾卡、全屏辉光（副歌权重）、随拍开花与推镜（智能动感，接 FoliaBeatFx）、换歌两帧交接 + 段落场景缓存（retire 逐帧释放）。移植规范见 `folia/modes/hanabi/PORTING.md`。
- **雾笺 nebbia**（`folia/modes/nebbia/` + `modes/nebbia.js`，原生 WebGL2 无 vendor）：起雾玻璃上写字（笔顺骨架/手写变形）、雨窗/凝露/融雪三种玻璃、雨夜街景/梦海水族箱两种窗外、指纹抹除/哈气/水珠物理。
- **移植差异通则**：MotionValue → tick 每帧注入数值；songCommit 简化为歌词签名 + 2s 纯音乐确认；programWarmup/预热不移植（首帧编译开销一次性）；上游全局歌词画布画质挡位（`render: 'global'`）按 1 倍 + 关/默认抗锯齿解释；lucide 图标走内嵌线稿兜底（`Raster.MACHI_ICONS` 等）；销毁纪律照上游（v8 Graphics 逐节点无参 destroy、纹理 destroy(true)、retired 逐帧释放）。

## 隐喻样式（metaphor）

整只移植自 folia-major `src/components/visualizer/metaphor/`（15 文件 ~4278 行，three.js 0.185）：
- **画面**：一个 three.js 上下文两遍——墨场（字形双通道图集 + 融球/线稿实例，加法混合进半浮点 MRT：R 墨 / G 网点 / B 强调色）→ 全屏显影（流场、噪点阈值、半调网点、砂纸颗粒、反相、漫墨）；画面完全由播放时间决定，拖进度/暂停可复现。
- **分镜**：`metaphor-program.js` 把整首编成首尾相接的 cue（一句或间奏，长间奏按 24s 切段、无限间奏 720s 后循环），每 cue 若干硬切镜头；8 机位（全景/特写/跟字/大特写/倾斜/留白/拉远/冲镜）、3 转场（硬切/漫墨/冲镜），切点吸到词开唱；6 构图（方阵/阶梯/主词/竖排/散置/齐行）+ 19 种线稿 + 版面零件 + 衬线注记。
- **设置**：镜头（切换快慢/运镜幅度/反相镜头/转场）、墨（画面反相/关键字着色/流体/融球/网点/颗粒）、渲染（分辨率，'global' 按 1 倍解释）。`setTuning` 热更：flow/grain/halftone 改 uniform，cutPace/negative/transitions 重编分镜，blobs/keywordColors 清 cue 缓存，flip 重取配色，分辨率就地 resize。
- **智能动感**：`metaphor.annihilation`「湮灭对撞」——对撞时刻吸到小节第一拍/最近一拍，平常每拍从对撞点放小环；接 `FoliaBeatFx` 实时频谱节拍。
- **差异**：`useVisualizerSongCommit` 简化为「歌词签名 + 空词 2s 确认」；内部 rAF 改为 bridge tick 驱动；字体取 `foliaGetLyricFontFamily/Weight(300)`；透明背景时纸不画、画布带 alpha，背景模式切换会重建运行时；调试钩子 `window.__metaphorDebug` 仅在 `localStorage['folia-metaphor-debug']==='1'` 时挂载。上游播放页快捷操作（反相/转场）插件无对应 UI。

## 调谐样式（tune）

整只移植自 folia-major `src/components/visualizer/tune/`（18 文件 ~3600 行，PixiJS 8.20 网格着色器 + 位图字体）：
- **画面**：终端字符格 RGBA8 的 30fps 场景网格（飞行/山丘/屋里/雪地四幕，`scene: 'auto'` 按歌 seed 选、固定选择跨歌保持，切幕 800ms 溶解），单个 Pixi 四边形 GLSL 着色器把网格 + 128×12 ASCII 字形图集画成像素画（浅纸自动压暗强调色、透明背景只画墨色像素）；歌词横幅是独立精灵层，每帧按小数位置平滑滑动（参与唱词轨道间距/晚到滑行/推挤），只解码本首歌用到的字形位图（`assets/tune/fusion-pixel-10px.fpx`，每两行位图并一个终端行，缺字用页面 sans-serif 逐字裁像素兜底）。
- **小角色**：48×48 像素画（原版 + 7 个角色皮肤 chatgpt/claude/deepseek/gemini/folia/kimi/glm，`decorations` 场景点缀按角色强调色）；`mood.js` 情绪状态机按节拍/响度/重复句切换点头/踏步/跳/挥手/坐下，`pet.js` 桌宠小动作调度（31 种小动作 + 歌词关键字道具与语言匹配表，权重/冷却/角色偏好），`tricks.js` 姿势叠加、`props.js` 手持道具、`effects.js` 场景字符特效、`stage.js` 每幕行走剧本与四帧步态。角色随拍接 `FoliaBeatFx` 的 `tune.actorBeat`（智能动感关/未就绪时退回低音起音估拍）。
- **设置**：`runtime/tunings.js` 的 `tune` schema——场景（自动/飞行/山丘/屋里/雪地 + 提示）、关键字着色开关（主题 `wordColors` 沿 OKLCH 明度轴求解 3:1 对比度，`runtime/oklab.js` + `theme-color-math` 的 OKLCH 求解）、角色（8 项 picture 卡片，`panel-kit` 扩展：`spec.columns` / `spec.below` 整行网格 / `spec.hint` / `group.footer` / 选项 `portrait` 画 160×100 静息帧像素肖像，脚本由 style-window 按需 `FoliaRegistry.loadScript` 懒载 portraits+actor）。`setTuning` 热更（character/scene/keywordColors 都走 runtime.refresh）。
- **移植差异**：上游 Pixi ticker 自转 → bridge tick 驱动（暂停不进时钟、时间变化才重排渲染，对应上游 `app.stop()` + 暂停 refresh）；`useVisualizerSongCommit` 切歌提交门原样移植（decideSongCommit 三态 + 2s 纯音乐确认/8s 兜底，`FoliaModeTune.decideSongCommit` 可测）；主题五色/关键字色/音频 0~1→×255 换算；`transparent` 取 `FoliaBridge.getState().backgroundMode==='transparent'`（预览恒 false）；`reserveTop`/和声行恒 0（插件无和声层）；上游 `TuneSettingsPanel` 的字型主页链接改写为分组脚注版权文字；运行时创建/帧异常指数退避自愈重建并显示当前句兜底文字；共享副字幕走 `FoliaSubtitleOverlay`。
- **字体授权**：`assets/tune/fusion-pixel-10px.fpx` 为 Fusion Pixel Font 10px 子集（合并 Ark Pixel、Galmuri、BoutiqueBitmap9x9），SIL OFL 1.1，授权全文在 `assets/licenses/tune/`（随包发布）。

## 智能动感（beatFx）

- **数据源**：主程序 `ctx.audio.spectrum.subscribe`（Rust 引擎旁路 FFT，宿主 index.js 已订阅并 postMessage 转发 `echo-folia:spectrum` 帧）→ iframe `FoliaBeatFx.feedFrame` 实时检测：低频谱通量 → 底鼓、中高频 → 军鼓；拍周期取底鼓间隔中位数、小节相位由重音对齐；事件增量进表，seek（倒退/大跳）清表重测。宿主订阅参数调优：smoothing 0.82→0.6（利于通量检测）、关闭 waveform（省带宽）。
- **节拍时钟**：上游 `services/beatFx/clock.ts` 直移植——按"听到的时间"走事件表，双包络（轻拍 160ms/重拍 200ms 衰减）、rotationSign 每拍翻转、fired 计数；seek 只重定位不爆发。
- **开关与效果**：模式 `folia-smartBeat`（off/on，默认 off）；各效果 `{on, strength 0..2}` 存 `folia-beatEffects`。效果清单（`FoliaBeatFx.BEAT_EFFECT_DEFS`）：町景 霓虹随拍/鼓点涟漪/大屏闪拍、花火 随拍开花/随拍推镜、雾笺 疏雨轻车/舞潮踏拍、隐喻 湮灭对撞、调谐 角色随拍。样式窗口「全局」页开关总控，「动画」页每样式效果行（开关+强度滑条）。关闭时各模式自动回退固定节拍（町景 simulatedBeat）或常态。
- **上游差异**：上游用 beat_this（WebGPU 离线整曲节拍表）+ HTDemucs 鼓轨分离 + 人声包络；插件以实时频谱检测等价替代（整表确定性、seek 复现性弱于离线表，但拖动/暂停语义一致）。

## 兼容与遗留

- `LEGACY_PAGE_PATH = '/main/plugin/folia-style/player'`：旧版本插件曾以路由页承载，现在检测到就 replace 到 `/main/home` 并弹覆盖层。删/改这个字符串前搜一下 EchoMusic 主仓有没有链接进来。
- 覆盖层通过监听 `stores.player.isLyricViewOpen` 触发；`closeOverlay` 会把它设回 false，两个方向都要保持同步，否则宿主播放器抽屉状态会漂移。
- 旧体系（`window.ModeXxx`/`ModeUtils`/`modeMap`/`FumeMode`/monet-container）已全部移除；若需回溯看 git 历史。

## 开发流程与本地约定

- 无 npm 脚本、无 lockfile：本插件是纯运行时源码。修改后由 EchoMusic 主程序热加载或重启拾取。
- vendor 库文件是预编译产物（pixi/three 从 jsdelivr 下载；three/pretext/paper-shaders 用 `npx esbuild --bundle --format=iife` 打包；smaa.iife.js 由 `dev/build-smaa-vendor.mjs` 从钉死的 three examples 拼接生成，升级 three 时改脚本里的版本与哈希后重跑），更新时重新生成即可，不要手工编辑。
- 依赖 EchoMusic 主仓与 `native/*` 原生模块能正常构建才有得测；那些属于主仓，别在插件目录里操作它们。
- Git 由用户手动管理；不要自动 `git add / commit / push`。
- 使用 Node 时默认 ESM、无分号、Windows 环境；本插件的宿主入口 `index.js` 已经是 ESM（`export function activate`）。iframe 内脚本走 IIFE，是浏览器脚本环境。注释一律中文。
- 语法自查：`node --check <file>`（对每个 JS 文件）；bridge.html 的内联脚本可提取后 `new Function()` 验证。

## 发布流程（GitHub CI）

- `.github/workflows/release.yml`：推 `v*` tag 自动触发（ubuntu + Node 22）——版本对齐（tag `vA.B.C` 自动写进 zip 内的 manifest.json，仓库 HEAD 不变）→ 全量 JS 语法检查 → 生成雾笺笔顺数据 → `zip -r folia-style-<版本>.zip manifest.json index.js style.css folia`（zip 根即插件根，解压放进主程序 plugins/ 即用）→ 更新日志自动取自上一个 tag（没有则全部）以来的 commit 标题逐条汇总 → `softprops/action-gh-release@v2` 发布。
- 雾笺笔顺数据 `folia/assets/nebbia-strokes.json`（约 4.3MB，11048 字）是**构建期产物、不进仓库**：`dev/build-nebbia-strokes.mjs` 每次构建从钉死的 AnimCJK commit（`99dba566`）下载 graphics 文本（sha256 校验）抽笔画中线生成；数据是 **Arphic Public License**，许可文本静态随附在 `folia/assets/licenses/nebbia-strokes/`（NOTICE/COPYING/APL，改数据生成方式时同步改 NOTICE 的声明）。网络受限：CI 直连官方 raw；本地可用 `NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:3770` 跑，或 `ANIMCJK_RAW_BASE` 换镜像基址；`FOLIA_NEBBIA_STROKES=off` 跳过生成（雾笺退回骨架追踪）。
- 发布即打 tag：`git tag v1.4.1 && git push origin v1.4.1`（manifest.json 的 version 建议同步改，仅是提示作用，zip 内以 tag 为准）。
