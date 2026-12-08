// 隐喻的排版（纯函数）：一句歌词按词切成 token，再按构图（方阵、阶梯、主词、竖排、散置、齐行）摆到世界坐标里。
// 移植自 folia-major src/components/visualizer/metaphor/metaphorLayout.ts。
// 单位是 em：基础字号的一个字高是 1。字的时间来自 buildLineGraphemeTimeline，词的切分来自 segmentLyricWords，
// 这里不猜时间也不重新分词。量字宽的函数由外面给（运行时是画布，单测里是常数）。
(function () {
  'use strict'

  var GraphemeTiming = window.FoliaGraphemeTiming
  var WordSegmentation = window.FoliaWordSegmentation
  var buildLineGraphemeTimeline = GraphemeTiming.buildLineGraphemeTimeline
  var splitLyricGraphemes = GraphemeTiming.splitLyricGraphemes
  var segmentLyricWords = WordSegmentation.segmentLyricWords
  var segmentTextWords = WordSegmentation.segmentTextWords

  var SPACE_ONLY = /^\s+$/u
  var LINE_HEIGHT = 1.14

  /** 一句歌词 → token：每个 token 带它那几个字各自的演唱时间。 */
  function buildMetaphorTokens(line) {
    var timeline = buildLineGraphemeTimeline(line)
    var tokens = []
    var cursor = 0
    var parts = segmentLyricWords(line)
    for (var partIndex = 0; partIndex < parts.length; partIndex += 1) {
      var part = parts[partIndex]
      var count = splitLyricGraphemes(part.segment).length
      var chars = timeline.slice(cursor, cursor + count).map(function (item) {
        return { char: item.char, t0: item.startTime, t1: item.endTime }
      })
      cursor += count
      if (chars.length === 0) continue
      tokens.push({ text: part.segment, chars: chars, wordLike: part.isWordLike, space: SPACE_ONLY.test(part.segment) })
    }
    // 分词和逐字时间线对不上时（不该发生）：剩下的字并进最后一个 token，不丢字
    if (cursor < timeline.length) {
      var rest = timeline.slice(cursor).map(function (item) {
        return { char: item.char, t0: item.startTime, t1: item.endTime }
      })
      var last = tokens.length > 0 ? tokens[tokens.length - 1] : null
      if (last) last.chars.push.apply(last.chars, rest)
      else tokens.push({ text: rest.map(function (item) { return item.char }).join(''), chars: rest, wordLike: true, space: false })
    }
    return tokens
  }

  /** 没有时间的文字（曲名卡）→ token：全部在 time 这一刻就唱完。 */
  function buildMetaphorTextTokens(text, time) {
    return segmentTextWords(text).map(function (part) {
      return {
        text: part.segment,
        chars: splitLyricGraphemes(part.segment).map(function (char) { return { char: char, t0: time, t1: time } }),
        wordLike: part.isWordLike,
        space: SPACE_ONLY.test(part.segment)
      }
    }).filter(function (token) { return token.chars.length > 0 })
  }

  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)) }

  function tokenAdvance(token, measure) {
    return token.chars.reduce(function (sum, item) { return sum + measure(item.char) }, 0)
  }

  /** 按 token 折行：行首行尾的空白不算。 */
  function wrapRows(tokens, widths, maxWidth) {
    var rows = []
    var row = []
    var width = 0
    tokens.forEach(function (token, index) {
      if (row.length === 0 && token.space) return
      if (row.length > 0 && !token.space && width + widths[index] > maxWidth) {
        rows.push(row)
        row = []
        width = 0
      }
      row.push(index)
      width += widths[index]
    })
    if (row.length > 0) rows.push(row)
    return rows.map(function (indices) {
      var trimmed = indices.slice()
      while (trimmed.length > 0 && tokens[trimmed[trimmed.length - 1]].space) trimmed.pop()
      return trimmed
    }).filter(function (indices) { return indices.length > 0 })
  }

  function rowWidth(row, widths, sizes) {
    return row.reduce(function (sum, index) { return sum + widths[index] * sizes[index] }, 0)
  }

  /** 把一行行 token 从上往下摆：align 决定每行的左缘。 */
  function placeRows(rows, input, widths, sizes, rowLeft, tokenRot) {
    var placed = []
    var top = 0
    rows.forEach(function (row, rowIndex) {
      var height = Math.max.apply(null, row.map(function (index) { return sizes[index] })) * LINE_HEIGHT
      var x = rowLeft(rowWidth(row, widths, sizes), rowIndex)
      for (var position = 0; position < row.length; position += 1) {
        var index = row[position]
        var width = widths[index] * sizes[index]
        placed.push({ token: input.tokens[index], index: index, x: x, y: top - height / 2, size: sizes[index], rot: tokenRot(index), width: width })
        x += width
      }
      top -= height
    })
    return placed
  }

  function FLAT() { return 0 }

  function placeBlock(input, widths, total) {
    var sizes = widths.map(function () { return 1 })
    var rows = wrapRows(input.tokens, widths, clamp(Math.sqrt(total * 2.2), 3.5, 11))
    return placeRows(rows, input, widths, sizes, function (width) { return -width / 2 }, FLAT)
  }

  function placeStair(input, widths, total) {
    var sizes = widths.map(function () { return 1 })
    var rows = wrapRows(input.tokens, widths, clamp(Math.sqrt(total * 1.4), 3, 8))
    var step = 0.7 + input.rng() * 0.6
    return placeRows(rows, input, widths, sizes, function (_width, rowIndex) { return rowIndex * step }, FLAT)
  }

  function placeHero(input, widths, total) {
    var tokens = input.tokens
    var hero = -1
    tokens.forEach(function (token, index) {
      if (token.wordLike && (hero < 0 || widths[index] >= widths[hero])) hero = index
    })
    if (hero < 0) return placeBlock(input, widths, total)
    var heroSize = clamp(7 / Math.max(widths[hero], 0.5), 1.6, 3)
    var heroWidth = widths[hero] * heroSize
    var sizes = widths.map(function (_width, index) { return index === hero ? heroSize : 1 })
    var sideWidth = Math.max(heroWidth, 4.5)
    var before = wrapRows(tokens.slice(0, hero), widths.slice(0, hero), sideWidth)
    var after = wrapRows(tokens.slice(hero + 1), widths.slice(hero + 1), sideWidth).map(function (row) {
      return row.map(function (index) { return index + hero + 1 })
    })
    var rows = before.concat([[hero]], after)
    // 前面的行贴主词左缘，后面的行贴主词右缘
    return placeRows(rows, input, widths, sizes, function (width, rowIndex) { return rowIndex <= before.length ? 0 : heroWidth - width }, FLAT)
  }

  function placeScatter(input, widths, total) {
    var sizes = input.tokens.map(function (token) { return token.wordLike ? 0.8 + input.rng() * 0.8 : 1 })
    var scaled = widths.map(function (width, index) { return width * sizes[index] })
    var rows = wrapRows(input.tokens, scaled, clamp(Math.sqrt(total * 2), 3.5, 9))
    var rots = input.tokens.map(function (token) { return token.space ? 0 : (input.rng() - 0.5) * 0.18 })
    var shifts = rows.map(function () { return (input.rng() - 0.5) * 2.2 })
    return placeRows(rows, input, widths, sizes, function (width, rowIndex) { return -width / 2 + shifts[rowIndex] }, function (index) { return rots[index] })
  }

  /** 齐行：每一行放大到和最宽的那行一样宽（短的行字就大），左右对齐成一块——海报上的排法。 */
  var JUSTIFY_MAX = 2.6

  function placeJustify(input, widths, total) {
    var rows = wrapRows(input.tokens, widths, clamp(Math.sqrt(total * 1.5), 3, 8))
    var unit = widths.map(function () { return 1 })
    var rowWidths = rows.map(function (row) { return rowWidth(row, widths, unit) })
    var target = Math.max.apply(null, rowWidths)
    var sizes = unit.slice()
    rows.forEach(function (row, rowIndex) {
      var size = clamp(target / Math.max(0.5, rowWidths[rowIndex]), 1, JUSTIFY_MAX)
      for (var position = 0; position < row.length; position += 1) sizes[row[position]] = size
    })
    // 放大封顶的行不够宽：一行靠左、一行靠右
    return placeRows(rows, input, widths, sizes, function (width, rowIndex) { return rowIndex % 2 === 0 ? -target / 2 : target / 2 - width }, FLAT)
  }

  /** 竖排：一列最多六个字，从右往左排；每个字单独摆，不走 Placed。 */
  var COLUMN_MAX = 6
  var COLUMN_PITCH = 1.08
  var COLUMN_GAP = 1.3

  /**
   * 排一句：返回每个字的位置、每个词的包围盒和整句的包围盒，整句的中心在原点。
   * 竖排只在调用方确认是中日文短句时才选（metaphorProgram.ts 的 pickComposition）。
   */
  function buildMetaphorLayout(input) {
    var tokens = input.tokens
    var measure = input.measure
    var rng = input.rng
    var widths = tokens.map(function (token) { return tokenAdvance(token, measure) })
    var total = widths.reduce(function (sum, width) { return sum + width }, 0)
    var glyphs = []
    var words = []
    var tints = tokens.map(function (token, index) {
      if (token.space) return null
      var tint = input.tints ? input.tints[index] : undefined
      return tint == null ? null : tint
    })
    var accents = tokens.map(function (token, index) {
      return !token.space && (tints[index] !== null || (input.isAccent ? Boolean(input.isAccent(token.text.trim())) : false))
    })

    function pushWord(slots, accent, tint) {
      if (tint === undefined) tint = null
      if (slots.length === 0) return
      var word = words.length
      var rect = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, t0: Infinity, t1: -Infinity }
      for (var position = 0; position < slots.length; position += 1) {
        var slot = slots[position]
        rect.x0 = Math.min(rect.x0, slot.x - slot.half)
        rect.x1 = Math.max(rect.x1, slot.x + slot.half)
        rect.y0 = Math.min(rect.y0, slot.y - slot.size * 0.55)
        rect.y1 = Math.max(rect.y1, slot.y + slot.size * 0.55)
        rect.t0 = Math.min(rect.t0, slot.t0)
        rect.t1 = Math.max(rect.t1, slot.t1)
        glyphs.push({ char: slot.char, x: slot.x, y: slot.y, size: slot.size, rot: slot.rot, t0: slot.t0, t1: slot.t1, word: word, accent: accent, tint: tint, seed: rng() })
      }
      words.push(rect)
    }

    if (input.composition === 'column') {
      var cells = []
      tokens.forEach(function (token, index) {
        if (token.space) return
        token.chars.forEach(function (item) { cells.push({ item: item, index: index }) })
      })
      var columns = Math.max(1, Math.ceil(cells.length / COLUMN_MAX))
      var perColumn = Math.ceil(cells.length / columns)
      var byToken = new Map()
      cells.forEach(function (cell, order) {
        var column = Math.floor(order / perColumn)
        var slot = Object.assign({}, cell.item, {
          x: -column * COLUMN_GAP,
          y: -(order % perColumn) * COLUMN_PITCH - column * 0.5,
          size: 1,
          rot: 0,
          half: 0.5
        })
        var list = byToken.get(cell.index)
        if (list) list.push(slot)
        else byToken.set(cell.index, [slot])
      })
      byToken.forEach(function (slots, index) { pushWord(slots, accents[index], tints[index]) })
    } else {
      var place = { block: placeBlock, stair: placeStair, hero: placeHero, scatter: placeScatter, justify: placeJustify }[input.composition]
      var placedList = place(input, widths, total)
      for (var placedIndex = 0; placedIndex < placedList.length; placedIndex += 1) {
        var placed = placedList[placedIndex]
        if (placed.token.space) continue
        var centerX = placed.x + placed.width / 2
        var cos = Math.cos(placed.rot)
        var sin = Math.sin(placed.rot)
        var pen = placed.x
        var tokenSlots = placed.token.chars.map(function (item) {
          var advance = measure(item.char) * placed.size
          var dx = pen + advance / 2 - centerX
          pen += advance
          return Object.assign({}, item, { x: centerX + dx * cos, y: placed.y + dx * sin, size: placed.size, rot: placed.rot, half: advance / 2 })
        })
        pushWord(tokenSlots, accents[placed.index], tints[placed.index])
      }
    }

    if (words.length === 0) {
      return { composition: input.composition, glyphs: glyphs, words: words, bounds: { x0: -1, y0: -0.5, x1: 1, y1: 0.5 } }
    }
    var bounds = words.reduce(function (box, word) {
      return {
        x0: Math.min(box.x0, word.x0), y0: Math.min(box.y0, word.y0), x1: Math.max(box.x1, word.x1), y1: Math.max(box.y1, word.y1)
      }
    }, { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity })
    var cx = (bounds.x0 + bounds.x1) / 2
    var cy = (bounds.y0 + bounds.y1) / 2
    for (var glyphIndex = 0; glyphIndex < glyphs.length; glyphIndex += 1) { glyphs[glyphIndex].x -= cx; glyphs[glyphIndex].y -= cy }
    for (var wordIndex = 0; wordIndex < words.length; wordIndex += 1) { words[wordIndex].x0 -= cx; words[wordIndex].x1 -= cx; words[wordIndex].y0 -= cy; words[wordIndex].y1 -= cy }
    return { composition: input.composition, glyphs: glyphs, words: words, bounds: { x0: bounds.x0 - cx, y0: bounds.y0 - cy, x1: bounds.x1 - cx, y1: bounds.y1 - cy } }
  }

  window.FoliaMetaphorLayout = {
    buildMetaphorTokens: buildMetaphorTokens,
    buildMetaphorTextTokens: buildMetaphorTextTokens,
    buildMetaphorLayout: buildMetaphorLayout
  }
})()
