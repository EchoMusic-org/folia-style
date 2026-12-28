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
  // 2. 实时音频节拍检测器（宿主对数频谱 bins → 低频脉冲事件）
  // ==========================================================================
  var BEAT_DEFAULT_FMIN = 20
  var BEAT_DEFAULT_FMAX = 20000
  var BEAT_BASS_LO = 94
  var BEAT_BASS_HI = 1500
  var BEAT_HI_LO = 3750
  var BEAT_HI_HI = 11250
  var BEAT_SAMPLES = 32

  function createBeatDetector() {
    var smooth = null
    var lastSeq = -1
    var lastTimestamp = -1
    var lastBeatPlayMs = null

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
      var logSpan = Math.log(fMax / fMin)
      // 宿主 bins 按 fMin..fMax 对数分布
      var idxOf = function (f) {
        if (!(logSpan > 0)) return 0
        var idx = Math.floor(n * Math.log(f / fMin) / logSpan)
        return idx < 0 ? 0 : (idx > n - 1 ? n - 1 : idx)
      }
      // 32 个等间距线性频率采样点（中点）求均值
      var sampleBand = function (lo, hi) {
        var sum = 0
        for (var k = 0; k < BEAT_SAMPLES; k++) {
          var frac = (k + 0.5) / BEAT_SAMPLES
          var f = lo + (hi - lo) * frac
          var v = Number(bins[idxOf(f)])
          if (Number.isFinite(v)) sum += v
        }
        return sum / BEAT_SAMPLES
      }
      var bass = sampleBand(BEAT_BASS_LO, BEAT_BASS_HI)
      var hi = sampleBand(BEAT_HI_LO, BEAT_HI_HI)

      // 复位后首个有效帧只播种平滑值
      if (smooth === null) {
        smooth = bass
        return null
      }
      // 与源 index.html:830-832 一致：先更新平滑，再用更新后的 smooth 判断阈值
      smooth = smooth * 0.75 + bass * 0.25

      var sens = clamp(Number(sensitivity) || 1, 0.5, 2)
      if (!(bass > smooth * (1 + 0.16 / sens) + (0.04 / sens) && bass > 0.14)) return null

      var t = Math.round(Number.isFinite(spec.timePos) ? spec.timePos * 1000 : (Number(playbackMs) || 0))
      // 冷却：回退或 110ms 内不重复触发
      if (lastBeatPlayMs !== null && (t < lastBeatPlayMs || t - lastBeatPlayMs <= 110)) return null
      lastBeatPlayMs = t
      return {
        t: t,
        i: Math.min(1, 0.3 + bass * 0.85),
        s: Math.min(1, 0.2 + hi * 1.1)
      }
    }

    function reset() {
      smooth = null
      lastSeq = -1
      lastTimestamp = -1
      lastBeatPlayMs = null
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

    // 实时事件直接触发圆环（立刻轮转槽位并写入 amp/speed/acc）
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
      lastLiveI = ev.i
      lastLiveS = ev.s
    }

    function update(opts) {
      opts = opts || {}
      var mode = opts.mode === 'live' ? 'live' : 'sim'
      var playMsNum = Number(opts.playMs)
      var playMs = Number.isFinite(playMsNum) ? playMsNum : 0
      var dtNum = Number(opts.dtSec)
      var dtSec = Math.max(0, Math.min(0.05, Number.isFinite(dtNum) ? dtNum : 0))
      var step60 = dtSec * 60
      // 60fps 下每帧系数 0.3（源 (target - cur) * 0.3 + cur），dt 归一后等价
      var alpha = step60 > 0 ? 1 - Math.pow(0.7, step60) : 0
      // dtSec = 0 时波纹时钟与所有相位冻结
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
        // --- live 模式：按最近实时事件年龄给出曲线目标 ---
        var ageMs = waveClockMs - lastLiveBeatMs
        var liveTargetI = 0.3
        var liveTargetS = 0.3
        if (ageMs <= 1200) {
          var li = Number.isFinite(lastLiveI) ? lastLiveI : 0.3
          var ls = Number.isFinite(lastLiveS) ? lastLiveS : 0.3
          liveTargetI = li * 0.7 + 0.3
          liveTargetS = ls * 0.7 + 0.3
          leftCircleR = 0.27
        } else {
          if (ageMs <= 1800) {
            // 1200..1800ms 线性收回到基线半径，避免圆环半径跳变
            leftCircleR = 0.27 + (0.15 - 0.27) * ((ageMs - 1200) / 600)
          } else {
            leftCircleR = 0.15
          }
        }
        sCurveI = sCurveI + (liveTargetI - sCurveI) * alpha
        sCurveS = sCurveS + (liveTargetS - sCurveS) * alpha
        curveI = sCurveI
        curveS = sCurveS
      }

      // --- 源 377-387 行槽位推进：每帧 acc += 2 * speed（dt 归一） ---
      // 源循环中除 acc 推进外没有任何 amp 衰减或 acc 自动清零；仅在节拍触发时 acc[slot] = 0
      for (var i = 1; i <= 5; i++) {
        acc[i] = acc[i] + 2 * speed[i] * step60
      }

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
      // curveI 按基线 0.3 偏移缩放，waveStrength=1 时还原源值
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

  window.FoliaRippleWave = {
    buildDemoEvents: buildDemoEvents,
    createBeatDetector: createBeatDetector,
    createWaveBackground: createWaveBackground,
    resolvePhase: resolvePhase,
    writeLayerUniform: writeLayerUniform,
    deriveThemeTriple: deriveThemeTriple,
    rgb01ToCss: rgb01ToCss
  }
})()
