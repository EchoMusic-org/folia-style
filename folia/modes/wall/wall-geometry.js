// 照片墙几何与相机工具：移植自 KUGOU-WAVE 首页漫游墙（RoamingQueueCollage）的漂移墙布局与 3D 相机数学。
// 仅保留本插件歌词样式实际消费的部分：列宽/行高节律、列内无限行定位、聚焦列加宽、相机矩阵与视口裁剪、视差控制器。
// 原版同时支持 drift（首页 3D 漂移）与 flat（歌单平面墙）两套展示与 morph 过渡，本插件固定为首页 drift 展示，
// 因此去掉 morph 与平面平移分支，只保留漂移所需的连续偏移模型（与原版 phase 推进等价）。
(function () {
  'use strict'

  var LANE_COUNT = 36
  // 列宽节律（原版 xs：bs 循环填充 36 列）
  var LANE_WIDTHS = [236, 272, 220, 264, 240, 282, 226, 236, 272, 220, 264, 240]
  // 行高节律（原版 js：按列号 + 行号错开）
  var TILE_HEIGHTS = [230, 340, 190, 280]
  var GAP = 8
  var FOCUS_SIZE = 560
  var FOCUS_LAYOUT_MS = 520
  var FOCUS_PAN_MS = 360
  var HOVER_LIFT_MS = 420
  var LANE_CENTER_FACTOR = 0.75
  var PARALLAX_RESPONSE_MS = 72

  var ROW_CYCLE_HEIGHT = 0
  var ROW_CYCLE_COUNT = TILE_HEIGHTS.length
  for (var hi = 0; hi < TILE_HEIGHTS.length; hi += 1) ROW_CYCLE_HEIGHT += TILE_HEIGHTS[hi] + GAP

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value))
  }

  function mod(n, m) {
    return ((n % m) + m) % m
  }

  function cubicInOut(t) {
    var x = clamp(t, 0, 1)
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2
  }

  function easeOutCubic(t) {
    var x = clamp(t, 0, 1)
    return 1 - Math.pow(1 - x, 3)
  }

  // 原版补间描述符 { from, to, start, duration }（毫秒时钟）
  function makeTween(value) {
    return { from: value, to: value, start: 0, duration: 0 }
  }

  function sampleTween(tween, now) {
    if (!tween.duration || now >= tween.start + tween.duration) return tween.to
    if (now <= tween.start) return tween.from
    return tween.from + (tween.to - tween.from) * cubicInOut((now - tween.start) / tween.duration)
  }

  function retargetTween(tween, to, now, duration) {
    if (tween.to === to) return tween
    return { from: sampleTween(tween, now), to: to, start: now, duration: duration || 0 }
  }

  // ===== 列与行布局 =====

  function laneWidth(laneId) {
    return LANE_WIDTHS[mod(laneId, LANE_WIDTHS.length)]
  }

  function tileHeight(laneId, row) {
    return TILE_HEIGHTS[mod(row + laneId, ROW_CYCLE_COUNT)]
  }

  // 第 row 行顶部在该列内的局部 y（原版 Ps，支持负行号）
  function rowY(laneId, row) {
    var cycleIndex = Math.floor(row / ROW_CYCLE_COUNT)
    var remainder = mod(row, ROW_CYCLE_COUNT)
    var y = cycleIndex * ROW_CYCLE_HEIGHT
    for (var i = 0; i < remainder; i += 1) {
      y += tileHeight(laneId, i) + GAP
    }
    return y
  }

  // 找到顶部不大于 y 的最大整数行（行高随行号变化，先估后校正，步数极少）
  function rowAtOrBelow(laneId, y) {
    var row = Math.floor(y / (ROW_CYCLE_HEIGHT / ROW_CYCLE_COUNT)) - 2
    var guard = 0
    while (rowY(laneId, row + 1) <= y && guard < 32) {
      row += 1
      guard += 1
    }
    while (rowY(laneId, row) > y && guard < 64) {
      row -= 1
      guard += 1
    }
    return row
  }

  // 列内局部 y 落在 [yMin, yMax] 区间内的所有行号
  function rowsInRange(laneId, yMin, yMax, limit) {
    var maxCount = limit || 24
    var rows = []
    if (!(yMax > yMin)) return rows
    var row = rowAtOrBelow(laneId, yMin) - 1
    var guard = 0
    while (guard < maxCount + 4) {
      var y = rowY(laneId, row)
      if (y >= yMax) break
      if (y + tileHeight(laneId, row) > yMin) rows.push(row)
      row += 1
      guard += 1
      if (rows.length >= maxCount) break
    }
    return rows
  }

  // 列 x/宽布局：聚焦列加宽到 focusWidth，其余保持原节律，整体水平居中（原版 Hs）
  function laneLayout(focusLaneId, focusWidth) {
    var widths = new Array(LANE_COUNT)
    var total = 0
    for (var i = 0; i < LANE_COUNT; i += 1) {
      var w = i === focusLaneId ? focusWidth : laneWidth(i)
      widths[i] = w
      total += w
    }
    total += GAP * (LANE_COUNT - 1)
    var cursor = -total / 2
    var out = new Array(LANE_COUNT)
    for (var j = 0; j < LANE_COUNT; j += 1) {
      out[j] = { x: cursor, width: widths[j] }
      cursor += widths[j] + GAP
    }
    return out
  }

  // 找水平中心附近的列（供聚焦列挑选；返回中心列及左右邻居，按与中心距离排序）
  function centralLanes() {
    var layout = laneLayout(-1, 0)
    var ranked = []
    for (var i = 0; i < LANE_COUNT; i += 1) {
      var cx = layout[i].x + layout[i].width / 2
      ranked.push({ id: i, distance: Math.abs(cx) })
    }
    ranked.sort(function (a, b) { return a.distance - b.distance })
    return ranked.slice(0, 5).map(function (item) { return item.id })
  }

  // ===== 队列映射 =====

  function gcd(a, b) {
    var x = Math.abs(a)
    var y = Math.abs(b)
    while (y) {
      var t = x % y
      x = y
      y = t
    }
    return x
  }

  // 原版 Vs：取不小于 12 且与曲目数互质的步长，保证同一列能遍历全部曲目
  function coprimeStep(count) {
    var step = 12
    while (count > 1 && gcd(step, count) !== 1) step += 1
    return step
  }

  function modInverse(a, m) {
    if (m === 1) return 0
    var t = 0
    var newT = 1
    var r = m
    var newR = mod(a, m)
    var guard = 0
    while (newR !== 0 && guard < 128) {
      var quotient = Math.floor(r / newR)
      var tmpT = t - quotient * newT
      t = newT
      newT = tmpT
      var tmpR = r - quotient * newR
      r = newR
      newR = tmpR
      guard += 1
    }
    return r === 1 ? mod(t, m) : 0
  }

  function queueIndexForTile(count, laneId, row) {
    if (!count || count < 1) return -1
    return mod(row * coprimeStep(count) + laneId, count)
  }

  // 在指定列里，为 queueIndex 挑一个行号，使其中心尽量靠近 targetWorldY
  function rowForQueueIndex(count, laneId, queueIndex, offsetPx, targetWorldY) {
    var targetLocalY = offsetPx + targetWorldY
    var estimateRow = rowAtOrBelow(laneId, targetLocalY)
    if (!count || count < 2) return estimateRow
    var step = coprimeStep(count)
    var inverse = modInverse(step, count)
    var residue = mod((queueIndex - laneId) * inverse, count)
    var k = Math.round((estimateRow - residue) / count)
    var bestRow = residue + k * count
    var bestDistance = Infinity
    for (var d = -1; d <= 1; d += 1) {
      var candidate = residue + (k + d) * count
      var center = rowY(laneId, candidate) + tileHeight(laneId, candidate) / 2
      var distance = Math.abs(center - targetLocalY)
      if (distance < bestDistance) {
        bestDistance = distance
        bestRow = candidate
      }
    }
    return bestRow
  }

  // ===== 4x4 列主序变换矩阵（与 KUGOU-WAVE 相机实现逐式对齐） =====

  function identity16() {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  }

  // 原版 Qs：mul(e, t) 得到矩阵 t * e（行主序存储）
  function matMul(e, t) {
    var out = new Array(16)
    for (var i = 0; i < 16; i += 1) out[i] = 0
    for (var row = 0; row < 4; row += 1) {
      for (var col = 0; col < 4; col += 1) {
        var sum = 0
        for (var a = 0; a < 4; a += 1) {
          sum += e[a * 4 + col] * t[row * 4 + a]
        }
        out[row * 4 + col] = sum
      }
    }
    return out
  }

  function translate16(x, y, z) {
    var m = identity16()
    m[12] = x
    m[13] = y
    m[14] = z
    return m
  }

  // 3x3 逆矩阵（原版 ec，输入按 [m00,m01,m02, m10,m11,m12, m20,m21,m22] 排列）
  function invert3x3(values) {
    var a = values[0], b = values[1], c = values[2]
    var d = values[3], e = values[4], f = values[5]
    var g = values[6], h = values[7], i = values[8]
    var det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    if (!isFinite(det) || Math.abs(det) < 1e-10) return null
    return [
      e * i - f * h, c * h - b * i, b * f - c * e,
      f * g - d * i, a * i - c * g, c * d - a * f,
      d * h - e * g, b * g - a * h, a * e - b * d
    ].map(function (value) { return value / det })
  }

  function projectPoint(matrix, point) {
    var z = point.z || 0
    return {
      x: matrix[0] * point.x + matrix[4] * point.y + matrix[8] * z + matrix[12],
      y: matrix[1] * point.x + matrix[5] * point.y + matrix[9] * z + matrix[13],
      w: matrix[3] * point.x + matrix[7] * point.y + matrix[11] * z + matrix[15]
    }
  }

  function makeCamera(params) {
    var tiltMatrix = identity16()
    var turnMatrix = identity16()
    var scaleMatrix = identity16()
    var perspectiveMatrix = identity16()
    var tiltRad = (params.tilt * Math.PI) / 180
    var turnRad = (params.turn * Math.PI) / 180
    tiltMatrix[5] = Math.cos(tiltRad)
    tiltMatrix[6] = Math.sin(tiltRad)
    tiltMatrix[9] = -Math.sin(tiltRad)
    tiltMatrix[10] = Math.cos(tiltRad)
    turnMatrix[0] = Math.cos(turnRad)
    turnMatrix[2] = -Math.sin(turnRad)
    turnMatrix[8] = Math.sin(turnRad)
    turnMatrix[10] = Math.cos(turnRad)
    scaleMatrix[0] = scaleMatrix[5] = params.scale
    perspectiveMatrix[11] = -1 / params.perspective

    var s = matMul(
      perspectiveMatrix,
      matMul(
        matMul(
          matMul(scaleMatrix, tiltMatrix),
          turnMatrix
        ),
        translate16(params.panX, params.panY, -params.depth)
      )
    )
    var c = matMul(translate16(params.width / 2, params.height / 2), s)
    var inverse = invert3x3([
      c[0], c[4], c[12],
      c[1], c[5], c[13],
      c[3], c[7], c[15]
    ])

    function project(point) {
      var p = projectPoint(c, point)
      if (Math.abs(p.w) <= 0.02) return null
      return { x: p.x / p.w, y: p.y / p.w, w: p.w }
    }

    function unproject(point) {
      if (!inverse) return null
      var w = inverse[6] * point.x + inverse[7] * point.y + inverse[8]
      if (!isFinite(w) || Math.abs(w) < 1e-8) return null
      var x = (inverse[0] * point.x + inverse[1] * point.y + inverse[2]) / w
      var y = (inverse[3] * point.x + inverse[4] * point.y + inverse[5]) / w
      if (!isFinite(x) || !isFinite(y) || Math.abs(x) > 1e8 || Math.abs(y) > 1e8) return null
      return { x: x, y: y }
    }

    function panForAnchor(anchor, target) {
      var z = anchor.z || 0
      var inv = invert3x3([
        c[0], c[4], c[12] + c[8] * z,
        c[1], c[5], c[13] + c[9] * z,
        c[3], c[7], c[15] + c[11] * z
      ])
      if (!inv) return { x: params.panX, y: params.panY }
      var w = inv[6] * target.x + inv[7] * target.y + inv[8]
      if (!isFinite(w) || Math.abs(w) < 1e-8) return { x: params.panX, y: params.panY }
      return {
        x: params.panX + (inv[0] * target.x + inv[1] * target.y + inv[2]) / w - anchor.x,
        y: params.panY + (inv[3] * target.x + inv[4] * target.y + inv[5]) / w - anchor.y
      }
    }

    function viewportBounds(xMin, xMax, margin, fullLaneRange) {
      var n = Math.max(0, Number(margin) || 0)
      var center = unproject({ x: params.width / 2, y: params.height / 2 }) || { x: 0, y: 0 }
      var rowX = [c[0], c[4], c[12]]
      var rowY = [c[1], c[5], c[13]]
      var rowW = [c[3], c[7], c[15]]
      var planes = [
        [1, 0, -xMin],
        [-1, 0, xMax],
        [rowW[0], rowW[1], rowW[2] - 0.04],
        rowX.map(function (value, index) { return value + n * rowW[index] }),
        rowY.map(function (value, index) { return value + n * rowW[index] }),
        rowW.map(function (value, index) { return (params.width + n) * value - rowX[index] }),
        rowW.map(function (value, index) { return (params.height + n) * value - rowY[index] })
      ]
      // 全局包裹范围保留保护边界；逐列精确取行由视锥自然限界，不截掉远端仍可见的小卡片
      if (!fullLaneRange) planes.push([0, 1, 16000 - center.y], [0, -1, 16000 + center.y])
      var points = []
      for (var i = 0; i < planes.length; i += 1) {
        for (var j = i + 1; j < planes.length; j += 1) {
          var a = planes[i]
          var b = planes[j]
          var det = a[0] * b[1] - b[0] * a[1]
          if (Math.abs(det) < 1e-10) continue
          var point = {
            x: (a[1] * b[2] - b[1] * a[2]) / det,
            y: (b[0] * a[2] - a[0] * b[2]) / det
          }
          var inside = true
          for (var k = 0; k < planes.length; k += 1) {
            if (planes[k][0] * point.x + planes[k][1] * point.y + planes[k][2] < -1e-6) {
              inside = false
              break
            }
          }
          if (inside) points.push(point)
        }
      }
      if (!points.length) return { x: xMin, y: center.y, width: 0, height: 0 }
      var minX = Infinity
      var minY = Infinity
      var maxX = -Infinity
      var maxY = -Infinity
      for (var p = 0; p < points.length; p += 1) {
        if (points[p].x < minX) minX = points[p].x
        if (points[p].y < minY) minY = points[p].y
        if (points[p].x > maxX) maxX = points[p].x
        if (points[p].y > maxY) maxY = points[p].y
      }
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    }

    function screenBounds(rect, margin, withPolygon) {
      var n = margin || 0
      var corners = [
        [rect.x, rect.y],
        [rect.x + rect.width, rect.y],
        [rect.x + rect.width, rect.y + rect.height],
        [rect.x, rect.y + rect.height]
      ].map(function (pair) { return projectPoint(c, { x: pair[0], y: pair[1], z: rect.z || 0 }) })
      var edges = [
        function (p) { return p.w - 0.04 },
        function (p) { return p.x + n * p.w },
        function (p) { return (params.width + n) * p.w - p.x },
        function (p) { return p.y + n * p.w },
        function (p) { return (params.height + n) * p.w - p.y }
      ]
      for (var e = 0; e < edges.length; e += 1) {
        var insideCount = 0
        for (var check = 0; check < corners.length; check += 1) {
          if (edges[e](corners[check]) >= 0) insideCount += 1
        }
        if (!insideCount) return null
        if (insideCount === corners.length) continue
        var clipped = []
        for (var i = 0; i < corners.length; i += 1) {
          var a = corners[i]
          var b = corners[(i + 1) % corners.length]
          var va = edges[e](a)
          var vb = edges[e](b)
          if (va >= 0) clipped.push(a)
          if ((va >= 0) !== (vb >= 0)) {
            var ratio = va / (va - vb)
            clipped.push({
              x: a.x + (b.x - a.x) * ratio,
              y: a.y + (b.y - a.y) * ratio,
              w: a.w + (b.w - a.w) * ratio
            })
          }
        }
        corners = clipped
        if (corners.length < 3) return null
      }
      var xs = corners.map(function (p) { return p.x / p.w })
      var ys = corners.map(function (p) { return p.y / p.w })
      var minX = Math.min.apply(null, xs)
      var minY = Math.min.apply(null, ys)
      return {
        x: minX,
        y: minY,
        width: Math.max.apply(null, xs) - minX,
        height: Math.max.apply(null, ys) - minY,
        // 跨近裁剪面的卡片仍可能有屏内部分，返回裁剪多边形供命中与排序使用
        corners: withPolygon ? corners.map(function (point) { return { x: point.x / point.w, y: point.y / point.w, w: point.w } }) : undefined,
        depth: withPolygon ? corners.reduce(function (sum, point) { return sum + point.w }, 0) / corners.length : undefined
      }
    }

    return {
      matrix: c,
      css: 'translate3d(' + params.width / 2 + 'px,' + params.height / 2 + 'px,0) perspective(' + params.perspective +
        'px) scale(' + params.scale + ') rotateX(' + params.tilt + 'deg) rotateY(' + params.turn +
        'deg) translate3d(' + params.panX + 'px,' + params.panY + 'px,' + (-params.depth) + 'px)',
      project: project,
      unproject: unproject,
      panForAnchor: panForAnchor,
      viewportBounds: viewportBounds,
      screenBounds: screenBounds
    }
  }

  // 原版 ac：指针悬停/拖拽让画面产生轻微转角的视差控制器
  function createParallax() {
    var constants = {
      hoverTurn: 2.5,
      hoverTilt: 1.5,
      dragTurn: 24,
      dragTilt: 8,
      turnPerWidth: 16,
      tiltPerHeight: 8,
      responseMs: PARALLAX_RESPONSE_MS
    }
    var current = { x: 0, y: 0 }
    var target = { x: 0, y: 0 }
    var base = { x: 0, y: 0 }
    var reference = null

    function clampSigned(value, limit) {
      return Math.max(-limit, Math.min(limit, value))
    }

    function setReference(point) {
      reference = point
        ? { point: { x: point.x, y: point.y }, offset: { x: target.x - base.x, y: target.y - base.y } }
        : null
    }

    return {
      current: current,
      hover: function (point, width, height) {
        if (!reference) {
          setReference(point)
          return
        }
        target.x = clampSigned(
          base.x + clampSigned(
            reference.offset.x + ((point.x - reference.point.x) / Math.max(1, width)) * constants.hoverTurn * 2,
            constants.hoverTurn
          ),
          constants.dragTurn
        )
        target.y = clampSigned(
          base.y + clampSigned(
            reference.offset.y - ((point.y - reference.point.y) / Math.max(1, height)) * constants.hoverTilt * 2,
            constants.hoverTilt
          ),
          constants.dragTilt
        )
      },
      beginDrag: function () {
        base.x = target.x = current.x
        base.y = target.y = current.y
        reference = null
      },
      drag: function (dx, dy, width, height) {
        base.x = target.x = clampSigned(base.x - (dx / Math.max(1, width)) * constants.turnPerWidth, constants.dragTurn)
        base.y = target.y = clampSigned(base.y + (dy / Math.max(1, height)) * constants.tiltPerHeight, constants.dragTilt)
      },
      hold: function () {
        target.x = current.x
        target.y = current.y
        base.x = current.x - clampSigned(current.x - base.x, constants.hoverTurn)
        base.y = current.y - clampSigned(current.y - base.y, constants.hoverTilt)
        reference = null
      },
      reset: function (immediate) {
        base.x = base.y = target.x = target.y = 0
        reference = null
        if (immediate) {
          current.x = 0
          current.y = 0
        }
      },
      advance: function (dtSeconds) {
        if (dtSeconds <= 0) return false
        var factor = -Math.expm1(-dtSeconds * 1000 / constants.responseMs)
        var previousX = current.x
        var previousY = current.y
        var keys = ['x', 'y']
        for (var i = 0; i < keys.length; i += 1) {
          var key = keys[i]
          var diff = target[key] - current[key]
          current[key] = Math.abs(diff) < 1e-4 ? target[key] : current[key] + diff * factor
        }
        return current.x !== previousX || current.y !== previousY
      }
    }
  }

  window.FoliaWallGeometry = {
    LANE_COUNT: LANE_COUNT,
    LANE_WIDTHS: LANE_WIDTHS,
    TILE_HEIGHTS: TILE_HEIGHTS,
    GAP: GAP,
    FOCUS_SIZE: FOCUS_SIZE,
    FOCUS_LAYOUT_MS: FOCUS_LAYOUT_MS,
    FOCUS_PAN_MS: FOCUS_PAN_MS,
    HOVER_LIFT_MS: HOVER_LIFT_MS,
    LANE_CENTER_FACTOR: LANE_CENTER_FACTOR,
    clamp: clamp,
    mod: mod,
    cubicInOut: cubicInOut,
    easeOutCubic: easeOutCubic,
    makeTween: makeTween,
    sampleTween: sampleTween,
    retargetTween: retargetTween,
    laneWidth: laneWidth,
    tileHeight: tileHeight,
    rowY: rowY,
    rowAtOrBelow: rowAtOrBelow,
    rowsInRange: rowsInRange,
    laneLayout: laneLayout,
    centralLanes: centralLanes,
    coprimeStep: coprimeStep,
    modInverse: modInverse,
    queueIndexForTile: queueIndexForTile,
    rowForQueueIndex: rowForQueueIndex,
    makeCamera: makeCamera,
    createParallax: createParallax
  }
})()
