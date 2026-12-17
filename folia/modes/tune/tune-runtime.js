// 调谐运行时：移植自 folia-major src/components/visualizer/tune/runtime.ts
// 景物按终端节奏（SCENE_FPS）重绘、整格移动；歌词横幅是每帧按小数位置滑动的精灵。场景时钟跨歌保留，
// 歌词跟随播放时钟。上游的 Pixi ticker 自转改为插件 bridge 的帧驱动（入口 tick 每帧调 runtime.tick）：
//   - 暂停时对应上游 app.stop()：不推进场景时钟，只在时间变化时重排歌词并渲染（暂停拖进度能跟上）；
//   - 上游 MotionValue（currentTime / audioPower.get() / audioBands.*.get()）→ 入口每帧写入的普通字段；
//   - 上游 beatFxLive（beat_this 节拍表）→ 插件 FoliaBeatFx（实时检测的节拍事件同形）；智能动感关闭时
//     与上游一致地退回低音起音估拍；
//   - useVisualizerSongCommit 的切歌滞后门 → 入口按 seed/歌词签名调用 swap；
//   - 字体资源：上游打包器 ?url import → 插件相对资源地址 assets/tune/fusion-pixel-10px.fpx。
(function () {
  'use strict'

  var GridMod = window.FoliaTuneGrid
  var Mood = window.FoliaTuneMood
  var Pet = window.FoliaTunePet
  var Stage = window.FoliaTuneStage
  var Scenes = window.FoliaTuneScenes
  var Decorations = window.FoliaTuneDecorations
  var Effects = window.FoliaTuneEffects
  var Tricks = window.FoliaTuneTricks
  var Keywords = window.FoliaTuneKeywords
  var Lyrics = window.FoliaTuneLyrics
  var LyricLayer = window.FoliaTuneLyricLayer
  var Display = window.FoliaTuneDisplay
  var SeedHash = window.FoliaSeedHash
  var ColorMix = window.FoliaColorMix

  var SCENE_FPS = 30
  /** 场景编号与上游 tuning.ts 的顺序一致：飞行 0、山丘 1、屋里 2、雪地 3。 */
  var SCENES = ['flight', 'hills', 'room', 'snow']
  var FONT_URL = 'assets/tune/fusion-pixel-10px.fpx'
  var BEAT_EFFECT_ID = 'tune.actorBeat'

  /** 自动模式下由歌曲挑场景；固定选择跨歌保持。 */
  function sceneId(song, choice) {
    if (choice === 'auto' || !choice) return SeedHash.hashVisualizerSeed(String(song.seed)) % SCENES.length
    var at = SCENES.indexOf(choice)
    return at >= 0 ? at : 0
  }

  function channels(color, fallback) {
    var parsed = ColorMix.parseColorChannels(color)
    return parsed ? [parsed.r / 255, parsed.g / 255, parsed.b / 255] : fallback
  }

  /** 主题的纸色与墨色；纸色亮到一定程度时 `light` 为真，强调色需要压暗。 */
  function palette(theme) {
    var paper = channels(theme.backgroundColor, [0.11, 0.11, 0.11])
    var ink = channels(theme.primaryColor, [0.87, 0.87, 0.87])
    var luma = 0.2126 * paper[0] + 0.7152 * paper[1] + 0.0722 * paper[2]
    return { paper: paper, ink: ink, light: luma > 0.5 }
  }

  /**
   * 位图子集缺少的字符，用页面的无衬线字体按位图字号画并裁到整像素：
   * 比像素字体粗糙，但比画方框可读。
   */
  function canvasGlyphs() {
    var canvas = document.createElement('canvas')
    canvas.width = 32
    canvas.height = 32
    var ctx = canvas.getContext('2d', { willReadFrequently: true })
    return function (char, rows, baseline) {
      if (!ctx || rows > 32) return null
      ctx.clearRect(0, 0, 32, 32)
      ctx.font = baseline + 'px sans-serif'
      ctx.textBaseline = 'alphabetic'
      ctx.fillStyle = '#fff'
      ctx.fillText(char, 0, baseline)
      var width = Math.min(16, Math.max(1, Math.round(ctx.measureText(char).width)))
      var data = ctx.getImageData(0, 0, 16, rows).data
      var masks = []
      for (var y = 0; y < rows; y += 1) {
        var mask = 0
        for (var x = 0; x < width; x += 1) {
          if (data[(y * 16 + x) * 4 + 3] > 110) mask |= 0x8000 >>> x
        }
        masks.push(mask)
      }
      var any = false
      for (var i = 0; i < masks.length; i += 1) { if (masks[i]) { any = true; break } }
      return any ? { width: width + 1, rows: masks } : null
    }
  }

  // ===== 场景显示（shownScene.ts）：自动模式下歌曲挑了哪一幕，供「自动 → 下一幕」快速切换用 =====
  // 玩家页面与样式窗口预览可能同时有运行时；玩家页面优先，同类取最新上报。
  var shown = new Map()
  function reportShownScene(owner, scene, preview) {
    shown.delete(owner)
    shown.set(owner, { scene: scene, preview: preview })
  }
  function withdrawShownScene(owner) {
    shown.delete(owner)
  }
  function getShownScene() {
    var latest = null
    var latestPreview = null
    shown.forEach(function (entry) {
      if (entry.preview) latestPreview = entry.scene
      else latest = entry.scene
    })
    return latest !== null ? latest : latestPreview
  }

  /**
   * 创建调谐运行时。
   * host：挂载容器；song：{ seed, lines }；read()：返回当前帧属性（theme/currentTime/currentLineIndex/
   * lines/audioPower/audioBands/paused/showText/character/scene/keywordColors/transparent/
   * lyricsFontScale/reserveTop/staticMode/isPreviewMode 等）。
   */
  function createRuntime(host, song, read) {
    var pixi = window.PIXI
    if (!pixi) return Promise.reject(new Error('Tune requires Pixi'))
    return fetch(FONT_URL).then(function (response) {
      if (!response.ok) throw new Error('Tune: font ' + response.status)
      return response.arrayBuffer()
    }).then(function (bytes) {
      var font = Lyrics.pixelFont(bytes, canvasGlyphs())
      try {
        if (pixi.GlProgram && pixi.GlProgram.defaultOptions) {
          pixi.GlProgram.defaultOptions.preferredFragmentPrecision = 'highp'
        }
      } catch (e) { /* 版本没有该 API 时忽略 */ }
      var resolution = Math.min(2, window.devicePixelRatio || 1)
      var app = new pixi.Application()
      var initW = Math.max(1, host.clientWidth || 1)
      var initH = Math.max(1, host.clientHeight || 1)
      return app.init({
        width: initW,
        height: initH,
        backgroundAlpha: 0,
        antialias: false,
        useBackBuffer: false,
        powerPreference: 'high-performance',
        resolution: resolution,
        autoDensity: false,
        preference: 'webgl',
        autoStart: false,
        sharedTicker: false
      }).then(function () {
        // 网格着色器只有 GLSL：拿不到 WebGL 就放弃（入口落到兜底文字）
        var webglType = pixi.RendererType ? pixi.RendererType.WEBGL : 1
        var isWebgl = (app.renderer && app.renderer.name === 'webgl') || (app.renderer && app.renderer.type === webglType)
        if (!isWebgl) {
          app.destroy({ removeView: true })
          throw new Error('Tune requires WebGL')
        }
        return mountRuntime(pixi, app, host, song, read, font)
      })
    })
  }

  function mountRuntime(pixi, app, host, song, read, font) {
    var canvas = app.canvas
    canvas.style.cssText = 'width:100%;height:100%;display:block'
    var elapsed = 0
    // 角色脚本时钟：情绪把走路按住（安静段）时不走
    var walk = 0
    var holding = false
    var mood = Mood.createMood()
    var cues = Mood.lyricCues(song.lines)
    // 音乐之间的小动作（pet.js）：走场景时钟，按歌播种
    var pet = Pet.createPet(SeedHash.hashVisualizerSeed(String(song.seed) + ':pet'))
    var doingNow = null
    var petNow = 0
    var since = Infinity
    var seed = song.seed
    var current = song
    var scene = sceneId(song, read().scene)
    var previous = scene
    var changed = -Infinity
    var owner = {}
    reportShownScene(owner, scene, read().isPreviewMode === true)
    /** 溶解到另一幕；同一幕不打断继续画。 */
    function pick(next) {
      if (next === scene) return
      previous = scene
      scene = next
      changed = performance.now()
      reportShownScene(owner, scene, read().isPreviewMode === true)
    }
    var prepared = Lyrics.prepareLyrics(song.lines, font)
    var grid
    var back
    var view
    var lyrics
    var plan
    var key = ''
    var theme
    var colors
    var tones
    var keyed = true
    var lastPausedNow = NaN

    /**
     * 本场景帧的情绪与小动作：要画的姿势（小动作叠在情绪姿势上）、小动作本身、拍子计数以及是否停步。
     */
    function feel(props, now, dt) {
      var calm = props.theme.animationIntensity === 'calm'
      var at = Stage.actAt(scene, walk)
      var act = at.act
      var left = at.left
      var moved = pace(props, now, dt, act)
      // seek（情绪也这样处理）：收掉小动作，重新看进度条下的那一行
      if (now < petNow - 0.5 || now > petNow + 3) pet.seek()
      petNow = now
      var hands = act === 'listen' || act === 'look'
      var index = props.currentLineIndex
      var sung = index >= 0 && index < current.lines.length ? current.lines[index] : null
      var trick = pet.step({
        dt: props.paused ? 0 : dt,
        act: act,
        left: left,
        standing: moved.kind !== 'sit',
        // 音乐自己的动作（画在哪里）：在角色蹦跳处（自由停靠点、吉他）跳，手空着的地方挥手与指
        busy: moved.pose.air > 0
          || ((hands || act === 'guitar') && moved.kind === 'jump')
          || (hands && (moved.kind === 'wave' || moved.pose.arms === 'point')),
        calm: calm,
        still: Boolean(props.staticMode),
        character: props.character,
        line: sung && now >= sung.startTime && now < sung.endTime ? { index: index, text: sung.fullText } : null
      })
      doingNow = trick
      return Object.assign({}, moved, { pose: Tricks.perform(moved.pose, trick, hands), trick: trick })
    }

    /** 只有情绪：音乐的与歌词的动作。 */
    function pace(props, now, dt, act) {
      if (props.staticMode) return { pose: Mood.REST, beat: 0, hold: false, kind: 'idle' }
      // 角色随拍开：用节拍表（智能动感）的拍与强度（强度 0 时脚不离地）；关掉或未就绪：按低音起音估拍、按全高跳。
      // 换歌清空的节拍表算作没有。
      var bf = window.FoliaBeatFx
      var setting = bf ? bf.getEffectSettings(BEAT_EFFECT_ID) : null
      var playing = Boolean(bf && bf.isReady() && bf.smartBeatActive() && setting && setting.on)
      var events = playing ? bf.getEvents() : null
      var heardInfo = playing ? bf.getHeard() : null
      var power = Number(props.audioPower) || 0
      var bass = props.audioBands && typeof props.audioBands.bass === 'number' ? props.audioBands.bass : 0
      return mood.step({
        now: now,
        dt: props.paused ? 0 : dt,
        power: power * 255,
        bass: bass * 255,
        signal: true,
        beats: events && events.length > 1 ? events : null,
        heard: playing ? (heardInfo && heardInfo.time !== null && heardInfo.time !== undefined ? heardInfo.time : now) : now,
        lift: playing ? setting.strength : 1,
        calm: props.theme.animationIntensity === 'calm'
      }, cues, act)
    }

    function frame(sceneToo, dt) {
      if (dt === undefined) dt = 0
      var props = read()
      var now = Math.max(0, Number(props.currentTime) || 0)
      if (props.theme !== theme || props.keywordColors !== keyed) {
        theme = props.theme
        keyed = props.keywordColors !== false
        colors = palette(theme)
        tones = Keywords.keywordTones(theme, current.lines, colors.paper, colors.ink, keyed)
      }
      var showing = props.showText !== false
      var layout = showing ? Lyrics.layoutLyrics(plan, grid.cols, now, props.currentLineIndex) : []
      if (sceneToo) {
        if (props.paused || props.staticMode) changed = -Infinity
        var progress = (performance.now() - changed) / 800
        var felt = feel(props, now, dt)
        holding = felt.hold
        var actor = Scenes.drawScene(grid, scene, elapsed, walk, felt.pose, felt.trick)
        Decorations.decorate(grid, actor, props.character)
        Effects.drawEffects(grid, actor, props.character, felt.beat)
        if (progress < 1) {
          // 姿势取新场景的剧本动作：旧场景的角色只是站着
          var old = Scenes.drawScene(back, previous, elapsed, walk, Mood.REST)
          Decorations.decorate(back, old, props.character)
          grid.wipe(back, progress)
          if (progress < 0.5) actor = old
        }
        // 留得比横幅飘到下一场景帧所需的格数更宽，保证清掉的地方没有残余
        Lyrics.clearLyrics(grid, layout, plan.height, 1 + Math.ceil(plan.speed / SCENE_FPS))
        if (view) view.draw(actor, felt.beat, colors, Boolean(props.transparent), props.character)
      }
      var width = app.screen.width
      var height = app.screen.height
      if (lyrics) lyrics.draw(layout, plan.height, width / grid.cols, height / grid.rows, tones)
    }

    function tick(dtSec) {
      var props = read()
      if (props.paused) {
        // 暂停：与上游 app.stop() 等价，不推进时钟；时间变了（拖进度）才重排并画一帧
        if (props.currentTime !== lastPausedNow) {
          lastPausedNow = props.currentTime
          refresh()
        }
        return
      }
      lastPausedNow = NaN
      since += dtSec
      var due = since >= 1 / SCENE_FPS - 0.004
      var dt = 0
      if (due) {
        dt = since === Infinity ? 0 : since
        if (!props.staticMode) {
          elapsed += dt
          if (!holding) walk += dt
        }
        since = 0
      }
      frame(due, dt)
      app.render()
    }

    function refresh() {
      var props = read()
      pick(sceneId(current, props.scene))
      var w = Math.max(1, host.clientWidth || 1)
      var h = Math.max(1, host.clientHeight || 1)
      var themeWeight = props.theme && Number(props.theme.fontWeight)
      var weight = themeWeight >= 100 && themeWeight <= 900 ? Math.round(themeWeight) : 500
      var scale = Math.min(1.35, Math.max(0.65, props.lyricsFontScale === undefined || props.lyricsFontScale === null ? 1 : props.lyricsFontScale))
      var cell = Math.max(w / 380, h / 360, Math.min(w, h) * scale / 120)
      var cols = Math.max(1, Math.round(w / cell))
      var rows = Math.max(1, Math.round(h / (2 * cell)))
      var top = Math.ceil((props.reserveTop || 0) / (h / rows))
      var next = [cols, rows, weight, top].join('/')
      var density = Math.min(2, window.devicePixelRatio || 1)
      if (w !== app.screen.width || h !== app.screen.height || density !== app.renderer.resolution) {
        app.renderer.resize(w, h, density)
      }
      if (key !== next) {
        // 先建好新的一套：中途抛错时旧的一套完整保留继续画
        var nextGrid = new GridMod.Grid(cols, rows)
        var nextPlan = Lyrics.planLyrics(prepared, nextGrid, font.height, top)
        var nextView = Display.display(pixi, app, nextGrid, weight)
        var nextLyrics
        try {
          nextLyrics = LyricLayer.lyricLayer(pixi, nextView.front)
          nextLyrics.setWeight((weight - 500) / 1000)
        } catch (error) {
          nextView.destroy()
          throw error
        }
        if (lyrics) lyrics.destroy()
        if (view) view.destroy()
        grid = nextGrid
        back = new GridMod.Grid(cols, rows)
        plan = nextPlan
        view = nextView
        lyrics = nextLyrics
        key = next
      }
      frame(true)
      app.render()
    }

    var observer = new ResizeObserver(function () {
      if (destroyed) return
      try { refresh() } catch (e) { console.warn('[FoliaModeTune] 尺寸刷新失败', e) }
    })
    var destroyed = false
    function destroy() {
      if (destroyed) return
      destroyed = true
      withdrawShownScene(owner)
      observer.disconnect()
      try {
        if (lyrics) lyrics.destroy()
        if (view) view.destroy()
      } finally {
        // 不管图层怎样，WebGL 上下文与画布都要释放
        try { app.destroy({ removeView: true }, { children: true }) } catch (e) { /* 忽略 */ }
      }
    }
    try {
      host.appendChild(canvas)
      observer.observe(host)
      refresh()
    } catch (error) {
      destroy()
      throw error
    }
    return {
      refresh: refresh,
      tick: tick,
      swap: function (next) {
        seed = next.seed
        current = next
        pick(sceneId(next, read().scene))
        prepared = Lyrics.prepareLyrics(next.lines, font)
        cues = Mood.lyricCues(next.lines)
        if (theme && colors) tones = Keywords.keywordTones(theme, next.lines, colors.paper, colors.ink, keyed)
        mood.reset()
        pet.reset(SeedHash.hashVisualizerSeed(String(next.seed) + ':pet'))
        plan = Lyrics.planLyrics(prepared, grid, font.height, Math.ceil((read().reserveTop || 0) / (app.screen.height / grid.rows)))
        refresh()
      },
      destroy: destroy
    }
  }

  window.FoliaTuneRuntime = {
    SCENE_FPS: SCENE_FPS,
    SCENES: SCENES,
    sceneId: sceneId,
    palette: palette,
    canvasGlyphs: canvasGlyphs,
    createRuntime: createRuntime,
    getShownScene: getShownScene
  }
})()
