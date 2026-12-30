// 波纹（ripple）：QQ 音乐「动感波纹」歌词页皮肤的 WebGPU 移植模式入口。
// 字体族/字重取主程序歌词字体（foliaGetLyricFontFamily / foliaGetLyricFontWeight），
// 音频频谱取主程序音频引擎（bridge 转发的 audioSpectrum），歌词/播放时间/封面主题色取宿主快照。
// 不搬源演示壳（本地 audio、文件导入、控制面板、NotoSerif 字体文件）。
(function () {
  'use strict'

  var STYLE_ID = 'folia-ripple-style'
  var SPEC_FRESH_MS = 350   // 频谱帧新鲜度：超过则本帧不喂节拍检测器
  var DEFAULT_TUNING = {
    audioDrive: true,
    beatSensitivity: 1,
    waveStrength: 1,
    palette: 'theme',
    showBgKeyword: true,
    quality: 'auto',
    frameRate: 0
  }

  function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value))
  }

  function injectStyle(doc) {
    if (doc.getElementById(STYLE_ID)) return
    var style = doc.createElement('style')
    style.id = STYLE_ID
    style.textContent = [
      '.fr-root{position:absolute;inset:0;overflow:hidden;pointer-events:none;background:#09090b;container-type:size}',
      '.fr-canvas{position:absolute;inset:0;width:100%;height:100%;display:block}',
      '.fr-status{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;box-sizing:border-box;text-align:center;color:rgba(255,255,255,.88);background:radial-gradient(circle at 50% 50%,rgba(143,107,242,.2),rgba(9,9,11,1) 72%);font-family:var(--global-font-family,system-ui,sans-serif);user-select:none}',
      '.fr-status-title{font-size:clamp(15px,2.2cqw,28px);font-weight:600}',
      '.fr-status-body{max-width:82%;font-size:clamp(11px,1.35cqw,16px);line-height:1.6;color:rgba(255,255,255,.62)}',
      '.fr-root[data-gpu-state="ready"] .fr-status{display:none}'
    ].join('\n')
    ;(doc.head || doc.documentElement).appendChild(style)
  }

  function resolveTuning(raw) {
    if (window.FoliaTunings && typeof window.FoliaTunings.resolveModeTuning === 'function') {
      try { return window.FoliaTunings.resolveModeTuning('ripple', raw || {}) } catch (e) { /* 用默认兜底 */ }
    }
    return Object.assign({}, DEFAULT_TUNING, raw || {})
  }

  function scaleRgb(rgb, k) {
    return [rgb[0] * k, rgb[1] * k, rgb[2] * k]
  }

  function colorTripleKey(triple) {
    return triple.map(function (c) {
      return Math.round(c[0] * 1000) + ',' + Math.round(c[1] * 1000) + ',' + Math.round(c[2] * 1000)
    }).join(';')
  }

  function copySpectrumView(spec) {
    if (!spec || typeof spec !== 'object') return null
    return {
      bins: Array.isArray(spec.bins) ? spec.bins : null,
      state: spec.state || 'idle',
      timePos: Number.isFinite(spec.timePos) ? spec.timePos : null,
      minFrequency: Number(spec.minFrequency) || 20,
      maxFrequency: Number(spec.maxFrequency) || 20000,
      timestamp: Number(spec.timestamp) || 0,
      receivedAt: Number(spec.receivedAt) || 0,
      seq: spec.seq
    }
  }

  function createMode(firstArg, secondArg) {
    var hasSecondConfig = secondArg && typeof secondArg === 'object' &&
      (Object.prototype.hasOwnProperty.call(secondArg, 'tuning') || Object.prototype.hasOwnProperty.call(secondArg, 'previewMode'))
    var initialTuning = hasSecondConfig ? secondArg.tuning : firstArg
    var previewModeFlag = Boolean(secondArg && secondArg.previewMode)

    var TUNING = resolveTuning(initialTuning)
    var Wave = window.FoliaRippleWave
    var Tex = window.FoliaRippleTexture

    var host = null
    var rootEl = null
    var canvas = null
    var statusTitle = null
    var statusBody = null
    var resizeObserver = null
    var renderer = null
    var mounted = false
    var destroyed = false
    var failed = false
    var generation = 0
    var dirty = true
    var resizeDirty = true
    var gpuRowsReady = false
    var cachedRowKey = ''
    var currentLayers = []

    var theme = null
    var themeTriple = Wave.deriveThemeTriple(null, TUNING.palette)
    var bgColorTransition = Wave.createBgColorTransition()
    var lines = []
    var lineWindows = []
    var globalFontScale = 1

    function readFontFamily() {
      try {
        if (typeof window.foliaGetLyricFontFamily === 'function') {
          var f = window.foliaGetLyricFontFamily()
          if (f) return String(f)
        }
      } catch (e) { /* 忽略 */ }
      return '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
    }

    function readFontWeight() {
      try {
        if (typeof window.foliaGetLyricFontWeight === 'function') {
          var w = Number(window.foliaGetLyricFontWeight(900))
          if (w >= 100 && w <= 900) return w
        }
      } catch (e) { /* 忽略 */ }
      return 900
    }

    var fontFamily = readFontFamily()
    var fontWeight = readFontWeight()
    var lastFontWeightCheckAt = 0
    var fontVersion = 0
    var fontLoadToken = 0

    var wave = Wave.createWaveBackground()
    var detector = Wave.createBeatDetector()
    var simWindowFrom = -1
    var simWindowTo = -1
    var simClockMs = 0
    var simClockReady = false
    var simActivePrev = false
    var lastTrackKey = null
    var lastSeekSeq
    var lastPlaybackMs = null

    var lastRenderedTextMs = null
    var lastRenderedW = 0
    var lastRenderedH = 0
    var lastFrameSnapshot = null
    var lastTickRenderAt = 0   // 上次 tick 实际驱动 stepFrame 的单调时钟时刻（0 表示尚未驱动过）

    function scheduleFontLoad() {
      var doc = (host && host.ownerDocument) || document
      if (!doc || !doc.fonts || typeof doc.fonts.load !== 'function') return
      fontLoadToken += 1
      var token = fontLoadToken
      var spec = fontWeight + ' 40px ' + fontFamily
      var p
      try { p = doc.fonts.load(spec, '波纹歌词Ag') } catch (e) { return }
      Promise.resolve(p).catch(function () { /* 字体加载失败沿用当前字形 */ }).then(function () {
        if (destroyed || token !== fontLoadToken) return
        fontVersion += 1
        dirty = true
      })
    }

    function applyTheme(nextTheme) {
      theme = nextTheme || theme
      var nextTriple = Wave.deriveThemeTriple(theme, TUNING.palette)
      if (colorTripleKey(nextTriple) !== colorTripleKey(themeTriple)) {
        themeTriple = nextTriple
        dirty = true
      }
    }

    function applyLines(nextLines) {
      lines = Array.isArray(nextLines) ? nextLines : []
      lineWindows = Tex.buildLineWindows(lines)
      dirty = true
    }

    function snapshotFrame(fs) {
      fs = fs || {}
      return {
        currentTime: Number(fs.currentTime) || 0,
        dt: Number.isFinite(fs.dt) ? fs.dt : 1 / 60,
        isPlaying: fs.isPlaying !== false,
        showText: fs.showText !== false,
        songId: fs.songId || '',
        playbackTime: Number.isFinite(fs.playbackTime) ? fs.playbackTime : undefined,
        seekSeq: fs.seekSeq,
        isPreview: Boolean(fs.isPreview),
        theme: fs.theme || null,
        lines: Array.isArray(fs.lines) ? fs.lines : lines,
        audioSpectrum: copySpectrumView(fs.audioSpectrum)
      }
    }

    function ensureSimWindow(simMs, force) {
      if (!force && simWindowTo > 0 && simMs >= simWindowFrom && simMs < simWindowTo - 20000) return
      var from = Math.max(0, Math.floor(simMs - 15000))
      var to = Math.ceil(simMs + 45000)
      var events = Wave.buildDemoEvents(from, to)
      simWindowFrom = from
      simWindowTo = to
      wave.setEvents(events, simMs)
    }

    function enterLostState(message) {
      if (failed || destroyed) return
      failed = true
      if (renderer) {
        try { renderer.destroy() } catch (e) { /* 忽略 */ }
        renderer = null
      }
      if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas)
      if (rootEl) {
        rootEl.setAttribute('data-gpu-state', 'lost')
        rootEl.classList.add('fr-failed')
      }
      if (statusTitle) statusTitle.textContent = message || 'WebGPU 设备已丢失'
      if (statusBody) statusBody.textContent = '波纹样式无法继续显示，请在歌词样式中切换到其它模式。'
      dirty = true
    }

    function enterUnsupportedState(error) {
      if (failed || destroyed) return
      failed = true
      console.error('[Folia][ripple] WebGPU 初始化失败：', error)
      if (renderer) {
        try { renderer.destroy() } catch (e) { /* 忽略 */ }
        renderer = null
      }
      if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas)
      if (rootEl) rootEl.setAttribute('data-gpu-state', 'unsupported')
      if (statusTitle) statusTitle.textContent = '当前设备不支持 WebGPU'
      if (statusBody) {
        statusBody.textContent = '波纹样式需要 WebGPU 及着色器编译支持，当前设备或显卡驱动无法运行。请在歌词样式中切换到其它模式。'
      }
    }

    function computeCanvasSize() {
      if (!host || !rootEl || !renderer) return null
      var cssW = host.clientWidth || rootEl.clientWidth
      var cssH = host.clientHeight || rootEl.clientHeight
      if (!cssW || !cssH || cssW < 1 || cssH < 1) return null
      var dprCap = TUNING.quality === 'smooth' ? 1 : TUNING.quality === 'high' ? 2 : 1.5
      var view = (canvas && canvas.ownerDocument && canvas.ownerDocument.defaultView) || window
      var deviceDpr = Number(view.devicePixelRatio) || 1
      var maxDim = renderer.device.limits.maxTextureDimension2D || 8192
      var dpr = Math.min(deviceDpr, dprCap, maxDim / cssW, maxDim / cssH)
      dpr = Math.max(0.25, dpr)
      var W = Math.max(2, Math.floor(cssW * dpr))
      var H = Math.max(2, Math.floor(cssH * dpr))
      if (renderer.resize(W, H)) resizeDirty = true
      resizeDirty = false
      return { W: W, H: H }
    }

    function stepFrame(fs, dtOverride, forceRender) {
      if (destroyed || failed || !mounted || !host) return
      if (!fs) fs = lastFrameSnapshot || { currentTime: 0, dt: 1 / 60, isPlaying: true, showText: true }

      // 字体族每帧廉价比较；字重接口内部读 localStorage，200ms 节流读取
      var nextFamily = readFontFamily()
      var nowPerf = (window.performance && window.performance.now) ? window.performance.now() : Date.now()
      if (nowPerf - lastFontWeightCheckAt > 200) {
        lastFontWeightCheckAt = nowPerf
        var nextWeight = readFontWeight()
        if (nextWeight !== fontWeight) {
          fontWeight = nextWeight
          fontVersion += 1
          scheduleFontLoad()
          dirty = true
        }
      }
      if (nextFamily !== fontFamily) {
        fontFamily = nextFamily
        fontVersion += 1
        scheduleFontLoad()
        dirty = true
      }

      if (fs.lines && fs.lines !== lines) applyLines(fs.lines)
      if (fs.theme && fs.theme !== theme) applyTheme(fs.theme)
      // 主程序强调色若在 tick 间变化（getter 直读），即使未触发 setTheme 也在本帧更新目标三元组
      if (TUNING.palette === 'theme') applyTheme(theme)
      // 背景颜色固定 2 秒按 CIE LCH 短路线平滑过渡（墙钟计时，暂停/限帧不影响时长）；
      // 文字颜色仍取目标三元组，避免过渡期间每帧重排并重建文字纹理
      var bgColorSample = bgColorTransition.update(themeTriple, nowPerf)
      var bgTriple = bgColorSample.colors

      var spec = fs.audioSpectrum
      var isPreviewFrame = Boolean(fs.isPreview) || previewModeFlag
      var rawDt = dtOverride !== undefined ? dtOverride : clamp(Number(fs.dt) || 0, 0, 0.05)
      var textPlayMs = (Number(fs.currentTime) || 0) * 1000
      var playbackMs = Number.isFinite(fs.playbackTime) ? fs.playbackTime * 1000 : textPlayMs

      // 切歌 / seek / 大跳检测：游标直接二分定位到新位置，不补播跳过的历史事件。
      // 分两档：seeked 只重定位模拟游标；hardSeek 才复位实时节拍检测器。
      // 宿主每 5 秒的位置心跳会把本地外推时间重新对时，实测单次可回跳三百多毫秒，
      // 这种抖动不是 seek，若照样复位检测器，每次都会丢掉之后约半秒的鼓点。
      // 真正的 seek / 切歌由 bridge 的 seekSeq 与曲目键给出，时间差只作大跳兜底。
      var trackKey = (fs.songId !== undefined && fs.songId !== null && fs.songId !== '')
        ? 'song:' + String(fs.songId)
        : 'lyric:' + lines.length + ':' + (lineWindows.length ? (lineWindows[0].line.fullText || '') + '@' + lineWindows[0].startMs : '')
      var seeked = false
      var hardSeek = false
      if (lastSeekSeq !== undefined && fs.seekSeq !== undefined && fs.seekSeq !== lastSeekSeq) hardSeek = true
      if (lastTrackKey !== null && trackKey !== lastTrackKey) hardSeek = true
      if (lastPlaybackMs !== null && !isPreviewFrame) {
        var deltaMs = playbackMs - lastPlaybackMs
        if (deltaMs < -50 || deltaMs > Math.max(350, rawDt * 1000 + 250)) seeked = true
        if (deltaMs < -450 || deltaMs > Math.max(900, rawDt * 1000 + 800)) hardSeek = true
      }
      if (hardSeek) seeked = true
      lastTrackKey = trackKey
      lastSeekSeq = fs.seekSeq
      lastPlaybackMs = playbackMs
      if (seeked) {
        if (hardSeek) detector.reset()
        simClockReady = false
        simClockMs = playbackMs
        wave.seekTo(simClockMs)
      }

      var waveDtSec = rawDt
      var pausedForWave = fs.isPlaying === false || (!isPreviewFrame && spec && spec.state === 'paused')
      if (pausedForWave) {
        // 暂停立即冻结波纹时钟与所有节拍（含模拟律动），不积压事件；
        // wave.update 在 dt=0 时沿用上一帧的模式与曲线，这里传入的 mode 不起作用
        waveDtSec = 0
        detector.reset()
        simClockReady = false
        simActivePrev = false
        wave.update({
          mode: 'live',
          playMs: playbackMs,
          dtSec: 0,
          canvasW: lastCanvasOrDefaultW(fs),
          canvasH: lastCanvasOrDefaultH(fs),
          color1: bgTriple[0],
          color2: bgTriple[1],
          waveStrength: TUNING.waveStrength
        })
      } else if (TUNING.audioDrive) {
        // 实时音频律动：开关开启就只由音频驱动，任何情况下都不回退模拟律动。
        // 底波与圆环照常推进，新圆环只在检测到节拍时产生；拿不到可用频谱
        // （样式预览、频谱中断、无频谱来源）时只是不喂检测器，因而不产生新圆环。
        var specUsable = Boolean(
          spec && spec.bins && spec.bins.length > 0 && spec.state === 'playing' &&
          nowPerf - (Number(spec.receivedAt) || 0) <= SPEC_FRESH_MS
        )
        var ev = specUsable ? detector.feed(spec, playbackMs, TUNING.beatSensitivity) : null
        if (ev) wave.triggerLiveEvent(ev)
        wave.update({
          mode: 'live',
          playMs: playbackMs,
          dtSec: waveDtSec,
          canvasW: lastCanvasOrDefaultW(fs),
          canvasH: lastCanvasOrDefaultH(fs),
          color1: bgTriple[0],
          color2: bgTriple[1],
          waveStrength: TUNING.waveStrength
        })
        simActivePrev = false
        simClockReady = false
      } else {
        // 模拟律动（仅在实时音频律动关闭时使用）：正常播放按真实播放时间推进；
        // 预览/poster 用 dt 自走，poster 停稳后波纹仍扩散
        if (!simClockReady || !simActivePrev) {
          simClockMs = playbackMs
          simClockReady = true
          simWindowTo = 0
          ensureSimWindow(simClockMs, true)
          wave.seekTo(simClockMs)
        } else {
          simClockMs += waveDtSec * 1000
          ensureSimWindow(simClockMs, false)
        }
        if (!isPreviewFrame) {
          // 跟随真实播放进度；偏差过大时重同步模拟游标
          if (Math.abs(simClockMs - playbackMs) > 400) {
            simClockMs = playbackMs
            wave.seekTo(simClockMs)
          }
        }
        simActivePrev = true
        wave.update({
          mode: 'sim',
          playMs: simClockMs,
          dtSec: waveDtSec,
          canvasW: lastCanvasOrDefaultW(fs),
          canvasH: lastCanvasOrDefaultH(fs),
          color1: bgTriple[0],
          color2: bgTriple[1],
          waveStrength: TUNING.waveStrength
        })
      }

      if (!renderer) return
      var size = computeCanvasSize()
      if (!size) return
      var W = size.W
      var H = size.H

      // 过渡进行中及刚好结束的末帧必须提交 GPU，不能被「文字未变」的早退跳过
      if (!pausedForWave && !bgColorSample.active && !forceRender && !dirty && lastRenderedTextMs === textPlayMs && lastRenderedW === W && lastRenderedH === H) {
        return
      }

      var activeWin = Tex.findActiveWindow(lineWindows, textPlayMs)
      var showText = fs.showText !== false
      var fgCss = Wave.rgb01ToCss(scaleRgb(themeTriple[1], 0.85), 1)
      var bgCss = Wave.rgb01ToCss(scaleRgb(themeTriple[2], 0.85), 0.25)
      var rowKey = 'none'
      if (activeWin && showText) {
        var line = activeWin.line
        rowKey = [
          activeWin.startMs.toFixed(1), activeWin.durMs.toFixed(1),
          line.fullText || '', line.words ? line.words.length : 0,
          W, H, globalFontScale, fontFamily, fontWeight, fontVersion,
          colorTripleKey(themeTriple), TUNING.showBgKeyword !== false ? 1 : 0
        ].join('|')
      }

      if (rowKey !== cachedRowKey || !gpuRowsReady) {
        var layers = []
        if (activeWin && showText) {
          var plan = Tex.buildRowPlan({
            line: activeWin.line,
            startMs: activeWin.startMs,
            durMs: activeWin.durMs,
            canvasW: W,
            canvasH: H,
            fontScale: globalFontScale,
            fontFamily: fontFamily,
            fontWeight: fontWeight,
            fgCss: fgCss,
            bgCss: bgCss,
            showBgKeyword: TUNING.showBgKeyword !== false
          })
          layers = plan && Array.isArray(plan.layers) ? plan.layers : []
        }
        renderer.replaceTextLayers(layers)
        currentLayers = layers
        cachedRowKey = rowKey
        gpuRowsReady = true
      }

      var drawItems = []
      for (var i = 0; i < currentLayers.length; i += 1) {
        var layer = currentLayers[i]
        var phase = Wave.resolvePhase(layer.mat, layer.startMs, layer.durMs, textPlayMs)
        if (!phase) continue
        drawItems.push({
          layerIndex: i,
          animId: phase.animId,
          phaseTime: phase.phaseTime,
          phaseDur: phase.phaseDur,
          texW: layer.texW,
          texH: layer.texH,
          wordCount: layer.wordCount,
          posX: layer.posX,
          posY: layer.posY,
          wordPosArr: layer.wordPosArr
        })
      }

      try {
        renderer.renderFrame({ bgUniform: wave.getBgUniform(), layers: drawItems })
        lastRenderedTextMs = textPlayMs
        lastRenderedW = W
        lastRenderedH = H
        dirty = false
      } catch (error) {
        console.error('[Folia][ripple] 渲染帧失败：', error)
        enterLostState('WebGPU 渲染异常')
      }
    }

    function lastCanvasOrDefaultW(fs) {
      var cssW = (host && (host.clientWidth || (rootEl && rootEl.clientWidth))) || 1920
      var view = window.devicePixelRatio || 1
      var dprCap = TUNING.quality === 'smooth' ? 1 : TUNING.quality === 'high' ? 2 : 1.5
      return Math.max(2, Math.round(cssW * Math.min(view, dprCap)))
    }

    function lastCanvasOrDefaultH(fs) {
      var cssH = (host && (host.clientHeight || (rootEl && rootEl.clientHeight))) || 1080
      var view = window.devicePixelRatio || 1
      var dprCap = TUNING.quality === 'smooth' ? 1 : TUNING.quality === 'high' ? 2 : 1.5
      return Math.max(2, Math.round(cssH * Math.min(view, dprCap)))
    }

    function mount(hostEl) {
      if (destroyed || mounted || !hostEl) return
      mounted = true
      host = hostEl
      var doc = hostEl.ownerDocument || document
      var view = doc.defaultView || window
      injectStyle(doc)

      rootEl = doc.createElement('div')
      rootEl.className = 'fr-root'
      rootEl.setAttribute('data-gpu-state', 'initializing')
      var status = doc.createElement('div')
      status.className = 'fr-status'
      status.setAttribute('role', 'status')
      status.setAttribute('aria-live', 'polite')
      statusTitle = doc.createElement('div')
      statusTitle.className = 'fr-status-title'
      statusTitle.textContent = '正在初始化波纹…'
      statusBody = doc.createElement('div')
      statusBody.className = 'fr-status-body'
      statusBody.textContent = '首次加载需要编译 WebGPU 着色器，请稍候。'
      status.appendChild(statusTitle)
      status.appendChild(statusBody)
      rootEl.appendChild(status)
      hostEl.appendChild(rootEl)

      canvas = doc.createElement('canvas')
      canvas.className = 'fr-canvas'

      if (view.ResizeObserver) {
        resizeObserver = new view.ResizeObserver(function () {
          resizeDirty = true
          dirty = true
        })
        try { resizeObserver.observe(hostEl) } catch (e) { resizeObserver = null }
      }

      if (hostEl.id === 'folia-mode-host' && window.FoliaSubtitleOverlay && typeof window.FoliaSubtitleOverlay.hide === 'function') {
        try { window.FoliaSubtitleOverlay.hide() } catch (e) { /* 忽略 */ }
      }

      scheduleFontLoad()

      var gen = ++generation
      if (!window.FoliaRippleGPU || typeof window.FoliaRippleGPU.create !== 'function') {
        enterUnsupportedState(new Error('FoliaRippleGPU 未加载'))
        return
      }
      window.FoliaRippleGPU.create(canvas, {
        onLost: function (err) {
          if (destroyed || gen !== generation) return
          enterLostState(err && err.code === 'RIPPLE_GPU_LOST' ? 'WebGPU 设备已丢失' : 'WebGPU 渲染异常')
        }
      }).then(function (r) {
        if (destroyed || gen !== generation || failed || !mounted) {
          r.destroy()
          return
        }
        renderer = r
        if (rootEl && !canvas.parentNode) rootEl.insertBefore(canvas, rootEl.firstChild)
        if (rootEl) rootEl.setAttribute('data-gpu-state', 'ready')
        gpuRowsReady = false
        dirty = true
        resizeDirty = true
        if (lastFrameSnapshot) stepFrame(lastFrameSnapshot, undefined, true)
      }).catch(function (err) {
        if (destroyed || gen !== generation || failed) return
        enterUnsupportedState(err)
      })
    }

    function setTheme(nextTheme) {
      if (destroyed) return
      applyTheme(nextTheme)
    }

    function setLines(nextLines) {
      if (destroyed) return
      applyLines(nextLines)
    }

    function setFontScale(scale) {
      if (destroyed) return
      var next = clamp(Number(scale) || 1, 0.5, 2)
      if (next !== globalFontScale) {
        globalFontScale = next
        dirty = true
      }
    }

    function setTuning(next) {
      if (destroyed) return
      var prev = TUNING
      var merged = Object.assign({}, TUNING, next && typeof next === 'object' ? next : {})
      TUNING = resolveTuning(merged)
      if (TUNING.palette !== prev.palette) applyTheme(theme)
      if (TUNING.audioDrive !== prev.audioDrive) {
        detector.reset()
        simClockReady = false
        simActivePrev = false
      }
      if (TUNING.quality !== prev.quality) resizeDirty = true
      if (TUNING.frameRate !== prev.frameRate) lastTickRenderAt = 0
      dirty = true
    }

    // 帧率限制只作用于 tick 驱动路径：跳过的帧不推进波形、不提交 GPU 帧，但保存最新快照供初始化/冻结使用；
    // 实际执行帧把距上次执行的真实墙钟间隔经 dtOverride 传给 stepFrame，保证限帧后波纹扩散速度不变慢。
    // 播放位置 textPlayMs / playbackMs 取自外部时钟，跳帧本身不会丢进度；renderForFreeze 与首帧强制路径不受限。
    function tick(frameState) {
      if (destroyed || failed || !mounted) return
      lastFrameSnapshot = snapshotFrame(frameState)
      var fps = Number(TUNING.frameRate) || 0
      if (fps <= 0) {
        lastTickRenderAt = 0
        stepFrame(lastFrameSnapshot, undefined, false)
        return
      }
      var nowMs = (window.performance && window.performance.now) ? window.performance.now() : Date.now()
      var minIntervalMs = 1000 / fps
      // 尚未产出任何画面时不节流，避免预览或海报预热阶段迟迟不出首帧
      var intervalDue = lastTickRenderAt > 0 && nowMs - lastTickRenderAt < minIntervalMs - 1
      if (intervalDue && hasRenderedFrame()) return
      var dtOverride
      if (lastTickRenderAt > 0) {
        // 间隔上限 0.1s：覆盖 30fps 节流周期与常见掉帧，同时避免后台切回后单次大步推进
        dtOverride = clamp((nowMs - lastTickRenderAt) / 1000, 0, 0.1)
      }
      lastTickRenderAt = nowMs
      stepFrame(lastFrameSnapshot, dtOverride, false)
    }

    function hasRenderedFrame() {
      return Boolean(renderer && !failed && renderer.getSubmittedFrames() > 0)
    }

    function renderForFreeze() {
      if (!renderer || failed || destroyed || !mounted) return false
      try {
        stepFrame(lastFrameSnapshot, 0, true)
        return renderer.getSubmittedFrames() > 0
      } catch (e) {
        return false
      }
    }

    function destroy() {
      if (destroyed) return
      destroyed = true
      mounted = false
      generation += 1
      fontLoadToken += 1
      if (resizeObserver) {
        try { resizeObserver.disconnect() } catch (e) { /* 忽略 */ }
        resizeObserver = null
      }
      if (renderer) {
        try { renderer.destroy() } catch (e) { /* 忽略 */ }
        renderer = null
      }
      currentLayers = []
      lines = []
      lineWindows = []
      lastFrameSnapshot = null
      if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl)
      rootEl = null
      canvas = null
      host = null
      statusTitle = null
      statusBody = null
    }

    return {
      id: 'ripple',
      tickWithoutLyrics: true,
      mount: mount,
      setTheme: setTheme,
      setLines: setLines,
      setFontScale: setFontScale,
      setTuning: setTuning,
      tick: tick,
      hasRenderedFrame: hasRenderedFrame,
      renderForFreeze: renderForFreeze,
      destroy: destroy
    }
  }

  window.FoliaModeRipple = { create: createMode }
})()
