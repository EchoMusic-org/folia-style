// 调谐像素歌词：移植自 folia-major src/components/visualizer/tune/lyrics.ts
// 位图字体、换行、轨道规划与横幅在任意时刻的位置。只解码本首歌用到的字形，每两行位图并成一个终端行。
(function () {
  'use strict'

  var GraphemeTiming = window.FoliaGraphemeTiming

  function pixelFont(bytes, fallback) {
    var view = new DataView(bytes)
    var magic = bytes.byteLength >= 12 ? String.fromCharCode.apply(null, new Uint8Array(bytes, 0, 4)) : ''
    var rows = magic ? view.getUint8(4) : 0
    var baseline = magic ? view.getUint8(5) : 0
    var count = magic ? view.getUint32(8, true) : 0
    // 网关拿 index.html 顶替旧哈希文件名时，别把它当字形读出乱码
    if (magic !== 'FPX1' || bytes.byteLength < 12 + count * (5 + rows * 2)) throw new Error('Tune: not a pixel font')
    var cache = new Map()
    return {
      height: Math.ceil(rows / 2),
      glyph: function (char) {
        var code = char.codePointAt(0) || 0
        var cached = cache.get(code)
        if (cached) return cached
        var lo = 0
        var hi = count
        while (lo < hi) {
          var mid = (lo + hi) >>> 1
          if (view.getUint32(12 + mid * 4, true) < code) lo = mid + 1
          else hi = mid
        }
        var found = lo < count && view.getUint32(12 + lo * 4, true) === code
        // 字体里没有的附加符号与格式字符（零宽空格、连接符、变体选择符）不占位
        var blank = !found && /[\p{M}\p{Cf}\s]/u.test(char)
        // 子集未收录的其他文字（西里尔、希腊、越南字母、生僻汉字）用页面自身字体按位图字号画；不行就画方框
        var drawn = found || blank ? null : (fallback ? fallback(char, rows, baseline) : null)
        var width = found ? view.getUint8(12 + count * 4 + lo) : blank ? (/\s/u.test(char) ? 4 : 0) : drawn ? drawn.width : 10
        var pixels = []
        var bits = function (y) {
          if (y >= rows) return 0
          if (found) return view.getUint16(12 + count * 5 + (lo * rows + y) * 2, true)
          if (drawn) return drawn.rows[y] || 0
          if (blank || y < 3 || y > rows - 3) return 0
          return y === 3 || y === rows - 3 ? 0xff00 : 0x8100
        }
        for (var y = 0; y < rows; y += 2) {
          var top = bits(y)
          var bottom = bits(y + 1)
          for (var x = 0; x < width; x += 1) {
            var mask = 0x8000 >>> x
            var block = (top & mask ? 1 : 0) + (bottom & mask ? 2 : 0)
            if (block) pixels.push([x, y / 2, String.fromCharCode(252 + block)])
          }
        }
        var glyph = { width: width, pixels: pixels }
        cache.set(code, glyph)
        return glyph
      }
    }
  }

  function prepareLyrics(lines, font) {
    var out = []
    lines.forEach(function (line, index) {
      if (/^[.…。\s]*$/u.test(line.fullText)) return
      var width = 0
      var cursor = 0
      var letters = []
      var timeline = GraphemeTiming.buildLineGraphemeTimeline(line)
      timeline.forEach(function (entry) {
        var char = entry.char
        var startTime = entry.startTime
        var found = line.fullText.indexOf(char, cursor)
        if (found >= 0) cursor = found + char.length
        // 先组合：分解的 é 或 ộ 在字体里是一个字形，单独的附加符号不是
        var composed = Array.from(char.normalize('NFC'))
        composed.forEach(function (c) {
          var glyph = font.glyph(c)
          var offset = width
          width += glyph.width
          letters.push({ char: c, offset: offset, glyph: glyph, startTime: startTime, at: found })
        })
      })
      out.push({ index: index, start: line.startTime, end: line.endTime, width: width, letters: letters })
    })
    return out
  }

  var space = /\s/u
  // 收尾标点跟着前面的字，开头标点跟着后面的字
  var closing = /[，。、！？：；,.!?:;)\]}）】」』》〉…~〜ーっッ]/u
  var opening = /[([{（【「『《〈]/u
  function wide(char) { return (char.codePointAt(0) || 0) >= 0x2e80 }

  function breakable(letters, i) {
    var before = letters[i - 1].char
    var after = letters[i].char
    if (space.test(after) || closing.test(after) || opening.test(before)) return false
    return space.test(before) || wide(before) || wide(after)
  }

  // 比屏幕宽的行拆成几段宽度相近的横幅，在空格处或汉字之间断行
  function wrapLine(line, max) {
    if (line.width <= max || line.letters.length < 2 || max < 1) return [line]
    var cuts = []
    var from = 0
    // 每次断点瞄准剩余宽度的均分，让各段均等且最后一段也放得下
    while (from < line.letters.length - 1 && line.width - line.letters[from].offset > max) {
      var rest = line.width - line.letters[from].offset
      var ideal = line.letters[from].offset + rest / Math.ceil(rest / max)
      var best = -1
      for (var i = from + 1; i < line.letters.length; i += 1) {
        var offset = line.letters[i].offset
        if (offset - line.letters[from].offset > max) break
        if (breakable(line.letters, i) && (best < 0 || Math.abs(offset - ideal) < Math.abs(line.letters[best].offset - ideal))) best = i
      }
      if (best < 0) {
        // 没有合适的断点：在最后一个放得下的字形后切开
        best = from + 1
        while (best + 1 < line.letters.length && line.letters[best + 1].offset - line.letters[from].offset <= max) best += 1
      }
      cuts.push(best)
      from = best
    }
    var bounds = [0].concat(cuts, [line.letters.length])
    var parts = []
    for (var k = 1; k < bounds.length; k += 1) {
      var end = bounds[k]
      var start = bounds[k - 1]
      while (start < end && space.test(line.letters[start].char)) start += 1
      var stop = end
      while (stop > start && space.test(line.letters[stop - 1].char)) stop -= 1
      if (start === stop) continue
      var left = line.letters[start].offset
      var letters = line.letters.slice(start, stop).map(function (letter) {
        return Object.assign({}, letter, { offset: letter.offset - left })
      })
      var last = letters[letters.length - 1]
      parts.push({
        index: line.index,
        start: k > 1 ? letters[0].startTime : line.start,
        end: end < line.letters.length ? line.letters[end].startTime : line.end,
        width: last.offset + last.glyph.width,
        letters: letters
      })
    }
    return parts
  }

  // 所有轨道共用一个速度。轨道还忙的行入场晚，在开唱前滑到位；该轨道上它前面的横幅被推着走（layoutLyrics），
  // 所以没有行会被挡住或重叠。`top` 是歌词可用的第一行（显示和声横幅时在它下面）。
  function planLyrics(song, grid, height, top) {
    if (top === undefined) top = 0
    var cols = grid.cols
    var rows = grid.rows
    var margin = marginOf(cols)
    var first = Math.max(Math.ceil(rows * 0.06), top)
    var band = Math.max(0, Math.floor(rows * 0.35) - first)
    var lanes = Math.max(1, Math.min(3, Math.floor((band + 2) / (height + 2))))
    var pitch = Math.max(height + 1, Math.floor(band / lanes))
    var available = []
    for (var li = 0; li < lanes; li += 1) available.push(-Infinity)
    var banners = []
    song.forEach(function (line) { banners = banners.concat(wrapLine(line, cols - 2 * margin)) })
    var total = banners.reduce(function (sum, line) { return sum + line.width + 8 }, 0)
    var span = banners.length ? banners[banners.length - 1].start - banners[0].start + 8 : 8
    var speed = Math.min(cols * 3 / 13, Math.max(cols / 13, total * 1.15 / span / lanes))
    var items = banners.map(function (line) {
      // 提前足够多入场，让放得下的横幅在开唱时已完整在屏上
      var lead = Math.max(0.3 * cols, Math.min(line.width + margin, cols))
      var desired = line.start - lead / speed
      var minAvail = Math.min.apply(null, available)
      var lane = available.indexOf(minAvail)
      var spawn = Math.max(desired, available[lane])
      var y = first + lane * pitch + Math.max(0, Math.floor((pitch - height) / 2))
      var item = Object.assign({}, line, { spawn: spawn, y: y, lane: lane, exit: 0 })
      // 滑行让它像早 `late` 格入场那样前进（完成后）：轨道上的下一个保持与它那时的距离
      var after = spawn + (line.width + 8) / speed
      available[lane] = Math.min(after, Math.max(after - lateOf(item, cols, speed) / speed, item.start))
      // 不得不加速的行唱完后不能向右跳回
      item.exit = sungLeft(item, item.end, cols, speed)
      return item
    })
    // 两边是同一批对象：歌词层按对象身份缓存横幅纹理，跨唱/闲两种状态
    var byIndex = new Map()
    items.forEach(function (item) {
      var list = byIndex.get(item.index) || []
      list.push(item)
      byIndex.set(item.index, list)
    })
    return { items: items, byIndex: byIndex, speed: speed, height: height, lanes: lanes }
  }

  var CATCH_UP = 0.6
  /** 每越过一屏宽度的滑行秒数：最快时（smoothstep 中段）每秒两屏。 */
  var GLIDE = 0.75
  /** 一个推另一个时同轨道相邻横幅之间保留的格数。 */
  var GAP = 4
  function marginOf(cols) { return Math.max(2, Math.round(cols * 0.04)) }
  function smooth(k) { return k * k * (3 - 2 * k) }

  /** 因为轨道放它进来晚了，开唱时它比应在位置偏右多少格。 */
  function lateOf(item, cols, speed) {
    var margin = marginOf(cols)
    return Math.max(0, cols - (item.start - item.spawn) * speed - Math.max(margin, cols - item.width - margin))
  }

  /** `now` 时已完成的那段滑行（格）：它在开唱时结束，走得越远耗时越长。 */
  function caughtUp(item, now, cols, speed) {
    var late = lateOf(item, cols, speed)
    var glide = Math.max(CATCH_UP, late / cols * GLIDE)
    return late * smooth(Math.min(1, Math.max(0, (now - item.start + glide) / glide)))
  }

  /** `now` 时横幅左缘：飘入（晚了就滑行）、唱、然后飘出。 */
  function leftOf(item, now, cols, speed) {
    if (now < item.start) return cols - (now - item.spawn) * speed - caughtUp(item, now, cols, speed)
    if (now < item.end) return sungLeft(item, now, cols, speed)
    return item.exit - (now - item.end) * speed
  }

  // 窄视口放不下整行时也让正在唱的字留在屏上。随时间绝不向右移，起点就是飘动横幅所在处。
  function sungLeft(item, now, cols, speed) {
    var drift = cols - (now - item.spawn) * speed - caughtUp(item, now, cols, speed)
    var duration = Math.max(0.001, item.end - item.start)
    var progress = Math.min(1, Math.max(0, (now - item.start) / (duration * 0.9)))
    // 比屏幕 30% 还宽的横幅在唱的时候继续滚，让它的结尾进入视野
    var target = item.width > cols * 0.3 ? cols * 0.7 - (item.width - cols * 0.3) * progress : Infinity
    var letter = item.letters[sungCount(item, now) - 1] || item.letters[0]
    var right = cols - letter.offset - letter.glyph.width
    return Math.max(-letter.offset, Math.min(drift, target, right))
  }

  function sungCount(item, now) {
    var count = 0
    while (count < item.letters.length && item.letters[count].startTime <= now) count += 1
    return count
  }

  /** `now` 时在屏上的横幅，正在唱的排第一。同轨道每条横幅间保持 GAP 格顺序。 */
  function layoutLyrics(plan, cols, now, active) {
    // 正在唱的横幅是活动行里最后一段已开唱的部分
    var parts = plan.byIndex.get(active) || []
    var current = null
    for (var p = 0; p < parts.length; p += 1) {
      if (!current || parts[p].start <= now) current = parts[p]
    }
    var lanes = []
    for (var l = 0; l < plan.lanes; l += 1) lanes.push([])
    for (var i = 0; i < plan.items.length; i += 1) {
      var item = plan.items[i]
      var left = leftOf(item, now, cols, plan.speed)
      // 早已离开，或离屏幕还远：既不显示也不推挤其他的
      if (left > 2 * cols || left + item.width < -cols) continue
      lanes[item.lane].push({ item: item, left: left })
    }
    var layout = []
    for (var li = 0; li < lanes.length; li += 1) {
      var lane = lanes[li]
      // 滑入的横幅把前面的（左边的）往前推，被推的横幅随两者飘动保持新距离。
      // 只有在屏上的横幅才推：屏幕之外规划时的间距还不成立（晚到横幅的滑行尚未开始），进了屏才成立。
      for (var j = lane.length - 2; j >= 0; j -= 1) {
        if (lane[j + 1].left < cols) lane[j].left = Math.min(lane[j].left, lane[j + 1].left - lane[j].item.width - GAP)
      }
      for (var k = 0; k < lane.length; k += 1) {
        var entryItem = lane[k].item
        var entryLeft = lane[k].left
        if (entryLeft >= cols || entryLeft + entryItem.width < 0) continue
        var sung = entryItem.index === active
        var entry = {
          item: entryItem,
          left: entryLeft,
          lit: sung && entryItem.start <= now ? sungCount(entryItem, now) : -1,
          light: sung ? 0.5 : 0.3
        }
        if (entryItem === current) layout.unshift(entry)
        else layout.push(entry)
      }
    }
    return layout
  }

  /** 清掉每条横幅背后的条带，左右各加 `pad` 格，免得景物从字形间透出来。 */
  function clearLyrics(grid, layout, height, pad) {
    for (var i = 0; i < layout.length; i += 1) {
      var item = layout[i].item
      var left = layout[i].left
      for (var row = item.y - 1; row < item.y + height + 1; row += 1) {
        if (row < 0 || row >= grid.rows) continue
        var start = row * grid.cols + Math.max(0, Math.floor(left) - pad)
        var end = row * grid.cols + Math.min(grid.cols, Math.ceil(left + item.width) + pad)
        if (end > start) grid.data.fill(0, start * 4, end * 4)
      }
    }
  }

  window.FoliaTuneLyrics = {
    pixelFont: pixelFont,
    prepareLyrics: prepareLyrics,
    wrapLine: wrapLine,
    planLyrics: planLyrics,
    sungLeft: sungLeft,
    layoutLyrics: layoutLyrics,
    clearLyrics: clearLyrics
  }
})()
