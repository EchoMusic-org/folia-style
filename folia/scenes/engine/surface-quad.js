// 表面贴合：移植自 folia-major engine/surfaceQuad.ts。
// 把一个 width × height 的网页盒子贴到场景给的四个角上，算出 CSS matrix3d（透视映射，
// 使用方的 transform-origin 必须是 0 0）。纯数学，无依赖。
(function () {
  'use strict'

  function adjugate(m) {
    return [
      m[4] * m[8] - m[5] * m[7], m[2] * m[7] - m[1] * m[8], m[1] * m[5] - m[2] * m[4],
      m[5] * m[6] - m[3] * m[8], m[0] * m[8] - m[2] * m[6], m[2] * m[3] - m[0] * m[5],
      m[3] * m[7] - m[4] * m[6], m[1] * m[6] - m[0] * m[7], m[0] * m[4] - m[1] * m[3]
    ]
  }

  function multiply(a, b) {
    var c = [0, 0, 0, 0, 0, 0, 0, 0, 0]
    for (var i = 0; i < 3; i += 1) {
      for (var j = 0; j < 3; j += 1) {
        for (var k = 0; k < 3; k += 1) c[3 * i + j] += a[3 * i + k] * b[3 * k + j]
      }
    }
    return c
  }

  // 把单位基映射到四个点（前三个定基，第四个定尺度）。
  function basisToPoints(p) {
    var m = [p[0][0], p[1][0], p[2][0], p[0][1], p[1][1], p[2][1], 1, 1, 1]
    var a = adjugate(m)
    var v = [
      a[0] * p[3][0] + a[1] * p[3][1] + a[2],
      a[3] * p[3][0] + a[4] * p[3][1] + a[5],
      a[6] * p[3][0] + a[7] * p[3][1] + a[8]
    ]
    return multiply(m, [v[0], 0, 0, 0, v[1], 0, 0, 0, v[2]])
  }

  /**
   * 盒子四角到目标四角的 3×3 投影映射（行主序）。
   * 四角都带齐次 w（kit/threeStage.projectQuad 的角）时直接用齐次值：镜头后面的角保持符号、
   * 由浏览器裁掉；否则解四点单应映射。
   */
  function quadHomography(width, height, quad) {
    var ws = [quad[0].w, quad[1].w, quad[2].w, quad[3].w]
    var allW = ws[0] !== undefined && ws[1] !== undefined && ws[2] !== undefined && ws[3] !== undefined
    if (allW) {
      var p0 = quad[0]
      var p1 = quad[1]
      var p3 = quad[3]
      var w0 = ws[0]
      var w1 = ws[1]
      var w3 = ws[3]
      var h = [
        (p1.x - p0.x) / width, (p3.x - p0.x) / height, p0.x,
        (p1.y - p0.y) / width, (p3.y - p0.y) / height, p0.y,
        (w1 - w0) / width, (w3 - w0) / height, w0
      ]
      // 只除以正数：w 的符号是「哪部分在镜头后面」的唯一依据。
      var scale = Math.max(Math.abs(ws[0]), Math.abs(ws[1]), Math.abs(ws[2]), Math.abs(ws[3]), 1e-9)
      return h.map(function (value) { return value / scale })
    }
    // 基的顺序：左上、右上、左下、右下。
    var source = basisToPoints([[0, 0], [width, 0], [0, height], [width, height]])
    var target = basisToPoints([
      [quad[0].x, quad[0].y], [quad[1].x, quad[1].y], [quad[3].x, quad[3].y], [quad[2].x, quad[2].y]
    ])
    var result = multiply(target, adjugate(source))
    return result.map(function (value) { return value / result[8] })
  }

  /** 把 width × height 的盒子铺到四角上的 CSS transform（配合 transform-origin: 0 0）。 */
  function quadToMatrix3d(width, height, quad) {
    var h = quadHomography(width, height, quad)
    var columns = [h[0], h[3], 0, h[6], h[1], h[4], 0, h[7], 0, 0, 1, 0, h[2], h[5], 0, h[8]]
    return 'matrix3d(' + columns.map(function (value) {
      return Number.isFinite(value) ? Number(value.toFixed(9)) : 0
    }).join(',') + ')'
  }

  window.FoliaSurfaceQuad = {
    quadHomography: quadHomography,
    quadToMatrix3d: quadToMatrix3d
  }
})()
