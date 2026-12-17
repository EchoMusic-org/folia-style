// OKLab / OKLCH 颜色空间转换：移植自 folia-major src/utils/oklab.ts
// sRGB → OKLab / OKLCH（Björn Ottosson 矩阵）：等步长的 L 在任何色相上读起来都是等步长的明度，
// 调谐的关键字可读性求解沿感知明度轴远离纸色时用它保色相与彩度。纯数学，无依赖。
(function () {
  'use strict'

  var GAMUT_EPSILON = 1e-4

  function toLinear(channel) {
    var value = channel / 255
    return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
  }

  function fromLinear(value) {
    return 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1 / 2.4) - 0.055)
  }

  function linearFromOklab(lab) {
    var l = Math.pow(lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b, 3)
    var m = Math.pow(lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b, 3)
    var s = Math.pow(lab.L - 0.0894841775 * lab.a - 1.2914855480 * lab.b, 3)
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    ]
  }

  function srgbToOklab(channels) {
    var red = toLinear(channels.r)
    var green = toLinear(channels.g)
    var blue = toLinear(channels.b)
    var l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue)
    var m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue)
    var s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue)
    return {
      L: 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      a: 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      b: 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    }
  }

  // sRGB 0~255 通道（越界输入截断而不是映射）
  function oklabToSrgb(lab) {
    var linear = linearFromOklab(lab)
    var red = fromLinear(Math.max(0, Math.min(1, linear[0])))
    var green = fromLinear(Math.max(0, Math.min(1, linear[1])))
    var blue = fromLinear(Math.max(0, Math.min(1, linear[2])))
    return { r: red, g: green, b: blue }
  }

  function oklabToOklch(lab) {
    var hue = Math.atan2(lab.b, lab.a) * 180 / Math.PI
    return { L: lab.L, C: Math.hypot(lab.a, lab.b), h: hue < 0 ? hue + 360 : hue }
  }

  function oklchToOklab(oklch) {
    var radians = oklch.h * Math.PI / 180
    return { L: oklch.L, a: oklch.C * Math.cos(radians), b: oklch.C * Math.sin(radians) }
  }

  function srgbToOklch(channels) {
    return oklabToOklch(srgbToOklab(channels))
  }

  function isInGamut(lab) {
    var linear = linearFromOklab(lab)
    for (var i = 0; i < linear.length; i += 1) {
      if (linear[i] < -GAMUT_EPSILON || linear[i] > 1 + GAMUT_EPSILON) return false
    }
    return true
  }

  /**
   * 把 OKLCH 颜色收进 sRGB：只降彩度（明度色相不动），
   * 这样 sRGB 显示不出的颜色会变淡，而不是像通道截断那样偏色。
   */
  function fitOklchToSrgb(color) {
    var L = Math.max(0, Math.min(1, color.L))
    var target = { L: L, C: Math.max(0, color.C), h: color.h }
    if (isInGamut(oklchToOklab(target))) return target

    var low = 0
    var high = target.C
    for (var step = 0; step < 16; step += 1) {
      var middle = (low + high) / 2
      if (isInGamut(oklchToOklab({ L: L, C: middle, h: color.h }))) {
        low = middle
      } else {
        high = middle
      }
    }
    return { L: L, C: low, h: color.h }
  }

  /** OKLab 欧氏距离（ΔE_ok）；约 0.02 是刚可分辨的差别。 */
  function oklabDistance(from, to) {
    return Math.hypot(from.L - to.L, from.a - to.a, from.b - to.b)
  }

  window.FoliaOklab = {
    srgbToOklab: srgbToOklab,
    oklabToSrgb: oklabToSrgb,
    oklabToOklch: oklabToOklch,
    oklchToOklab: oklchToOklab,
    srgbToOklch: srgbToOklch,
    fitOklchToSrgb: fitOklchToSrgb,
    oklabDistance: oklabDistance
  }
})()
