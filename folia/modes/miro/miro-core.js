// 米偌核心数据/时序/纸面：移植自 folia-major src/components/visualizer/miro/
//   miroTiming.ts、miroPaper.ts，以及它依赖的小工具：
//   utils/lyrics/alternateText.ts（resolveSubtitleContentMode / resolveLyricAlternateText / resolveLyricSubtitleTracks）
//   utils/lyrics/estimatedLineTiming.ts（buildTimedWords / estimateLrcLineEndTime）
// 插件适配差异（不改全局 lyrics-data.js，避免波及其他模式）：
//   插件 adaptLine 无 characters 时已生成均分 words 但未标 estimatedWordTiming，且 line.endTime 被拉成下一行起点；
//   这里按上游 parserCore 纯 LRC 口径补回 estimateLrcLineEndTime + estimatedWordTiming:true（untimed 书写节奏所需），
//   有真实逐字 characters 的行用末字 endTime 作为演唱结束时间供书写节奏用；页面驻留时间另按用户要求
//   改为下一句歌词开始时才退场（尾句驻留到换曲/回退），不再沿用上游唱完即隐或 0.6s 短留白规则。
(function () {
  'use strict'

  var MIRO_DEFAULT_TUNING = {
    snowNight: false,
    swapTranslation: false,
    transparent: false,
    keywordColors: true,
    themeColorMix: 1,
    frameRate: 0
  }

  function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value))
  }

  function numberWithin(value, fallback, low, high) {
    var n = Number(value)
    return Number.isFinite(n) ? clamp(n, low, high) : fallback
  }

  // 上游 tuning.ts normalize：snowNight 与 transparent 互斥（transparent 优先压住 snowNight）
  function normalizeMiroTuning(raw) {
    var src = raw && typeof raw === 'object' ? raw : {}
    var d = MIRO_DEFAULT_TUNING
    var transparent = typeof src.transparent === 'boolean' ? src.transparent : d.transparent
    return {
      snowNight: src.snowNight === true && transparent !== true,
      swapTranslation: src.swapTranslation === true,
      transparent: transparent,
      keywordColors: typeof src.keywordColors === 'boolean' ? src.keywordColors : d.keywordColors,
      themeColorMix: numberWithin(src.themeColorMix, d.themeColorMix, 0, 1),
      frameRate: numberWithin(src.frameRate, d.frameRate, 0, 240)
    }
  }

  function resolveFontWeight(weight, fallback) {
    var w = Number(weight)
    if (!Number.isFinite(w) || w < 100) return fallback
    return Math.round(clamp(w, 100, 900) / 10) * 10
  }

  // ---------------- 副字幕/译文文本（alternateText.ts） ----------------

  function resolveSingleTrackSubtitleMode(mode) {
    return mode === 'both' ? 'translation' : mode
  }

  function findAlternateText(alternateTexts, role) {
    if (!Array.isArray(alternateTexts)) return null
    for (var i = 0; i < alternateTexts.length; i += 1) {
      var entry = alternateTexts[i]
      if (entry && entry.role === role && entry.text && entry.text.trim()) return entry.text.trim()
    }
    return null
  }

  function resolveTrackText(source, role) {
    var directText = role === 'translation' ? source.translation : source.romanization
    return (directText && String(directText).trim()) || findAlternateText(source.alternateTexts, role)
  }

  function resolveLyricAlternateText(source, mode) {
    var singleTrackMode = resolveSingleTrackSubtitleMode(mode)
    if (!source || singleTrackMode === 'none') return null
    return resolveTrackText(source, singleTrackMode)
  }

  function resolveLyricSubtitleTracks(source, mode, isReadable) {
    if (!source || mode === 'none') return []
    var readable = typeof isReadable === 'function' ? isReadable : function () { return true }
    var roles = mode === 'both' ? ['romanization', 'translation'] : [mode]
    var tracks = []
    for (var i = 0; i < roles.length; i += 1) {
      var role = roles[i]
      var text = resolveTrackText(source, role)
      if (!text || !readable(text)) continue
      var dup = tracks.some(function (track) { return track.text === text })
      if (!dup) tracks.push({ role: role, text: text })
    }
    return tracks
  }

  function resolveSubtitleContentMode(mode, legacyShowTranslation) {
    if (mode !== undefined && mode !== null) return mode
    return legacyShowTranslation !== false ? 'translation' : 'none'
  }

  function readableMiroText(text) {
    return /[\p{L}\p{N}]/u.test(text)
  }

  // ---------------- 时间估算（estimatedLineTiming.ts） ----------------

  function splitGraphemes(text) {
    return window.FoliaGraphemeTiming.splitLyricGraphemes(text)
  }

  function buildTimedWords(text, startTime, endTime) {
    var duration = Math.max(endTime - startTime, 0.1)
    var rawTokens = String(text || '').split(/\s+/).filter(function (token) { return Boolean(token) })
    var words = []
    var tokens = []
    var totalWeight = 0

    for (var t = 0; t < rawTokens.length; t += 1) {
      var token = rawTokens[t]
      if (/[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/.test(token)) {
        var chars = splitGraphemes(token)
        for (var c = 0; c < chars.length; c += 1) {
          var isPunctuation = /[，。！？、：；"'）]/.test(chars[c])
          var weight = isPunctuation ? 0 : 1
          tokens.push({ text: chars[c], weight: weight })
          totalWeight += weight
        }
      } else {
        var wWeight = 1 + token.length * 0.15
        tokens.push({ text: token, weight: wWeight })
        totalWeight += wWeight
      }
    }

    if (totalWeight === 0) totalWeight = 1
    var activeDuration = duration * 0.9
    var timePerWeight = activeDuration / totalWeight
    var currentWordStart = startTime

    for (var i = 0; i < tokens.length; i += 1) {
      var item = tokens[i]
      var wordDuration = item.weight * timePerWeight
      var finalDuration = Math.max(wordDuration, 0.05)
      words.push({ text: item.text, startTime: currentWordStart, endTime: currentWordStart + finalDuration })
      currentWordStart += item.weight > 0 ? wordDuration : 0.05
    }

    if (words.length > 0) {
      var lastWord = words[words.length - 1]
      if (lastWord.endTime > endTime) {
        var scale = (endTime - startTime) / (lastWord.endTime - startTime)
        for (var j = 0; j < words.length; j += 1) {
          words[j].startTime = startTime + (words[j].startTime - startTime) * scale
          words[j].endTime = startTime + (words[j].endTime - startTime) * scale
        }
      }
    }
    return words
  }

  function estimateLrcLineEndTime(text, startTime, nextStartTime) {
    var duration = nextStartTime !== undefined ? nextStartTime - startTime : 5
    var estimatedReadingTime = String(text || '').length * 0.5
    if (duration > estimatedReadingTime + 2 && duration > 5) {
      duration = Math.min(duration, estimatedReadingTime + 2)
    }
    return startTime + duration
  }

  // ---------------- 米偌页与书写时序（miroTiming.ts） ----------------

  var ease = function (n) { return 0.5 - 0.5 * Math.cos(Math.PI * clamp(n, 0, 1)) }

  function miroPage(line, next) {
    // 用户口径：笔画写完后继续驻留，到下一句歌词开始才消失；尾句无下一句则一直驻留到换曲/回退。
    // end 取 next 使退场淡出在 [next-exit, next] 内完成、于 next 精确归零，下一行随即入场，两行不叠字。
    // span 用有限值保证 enter/exit 有限；miroTiming 的书写 end 另取 min(line.endTime, next)，不被驻留拉长。
    var end = Number.isFinite(next) ? next : Infinity
    var spanEnd = Number.isFinite(end) ? end : Math.max(line.endTime, line.startTime + 1)
    var span = Math.max(0, spanEnd - line.startTime)
    return {
      start: line.startTime,
      end: end,
      enter: Math.min(1 / 6, span * 0.3),
      exit: Math.min(0.16, span * 0.22),
      duration: Math.max(0.001, Math.min(next, line.endTime) - line.startTime)
    }
  }

  function miroPageMotion(page, time, still) {
    var elapsed = time - page.start
    var visible = elapsed >= 0 && time < page.end
    var opacity = visible ? ease(elapsed / page.enter) * ease((page.end - time) / page.exit) : 0
    var liftBase = 1 - clamp(elapsed * 3, 0, 1)
    return {
      opacity: opacity,
      lift: still ? 0 : 24 * liftBase * liftBase * liftBase,
      zoom: still ? 1 : 0.94 + 0.1 * clamp(elapsed / page.duration, 0, 1)
    }
  }

  function hasWordTiming(line) {
    if (!line.words || !line.words.length) return false
    if (line.estimatedWordTiming !== true || line.words.some(function (word) { return word.syllables && word.syllables.length })) return true
    var estimated = buildTimedWords(line.fullText, line.startTime, line.endTime)
    if (estimated.length !== line.words.length) return true
    for (var i = 0; i < line.words.length; i += 1) {
      var w = line.words[i]
      var e = estimated[i]
      if (w.text !== e.text || w.startTime !== e.startTime || w.endTime !== e.endTime) return true
    }
    return false
  }

  function miroTiming(line, next, wordColors) {
    if (next === undefined) next = Infinity
    var page = miroPage(line, next)
    var end = Math.min(line.endTime, next)
    var span = Math.max(0, end - line.startTime)
    var finish = Math.min(end - Math.min(0.08, span * 0.12), page.end - page.exit - Math.min(0.04, span * 0.05))
    var latestStart = finish - Math.min(0.12, span * 0.4)
    var timed = hasWordTiming(line)
    var glyphs = window.FoliaGraphemeTiming.buildLineGraphemeTimeline(timed ? line : Object.assign({}, line, { words: [] }))
    var overlap = Math.max(1.35, glyphs.length * 0.22)
    var step = Math.min(span * 0.84, finish - line.startTime) / (glyphs.length - 1 + overlap)
    var ranges = window.FoliaWordColoring.buildWordColorRanges(glyphs.map(function (g) { return g.char }).join(''), wordColors)
    var offset = 0
    var index = 0
    return glyphs.map(function (g, i) {
      while (index < ranges.length && ranges[index].endOffset <= offset) index += 1
      var range = ranges[index]
      offset += g.char.length
      var color = range && range.startOffset < offset ? range.color : undefined
      var startTime = timed
        ? Math.max(line.startTime, Math.min(g.startTime, latestStart))
        : line.startTime + i * step
      var writeTime = timed
        ? Math.max(window.FoliaMiroStrokes.resolveWriteWindowEnd(startTime, g.endTime) - startTime, Math.min(1, span * overlap / glyphs.length))
        : step * overlap
      var duration = Math.max(0.001, Math.min(writeTime, finish - startTime))
      return Object.assign({}, g, { color: color, startTime: startTime, duration: duration })
    })
  }

  // 只用与选中译文匹配的时间轴；插件歌词一般无 alternateTexts 音节轴，自动回退整行书写节奏
  function swapMiroLine(line, next) {
    if (next === undefined) next = Infinity
    var text = resolveLyricAlternateText(line, 'translation')
    if (!text || !readableMiroText(text) || text === line.fullText.trim()) return line
    var tracks = line.alternateTexts || []
    var syllables
    for (var i = 0; i < tracks.length; i += 1) {
      var track = tracks[i]
      if (track && track.role === 'translation' && track.text.trim() === text && track.syllables && track.syllables.length) {
        syllables = track.syllables
        break
      }
    }
    var validSyllables = Boolean(syllables && syllables.every(function (s) {
      return Number.isFinite(s.startTime) && Number.isFinite(s.endTime)
        && s.endTime > s.startTime && s.endTime > line.startTime && s.startTime < line.endTime
    }))
    var words = validSyllables ? syllables : []
    var alternateTexts = line.alternateTexts ? line.alternateTexts.filter(function (track) { return track.role !== 'translation' }) : line.alternateTexts
    return Object.assign({}, line, {
      fullText: text,
      words: words,
      estimatedWordTiming: false,
      endTime: Math.min(line.endTime, next),
      translation: line.fullText,
      alternateTexts: alternateTexts
    })
  }

  // 把插件 adaptedLines 规整成上游 miro 语义的 Line 序列（供 miroPage / miroTiming / computeLyricPhase 共用）
  function normalizeMiroLines(rawLines) {
    if (!Array.isArray(rawLines)) return []
    var out = new Array(rawLines.length)
    for (var i = 0; i < rawLines.length; i += 1) {
      var line = rawLines[i] || {}
      var nextStart = i + 1 < rawLines.length && rawLines[i + 1] ? rawLines[i + 1].startTime : undefined
      var words = Array.isArray(line.words) ? line.words : []
      var realTimed = words.length > 0 && line.estimatedWordTiming !== true && line.isWordByWord !== false
      var startTime = Number(line.startTime) || 0
      var endTime
      var estimatedFlag
      if (realTimed) {
        var lastEnd = words[words.length - 1] && Number(words[words.length - 1].endTime)
        endTime = Number.isFinite(lastEnd) && lastEnd > startTime ? lastEnd : Number(line.endTime)
        if (!Number.isFinite(endTime) || endTime <= startTime) {
          endTime = nextStart !== undefined ? nextStart : startTime + 4
        }
        estimatedFlag = false
      } else {
        endTime = estimateLrcLineEndTime(line.fullText || '', startTime, nextStart)
        words = []
        estimatedFlag = true
      }
      out[i] = Object.assign({}, line, {
        startTime: startTime,
        endTime: endTime,
        words: words,
        estimatedWordTiming: estimatedFlag
      })
    }
    return out
  }

  function applyMiroSwapLines(baseLines, swapTranslation) {
    if (!swapTranslation) return baseLines
    return baseLines.map(function (line, i) {
      var next = i + 1 < baseLines.length ? baseLines[i + 1].startTime : Infinity
      return swapMiroLine(line, next)
    })
  }

  // ---------------- 纸面配色与波纹（miroPaper.ts） ----------------

  function paperColors(light) {
    return light
      ? { center: '#fffbee', edge: '#dbd7c6', wave: '#4946351a' }
      : { center: '#21485a', edge: '#070f20', wave: '#99e5ff32' }
  }

  function miroPalette(theme, subtitle, light, mix) {
    theme = theme || {}
    subtitle = subtitle || theme
    var paper = paperColors(light)
    var mixColors = window.FoliaColorMix.mixColors
    var blend = function (original, target) {
      return mix === 0 ? original : mix === 1 ? target : mixColors(original, target, mix)
    }
    return {
      center: blend(paper.center, mixColors(theme.backgroundColor, theme.accentColor, 0.18)),
      edge: blend(paper.edge, theme.backgroundColor),
      wave: mixColors(light ? '#494635' : '#99e5ff', theme.accentColor, mix, (light ? 26 : 50) / 255),
      ink: blend(light ? '#111925' : '#fff9eb', theme.primaryColor),
      caption: blend(light ? '#6a5941' : '#ffda98', subtitle.secondaryColor)
    }
  }

  // 在固定 1600×900 世界坐标画纸面；powerMax 由调用方按宿主量程传入（插件 audioPower 为 0~1，传 1）
  function drawMiroPaper(ctx, time, power, light, powerMax, palette) {
    if (powerMax === undefined) powerMax = 255
    if (palette === undefined) palette = paperColors(light)
    var gradient = ctx.createRadialGradient(800 + 440 * Math.cos(0.4 * time), 380, 10, 800, 450, 1060)
    gradient.addColorStop(0, palette.center)
    gradient.addColorStop(1, palette.edge)
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 1600, 900)
    ctx.strokeStyle = palette.wave
    ctx.lineWidth = 1
    var amplitude = 40 * clamp(power / powerMax, 0, 1)
    for (var k = 0; k < 36; k += 1) {
      ctx.beginPath()
      for (var x = -10; x <= 1620; x += 10) {
        var y = 615 + 125 * Math.sin(x / 358 + time * 0.74 + k * 0.032)
          + 50 * Math.sin(x / 197 - time * 0.87 + k * 0.045) + k * 4 + amplitude * Math.cos(x / 200 + time)
        ctx.lineTo(x, y)
      }
      ctx.stroke()
    }
  }

  window.FoliaMiroCore = {
    MIRO_DEFAULT_TUNING: MIRO_DEFAULT_TUNING,
    normalizeMiroTuning: normalizeMiroTuning,
    resolveFontWeight: resolveFontWeight,
    estimateLrcLineEndTime: estimateLrcLineEndTime,
    buildTimedWords: buildTimedWords,
    resolveSubtitleContentMode: resolveSubtitleContentMode,
    resolveLyricAlternateText: resolveLyricAlternateText,
    resolveLyricSubtitleTracks: resolveLyricSubtitleTracks,
    readableMiroText: readableMiroText,
    miroPage: miroPage,
    miroPageMotion: miroPageMotion,
    miroTiming: miroTiming,
    swapMiroLine: swapMiroLine,
    normalizeMiroLines: normalizeMiroLines,
    applyMiroSwapLines: applyMiroSwapLines,
    miroPalette: miroPalette,
    drawMiroPaper: drawMiroPaper
  }
})()
