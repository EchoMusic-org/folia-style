// 场景宿主：移植自 folia-major engine/SceneHost.tsx（React → 原生 DOM）。
// 职责不变：选了场景时加载它、每帧推进、把信号和事件交给场景、把借来的歌词样式与背景放进表面盒子
// （盒子里是当前歌词模式/背景的第二实例，用 previewCreate 与主实例完全隔离）。
// 没选场景 / 加载中 / 失败时都由 bridge 继续渲染用户原来的歌词样式；只有 running 时场景接管画面。
// 三层 DOM（从下到上）：带背景的表面盒 → 场景自己的盒子（pointer-events:none）→ 只有歌词的表面盒，
// 另加可选的整窗背景（behind）与整窗歌词（overlay）。
//
// 适配器（由 bridge 提供，宿主不直接读 bridge 内部）：
//   root            场景根元素
//   getProps()      { seed, songTitle, songArtist, songAlbum, coverUrl, duration,
//                     lines, currentTime, paused, audioPower, audioBands, beat,
//                     isDaylight, showText, lyricsFontScale }
//   getSongThemes() { shown, incoming } 两对亮暗主题（incoming 插件恒同 shown）
//   getPageTheme()  当前播放页主题（bridge 的 currentTheme）
//   getMode()       { id, tuning, fontScale }
//   getBackground() { id, config }
//   getReducedMotion() Boolean（「减少动态效果」的等效值）
//   buildFrameState(dt) 主页面 frameState（共享对象；宿主按表面主题浅拷贝改 theme）
//   onStatus(status)    'idle' | 'loading' | 'running' | 'failed'（bridge 据此切主实例与 CSS 门控）
(function () {
  'use strict'

  var READY_LIMIT_MS = 4000
  var MAX_FRAME_DT = 0.1

  function createSceneHost(adapter) {
    var root = adapter.root
    var status = 'idle'
    var sceneId = null
    var definition = null
    var manifest = null
    var runtime = null
    var disposed = false
    var paused = false
    var shown = false
    var attempt = 0
    var readyTimer = 0
    var lastNow = 0
    var previous = null
    var anchors = []
    var bus = null
    var look = null
    var signals = null
    var quads = new Map()
    var written = new Map()
    var box = null
    var surfaceBoxes = []   // [{ entry, el, tone, modeInstance, bgInstance, bgHostEl, theme, frame }]
    var behindEl = null
    var behindBgInstance = null
    var behindTheme = null
    var overlayEl = null
    var overlayModeInstance = null
    var overlayTheme = null
    var resizeObserver = null
    var generation = 0
    var borrowedModeId = null
    var borrowedBgId = null
    var lastSettingsJson = ''
    var startup = {}
    var startedAt = 0
    var slowestFrame = 0

    function setStatus(next) {
      status = next
      if (adapter.onStatus) adapter.onStatus(next)
    }

    function mark(step) {
      startup[step] = Math.round(performance.now() - startedAt)
    }

    function currentPreset() {
      return window.FoliaSceneTunings.getQuality(sceneId, manifest ? manifest.quality.default : 'medium')
    }

    function settingsValues() {
      var out = {}
      var fields = (manifest && manifest.settings) || []
      for (var i = 0; i < fields.length; i += 1) {
        if (fields[i] && typeof fields[i].key === 'string') out[fields[i].key] = fields[i].defaultValue
      }
      var stored = window.FoliaSceneTunings.getValues(sceneId)
      for (var key in stored) {
        if (Object.prototype.hasOwnProperty.call(stored, key)) out[key] = stored[key]
      }
      return out
    }

    function pairWithFonts() {
      return window.FoliaSceneTheme.withLyricFonts(adapter.getSongThemes().shown, adapter.getPageTheme())
    }

    function surfaceThemeOf(entry) {
      var tone = entry.tone
      var props = adapter.getProps()
      return window.FoliaSceneTheme.surfaceRendererTheme(
        { background: entry.background, tone: tone },
        adapter.getPageTheme(),
        Boolean(props.isDaylight),
        pairWithFonts()
      ).theme
    }

    function currentModeIds() {
      var mode = adapter.getMode()
      var background = adapter.getBackground()
      var modeOrder = window.FoliaRegistry.getModeOptions().map(function (option) { return option.id })
      var bgOrder = window.FoliaBackgrounds.getModeOptions().map(function (option) { return option.id })
      return {
        modeId: window.FoliaScenePlacement.resolveSceneOffered(
          function (candidate) { return window.FoliaScenePlacement.sceneOffersLyricStyle(manifest, candidate) },
          mode.id,
          modeOrder
        ),
        bgId: window.FoliaScenePlacement.resolveSceneOffered(
          function (candidate) { return window.FoliaScenePlacement.sceneOffersBackground(manifest, candidate) },
          background.id,
          bgOrder
        ),
        mode: mode,
        background: background
      }
    }

    // ---------- DOM ----------

    function surfaceEntryOf(id) {
      var surfaces = (manifest && manifest.surfaces) || []
      for (var i = 0; i < surfaces.length; i += 1) {
        if (surfaces[i].id === id) return surfaces[i]
      }
      return null
    }

    function makeSurfaceBox(id) {
      var el = document.createElement('div')
      el.className = 'folia-scene-surface'
      el.setAttribute('data-scene-surface', id)
      el.style.cssText = 'position:absolute;left:0;top:0;overflow:hidden;transform-origin:0 0;visibility:hidden;will-change:transform'
      return el
    }

    function buildDom() {
      clearDom()
      var plan = window.FoliaScenePlacement.planSceneLayers(manifest)
      var i

      if (plan.behindBackground) {
        behindEl = document.createElement('div')
        behindEl.style.cssText = 'position:absolute;inset:0;overflow:hidden'
        root.appendChild(behindEl)
      }
      // 不透明的借来内容（背景）在场景下面，场景在那里留洞；
      // 透明的借来内容（只有歌词）在场景上面。
      for (i = 0; i < plan.surfaces.length; i += 1) {
        if (!plan.surfaces[i].background) continue
        var backEntry = { id: plan.surfaces[i].id, lyrics: plan.surfaces[i].lyrics, background: true, tone: (surfaceEntryOf(plan.surfaces[i].id) || {}).tone }
        var backEl = makeSurfaceBox(backEntry.id)
        root.appendChild(backEl)
        surfaceBoxes.push({ entry: backEntry, el: backEl, tone: backEntry.tone, modeInstance: null, bgInstance: null, bgHostEl: null, theme: null, frame: null })
      }
      box = document.createElement('div')
      box.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden'
      root.appendChild(box)
      for (i = 0; i < plan.surfaces.length; i += 1) {
        if (plan.surfaces[i].background) continue
        var frontEntry = { id: plan.surfaces[i].id, lyrics: plan.surfaces[i].lyrics, background: false, tone: (surfaceEntryOf(plan.surfaces[i].id) || {}).tone }
        var frontEl = makeSurfaceBox(frontEntry.id)
        root.appendChild(frontEl)
        surfaceBoxes.push({ entry: frontEntry, el: frontEl, tone: frontEntry.tone, modeInstance: null, bgInstance: null, bgHostEl: null, theme: null, frame: null })
      }
      if (plan.overlayLyrics) {
        overlayEl = document.createElement('div')
        overlayEl.style.cssText = 'position:absolute;inset:0;overflow:hidden'
        root.appendChild(overlayEl)
      }

      box.addEventListener('webglcontextlost', onContextLost, true)
      resizeObserver = new ResizeObserver(function () {
        if (runtime && runtime.resize) {
          runtime.resize({ width: box.clientWidth, height: box.clientHeight, dpr: window.devicePixelRatio || 1 })
        }
      })
      resizeObserver.observe(box)
    }

    function clearDom() {
      while (root.firstChild) root.removeChild(root.firstChild)
      box = null
      surfaceBoxes = []
      behindEl = null
      overlayEl = null
      quads.clear()
      written.clear()
    }

    // ---------- 借来的内容（第二实例） ----------

    function destroyBorrowed() {
      var i
      for (i = 0; i < surfaceBoxes.length; i += 1) {
        destroyInstance(surfaceBoxes[i].modeInstance)
        destroyInstance(surfaceBoxes[i].bgInstance)
        surfaceBoxes[i].modeInstance = null
        surfaceBoxes[i].bgInstance = null
      }
      destroyInstance(overlayModeInstance)
      overlayModeInstance = null
      destroyInstance(behindBgInstance)
      behindBgInstance = null
      borrowedModeId = null
      borrowedBgId = null
    }

    function destroyInstance(instance) {
      if (!instance) return
      try { instance.destroy() } catch (e) { /* 单个实例销毁失败不阻塞 */ }
      var host = null
      try { host = instance.__foliaHost } catch (e) { host = null }
      if (host) loseContexts(host)
    }

    // 兜底回收：模式/背景自己的 destroy 未必碰过 WebGL 上下文；残留 canvas 逐个丢上下文。
    function loseContexts(element) {
      var canvases = element.querySelectorAll ? element.querySelectorAll('canvas') : []
      for (var i = 0; i < canvases.length; i += 1) {
        var gl = canvases[i].getContext ? (canvases[i].getContext('webgl2') || canvases[i].getContext('webgl')) : null
        var ext = gl && gl.getExtension ? gl.getExtension('WEBGL_lose_context') : null
        if (ext) ext.loseContext()
      }
    }

    async function createBorrowed() {
      var gen = generation
      var ids = currentModeIds()
      borrowedModeId = ids.modeId
      borrowedBgId = ids.bgId
      var props = adapter.getProps()
      var pair = pairWithFonts()
      var jobs = []
      var i

      // 先把表面盒子定到真实尺寸（高度按清单宽高比），第二实例 mount 时容器就有大小；
      // 此后每帧 placeSurfaces 只改 transform/visibility。
      var layoutWidth = Math.max(1, root.clientWidth || window.innerWidth || 1)
      for (i = 0; i < surfaceBoxes.length; i += 1) {
        var sized = surfaceEntryOf(surfaceBoxes[i].entry.id)
        var sizedAspect = sized && sized.aspect ? sized.aspect : 16 / 9
        surfaceBoxes[i].el.style.width = layoutWidth + 'px'
        surfaceBoxes[i].el.style.height = Math.round(layoutWidth / sizedAspect) + 'px'
      }

      function makeBackground(hostEl, entry, target) {
        var theme = surfaceThemeOf(entry)
        target.theme = theme
        return window.FoliaBackgrounds.previewCreate(ids.bgId, hostEl, {
          config: ids.background.config,
          theme: theme,
          coverUrl: props.coverUrl
        }).then(function (created) {
          created.instance.__foliaHost = hostEl
          if (gen !== generation || disposed) { destroyInstance(created.instance); return }
          target.bgInstance = created.instance
        })
      }

      function makeLyrics(hostEl, entry, target) {
        var theme = surfaceThemeOf(entry)
        target.theme = theme
        return window.FoliaRegistry.previewCreate(ids.modeId, hostEl, {
          theme: theme,
          lines: props.lines,
          fontScale: ids.mode.fontScale,
          tuning: ids.mode.tuning
        }).then(function (created) {
          created.instance.__foliaHost = hostEl
          if (gen !== generation || disposed) { destroyInstance(created.instance); return }
          target.modeInstance = created.instance
        })
      }

      for (i = 0; i < surfaceBoxes.length; i += 1) {
        var item = surfaceBoxes[i]
        if (item.entry.background) {
          item.bgHostEl = document.createElement('div')
          item.bgHostEl.style.cssText = 'position:absolute;inset:0;overflow:hidden'
          item.el.appendChild(item.bgHostEl)
          jobs.push(makeBackground(item.bgHostEl, { background: true, tone: item.tone }, item))
        }
        if (item.entry.lyrics) {
          item.modeHostEl = document.createElement('div')
          item.modeHostEl.style.cssText = 'position:absolute;inset:0;overflow:hidden'
          item.el.appendChild(item.modeHostEl)
          jobs.push(makeLyrics(item.modeHostEl, { background: item.entry.background, tone: item.tone }, item))
        }
      }
      if (behindEl) {
        behindTheme = surfaceThemeOf({ background: true, tone: undefined })
        jobs.push(window.FoliaBackgrounds.previewCreate(ids.bgId, behindEl, {
          config: ids.background.config,
          theme: behindTheme,
          coverUrl: props.coverUrl
        }).then(function (created) {
          created.instance.__foliaHost = behindEl
          if (gen !== generation || disposed) { destroyInstance(created.instance); return }
          behindBgInstance = created.instance
        }))
      }
      if (overlayEl) {
        overlayTheme = surfaceThemeOf({ background: false, tone: undefined })
        jobs.push(window.FoliaRegistry.previewCreate(ids.modeId, overlayEl, {
          theme: overlayTheme,
          lines: props.lines,
          fontScale: ids.mode.fontScale,
          tuning: ids.mode.tuning
        }).then(function (created) {
          created.instance.__foliaHost = overlayEl
          if (gen !== generation || disposed) { destroyInstance(created.instance); return }
          overlayModeInstance = created.instance
        }))
      }
      await Promise.all(jobs)
    }

    /** 轻量同步：模式/背景 id 不变时只热更主题、歌词、字号、参数与封面。 */
    function syncBorrowed() {
      if (!shown || !manifest) return
      var ids = currentModeIds()
      if (ids.modeId !== borrowedModeId || ids.bgId !== borrowedBgId) {
        rebuildBorrowed()
        return
      }
      var props = adapter.getProps()
      var pair = pairWithFonts()
      var i
      function applyMode(instance, entry) {
        if (!instance) return
        var theme = surfaceThemeOf(entry)
        try { if (instance.setTheme) instance.setTheme(theme) } catch (e) { /* 热更失败忽略 */ }
        try { if (instance.setLines) instance.setLines(props.lines) } catch (e) { /* 同上 */ }
        try { if (instance.setFontScale) instance.setFontScale(ids.mode.fontScale) } catch (e) { /* 同上 */ }
        if (ids.mode.tuning !== undefined && instance.setTuning) {
          try { instance.setTuning(ids.mode.tuning) } catch (e) { rebuildBorrowed(); return }
        }
      }
      function applyBg(instance, entry, theme) {
        if (!instance) return
        try { if (instance.setTheme) instance.setTheme(theme) } catch (e) { /* 忽略 */ }
        try { if (instance.setCoverUrl) instance.setCoverUrl(props.coverUrl) } catch (e) { /* 忽略 */ }
      }
      for (i = 0; i < surfaceBoxes.length; i += 1) {
        var item = surfaceBoxes[i]
        item.theme = surfaceThemeOf({ background: item.entry.background, tone: item.tone })
        if (item.modeInstance) applyMode(item.modeInstance, { background: item.entry.background, tone: item.tone })
        if (item.bgInstance) applyBg(item.bgInstance, null, item.theme)
      }
      if (overlayModeInstance) {
        overlayTheme = surfaceThemeOf({ background: false, tone: undefined })
        applyMode(overlayModeInstance, { background: false, tone: undefined })
      }
      if (behindBgInstance) {
        behindTheme = surfaceThemeOf({ background: true, tone: undefined })
        applyBg(behindBgInstance, null, behindTheme)
      }
    }

    function rebuildBorrowed() {
      if (!shown) return
      destroyBorrowed()
      // 清掉旧宿主元素，重建挂载点（背景 config 变化时整组重建）
      var i
      for (i = 0; i < surfaceBoxes.length; i += 1) {
        var item = surfaceBoxes[i]
        if (item.bgHostEl && item.bgHostEl.parentNode) item.bgHostEl.parentNode.removeChild(item.bgHostEl)
        if (item.modeHostEl && item.modeHostEl.parentNode) item.modeHostEl.parentNode.removeChild(item.modeHostEl)
        item.bgHostEl = null
        item.modeHostEl = null
        item.frame = null
      }
      if (overlayEl) while (overlayEl.firstChild) overlayEl.removeChild(overlayEl.firstChild)
      if (behindEl) while (behindEl.firstChild) behindEl.removeChild(behindEl.firstChild)
      createBorrowed().catch(function (error) {
        console.warn('[SceneHost] borrowed content failed', sceneId, error)
      })
    }

    /** 表面上的歌词实例（判断能否热更、批量转发用）。 */
    function collectModeInstances() {
      var list = []
      for (var i = 0; i < surfaceBoxes.length; i += 1) {
        if (surfaceBoxes[i].modeInstance) list.push(surfaceBoxes[i].modeInstance)
      }
      if (overlayModeInstance) list.push(overlayModeInstance)
      return list
    }

    /**
     * 提交调参：模式/背景 id 变了或实例支持 setTuning 就热更；
     * 不支持热更的实例（sonnet/monet/diorama/still）整组重建——对齐主页面 applyModeTuning 的语义。
     */
    function applyTuning() {
      if (!shown) return
      var ids = currentModeIds()
      if (ids.modeId !== borrowedModeId || ids.bgId !== borrowedBgId) {
        rebuildBorrowed()
        return
      }
      var instances = collectModeInstances()
      for (var i = 0; i < instances.length; i += 1) {
        if (typeof instances[i].setTuning !== 'function') {
          rebuildBorrowed()
          return
        }
      }
      syncBorrowed()
    }

    /** 拖动滑条时的草稿参数：只在所有表面实例都支持热更时应用（否则松手提交时再重建）。 */
    function applyTuningDraft(tuning) {
      if (!shown) return false
      var instances = collectModeInstances()
      if (instances.length === 0) return false
      for (var i = 0; i < instances.length; i += 1) {
        if (typeof instances[i].setTuning !== 'function') return false
      }
      try {
        for (var j = 0; j < instances.length; j += 1) instances[j].setTuning(tuning)
        return true
      } catch (e) {
        return false
      }
    }

    /** 副歌词开关转发给表面实例（町景 NEXT 全息面板等模式的显隐）。 */
    function setSubtitleEnabled(enabled) {
      var instances = collectModeInstances()
      for (var i = 0; i < instances.length; i += 1) {
        if (typeof instances[i].setSubtitleEnabled === 'function') {
          try { instances[i].setSubtitleEnabled(enabled) } catch (e) { /* 忽略 */ }
        }
      }
    }

    /** 字号缩放的草稿热更（样式窗口滑条拖动中用）。 */
    function setFontScale(value) {
      var instances = collectModeInstances()
      for (var i = 0; i < instances.length; i += 1) {
        if (typeof instances[i].setFontScale === 'function') {
          try { instances[i].setFontScale(value) } catch (e) { /* 忽略 */ }
        }
      }
    }

    function frameFor(item, base) {
      if (item.theme === base.theme) return base
      var frame = item.frame || (item.frame = {})
      for (var key in base) {
        if (Object.prototype.hasOwnProperty.call(base, key)) frame[key] = base[key]
      }
      frame.theme = item.theme
      return frame
    }

    function tickBorrowed(dt) {
      var base = adapter.buildFrameState(dt)
      var i
      for (i = 0; i < surfaceBoxes.length; i += 1) {
        var item = surfaceBoxes[i]
        if (item.modeInstance && item.modeInstance.tick) {
          try { item.modeInstance.tick(frameFor(item, base)) } catch (e) { /* 表面实例异常不拖垮场景 */ }
        }
        if (item.bgInstance && item.bgInstance.tick) {
          try { item.bgInstance.tick(base) } catch (e) { /* 同上 */ }
        }
      }
      if (overlayModeInstance && overlayModeInstance.tick) {
        var overlayItem = { theme: overlayTheme, frame: null }
        try { overlayModeInstance.tick(frameFor(overlayItem, base)) } catch (e) { /* 同上 */ }
      }
      if (behindBgInstance && behindBgInstance.tick) {
        try { behindBgInstance.tick(base) } catch (e) { /* 同上 */ }
      }
    }

    // ---------- 表面摆放 ----------

    function placeSurfaces() {
      if (!box) return
      var width = box.clientWidth
      for (var i = 0; i < surfaceBoxes.length; i += 1) {
        var item = surfaceBoxes[i]
        var placed = quads.get(item.entry.id)
        var quad = placed ? placed.quad : null
        var surface = surfaceEntryOf(item.entry.id)
        var aspect = surface && surface.aspect ? surface.aspect : 16 / 9
        var height = Math.round(width / aspect)
        var opacity = placed ? placed.opacity : 1
        var style = quad ? (width + 'x' + height + '|' + opacity.toFixed(3) + '|' + window.FoliaSurfaceQuad.quadToMatrix3d(width, height, quad)) : 'hidden'
        if (written.get(item.entry.id) === style) continue
        written.set(item.entry.id, style)
        if (!quad) {
          item.el.style.visibility = 'hidden'
          continue
        }
        item.el.style.visibility = 'visible'
        item.el.style.width = width + 'px'
        item.el.style.height = height + 'px'
        item.el.style.opacity = opacity < 1 ? opacity.toFixed(3) : ''
        item.el.style.transform = window.FoliaSurfaceQuad.quadToMatrix3d(width, height, quad)
      }
    }

    // ---------- 上下文 ----------

    function createContext() {
      return {
        container: box,
        manifest: manifest,
        host: {
          kind: 'player',
          get staticMode() { return Boolean(window.FoliaSceneTunings.getPrefs().staticMode) },
          get reducedMotion() { return Boolean(adapter.getReducedMotion()) }
        },
        song: signals.song,
        lyrics: signals.lyrics,
        music: signals.music,
        player: signals.player,
        display: signals.display,
        input: {
          look: function () { return look ? look.look() : { yaw: 0, pitch: 0 } }
        },
        settings: {
          get: settingsValues,
          onChange: function (fn) {
            var changed = bus.guard(fn)
            lastSettingsJson = JSON.stringify(settingsValues())
            return bus.track(window.FoliaSceneTunings.subscribe(function () {
              var next = JSON.stringify(settingsValues())
              if (next !== lastSettingsJson) {
                lastSettingsJson = next
                changed()
              }
            }))
          }
        },
        quality: {
          preset: currentPreset,
          get: function (key) {
            var presets = manifest.quality.presets
            var preset = presets[currentPreset()]
            return preset ? preset[key] : undefined
          },
          onChange: function (fn) {
            var changed = bus.guard(fn)
            var last = currentPreset()
            return bus.track(window.FoliaSceneTunings.subscribe(function () {
              var next = currentPreset()
              if (next !== last) {
                last = next
                changed()
              }
            }))
          }
        },
        anchors: {
          add: function (anchor) { anchors.push(anchor) },
          list: function (kind) {
            return anchors.filter(function (anchor) { return anchor.kind === kind })
          }
        },
        surfaces: {
          place: function (id, quad, lookOptions) {
            var opacity = lookOptions && lookOptions.opacity !== undefined ? Number(lookOptions.opacity) : 1
            if (!isFinite(opacity)) opacity = 1
            opacity = Math.min(1, Math.max(0, opacity))
            quads.set(id, { quad: opacity > 0 ? quad : null, opacity: opacity })
          },
          // 宿主没有截屏 API：契约保留，实现恒 null（影厅对 null 有内建降级）。
          sample: function () { return window.FoliaSceneSurfaceSample.sampleSurface() }
        },
        viewpoints: {
          chosen: function () { return window.FoliaSceneTunings.getViewpoint(sceneId) }
        },
        sound: window.FoliaSceneSound.silentSceneSound,
        on: function (type, fn) { return bus.on(type, fn) },
        ready: function () { show(false) },
        log: {
          info: function (message) {
            var rest = Array.prototype.slice.call(arguments, 1)
            console.info.apply(console, ['[Scene] ' + sceneId + ': ' + message].concat(rest))
          },
          warn: function (message) {
            var rest = Array.prototype.slice.call(arguments, 1)
            console.warn.apply(console, ['[Scene] ' + sceneId + ': ' + message].concat(rest))
          }
        }
      }
    }

    // ---------- 状态机 ----------

    function show(byTimeLimit) {
      if (disposed || shown) return
      shown = true
      window.clearTimeout(readyTimer)
      setStatus('running')
      mark('shown')
      var report = {
        loaded: startup.loaded,
        created: startup.created,
        firstFrame: startup.firstFrame,
        shown: startup.shown,
        slowestFrameMs: Math.round(slowestFrame)
      }
      if (byTimeLimit) report.byTimeLimit = true
      console.info('[SceneHost] scene shown', sceneId, report)
      // 表面上的第二实例：失败只降级（大厅照常），不拖垮整个场景
      createBorrowed().catch(function (error) {
        console.warn('[SceneHost] borrowed content failed', sceneId, error)
      })
    }

    function fail(error) {
      if (disposed) return
      console.warn('[SceneHost] scene failed, showing the lyric style instead', sceneId, error)
      stop('failed')
    }

    function onContextLost() {
      if (disposed) return
      if (attempt > 0) {
        fail(new Error('WebGL context lost a second time'))
        return
      }
      console.warn('[SceneHost] WebGL context lost, loading the scene again', sceneId)
      attempt = 1
      stop('loading')
      start()
    }

    function stop(nextStatus) {
      generation += 1
      window.clearTimeout(readyTimer)
      if (resizeObserver) {
        resizeObserver.disconnect()
        resizeObserver = null
      }
      if (box) box.removeEventListener('webglcontextlost', onContextLost, true)
      if (bus) {
        bus.dispose()
        bus = null
      }
      if (look) {
        look.dispose()
        look = null
      }
      destroyBorrowed()
      if (runtime) {
        try { runtime.dispose() } catch (error) { console.warn('[SceneHost] scene dispose threw', sceneId, error) }
        runtime = null
      }
      if (sceneId) window.FoliaSceneViewpoints.publishSceneViewpoints(sceneId, null)
      clearDom()
      signals = null
      previous = null
      lastNow = 0
      shown = false
      anchors = []
      setStatus(nextStatus || 'idle')
    }

    async function start() {
      var gen = generation
      setStatus('loading')
      startedAt = performance.now()
      startup = {}
      slowestFrame = 0
      try {
        var factory = await definition.load()
        if (gen !== generation || disposed) return
        mark('loaded')
        buildDom()
        bus = window.FoliaSceneEvents.createSceneEventBus(function (error) { fail(error) })
        look = window.FoliaSceneSignals.trackLook(root)
        signals = window.FoliaSceneSignals.createSceneSignals(
          function () { return adapter.getProps() },
          function () { return adapter.getSongThemes() }
        )
        var ctx = createContext()
        var created = await factory(ctx)
        if (gen !== generation || disposed) {
          try { created.dispose() } catch (e) { /* 过期实例直接放掉 */ }
          return
        }
        runtime = created
        mark('created')
        window.FoliaSceneViewpoints.publishSceneViewpoints(sceneId, anchors.filter(function (anchor) { return anchor.kind === 'viewpoint' }))
        if (runtime.resize) runtime.resize({ width: box.clientWidth, height: box.clientHeight, dpr: window.devicePixelRatio || 1 })
        console.info('[SceneHost] scene loaded', sceneId, { attempt: attempt })
        readyTimer = window.setTimeout(function () { show(true) }, READY_LIMIT_MS)
      } catch (error) {
        fail(error)
      }
    }

    async function setSceneId(id) {
      if (disposed) return
      var next = id ? window.FoliaSceneRegistry.resolveId(id) : null
      if (next === sceneId && status !== 'failed' && next !== null) return
      if (next === sceneId && next === null) return
      attempt = 0
      if (sceneId) stop(next ? 'loading' : 'idle')
      else if (next) setStatus('loading')
      sceneId = next
      if (!sceneId) {
        definition = null
        manifest = null
        return
      }
      try {
        await window.FoliaSceneRegistry.ready()
        var found = window.FoliaSceneRegistry.get(sceneId)
        if (!found) throw new Error('未知场景: ' + sceneId)
        definition = found
        manifest = found.manifest
        await start()
      } catch (error) {
        fail(error)
      }
    }

    /** 每帧由 bridge 的 tick 调用（dt 是 bridge 自己的帧间隔，秒）。 */
    function frame(nowMs, dt) {
      if (disposed || paused || !runtime || !signals) return
      var elapsed = lastNow ? Math.max(0, (nowMs - lastNow) / 1000) : 0
      lastNow = nowMs
      var snapshot = signals.step()
      var events = window.FoliaSceneSignals.diffSceneSignals(previous, snapshot, elapsed)
      for (var i = 0; i < events.length; i += 1) {
        var type = events[i]
        if (type === 'songChange') bus.emit(type, { song: signals.song.current() })
        else if (type === 'blendStart') {
          var handoff = signals.song.handoff()
          if (handoff) bus.emit(type, { next: handoff.song })
        } else if (type === 'lineChange') {
          var lines = signals.lyrics.lines()
          bus.emit(type, { index: snapshot.lineIndex, line: snapshot.lineIndex >= 0 ? lines[snapshot.lineIndex] || null : null })
        } else if (type === 'phaseChange') {
          bus.emit(type, { phase: snapshot.phase, previous: previous ? previous.phase : snapshot.phase })
        } else if (type === 'seek') {
          bus.emit(type, { time: snapshot.time })
        } else {
          bus.emit(type, {})
        }
        if (disposed) return
      }
      previous = snapshot
      try {
        var frameStart = performance.now()
        runtime.frame({ dt: snapshot.paused ? 0 : Math.min(MAX_FRAME_DT, elapsed), now: nowMs / 1000 })
        if (!shown) {
          slowestFrame = Math.max(slowestFrame, performance.now() - frameStart)
          if (!startup.firstFrame) mark('firstFrame')
        }
      } catch (error) {
        fail(error)
        return
      }
      placeSurfaces()
      if (shown) tickBorrowed(dt)
    }

    return {
      setSceneId: setSceneId,
      frame: frame,
      setPaused: function (value) { paused = Boolean(value) },
      syncBorrowed: syncBorrowed,
      rebuildBorrowed: rebuildBorrowed,
      applyTuning: applyTuning,
      applyTuningDraft: applyTuningDraft,
      setSubtitleEnabled: setSubtitleEnabled,
      setFontScale: setFontScale,
      /** 表面歌词实例的整体透明度（对应主页面 visualizerOpacity；不影响大厅画面）。 */
      setLyricsOpacity: function (value) {
        var opacity = Math.min(1, Math.max(0, Number(value) || 1))
        for (var i = 0; i < surfaceBoxes.length; i += 1) {
          if (surfaceBoxes[i].modeHostEl) surfaceBoxes[i].modeHostEl.style.opacity = String(opacity)
        }
        if (overlayEl) overlayEl.style.opacity = String(opacity)
      },
      getStatus: function () { return status },
      getSceneId: function () { return sceneId },
      isActive: function () { return status === 'running' },
      dispose: function () {
        if (disposed) return
        disposed = true
        stop('idle')
      }
    }
  }

  window.FoliaSceneHost = {
    createSceneHost: createSceneHost,
    READY_LIMIT_MS: READY_LIMIT_MS,
    MAX_FRAME_DT: MAX_FRAME_DT
  }
})()
