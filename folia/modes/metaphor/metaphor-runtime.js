// 隐喻的运行时（移植自 folia-major src/components/visualizer/metaphor/createMetaphorRuntime.ts）。
// 一个 three.js 的 WebGL 上下文，建一次；换歌、换主题、换设置、暂停都就地推给它。
// 每帧两遍：字形和融球用加法混合画进墨场（半浮点离屏图），再全屏显影成纸、墨、网点和颗粒（metaphor-shaders.js）。
// 画什么只由播放时间决定：分镜表（metaphor-program.js）说这一刻是哪个 cue、哪个镜头，镜头的机位由 metaphor-camera.js 算。
// 一个 cue 一套东西（排版、图集、几何、融球规划、线稿和版面），按需建、提前一个备好，只留当前的和相邻的。
// React 对应：useVisualizerPixiHost → 入口管生命周期；MotionValue → 入口每帧 setInput；
// 自己的 rAF 循环 → 插件 bridge 的 tick 驱动（renderFrame），暂停时由 bridge 低频续帧。
(function () {
  'use strict'

  var Program = window.FoliaMetaphorProgram
  var Camera = window.FoliaMetaphorCamera
  var Figures = window.FoliaMetaphorFigures
  var Glyphs = window.FoliaMetaphorGlyphs
  var Layout = window.FoliaMetaphorLayout
  var Palette = window.FoliaMetaphorPalette
  var Shaders = window.FoliaMetaphorShaders
  var Shapes = window.FoliaMetaphorShapes
  var BeatFxMod = window.FoliaMetaphorBeatFx
  var SeedHash = window.FoliaSeedHash
  var WordColoring = window.FoliaWordColoring

  /** 注记的字在字形几何里的结束时间：着色器靠它认出注记（metaphor-shaders.js）。 */
  var NOTE_END = -100000
  /** 主题没指定字重时用的：纤细的一档（用户定的）。墨切出来本来就比字形胖一圈，细字读得更清楚。 */
  var DEFAULT_WEIGHT = 300
  /** 装饰跟着一张位移场抖多远（世界单位，「流体」是 1 时）。 */
  var WOBBLE = 0.05
  /** 提前多久把下一个 cue 备好。 */
  var PREPARE_LEAD = 2.5
  /** 备下一个 cue 最多等空闲这么久（毫秒），再久就直接建：总要赶在它开始之前。 */
  var PREPARE_IDLE_TIMEOUT = 1000
  /** 网点格子的基础大小（CSS 像素）。 */
  var DOT_SIZE = 7
  var DEG = Math.PI / 180

  /** 等页面空下来再做一件事：有 requestIdleCallback 用它（最多等 timeout），没有（WebKit）就用一个短定时器。 */
  function whenIdle(run, timeout) {
    if (typeof window.requestIdleCallback !== 'function') {
      var timer = window.setTimeout(run, 50)
      return function () { window.clearTimeout(timer) }
    }
    var idle = window.requestIdleCallback(run, { timeout: timeout === undefined ? 500 : timeout })
    return function () { window.cancelIdleCallback(idle) }
  }

  function resolveThemeFontStack() {
    if (typeof window.foliaGetLyricFontFamily === 'function') {
      var family = window.foliaGetLyricFontFamily()
      if (family) return family
    }
    return '"Inter","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif'
  }

  function resolveThemeFontWeight() {
    if (typeof window.foliaGetLyricFontWeight === 'function') return window.foliaGetLyricFontWeight(DEFAULT_WEIGHT)
    return DEFAULT_WEIGHT
  }

  function resolveLyricPixelRatio(base, scale) {
    var safeBase = Number.isFinite(base) && base > 0 ? base : 1
    var ratio = safeBase * scale
    return scale > 1 ? Math.max(safeBase, Math.min(ratio, 3)) : ratio
  }

  /** 换主题时要重排的那部分（字体、关键词、动效强度）；只改颜色不算。 */
  function themeLayoutKey(theme) {
    return [
      resolveThemeFontStack(), resolveThemeFontWeight(), theme.animationIntensity,
      (theme.wordColors || []).map(function (entry) { return entry.word + ':' + entry.color }).join(',')
    ].join('|')
  }

  function additive(material) {
    material.blending = window.THREE.CustomBlending
    material.blendEquation = window.THREE.AddEquation
    material.blendSrc = window.THREE.OneFactor
    material.blendDst = window.THREE.OneFactor
    material.blendSrcAlpha = window.THREE.OneFactor
    material.blendDstAlpha = window.THREE.OneFactor
    material.depthTest = false
    material.depthWrite = false
    material.transparent = true
    material.side = window.THREE.DoubleSide
    return material
  }

  /**
   * 构造函数。
   * options: { host, song:{seed,lines,title}, theme, tuning, renderScale, paused, showText, seeThrough, onContextLost, previewMode }
   */
  class MetaphorRuntime {
    static async create(options) {
      var runtime = new MetaphorRuntime(options)
      try {
        // 主题字体可能还在路上：等它一小会儿，免得第一句用回退字体画出来再整个换掉
        if (!runtime.fontReady) await Promise.race([document.fonts.ready, new Promise(function (resolve) { setTimeout(resolve, 400) })])
        runtime.fontReady = runtime.glyphs.fontReady()
        runtime.render()
        runtime.renderer.domElement.style.visibility = ''
      } catch (error) {
        runtime.destroy()
        throw error
      }
      return runtime
    }

    constructor(options) {
      var THREE = window.THREE
      var debugEnabled = false
      try { debugEnabled = localStorage.getItem('folia-metaphor-debug') === '1' } catch (e) { debugEnabled = false }
      this.options = options
      this.song = options.song
      this.theme = options.theme
      this.themeKey = themeLayoutKey(options.theme)
      this.tuning = options.tuning
      this.renderScale = options.renderScale
      this.paused = options.paused
      this.showText = options.showText
      this.seeThrough = Boolean(options.seeThrough)
      this.previewMode = Boolean(options.previewMode)
      this.currentTime = 0
      this.currentAudioPower = 0
      // 会抛错的两样（拿不到 2D 画布、编分镜）放在建 WebGL 上下文之前：抛了也没有上下文要收
      this.glyphs = new Glyphs.MetaphorGlyphSource(resolveThemeFontStack(), resolveThemeFontWeight())
      this.fontReady = this.glyphs.fontReady()
      this.program = this.compile()

      this.renderer = new THREE.WebGLRenderer({ antialias: false, alpha: this.seeThrough, depth: false, stencil: false, powerPreference: 'high-performance' })
      this.renderer.autoClear = false
      this.renderer.debug.checkShaderErrors = debugEnabled
      var canvas = this.renderer.domElement
      canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;visibility:hidden'
      options.host.appendChild(canvas)

      this.fieldScene = new THREE.Scene()
      this.camera = new THREE.PerspectiveCamera(32, 1, 0.05, 400)
      this.developScene = new THREE.Scene()
      this.developCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
      this.shapeData = new Float32Array(Shapes.METAPHOR_SHAPE_CAPACITY * Shapes.METAPHOR_SHAPE_STRIDE)
      this.sets = new Map()
      this.fx = { flood: 0 }
      this.shown = null
      this.width = 0
      this.height = 0
      this.pixelRatio = 1
      this.layoutAspect = 1.6
      this.disposed = false
      this.audio = 0
      this.palette = null
      this.paletteKey = ''
      this.audioRaw = false
      this.audioAt = 0
      this.debugTime = null
      this.current = -1
      this.generation = 0
      this.preparing = -1
      this.cancelPrepare = null

      // 墨场要能加过 1（几个融球叠在一起）：半浮点；这台机器画不了半浮点时退回 8 位，叠多了会封顶，画面只是略平
      var floatTarget = this.renderer.extensions.has('EXT_color_buffer_float') || this.renderer.extensions.has('EXT_color_buffer_half_float')
      this.fieldTarget = new THREE.WebGLRenderTarget(1, 1, {
        type: floatTarget ? THREE.HalfFloatType : THREE.UnsignedByteType,
        format: THREE.RGBAFormat,
        // 第二张是强调色的墨的颜色（metaphor-shaders.js 的 uTint）
        count: 2,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false
      })

      this.glyphMaterial = additive(new THREE.ShaderMaterial({
        vertexShader: Shaders.METAPHOR_GLYPH_VERTEX,
        fragmentShader: Shaders.METAPHOR_GLYPH_FRAGMENT,
        uniforms: { uAtlas: { value: null }, uTime: { value: 0 }, uReveal: { value: 1 }, uMelt: { value: 0 }, uPop: { value: 1 }, uShakeTime: { value: 0 }, uWobble: { value: WOBBLE } }
      }))
      this.shapeMaterial = additive(new THREE.ShaderMaterial({
        vertexShader: Shaders.METAPHOR_SHAPE_VERTEX,
        fragmentShader: Shaders.METAPHOR_SHAPE_FRAGMENT,
        uniforms: { uTime: { value: 0 }, uWobble: { value: WOBBLE }, uAccent: { value: new THREE.Vector3() } }
      }))

      this.shapeGeometry = new THREE.InstancedBufferGeometry()
      this.shapeGeometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
      this.shapeGeometry.setIndex([0, 1, 2, 0, 2, 3])
      this.shapeBuffer = new THREE.InstancedInterleavedBuffer(this.shapeData, Shapes.METAPHOR_SHAPE_STRIDE)
      this.shapeBuffer.setUsage(THREE.DynamicDrawUsage)
      this.shapeGeometry.setAttribute('iPos', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 2, 0))
      this.shapeGeometry.setAttribute('iScale', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 2, 2))
      this.shapeGeometry.setAttribute('iRot', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 1, 4))
      this.shapeGeometry.setAttribute('iMix', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 3, 5))
      this.shapeGeometry.setAttribute('iShape', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 1, 8))
      this.shapeGeometry.setAttribute('iParam', new THREE.InterleavedBufferAttribute(this.shapeBuffer, 1, 9))
      this.shapeGeometry.instanceCount = 0
      var shapeMesh = new THREE.Mesh(this.shapeGeometry, this.shapeMaterial)
      shapeMesh.frustumCulled = false
      this.fieldScene.add(shapeMesh)

      this.developMaterial = new THREE.ShaderMaterial({
        vertexShader: Shaders.METAPHOR_DEVELOP_VERTEX,
        fragmentShader: Shaders.METAPHOR_DEVELOP_FRAGMENT,
        blending: THREE.NoBlending,
        depthTest: false,
        depthWrite: false,
        uniforms: {
          uField: { value: this.fieldTarget.textures[0] },
          uTint: { value: this.fieldTarget.textures[1] },
          uRes: { value: new THREE.Vector2(1, 1) },
          uPixelRatio: { value: 1 },
          uTime: { value: 0 },
          uFlow: { value: 1 },
          uGrain: { value: 1 },
          uDot: { value: DOT_SIZE },
          uAngle: { value: 0.5 },
          uFlood: { value: 0 },
          uInvert: { value: 0 },
          uSeed: { value: 0 },
          uSeeThrough: { value: this.seeThrough ? 1 : 0 },
          uPaper: { value: new THREE.Vector3() },
          uInk: { value: new THREE.Vector3() },
          uAccent: { value: new THREE.Vector3() },
          uTone: { value: new THREE.Vector3() }
        }
      })
      // 一个盖住全屏的三角形
      this.developGeometry = new THREE.BufferGeometry()
      this.developGeometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
      var developMesh = new THREE.Mesh(this.developGeometry, this.developMaterial)
      developMesh.frustumCulled = false
      this.developScene.add(developMesh)

      this.applyPalette()

      this.handleContextLost = this.handleContextLost.bind(this)
      this.handleFontsLoaded = this.handleFontsLoaded.bind(this)
      canvas.addEventListener('webglcontextlost', this.handleContextLost)
      document.fonts.addEventListener('loadingdone', this.handleFontsLoaded)
      this.resizeObserver = new ResizeObserver(() => this.resize())
      this.resizeObserver.observe(options.host)
      this.resize()

      // 调试钩子：localStorage 开关打开后才挂（CDP 验证 renderAt / shotAt 用）
      if (debugEnabled && !window.__metaphorDebug) {
        window.__metaphorDebug = {
          renderAt: (seconds) => {
            this.debugTime = seconds
            this.render()
          },
          program: () => this.program,
          shotAt: (seconds) => {
            var cueIndex = Program.findMetaphorCue(this.program, seconds)
            var cue = this.program.cues[cueIndex]
            var shot = Program.findMetaphorShot(cue, Program.resolveMetaphorCueTime(cue, seconds))
            return { cue: cueIndex, kind: shot.kind, transition: cue.transition, invert: shot.invert }
          },
          runtime: this
        }
      }
    }

    swapSong(song) {
      this.song = song
      this.rebuildProgram()
    }

    setTheme(theme) {
      var key = themeLayoutKey(theme)
      this.theme = theme
      this.applyPalette()
      if (key !== this.themeKey) {
        this.themeKey = key
        if (this.glyphs.setFont(resolveThemeFontStack(), resolveThemeFontWeight())) this.fontReady = this.glyphs.fontReady()
        this.rebuildProgram()
      }
    }

    setTuning(tuning) {
      var previous = this.tuning
      this.tuning = tuning
      // 切镜头的快慢、反相、转场是编进分镜表的；融球的多少是每个 cue 的规划里的
      if (previous.cutPace !== tuning.cutPace || previous.negative !== tuning.negative || previous.transitions !== tuning.transitions) this.rebuildProgram()
      else if (previous.blobs !== tuning.blobs || previous.keywordColors !== tuning.keywordColors) this.clearSets()
      if (previous.flip !== tuning.flip) this.applyPalette()
    }

    /** 分辨率倍数变了：就地换画布和墨场的尺寸，不重建上下文。 */
    setRenderScale(scale) {
      if (scale === this.renderScale) return
      this.renderScale = scale
      this.resize()
    }

    setShowText(show) {
      this.showText = show
    }

    setPlayback(paused) {
      this.paused = paused
    }

    /** 入口每帧调用：把播放时间和音量推给运行时，然后画一帧。 */
    setInput(time, audioPower, paused) {
      if (Number.isFinite(time)) this.currentTime = Math.max(0, time)
      if (Number.isFinite(audioPower)) this.currentAudioPower = audioPower
      if (paused !== undefined) this.paused = Boolean(paused)
    }

    renderFrame() {
      this.render()
    }

    destroy() {
      if (this.disposed) return
      this.disposed = true
      this.resizeObserver.disconnect()
      document.fonts.removeEventListener('loadingdone', this.handleFontsLoaded)
      var canvas = this.renderer.domElement
      canvas.removeEventListener('webglcontextlost', this.handleContextLost)
      this.clearSets()
      this.shapeGeometry.dispose()
      this.developGeometry.dispose()
      this.glyphMaterial.dispose()
      this.shapeMaterial.dispose()
      this.developMaterial.dispose()
      this.fieldTarget.dispose()
      this.renderer.dispose()
      this.renderer.forceContextLoss()
      canvas.remove()
      if (window.__metaphorDebug && window.__metaphorDebug.runtime === this) delete window.__metaphorDebug
    }

    handleContextLost(event) {
      event.preventDefault()
      if (this.disposed) return
      this.options.onContextLost()
    }

    // 别的字体加载完也会触发：只在主题字体刚变成可用时重排（之前画的是回退字体）
    handleFontsLoaded() {
      if (this.disposed) return
      var ready = this.glyphs.fontReady()
      var arrived = ready && !this.fontReady
      this.fontReady = ready
      if (!arrived) return
      this.glyphs.clear()
      this.clearSets()
    }

    compile() {
      return Program.compileMetaphorProgram(this.song.lines, {
        seed: this.song.seed,
        title: this.song.title,
        cutPace: this.tuning.cutPace,
        negative: this.tuning.negative,
        transitions: this.tuning.transitions,
        intensity: this.theme.animationIntensity
      })
    }

    rebuildProgram() {
      this.program = this.compile()
      this.clearSets()
    }

    applyPalette() {
      var palette = Palette.resolveMetaphorPalette(this.theme, this.tuning.flip)
      var uniforms = this.developMaterial.uniforms
      uniforms.uPaper.value.fromArray(palette.paper)
      uniforms.uInk.value.fromArray(palette.ink)
      uniforms.uAccent.value.fromArray(palette.accent)
      this.shapeMaterial.uniforms.uAccent.value.fromArray(palette.accent)
      // 关键字的颜色是按纸和墨校过的，写在那个 cue 的几何里：纸墨变了只重建有关键字的（关键字着色关着时一个都没有）
      var key = palette.paper.concat(palette.ink, palette.accent).join(',')
      if (this.palette && key !== this.paletteKey) this.dropSets(function (set) { return set.tinted })
      this.paletteKey = key
      this.palette = palette
      uniforms.uTone.value.fromArray(palette.tone)
    }

    resize() {
      // 量排版尺寸，不量 getBoundingClientRect：样式小图把大舞台缩小了画，量到的会是缩小后的尺寸
      var width = this.options.host.clientWidth
      var height = this.options.host.clientHeight
      if (width < 1 || height < 1) return
      var pixelRatio = resolveLyricPixelRatio(Math.min(2, window.devicePixelRatio || 1), this.renderScale)
      if (width === this.width && height === this.height && pixelRatio === this.pixelRatio) return
      this.width = width
      this.height = height
      this.pixelRatio = pixelRatio
      this.renderer.setPixelRatio(pixelRatio)
      this.renderer.setSize(width, height, false)
      var pixelWidth = Math.max(1, Math.round(width * pixelRatio))
      var pixelHeight = Math.max(1, Math.round(height * pixelRatio))
      this.fieldTarget.setSize(pixelWidth, pixelHeight)
      this.developMaterial.uniforms.uRes.value.set(pixelWidth, pixelHeight)
      this.developMaterial.uniforms.uPixelRatio.value = pixelRatio
      this.camera.aspect = width / height
      // 线稿是按画面的宽高比摆的：比例变了不少（横竖互换、拉成长条）就重摆
      if (Math.abs(Math.log(width / height / this.layoutAspect)) > 0.25) {
        this.layoutAspect = width / height
        this.clearSets()
      }
    }

    disposeSet(set) {
      if (set.mesh) {
        this.fieldScene.remove(set.mesh)
        set.mesh.geometry.dispose()
      }
      if (set.texture) set.texture.dispose()
      if (this.shown === set) this.shown = null
    }

    clearSets() {
      this.dropSets(function () { return true })
    }

    /** 拆掉符合条件的那几套；等着空闲时备的那一套也撤掉（它是按拆之前的样子排的）。 */
    dropSets(which) {
      var self = this
      this.sets.forEach(function (set, index) {
        if (!which(set)) return
        self.disposeSet(set)
        self.sets.delete(index)
      })
      this.generation += 1
      if (this.cancelPrepare) this.cancelPrepare()
      this.cancelPrepare = null
      this.preparing = -1
    }

    /**
     * 等页面空下来再备下一个 cue 的那一套：画字形图集（每个新字一次光栅化、回读和十二遍模糊）不占画帧的时间。
     * 空闲来之前换了分镜、清过、或者拖走了，就不建了（建了会把正在画的那套挤掉）；来不及备的到时候在画帧里现建。
     */
    prepare(cueIndex) {
      if (this.preparing === cueIndex) return
      if (this.cancelPrepare) this.cancelPrepare()
      this.preparing = cueIndex
      var self = this
      var generation = this.generation
      this.cancelPrepare = whenIdle(function () {
        self.cancelPrepare = null
        self.preparing = -1
        if (self.disposed || generation !== self.generation || cueIndex !== self.current + 1 || self.sets.has(cueIndex)) return
        self.ensureSet(cueIndex)
      }, PREPARE_IDLE_TIMEOUT)
    }

    /** 一个 cue 的那套东西：排版、图集、几何、融球规划。 */
    buildSet(cueIndex) {
      var cue = this.program.cues[cueIndex]
      var rng = SeedHash.createVisualizerRng('metaphor:' + this.song.seed + ':' + cueIndex)
      var line = cue.lineIndex >= 0 ? this.song.lines[cue.lineIndex] : null
      var tokens = line ? Layout.buildMetaphorTokens(line) : cue.text ? Layout.buildMetaphorTextTokens(cue.text, cue.start - 10) : []
      var self = this
      var layout = tokens.some(function (token) { return !token.space })
        ? Layout.buildMetaphorLayout({
          tokens: tokens, composition: cue.composition, measure: this.glyphs.measure, rng: rng,
          tints: line ? this.keywordTints(tokens) : undefined
        })
        : { composition: 'block', glyphs: [], words: [], bounds: Camera.METAPHOR_EMPTY_STAGE }
      var interlude = cue.lineIndex < 0
      var blobs = Shapes.planMetaphorShapes(layout.bounds, rng, this.tuning.blobs, interlude)
      var collisions = Shapes.planMetaphorCollisions(layout.bounds, rng, this.collisionTimes(cue, layout, rng), this.tuning.blobs, interlude)
      var backdrop = Figures.planMetaphorBackdrop(layout.bounds, rng, this.tuning.blobs, interlude, { index: cue.lineIndex + 1, time: cue.singStart })
      var figures = Figures.planMetaphorFigures(layout.bounds, rng, this.tuning.blobs, interlude, this.layoutAspect)
      // 版面的网点在最底下，线稿在最上面（都是加法，先后不影响结果，只是容量满了先丢后面的）；小墨滴的 parent 跟着挪
      var shapes = Shapes.joinMetaphorShapes(backdrop.shapes, blobs, figures.shapes)
      var notes = Figures.layoutMetaphorNotes(backdrop.notes.concat(figures.notes), this.glyphs.measureNote)
      // 字形几何里先是歌词的字，后面是注记的字（注记的开始时间是它冒出来的时刻，结束时间是 NOTE_END）
      var entries = layout.glyphs.map(function (glyph) {
        return { key: glyph.char, x: glyph.x, y: glyph.y, size: glyph.size, rot: glyph.rot, t0: glyph.t0, t1: glyph.t1, accent: glyph.accent, tint: glyph.tint, seed: glyph.seed }
      }).concat(notes.map(function (note) {
        return {
          key: Glyphs.METAPHOR_NOTE_PREFIX + note.char, x: note.x, y: note.y, size: note.size, rot: note.rot,
          t0: cue.start + note.born, t1: NOTE_END, accent: false, tint: null, seed: rng()
        }
      }))
      if (entries.length === 0) return { layout: layout, shapes: shapes, collisions: collisions, mesh: null, texture: null, tinted: false }

      var atlas = Glyphs.buildMetaphorAtlas(this.glyphs, entries.map(function (entry) { return entry.key }))
      var THREE = window.THREE
      var texture = new THREE.DataTexture(atlas.data, atlas.width, atlas.height, THREE.RGBAFormat, THREE.UnsignedByteType)
      texture.minFilter = THREE.LinearMipmapLinearFilter
      texture.magFilter = THREE.LinearFilter
      texture.generateMipmaps = true
      texture.needsUpdate = true

      var count = entries.length
      var positions = new Float32Array(count * 12)
      var offsets = new Float32Array(count * 8)
      var uvs = new Float32Array(count * 8)
      var times = new Float32Array(count * 8)
      var metas = new Float32Array(count * 12)
      var tints = new Float32Array(count * 12)
      var palette = this.palette || Palette.resolveMetaphorPalette(this.theme, this.tuning.flip)
      var tintCache = new Map()
      var tintOf = function (color) {
        if (!color) return palette.accent
        var rgb = tintCache.get(color)
        if (!rgb) {
          rgb = Palette.resolveMetaphorKeywordColor(color, palette)
          tintCache.set(color, rgb)
        }
        return rgb
      }
      var indices = []
      // 四个角：左下、右下、右上、左上
      var CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
      entries.forEach(function (glyph, index) {
        var half = (glyph.size * Glyphs.METAPHOR_GLYPH_WORLD) / 2
        var cos = Math.cos(glyph.rot)
        var sin = Math.sin(glyph.rot)
        var rect = atlas.rects.get(glyph.key) || [0, 0, 0, 0]
        var u0 = rect[0], v0 = rect[1], u1 = rect[2], v1 = rect[3]
        var tint = tintOf(glyph.tint)
        CORNERS.forEach(function (cornerPoint, corner) {
          var cx = cornerPoint[0]
          var cy = cornerPoint[1]
          var vertex = index * 4 + corner
          positions.set([glyph.x, glyph.y, 0], vertex * 3)
          offsets.set([(cx * cos - cy * sin) * half, (cx * sin + cy * cos) * half], vertex * 2)
          // 图集数据的第一行是字的上沿
          uvs.set([cx < 0 ? u0 : u1, cy > 0 ? v0 : v1], vertex * 2)
          times.set([glyph.t0, glyph.t1], vertex * 2)
          metas.set([glyph.seed, glyph.accent ? 1 : 0, glyph.size], vertex * 3)
          tints.set(tint, vertex * 3)
        })
        indices.push(index * 4, index * 4 + 1, index * 4 + 2, index * 4, index * 4 + 2, index * 4 + 3)
      })
      var geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      geometry.setAttribute('aOffset', new THREE.BufferAttribute(offsets, 2))
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
      geometry.setAttribute('aTime', new THREE.BufferAttribute(times, 2))
      geometry.setAttribute('aMeta', new THREE.BufferAttribute(metas, 3))
      geometry.setAttribute('aTint', new THREE.BufferAttribute(tints, 3))
      geometry.setIndex(indices)
      var mesh = new THREE.Mesh(geometry, this.glyphMaterial)
      mesh.frustumCulled = false
      return { layout: layout, shapes: shapes, collisions: collisions, mesh: mesh, texture: texture, tinted: layout.glyphs.some(function (glyph) { return glyph.accent }) }
    }

    /**
     * 一句歌词每个 token 的关键字颜色（不是关键字的是 null）。匹配走各样式共用的 wordColoring：中日韩按短语包含、英文按词。
     * 「关键字着色」关着、主题没有关键字时全是 null。
     */
    keywordTints(tokens) {
      var matchers = WordColoring.prepareWordColorMatchers(this.theme.wordColors, this.tuning.keywordColors)
      var none = tokens.map(function () { return null })
      if (matchers.length === 0) return none
      var ranges = WordColoring.buildWordColorRangesFromMatchers(tokens.map(function (token) { return token.text }).join(''), matchers)
      if (ranges.length === 0) return none
      var offset = 0
      var spans = tokens.map(function (token, index) {
        var span = { key: String(index), timed: !token.space, startOffset: offset, endOffset: offset + token.text.length }
        offset += token.text.length
        return span
      })
      var colors = WordColoring.resolveTokenColorMap(spans, ranges)
      return tokens.map(function (_, index) { return colors.get(String(index)) || null })
    }

    /** 一个 cue 里哪几个时刻对撞：歌词是隔几个词挑一个词的开唱时刻（卡在词上），间奏是隔几秒一次。 */
    collisionTimes(cue, layout, rng) {
      if (cue.lineIndex >= 0) {
        var seen = {}
        var onsets = []
        layout.words.forEach(function (word) {
          if (!seen[word.t0]) { seen[word.t0] = true; onsets.push(word.t0) }
        })
        onsets.sort(function (a, b) { return a - b })
        var first = Math.floor(rng() * Math.min(3, onsets.length))
        return onsets.filter(function (_, index) { return index >= first && (index - first) % 3 === 0 }).slice(0, 3)
      }
      var times = []
      var end = cue.loop > 0 ? cue.start + cue.loop : cue.end
      // 循环的 cue 里，最后一次的碎片要在折回去之前散完
      for (var at = cue.start + Shapes.METAPHOR_COLLISION_APPROACH; at < end - Shapes.METAPHOR_COLLISION_LIFE && times.length < 12; at += 5 + rng() * 4) times.push(at)
      return times
    }

    /** 挪到拍上的那组对撞。循环的 cue 时间会折回去，对不上拍，不挪。 */
    snappedCollisions(set, cue, events) {
      if (cue.loop > 0) return set.collisions
      if (!set.snapped || set.snapped.from !== events) {
        set.snapped = { from: events, collisions: BeatFxMod.snapMetaphorCollisions(set.collisions, events, cue.start) }
      }
      return set.snapped.collisions
    }

    /** 取（没有就建）一个 cue 的那套东西；只留它和前后相邻的。 */
    ensureSet(cueIndex) {
      var set = this.sets.get(cueIndex)
      var self = this
      if (!set) {
        set = this.buildSet(cueIndex)
        this.sets.set(cueIndex, set)
        this.sets.forEach(function (other, index) {
          if (Math.abs(index - cueIndex) > 1) {
            self.disposeSet(other)
            self.sets.delete(index)
          }
        })
      }
      return set
    }

    show(set) {
      if (this.shown === set) return
      if (this.shown && this.shown.mesh) this.fieldScene.remove(this.shown.mesh)
      this.shown = set
      if (set.mesh) this.fieldScene.add(set.mesh)
      this.glyphMaterial.uniforms.uAtlas.value = set.texture
    }

    sampleAudio(now) {
      var raw = this.currentAudioPower
      if (raw > 1) this.audioRaw = true
      var level = this.paused || !Number.isFinite(raw) ? 0 : Math.min(1, Math.max(0, this.audioRaw ? raw / 255 : raw))
      var dt = this.audioAt > 0 ? Math.min(0.1, (now - this.audioAt) / 1000) : 0.016
      this.audioAt = now
      this.audio += (level - this.audio) * (1 - Math.exp(-dt / (level > this.audio ? 0.3 : 0.9)))
    }

    aim(pose) {
      this.camera.fov = pose.fov
      // 永远正对画面：只有平移、远近和绕视线的滚转
      this.camera.position.set(pose.x, pose.y, pose.distance)
      this.camera.rotation.set(0, 0, pose.roll)
      this.camera.updateProjectionMatrix()
    }

    render() {
      if (this.disposed || !this.width || !this.height) return
      var still = false
      var tuning = this.tuning
      var time = this.debugTime !== null && this.debugTime !== undefined ? this.debugTime : this.currentTime
      var safeTime = Number.isFinite(time) ? Math.max(0, time) : 0
      var cueIndex = Program.findMetaphorCue(this.program, safeTime)
      var cue = this.program.cues[cueIndex]
      this.current = cueIndex
      var set = this.ensureSet(cueIndex)
      this.show(set)
      // 下一个快到了：等空闲时备好，不在画帧里建
      var following = cueIndex + 1
      if (following < this.program.cues.length && this.program.cues[following].start - safeTime < PREPARE_LEAD && !this.sets.has(following)) this.prepare(following)

      var cueTime = Program.resolveMetaphorCueTime(cue, safeTime)
      var shot = Program.findMetaphorShot(cue, cueTime)
      var fx = Camera.resolveMetaphorTransitionFx(this.program, cueIndex, safeTime, this.fx)
      var aspect = this.width / this.height
      this.aim(Camera.resolveMetaphorPose({ shot: shot, layout: set.layout, time: cueTime, aspect: aspect, motion: tuning.cameraMotion }))

      // 静态模式：字照常跟着唱，融球停在这个 cue 开头的样子，流场不动，没有转场（插件无静态模式，保留结构）
      var fluidTime = still ? cue.start : safeTime
      this.sampleAudio(performance.now())
      var audio = still ? 0 : this.audio
      var glyph = this.glyphMaterial.uniforms
      glyph.uTime.value = safeTime
      glyph.uReveal.value = Camera.resolveMetaphorReveal(cue, safeTime)
      glyph.uMelt.value = Camera.resolveMetaphorMelt(cue, safeTime)
      glyph.uPop.value = still ? 0 : 1
      if (set.mesh) set.mesh.visible = this.showText

      // 线稿一笔一笔冒出来；静态模式直接是画完的样子
      var count = Shapes.writeMetaphorShapes(set.shapes, fluidTime, audio, tuning.flow, this.shapeData, still ? Number.POSITIVE_INFINITY : safeTime - cue.start)
      if (!still) {
        if (this.showText) count = Shapes.writeMetaphorPairs(set.layout.glyphs, safeTime, this.shapeData, count)
        // 智能动感的「湮灭对撞」：对撞挪到拍上，平常的拍从对撞点放小环。没就绪、关着时走原来的那一组
        var strength = window.FoliaBeatFx && window.FoliaBeatFx.isReady() ? window.FoliaBeatFx.getEffectStrength('metaphor.annihilation') : 0
        var events = strength > 0 ? window.FoliaBeatFx.getEvents() : null
        var collisions = events ? this.snappedCollisions(set, cue, events) : set.collisions
        count = Shapes.writeMetaphorCollisions(collisions, cueTime, this.shapeData, count)
        if (events) count = BeatFxMod.writeMetaphorBeatRings(collisions, events, safeTime, cueTime - safeTime, strength, window.FoliaBeatFx.getTrackScale(), this.shapeData, count)
      }
      // 和流场一样每秒 8 格地跳
      this.shapeMaterial.uniforms.uTime.value = Math.floor(fluidTime * 8) / 8
      glyph.uShakeTime.value = Math.floor(fluidTime * 8) / 8
      glyph.uWobble.value = WOBBLE * tuning.flow
      this.shapeMaterial.uniforms.uWobble.value = WOBBLE * tuning.flow
      this.shapeGeometry.instanceCount = count
      // 只传这一帧写了的那一段
      if (count > 0) {
        this.shapeBuffer.addUpdateRange(0, count * Shapes.METAPHOR_SHAPE_STRIDE)
        this.shapeBuffer.needsUpdate = true
      }

      var develop = this.developMaterial.uniforms
      develop.uTime.value = fluidTime
      develop.uFlow.value = still ? tuning.flow * 0.5 : tuning.flow * (1 + audio * 0.6)
      develop.uGrain.value = tuning.grain
      develop.uDot.value = DOT_SIZE * tuning.halftone
      develop.uAngle.value = still ? 30 * DEG : shot.screenAngle
      develop.uFlood.value = still ? 0 : fx.flood
      develop.uInvert.value = !still && shot.invert ? 1 : 0
      develop.uSeed.value = still ? 0.37 : shot.seed

      this.renderer.setRenderTarget(this.fieldTarget)
      this.renderer.setClearColor(0x000000, 0)
      this.renderer.clear()
      this.renderer.render(this.fieldScene, this.camera)
      this.renderer.setRenderTarget(null)
      this.renderer.render(this.developScene, this.developCamera)
    }
  }

  window.FoliaMetaphorRuntime = { MetaphorRuntime: MetaphorRuntime }
})()
