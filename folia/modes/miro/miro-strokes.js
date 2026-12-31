// 米偌逐笔手写：时序/冻结规则/遮罩画法移植自 folia-major src/components/visualizer/fontStrokes/
//   strokeWriteTiming.ts、strokeWriteSource.ts、strokeWriteCanvas.ts（坐标常量同 fontStrokesRaster.ts）。
// 关键差异（授权约束）：上游 WebGPU 笔画模型权重为 CC BY-NC-ND 4.0 且仅限 Folia 官方分发，禁止移植到其它应用，
// 因此这里不搬权重与推理链，改接插件已随附的 AnimCJK 笔顺中线（nebbia-glyphs.js，Arphic Public License，授权随附）。
// 画法是「中线圆头笔刷作遮罩 + 当前字体 fillText 做 source-in 墨形」：遮罩只决定哪些墨先出现，最终笔锋、粗细与字形
// 完全由用户的主程序歌词字体本身决定；没有笔顺数据的中日字可退回骨架中线，拉丁/标点按上游 isModelChar 口径走淡入。
(function () {
  'use strict'

  // 坐标系常量（与上游 fontStrokesRaster.ts / fontStrokesOutline.ts 一致）
  var EM_UNITS = 2048
  var FONT_EM = 0.78
  var BASELINE = 0.8

  var MIN_STROKE_EM = 0.04   // 一笔最少分这么长（em）的时间，点/短撇不闪瞬
  var SEAM_PX = 1            // 写完的笔多描的设备像素，盖住相邻笔抗锯齿细缝
  var PAD_PX = 2             // 临时遮罩画布四周多留的设备像素
  var SCRATCH_MAX = 4096     // 临时画布最大边长（设备像素）

  var WRITE_MIN_SECONDS = 0.3
  var WRITE_MAX_SECONDS = 1.0

  function writeDuration(start, end, options) {
    options = options || {}
    var minS = options.minSeconds !== undefined ? options.minSeconds : WRITE_MIN_SECONDS
    var maxS = options.maxSeconds !== undefined ? options.maxSeconds : WRITE_MAX_SECONDS
    return Math.min(maxS, Math.max(minS, end - start))
  }

  function resolveWriteWindowEnd(start, end, options) {
    return start + writeDuration(start, end, options)
  }

  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3) }

  function resolveWriteProgress(start, end, time, options) {
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null
    var t = (time - start) / writeDuration(start, end, options)
    if (!(t >= 0) || t >= 1) return null
    return easeOutCubic(t)
  }

  // 冻结规则：窗口结束返回 null（普通画法）并清 key；首次见到 key 时冻结「有没有笔画」，之后不再改
  function resolveWriteGlyphState(decisions, key, time, start, end, hasStrokes, options) {
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null
    if (time >= resolveWriteWindowEnd(start, end, options)) {
      if (decisions.size) decisions.delete(key)
      return null
    }
    var decided = decisions.get(key)
    if (decided === undefined) {
      decided = Boolean(hasStrokes())
      decisions.set(key, decided)
    }
    if (!decided) return null
    if (time < start) return 'hidden'
    return resolveWriteProgress(start, end, time, options)
  }

  function polylineLength(points) {
    var length = 0
    for (var i = 2; i + 1 < points.length; i += 2) {
      length += Math.hypot(points[i] - points[i - 2], points[i + 1] - points[i - 1])
    }
    return length
  }

  // 整字进度 → 各笔进度（按权重顺序分段，权重 0 的笔不占时间）
  function resolveStrokeProgress(weights, progress, out) {
    var n = Math.min(weights.length, out.length)
    var total = 0
    for (var k = 0; k < n; k += 1) total += Math.max(0, weights[k])
    var p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0))
    if (!(total > 0)) {
      out.fill(p >= 1 ? 1 : 0, 0, n)
      return out
    }
    var at = p * total
    var before = 0
    for (var j = 0; j < n; j += 1) {
      var w = Math.max(0, weights[j])
      out[j] = w > 0 ? Math.min(1, Math.max(0, (at - before) / w)) : (p > 0 && at >= before ? 1 : 0)
      before += w
    }
    return out
  }

  // 与上游 isModelChar 完全一致：基本区汉字、平假名、片假名、长音、叠字符号；拉丁与标点走淡入
  function isModelChar(ch) {
    return typeof ch === 'string' && ch.length === 1 && (
      (ch >= '一' && ch <= '鿿') ||
      (ch >= 'ぁ' && ch <= 'ゖ') ||
      (ch >= 'ァ' && ch <= 'ヺ') ||
      ch === 'ー' || ch === '々'
    )
  }

  function resolveSourceGlyphState(source, key, ch, time, start, end) {
    if (!source || !isModelChar(ch)) return null
    return resolveWriteGlyphState(source.decisions, key, time, start, end, function () {
      return source.getStrokes(ch) !== null
    })
  }

  // 笔画坐标（em × EM_UNITS）→ 世界坐标：world = t + u · k
  function strokeUnitsToWorld(place) {
    var perEm = place.fontPx / FONT_EM
    return { k: perEm / EM_UNITS, tx: place.cx - 0.5 * perEm, ty: place.baseline - BASELINE * perEm }
  }

  var dropCache = new Map()
  var probeCanvas = null
  var probeCtx = null

  // 字母基线比 textBaseline='middle' 低多少 px（两种基线各量一次 '字' 的上升量相减）
  function alphabeticDropBelowMiddle(font) {
    if (typeof document === 'undefined') return 0
    var cached = dropCache.get(font)
    if (cached !== undefined) return cached
    if (!probeCanvas) {
      probeCanvas = document.createElement('canvas')
      probeCtx = probeCanvas.getContext('2d')
    }
    if (!probeCtx) return 0
    probeCtx.font = font
    probeCtx.textBaseline = 'alphabetic'
    var alphabetic = probeCtx.measureText('字').fontBoundingBoxAscent
    probeCtx.textBaseline = 'middle'
    var middle = probeCtx.measureText('字').fontBoundingBoxAscent
    var drop = Number.isFinite(alphabetic - middle) ? alphabetic - middle : 0
    if (dropCache.size > 64) dropCache.clear()
    dropCache.set(font, drop)
    return drop
  }

  // 调用前 ctx.font 必须已是目标字体；要求调用方 textAlign='left'、textBaseline='middle'
  function placeLeftMiddleGlyph(ctx, grapheme, x, middleY, fontPx) {
    return {
      cx: x + ctx.measureText(grapheme).width * 0.5,
      baseline: middleY + alphabeticDropBelowMiddle(ctx.font),
      fontPx: fontPx
    }
  }

  /**
   * 把 FoliaNebbiaGlyphs.NebbiaGlyphCache.get(ch) 的 strokes（{pts:[[x,y]...0..1]}）转成内部笔画字形。
   * 返回 { pens, lengths, weights, brush, box }（坐标单位 em×EM_UNITS），无有效笔画返回 null。纯函数可单测。
   */
  function buildGlyphFromNebbiaStrokes(strokes, brushEm) {
    if (!Array.isArray(strokes) || !strokes.length) return null
    var flatPens = []
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    var maxBrush = (Number(brushEm) > 0 ? Number(brushEm) : 0.2) * EM_UNITS

    for (var s = 0; s < strokes.length; s += 1) {
      var pts = strokes[s] && strokes[s].pts
      if (!Array.isArray(pts) || pts.length < 2) continue
      var flat = []
      for (var i = 0; i < pts.length; i += 1) {
        var x = Number(pts[i][0]) * EM_UNITS
        var y = Number(pts[i][1]) * EM_UNITS
        flat.push(x, y)
      }
      var halfBrush = maxBrush * 0.5
      for (var j = 0; j + 1 < flat.length; j += 2) {
        if (flat[j] - halfBrush < minX) minX = flat[j] - halfBrush
        if (flat[j] + halfBrush > maxX) maxX = flat[j] + halfBrush
        if (flat[j + 1] - halfBrush < minY) minY = flat[j + 1] - halfBrush
        if (flat[j + 1] + halfBrush > maxY) maxY = flat[j + 1] + halfBrush
      }
      flatPens.push(flat)
    }
    if (!flatPens.length) return null

    var n = flatPens.length
    var lengths = new Float32Array(n)
    var weights = new Float32Array(n)
    var brush = new Float32Array(n)
    for (var k = 0; k < n; k += 1) {
      var len = polylineLength(flatPens[k])
      lengths[k] = len
      weights[k] = len > 0 ? Math.max(len, MIN_STROKE_EM * EM_UNITS) : 0
      brush[k] = maxBrush
    }
    if (maxX < minX) return null
    return {
      pens: flatPens,
      lengths: lengths,
      weights: weights,
      brush: brush,
      box: [minX - 4, minY - 4, maxX + 4, maxY + 4]
    }
  }

  var prepared = new WeakMap()
  function penPath(pen) {
    if (!pen || pen.length < 4 || typeof Path2D === 'undefined') return null
    var path = new Path2D()
    path.moveTo(pen[0], pen[1])
    for (var i = 2; i + 1 < pen.length; i += 2) path.lineTo(pen[i], pen[i + 1])
    return path
  }

  function prepare(glyph) {
    var hit = prepared.get(glyph)
    if (hit) return hit
    var n = glyph.pens.length
    var entry = {
      pens: glyph.pens.map(penPath),
      lengths: glyph.lengths,
      weights: glyph.weights,
      brush: glyph.brush,
      progress: new Float32Array(n),
      box: glyph.box
    }
    prepared.set(glyph, entry)
    return entry
  }

  var scratch = null
  var scratchCtx = null
  function ensureScratch(w, h) {
    if (typeof document === 'undefined') return null
    if (!scratch) {
      scratch = document.createElement('canvas')
      scratchCtx = scratch.getContext('2d')
    }
    if (!scratchCtx) return null
    if (scratch.width < w || scratch.height < h) {
      scratch.width = Math.max(scratch.width, w)
      scratch.height = Math.max(scratch.height, h)
    }
    return scratchCtx
  }

  var dash = [0, 0]
  var noDash = []

  /**
   * 按整字线性进度 progress（0..1）把一个字写出来：中线笔刷画进共享临时画布作遮罩，再用 drawGlyph（调用方字体/字号/
   * 颜色，不带阴影）以 source-in 填墨，按 1:1 设备像素贴回 target（target 当前 globalAlpha 保留）。
   * 所有笔写完时直接 drawGlyph(target)。变换带旋转/剪切或画布不可用时返回 false，由调用方走普通淡入画法。
   */
  function drawStrokeWriteGlyph(target, glyph, progress, place, drawGlyph, options) {
    options = options || {}
    if (typeof document === 'undefined' || typeof Path2D === 'undefined' || !target || !glyph) return false
    var g = prepare(glyph)
    if (!g.box || !g.pens.length) return false
    var strokeProgress = resolveStrokeProgress(g.weights, progress, g.progress)
    var done = true
    for (var k = 0; k < strokeProgress.length; k += 1) {
      if (g.weights[k] > 0 && strokeProgress[k] < 1) { done = false; break }
    }
    if (done && !options.forceMask) {
      target.save()
      drawGlyph(target)
      target.restore()
      return true
    }

    var m = target.getTransform()
    if (m.b !== 0 || m.c !== 0 || !(m.a > 0) || !(m.d > 0)) return false
    var tr = strokeUnitsToWorld(place)
    var k = tr.k, tx = tr.tx, ty = tr.ty
    if (!(k > 0) || !Number.isFinite(tx + ty)) return false
    var bx0 = g.box[0], by0 = g.box[1], bx1 = g.box[2], by1 = g.box[3]
    var ox = Math.floor(m.a * (tx + bx0 * k) + m.e - PAD_PX)
    var oy = Math.floor(m.d * (ty + by0 * k) + m.f - PAD_PX)
    var W = Math.ceil(m.a * (tx + bx1 * k) + m.e + PAD_PX) - ox
    var H = Math.ceil(m.d * (ty + by1 * k) + m.f + PAD_PX) - oy
    if (!(W >= 1 && H >= 1 && W <= SCRATCH_MAX && H <= SCRATCH_MAX)) return false
    var ctx = ensureScratch(W, H)
    if (!ctx || !scratch) return false

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    ctx.clearRect(0, 0, W, H)
    // 遮罩：中线坐标（em×EM_UNITS）→ 临时画布设备像素
    ctx.setTransform(m.a * k, 0, 0, m.d * k, m.a * tx + m.e - ox, m.d * ty + m.f - oy)
    ctx.strokeStyle = '#fff'
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.setLineDash(noDash)
    var unitsPerPx = 1 / (m.a * k)
    for (var s = 0; s < strokeProgress.length; s += 1) {
      var p = strokeProgress[s]
      var pen = g.pens[s]
      if (!pen || g.weights[s] <= 0 || p <= 0) continue
      if (p >= 1 || g.lengths[s] <= 0) {
        ctx.setLineDash(noDash)
        ctx.lineWidth = g.brush[s] + 2 * SEAM_PX * unitsPerPx
        ctx.stroke(pen)
        continue
      }
      ctx.lineWidth = g.brush[s]
      dash[0] = g.lengths[s] * p
      dash[1] = g.lengths[s] * 2 + g.brush[s]
      ctx.setLineDash(dash)
      ctx.stroke(pen)
    }
    ctx.setLineDash(noDash)
    // 墨形：只把当前字体真实字画在遮罩覆盖处（外扩的笔刷不落到纸面）
    ctx.setTransform(m.a, 0, 0, m.d, m.e - ox, m.f - oy)
    ctx.globalCompositeOperation = 'source-in'
    ctx.save()
    drawGlyph(ctx)
    ctx.restore()
    ctx.globalCompositeOperation = 'source-over'

    target.drawImage(scratch, 0, 0, W, H, (ox - m.e) / m.a, (oy - m.f) / m.d, W / m.a, H / m.d)
    return true
  }

  window.FoliaMiroStrokes = {
    EM_UNITS: EM_UNITS,
    FONT_EM: FONT_EM,
    BASELINE: BASELINE,
    WRITE_MIN_SECONDS: WRITE_MIN_SECONDS,
    WRITE_MAX_SECONDS: WRITE_MAX_SECONDS,
    isModelChar: isModelChar,
    resolveWriteWindowEnd: resolveWriteWindowEnd,
    resolveWriteProgress: resolveWriteProgress,
    resolveWriteGlyphState: resolveWriteGlyphState,
    polylineLength: polylineLength,
    resolveStrokeProgress: resolveStrokeProgress,
    resolveSourceGlyphState: resolveSourceGlyphState,
    strokeUnitsToWorld: strokeUnitsToWorld,
    alphabeticDropBelowMiddle: alphabeticDropBelowMiddle,
    placeLeftMiddleGlyph: placeLeftMiddleGlyph,
    buildGlyphFromNebbiaStrokes: buildGlyphFromNebbiaStrokes,
    drawStrokeWriteGlyph: drawStrokeWriteGlyph
  }
})()
