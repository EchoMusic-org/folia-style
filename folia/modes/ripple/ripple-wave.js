// 波纹歌词模式：节拍生成/实时节拍检测/波形背景状态机/材质相位/主题色 纯逻辑模块。
// IIFE 形式挂载 window.FoliaRippleWave，不依赖 GPU，可在 Node vm 沙箱中直接测试。
// 公式与状态机严格对齐 A:/波纹歌词复刻/index.html 的对应实现。
(function () {
  'use strict'

  // ==========================================================================
  // 通用工具
  // ==========================================================================
  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v))
  }

  // 0..1 RGB → CSS rgba() 字符串（通道夹紧后四舍五入到 0..255）
  function rgb01ToCss(rgb, alpha) {
    var a = alpha === undefined ? 1 : alpha
    var rv = rgb && rgb[0]
    var gv = rgb && rgb[1]
    var bv = rgb && rgb[2]
    var to255 = function (v) {
      var n = Number(v)
      if (!Number.isFinite(n)) n = 0
      return Math.round(clamp(n, 0, 1) * 255)
    }
    return 'rgba(' + to255(rv) + ',' + to255(gv) + ',' + to255(bv) + ',' + a + ')'
  }

  // hex（#rgb/#rgba/#rrggbb/#rrggbbaa）→ 0..1 RGB，解析失败返回 [0,0,0]
  function hexToRgb01(hex) {
    if (typeof hex !== 'string') return [0, 0, 0]
    var h = hex.trim().replace(/^#/, '')
    if (h.length === 3 || h.length === 4) {
      h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2)
    } else if (h.length === 8) {
      h = h.slice(0, 6)
    }
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return [0, 0, 0]
    var n = parseInt(h, 16)
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
  }

  // 内置 5 套配色（顺序与 id 对齐源 PALETTE_PRESETS 及 ripple-shaders 暴露的 palettes）
  var BUILTIN_PALETTES = [
    { id: 'purple', name: '星黛紫', colors: ['#8f6bf2', '#c9b3ff', '#241b52'] },
    { id: 'blue', name: '冰川蓝', colors: ['#4c8dff', '#a8d8ff', '#10284d'] },
    { id: 'orange', name: '落日橙', colors: ['#ff7a45', '#ffc59e', '#3b1622'] },
    { id: 'green', name: '翡翠绿', colors: ['#35c79a', '#a5f2d2', '#0d2e2a'] },
    { id: 'pink', name: '玫瑰粉', colors: ['#ef5da8', '#ffc2e2', '#33142b'] }
  ]

  function getPaletteList() {
    var shaders = window.FoliaRippleShaders
    if (shaders && Array.isArray(shaders.palettes) && shaders.palettes.length) {
      return shaders.palettes
    }
    return BUILTIN_PALETTES
  }

  function findPalette(id) {
    var list = getPaletteList()
    var found = null
    var i
    for (i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) { found = list[i]; break }
    }
    if (!found) {
      for (i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === 'purple') { found = list[i]; break }
      }
    }
    if (!found) {
      for (i = 0; i < BUILTIN_PALETTES.length; i++) {
        if (BUILTIN_PALETTES[i].id === 'purple') { found = BUILTIN_PALETTES[i]; break }
      }
    }
    return found || BUILTIN_PALETTES[0]
  }

  function paletteToTriple(preset) {
    var cols = preset && Array.isArray(preset.colors) && preset.colors.length >= 3
      ? preset.colors
      : BUILTIN_PALETTES[0].colors
    return [hexToRgb01(cols[0]), hexToRgb01(cols[1]), hexToRgb01(cols[2])]
  }

  // 解析 CSS 颜色为 0..1 RGB；优先复用宿主 FoliaColorMix.parseColorChannels（返回 0..255）
  function parseCssColor01(color) {
    if (typeof color !== 'string') return null
    var s = color.trim()
    if (!s) return null

    var mix = window.FoliaColorMix
    if (mix && typeof mix.parseColorChannels === 'function') {
      try {
        var ch = mix.parseColorChannels(s)
        if (ch && Number.isFinite(ch.r) && Number.isFinite(ch.g) && Number.isFinite(ch.b)) {
          return [
            clamp(ch.r / 255, 0, 1),
            clamp(ch.g / 255, 0, 1),
            clamp(ch.b / 255, 0, 1)
          ]
        }
      } catch (e) { /* 回退自带解析 */ }
    }

    // 自带 hex 解析兜底
    if (s.charAt(0) === '#') {
      var h = s.slice(1)
      if (/^[0-9a-fA-F]{3,4}$/.test(h)) {
        return [
          parseInt(h.charAt(0) + h.charAt(0), 16) / 255,
          parseInt(h.charAt(1) + h.charAt(1), 16) / 255,
          parseInt(h.charAt(2) + h.charAt(2), 16) / 255
        ]
      }
      if (/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h)) {
        return [
          parseInt(h.slice(0, 2), 16) / 255,
          parseInt(h.slice(2, 4), 16) / 255,
          parseInt(h.slice(4, 6), 16) / 255
        ]
      }
      return null
    }

    // 自带 rgb()/rgba() 解析兜底
    var m = s.match(/^rgba?\(([^)]+)\)$/i)
    if (m) {
      var parts = m[1].split(/[\s,\/]+/).filter(function (x) { return x.length > 0 }).slice(0, 3)
      if (parts.length < 3) return null
      var out = []
      for (var i = 0; i < 3; i++) {
        var p = parts[i]
        var isPct = /%$/.test(p)
        var num = parseFloat(p)
        if (!Number.isFinite(num)) return null
        if (isPct) num = num * 2.55
        out.push(clamp(num / 255, 0, 1))
      }
      return out
    }
    return null
  }

  // 0..1 RGB → HSL（h 为 0..360 度，s/l 为 0..1）
  function rgb01ToHsl(rgb) {
    var r = rgb[0], g = rgb[1], b = rgb[2]
    var max = Math.max(r, g, b)
    var min = Math.min(r, g, b)
    var d = max - min
    var l = (max + min) / 2
    var h = 0
    var s = 0
    if (d > 1e-6) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
      if (max === r) h = ((g - b) / d) % 6
      else if (max === g) h = (b - r) / d + 2
      else h = (r - g) / d + 4
      h *= 60
      h = ((h % 360) + 360) % 360
    }
    return { h: h, s: s, l: l }
  }

  // HSL（h 度 / s,l 0..1）→ 0..1 RGB
  function hslToRgb01(h, s, l) {
    h = ((h % 360) + 360) % 360
    s = clamp(s, 0, 1)
    l = clamp(l, 0, 1)
    if (s <= 0) return [l, l, l]
    var c = (1 - Math.abs(2 * l - 1)) * s
    var hp = h / 60
    var x = c * (1 - Math.abs((hp % 2) - 1))
    var r1 = 0, g1 = 0, b1 = 0
    if (hp < 1) { r1 = c; g1 = x; b1 = 0 }
    else if (hp < 2) { r1 = x; g1 = c; b1 = 0 }
    else if (hp < 3) { r1 = 0; g1 = c; b1 = x }
    else if (hp < 4) { r1 = 0; g1 = x; b1 = c }
    else if (hp < 5) { r1 = x; g1 = 0; b1 = c }
    else { r1 = c; g1 = 0; b1 = x }
    var m = l - c / 2
    return [r1 + m, g1 + m, b1 + m]
  }

  // ==========================================================================
  // 1. 演示事件流（源 buildDemoTMH + parseTMHJson）
  // ==========================================================================
  var DEMO_BPM = 108
  var DEMO_BEAT_SEC = 60 / DEMO_BPM

  // 源 TMH time 精度规则：字符串 toFixed(4) → parseFloat → Math.trunc(t*1000)
  function timeStrToMs(tSec) {
    return Math.trunc(parseFloat(tSec.toFixed(4)) * 1000)
  }

  // 生成 [fromMs, toMs] 内排序好的演示节拍事件；按拍号索引范围计算，复杂度只与窗口宽度有关
  function buildDemoEvents(fromMs, toMs) {
    var from = Number.isFinite(Number(fromMs)) ? Number(fromMs) : 0
    var to = Number.isFinite(Number(toMs)) ? Number(toMs) : 0
    if (to < from) return []

    var bStart = Math.max(0, Math.floor(from / 1000 / DEMO_BEAT_SEC) - 4)
    var bEnd = Math.ceil(to / 1000 / DEMO_BEAT_SEC) + 4
    var list = []
    var pushIfIn = function (tMs, inten, sharp) {
      if (tMs >= from && tMs <= to) list.push({ t: tMs, i: inten, s: sharp })
    }

    for (var b = bStart; b < bEnd; b++) {
      var tSec = b * DEMO_BEAT_SEC
      var barPos = b % 4
      // 与源 buildDemoTMH 完全一致的强弱拍公式
      var intensity = barPos === 0 ? 0.95 : (barPos === 2 ? 0.78 : 0.48 + 0.12 * Math.sin(b * 1.7))
      var sharpness = barPos === 0 ? 0.75 : (0.28 + 0.2 * Math.abs(Math.sin(b * 0.9)))
      pushIfIn(timeStrToMs(tSec), intensity, sharpness)
      // 奇数拍额外补一个半拍 curve 点
      if (b % 2 === 1) {
        pushIfIn(timeStrToMs(tSec + DEMO_BEAT_SEC * 0.5), 0.32, 0.42)
      }
    }
    list.sort(function (a, b) { return a.t - b.t })
    return list
  }

  // ==========================================================================
  // 2. 实时音频节拍检测器（宿主对数频谱 bins → 底鼓/军鼓双频段脉冲事件）
  // ==========================================================================
  var BEAT_DEFAULT_FMIN = 20
  var BEAT_DEFAULT_FMAX = 20000
  var BEAT_KICK_LO = 45
  var BEAT_KICK_HI = 170
  var BEAT_SNARE_LO = 170
  var BEAT_SNARE_HI = 1300
  var BEAT_HI_LO = 3750
  var BEAT_HI_HI = 11250
  var BEAT_HISTORY_FRAMES = 43       // 自适应参考窗口：约 2 秒历史（按宿主 24fps 频谱）
  var BEAT_MIN_HISTORY = 7           // 最少历史帧数，冷启动约 0.3 秒内只播种不触发
  var BEAT_KICK_GAP_MS = 190         // 底鼓最小触发间隔
  var BEAT_SNARE_GAP_MS = 170        // 军鼓/中高频最小触发间隔
  var BEAT_MIN_GAP_MS = 100          // 全局最小事件间隔，避免同一瞬态同时重置两个槽位
  var BEAT_KICK_K = 1.5
  var BEAT_KICK_FLOOR = 0.007        // 底鼓正通量噪声门（宿主 0..1 频谱幅值量纲）
  var BEAT_SNARE_K = 1.5
  var BEAT_SNARE_FLOOR = 0.007       // 中高频正通量噪声门
  var BEAT_SEEK_GAP_MS = 500         // 频谱帧到达断层阈值：超过则重播种历史，防模拟兜底切回 live 误触发
  var BEAT_BACK_SEEK_MS = 450        // 播放时间倒退兜底阈值：须大于宿主位置心跳重新对时的回跳幅度（实测可达三百多毫秒）

  // 按对数 bin 与 [lo, hi] Hz 的线性频率重叠宽度构建归一化权重。
  // 原版频段取的是等宽线性 FFT bin 的平均；宿主 bins 为对数分布，
  // 若取线性频率点映射回对数索引，高端步长会小于 bin 间距而大量重复同一 bin。
  function buildBandWeights(n, fMin, fMax, lo, hi) {
    var weights = new Array(n)
    var ratio = Math.pow(fMax / fMin, 1 / n)
    var total = 0
    for (var i = 0; i < n; i++) {
      var bLo = fMin * Math.pow(ratio, i)
      var bHi = bLo * ratio
      var overlap = Math.min(bHi, hi) - Math.max(bLo, lo)
      var w = overlap > 0 ? overlap : 0
      weights[i] = w
      total += w
    }
    if (total > 0) {
      for (var j = 0; j < n; j++) weights[j] = weights[j] / total
    }
    return weights
  }

  function weightedBandMean(bins, weights) {
    var sum = 0
    for (var i = 0; i < bins.length; i++) {
      var v = Number(bins[i])
      if (Number.isFinite(v)) sum += v * weights[i]
    }
    return sum
  }

  function fluxThreshold(hist, kBase, floorBase, sensScale) {
    var end = hist.length - 1
    var start = Math.max(0, end - BEAT_HISTORY_FRAMES)
    var count = end - start
    if (count < BEAT_MIN_HISTORY - 1) return Infinity
    var sum = 0
    for (var i = start; i < end; i++) sum += hist[i]
    var mean = sum / count
    var varSum = 0
    for (var j = start; j < end; j++) {
      var d = hist[j] - mean
      varSum += d * d
    }
    return mean + (kBase * Math.sqrt(varSum / count) + floorBase) * sensScale
  }

  function createBeatDetector() {
    var smooth = null
    var prevKick = null
    var prevSnare = null
    var kickHist = []
    var snareHist = []
    var weightsKey = ''
    var kickWeights = null
    var snareWeights = null
    var hiWeights = null
    var lastSeq = -1
    var lastTimestamp = -1
    var lastFeedT = null   // 上一帧的播放时间（仅用于大幅倒退兜底）
    var lastFeedAt = null  // 上一帧的到达时刻（单调时钟，冷却与断流判定都用它）
    var lastKickAt = null
    var lastSnareAt = null
    var lastEventAt = null

    function clearDetectionHistory() {
      prevKick = null
      prevSnare = null
      kickHist = []
      snareHist = []
      lastFeedT = null
      lastFeedAt = null
      lastKickAt = null
      lastSnareAt = null
      lastEventAt = null
    }

    function feed(spec, playbackMs, sensitivity) {
      if (!spec || !Array.isArray(spec.bins) || spec.bins.length === 0 || spec.state !== 'playing') {
        return null
      }

      // 去重：同一频谱帧不能在高刷 rAF 下重复消费
      if (spec.seq !== undefined) {
        if (spec.seq === lastSeq) return null
      } else if (spec.timestamp && spec.timestamp === lastTimestamp) {
        return null
      }
      lastSeq = spec.seq
      lastTimestamp = spec.timestamp

      var bins = spec.bins
      var n = bins.length
      var fMin = Number.isFinite(spec.minFrequency) && spec.minFrequency > 0
        ? spec.minFrequency
        : BEAT_DEFAULT_FMIN
      var fMax = Number.isFinite(spec.maxFrequency) && spec.maxFrequency > fMin
        ? spec.maxFrequency
        : BEAT_DEFAULT_FMAX
      var key = n + ':' + fMin + ':' + fMax
      if (key !== weightsKey || !kickWeights || !snareWeights || !hiWeights) {
        weightsKey = key
        kickWeights = buildBandWeights(n, fMin, fMax, BEAT_KICK_LO, BEAT_KICK_HI)
        snareWeights = buildBandWeights(n, fMin, fMax, BEAT_SNARE_LO, BEAT_SNARE_HI)
        hiWeights = buildBandWeights(n, fMin, fMax, BEAT_HI_LO, BEAT_HI_HI)
      }
      var kickLevel = weightedBandMean(bins, kickWeights)
      var snareLevel = weightedBandMean(bins, snareWeights)
      var hi = weightedBandMean(bins, hiWeights)
      smooth = smooth === null ? kickLevel : smooth * 0.75 + kickLevel * 0.25

      // 事件时间用逐帧外推的 playbackMs：宿主 spec.timePos 跟随原生 time-update
      // 每 250ms 才跳一次，直接用会把事件时间量化到 250ms 网格。
      var t = Number.isFinite(playbackMs)
        ? Math.round(playbackMs)
        : (Number.isFinite(spec.timePos) ? Math.round(spec.timePos * 1000) : 0)

      // 冷却与断流判定用频谱帧到达时刻（单调时钟），不用播放时间：播放时间每 5 秒被宿主位置心跳
      // 重新对时一次，实测单次可回跳三百多毫秒，拿它算冷却会吞掉回跳后半秒内的鼓点，拿它判 seek 会误清历史。
      // 独立调用未带到达时刻时退回播放时间。
      var now = Number(spec.receivedAt)
      if (!(Number.isFinite(now) && now > 0)) now = t

      // 频谱中断后恢复（从模拟兜底切回）或播放时间大幅倒退（真实 seek 的兜底，正常由 ripple.js 调 reset）：
      // 清空历史与基线重播种。心跳对时量级的小幅回退不清历史。
      if ((lastFeedAt !== null && now - lastFeedAt > BEAT_SEEK_GAP_MS) ||
          (lastFeedT !== null && t < lastFeedT - BEAT_BACK_SEEK_MS)) {
        clearDetectionHistory()
      }
      lastFeedAt = now
      lastFeedT = t

      // 正通量：dB 映射后的宿主 bins 基线较高且相对平稳，比较单帧增量比绝对能量比值更稳
      var fluxK = prevKick === null ? 0 : Math.max(0, kickLevel - prevKick)
      var fluxS = prevSnare === null ? 0 : Math.max(0, snareLevel - prevSnare)
      prevKick = kickLevel
      prevSnare = snareLevel
      kickHist.push(fluxK)
      if (kickHist.length > BEAT_HISTORY_FRAMES + 2) kickHist.shift()
      snareHist.push(fluxS)
      if (snareHist.length > BEAT_HISTORY_FRAMES + 2) snareHist.shift()
      if (kickHist.length < BEAT_MIN_HISTORY) return null

      var sens = clamp(Number(sensitivity) || 1, 0.5, 2)
      // 灵敏度 0.5~2 映射到 1.15~0.7 的门槛缩放：低档只跟重拍，高档逐步纳入细分拍
      var sensScale = 1.3 - 0.3 * sens
      var thK = fluxThreshold(kickHist, BEAT_KICK_K, BEAT_KICK_FLOOR, sensScale)
      var thS = fluxThreshold(snareHist, BEAT_SNARE_K, BEAT_SNARE_FLOOR, sensScale)
      var okK = fluxK >= thK && (lastKickAt === null || now - lastKickAt >= BEAT_KICK_GAP_MS)
      var okS = fluxS >= thS && (lastSnareAt === null || now - lastSnareAt >= BEAT_SNARE_GAP_MS)
      if (!okK && !okS) return null
      if (lastEventAt !== null && now - lastEventAt < BEAT_MIN_GAP_MS) return null

      lastEventAt = now
      if (okK) lastKickAt = now
      if (okS) lastSnareAt = now

      // i 决定圆环亮度（amp = i*0.7+0.3）、s 决定扩散速度：底鼓偏高亮慢扩，军鼓/中高频偏中亮快扩
      var i, s
      if (okK && okS) {
        var bothStrength = Math.min(1, Math.max(0, (fluxK / Math.max(1e-4, thK) - 1) * 0.6 + (fluxS / Math.max(1e-4, thS) - 1) * 0.4))
        i = Math.min(1, 0.68 + bothStrength * 0.32)
        s = Math.min(0.95, 0.55 + hi * 0.5)
      } else if (okK) {
        var kStrength = Math.max(0, Math.min(1, fluxK / Math.max(0.015, thK * 2.2) - 0.25))
        i = Math.min(1, 0.38 + kStrength * 0.62)
        s = Math.min(0.75, 0.28 + (fluxS / Math.max(0.01, fluxK + fluxS)) * 0.45 + hi * 0.2)
      } else {
        var sStrength = Math.max(0, Math.min(1, fluxS / Math.max(0.015, thS * 2.2) - 0.25))
        i = Math.min(0.92, 0.34 + sStrength * 0.58)
        s = Math.min(1, 0.62 + hi * 0.45 + sStrength * 0.15)
      }
      return { t: t, i: i, s: s }
    }

    function reset() {
      smooth = null
      clearDetectionHistory()
      lastSeq = -1
      lastTimestamp = -1
    }

    function getSmooth() {
      return smooth
    }

    return { feed: feed, reset: reset, getSmooth: getSmooth }
  }

  // ==========================================================================
  // 3. 波形背景状态机（源 WaveBackgroundState 精确移植 + dt 归一 + live 模式）
  // ==========================================================================
  function createWaveBackground() {
    var bgUniform = new Float32Array(92) // 23 个 vec4
    var amp = new Float32Array(6)        // 槽位 1..5（0 不用）
    var speed = new Float32Array(6)
    var acc = new Float32Array(6)
    var ringSlot = 0
    var sCurveI = 0
    var sCurveS = 0
    var cursor = 0
    var events = []
    var lastPlayMs = 0 // 源构造函数初值；setEvents 未传 keepPlayMs 时置 -1
    var waveClockMs = 0
    var lastUpdateMode = ''
    // 最近一次非冻结帧算出的曲线输出：冻结帧（dt=0，暂停/冻结取帧）原样复用，不推进任何状态
    var outCurveI = 0.3
    var outCurveS = 0.3
    var outLeftR = 0.15
    var hasOutput = false
    // live 模式（实时音频律动）：底波与圆环的推进、消失完全沿用源原版机制，
    // 唯一区别是新圆环只在检测到节拍时产生；不做任何按音频能量的连续调制
    var lastLiveBeatMs = -1e9
    var lastLiveI = 0
    var lastLiveS = 0

    // 第一个 t > target 的下标（事件按 t 升序）
    function upperBound(arr, target) {
      var lo = 0
      var hi = arr.length
      while (lo < hi) {
        var mid = (lo + hi) >> 1
        if (arr[mid].t <= target) lo = mid + 1
        else hi = mid
      }
      return lo
    }

    function getBgUniform() {
      return bgUniform
    }

    function getCursor() {
      return cursor
    }

    // 设置模拟事件序列；keepPlayMs 为有限数值时按二分定位游标，否则从头开始
    function setEvents(nextEvents, keepPlayMs) {
      events = Array.isArray(nextEvents) ? nextEvents : []
      if (keepPlayMs !== undefined && keepPlayMs !== null && Number.isFinite(Number(keepPlayMs))) {
        var kp = Number(keepPlayMs)
        cursor = upperBound(events, kp)
        lastPlayMs = kp
      } else {
        cursor = 0
        lastPlayMs = -1
      }
    }

    // 跳转定位：只移动游标与上一帧播放时间，不补播历史事件，不清空已有圆环状态
    function seekTo(playMs) {
      var t = Number.isFinite(Number(playMs)) ? Number(playMs) : 0
      cursor = upperBound(events, t)
      lastPlayMs = t
    }

    // 实时事件直接触发圆环（立刻轮转槽位并写入 amp/speed/acc，与源节拍触发写法一致）
    function triggerLiveEvent(ev) {
      if (!ev) return
      var v7 = ringSlot + 1
      if (v7 >= 5) v7 = 1
      ringSlot = v7
      var rawI = Number(ev.i)
      var rawS = Number(ev.s)
      var ci = clamp(Number.isFinite(rawI) ? rawI : 0.1, 0.1, 1)
      var cs = clamp(Number.isFinite(rawS) ? rawS : 0.1, 0.1, 1)
      amp[v7] = ci * 0.7 + 0.3
      speed[v7] = cs
      acc[v7] = 0
      lastLiveBeatMs = waveClockMs
      lastLiveI = ci
      lastLiveS = cs
    }

    // 推进一帧状态，并把曲线输出写入 outCurveI/outCurveS/outLeftR（冻结帧不调用）
    function advance(mode, playMs, dtSec, step60, alpha) {
      lastUpdateMode = mode
      // 波纹时钟两种模式都按墙钟匀速推进，底波始终自然流动
      waveClockMs += dtSec * 1000
      var curveI = 0.3
      var curveS = 0.3
      var leftCircleR = 0.15

      if (mode === 'sim') {
        // --- 源 WaveBackgroundState.update 320-350 行：节拍触发与游标推进 ---
        var hasTMH = events.length > 0
        if (hasTMH) {
          if (playMs < lastPlayMs) cursor = 0 // 回退播放时游标清零
          lastPlayMs = playMs
          var oldCursor = cursor
          var v4 = oldCursor
          var n = events.length
          if (v4 < n) {
            while (v4 < n && events[v4].t <= playMs) v4++
            if (v4 !== oldCursor && v4 < n) {
              cursor = v4
              var v7 = ringSlot + 1
              if (v7 >= 5) v7 = 1
              ringSlot = v7
              // 源怪癖：读取推进后游标 v4 处（下一个未达事件）的强度/锐度
              var ev = events[v4]
              var inten = ev.i
              var sharp = ev.s
              var cInten = inten < 0.1 ? 0.1 : Math.min(1.0, inten)
              var cSharp = sharp < 0.1 ? 0.1 : Math.min(1.0, sharp)
              amp[v7] = cInten * 0.7 + 0.3
              speed[v7] = cSharp
              acc[v7] = 0.0
            }
            // 源仅在 v4 !== oldCursor && v4 < n 时写回 cursor；
            // 若 v4 越过末尾（v4 >= n）或未推进（v4 === oldCursor），cursor 保持原值
          }
        }

        // --- 源 359-373 行：曲线目标与平滑 ---
        if (hasTMH && cursor < events.length) {
          var curEv = events[cursor]
          var targetI = curEv.i * 0.7 + 0.3
          var targetS = curEv.s * 0.7 + 0.3
          sCurveI = sCurveI + (targetI - sCurveI) * alpha
          sCurveS = sCurveS + (targetS - sCurveS) * alpha
          curveI = sCurveI
          curveS = sCurveS
          leftCircleR = 0.27
        } else {
          // 源 else 分支直接输出基线 0.3/0.3/0.15，不改写 sCurveI/sCurveS
          curveI = 0.3
          curveS = 0.3
          leftCircleR = 0.15
        }
      } else {
        // --- live 模式：按最近一次实时节拍的年龄给出曲线目标（只由节拍驱动，无节拍时回到基线） ---
        var ageMs = waveClockMs - lastLiveBeatMs
        var liveTargetI = 0.3
        var liveTargetS = 0.3
        if (ageMs <= 1200) {
          liveTargetI = lastLiveI * 0.7 + 0.3
          liveTargetS = lastLiveS * 0.7 + 0.3
          leftCircleR = 0.27
        } else if (ageMs <= 1800) {
          // 1200..1800ms 线性收回到基线半径，避免圆环半径跳变
          leftCircleR = 0.27 + (0.15 - 0.27) * ((ageMs - 1200) / 600)
        } else {
          leftCircleR = 0.15
        }
        sCurveI = sCurveI + (liveTargetI - sCurveI) * alpha
        sCurveS = sCurveS + (liveTargetS - sCurveS) * alpha
        curveI = sCurveI
        curveS = sCurveS
      }

      // --- 源 377-387 行槽位推进：每帧 acc += 2 * speed（dt 归一），两种模式相同 ---
      // 源循环中除 acc 推进外没有任何 amp 衰减或 acc 自动清零：圆环带着原有强度向外走，
      // 走出波源包络（半径 0.8 屏高）后自然不可见；仅在节拍触发时 acc[slot] = 0
      for (var i = 1; i <= 5; i++) {
        acc[i] = acc[i] + 2 * speed[i] * step60
      }

      outCurveI = curveI
      outCurveS = curveS
      outLeftR = leftCircleR
      hasOutput = true
    }

    function update(opts) {
      opts = opts || {}
      var playMsNum = Number(opts.playMs)
      var playMs = Number.isFinite(playMsNum) ? playMsNum : 0
      var dtNum = Number(opts.dtSec)
      var dtSec = Math.max(0, Math.min(0.05, Number.isFinite(dtNum) ? dtNum : 0))
      var step60 = dtSec * 60
      // 60fps 下每帧系数 0.3（源 (target - cur) * 0.3 + cur），dt 归一后等价
      var alpha = step60 > 0 ? 1 - Math.pow(0.7, step60) : 0
      // 冻结帧（dt=0，暂停或冻结取帧）：沿用上一帧的模式与曲线输出，只重写颜色/尺寸/强度。
      // 暂停时调用方固定传 live，若照此切模式，模拟律动运行中暂停会让圆心光斑半径跳变
      var frozen = dtSec <= 0 && hasOutput
      var mode = frozen ? lastUpdateMode : (opts.mode === 'live' ? 'live' : 'sim')
      if (!frozen) advance(mode, playMs, dtSec, step60, alpha)
      var curveI = outCurveI
      var curveS = outCurveS
      var leftCircleR = outLeftR

      // --- 源 354-402 行：填充背景 uniform，索引与源逐项一致 ---
      var f = bgUniform
      var c1 = Array.isArray(opts.color1) ? opts.color1 : [1, 1, 1]
      var c2 = Array.isArray(opts.color2) ? opts.color2 : [1, 1, 1]
      var ch = function (arr, idx) {
        var v = Number(arr[idx])
        return Number.isFinite(v) ? v : 0
      }
      var wsRaw = opts.waveStrength
      var waveStrength = (wsRaw === undefined || wsRaw === null || !Number.isFinite(Number(wsRaw)))
        ? 1
        : Number(wsRaw)

      // cMagicColor / cLyricsColor（颜色乘 0.85）
      f[0] = ch(c1, 0) * 0.85
      f[1] = ch(c1, 1) * 0.85
      f[2] = ch(c1, 2) * 0.85
      f[3] = 1.0
      f[4] = ch(c2, 0) * 0.85
      f[5] = ch(c2, 1) * 0.85
      f[6] = ch(c2, 2) * 0.85
      f[7] = 1.0
      // data[2] 未用于背景，保持 0
      f[8] = 0; f[9] = 0; f[10] = 0; f[11] = 0

      // 槽位 1..5 → data[3..7]，每槽 (acc, speed, amp * waveStrength, 0)
      for (var slot = 1; slot <= 5; slot++) {
        var base = (slot + 2) * 4
        f[base] = acc[slot]
        f[base + 1] = speed[slot]
        f[base + 2] = amp[slot] * waveStrength
        f[base + 3] = 0
      }

      // data[8..11]
      var cw = Number(opts.canvasW)
      var chh = Number(opts.canvasH)
      f[32] = Number.isFinite(cw) ? cw : 0
      f[33] = Number.isFinite(chh) ? chh : 0
      // curveI 按基线 0.3 偏移缩放，waveStrength=1 时还原源值（两种模式同一量纲）
      var curveIOut = 0.3 + (curveI - 0.3) * waveStrength
      if (curveIOut < 0.05) curveIOut = 0.05
      else if (curveIOut > 1.5) curveIOut = 1.5
      f[34] = curveIOut
      f[35] = curveS
      f[36] = 0.2; f[37] = 1.0; f[38] = 0.4; f[39] = 0.4
      f[40] = 4.0; f[41] = 2.0; f[42] = 0.4; f[43] = 0.4
      f[44] = leftCircleR
      f[45] = 0.15
      f[46] = waveClockMs / 1000
      f[47] = 0
      // data[12..22]（f[48..91]）未使用，保持 0
      for (var z = 48; z < 92; z++) f[z] = 0
    }

    return {
      getBgUniform: getBgUniform,
      getCursor: getCursor,
      setEvents: setEvents,
      seekTo: seekTo,
      triggerLiveEvent: triggerLiveEvent,
      update: update
    }
  }

  // ==========================================================================
  // 4. 材质 in/loop/out 相位解析（源 706-757 行 fillLayerUniforms）
  // ==========================================================================
  function resolvePhase(mat, startMs, durMs, playMs) {
    if (!mat) return null
    var T = Number(durMs)
    if (!Number.isFinite(T)) T = 0
    var inD = mat.in && Number.isFinite(Number(mat.in.dur)) ? Number(mat.in.dur) : 1000
    var outD = mat.out && Number.isFinite(Number(mat.out.dur)) ? Number(mat.out.dur) : 1000
    var v9 = inD
    var v10 = outD
    var v40 = v10 + v9
    var loopExists = true
    var v7 = T
    if (T > v40 && loopExists) {
      v7 = T - v10 - v9 // loopD
    } else if (((v10 + v9) * 0.5) > v7 && loopExists) {
      v9 = 0
      v10 = 0
      v7 = T
    } else if (v40 !== 0) {
      var scaledIn = Math.floor(T * v9 / v40)
      var scaledOut = T - scaledIn
      v9 = scaledIn
      v10 = scaledOut
      v7 = 0
    } else {
      v7 = 0
    }

    var elapsed = Number(playMs) - Number(startMs)
    if (!(elapsed >= 0 && elapsed < T)) return null

    var phaseDur = 0
    var phaseTime = 0
    var animId = null
    if (elapsed < v9 && v9 !== 0) {
      // IN
      phaseDur = v9
      phaseTime = elapsed
      animId = mat.in ? mat.in.id : null
    } else if (elapsed >= v9 + v7 && v10 !== 0) {
      // OUT
      phaseDur = v10
      phaseTime = elapsed - v9 - v7
      animId = mat.out ? mat.out.id : null
    } else if (v7 !== 0) {
      // LOOP
      phaseDur = v7
      phaseTime = elapsed - v9
      animId = mat.loop ? mat.loop.id : null
    }
    if (!animId) return null
    return { animId: animId, phaseTime: phaseTime, phaseDur: phaseDur }
  }

  // ==========================================================================
  // 5. 文字层 uniform 写入（源 760-778 行）
  // ==========================================================================
  function writeLayerUniform(u32, f32, info) {
    info = info || {}
    u32.fill(0)

    var wc = Math.trunc(Number(info.wordCount))
    if (!Number.isFinite(wc)) wc = 1
    u32[0] = clamp(wc, 1, 20)

    var texW = Number(info.texW)
    var texH = Number(info.texH)
    var canvasW = Number(info.canvasW)
    var canvasH = Number(info.canvasH)
    f32[1] = texW / texH
    f32[2] = texW / canvasW
    f32[3] = texH / canvasH

    var posXNum = Number(info.posX)
    var posYNum = Number(info.posY)
    var posX = Number.isFinite(posXNum) ? posXNum : 0
    var posY = Number.isFinite(posYNum) ? posYNum : 0
    f32[4] = posX * 0.5 + 0.5
    f32[5] = 0.5 - posY * 0.5

    u32[6] = info.align === undefined ? 1 : info.align
    f32[7] = info.rotation || 0

    var pt = Number(info.phaseTime)
    var pd = Number(info.phaseDur)
    u32[8] = Number.isFinite(pt) ? Math.trunc(pt) : 0
    u32[9] = Number.isFinite(pd) ? Math.trunc(pd) : 0

    var wp = info.wordPosArr
    if (wp) {
      var len = Math.min(80, wp.length || 0)
      for (var k = 0; k < len; k++) {
        var v = Number(wp[k])
        f32[12 + k] = Number.isFinite(v) ? v : 0
      }
    }
  }

  // ==========================================================================
  // 6. 主题三色派生
  // ==========================================================================
  function rgb01ToHsv01(rgb) {
    var r = rgb[0], g = rgb[1], b = rgb[2]
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn
    var h = 0
    if (d > 1e-6) {
      if (mx === r) h = ((g - b) / d) % 6
      else if (mx === g) h = (b - r) / d + 2
      else h = (r - g) / d + 4
      h /= 6
      if (h < 0) h += 1
    }
    return [h, mx === 0 ? 0 : d / mx, mx]
  }

  function hsv01ToRgb(h, s, v) {
    h = ((h % 1) + 1) % 1
    var i = Math.floor(h * 6), f = h * 6 - i
    var p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s)
    switch (i % 6) {
      case 0: return [v, t, p]
      case 1: return [q, v, p]
      case 2: return [p, v, t]
      case 3: return [p, q, v]
      case 4: return [t, p, v]
      default: return [v, p, q]
    }
  }

  // 源 tripleFromAccent（index.html:173-183）：以强调色 HSV 旋转派生 [c1,c2,c3]；低饱和/低明度返回 null
  function tripleFromAccentRgb(rgb) {
    var hsv = rgb01ToHsv01(rgb)
    if (hsv[1] < 0.11 || hsv[2] < 0.11) return null
    var baseH = hsv[0]
    return [
      hsv01ToRgb(baseH, 0.72, 0.92),
      hsv01ToRgb(baseH + 0.04, 0.32, 1.0),
      hsv01ToRgb(baseH - 0.03, 0.68, 0.26)
    ]
  }

  function deriveThemeTriple(theme, palette) {
    if (palette !== 'theme') {
      return paletteToTriple(findPalette(palette))
    }

    // 真实运行环境：主程序强调色只认 bridge 的 foliaGetHostAccentColor（即主程序 themeStore.accentColor），
    // 不再取 Folia 内置主题点缀色 accentHue（该值常是黄色点缀色导致“始终黄色”）。
    // 仅在未挂桥接 getter 的独立测试/调用场景下兼容使用传入 theme.accentColor / secondaryColor。
    var candidates = []
    if (typeof window.foliaGetHostAccentColor === 'function') {
      var hostAccent = ''
      try { hostAccent = String(window.foliaGetHostAccentColor() || '').trim() } catch (e) { hostAccent = '' }
      if (hostAccent) candidates.push(hostAccent)
    } else if (theme && typeof theme === 'object') {
      if (theme.accentColor) candidates.push(theme.accentColor)
      if (theme.secondaryColor) candidates.push(theme.secondaryColor)
    }

    for (var i = 0; i < candidates.length; i++) {
      var rgb = parseCssColor01(candidates[i])
      if (!rgb) continue
      var triple = tripleFromAccentRgb(rgb)
      if (triple) return triple
    }
    // 主程序强调色低饱和/低明度（灰阶）或缺失 → 回退星黛紫预设
    return paletteToTriple(findPalette('purple'))
  }

  // ==========================================================================
  // 7. 背景颜色 LCH 短路线过渡（状态机参考 WinIsland backdrop.rs，LCH 与色相路径参考 color.rs）
  // ==========================================================================
  var BG_COLOR_TRANSITION_MS = 2000   // 过渡时长固定 2 秒（无用户设置项）
  var LCH_ACHROMATIC_CHROMA = 1e-4    // CIE LCH 彩度低于该值视为无彩色（灰），不携带稳定色相
  var LAB_EPSILON = 216 / 24389
  var LAB_KAPPA = 24389 / 27
  var D50_X = 0.3457 / 0.3585
  var D50_Z = (1 - 0.3457 - 0.3585) / 0.3585

  function normalizeRgb01(rgb) {
    var out = [0, 0, 0]
    for (var i = 0; i < 3; i++) {
      var v = rgb ? Number(rgb[i]) : 0
      out[i] = Number.isFinite(v) ? clamp(v, 0, 1) : 0
    }
    return out
  }

  function decodeSrgb01(value) {
    return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
  }

  function encodeSrgb01(value) {
    var v = clamp(value, 0, 1)
    return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
  }

  function lightnessFromY(y) {
    return y > LAB_EPSILON ? 116 * Math.cbrt(y) - 16 : LAB_KAPPA * y
  }

  // 0..1 sRGB → CIE LCH（D50 白点，与 WinIsland color.rs color_to_lch 同一矩阵口径）；
  // 无彩色 h 为 null，由短路线借用另一端色相，避免灰色参与色相绕圈。
  function rgb01ToLch(rgb) {
    var c = normalizeRgb01(rgb)
    var r = decodeSrgb01(c[0])
    var g = decodeSrgb01(c[1])
    var b = decodeSrgb01(c[2])
    var x = (0.436065742824811 * r + 0.3851514688337912 * g + 0.14307845442264197 * b) / D50_X
    var y = 0.22249319175623702 * r + 0.7168870538238823 * g + 0.06061979053616537 * b
    var z = (0.013923904500943465 * r + 0.09708128566574634 * g + 0.7140993584005155 * b) / D50_Z
    var fx = (lightnessFromY(x) + 16) / 116
    var fy = (lightnessFromY(y) + 16) / 116
    var fz = (lightnessFromY(z) + 16) / 116
    var a = 500 * (fx - fy)
    var bb = 200 * (fy - fz)
    var chroma = Math.hypot(a, bb)
    var l = lightnessFromY(y)
    var hue = chroma > LCH_ACHROMATIC_CHROMA ? (((Math.atan2(bb, a) * 180 / Math.PI) % 360) + 360) % 360 : null
    return { l: l, c: chroma, h: hue }
  }

  // CIE Lab（D50）→ 线性 sRGB（D65），矩阵与 WinIsland color.rs lab_to_linear 一致
  function labToLinearSrgb(l, a, b) {
    var fy = (l + 16) / 116
    var inv = function (v) {
      var cube = v * v * v
      return cube > LAB_EPSILON ? cube : (116 * v - 16) / LAB_KAPPA
    }
    var x = inv(fy + a / 500) * D50_X
    var y = inv(fy)
    var z = inv(fy - b / 200) * D50_Z
    return [
      3.1341359569958707 * x - 1.6173863321612538 * y - 0.4906619460083532 * z,
      -0.978795502912089 * x + 1.916254567259524 * y + 0.03344273116131949 * z,
      0.07195537988411677 * x - 0.2289768264158322 * y + 1.405386058324125 * z
    ]
  }

  // LCH 短路线色相路径：返回 [起始色相, 最短有向角差]；
  // 任一端无彩色时借用另一端色相且角差为 0（WinIsland color.rs hue_path 的 short 分支）。
  function shortHuePath(fromHue, toHue) {
    var fromValid = Number.isFinite(fromHue)
    var toValid = Number.isFinite(toHue)
    var start = fromValid ? fromHue : (toValid ? toHue : 0)
    var end = toValid ? toHue : start
    if (!fromValid || !toValid) return [start, 0]
    var delta = (((end - start) % 360) + 360) % 360
    if (delta > 180 || (delta === 180 && end < start)) delta -= 360
    return [start, delta]
  }

  // 固定明度与色相、只二分压缩彩度收进 sRGB 色域，避免直接截断 RGB 通道造成色相偏移
  function lchToRgb01InGamut(l, c, h) {
    var ll = clamp(l, 0, 100)
    var cc = Math.max(0, Number.isFinite(c) ? c : 0)
    var rad = h * Math.PI / 180
    var cosH = Math.cos(rad)
    var sinH = Math.sin(rad)
    var toLinear = function (chroma) {
      return labToLinearSrgb(ll, chroma * cosH, chroma * sinH)
    }
    var inGamut = function (lin) {
      for (var i = 0; i < 3; i++) {
        if (lin[i] < -1e-6 || lin[i] > 1 + 1e-6) return false
      }
      return true
    }
    var linear = toLinear(cc)
    if (!inGamut(linear)) {
      var low = 0
      var high = cc
      for (var step = 0; step < 14; step++) {
        var mid = (low + high) / 2
        if (inGamut(toLinear(mid))) low = mid
        else high = mid
      }
      linear = toLinear(low)
    }
    return [encodeSrgb01(linear[0]), encodeSrgb01(linear[1]), encodeSrgb01(linear[2])]
  }

  // 把一次 (from, to) 的 LCH 换算与色相路径预先算好，过渡期间每帧只做插值与色域收拢
  function prepareLchSegment(fromRgb, toRgb) {
    var from = normalizeRgb01(fromRgb)
    var to = normalizeRgb01(toRgb)
    var fl = rgb01ToLch(from)
    var tl = rgb01ToLch(to)
    var hp = shortHuePath(fl.h, tl.h)
    return { from: from, to: to, fl: fl, tl: tl, hueStart: hp[0], hueDelta: hp[1] }
  }

  function sampleLchSegment(seg, t) {
    var k = clamp(Number(t) || 0, 0, 1)
    if (k <= 0) return seg.from.slice()
    if (k >= 1) return seg.to.slice()
    var l = seg.fl.l + (seg.tl.l - seg.fl.l) * k
    var c = seg.fl.c + (seg.tl.c - seg.fl.c) * k
    var h = (((seg.hueStart + seg.hueDelta * k) % 360) + 360) % 360
    return lchToRgb01InGamut(l, c, h)
  }

  function interpolateRgb01LchShort(fromRgb, toRgb, t) {
    return sampleLchSegment(prepareLchSegment(fromRgb, toRgb), t)
  }

  function copyColorList(list) {
    return list.map(function (rgb) { return normalizeRgb01(rgb) })
  }

  function sameColorList(a, b) {
    if (!a || !b || a.length !== b.length) return false
    for (var i = 0; i < a.length; i++) {
      for (var j = 0; j < 3; j++) {
        if (Math.abs(a[i][j] - b[i][j]) > 1e-6) return false
      }
    }
    return true
  }

  /**
   * 背景颜色渐变过渡状态机（参考 WinIsland backdrop.rs 的 BgTransition）：
   * - 首次采样直接落到目标色，不做初始过渡；
   * - 目标色变化时以「当前显示色」作为新起点重新计时 2 秒，过渡中再次换色不跳变；
   * - 进度按传入的单调墙钟毫秒计算（不受暂停、dt 冻结或限帧影响），smoothstep 缓动 3t²-2t³；
   * - 颜色插值在 CIE LCH 空间沿最短色相路线进行；
   * - 返回的 active 在过渡期间及刚好走完的末帧为 true，提示调用方必须提交这一帧渲染。
   */
  function createBgColorTransition() {
    var targetColors = null
    var displayColors = null
    var segments = null
    var startAtMs = null

    function reset(nextColors) {
      var list = Array.isArray(nextColors) && nextColors.length ? nextColors : [[1, 1, 1]]
      targetColors = copyColorList(list)
      displayColors = copyColorList(list)
      segments = null
      startAtMs = null
      return displayColors
    }

    function update(nextColors, nowMs) {
      var list = Array.isArray(nextColors) && nextColors.length ? nextColors : targetColors
      if (!list) return { colors: reset([[1, 1, 1]]), active: false }
      var now = Number.isFinite(nowMs) ? nowMs : Date.now()

      if (targetColors === null) {
        return { colors: reset(list), active: false }
      }

      if (!sameColorList(list, targetColors)) {
        // 以当前显示色快照为新起点（WinIsland t.from = t.display），连续换色无跳变
        var fromSnapshot = copyColorList(displayColors)
        var nextTarget = copyColorList(list)
        targetColors = nextTarget
        segments = fromSnapshot.map(function (fromRgb, idx) {
          return prepareLchSegment(fromRgb, nextTarget[idx])
        })
        startAtMs = now
      }

      if (startAtMs === null) {
        return { colors: displayColors, active: false }
      }

      var progress = clamp((now - startAtMs) / BG_COLOR_TRANSITION_MS, 0, 1)
      var eased = progress * progress * (3 - 2 * progress)
      if (progress >= 1) {
        displayColors = copyColorList(targetColors)
        segments = null
        startAtMs = null
        return { colors: displayColors, active: true }
      }

      displayColors = segments.map(function (seg) { return sampleLchSegment(seg, eased) })
      return { colors: displayColors, active: true }
    }

    function isTransitioning() {
      return startAtMs !== null
    }

    return {
      update: update,
      reset: reset,
      isTransitioning: isTransitioning
    }
  }

  window.FoliaRippleWave = {
    buildDemoEvents: buildDemoEvents,
    createBeatDetector: createBeatDetector,
    createWaveBackground: createWaveBackground,
    resolvePhase: resolvePhase,
    writeLayerUniform: writeLayerUniform,
    deriveThemeTriple: deriveThemeTriple,
    rgb01ToCss: rgb01ToCss,
    rgb01ToLch: rgb01ToLch,
    shortHuePath: shortHuePath,
    interpolateRgb01LchShort: interpolateRgb01LchShort,
    createBgColorTransition: createBgColorTransition
  }
})()
