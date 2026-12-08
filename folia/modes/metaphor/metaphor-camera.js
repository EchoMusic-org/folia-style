// 隐喻的镜头（纯函数，不碰 three）：一个镜头在某一刻的机位，以及句与句之间转场在这一刻的量（漫墨）、
// 一句歌词出现和化开的进度。
// 移植自 folia-major src/components/visualizer/metaphor/metaphorCamera.ts。
// 机位永远正对画面：只有平移、远近、绕视线的滚转，没有偏转和俯仰（不做假 3D）。
// 一个镜头里机位只极慢地蠕动；要走远的（跟字、拉远、冲镜）不滑过去，分成几档在词开唱的时刻上一格一格跳切。
(function () {
  'use strict'

  var Program = window.FoliaMetaphorProgram
  var METAPHOR_TAIL = Program.METAPHOR_TAIL

  /** 所有镜头同一个视角：远近只靠机位的距离。 */
  var METAPHOR_FOV = 30

  /** 间奏没有字：留给融球的舞台。 */
  var METAPHOR_EMPTY_STAGE = { x0: -4.5, y0: -2.6, x1: 4.5, y1: 2.6 }

  function clamp01(value) { return Math.min(1, Math.max(0, value)) }
  function lerp(from, to, amount) { return from + (to - from) * amount }
  function easeOutCubic(u) { return 1 - Math.pow(1 - u, 3) }

  function rectFocus(rect) {
    return {
      x: (rect.x0 + rect.x1) / 2,
      y: (rect.y0 + rect.y1) / 2,
      width: Math.max(1.6, rect.x1 - rect.x0),
      height: Math.max(1.2, rect.y1 - rect.y0)
    }
  }

  /** time 这一刻正在唱（或刚唱过）的词；还没开唱是第一个。 */
  function wordIndexAt(layout, time) {
    var found = 0
    var latest = Number.NEGATIVE_INFINITY
    layout.words.forEach(function (word, index) {
      if (word.t0 <= time && word.t0 >= latest) {
        latest = word.t0
        found = index
      }
    })
    return found
  }

  /** 没有字时（间奏）：舞台里按镜头的随机数挑的一小块。 */
  function emptyFocus(bounds, seed) {
    var width = bounds.x1 - bounds.x0
    var height = bounds.y1 - bounds.y0
    return {
      x: bounds.x0 + width * (0.2 + 0.6 * seed),
      y: bounds.y0 + height * (0.2 + 0.6 * ((seed * 7.31) % 1)),
      width: width * 0.3,
      height: height * 0.3
    }
  }

  /** 正在唱的词：换词时直接跳过去，不滑。 */
  function wordFocus(layout, time, seed) {
    return layout.words.length === 0 ? emptyFocus(layout.bounds, seed) : rectFocus(layout.words[wordIndexAt(layout, time)])
  }

  /** time 这一刻正在唱（或刚唱过）的字；还没开唱是第一个。 */
  function glyphAt(layout, time) {
    var found = layout.glyphs[0]
    for (var index = 0; index < layout.glyphs.length; index += 1) {
      var glyph = layout.glyphs[index]
      if (glyph.t0 <= time && glyph.t0 >= found.t0) found = glyph
    }
    return found
  }

  function glyphFocus(layout, time, seed) {
    if (layout.glyphs.length === 0) return emptyFocus(layout.bounds, seed)
    var found = glyphAt(layout, time)
    return { x: found.x, y: found.y, width: found.size * 0.9, height: found.size * 0.9 }
  }

  /** 大特写对准的字所在的那个词（镜头开头那一刻的字）；没有字是 -1。 */
  function macroWord(layout, shot) {
    return layout.glyphs.length === 0 ? -1 : glyphAt(layout, shot.start).word
  }

  /**
   * 大特写对准的那个词唱完、后面的词开唱以后，正在唱的词（还没到是 -1）：大特写的画面只装得下约一个字，
   * 后面的词改用特写的取景一个词一个词地跳，不然它们都在画外唱。
   */
  function macroFollowWord(layout, shot, time) {
    var anchor = macroWord(layout, shot)
    if (anchor < 0) return -1
    var current = wordIndexAt(layout, time)
    return current !== anchor && layout.words[current].t0 > layout.words[anchor].t0 ? current : -1
  }

  function fitDistance(focus, margin, aspect) {
    return (Math.max(focus.height / 2, focus.width / (2 * Math.max(0.2, aspect))) * margin) / Math.tan((METAPHOR_FOV * Math.PI) / 360)
  }

  /**
   * 一个镜头分几档跳切时，time 这一刻跳到了第几档（0..steps）。跳的时刻取镜头里词开唱的时刻（卡在词上）；
   * 镜头里的词不够就按时间均分。
   */
  function stepAt(shot, layout, time, steps) {
    var onsets = Array.from(new Set(layout.words.map(function (word) { return word.t0 })))
      .filter(function (onset) { return onset > shot.start + 0.3 && onset < shot.end - 0.3 })
      .sort(function (a, b) { return a - b })
    var times = []
    if (onsets.length >= steps) {
      for (var index = 0; index < steps; index += 1) times.push(onsets[Math.floor((index * onsets.length) / steps)])
    } else {
      for (var step = 1; step <= steps; step += 1) times.push(shot.start + ((shot.end - shot.start) * step) / (steps + 1))
    }
    return times.filter(function (at) { return at <= time }).length
  }

  /** 极慢的漂：十几秒才晃一个来回。 */
  function wobble(time, phase) {
    return Math.sin(time * 0.23 + phase) * 0.6 + Math.sin(time * 0.37 + phase * 2.3) * 0.4
  }

  /** 全景里整句占画面的几分之一的倒数：字尽量大，四周只留一圈边。 */
  var WIDE_MARGIN = 1.1
  var PULLBACK_STEPS = 3
  var PUSHIN_STEPS = 3
  /** 大特写只框住一个字的一部分（比 1 小）。 */
  var MACRO_MARGIN = 0.8
  var CLOSE_MARGIN = 1.3
  /** 大特写换成特写跟词以后，斜度留几成（大特写斜 0.25～0.6，特写在 0.07 以内）。 */
  var MACRO_FOLLOW_ROLL = 0.12
  /** 冲镜的三档隔这么久跳一格。 */
  var PUSHIN_BEAT = 0.16

  /** 一个镜头按分镜在 time 这一刻的机位（还没管正在唱的字在不在画里）。 */
  function plannedPose(input) {
    var shot = input.shot
    var layout = input.layout
    var time = input.time
    var aspect = input.aspect
    var motion = input.motion
    var u = clamp01((time - shot.start) / Math.max(0.001, shot.end - shot.start))
    // 一个镜头从头到尾只推近（或拉开）百分之几，匀速
    var creep = 1 - 0.035 * motion * u
    var whole = rectFocus(layout.bounds)
    var focus = whole
    var distance
    var roll = shot.roll
    switch (shot.kind) {
      case 'wide':
        distance = fitDistance(whole, WIDE_MARGIN, aspect) * creep
        break
      case 'close':
        focus = wordFocus(layout, shot.start, shot.seed)
        distance = fitDistance(focus, CLOSE_MARGIN, aspect) * creep
        break
      case 'follow':
        focus = wordFocus(layout, time, shot.seed)
        distance = fitDistance(focus, 1.45, aspect)
        break
      case 'macro': {
        var following = macroFollowWord(layout, shot, time)
        if (following >= 0) {
          // 换成特写跟词：取景和特写一样，斜度收到特写的范围
          focus = rectFocus(layout.words[following])
          distance = fitDistance(focus, CLOSE_MARGIN, aspect) * creep
          roll *= MACRO_FOLLOW_ROLL
          break
        }
        focus = glyphFocus(layout, shot.start, shot.seed)
        distance = fitDistance(focus, MACRO_MARGIN, aspect) * creep
        roll += 0.03 * motion * (u - 0.5)
        break
      }
      case 'dutch':
        distance = fitDistance(whole, 1.1, aspect) * creep
        break
      case 'void':
        distance = fitDistance(whole, 1.85, aspect) * (2 - creep)
        break
      case 'pullback': {
        // 从正在唱的词上一格一格跳开，最后露出整句和周围的墨
        var near = wordFocus(layout, shot.start, shot.seed)
        var out = stepAt(shot, layout, time, PULLBACK_STEPS) / PULLBACK_STEPS
        focus = { x: lerp(near.x, whole.x, out), y: lerp(near.y, whole.y, out), width: whole.width, height: whole.height }
        distance = lerp(fitDistance(near, 1.15, aspect), fitDistance(whole, 1.4, aspect), out)
        break
      }
      case 'pushin': {
        // 冲镜：从很远处连跳三格，落到第一个词上
        var nearWord = wordFocus(layout, shot.start, shot.seed)
        var into = Math.min(PUSHIN_STEPS, Math.floor(Math.max(0, time - shot.start) / PUSHIN_BEAT)) / PUSHIN_STEPS
        focus = { x: lerp(whole.x, nearWord.x, into), y: lerp(whole.y, nearWord.y, into), width: nearWord.width, height: nearWord.height }
        distance = lerp(fitDistance(whole, 3.2, aspect), fitDistance(nearWord, 1.3, aspect), into) * creep
        break
      }
    }
    var visible = 2 * distance * Math.tan((METAPHOR_FOV * Math.PI) / 360)
    var phase = shot.seed * 40
    var drift = 0.008 * motion * visible
    return {
      x: focus.x - shot.offsetX * visible + wobble(time, phase) * drift,
      y: focus.y - shot.offsetY * visible + wobble(time, phase + 11) * drift,
      distance: distance,
      roll: roll + wobble(time, phase + 23) * 0.004 * motion,
      fov: METAPHOR_FOV
    }
  }

  /** 正在唱的字跑出这一圈（视口半宽半高的几成）就切；切过去把它摆进更里面的一圈，机位蠕动一阵也不会马上又出去。 */
  var KEEP_OUT = 0.97
  var KEEP_IN = 0.9
  /** 算出来要挪的比这还小（画面短边的几成）就不切：这么小的硬切看着像画面抖了一下，字也只差一点点。 */
  var MIN_SHIFT = 0.06
  /** 这几种镜头切过去时连同后面紧接着要唱、还装得下的词一起摆进画里，不然一个词一切。 */
  var LOOK_AHEAD = new Set(['close', 'pushin'])
  /** 没有唱的时长（逐句歌词的字、曲名卡）的字，开唱后这么久内仍算在唱。 */
  var MIN_SUNG = 0.3

  /** at 这一刻正在唱的那个（和 wordIndexAt 一样取最近开唱的）；已经唱完或还没开唱是 null。 */
  function sungUnitAt(units, at) {
    var found = null
    for (var index = 0; index < units.length; index += 1) {
      var unit = units[index]
      if (unit.t0 <= at && (!found || unit.t0 >= found.t0)) found = unit
    }
    return found && at < Math.max(found.t1, found.t0 + MIN_SUNG) ? found : null
  }

  /** 视口的半宽半高（乘上 inner），和 rect 在画面坐标（转过滚转）里的范围。 */
  function frame(pose, rect, aspect, inner) {
    var halfHeight = pose.distance * Math.tan((pose.fov * Math.PI) / 360)
    var half = [halfHeight * aspect * inner, halfHeight * inner]
    var cos = Math.cos(pose.roll)
    var sin = Math.sin(pose.roll)
    var low = [Infinity, Infinity]
    var high = [-Infinity, -Infinity]
    var xs = [rect.x0, rect.x1]
    var ys = [rect.y0, rect.y1]
    for (var xi = 0; xi < 2; xi += 1) {
      for (var yi = 0; yi < 2; yi += 1) {
        var dx = xs[xi] - pose.x
        var dy = ys[yi] - pose.y
        var along = [dx * cos + dy * sin, -dx * sin + dy * cos]
        for (var axis = 0; axis < 2; axis += 1) {
          low[axis] = Math.min(low[axis], along[axis])
          high[axis] = Math.max(high[axis], along[axis])
        }
      }
    }
    return { half: half, low: low, high: high }
  }

  /** rect 整个（不论摆在哪）装不装得进视口的 inner 那一圈。 */
  function fitsWithin(pose, rect, aspect, inner) {
    var framed = frame(pose, rect, aspect, inner)
    return framed.high[0] - framed.low[0] <= 2 * framed.half[0] && framed.high[1] - framed.low[1] <= 2 * framed.half[1]
  }

  /**
   * 切过去时要摆进画里的范围：正在唱的词，特写和冲镜再连同紧接着要唱（按开唱先后）、在这一段的机位里还装得下的几个词。
   * 只摆当前这个词的话它总落在画边上，下一个词一开唱就又出去。
   */
  function placeTarget(shot, order, unit, poses, aspect) {
    if (!LOOK_AHEAD.has(shot.kind)) return unit
    var target = unit
    for (var index = order.indexOf(unit) + 1; index < order.length; index += 1) {
      var next = order[index]
      var grown = {
        x0: Math.min(target.x0, next.x0), y0: Math.min(target.y0, next.y0),
        x1: Math.max(target.x1, next.x1), y1: Math.max(target.y1, next.y1)
      }
      if (!poses.every(function (pose) { return fitsWithin(pose, grown, aspect, KEEP_IN) })) break
      target = grown
    }
    return target
  }

  /**
   * 机位要挪多少（画面坐标，转过滚转的）才能把 unit 摆进视口的 inner 那一圈；本来就在里面是 0。
   * 比整个视口还大的一边（竖屏特写里的长词）只要求它的中心落在中间一半里。
   */
  function fitShift(pose, unit, aspect, inner, out) {
    var framed = frame(pose, unit, aspect, inner)
    var half = framed.half
    var low = framed.low
    var high = framed.high
    var shift = [0, 0]
    for (var axis = 0; axis < 2; axis += 1) {
      var size = high[axis] - low[axis]
      var full = half[axis] / inner
      if (size > 2 * full) {
        var room = half[axis] * 0.5
        var center = (low[axis] + high[axis]) / 2
        shift[axis] = center > room ? center - room : center < -room ? center + room : 0
      } else {
        // 装得下整个视口、装不下那一圈的：摆在正中
        var limit = Math.max(half[axis], size / 2)
        shift[axis] = high[axis] > limit ? high[axis] - limit : low[axis] < -limit ? low[axis] + limit : 0
      }
    }
    out.x = shift[0]
    out.y = shift[1]
    return out
  }

  /** 机位这一刻会变的时刻（升序，第一个是镜头开头）：词开唱、拉远跳档、冲镜落定。在这些时刻上检查正在唱的在不在画里。 */
  function checkpoints(shot, units) {
    var times = units.map(function (unit) { return unit.t0 })
    if (shot.kind === 'pullback') {
      // 词不够时拉远按时间均分着跳（词开唱的时刻已经在 units 里了）
      for (var step = 1; step <= PULLBACK_STEPS; step += 1) {
        times.push(shot.start + ((shot.end - shot.start) * step) / (PULLBACK_STEPS + 1))
      }
    }
    if (shot.kind === 'pushin') times.push(shot.start + PUSHIN_STEPS * PUSHIN_BEAT)
    var after = Array.from(new Set(times)).filter(function (at) { return at > shot.start }).sort(function (a, b) { return a - b })
    return [shot.start].concat(after)
  }

  /**
   * 一个镜头走到哪个检查点、当时偏了多少。偏移只在检查点上变，所以每帧只接着处理新跨过的检查点；
   * 换镜头、换画面比例或运镜幅度、时间退到已处理的检查点之前（拖进度）就从镜头开头重来，结果和每帧从头算一样。
   */
  var tracks = new WeakMap()

  function trackFor(input) {
    var shot = input.shot
    var layout = input.layout
    var time = input.time
    var aspect = input.aspect
    var motion = input.motion
    var track = tracks.get(layout)
    // 时间往回抖一点（没退过已处理的检查点）不用重来
    if (track && track.shot === shot && track.aspect === aspect && track.motion === motion
      && time >= (track.next > 0 ? track.times[track.next - 1] : shot.start)) return track
    var units = layout.words
    var anchor = shot.kind === 'macro' ? macroWord(layout, shot) : -1
    var fresh = {
      shot: shot, aspect: aspect, motion: motion, units: units, skip: anchor >= 0 ? units[anchor] : null,
      order: units.slice().sort(function (a, b) { return a.t0 - b.t0 }), times: checkpoints(shot, units), next: 0, still: null, shiftX: 0, shiftY: 0
    }
    tracks.set(layout, fresh)
    return fresh
  }

  function shiftPose(pose, shiftX, shiftY) {
    if (shiftX === 0 && shiftY === 0) return pose
    var cos = Math.cos(pose.roll)
    var sin = Math.sin(pose.roll)
    return Object.assign({}, pose, { x: pose.x + shiftX * cos - shiftY * sin, y: pose.y + shiftX * sin + shiftY * cos })
  }

  function outside(pose, unit, aspect, out) {
    fitShift(pose, unit, aspect, KEEP_OUT, out)
    return out.x !== 0 || out.y !== 0
  }

  var need = { x: 0, y: 0 }

  /** 处理一个检查点：分镜自己跳了就清掉偏移；正在唱的在这一刻或到下一个检查点（或它唱完）之前会出画，就切。 */
  function advance(track, input) {
    var shot = input.shot
    var aspect = input.aspect
    var at = track.times[track.next]
    track.next += 1
    var still = plannedPose(Object.assign({}, input, { time: at, motion: 0 }))
    var previous = track.still
    track.still = still
    // 拉远跳档、冲镜落定、跟字换词：这一刻本来就在切，偏移不带进新的构图
    if (previous && (still.x !== previous.x || still.y !== previous.y || still.distance !== previous.distance)) {
      track.shiftX = 0
      track.shiftY = 0
    }
    // 正在唱的是大特写对准的词就不守；这里不能把它从 units 里去掉，不然会挑到它前面那个（短的还算在唱）去守
    var unit = sungUnitAt(track.units, at)
    if (!unit || unit === track.skip) return
    var planned = plannedPose(Object.assign({}, input, { time: at }))
    // 两个检查点之间机位还在推近（短镜头推得快）：连那一段末尾一起看
    var nextTime = track.times[track.next]
    var until = Math.min(nextTime == null ? shot.end : nextTime, Math.max(unit.t1, unit.t0 + MIN_SUNG), shot.end) - 1e-3
    var later = until > at ? plannedPose(Object.assign({}, input, { time: until })) : planned
    if (!outside(shiftPose(planned, track.shiftX, track.shiftY), unit, aspect, need)
      && !outside(shiftPose(later, track.shiftX, track.shiftY), unit, aspect, need)) return
    // 出画了：照分镜的机位还在画里就切回去，不然挪到刚好摆进去（特写、冲镜连同后面装得下的词）；
    // 挪完到那一段末尾还会出去，就按末尾的机位只摆这个词
    fitShift(planned, placeTarget(shot, track.order, unit, [planned, later], aspect), aspect, KEEP_IN, need)
    if (outside(shiftPose(later, need.x, need.y), unit, aspect, { x: 0, y: 0 })) fitShift(later, unit, aspect, KEEP_IN, need)
    // 要挪的太小就不切（按画面短的那条边算：竖屏的窄边上一点点也可能就是出画）
    var visible = 2 * planned.distance * Math.tan((planned.fov * Math.PI) / 360) * Math.min(1, aspect)
    if (Math.hypot(need.x - track.shiftX, need.y - track.shiftY) < MIN_SHIFT * visible) return
    track.shiftX = need.x
    track.shiftY = need.y
  }

  /**
   * 一个镜头在 time 这一刻的机位：按分镜的机位，只在正在唱的词跑出画面时硬切过去——
   * 机位平移到刚好把它摆进画里，远近和滚转不动，之后一直这么偏着，直到下一个出画的再切，或者分镜自己跳档。
   * 只在开唱、跳档的时刻上判断，偏多少完全由时间决定，拖进度也一样。
   */
  function resolveMetaphorPose(input) {
    var pose = plannedPose(input)
    var shot = input.shot
    var layout = input.layout
    var time = input.time
    if (time < shot.start || (layout.words.length === 0 && layout.glyphs.length === 0)) return pose
    var track = trackFor(input)
    while (track.next < track.times.length && track.times[track.next] <= time) advance(track, input)
    return shiftPose(pose, track.shiftX, track.shiftY)
  }

  /** 静态模式：每句一个锁死的全景。 */
  function resolveMetaphorStillPose(layout, aspect) {
    var whole = rectFocus(layout.bounds)
    return { x: whole.x, y: whole.y, distance: fitDistance(whole, WIDE_MARGIN, aspect), roll: 0, fov: METAPHOR_FOV }
  }

  var FLOOD_IN = 0.7
  var FLOOD_OUT = 0.9

  /** 转场在 time 这一刻的量：进当前 cue 的那一半，和出到下一个 cue 的那一半。 */
  function resolveMetaphorTransitionFx(program, cueIndex, time, out) {
    out.flood = 0
    var cue = program.cues[cueIndex]
    var since = time - cue.start
    if (since >= 0 && cue.transition === 'flood' && since < FLOOD_OUT) out.flood = 1.15 * (1 - easeOutCubic(since / FLOOD_OUT))
    if (cueIndex + 1 < program.cues.length) {
      var next = program.cues[cueIndex + 1]
      var until = next.start - time
      if (next.transition === 'flood' && until < FLOOD_IN) out.flood = Math.max(out.flood, 1.15 * Math.pow(1 - until / FLOOD_IN, 2))
    }
    return out
  }

  /** 一句歌词的影子出现到几成（开唱前的预告）。 */
  function resolveMetaphorReveal(cue, time) {
    return clamp01((time - cue.start) / 0.5 + (cue.lineIndex < 0 ? 1 : 0))
  }

  /** 一句歌词化开到几成：只有唱完后还留着一段尾巴的才化，紧跟下一句的直接硬切。 */
  function resolveMetaphorMelt(cue, time) {
    if (cue.lineIndex < 0 || cue.end - cue.singEnd < METAPHOR_TAIL * 0.6) return 0
    var from = Math.max(cue.singEnd + 0.3, cue.end - 1.5)
    return clamp01((time - from) / Math.max(0.05, cue.end - from))
  }

  window.FoliaMetaphorCamera = {
    METAPHOR_FOV: METAPHOR_FOV,
    METAPHOR_EMPTY_STAGE: METAPHOR_EMPTY_STAGE,
    resolveMetaphorPose: resolveMetaphorPose,
    resolveMetaphorStillPose: resolveMetaphorStillPose,
    resolveMetaphorTransitionFx: resolveMetaphorTransitionFx,
    resolveMetaphorReveal: resolveMetaphorReveal,
    resolveMetaphorMelt: resolveMetaphorMelt
  }
})()
