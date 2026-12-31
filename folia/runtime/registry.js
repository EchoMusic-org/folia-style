// 模式注册表：替代 bridge.html 中硬编码的 modeMap，对齐 folia-major 的 visualizer registry。
// 22 种歌词动画模式；旧 localStorage id 自动映射到新 id。
// 每个模式暴露统一生命周期：
//   create(tuning) → { id, mount, setTheme, setLines, tick, destroy, [setFontScale], [setTuning] }
// create(tuning)：tuning 为归一化后的样式参数对象（undefined 时模式用内置默认），由设置窗口调参传入。
(function () {
  'use strict'

  // vendor 库清单：按需懒加载（原版对应 React.lazy 的模式级懒加载）
  // optional: 纯增强型库，加载失败只 warn 不阻断模式创建（消费方自行兜底降级）；
  // 其余为模式刚性依赖（pixi/three/pretext/paperShaders/twgl），失败照常 reject 进失败自愈。
  var VENDOR_LIBS = {
    pixi: { file: 'vendor/pixi.min.js', globalCheck: function () { return window.PIXI } },
    three: { file: 'vendor/three.iife.js', globalCheck: function () { return window.THREE } },
    // smaa 是唯一可选库：町景 MachiPost 在 window.FoliaSmaa 缺失时自动退回 FXAA 兜底，
    // 运行目录漏拷/更新后文件丢失等场景不应砖掉整个町景
    smaa: { file: 'vendor/smaa.iife.js', optional: true, globalCheck: function () { return window.FoliaSmaa } },
    // three examples addon（RoundedBoxGeometry + mergeGeometries）：影厅几何的刚性依赖，
    // 由 dev/build-three-addons-vendor.mjs 生成，必须先加载 vendor/three.iife.js
    threeAddons: { file: 'vendor/three-addons.iife.js', globalCheck: function () { return window.FoliaThreeAddons } },
    pretext: { file: 'vendor/pretext.iife.js', globalCheck: function () { return window.Pretext } },
    paperShaders: { file: 'vendor/paper-shaders.iife.js', globalCheck: function () { return window.PaperShaders } },
    twgl: { file: 'vendor/twgl-full.min.js', globalCheck: function () { return window.twgl } }
  }

  // 模式定义（前 19 种沿用本地对齐原版 BUILTIN_VISUALIZER_MODES 的 order，另加米偌、照片墙与波纹）
  // file 可为单个路径或路径数组（大体量模式按模块拆分，按数组顺序加载）
  // 调谐（tune）为 Pixi 模式（移植自 folia-major tune/，order 5 排在最前）：网格着色器 + 位图歌词精灵 + 像素小角色
  var MODES = [
    { id: 'tune', legacyIds: [], label: '调谐', file: [
      'modes/tune/tune-grid.js',
      'modes/tune/tune-mood.js',
      'modes/tune/tune-pet.js',
      'modes/tune/tune-stage.js',
      'modes/tune/tune-landscape.js',
      'modes/tune/tune-scenes.js',
      'modes/tune/tune-decorations.js',
      'modes/tune/tune-portraits.js',
      'modes/tune/tune-actor.js',
      'modes/tune/tune-props.js',
      'modes/tune/tune-effects.js',
      'modes/tune/tune-tricks.js',
      'modes/tune/tune-keywords.js',
      'modes/tune/tune-lyrics.js',
      'modes/tune/tune-lyric-layer.js',
      'modes/tune/tune-display.js',
      'modes/tune/tune-runtime.js',
      'modes/tune.js'
    ], globalName: 'FoliaModeTune', vendor: ['pixi'], order: 5, majorId: 'tune' },
    // 商籁为大体量模式，拆分为 sonnet/ 目录下多个模块文件，按数组顺序加载
    // （core → program → 版式 → 滤镜 → 装饰 → MG 变体 → 文本 → 场景 → 运行时 → 入口）
    { id: 'sonnet', legacyIds: [], label: '商籁', file: [
      'modes/sonnet/sonnet-core.js',
      'modes/sonnet/sonnet-program.js',
      'modes/sonnet/sonnet-flow-layouts.js',
      'modes/sonnet/sonnet-typography.js',
      'modes/sonnet/sonnet-filters.js',
      'modes/sonnet/sonnet-decor.js',
      'modes/sonnet/sonnet-mg-themed.js',
      'modes/sonnet/sonnet-mg-open.js',
      'modes/sonnet/sonnet-mg-extended.js',
      'modes/sonnet/sonnet-mg-extended-b.js',
      'modes/sonnet/sonnet-mg.js',
      'modes/sonnet/sonnet-text.js',
      'modes/sonnet/sonnet-scene.js',
      'modes/sonnet/sonnet-runtime.js',
      'modes/sonnet.js'
    ], globalName: 'FoliaModeSonnet', vendor: ['pixi', 'pretext'], order: 10, majorId: 'sonnet' },
    { id: 'tempera', legacyIds: [], label: '凝彩', file: [
      // 前置复用的 sonnet 模块：字体栈/纹理池/显示树回收（core）与镜头/印刷 GLSL 滤镜
      'modes/sonnet/sonnet-core.js',
      'modes/sonnet/sonnet-filters.js',
      // 凝彩本体：core（常量/随机/缓动/运动/镜头/转场/入场）→ 档案 → 几何 → 度量排版
      // → 调色板/反色 → 图形工厂 → 构图四册 → 程序编译 → 场景 → 运行时 → 入口
      'modes/tempera/tempera-core.js',
      'modes/tempera/tempera-profiles.js',
      'modes/tempera/tempera-curves.js',
      'modes/tempera/tempera-measure.js',
      'modes/tempera/tempera-palette.js',
      'modes/tempera/tempera-shapes.js',
      'modes/tempera/tempera-compositions-a.js',
      'modes/tempera/tempera-compositions-b.js',
      'modes/tempera/tempera-compositions-c.js',
      'modes/tempera/tempera-compositions-d.js',
      'modes/tempera/tempera-program.js',
      'modes/tempera/tempera-scene.js',
      'modes/tempera/tempera-runtime.js',
      'modes/tempera.js'
    ], globalName: 'FoliaModeTempera', vendor: ['pixi', 'pretext'], order: 20, majorId: 'tempera' },
    // 绘光为大体量 Pixi 模式，拆分为 lumiere/ 目录下多个模块文件，按数组顺序加载
    // （sonnet-core 前置：纹理池分辨率对齐工具，与凝彩同款先例
    //   → core → 线稿 → 线稿图集 → 灯光 → 装置 → 文本排版 → 文本窗口 → 程序编译 → 片尾卡 → 场景运行时 → 入口）
    { id: 'lumiere', legacyIds: [], label: '绘光', file: [
      'modes/sonnet/sonnet-core.js',
      'modes/lumiere/lumiere-core.js',
      'modes/lumiere/lumiere-lineart.js',
      'modes/lumiere/lumiere-diagrams.js',
      'modes/lumiere/lumiere-light.js',
      'modes/lumiere/lumiere-rigs.js',
      'modes/lumiere/lumiere-text.js',
      'modes/lumiere/lumiere-text-window.js',
      'modes/lumiere/lumiere-program.js',
      'modes/lumiere/lumiere-credits.js',
      'modes/lumiere/lumiere-scene.js',
      'modes/lumiere.js'
    ], globalName: 'FoliaModeLumiere', vendor: ['pixi', 'pretext'], order: 25, majorId: 'lumiere' },
    // 花火为大体量 Pixi 模式（移植自 folia-major hanabi/），拆为 hanabi/ 下多模块
    { id: 'hanabi', legacyIds: [], label: '花火', file: [
      'modes/hanabi/hanabi-core.js',
      'modes/hanabi/hanabi-catalog.js',
      'modes/hanabi/hanabi-timeline.js',
      'modes/hanabi/hanabi-transitions.js',
      'modes/hanabi/hanabi-program.js',
      'modes/hanabi/hanabi-color.js',
      'modes/hanabi/hanabi-bloom.js',
      'modes/hanabi/hanabi-textures.js',
      'modes/hanabi/hanabi-burstplan.js',
      'modes/hanabi/hanabi-fireworks.js',
      'modes/hanabi/hanabi-glow.js',
      'modes/hanabi/hanabi-ambient.js',
      'modes/hanabi/hanabi-ornaments-kit.js',
      'modes/hanabi/hanabi-ornaments-lines.js',
      'modes/hanabi/hanabi-ornaments-particles.js',
      'modes/hanabi/hanabi-ornaments-shapes.js',
      'modes/hanabi/hanabi-ornaments.js',
      'modes/hanabi/hanabi-text-glyphs.js',
      'modes/hanabi/hanabi-text-animations.js',
      'modes/hanabi/hanabi-text-blocks.js',
      'modes/hanabi/hanabi-text-layout.js',
      'modes/hanabi/hanabi-text.js',
      'modes/hanabi/hanabi-collage-plan.js',
      'modes/hanabi/hanabi-collage-painters.js',
      'modes/hanabi/hanabi-collage-views.js',
      'modes/hanabi/hanabi-collage-unit.js',
      'modes/hanabi/hanabi-pixi-host.js',
      'modes/hanabi/hanabi-beatfx.js',
      'modes/hanabi/hanabi-scene.js',
      'modes/hanabi/hanabi-sky.js',
      'modes/hanabi/hanabi-credits.js',
      'modes/hanabi/hanabi-credits-layer.js',
      'modes/hanabi/hanabi-overlay.js',
      'modes/hanabi/hanabi-runtime.js',
      'modes/hanabi.js'
    ], globalName: 'FoliaModeHanabi', vendor: ['pixi'], order: 26, majorId: 'hanabi' },
    // 雾笺为原生 WebGL2 模式（移植自 folia-major nebbia/，不依赖 vendor 库）
    { id: 'nebbia', legacyIds: [], label: '雾笺', file: [
      'modes/nebbia/nebbia-core.js',
      'modes/nebbia/nebbia-glsl.js',
      'modes/nebbia/nebbia-glyphs.js',
      'modes/nebbia/nebbia-chars.js',
      'modes/nebbia/nebbia-layout.js',
      'modes/nebbia/nebbia-scene.js',
      'modes/nebbia/nebbia-segments.js',
      'modes/nebbia/nebbia-drops.js',
      'modes/nebbia/nebbia-mask.js',
      'modes/nebbia/nebbia-hits.js',
      'modes/nebbia/nebbia-ride.js',
      'modes/nebbia/nebbia-glass.js',
      'modes/nebbia/nebbia-snow.js',
      'modes/nebbia/nebbia-aquarium.js',
      'modes/nebbia/nebbia-gl.js',
      'modes/nebbia.js'
    ], globalName: 'FoliaModeNebbia', vendor: [], order: 27, majorId: 'nebbia' },
    // 米偌：纸面波纹 + AnimCJK 逐笔手写 Canvas 2D + 可选轻量雪夜 WebGL2（移植自 folia-major miro/，上游 order 29.25 紧跟雾笺 29）；
    // 复用雾笺 nebbia-core（resolveNebbiaPalette）与 nebbia-glyphs（中线/字形缓存），loadScript 按路径去重不会重复执行
    { id: 'miro', legacyIds: [], label: '米偌', file: [
      'modes/nebbia/nebbia-core.js',
      'modes/nebbia/nebbia-glyphs.js',
      'modes/miro/miro-snow-glsl.js',
      'modes/miro/miro-strokes.js',
      'modes/miro/miro-core.js',
      'modes/miro/miro-snow.js',
      'modes/miro.js'
    ], globalName: 'FoliaModeMiro', vendor: [], order: 27.5, majorId: 'miro' },
    // 町景为大体量 three 模式（移植自 folia-major machi/），拆为 machi/ 下多模块 + 3 个场景
    { id: 'machi', legacyIds: [], label: '町景', file: [
      'modes/machi/machi-types.js',
      'modes/machi/machi-clock.js',
      'modes/machi/machi-lens.js',
      'modes/machi/machi-palette.js',
      'modes/machi/machi-shaders.js',
      'modes/machi/machi-sky.js',
      'modes/machi/machi-signraster.js',
      'modes/machi/machi-geometry.js',
      'modes/machi/machi-ledstrip.js',
      'modes/machi/machi-materials.js',
      'modes/machi/machi-camera.js',
      'modes/machi/machi-director.js',
      'modes/machi/machi-environment.js',
      'modes/machi/machi-quality.js',
      'modes/machi/machi-beatfx.js',
      'modes/machi/machi-boardlayout.js',
      'modes/machi/machi-lyricscreen.js',
      'modes/machi/machi-fx-ground.js',
      'modes/machi/machi-fx-reflection.js',
      'modes/machi/machi-fx-weather.js',
      'modes/machi/machi-fx-lights.js',
      'modes/machi/machi-skylights.js',
      'modes/machi/machi-actors.js',
      'modes/machi/machi-fx-post.js',
      'modes/machi/scene-konbini-paint.js',
      'modes/machi/scene-konbini.js',
      'modes/machi/scene-kowloon-paint.js',
      'modes/machi/scene-kowloon.js',
      'modes/machi/scene-station.js',
      'modes/machi/machi-scenes.js',
      'modes/machi/machi-runtime.js',
      'modes/machi.js'
    ], globalName: 'FoliaModeMachi', vendor: ['three', 'smaa'], order: 28, majorId: 'machi' },
    // 隐喻为 three 模式（移植自 folia-major metaphor/），模块按依赖序加载：
    // 数据/配色/字形/排版/分镜/镜头 → 图形/线稿 → 着色器/智能动感 → 运行时 → 入口
    { id: 'metaphor', legacyIds: [], label: '隐喻', file: [
      'modes/metaphor/metaphor-types.js',
      'modes/metaphor/metaphor-palette.js',
      'modes/metaphor/metaphor-glyphs.js',
      'modes/metaphor/metaphor-layout.js',
      'modes/metaphor/metaphor-program.js',
      'modes/metaphor/metaphor-camera.js',
      'modes/metaphor/metaphor-shapes.js',
      'modes/metaphor/metaphor-figures.js',
      'modes/metaphor/metaphor-shaders.js',
      'modes/metaphor/metaphor-beatfx.js',
      'modes/metaphor/metaphor-runtime.js',
      'modes/metaphor.js'
    ], globalName: 'FoliaModeMetaphor', vendor: ['three'], order: 29, majorId: 'metaphor' },
    { id: 'classic', legacyIds: ['liuguang'], label: '流光', file: 'modes/classic.js', globalName: 'FoliaModeClassic', vendor: [], order: 30, majorId: 'classic' },
    { id: 'cadenza', legacyIds: ['xinxiang'], label: '心象', file: 'modes/cadenza.js', globalName: 'FoliaModeCadenza', vendor: ['pretext'], order: 40, majorId: 'cadenza' },
    { id: 'partita', legacyIds: ['yunjie'], label: '云阶', file: 'modes/partita.js', globalName: 'FoliaModePartita', vendor: [], order: 50, majorId: 'partita' },
    { id: 'fume', legacyIds: ['fuming'], label: '浮名', file: 'modes/fume.js', globalName: 'FoliaModeFume', vendor: ['pretext'], order: 60, majorId: 'fume' },
    { id: 'tilt', legacyIds: ['qingsu'], label: '倾诉', file: 'modes/tilt.js', globalName: 'FoliaModeTilt', vendor: ['pretext'], order: 70, majorId: 'tilt' },
    { id: 'claddagh', legacyIds: [], label: '回环', file: 'modes/claddagh.js', globalName: 'FoliaModeCladdagh', vendor: ['pretext'], order: 80, majorId: 'claddagh' },
    { id: 'monet', legacyIds: ['monet'], label: '莫奈', file: 'modes/monet.js', globalName: 'FoliaModeMonet', vendor: ['pretext'], order: 90, majorId: 'monet' },
    { id: 'pendolo', legacyIds: [], label: '时计', file: ['modes/pendolo-core.js', 'modes/pendolo.js'], globalName: 'FoliaModePendolo', vendor: ['pretext'], order: 100, majorId: 'pendolo' },
    { id: 'cappella', legacyIds: [], label: '群唱', file: 'modes/cappella.js', globalName: 'FoliaModeCappella', vendor: ['pretext'], order: 110, majorId: 'cappella' },
    // 镜台为大体量 three 模式，拆分为 diorama/ 目录下多个模块文件，按数组顺序加载
    // （core 数学 → 序列器 → 粒子系统 → 文本光栅 → 粒子场 → 相机 → 场景 → 入口）
    { id: 'diorama', legacyIds: [], label: '镜台', file: [
      'modes/diorama/diorama-core.js',
      'modes/diorama/diorama-sequencer.js',
      'modes/diorama/diorama-particles.js',
      'modes/diorama/diorama-text.js',
      'modes/diorama/diorama-field.js',
      'modes/diorama/diorama-camera.js',
      'modes/diorama/diorama-scene.js',
      'modes/diorama.js'
    ], globalName: 'FoliaModeDiorama', vendor: ['three'], order: 120, majorId: 'diorama' },
    { id: 'still', legacyIds: [], label: '静止', file: 'modes/still.js', globalName: 'FoliaModeStill', vendor: [], order: 130, majorId: 'still' },
    // 照片墙：仅 WebGPU 绘制卡片，CPU 命中检测 + 恒定 CSS 覆盖层，无第三方 vendor；
    // 文件按依赖序加载：WebGPU → 几何/相机 → 聚焦卡片歌词 → 场景引擎 → 模式入口
    { id: 'wall', legacyIds: [], label: '照片墙', file: [
      'modes/wall/wall-gpu.js',
      'modes/wall/wall-geometry.js',
      'modes/wall/wall-lyrics.js',
      'modes/wall/wall-scene.js',
      'modes/wall.js'
    ], globalName: 'FoliaModeWall', vendor: [], order: 140, majorId: 'wall' },
    // 波纹：WebGPU 双圆心波纹 + 原版文字 in/loop/out 材质；按依赖序加载
    { id: 'ripple', legacyIds: [], label: '波纹', file: [
      'modes/ripple/ripple-shaders.js',
      'modes/ripple/ripple-wave.js',
      'modes/ripple/ripple-texture.js',
      'modes/ripple/ripple-gpu.js',
      'modes/ripple.js'
    ], globalName: 'FoliaModeRipple', vendor: [], order: 145, majorId: 'ripple' }
  ]

  var loadedScripts = {}      // file → Promise
  var activeMode = null       // 当前模式实例
  var activeDef = null
  var loadingPromise = null   // 切换中防并发

  function byId(id) {
    for (var i = 0; i < MODES.length; i += 1) {
      if (MODES[i].id === id) return MODES[i]
    }
    return null
  }

  // 旧 id（yunjie/liuguang/xinxiang/fuming/qingsu/monet）映射到新 id
  function resolveId(storedId) {
    if (!storedId) return 'classic'
    var def = byId(storedId)
    if (def) return def.id
    for (var i = 0; i < MODES.length; i += 1) {
      if (MODES[i].legacyIds.indexOf(storedId) >= 0) return MODES[i].id
    }
    return 'classic'
  }

  function loadScript(file) {
    if (loadedScripts[file]) return loadedScripts[file]
    loadedScripts[file] = new Promise(function (resolve, reject) {
      var script = document.createElement('script')
      script.src = file
      script.onload = function () { resolve() }
      script.onerror = function () {
        delete loadedScripts[file]
        reject(new Error('加载失败: ' + file))
      }
      document.head.appendChild(script)
    })
    return loadedScripts[file]
  }

  async function loadVendor(vendorNames) {
    for (var i = 0; i < vendorNames.length; i += 1) {
      var lib = VENDOR_LIBS[vendorNames[i]]
      if (!lib) continue
      if (!lib.globalCheck()) {
        try {
          await loadScript(lib.file)
        } catch (e) {
          if (!lib.optional) throw e
          // 可选 vendor：加载失败只降级不阻断（loadScript 出错不缓存，下次切换模式自动重试）
          console.warn('[FoliaRegistry] 可选 vendor 加载失败，相关模式降级运行:', e && e.message)
        }
      }
    }
  }

  async function loadModeFiles(files) {
    var list = Array.isArray(files) ? files : [files]
    for (var i = 0; i < list.length; i += 1) {
      await loadScript(list[i])
    }
  }

  /**
   * 切换模式（幂等）：加载 vendor + 模式脚本 → 销毁旧实例 → 挂载新实例
   * 返回 Promise<modeInstance>
   */
  async function switchMode(id, hostEl, sharedState) {
    var def = byId(resolveId(id))
    if (!def) return Promise.reject(new Error('未知模式: ' + id))
    if (activeDef && activeDef.id === def.id && activeMode) return activeMode

    while (loadingPromise) {
      try { await loadingPromise } catch (e) { /* 继续排队 */ }
      if (activeDef && activeDef.id === def.id && activeMode) return activeMode
    }

    loadingPromise = (async function () {
      destroyActive()

      await loadVendor(def.vendor)
      await loadModeFiles(def.file)

      var factory = window[def.globalName]
      if (!factory || typeof factory.create !== 'function') {
        throw new Error('模式缺少工厂: ' + def.globalName)
      }

      // tuning：样式参数（归一化后的完整对象），模式 create 内部自行与默认值合并
      var instance = factory.create(sharedState ? sharedState.tuning : undefined)
      instance.id = def.id
      instance.mount(hostEl)
      if (sharedState) {
        if (instance.setTheme && sharedState.theme) instance.setTheme(sharedState.theme)
        if (instance.setLines && sharedState.lines) instance.setLines(sharedState.lines)
        if (instance.setFontScale && sharedState.fontScale !== undefined) instance.setFontScale(sharedState.fontScale)
      }

      activeMode = instance
      activeDef = def
      return instance
    })()

    try {
      var result = await loadingPromise
      return result
    } finally {
      loadingPromise = null
    }
  }

  /**
   * 创建预览实例（供样式设置窗口的示例舞台使用）：
   * 加载 vendor + 模式脚本 → create(tuning) → 挂载到指定宿主。
   * 与 switchMode 完全隔离：不触碰 activeMode/activeDef，脚本与 vendor 复用同一份缓存。
   * 返回 { instance, destroy }；destroy 只销毁预览实例本身。
   */
  async function previewCreate(id, hostEl, config) {
    var def = byId(resolveId(id))
    if (!def) return Promise.reject(new Error('未知模式: ' + id))
    await loadVendor(def.vendor)
    await loadModeFiles(def.file)
    var factory = window[def.globalName]
    if (!factory || typeof factory.create !== 'function') {
      throw new Error('模式缺少工厂: ' + def.globalName)
    }
    var instance = factory.create(config ? config.tuning : undefined, config)
    instance.id = def.id
    instance.mount(hostEl)
    if (config) {
      if (instance.setTheme && config.theme) instance.setTheme(config.theme)
      if (instance.setLines && config.lines) instance.setLines(config.lines)
      if (instance.setFontScale && config.fontScale !== undefined) instance.setFontScale(config.fontScale)
    }
    return {
      instance: instance,
      destroy: function () {
        try { instance.destroy() } catch (e) { /* 预览销毁失败不阻塞 */ }
      }
    }
  }

  function destroyActive() {
    if (activeMode) {
      try { activeMode.destroy() } catch (e) { /* 防止单模式销毁失败阻塞切换 */ }
      activeMode = null
    }
    activeDef = null
  }

  function getActive() {
    return activeMode ? { instance: activeMode, def: activeDef } : null
  }

  // 设置菜单选项列表（按 order 排序）
  function getModeOptions() {
    return MODES.slice().sort(function (a, b) { return a.order - b.order }).map(function (def) {
      return { id: def.id, label: def.label, majorId: def.majorId }
    })
  }

  window.FoliaRegistry = {
    MODES: MODES,
    VENDOR_LIBS: VENDOR_LIBS,
    byId: byId,
    resolveId: resolveId,
    switchMode: switchMode,
    previewCreate: previewCreate,
    destroyActive: destroyActive,
    getActive: getActive,
    getModeOptions: getModeOptions,
    loadScript: loadScript
  }
})()
