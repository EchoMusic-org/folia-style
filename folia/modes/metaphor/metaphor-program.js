// 隐喻的分镜表（纯函数）：整首歌编成一串首尾相接的 cue（一句歌词，或句与句之间的间奏），每个 cue 里是几个硬切的镜头。
// 移植自 folia-major src/components/visualizer/metaphor/metaphorProgram.ts。
// 切点落在词开唱的时刻上；机位（全景、特写、跟字、大特写、倾斜、留白远景、拉远、冲镜）按歌的 seed 选，都正对画面，没有偏转和俯仰；
// 同一首歌每次都一样。画面完全由播放时间决定，拖进度、暂停、导出都对。镜头具体的位置由 metaphorCamera.ts 按排版算。
(function () {
  'use strict'

  var SeedHash = window.FoliaSeedHash
  var createVisualizerRng = SeedHash.createVisualizerRng

  /** 歌词出现得比开唱早这么多：先是一层网点的影子。 */
  var METAPHOR_PREROLL = 0.6
  /** 唱完后这句还留多久（化开）；后面紧跟下一句时让给下一句。 */
  var METAPHOR_TAIL = 2
  /** 句间空这么久才插一段间奏。 */
  var INTERLUDE_MIN = 2.4
  var MIN_SHOT = 0.6
  var MIN_CUE = 0.15
  var LOOP_SECONDS = 48
  /** 长的间奏（纯音乐整首都是）切成一段一段，每段是自己的一个 cue：换一版线稿、版面和对撞，不然同一张图要看到底。 */
  var INTERLUDE_SEGMENT = 24
  /** 比这还长的间奏才切。 */
  var INTERLUDE_SPLIT = 36
  /** 没有尽头的间奏（纯音乐、最后一句以后）切到这么远，再往后是一个循环的 cue。 */
  var INTERLUDE_HORIZON = 720

  var INTENSITY_PACE = { calm: 0.75, normal: 1, chaotic: 1.3 }
  /** 两句开唱隔得比这还近（对唱、和声同时进）：只排先来的那句，后一句没有自己的画面。 */
  var SAME_ONSET = 0.3
  var SCREEN_ANGLES = [0.26, 0.52, 0.79, 1.31]
  var CJK = /[぀-ヿ㐀-鿿가-힯ｦ-ﾟ]/u

  function pick(rng, weights, avoid) {
    var all = Object.keys(weights).map(function (key) { return [key, weights[key]] })
    var entries = all.filter(function (entry) { return entry[1] > 0 && entry[0] !== avoid })
    var pool = entries.length > 0 ? entries : all
    var total = pool.reduce(function (sum, entry) { return sum + entry[1] }, 0)
    var roll = rng() * total
    for (var index = 0; index < pool.length; index += 1) {
      roll -= pool[index][1]
      if (roll <= 0) return pool[index][0]
    }
    return pool[pool.length - 1][0]
  }

  var FIRST_SHOT = { wide: 3, close: 2, dutch: 1.5, void: 0.8, follow: 1.5 }
  var MIDDLE_SHOT = { close: 3, follow: 2, macro: 2, dutch: 1.5, wide: 1, void: 0.6 }
  var INTERLUDE_SHOT = { void: 3, macro: 2, pullback: 1.5, wide: 1.5, dutch: 1 }

  function span(rng, min, max) { return min + rng() * (max - min) }
  function sign(rng) { return rng() < 0.5 ? -1 : 1 }

  /** 一个镜头的角度和偏移：每种机位自己的范围。 */
  function shotPose(kind, rng) {
    switch (kind) {
      case 'wide': return { roll: span(rng, -0.05, 0.05), offsetX: 0, offsetY: 0 }
      case 'close': return { roll: span(rng, -0.07, 0.07), offsetX: span(rng, -0.08, 0.08), offsetY: span(rng, -0.05, 0.05) }
      case 'follow': return { roll: span(rng, -0.03, 0.03), offsetX: 0, offsetY: 0 }
      case 'macro': return { roll: sign(rng) * span(rng, 0.25, 0.6), offsetX: span(rng, -0.12, 0.12), offsetY: span(rng, -0.12, 0.12) }
      case 'dutch': return { roll: sign(rng) * span(rng, 0.2, 0.4), offsetX: span(rng, -0.1, 0.1), offsetY: 0 }
      case 'void': return { roll: span(rng, -0.04, 0.04), offsetX: sign(rng) * span(rng, 0.18, 0.3), offsetY: sign(rng) * span(rng, 0.1, 0.22) }
      case 'pullback': return { roll: span(rng, -0.1, 0.1), offsetX: 0, offsetY: 0 }
      case 'pushin': return { roll: span(rng, -0.12, 0.12), offsetX: 0, offsetY: 0 }
    }
  }

  function makeShot(context, start, end, kind) {
    var rng = context.rng
    var chance = context.negative ? (context.chorus ? 0.34 : 0.2) : 0
    // 先取随机数再判断：开关反相、连着几个反相都不改后面取到的数，机位不跟着变
    var roll = rng()
    var invert = context.inverted < 2 && roll < chance
    context.inverted = invert ? context.inverted + 1 : 0
    context.lastKind = kind
    var angle = SCREEN_ANGLES[Math.floor(rng() * SCREEN_ANGLES.length)]
    if (angle === context.lastAngle) angle = SCREEN_ANGLES[(SCREEN_ANGLES.indexOf(angle) + 1) % SCREEN_ANGLES.length]
    context.lastAngle = angle
    return Object.assign({ start: start, end: end, kind: kind }, shotPose(kind, rng), { invert: invert, screenAngle: angle, seed: rng() })
  }

  /** 切点：先按节奏均分，再吸到最近的词开唱时刻上。 */
  function planCuts(start, end, count, onsets) {
    var cuts = []
    var spacing = (end - start) / count
    for (var index = 1; index < count; index += 1) {
      var ideal = start + spacing * index
      var near = onsets.reduce(function (best, onset) { return Math.abs(onset - ideal) < Math.abs(best - ideal) ? onset : best }, Number.POSITIVE_INFINITY)
      var at = Math.abs(near - ideal) <= spacing * 0.4 ? near : ideal
      var previous = cuts.length > 0 ? cuts[cuts.length - 1] : start
      if (at - previous >= MIN_SHOT && end - at >= MIN_SHOT) cuts.push(at)
    }
    return cuts
  }

  function lineShots(context, cue, line, pace) {
    var duration = cue.end - cue.start
    var count = Math.max(1, Math.min(7, Math.round((duration * pace * (context.chorus ? 1.25 : 1)) / 2.6)))
    var onsets = line.words.map(function (word) { return word.startTime }).filter(function (time) { return time > cue.start + MIN_SHOT && time < cue.end - MIN_SHOT })
    var edges = [cue.start].concat(planCuts(cue.start, cue.end, count, onsets), [cue.end])
    return edges.slice(0, -1).map(function (start, index) {
      var end = edges[index + 1]
      var last = index === edges.length - 2
      var weights = index === 0 ? FIRST_SHOT : MIDDLE_SHOT
      if (index === 0 && cue.transition === 'smash') return makeShot(context, start, end, 'pushin')
      // 一句的最后一个镜头够长时多半拉远，把整句和周围的墨交代出来
      if (last && index > 0 && end - start >= 1.4) weights = Object.assign({}, weights, { pullback: 5 })
      if (context.chorus) weights = Object.assign({}, weights, { macro: (weights.macro == null ? 0 : weights.macro) + 1.5, dutch: (weights.dutch == null ? 0 : weights.dutch) + 1 })
      return makeShot(context, start, end, pick(context.rng, weights, context.lastKind))
    })
  }

  function interludeShots(context, start, end, pace) {
    var shots = []
    var at = start
    while (end - at > 0.01) {
      var length = span(context.rng, 4.5, 8) / pace
      var next = end - (at + length) < 2.5 ? end : at + length
      shots.push(makeShot(context, at, next, pick(context.rng, INTERLUDE_SHOT, context.lastKind)))
      at = next
    }
    return shots
  }

  function pickComposition(rng, text, previous) {
    var chars = Array.from(text.replace(/\s+/gu, ''))
    var cjk = chars.filter(function (char) { return CJK.test(char) }).length / Math.max(1, chars.length)
    var words = cjk > 0.5 ? chars.length / 2 : text.trim().split(/\s+/u).length
    return pick(rng, {
      block: 2,
      justify: words >= 3 ? 3 : 0,
      stair: chars.length >= 6 ? 2 : 0,
      hero: words >= 2 ? 2.5 : 0,
      column: cjk > 0.7 && chars.length >= 2 && chars.length <= 16 ? 2 : 0,
      scatter: words >= 3 ? 1.5 : 0
    }, previous)
  }

  function pickTransition(rng, enabled, intoChorus) {
    if (!enabled) return 'cut'
    return intoChorus
      ? pick(rng, { flood: 3, smash: 3, cut: 1.5 })
      : pick(rng, { cut: 5.5, flood: 1.5, smash: 1.2 })
  }

  /** 按开唱时间排（同时的保持原来的先后），去掉和前一句（留下的那句）几乎同时开唱的、只有标点的。 */
  function sungLines(lines) {
    var kept = []
    lines
      .map(function (line, lineIndex) { return { line: line, lineIndex: lineIndex } })
      // 只有标点的句子（「......」这种间奏的占位）不算歌词：那一段归间奏
      .filter(function (entry) { return /[\p{L}\p{N}]/u.test(entry.line.fullText) && Number.isFinite(entry.line.startTime) })
      .sort(function (a, b) { return a.line.startTime - b.line.startTime || a.lineIndex - b.lineIndex })
      .forEach(function (entry) {
        // 和留下的上一句比：去掉的那句不算，不然一串挨得近的句子会一句接一句全被去掉
        var previous = kept.length > 0 ? kept[kept.length - 1] : null
        if (!previous || entry.line.startTime - previous.line.startTime >= SAME_ONSET) kept.push(entry)
      })
    return kept
  }

  /**
   * 整首编成分镜表。lines 为空（纯音乐、还没歌词）时整首是一段一段的间奏，曲名在第一段上。
   * 构图、转场、间奏的切点、镜头各用自己的一串随机数：改切换快慢、开关反相或转场时，只有那一样跟着变，
   * 各句的构图（屏上正在唱的那句的排法）不动。
   */
  function compileMetaphorProgram(lines, options) {
    var rng = createVisualizerRng('metaphor:' + options.seed)
    var composeRng = createVisualizerRng('metaphor:' + options.seed + ':compose')
    var transitionRng = createVisualizerRng('metaphor:' + options.seed + ':transition')
    var splitRng = createVisualizerRng('metaphor:' + options.seed + ':split')
    var intensityPace = INTENSITY_PACE[options.intensity]
    var pace = options.cutPace * (intensityPace == null ? 1 : intensityPace)
    var context = { rng: rng, negative: options.negative, chorus: false, inverted: 0, lastKind: null, lastAngle: -1 }
    var cues = []
    var title = options.title == null ? '' : options.title.trim()

    function pushInterludeCue(start, end, text, loop) {
      if (loop === undefined) loop = 0
      context.chorus = false
      var shotsEnd = loop > 0 ? start + loop : end
      cues.push({
        lineIndex: -1, start: start, end: end, singStart: start, singEnd: end, composition: 'block',
        shots: interludeShots(context, start, shotsEnd, pace),
        transition: cues.length === 0 ? 'cut' : pickTransition(transitionRng, options.transitions, false),
        chorus: false, text: text, loop: loop
      })
    }
    // 一段间奏：长的切成差不多 INTERLUDE_SEGMENT 秒的几段（切点前后挪几秒，不那么齐），曲名只在第一段上。
    // 没有尽头的切到 INTERLUDE_HORIZON 为止，后面接一个循环的 cue。
    function pushInterlude(start, end, text) {
      var endless = !Number.isFinite(end)
      var stop = endless ? start + INTERLUDE_HORIZON : end
      var length = stop - start
      var count = length > INTERLUDE_SPLIT ? Math.round(length / INTERLUDE_SEGMENT) : 1
      var from = start
      for (var index = 1; index <= count; index += 1) {
        var to = index === count ? stop : start + (length * index) / count + (splitRng() - 0.5) * 6
        pushInterludeCue(from, to, index === 1 ? text : '')
        from = to
      }
      if (endless) pushInterludeCue(stop, Number.POSITIVE_INFINITY, '', LOOP_SECONDS)
    }

    // 去掉和前一句几乎同时开唱的：不然先来的那句会被后一句挤得一帧都不剩
    var sung = sungLines(lines)
    if (sung.length === 0) {
      pushInterlude(0, Number.POSITIVE_INFINITY, title)
      return { cues: cues }
    }

    var cursor = 0
    var composition = null
    sung.forEach(function (entry, order) {
      var line = entry.line
      var lineIndex = entry.lineIndex
      var begin = Math.max(cursor, line.startTime - METAPHOR_PREROLL)
      if (begin - cursor >= INTERLUDE_MIN || (order === 0 && begin - cursor >= 1.2)) {
        pushInterlude(cursor, begin, order === 0 ? title : '')
        cursor = begin
      }
      var start = cursor
      var nextEntry = order + 1 < sung.length ? sung[order + 1] : null
      var next = nextEntry ? nextEntry.line : null
      var singEnd = Number.isFinite(line.endTime) ? Math.max(line.endTime, line.startTime + 0.2) : line.startTime + 0.2
      var hold = singEnd + METAPHOR_TAIL
      var nextBegin = next ? next.startTime - METAPHOR_PREROLL : Number.POSITIVE_INFINITY
      // 下一句离得近就一直留到它来；离得远（或者这是最后一句），留一小会儿就让给间奏
      var end = nextBegin - hold >= INTERLUDE_MIN ? hold : Math.max(nextBegin, start)
      if (end - start < MIN_CUE) return
      var chorus = Boolean(line.isChorus)
      var transition = cues.length === 0 ? 'cut' : pickTransition(transitionRng, options.transitions, chorus && !context.chorus)
      context.chorus = chorus
      composition = pickComposition(composeRng, line.fullText, composition)
      var cue = {
        lineIndex: lineIndex, start: start, end: end, singStart: line.startTime, singEnd: singEnd, composition: composition, shots: [], transition: transition, chorus: chorus, text: '', loop: 0
      }
      cue.shots = lineShots(context, cue, line, pace)
      cues.push(cue)
      cursor = end
    })
    pushInterlude(cursor, Number.POSITIVE_INFINITY, '')
    return { cues: cues }
  }

  /** time 落在哪个 cue 上（二分）；第一个 cue 之前算第一个。 */
  function findMetaphorCue(program, time) {
    var cues = program.cues
    var low = 0
    var high = cues.length - 1
    while (low < high) {
      var middle = (low + high + 1) >> 1
      if (cues[middle].start <= time) low = middle
      else high = middle - 1
    }
    return low
  }

  /** cue 里的时间：循环的 cue 折回它的循环长度里。 */
  function resolveMetaphorCueTime(cue, time) {
    return cue.loop > 0 ? cue.start + ((((time - cue.start) % cue.loop) + cue.loop) % cue.loop) : time
  }

  /** cueTime 落在 cue 的哪个镜头上。 */
  function findMetaphorShot(cue, cueTime) {
    var shots = cue.shots
    for (var index = shots.length - 1; index > 0; index -= 1) {
      if (shots[index].start <= cueTime) return shots[index]
    }
    return shots[0]
  }

  window.FoliaMetaphorProgram = {
    METAPHOR_PREROLL: METAPHOR_PREROLL,
    METAPHOR_TAIL: METAPHOR_TAIL,
    compileMetaphorProgram: compileMetaphorProgram,
    findMetaphorCue: findMetaphorCue,
    resolveMetaphorCueTime: resolveMetaphorCueTime,
    findMetaphorShot: findMetaphorShot
  }
})()
