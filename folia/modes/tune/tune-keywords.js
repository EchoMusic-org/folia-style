// 调谐关键字配色：移植自 folia-major src/components/visualizer/tune/keywords.ts
// 主题关键字色（AI 主题的 wordColors）用在像素歌词上，匹配方式与其他样式一致（word-coloring.js）：
// 汉字短语行内任意位置，其余按整词。太贴近纸色的颜色沿 OKLCH 明度轴被推离纸色直到能读，
// 保持色相与力度，所以浅纸上的淡色关键字或夜色里的深色关键字都清晰，不会滑成橄榄或灰色。
(function () {
  'use strict'

  var ColorMix = window.FoliaColorMix
  var ThemeMath = window.FoliaThemeColorMath
  var WordColoring = window.FoliaWordColoring
  var MIN_CONTRAST = 3

  function hex(rgb) {
    return (Math.round(rgb[0] * 255) << 16) | (Math.round(rgb[1] * 255) << 8) | Math.round(rgb[2] * 255)
  }

  function linear(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }

  function luminance(rgb) {
    return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2])
  }

  function contrast(a, b) {
    var la = luminance(a)
    var lb = luminance(b)
    var hi = Math.max(la, lb)
    var lo = Math.min(la, lb)
    return (hi + 0.05) / (lo + 0.05)
  }

  function css(rgb) {
    return '#' + hex(rgb).toString(16).padStart(6, '0')
  }

  /** 颜色本身在纸上能读就用它；否则取同色相里最近的一个满足对比度的明度。 */
  function readable(color, paper) {
    if (contrast(color, paper) >= MIN_CONTRAST) return color
    var oklch = ThemeMath.hexToOklch(css(color))
    var adjusted = oklch ? ColorMix.parseColorChannels(ThemeMath.adjustOklchLightnessForContrast(oklch, css(paper), MIN_CONTRAST)) : null
    return adjusted ? [adjusted.r / 255, adjusted.g / 255, adjusted.b / 255] : color
  }

  /** `enabled` 为假（tuning 的开关关掉）时所有横幅都用墨色。 */
  function keywordTones(theme, lines, paper, ink, enabled) {
    var matchers = enabled === false ? [] : WordColoring.prepareWordColorMatchers(theme.wordColors, true)
    var inkHex = hex(ink)
    // 纸色也在键里：关键字色要被推离多远才可读取决于它
    var key = [inkHex, hex(paper)].concat(matchers.map(function (m) {
      return m.color + ':' + m.cjkPhrases.join('/') + m.englishWords.join('/')
    })).join('|')
    if (!matchers.length) return { key: key, ink: inkHex, of: function () { return null } }
    var ranges = new Map()
    var colors = new Map()
    function colorOf(cssColor) {
      var value = colors.get(cssColor)
      if (value === undefined) {
        var parsed = ColorMix.parseColorChannels(cssColor)
        value = parsed ? hex(readable([parsed.r / 255, parsed.g / 255, parsed.b / 255], paper)) : inkHex
        colors.set(cssColor, value)
      }
      return value
    }
    return {
      key: key,
      ink: inkHex,
      of: function (item) {
        var found = ranges.get(item.index)
        if (!found) {
          found = WordColoring.buildWordColorRangesFromMatchers(lines[item.index] ? lines[item.index].fullText : '', matchers)
          ranges.set(item.index, found)
        }
        if (!found.length) return null
        var list = found
        return item.letters.map(function (letter) {
          var range = letter.at < 0 ? undefined : list.find(function (r) { return letter.at >= r.startOffset && letter.at < r.endOffset })
          return range ? colorOf(range.color) : inkHex
        })
      }
    }
  }

  window.FoliaTuneKeywords = {
    hex: hex,
    contrast: contrast,
    readable: readable,
    keywordTones: keywordTones
  }
})()
