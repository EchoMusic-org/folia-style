// 流光模式：移植自 folia-major src/components/visualizer/classic/Visualizer.tsx（默认模式）
// 逐词弹性动画：两层词结构（发光层/本体层；原版另有合唱涟漪层，宿主行数据无 isChorus 未移植），
// 词状态机 waiting → active → passed，
// 行进出场按 renderHints 的 lineTransitionMode 分三档，整行呼吸浮动。
// 布局按整句一次性预计算固定槽位（统一居中、宽度锁定、无随机位移/旋转），
// 各字只在固定槽位上做缩放/颜色/光晕变化，不会因当前只亮一个字而偏移位置。
// 所有过渡由 tick 按墙钟时间纯 JS 插值直接写内联样式，不依赖 WAAPI/CSS 动画时间轴。
(function () {
  'use strict'

  var Anim = window.FoliaAnim
  var Runtime = window.FoliaVisualizerRuntime
  var RenderHints = window.FoliaRenderHints
  var Layout = window.FoliaCjkSemanticLayout
  var WordColoring = window.FoliaWordColoring

  var measureCanvas = null
  function measureWordWidth(text, pxSize, fontStack, fontWeight) {
    if (!measureCanvas) measureCanvas = document.createElement('canvas')
    var context = measureCanvas.getContext('2d')
    if (!context) return text.length * pxSize * 0.65
    context.font = fontWeight + ' ' + pxSize + 'px ' + fontStack
    return context.measureText(text).width
  }

  function getPixelFontSize(fontScale, width) {
    var rem = 16
    var minPx = 2.25 * fontScale * rem
    var valPx = (6 * fontScale * width) / 100
    var maxPx = 4.5 * fontScale * rem
    return Math.max(minPx, Math.min(valPx, maxPx))
  }

  var CJK_REGEX = /[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/

  function lerpNum(a, b, p) { return a + (b - a) * p }

  // 三个状态的布局目标姿态：x/y/rotate 恒为 0，字位置完全由整句预计算槽位决定，只在槽位内缩放
  function getWaitingPose(config) {
    return { x: 0, y: 0, scale: 0.5, rotate: 0 }
  }

  function getActivePose(config) {
    return { x: 0, y: 0, scale: config.scale * 1.4, rotate: 0 }
  }

  function getPassedPose(config) {
    return { x: 0, y: 0, scale: config.scale || 1, rotate: 0 }
  }

  // 纯 JS 插值与弹簧采样：所有视觉过渡由 tick 按墙钟时间计算并直接写内联样式，
  // 不依赖 WAAPI / CSS 动画时间轴（跨源 iframe 被 Chromium 误标 hidden 时 document.timeline 冻结也不受影响）。
  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v }
  function easeOut(p) { return 1 - Math.pow(1 - p, 3) }
  function easeInOut(p) { return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2 }
  function parseBlur(str) {
    if (!str || str === 'none') return 0
    var m = String(str).match(/-?[\d.]+/)
    return m ? parseFloat(m[0]) : 0
  }

  var colorParseCtx = null
  var colorCache = {}
  function parseColor(str) {
    if (colorCache[str]) return colorCache[str]
    var rgb = [255, 255, 255]
    try {
      if (!colorParseCtx) colorParseCtx = document.createElement('canvas').getContext('2d')
      colorParseCtx.fillStyle = '#000000'
      colorParseCtx.fillStyle = str
      var norm = colorParseCtx.fillStyle
      if (norm.charAt(0) === '#') {
        rgb = [parseInt(norm.slice(1, 3), 16), parseInt(norm.slice(3, 5), 16), parseInt(norm.slice(5, 7), 16)]
      } else {
        var m = norm.match(/[\d.]+/g)
        if (m && m.length >= 3) rgb = [Number(m[0]), Number(m[1]), Number(m[2])]
      }
    } catch (e) { /* 解析失败回退白色 */ }
    colorCache[str] = rgb
    return rgb
  }

  var cachedSpringSim = null
  function getSpringSim() {
    if (!cachedSpringSim) cachedSpringSim = Anim.simulateSpring({ stiffness: 200, damping: 20 })
    return cachedSpringSim
  }

  function sampleSpringProgress(elapsedMs, durationMs) {
    var sim = getSpringSim()
    var values = sim.values
    if (!values || values.length < 2 || durationMs <= 0) return 1
    var pos = clamp01(elapsedMs / durationMs) * (values.length - 1)
    var idx = Math.floor(pos)
    if (idx >= values.length - 1) return values[values.length - 1]
    var frac = pos - idx
    return lerpNum(values[idx], values[idx + 1], frac)
  }

  // 纯 LRC 估算行演唱结束时间（避免行 endTime 被拉到下一行起点而把揭示拖到十几秒，与上游 estimateLrcLineEndTime 一致）
  function estimateLineEndTime(text, startTime, nextStartTime) {
    var duration = nextStartTime !== undefined ? nextStartTime - startTime : 5
    var estimatedReadingTime = String(text || '').length * 0.5
    if (duration > estimatedReadingTime + 2 && duration > 5) {
      duration = Math.min(duration, estimatedReadingTime + 2)
    }
    return startTime + duration
  }

  // 无真实逐字时间时的权重均分（CJK 逐字、拉丁按空格分词，与上游 buildTimedWords 同口径）
  function buildEstimatedWords(text, startTime, endTime) {
    var GraphemeTiming = window.FoliaGraphemeTiming
    var duration = Math.max(endTime - startTime, 0.1)
    var rawTokens = String(text || '').split(/\s+/).filter(Boolean)
    var tokens = []
    var totalWeight = 0
    rawTokens.forEach(function (token) {
      if (CJK_REGEX.test(token)) {
        GraphemeTiming.splitLyricGraphemes(token).forEach(function (ch) {
          var isPunctuation = /[，。！？、：；"'）]/.test(ch)
          var weight = isPunctuation ? 0 : 1
          tokens.push({ text: ch, weight: weight })
          totalWeight += weight
        })
      } else {
        var weight = 1 + token.length * 0.15
        tokens.push({ text: token, weight: weight })
        totalWeight += weight
      }
    })
    if (totalWeight === 0) totalWeight = 1
    var timePerWeight = (duration * 0.9) / totalWeight
    var currentWordStart = startTime
    var words = tokens.map(function (item) {
      var wordDuration = item.weight * timePerWeight
      var word = {
        text: item.text,
        startTime: currentWordStart,
        endTime: currentWordStart + Math.max(wordDuration, 0.05)
      }
      currentWordStart += item.weight > 0 ? wordDuration : 0.05
      return word
    })
    if (words.length && endTime > startTime) {
      var lastEnd = words[words.length - 1].endTime
      if (lastEnd > endTime) {
        var scale = (endTime - startTime) / (lastEnd - startTime)
        words.forEach(function (w) {
          w.startTime = startTime + (w.startTime - startTime) * scale
          w.endTime = startTime + (w.endTime - startTime) * scale
        })
      }
    }
    return words
  }

  // 把宿主不规则词块（KRC/增强 LRC 常见「为你」「行万里不罢」等多字块，纯 LRC 甚至整行一块）
  // 规整为 CJK 逐字、拉丁按词粒度的时间轴再走语义布局与粘着标点。
  // 否则多字块共用一个布局与状态机（整组同时放大变红/随机偏移），与相邻单字呈现两套位置、大小和颜色。
  function buildClassicLayoutLine(line, nextLineStart) {
    var words = line.words || []
    var hasRealTiming = words.length > 0 && !line.estimatedWordTiming && line.isWordByWord !== false
    if (!hasRealTiming) {
      var estEnd = estimateLineEndTime(line.fullText || '', line.startTime, nextLineStart)
      return Object.assign({}, line, {
        words: buildEstimatedWords(line.fullText || '', line.startTime, estEnd),
        endTime: estEnd
      })
    }

    var GraphemeTiming = window.FoliaGraphemeTiming
    var out = []
    words.forEach(function (w) {
      var timings = GraphemeTiming.buildWordGraphemeTimings(w)
      var latinRun = null
      var flushLatin = function () {
        if (!latinRun) return
        if (latinRun.text.trim()) {
          out.push({
            text: latinRun.text,
            startTime: latinRun.startTime,
            endTime: Math.max(latinRun.endTime, latinRun.startTime + 0.001)
          })
        }
        latinRun = null
      }
      timings.forEach(function (t) {
        var ch = t.char
        if (!ch || /^\s+$/.test(ch)) {
          flushLatin()
          return
        }
        if (CJK_REGEX.test(ch)) {
          flushLatin()
          out.push({ text: ch, startTime: t.startTime, endTime: Math.max(t.endTime, t.startTime + 0.001) })
        } else if (latinRun) {
          latinRun.text += ch
          latinRun.endTime = t.endTime
        } else {
          latinRun = { text: ch, startTime: t.startTime, endTime: t.endTime }
        }
      })
      flushLatin()
    })

    return Object.assign({}, line, { words: out })
  }

  // 原版 DEFAULT_CLASSIC_TUNING（types.ts）：插件布局管线仅消费 wordSpacing
  // （enableWordRotation/useLegacyLayout/breathingFloatMultiplier/avoidOverlap 涉及布局核心逻辑，移植时未实现，不开放）
  var DEFAULT_CLASSIC_TUNING = { wordSpacing: 0.7 }

  function createMode(config) {
    // tuning 由设置窗口传入（已按 schema 归一化），无 FoliaTunings 时回退内置默认
    var TUNING = (window.FoliaTunings && window.FoliaTunings.resolveModeTuning('classic', config)) || DEFAULT_CLASSIC_TUNING
    var host = null
    var floatEl = null      // 呼吸浮动容器（70vh 区）
    var lineHost = null     // 行挂载点（AnimatePresence 等价）
    var currentLineEl = null
    var currentLineKey = null
    var wordEls = []        // [{el, glowLayer, bodyLayer, word, config, renderProfile, status}]
    var intensity = 'normal'
    var fontScale = 1
    var theme = null
    var showText = true
    var lastTime = 0
    var currentLineAnim = null // 当前行进场过渡状态（纯 JS 驱动）
    var exitingLines = []      // 退场中的旧行 [{el, startMs, from, to, durationMs}]
    var floatCfg = null        // 呼吸浮动参数与起始墙钟

    function mount(hostEl) {
      host = hostEl

      floatEl = document.createElement('div')
      floatEl.className = 'folia-mode-classic'
      floatEl.style.cssText = [
        'position:absolute', 'left:0', 'right:0', 'top:0', 'height:70vh', 'z-index:10',
        'display:flex', 'align-items:center', 'justify-content:center', 'padding:32px',
        'pointer-events:none', 'will-change:transform', 'overflow:visible'
      ].join(';')

      lineHost = document.createElement('div')
      lineHost.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none'
      floatEl.appendChild(lineHost)
      host.appendChild(floatEl)
      startBreathingFloat()
    }

    function fontFamily() {
      return window.foliaGetLyricFontFamily
        ? window.foliaGetLyricFontFamily()
        : (theme && theme.fontFamily) || 'sans-serif'
    }

    // ---------- 行进出场（原版 getClassicLineContainerMotion 三档） ----------
    function lineContainerMotion(renderProfile) {
      var mode = renderProfile ? renderProfile.lineTransitionMode : 'normal'
      if (mode === 'none') {
        return {
          initial: { opacity: 1, scale: 1, filter: 'blur(0px)' },
          animate: { opacity: 1, scale: 1, filter: 'blur(0px)' },
          exit: { opacity: 0, scale: 1.02, filter: 'blur(6px)', duration: 0.12 }
        }
      }
      if (mode === 'fast') {
        return {
          initial: { opacity: 0.35, scale: 0.96, filter: 'blur(4px)' },
          animate: { opacity: 1, scale: 1, filter: 'blur(0px)', duration: 0.16 },
          exit: { opacity: 0, scale: 1.04, filter: 'blur(10px)', duration: 0.16 }
        }
      }
      return {
        initial: { opacity: 0, scale: 0.9, filter: 'blur(10px)' },
        animate: { opacity: 1, scale: 1, filter: 'blur(0px)', duration: 0.3 },
        exit: { opacity: 0, scale: 1.1, filter: 'blur(20px)', duration: 0.3 }
      }
    }

    // ---------- 行渲染 ----------
    function renderLine(line, lines, currentLineIndex) {
      if (!lineHost || !theme) return

      var renderProfile = null
      if (line) {
        var renderHints = RenderHints.getLineRenderHints(line)
        var wordRevealMode = renderHints ? renderHints.wordRevealMode : 'normal'
        renderProfile = {
          renderHints: renderHints,
          lineRenderEndTime: RenderHints.getLineRenderEndTime(line),
          lineTransitionMode: renderHints ? renderHints.lineTransitionMode : 'normal',
          wordRevealMode: wordRevealMode,
          wordLookahead: wordRevealMode === 'instant' ? 0.03 : wordRevealMode === 'fast' ? 0.08 : 0.15
        }
      }

      var motion = lineContainerMotion(renderProfile)
      var isChaotic = intensity === 'chaotic'
      var isInterlude = line && line.fullText === '......'

      var nextLine = lines && currentLineIndex >= 0 ? lines[currentLineIndex + 1] : null
      var nextLineStart = nextLine && Number.isFinite(nextLine.startTime) ? nextLine.startTime : undefined
      var layoutLine = line ? buildClassicLayoutLine(line, nextLineStart) : null
      var displayWords = layoutLine
        ? Layout.buildDisplayWordsFromLayoutUnits(Layout.buildPostLyricLayoutUnits(layoutLine, { semantic: true, sticky: true }))
        : []

      var viewportWidth = window.innerWidth
      var pxFontSize = getPixelFontSize(fontScale, viewportWidth)
      var fontStack = fontFamily()
      // 主歌词字重：样式设置窗口「字体」页全局覆盖（0=自动走模式内置 700）
      var fontWeight = window.foliaGetLyricFontWeight ? window.foliaGetLyricFontWeight(700) : 700
      // 整句预计算：一次性测出所有词宽与固定间距，整行统一居中排布。
      // 所有字（含透明 waiting 字）从首帧起就占据固定槽位，与当前可见字数无关。
      var wordWidths = displayWords.map(function (w) { return measureWordWidth(w.text, pxFontSize, fontStack, fontWeight) })

      var lineEl = document.createElement('div')
      lineEl.className = 'folia-classic-line'
      lineEl.style.cssText = [
        'display:flex', 'flex-wrap:wrap', 'width:100%', 'max-width:72rem',
        'align-content:center', 'justify-content:center', 'align-items:center',
        'min-height:300px',
        'will-change:transform,opacity,filter', 'pointer-events:none'
      ].join(';')

      // 进入动画（由 tick 按墙钟时间插值驱动，不依赖 rAF / WAAPI）
      lineEl.style.opacity = String(motion.initial.opacity)
      lineEl.style.transform = 'scale(' + motion.initial.scale + ')'
      lineEl.style.filter = motion.initial.filter

      var wordConfigs = []
      displayWords.forEach(function (w, i) {
        var isLast = i === displayWords.length - 1
        if (isInterlude) {
          wordConfigs.push({
            scale: 1.5,
            marginRight: isLast ? '0px' : '3rem'
          })
          return
        }

        // 基础缩放统一为 1（active 1.4x、passed 1x），margin 按固定缩放溢出预留且首帧起不再变动；
        // 末字不加 marginRight，避免尾部多余间距让整句中心向左偏。
        var wordConfigScale = 1
        var marginRight = '0px'
        if (!isLast) {
          var wI = wordWidths[i] || 0
          var sI = wordConfigScale * 1.4
          var wNext = wordWidths[i + 1] || 0
          var sNext = sI
          var spacingMultiplier = TUNING.wordSpacing // 原版 wordSpacing（设置窗口可调）
          var gap = 0.05 * pxFontSize
          var halfOverflowI = (wI * (sI - 1)) / 2
          var halfOverflowNext = (wNext * (sNext - 1)) / 2
          var calculatedMargin = (halfOverflowI + halfOverflowNext + gap) * spacingMultiplier
          var minMargin = (isChaotic ? 0.08 * pxFontSize : 0.12 * pxFontSize) * spacingMultiplier
          var finalMargin = Math.max(minMargin, calculatedMargin)
          marginRight = finalMargin.toFixed(1) + 'px'
        }

        wordConfigs.push({
          scale: wordConfigScale,
          marginRight: marginRight
        })
      })

      var mainFontSize = getPixelFontSize(fontScale, viewportWidth)

      displayWords.forEach(function (word, idx) {
        var config = wordConfigs[idx] || { scale: 1, marginRight: '0.5rem' }
        var activeColor = WordColoring.resolveWordColor(word.text, theme.wordColors, theme.accentColor)
        // 槽位宽度锁定为预计算词宽并居中，字体加载或缩放动画都不会改变槽位中心
        var slotWidth = (wordWidths[idx] || mainFontSize).toFixed(2)

        var wordEl = document.createElement('div')
        // 初始即落在 waiting 姿态（原位缩放 0.5、透明），所有字始终在整句预计算位置上
        wordEl.style.cssText = [
          'display:inline-block', 'transform-origin:center', 'position:relative',
          'will-change:transform', 'white-space:nowrap', 'opacity:0', 'text-align:center',
          'width:' + slotWidth + 'px',
          'transform:' + Anim.transformStr(getWaitingPose(config)),
          'font-size:' + mainFontSize + 'px', 'font-weight:' + fontWeight,
          'margin-right:' + config.marginRight, 'line-height:1.22'
        ].join(';')

        // 发光层（absolute、透明文字 + textShadow）
        var glowLayer = document.createElement('span')
        glowLayer.style.cssText = [
          'position:absolute', 'inset:0', 'user-select:none', 'pointer-events:none',
          'display:block', 'color:transparent'
        ].join(';')

        // 逐字时拆分字形 span（带字符级 textShadow 时序）
        var graphemeTimings = window.FoliaGraphemeTiming.buildWordGraphemeTimings(word)
        var glowSpans = []
        if (graphemeTimings.length > 1) {
          graphemeTimings.forEach(function (timing) {
            var gs = document.createElement('span')
            gs.textContent = timing.char
            gs.style.opacity = '0'
            glowLayer.appendChild(gs)
            glowSpans.push({ el: gs, timing: timing })
          })
        } else {
          var gs = document.createElement('span')
          gs.textContent = word.text
          gs.style.opacity = '0'
          glowLayer.appendChild(gs)
          glowSpans.push({ el: gs, timing: null })
        }

        // 本体层（颜色 + blur）
        var bodyLayer = document.createElement('span')
        bodyLayer.style.cssText = [
          'position:relative', 'z-index:10', 'display:block',
          'color:' + theme.primaryColor, 'filter:blur(10px)'
        ].join(';')
        bodyLayer.textContent = word.text

        wordEl.appendChild(glowLayer)
        wordEl.appendChild(bodyLayer)
        lineEl.appendChild(wordEl)

        wordEls.push({
          el: wordEl,
          glowLayer: glowLayer,
          glowSpans: glowSpans,
          bodyLayer: bodyLayer,
          word: word,
          config: config,
          renderProfile: renderProfile,
          status: null,
          initialized: false,
          baseColor: theme.primaryColor,
          activeColor: activeColor,
          baseRgb: parseColor(theme.primaryColor),
          activeRgb: parseColor(activeColor),
          anim: null
        })
      })

      lineHost.appendChild(lineEl)
      currentLineEl = lineEl
      currentLineKey = line ? line.startTime : 'empty'
      currentLineAnim = {
        el: lineEl,
        startMs: performance.now(),
        from: { opacity: motion.initial.opacity, scale: motion.initial.scale, blur: parseBlur(motion.initial.filter) },
        to: { opacity: motion.animate.opacity, scale: motion.animate.scale, blur: 0 },
        durationMs: (motion.animate.duration || 0.16) * 1000
      }
    }

    // 旧行退场动画（由 tick 驱动）完成后移除
    function exitLine(line, renderProfile) {
      if (!line) return
      var motion = lineContainerMotion(renderProfile)
      var cur = line.__classicVisual || { opacity: 1, scale: 1, blur: 0 }
      line.style.pointerEvents = 'none'
      // 退场行必须脱离 lineHost 的 flex 横向流并绝对居中叠放：
      // 否则它会与刚挂载的新行并排、各占一半宽度，新行在进场的前几百毫秒被挤到一侧，
      // 长句还会因宽度减半而换行，直到旧行移除才弹回居中（原版 AnimatePresence 退场即 absolute）
      line.style.position = 'absolute'
      line.style.left = '0'
      line.style.right = '0'
      line.style.top = '50%'
      line.style.margin = '0 auto'
      // 同步立刻写入带垂直居中补偿的 transform：否则到下一次 tick 前会以旧的 scale(x) 渲染一帧，
      // 旧行出现在下方半个行高处造成「旧歌词在下方闪一下」
      line.style.transform = 'translateY(-50%) scale(' + cur.scale.toFixed(4) + ')'
      exitingLines.push({
        el: line,
        startMs: performance.now(),
        from: { opacity: cur.opacity, scale: cur.scale, blur: cur.blur },
        to: { opacity: motion.exit.opacity, scale: motion.exit.scale, blur: parseBlur(motion.exit.filter) },
        durationMs: Math.max(motion.exit.duration * 1000, 120)
      })
    }

    // 更新整行进场/退场与呼吸浮动（纯内联样式写入）
    function updateContainerVisuals(wallNow) {
      if (floatEl && floatCfg) {
        var cycle = ((wallNow - floatCfg.startMs) / 1000 % floatCfg.duration) / floatCfg.duration
        var stops = [0, 0.25, 0.5, 0.75, 1]
        var ys = [0, -floatCfg.distance, 0, floatCfg.distance * 0.45, 0]
        var ss = [1, 1.01, 1, 0.995, 1]
        var seg = 0
        for (var s = 0; s < stops.length - 1; s += 1) {
          if (cycle >= stops[s] && cycle <= stops[s + 1]) { seg = s; break }
        }
        var localP = clamp01((cycle - stops[seg]) / (stops[seg + 1] - stops[seg]))
        var ease = (1 - Math.cos(localP * Math.PI)) / 2
        floatEl.style.transform = 'translateY(' + lerpNum(ys[seg], ys[seg + 1], ease).toFixed(2) + 'px) scale(' + lerpNum(ss[seg], ss[seg + 1], ease).toFixed(4) + ')'
      }

      if (currentLineAnim) {
        var a = currentLineAnim
        var p = a.durationMs > 0 ? clamp01((wallNow - a.startMs) / a.durationMs) : 1
        var e = easeOut(p)
        var op = lerpNum(a.from.opacity, a.to.opacity, e)
        var sc = lerpNum(a.from.scale, a.to.scale, e)
        var bl = lerpNum(a.from.blur, a.to.blur, e)
        a.el.style.opacity = String(op)
        a.el.style.transform = 'scale(' + sc.toFixed(4) + ')'
        a.el.style.filter = bl > 0.02 ? 'blur(' + bl.toFixed(2) + 'px)' : 'none'
        a.el.__classicVisual = { opacity: op, scale: sc, blur: bl }
        if (p >= 1) currentLineAnim = null
      }

      for (var i = exitingLines.length - 1; i >= 0; i -= 1) {
        var item = exitingLines[i]
        var ep = clamp01((wallNow - item.startMs) / item.durationMs)
        var ee = easeInOut(ep)
        item.el.style.opacity = String(lerpNum(item.from.opacity, item.to.opacity, ee))
        // 退场行已绝对定位（top:50%），用 translateY(-50%) 保持垂直居中再做缩放
        item.el.style.transform = 'translateY(-50%) scale(' + lerpNum(item.from.scale, item.to.scale, ee).toFixed(4) + ')'
        item.el.style.filter = 'blur(' + lerpNum(item.from.blur, item.to.blur, ee).toFixed(2) + 'px)'
        if (ep >= 1) {
          item.el.remove()
          exitingLines.splice(i, 1)
        }
      }
    }

    // ---------- 词状态机与视觉渲染（纯 JS 插值写内联样式） ----------
    function getWordTiming(item) {
      var profile = item.renderProfile
      var word = item.word
      var reveal = profile ? profile.wordRevealMode : 'normal'
      var lineRenderEndTime = profile ? profile.lineRenderEndTime : word.endTime
      var activeEndTime
      if (reveal === 'instant') activeEndTime = lineRenderEndTime
      else if (reveal === 'fast') activeEndTime = Math.min(lineRenderEndTime, Math.max(word.endTime, word.startTime + 0.12))
      else activeEndTime = word.endTime
      var minDuration = reveal === 'instant' ? 0.08 : reveal === 'fast' ? 0.12 : 0.1
      var duration = Math.max(activeEndTime - word.startTime, minDuration)
      return { reveal: reveal, activeEndTime: activeEndTime, duration: duration }
    }

    // 计算 item 在 wallNow 时刻的插值结果（纯内存计算，不读 getComputedStyle，避免强制同步布局）
    function sampleWordVisual(item, wallNow) {
      var a = item.anim
      if (!a) return { scale: 0.5, opacity: 0, rgb: item.baseRgb.slice(), blur: 10 }
      var elapsed = Math.max(0, wallNow - a.startMs)
      function chan(from, to, ms, easeFn) {
        if (ms <= 0 || elapsed >= ms) return to
        var p = clamp01(elapsed / ms)
        return lerpNum(from, to, easeFn ? easeFn(p) : p)
      }
      var scale
      if (a.isSpring) {
        scale = a.durations.scale > 0 && elapsed < a.durations.scale
          ? lerpNum(a.from.scale, a.to.scale, sampleSpringProgress(elapsed, a.durations.scale))
          : a.to.scale
      } else {
        scale = chan(a.from.scale, a.to.scale, a.durations.scale, easeOut)
      }
      var colorP = a.durations.color > 0 ? clamp01(elapsed / a.durations.color) : 1
      var ce = a.colorLinear ? colorP : easeInOut(colorP)
      return {
        scale: scale,
        opacity: chan(a.from.opacity, a.to.opacity, a.durations.opacity, easeOut),
        rgb: [
          lerpNum(a.from.rgb[0], a.to.rgb[0], ce),
          lerpNum(a.from.rgb[1], a.to.rgb[1], ce),
          lerpNum(a.from.rgb[2], a.to.rgb[2], ce)
        ],
        blur: chan(a.from.blur, a.to.blur, a.durations.filter, easeOut)
      }
    }

    // 计算光晕 span 在 wallNow 时刻的不透明度（关键帧口径与上游 wordGlow 对齐）
    function computeGlowOpacity(span, wallNow) {
      var g = span.glowSpec
      if (!g) return 0
      if (g.mode === 'fade') {
        if (g.durMs <= 0) return 0
        var p = clamp01((wallNow - g.startMs) / g.durMs)
        return p >= 1 ? 0 : lerpNum(g.from, 0, easeOut(p))
      }
      var elapsed = wallNow - g.startMs - g.delayMs
      if (elapsed <= 0) return g.startVal
      var p = g.durMs > 0 ? clamp01(elapsed / g.durMs) : 1
      if (p <= g.peakOffset) return lerpNum(g.startVal, 1, g.peakOffset > 0 ? p / g.peakOffset : 1)
      return lerpNum(1, g.endVal, clamp01((p - g.peakOffset) / (1 - g.peakOffset)))
    }

    function applyWordVisual(item, wallNow) {
      var v = sampleWordVisual(item, wallNow)
      var r = Math.round(v.rgb[0]), g = Math.round(v.rgb[1]), b = Math.round(v.rgb[2])
      // 稳定态写 none：blur(0px) 仍是生效的滤镜，每个已唱字都会继续走滤镜绘制路径
      var blurStr = v.blur > 0.03 ? 'blur(' + v.blur.toFixed(2) + 'px)' : 'none'
      var sig = v.scale.toFixed(4) + '|' + v.opacity.toFixed(3) + '|' + r + ',' + g + ',' + b + '|' + blurStr
      if (sig !== item._sig) {
        item.el.style.transform = 'scale(' + v.scale.toFixed(4) + ')'
        item.el.style.opacity = v.opacity.toFixed(3)
        item.bodyLayer.style.color = 'rgb(' + r + ', ' + g + ', ' + b + ')'
        item.bodyLayer.style.filter = blurStr
        item._sig = sig
      }
      item.glowSpans.forEach(function (span) {
        var opStr = computeGlowOpacity(span, wallNow).toFixed(3)
        if (span._lastOp !== opStr) {
          span.el.style.opacity = opStr
          span._lastOp = opStr
        }
      })
    }

    // 光晕 textShadow（按揭示档位取半径，颜色为该字高亮色）
    function glowShadowFor(item) {
      var reveal = item.renderProfile ? item.renderProfile.wordRevealMode : 'normal'
      var glowRadii = reveal === 'instant' ? [14, 24] : reveal === 'fast' ? [18, 32] : [20, 40]
      return '0 0 ' + glowRadii[0] + 'px ' + item.activeColor + ', 0 0 ' + glowRadii[1] + 'px ' + item.activeColor
    }

    // 主题色变化后同步刷新已渲染字的基准色/高亮色与光晕：
    // bridge 冷启动先广播默认（白色）主题、封面取色异步完成后才广播真实主题，
    // 若不刷新，首行 active 字会一直白色发光直到切到下一行
    function refreshWordColors() {
      wordEls.forEach(function (item) {
        item.activeColor = WordColoring.resolveWordColor(item.word.text, theme.wordColors, theme.accentColor)
        item.baseColor = theme.primaryColor
        item.baseRgb = parseColor(theme.primaryColor)
        item.activeRgb = parseColor(item.activeColor)
        if (item.anim) item.anim.to.rgb = item.status === 'active' ? item.activeRgb : item.baseRgb
        var glowShadow = glowShadowFor(item)
        item.glowSpans.forEach(function (span) { span.el.style.textShadow = glowShadow })
        item._sig = null
      })
    }

    function applyWordState(item, newStatus, now, wallNow) {
      var config = item.config
      // 首次应用状态（刚进歌词页/刚挂载该行）：已唱完的 passed 直接驻留、未唱的 waiting 直接隐藏、
      // 当前 active 直接带高亮色，不整行从透明 waiting 一起淡入成白色造成「进场不高亮」的假象
      var isInitialApply = !item.initialized
      item.initialized = true
      item.status = newStatus

      var timing = getWordTiming(item)
      var reveal = timing.reveal
      var duration = timing.duration
      var from = sampleWordVisual(item, wallNow)
      var to
      var durations
      var isSpring = false
      var colorLinear = false

      if (newStatus === 'waiting') {
        to = { scale: getWaitingPose(config).scale, opacity: 0, rgb: item.baseRgb, blur: 10 }
        durations = { scale: 400, opacity: 400, color: 400, filter: 400 }
        if (isInitialApply) durations = { scale: 0, opacity: 0, color: 0, filter: 0 }
      } else if (newStatus === 'active') {
        to = { scale: getActivePose(config).scale, opacity: 1, rgb: item.activeRgb, blur: 0 }
        durations = {
          scale: getSpringSim().duration * 1000,
          opacity: 100,
          color: duration * 1000,
          filter: (reveal === 'instant' ? 80 : reveal === 'fast' ? 120 : 200)
        }
        isSpring = true
        colorLinear = true
        if (isInitialApply) {
          from.scale = config.scale || 1
          durations.opacity = 0
          durations.color = 0
          durations.filter = 0
        }
      } else {
        to = { scale: getPassedPose(config).scale, opacity: intensity === 'chaotic' ? 0.9 : 0.82, rgb: item.baseRgb, blur: 0 }
        durations = {
          scale: 500,
          opacity: 500,
          color: (reveal === 'instant' ? 120 : reveal === 'fast' ? 240 : 800),
          filter: (reveal === 'instant' ? 120 : reveal === 'fast' ? 200 : 500)
        }
        if (isInitialApply) durations = { scale: 0, opacity: 0, color: 0, filter: 0 }
      }

      item.anim = { startMs: wallNow, from: from, to: to, durations: durations, isSpring: isSpring, colorLinear: colorLinear }

      // 光晕：固定 textShadow 字符串（仅在状态切换时写一次），不透明度由 tick 插值
      var glowShadow = glowShadowFor(item)
      item.glowSpans.forEach(function (span) {
        var curGlow = computeGlowOpacity(span, wallNow)
        span.el.style.textShadow = glowShadow
        if (newStatus === 'waiting') {
          span.glowSpec = null
        } else if (newStatus === 'active') {
          var delayMs = 0
          var durMs
          var peakOffset
          var endVal
          if (reveal === 'instant') {
            durMs = Math.min(duration * 1000, 120)
            peakOffset = 0.35
            endVal = 0
          } else if (reveal === 'fast') {
            durMs = Math.min(Math.max(duration * 1000, 120), 200)
            peakOffset = 0.4
            endVal = 0
          } else if (item.glowSpans.length > 1) {
            var charDelay = span.timing ? Math.max(0, span.timing.startTime - item.word.startTime) : 0
            var charDuration = span.timing ? Math.max(span.timing.endTime - span.timing.startTime, 0.001) : duration
            delayMs = charDelay * 1000
            durMs = charDuration * 6000
            peakOffset = 0.3
            endVal = 0
          } else {
            durMs = duration * 1000
            peakOffset = 0.9
            endVal = 1
          }
          span.glowSpec = {
            mode: 'active', startMs: wallNow, delayMs: delayMs, durMs: durMs,
            peakOffset: peakOffset, endVal: endVal, startVal: isInitialApply ? 1 : 0
          }
        } else {
          span.glowSpec = {
            mode: 'fade',
            startMs: wallNow,
            durMs: (reveal === 'instant' ? 120 : reveal === 'fast' ? 220 : 900),
            from: curGlow
          }
        }
      })
    }

    // 每帧：词状态机推进并渲染当前插值结果
    function updateWordStates(now, wallNow) {
      for (var i = 0; i < wordEls.length; i += 1) {
        var item = wordEls[i]
        var profile = item.renderProfile
        var word = item.word
        var lookahead = profile ? profile.wordLookahead : 0.15
        var timing = getWordTiming(item)

        var newStatus
        if (now >= word.startTime - lookahead && now <= timing.activeEndTime) newStatus = 'active'
        else if (now > timing.activeEndTime) newStatus = 'passed'
        else newStatus = 'waiting'

        if (newStatus !== item.status) applyWordState(item, newStatus, now, wallNow)
        applyWordVisual(item, wallNow)
      }
    }

    // 整行呼吸浮动参数（原版 lyricContainerFloat，按强度分档；由 updateContainerVisuals 每帧写入）
    function startBreathingFloat() {
      var configByIntensity = {
        calm: { distance: 10, duration: 8.5 },
        normal: { distance: 14, duration: 7 },
        chaotic: { distance: 18, duration: 5.8 }
      }
      var cfg = configByIntensity[intensity] || configByIntensity.normal
      floatCfg = { distance: cfg.distance, duration: cfg.duration, startMs: performance.now() }
    }

    // 空闲提示（等待音乐）
    var emptyEl = null
    function showEmpty(show) {
      if (!lineHost) return
      if (show && !emptyEl) {
        emptyEl = document.createElement('div')
        emptyEl.style.cssText = [
          'position:absolute', 'opacity:0.5', 'font-size:1.5rem',
          'color:' + (theme ? theme.secondaryColor : '#71717a')
        ].join(';')
        emptyEl.textContent = '等待音乐...'
        lineHost.appendChild(emptyEl)
      } else if (!show && emptyEl) {
        emptyEl.remove()
        emptyEl = null
      }
    }

    // ---------- 生命周期 ----------
    function setTheme(newTheme) {
      var prevTheme = theme
      theme = newTheme
      if (theme && theme.animationIntensity) {
        var newIntensity = theme.animationIntensity
        if (newIntensity !== intensity) {
          intensity = newIntensity
          startBreathingFloat()
        }
      }
      var colorChanged = !prevTheme || !theme || prevTheme.primaryColor !== theme.primaryColor
        || prevTheme.accentColor !== theme.accentColor || prevTheme.wordColors !== theme.wordColors
      if (colorChanged && wordEls.length) refreshWordColors()
    }

    function setLines(lines) { /* 行数据经 tick 的 lines 传入 */ }

    function tick(frameState) {
      if (!theme) return
      var now = frameState.currentTime
      var wallNow = performance.now()
      lastTime = now
      updateContainerVisuals(wallNow)

      var runtimeState = Runtime.getRuntimeState({
        lines: frameState.lines,
        currentLineIndex: frameState.currentLineIndex,
        currentTime: now,
        getLineEndTime: RenderHints.getLineRenderEndTime
      })

      showText = frameState.showText !== false
      var line = runtimeState.activeLine
      var key = line ? line.startTime : null

      if (!showText || !line) {
        if (currentLineEl) {
          var old = currentLineEl
          var oldProfile = wordEls.length ? wordEls[0].renderProfile : null
          wordEls = []
          currentLineEl = null
          currentLineKey = null
          exitLine(old, oldProfile)
        }
        showEmpty(showText && !line)
        window.FoliaSubtitleOverlay.update({
          hostEl: host,
          showText: showText,
          activeLine: null,
          recentCompletedLine: runtimeState.recentCompletedLine,
          nextLines: runtimeState.nextLines,
          theme: theme
        })
        return
      }

      showEmpty(false)

      if (key !== currentLineKey) {
        var previousEl = currentLineEl
        var previousProfile = wordEls.length ? wordEls[0].renderProfile : null
        wordEls = []
        renderLine(line, frameState.lines, frameState.currentLineIndex)
        if (previousEl) exitLine(previousEl, previousProfile)
      }

      updateWordStates(now, wallNow)

      window.FoliaSubtitleOverlay.update({
        hostEl: host,
        showText: showText,
        activeLine: line,
        recentCompletedLine: runtimeState.recentCompletedLine,
        nextLines: runtimeState.nextLines,
        theme: theme
      })
    }

    function destroy() {
      exitingLines.forEach(function (x) { x.el.remove() })
      exitingLines = []
      currentLineAnim = null
      floatCfg = null
      if (floatEl) { floatEl.remove(); floatEl = null }
      lineHost = null
      currentLineEl = null
      wordEls = []
      emptyEl = null
      window.FoliaSubtitleOverlay.destroy()
      host = null
    }

    return {
      id: 'classic',
      mount: mount,
      setTheme: setTheme,
      setLines: setLines,
      setFontScale: function (s) { fontScale = s === undefined ? 1 : s },
      // 热更样式参数（wordSpacing 在每行渲染时读取，生效无需重建）
      setTuning: function (partial) {
        if (partial && Number.isFinite(Number(partial.wordSpacing))) {
          TUNING = (window.FoliaTunings && window.FoliaTunings.resolveModeTuning('classic', partial)) || TUNING
        }
      },
      tick: tick,
      destroy: destroy
    }
  }

  window.FoliaModeClassic = { create: createMode }
})()
