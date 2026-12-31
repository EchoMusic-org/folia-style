// 米偌（miro）：手写歌词落在流动纸面上的模式入口。
// 移植对应上游 folia-major src/components/visualizer/miro/VisualizerMiro.tsx + entry.tsx（原生 React 组件 → 插件 IIFE 模式实例）。
// 宿主桥接差异（相对上游 React MotionValue 组件）：
//   - 不建内部 rAF / currentTime.on('change') 订阅，统一由 bridge.html 主循环 tick(frameState) 驱动（currentTime 为歌词秒）；
//   - 字体族取 window.foliaGetLyricFontFamily()（宿主歌词字体），字重取 foliaGetLyricFontWeight(400)（200ms 节流跟随外观设置）；
//   - 字号缩放经 setFontScale 实例保存（bridge 模式 frameState 不带 lyricsFontScale）；
//   - 题注（翻译/罗马音）直接画在纸面歌词下方，因此主页面实例接管时隐藏共享 FoliaSubtitleOverlay，避免重复字幕；
//   - audioPower 量程按插件 0~1（drawMiroPaper 第 5 参 powerMax 传 1，上游默认 255）；
//   - 桌面透明（主页面 backgroundMode==='transparent'）与壁纸「仅歌词」（根节点 folia-wallpaper-clear）视作上游 isPlayerPageTransparent：
//     透出桌面/壁纸、不画纸面、不启用雪夜（上游 desktop 分支）；缩略图 poster（config.previewMode）恒画纸面，保证货架图有主题质感；
//   - 笔画源使用插件随附 AnimCJK 中线（授权原因不搬上游 WebGPU 权重），笔顺数据就绪前先用线性淡入且不冻结 decisions，避免首句永久丢手写。
(function () {
  'use strict'

  var STYLE_ID = 'folia-miro-style'
  var META_CHECK_INTERVAL_MS = 200   // localStorage 读取（外观/字重/昼夜/背景模式）节流周期
  var DEFAULT_THEME = {
    backgroundColor: '#09090b',
    primaryColor: '#f4f4f5',
    accentColor: '#f4f4f5',
    secondaryColor: '#71717a',
    wordColors: []
  }

  function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value))
  }

  function injectStyle(doc) {
    if (doc.getElementById(STYLE_ID)) return
    var style = doc.createElement('style')
    style.id = STYLE_ID
    style.textContent = [
      '.fm-root{position:absolute;inset:0;overflow:hidden;pointer-events:none;background:transparent}',
      '.fm-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;z-index:1;pointer-events:none}'
    ].join('\n')
    ;(doc.head || doc.documentElement).appendChild(style)
  }

  function linesSignature(lines) {
    if (!Array.isArray(lines) || !lines.length) return '0'
    var first = lines[0]
    var last = lines[lines.length - 1]
    return [
      lines.length, first.startTime, first.endTime, first.fullText,
      last.startTime, last.endTime, last.fullText
    ].join('|')
  }

  function createMode(tuning, config) {
    var Core = window.FoliaMiroCore
    var Strokes = window.FoliaMiroStrokes
    var NebbiaGlyphs = window.FoliaNebbiaGlyphs

    // 第一个参数才是 tuning（registry.switchMode 传 tuning、previewCreate 传 config.tuning）；
    // 第二参 config 装 fontScale/previewMode/theme/lines 等运行配置
    function resolveTuning(raw) {
      var resolved = raw || {}
      if (window.FoliaTunings && typeof window.FoliaTunings.resolveModeTuning === 'function') {
        try { resolved = window.FoliaTunings.resolveModeTuning('miro', raw || {}) } catch (e) { /* 回退默认归一 */ }
      }
      return Core.normalizeMiroTuning(resolved)
    }

    var TUNING = resolveTuning(tuning)
    var previewModeFlag = Boolean(config && config.previewMode)

    var host = null
    var rootEl = null
    var snowHostEl = null
    var canvas = null
    var ctx = null
    var resizeObserver = null
    var snowInstance = null

    var mounted = false
    var destroyed = false
    var drawCount = 0

    var theme = null
    var lines = []
    var lastRawRef = null
    var lastRawSig = ''
    var baseLines = []
    var lastDisplayBase = null
    var lastSwapFlag = null
    var displayLines = []

    var fontScale = (function () {
      if (config && Number.isFinite(Number(config.fontScale)) && Number(config.fontScale) > 0) return Number(config.fontScale)
      if (window.FoliaTunings && typeof window.FoliaTunings.getAppearance === 'function') {
        try { return window.FoliaTunings.getAppearance().fontScale || 1 } catch (e) { /* 默认 1 */ }
      }
      return 1
    })()
    var subtitleFontScale = 1
    var subtitleEnabled = true

    var fontFamily = ''
    var fontWeight = 400
    var subWeight = 400
    var isDaylight = false
    var backgroundMode = 'common'
    var lastMetaCheckAt = 0

    var width = 0
    var height = 0
    var margin = 0
    var page = null
    var pageDirty = true
    var dirty = true
    var lastDrawnT = null
    var lastLineIndex = -2
    var lastErrorLogAt = 0

    var lastSnowTheme = null
    var lastFs = null

    // 笔画来源：AnimCJK 中线 + 字形缓存（仅中日字走手写，拉丁/标点由 isModelChar 拦截走淡入）
    var strokeDataSettled = false
    var strokeGlyphCache = null
    var glyphMap = new Map()
    var source = {
      decisions: new Map(),
      getStrokes: function (ch) {
        if (!strokeDataSettled || !strokeGlyphCache) return null
        if (glyphMap.has(ch)) return glyphMap.get(ch)
        var glyph = null
        try {
          var cached = strokeGlyphCache.get(ch)
          if (cached && cached.strokes && cached.strokes.length) {
            // 笔刷宽度随字重略调：粗体笔画更宽，遮罩圆头半径略放大以盖满字骨
            var brushEm = 0.13 + (fontWeight / 1000) * 0.1
            glyph = Strokes.buildGlyphFromNebbiaStrokes(cached.strokes, brushEm)
          }
        } catch (e) {
          glyph = null
        }
        glyphMap.set(ch, glyph)
        return glyph
      }
    }

    function resetStrokeDecisions() {
      if (source && source.decisions) source.decisions.clear()
      pageDirty = true
    }

    function applyTheme(nextTheme) {
      var prevWordColors = theme && theme.wordColors
      var merged = Object.assign({}, DEFAULT_THEME, nextTheme || {})
      merged.wordColors = Array.isArray(nextTheme && nextTheme.wordColors) ? nextTheme.wordColors : []
      theme = merged
      // 颜色变化只需重画；关键字颜色表引用变化才影响已排好的 glyph 颜色
      if (prevWordColors !== merged.wordColors) pageDirty = true
      dirty = true
      if (snowInstance && theme) {
        snowInstance.setTheme(theme)
        lastSnowTheme = theme
      }
    }

    function applyLines(nextLines) {
      lines = Array.isArray(nextLines) ? nextLines : []
      // tick 内按签名决定是否重建，这里仅清引用缓存强制下次重算签名
      lastRawRef = null
    }

    function ensureDisplayLines(rawLines) {
      var arr = Array.isArray(rawLines) ? rawLines : []
      var sig = linesSignature(arr)
      if (arr !== lastRawRef || sig !== lastRawSig) {
        lastRawRef = arr
        lastRawSig = sig
        baseLines = Core.normalizeMiroLines(arr)
      }
      if (lastDisplayBase !== baseLines || lastSwapFlag !== TUNING.swapTranslation) {
        lastDisplayBase = baseLines
        lastSwapFlag = TUNING.swapTranslation
        displayLines = Core.applyMiroSwapLines(baseLines, TUNING.swapTranslation)
        // 换行集合或主译互换后 key 语义变化，重置冻结决定与当前页
        resetStrokeDecisions()
        page = null
      }
      return displayLines
    }

    function readFontFamily(snowNight) {
      try {
        if (typeof window.foliaGetLyricFontFamily === 'function') {
          var f = window.foliaGetLyricFontFamily()
          if (f && String(f).trim()) return String(f)
        }
      } catch (e) { /* 忽略 */ }
      if (theme && typeof theme.fontFamily === 'string' && theme.fontFamily.trim()) return theme.fontFamily
      return snowNight ? 'KaiTi' : 'SimSun'
    }

    function readFontWeight() {
      try {
        if (typeof window.foliaGetLyricFontWeight === 'function') {
          return Core.resolveFontWeight(window.foliaGetLyricFontWeight(400), 400)
        }
      } catch (e) { /* 忽略 */ }
      return Core.resolveFontWeight(theme && theme.fontWeight, 400)
    }

    // 200ms 节流同步外观、字重、昼夜与背景透明状态（避免每帧 localStorage 解析）
    function refreshMeta(force) {
      var nowPerf = (window.performance && window.performance.now) ? window.performance.now() : Date.now()
      if (!force && nowPerf - lastMetaCheckAt < META_CHECK_INTERVAL_MS) return false
      lastMetaCheckAt = nowPerf
      var changed = false

      if (window.FoliaTunings && typeof window.FoliaTunings.getAppearance === 'function') {
        try {
          var appearance = window.FoliaTunings.getAppearance()
          var sub = appearance && appearance.subtitle ? appearance.subtitle : {}
          var nextSubEnabled = sub.enabled !== false
          var nextSubScale = Number.isFinite(Number(sub.fontScale)) ? Number(sub.fontScale) : 1
          if (nextSubEnabled !== subtitleEnabled || nextSubScale !== subtitleFontScale) {
            subtitleEnabled = nextSubEnabled
            subtitleFontScale = nextSubScale
            pageDirty = true
            dirty = true
            changed = true
          }
        } catch (e) { /* 忽略 */ }
      }

      var nextWeight = readFontWeight()
      if (nextWeight !== fontWeight) {
        fontWeight = nextWeight
        if (strokeGlyphCache) strokeGlyphCache.setFont(fontFamily, fontWeight)
        glyphMap.clear()
        resetStrokeDecisions()
        dirty = true
        changed = true
      }

      var nextDaylight = false
      try {
        if (window.FoliaDualTheme && typeof window.FoliaDualTheme.getState === 'function') {
          nextDaylight = Boolean(window.FoliaDualTheme.getState().daylight)
        }
      } catch (e) { /* 忽略 */ }
      if (nextDaylight !== isDaylight) {
        isDaylight = nextDaylight
        dirty = true
        changed = true
      }

      var nextBgMode = backgroundMode
      try {
        if (window.FoliaBridge && typeof window.FoliaBridge.getState === 'function') {
          nextBgMode = window.FoliaBridge.getState().backgroundMode || 'common'
        }
      } catch (e) { /* 忽略 */ }
      if (nextBgMode !== backgroundMode) {
        backgroundMode = nextBgMode
        dirty = true
        changed = true
      }
      return changed
    }

    function computeFlags(fs) {
      var isMainHost = Boolean(host && host.id === 'folia-mode-host')
      var isPreviewFrame = Boolean(fs && fs.isPreview)
      var wallpaperClear = isMainHost && typeof document !== 'undefined'
        && document.documentElement && document.documentElement.classList.contains('folia-wallpaper-clear')
      // 上游 desktop = !isPreviewMode && Boolean(props.background?.transparent)（宿主播放页透明/仅歌词透出桌面）
      var desktop = Boolean(isMainHost && !previewModeFlag && !isPreviewFrame && (backgroundMode === 'transparent' || wallpaperClear))
      var snowNight = Boolean(TUNING.snowNight) && !desktop
      var transparent = Boolean(TUNING.transparent) || desktop || snowNight
      return { desktop: desktop, snowNight: snowNight, transparent: transparent, isPreviewFrame: isPreviewFrame }
    }

    function syncSnowLayer(snowNight) {
      if (snowNight && !snowInstance) {
        if (window.FoliaMiroSnow && typeof window.FoliaMiroSnow.createMiroSnow === 'function') {
          snowInstance = window.FoliaMiroSnow.createMiroSnow()
          snowInstance.mount(snowHostEl)
          snowInstance.setTheme(theme)
          lastSnowTheme = theme
        }
      } else if (!snowNight && snowInstance) {
        try { snowInstance.destroy() } catch (e) { /* 忽略 */ }
        snowInstance = null
      }
      if (snowInstance && theme !== lastSnowTheme) {
        snowInstance.setTheme(theme)
        lastSnowTheme = theme
      }
    }

    function preparePage(index, displayArr, snowNight, family) {
      var line = displayArr[index]
      var next = index + 1 < displayArr.length ? displayArr[index + 1].startTime : Infinity
      var timeline = Core.miroTiming(line, next, TUNING.keywordColors ? (theme && theme.wordColors) || undefined : undefined)
      var mode = subtitleEnabled ? 'translation' : 'none'
      var tracks = Core.resolveLyricSubtitleTracks(line, mode, Core.readableMiroText)

      ctx.font = fontWeight + ' 100px ' + family
      var advances = timeline.map(function (g) { return ctx.measureText(g.char).width / 100 + 0.065 })
      var total = advances.reduce(function (sum, v) { return sum + v }, 0)
      var fontPx = Math.min(
        height * 0.23,
        height * (snowNight ? 0.108 : 0.136) * fontScale,
        width * 0.84 / Math.max(1, total)
      )
      var x = -total * fontPx / 2
      var glyphs = timeline.map(function (g, i) {
        var placed = Object.assign({}, g, { x: x, key: index + '/' + i })
        x += advances[i] * fontPx
        return placed
      })
      return {
        index: index,
        timing: Core.miroPage(line, next),
        tracks: tracks,
        fontPx: fontPx,
        glyphs: glyphs,
        snowNight: snowNight
      }
    }

    function drawFrame(force) {
      if (destroyed || !mounted || !ctx || !canvas || !host) return
      var fs = lastFs || {}
      if (!width || !height) return

      var flags = computeFlags(fs)
      syncSnowLayer(flags.snowNight)

      var nowPerf = (window.performance && window.performance.now) ? window.performance.now() : Date.now()
      var family = readFontFamily(flags.snowNight)
      if (family !== fontFamily) {
        fontFamily = family
        if (strokeGlyphCache) strokeGlyphCache.setFont(fontFamily, fontWeight)
        glyphMap.clear()
        resetStrokeDecisions()
        pageDirty = true
        dirty = true
      }
      // 雪夜开关切换会改字号系数和题注样式，页面几何缓存失效
      if (page && page.snowNight !== flags.snowNight) pageDirty = true

      var t = Number(fs.currentTime)
      if (!Number.isFinite(t)) t = 0
      var power = Number(fs.audioPower)
      if (!Number.isFinite(power)) power = 0
      var showText = fs.showText !== false
      var subtitleTheme = theme || DEFAULT_THEME
      var palette = Core.miroPalette(theme || DEFAULT_THEME, subtitleTheme, isDaylight, TUNING.themeColorMix)

      // 雪夜有自己的独立画布，每帧调用（内部按歌词时钟差值限到约 30fps，暂停时 dt=0 自然冻结）
      if (snowInstance) snowInstance.draw(t, false, Boolean(force || dirty))

      // 纸面与文字都在同一主 canvas：t 未变且无脏标记时不重画（与上游 currentTime.on('change', draw) 等价）
      var shouldDraw = Boolean(force || dirty || pageDirty || t !== lastDrawnT || snowInstance)
      if (!shouldDraw) return
      lastDrawnT = t

      // 主 canvas 永远透明底（不透明纸面由 drawMiroPaper 铺满 1600×900）
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.save()
      ctx.scale(canvas.width / 1600, canvas.height / 900)
      if (flags.transparent) ctx.clearRect(0, 0, 1600, 900)
      else Core.drawMiroPaper(ctx, t, power, isDaylight, 1, palette)
      ctx.restore()

      if (!showText) {
        drawCount += 1
        dirty = false
        pageDirty = false
        return
      }

      var displayArr = ensureDisplayLines(Array.isArray(fs.lines) ? fs.lines : lines)
      var lineIndex = -1
      if (window.FoliaLyricPhase && typeof window.FoliaLyricPhase.computeLyricPhase === 'function') {
        lineIndex = window.FoliaLyricPhase.computeLyricPhase(displayArr, t).lineIndex
      } else if (typeof fs.currentLineIndex === 'number') {
        lineIndex = fs.currentLineIndex
      }
      if (lineIndex !== lastLineIndex) {
        lastLineIndex = lineIndex
        source.decisions.clear()
      }

      if (page === null || page.index !== lineIndex || pageDirty || page.snowNight !== flags.snowNight) {
        page = lineIndex >= 0 && lineIndex < displayArr.length ? preparePage(lineIndex, displayArr, flags.snowNight, family) : null
        pageDirty = false
      }

      var motion = page ? Core.miroPageMotion(page.timing, t, false) : null
      var color = flags.snowNight ? '#fff9ee' : palette.ink
      var small = Math.min(width / 85, height / 46)
      var subFamily = 'Georgia, serif'

      ctx.save()
      ctx.scale(canvas.width / width, canvas.height / height)
      ctx.textBaseline = 'middle'
      ctx.fillStyle = color
      var canLetterSpacing = 'letterSpacing' in ctx
      if (flags.snowNight) {
        ctx.textAlign = 'center'
        ctx.font = 'italic ' + subWeight + ' ' + (small * 1.55) + 'px Georgia, serif'
        ctx.fillText(fs.songTitle || '', width / 2, height * 0.936, width * 0.8)
        ctx.textAlign = 'left'
      } else {
        ctx.font = '500 ' + small + 'px sans-serif'
        if (canLetterSpacing) ctx.letterSpacing = (small * 0.15) + 'px'
        ctx.fillText('FOLIA   /   MIRO', margin, height * 0.076, width * 0.36)
        ctx.textAlign = 'right'
        ctx.fillText(fs.songTitle || '', width - margin, height * 0.076, width * 0.48)
        if (canLetterSpacing) ctx.letterSpacing = '0px'
        ctx.globalAlpha = 0.2
        ctx.fillRect(margin, height * 0.122, width - margin * 2, 1)
        ctx.globalAlpha = 1
        ctx.textAlign = 'left'
        ctx.font = 'italic ' + (small * 1.3) + 'px Georgia, serif'
        ctx.fillText(String(Math.max(0, lineIndex + 1)).padStart(2, '0'), margin, height * 0.92)
        ctx.fillRect(margin + small * 4, height * 0.92, small * 4, 1)
        ctx.font = (small * 1.15) + 'px sans-serif'
        ctx.fillText(fs.songArtist || '', margin + small * 10, height * 0.92, width * 0.64)
      }

      if (page && motion && motion.opacity > 0) {
        var tracks = page.tracks
        var glyphs = page.glyphs
        var fontPx = page.fontPx
        ctx.translate(width / 2, height * ((tracks.length ? (flags.snowNight ? 0.45 : 0.475) : 0.5) + motion.lift / 900))
        ctx.scale(motion.zoom, motion.zoom)
        var font = fontWeight + ' ' + fontPx + 'px ' + fontFamily
        ctx.font = font
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'

        for (var i = 0; i < glyphs.length; i += 1) {
          var glyph = glyphs[i]
          var char = glyph.char
          var startTime = glyph.startTime
          if (t < startTime) continue
          ctx.globalAlpha = motion.opacity
          // 上游口径：线性 progress 同时用于书写遮罩与兜底 alpha；冻结判定只在笔顺数据就绪后进行
          var progress = Math.min(1, (t - startTime) / glyph.duration)
          var state = strokeDataSettled
            ? Strokes.resolveSourceGlyphState(source, glyph.key, char, progress, 0, 1)
            : null
          if (state === 'hidden') continue
          var ink = glyph.color !== undefined && glyph.color !== null ? glyph.color : color
          ctx.fillStyle = ink
          var strokes = typeof state === 'number' ? source.getStrokes(char) : null
          if (strokes && Strokes.drawStrokeWriteGlyph(
            ctx,
            strokes,
            progress,
            Strokes.placeLeftMiddleGlyph(ctx, char, glyph.x, 0, fontPx),
            function (target) {
              target.font = font
              target.textAlign = 'left'
              target.textBaseline = 'middle'
              target.fillStyle = ink
              target.fillText(char, glyph.x, 0)
            }
          )) continue
          ctx.globalAlpha = motion.opacity * progress
          ctx.fillText(char, glyph.x, 0)
        }

        if (tracks.length) {
          ctx.globalAlpha = motion.opacity
          ctx.fillStyle = flags.snowNight ? '#ffdda6' : palette.caption
          ctx.textAlign = 'center'
          var size = Math.min(height * 0.07, small * (flags.snowNight ? 2.1 : 1.85) * subtitleFontScale)
          ctx.font = 'italic ' + subWeight + ' ' + size + 'px ' + subFamily
          for (var ti = 0; ti < tracks.length; ti += 1) {
            ctx.fillText(tracks[ti].text, 0, Math.max(fontPx * 0.85, height * (flags.snowNight ? 0.165 : 0.15)) + ti * size * 1.25, width * 0.82)
          }
        }
      }
      ctx.restore()

      drawCount += 1
      dirty = false
      pageDirty = false
    }

    // 题注已在纸面下方绘制：主页面宿主下隐藏共享底部字幕，避免重复（预览/缩略图/场景表面不动全局单例）
    function hideSharedSubtitle() {
      if (host && host.id === 'folia-mode-host' && window.FoliaSubtitleOverlay
        && typeof window.FoliaSubtitleOverlay.hide === 'function') {
        try { window.FoliaSubtitleOverlay.hide() } catch (e) { /* 忽略 */ }
      }
    }

    function layoutCanvas() {
      if (!canvas || !host) return
      var nextW = canvas.clientWidth || host.clientWidth || 0
      var nextH = canvas.clientHeight || host.clientHeight || 0
      if (!nextW || !nextH) return
      var ratio = Math.min(2, window.devicePixelRatio || 1)
      var pxW = Math.max(1, Math.round(nextW * ratio))
      var pxH = Math.max(1, Math.round(nextH * ratio))
      if (nextW !== width || nextH !== height || canvas.width !== pxW || canvas.height !== pxH) {
        width = nextW
        height = nextH
        margin = width * 0.054
        canvas.width = pxW
        canvas.height = pxH
        dirty = true
        pageDirty = true
        page = null
      }
    }

    function onFontsLoadingDone() {
      if (destroyed) return
      pageDirty = true
      dirty = true
    }

    function mount(hostEl) {
      if (destroyed || mounted || !hostEl) return
      mounted = true
      host = hostEl
      var doc = hostEl.ownerDocument || document
      injectStyle(doc)

      rootEl = doc.createElement('div')
      rootEl.className = 'fm-root'
      snowHostEl = doc.createElement('div')
      snowHostEl.className = 'fm-snow-host'
      snowHostEl.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:0'
      canvas = doc.createElement('canvas')
      canvas.className = 'fm-canvas'
      rootEl.appendChild(snowHostEl)
      rootEl.appendChild(canvas)
      hostEl.appendChild(rootEl)
      ctx = canvas.getContext('2d')

      if (!fontFamily) fontFamily = readFontFamily(false)
      refreshMeta(true)

      if (NebbiaGlyphs && typeof NebbiaGlyphs.NebbiaGlyphCache === 'function') {
        strokeGlyphCache = new NebbiaGlyphs.NebbiaGlyphCache(fontFamily, fontWeight)
      }

      // 异步预载 AnimCJK 笔顺数据（nebbia-glyphs 内全局单例 Promise，只 fetch/解析一次）；
      // 就绪前画线性淡入但不调用冻结判定，避免首行字因笔画未加载被永久冻结成普通字。
      if (NebbiaGlyphs && typeof NebbiaGlyphs.loadNebbiaStrokes === 'function') {
        NebbiaGlyphs.loadNebbiaStrokes().then(function () {
          if (destroyed) return
          strokeDataSettled = true
          glyphMap.clear()
          if (strokeGlyphCache) strokeGlyphCache.clear()
          source.decisions.clear()
          dirty = true
        }).catch(function (err) {
          strokeDataSettled = true
          console.warn('[Folia][miro] 笔顺数据加载异常，退化为淡入/骨架', err)
          dirty = true
        })
      }

      if (window.ResizeObserver) {
        resizeObserver = new window.ResizeObserver(function () {
          dirty = true
          pageDirty = true
          page = null
          layoutCanvas()
        })
        try { resizeObserver.observe(hostEl) } catch (e) { resizeObserver = null }
      }
      if (doc.fonts && typeof doc.fonts.addEventListener === 'function') {
        doc.fonts.addEventListener('loadingdone', onFontsLoadingDone)
      }

      layoutCanvas()
      hideSharedSubtitle()
    }

    function setTheme(nextTheme) {
      applyTheme(nextTheme)
    }

    function setLines(nextLines) {
      applyLines(nextLines)
      dirty = true
    }

    function setFontScale(scale) {
      var n = Number(scale)
      if (!Number.isFinite(n) || n <= 0) return
      var next = clamp(n, 0.5, 2)
      if (next !== fontScale) {
        fontScale = next
        pageDirty = true
        dirty = true
      }
    }

    function setSubtitleEnabled(enabled) {
      var next = enabled !== false
      subtitleEnabled = next
      lastMetaCheckAt = 0
      pageDirty = true
      dirty = true
    }

    function setTuning(next) {
      if (destroyed) return
      var prev = TUNING
      var merged = Object.assign({}, prev, next && typeof next === 'object' ? next : {})
      // 草稿路径（applyModeTuningDraft）直接传完整对象：根据相对上次变化的键维持雪夜/背景透明互斥，
      // 与上游 tuning.ts merge 的「打开雪夜顺带关背景透明」语义一致
      if (merged.snowNight !== prev.snowNight && merged.snowNight) {
        merged.transparent = false
      } else if (merged.transparent !== prev.transparent && merged.transparent) {
        merged.snowNight = false
      }
      TUNING = resolveTuning(merged)
      pageDirty = true
      dirty = true
    }

    function tick(frameState) {
      if (destroyed || !mounted || !ctx) return
      lastFs = frameState || lastFs || {}
      refreshMeta(false)
      layoutCanvas()
      if (flagsDirtyCheck()) dirty = true
      hideSharedSubtitle()
      try {
        drawFrame(false)
      } catch (error) {
        var now = Date.now()
        if (now - lastErrorLogAt > 5000) {
          lastErrorLogAt = now
          console.error('[Folia][miro] 帧绘制异常', error)
        }
      }
    }

    // 桌面透明/壁纸「仅歌词」在 200ms 缓存周期之外即时感知（仅查 classList 与 DOM，不读 localStorage）
    var lastWallpaperClear = null
    var lastSnowNightState = null
    function flagsDirtyCheck() {
      if (!host || host.id !== 'folia-mode-host') return false
      var wc = Boolean(document.documentElement && document.documentElement.classList.contains('folia-wallpaper-clear'))
      var sn = Boolean(TUNING.snowNight)
      var changed = (lastWallpaperClear !== null && lastWallpaperClear !== wc)
        || (lastSnowNightState !== null && lastSnowNightState !== sn)
      lastWallpaperClear = wc
      lastSnowNightState = sn
      return changed
    }

    function hasRenderedFrame() {
      return drawCount > 0 && (!snowInstance || snowInstance.isSettled())
    }

    function renderForFreeze() {
      if (!mounted || destroyed || !ctx) return false
      try {
        refreshMeta(true)
        layoutCanvas()
        dirty = true
        drawFrame(true)
        return drawCount > 0
      } catch (e) {
        return false
      }
    }

    function destroy() {
      if (destroyed) return
      destroyed = true
      if (resizeObserver) {
        try { resizeObserver.disconnect() } catch (e) { /* 忽略 */ }
        resizeObserver = null
      }
      if (typeof document !== 'undefined' && document.fonts && typeof document.fonts.removeEventListener === 'function') {
        try { document.fonts.removeEventListener('loadingdone', onFontsLoadingDone) } catch (e) { /* 忽略 */ }
      }
      if (snowInstance) {
        try { snowInstance.destroy() } catch (e) { /* 忽略 */ }
        snowInstance = null
      }
      hideSharedSubtitle()
      if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl)
      rootEl = null
      snowHostEl = null
      canvas = null
      ctx = null
      host = null
      page = null
      glyphMap.clear()
      if (source && source.decisions) source.decisions.clear()
      mounted = false
    }

    return {
      id: 'miro',
      tickWithoutLyrics: true,
      mount: mount,
      setTheme: setTheme,
      setLines: setLines,
      setFontScale: setFontScale,
      setTuning: setTuning,
      setSubtitleEnabled: setSubtitleEnabled,
      tick: tick,
      hasRenderedFrame: hasRenderedFrame,
      renderForFreeze: renderForFreeze,
      destroy: destroy
    }
  }

  window.FoliaModeMiro = { create: createMode }
})()
