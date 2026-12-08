// 隐喻（metaphor）融球与装饰图形模块：移植自 folia-major src/components/visualizer/metaphor/metaphorShapes.ts
// 隐喻的融球和装饰图形（纯函数）。三样东西，都按播放时间直接算位置，不积分，拖进度、暂停都对：
// 1. 一个 cue 一份规划：网点云、远处的大墨团和绕着它的小墨滴、贴着字的墨滴、压在字上的强调色融球、圆环、细线，都只极慢地漂。
// 2. 对撞：两颗墨球沿一条直线相向加速，撞上的一刻炸开一圈冲击环，碎片沿螺旋线甩出去、越走越慢越小，
//    身后留一串小点——气泡室里带电粒子在磁场中打转的轨迹。撞的时刻卡在词开唱上（间奏里隔几秒一次）。
// 3. 刚唱到的字放出一对粒子：朝相反的方向、各自往相反的一边打转。
// 写进一段实例数据（每个 10 个数：位置 2、半轴 2、转角 1、墨 / 网点 / 强调色三路的量 3、形状 1、形状自己的参数 1），交给着色器画进墨场。
// 线稿（metaphor-figures.js）也是这里的图形：细线（可以是虚线）、圆弧、波浪线，和融球一起写进同一段实例数据。
(function () {
  'use strict'

  var METAPHOR_SHAPE_STRIDE = 10
  var METAPHOR_SHAPE_CAPACITY = 1024
  /**
   * 留给每帧现算的那些（字放出的粒子、对撞、拍上的小环）的名额：一个 cue 的规划（版面、融球、线稿）最多写到容量减去它，
   * 不然规划占满了，最热闹的时候对撞和智能动感的小环反倒被丢掉。三次对撞同时在飞（碎片拉满约 86 个一次）、
   * 一句四十来个字刚唱完（每个字两颗）、两秒多的拍上小环，加起来不到这么多。
   */
  var METAPHOR_DYNAMIC_RESERVE = 384
  /** 一个 cue 的规划最多这么多个，剩下的留给对撞和字放出的粒子。 */
  var PLAN_LIMIT = 80

  var METAPHOR_SHAPE_BLOB = 0
  var METAPHOR_SHAPE_RING = 1
  var METAPHOR_SHAPE_BAR = 2
  /** 圆弧：sx 是那一格的半边长（弧画在 0.9 处），sy 是线宽的倍数，param 是半张角占 π 的多少（1 是整圆）。 */
  var METAPHOR_SHAPE_ARC = 3
  /** 波浪线：sx 是半长，sy 是那一格的半高，param 是半波的个数。 */
  var METAPHOR_SHAPE_WAVE = 4

  // 一个图形：shape 形状编号；x / y 位置；sx / sy 半轴（融球和圆环是半径，细线是半长与半宽）；
  // param 形状自己的参数（细线是分成几段虚线，0 是实线，圆弧和波浪线见上）；born 是 cue 开始后多久才出现；
  // rot 转角；ink / tone / accent 是三路的量；ampX / ampY / w1 / w2 / p1 / p2 是漂移（两个方向的幅度、角速度、相位）；
  // parent 是绕着 shapes 里的第几个转（-1 时 orbit 大于 0 就绕着自己的位置转）；orbit、orbitSpeed、steady 是轨道；
  // pulse 是跟音量鼓起多少。

  var TAU = Math.PI * 2
  /** 「流体」能调到的最大倍数（types.ts 的 METAPHOR_LIMITS.flow.max）：摆墨团时按它留白。 */
  var MAX_FLOW = 2

  /** 一个不漂、不鼓的图形（线稿用）。 */
  function staticMetaphorShape(shape, patch) {
    return Object.assign({
      shape: shape, x: 0, y: 0, sx: 1, sy: 1, param: 0, born: 0, rot: 0, ink: 0, tone: 0, accent: 0,
      ampX: 0, ampY: 0, w1: 0, w2: 0, p1: 0, p2: 0, parent: -1, orbit: 0, orbitSpeed: 0, steady: false, pulse: 0
    }, patch)
  }

  function make(rng, shape, patch) {
    return Object.assign({
      shape: shape, x: 0, y: 0, sx: 1, sy: 1, param: 0, born: 0, rot: 0, ink: 0, tone: 0, accent: 0,
      // 漂一个来回要四十秒到一百秒
      ampX: 0, ampY: 0, w1: 0.06 + rng() * 0.1, w2: 0.06 + rng() * 0.1, p1: rng() * TAU, p2: rng() * TAU,
      parent: -1, orbit: 0, orbitSpeed: 0, steady: false, pulse: 0
    }, patch)
  }

  function stageOf(bounds) {
    var halfW = (bounds.x1 - bounds.x0) / 2
    var halfH = (bounds.y1 - bounds.y0) / 2
    return { halfW: halfW, halfH: halfH, reach: Math.max(halfW, halfH, 2) }
  }

  /** 从中心朝随机方向走到字的包围盒外面 pad 这么远，再往外 0..far：落点离字至少 pad。 */
  function outsidePoint(stage, rng, pad, far) {
    var angle = rng() * TAU
    var cos = Math.cos(angle)
    var sin = Math.sin(angle)
    var edge = Math.min((stage.halfW + pad) / Math.max(0.001, Math.abs(cos)), (stage.halfH + pad) / Math.max(0.001, Math.abs(sin)))
    var radius = edge + rng() * far
    return { x: cos * radius, y: sin * radius }
  }

  /**
   * 一个 cue 的图形规划。墨团都摆在字的包围盒外面（墨压墨就看不见字了）；压在字上的只有强调色融球，
   * 显影时墨画在它上面，字照样读得出来。amount 是设置里「融球」的倍数，interlude 时更多、可以进到舞台中间。
   */
  function planMetaphorShapes(bounds, rng, amount, interlude) {
    var shapes = []
    var stage = stageOf(bounds)
    var halfW = stage.halfW
    var halfH = stage.halfH
    var reach = stage.reach
    var scale = amount * (interlude ? 1.5 : 1)
    var count = function (base) { return Math.round(base * scale + rng() * 0.6 * Math.min(1, scale)) }
    var span = function (min, max) { return min + rng() * (max - min) }
    var around = function (min, max) {
      var angle = rng() * TAU
      var radius = span(min, max)
      return { x: Math.cos(angle) * radius * (halfW / reach + 0.6), y: Math.sin(angle) * radius * (halfH / reach + 0.6) }
    }

    for (var index = count(4); index > 0; index -= 1) {
      var radius = span(0.5, 1.4) * reach
      shapes.push(make(rng, METAPHOR_SHAPE_BLOB, Object.assign(around(reach * 0.5, reach * 2.4), {
        sx: radius, sy: radius, tone: span(0.5, 1),
        ampX: span(0.3, 1.2), ampY: span(0.3, 1), pulse: 0.5
      })))
    }

    // 间奏时舞台里摆着线稿：墨团少一些、小一些，不把它们吞掉
    for (var index = interlude ? Math.min(2, count(1.2)) : count(3); index > 0; index -= 1) {
      var radius = (interlude ? span(0.1, 0.24) : span(0.25, 0.7)) * reach
      var ampX = span(0.2, 0.9)
      var ampY = span(0.2, 0.8)
      // 留白算上绕着它转的小墨滴（轨道最远 0.98 倍半径，自己阈值以上的那块 0.2 倍）、鼓起的那一成多和漂移（「流体」最大 2 倍）
      var place = interlude ? around(reach * 0.2, reach * 1.6) : outsidePoint(stage, rng, radius * 1.4 + 0.2 + Math.max(ampX, ampY) * MAX_FLOW, reach)
      var parent = shapes.length
      shapes.push(make(rng, METAPHOR_SHAPE_BLOB, Object.assign(place, { sx: radius, sy: radius, ink: 1, tone: 0.6, ampX: ampX, ampY: ampY, pulse: 1 })))
      for (var drop = 2 + Math.floor(rng() * 2); drop > 0; drop -= 1) {
        var small = radius * span(0.12, 0.3)
        shapes.push(make(rng, METAPHOR_SHAPE_BLOB, {
          sx: small, sy: small, ink: 1, parent: parent, orbit: radius * span(0.55, 0.85),
          orbitSpeed: (rng() < 0.5 ? -1 : 1) * span(0.08, 0.22), pulse: 0.4
        }))
      }
    }

    if (!interlude) {
      for (var index = count(4); index > 0; index -= 1) {
        var radius = span(0.18, 0.45)
        var side = Math.floor(rng() * 4)
        var along = span(-1, 1)
        var out = span(0.35, 0.9)
        shapes.push(make(rng, METAPHOR_SHAPE_BLOB, {
          x: side < 2 ? along * halfW : (side === 2 ? -1 : 1) * (halfW + out),
          y: side < 2 ? (side === 0 ? -1 : 1) * (halfH + out) : along * halfH,
          sx: radius, sy: radius, ink: 1, ampX: span(0.1, 0.45), ampY: span(0.1, 0.45), pulse: 0.8
        }))
      }
    }

    for (var index = count(1.6); index > 0; index -= 1) {
      // 盖住一两个字的大小，不把整句都吞掉（只有一两个字的短句，它也跟着小）
      var radius = span(0.9, 1.5) * Math.min(1.6, Math.max(0.45, Math.min(halfW, halfH) * 0.9))
      shapes.push(make(rng, METAPHOR_SHAPE_BLOB, {
        x: span(-0.9, 0.9) * halfW, y: span(-0.9, 0.9) * halfH, sx: radius, sy: radius, accent: 1, tone: 0.4,
        ampX: span(0.3, 0.9) * Math.min(1.5, halfW), ampY: span(0.2, 0.6) * Math.min(1.5, halfH), pulse: 1
      }))
    }

    for (var index = count(0.8); index > 0; index -= 1) {
      var radius = span(0.5, 1.5) * reach
      var accent = rng() < 0.35
      shapes.push(make(rng, METAPHOR_SHAPE_RING, Object.assign(around(0, reach * 2), {
        sx: radius, sy: radius,
        ink: accent ? 0 : 1, accent: accent ? 1 : 0, ampX: span(0, 0.4), ampY: span(0, 0.4)
      })))
    }

    return shapes.slice(0, PLAN_LIMIT)
  }

  /**
   * 几份规划拼成一份。小墨滴的 parent 是它在自己那份里的下标：拼在别的几份后面时要加上前面的长度，
   * 不然它绕着的是排在前面的别的图形（版面的网点、方格线），会转到字上去。
   */
  function joinMetaphorShapes() {
    var joined = []
    for (var groupIndex = 0; groupIndex < arguments.length; groupIndex += 1) {
      var group = arguments[groupIndex]
      var base = joined.length
      for (var index = 0; index < group.length; index += 1) {
        var shape = group[index]
        joined.push(shape.parent >= 0 && base > 0 ? Object.assign({}, shape, { parent: shape.parent + base }) : shape)
      }
    }
    return joined
  }

  /** 往实例数据里写一个图形，返回下一个写在第几个；满了就不写。 */
  function putMetaphorShape(out, count, shape, x, y, sx, sy, rot, ink, tone, accent, param) {
    if (param === undefined) param = 0
    if (count >= METAPHOR_SHAPE_CAPACITY) return count
    var at = count * METAPHOR_SHAPE_STRIDE
    out[at] = x
    out[at + 1] = y
    out[at + 2] = sx
    out[at + 3] = sy
    out[at + 4] = rot
    out[at + 5] = ink
    out[at + 6] = tone
    out[at + 7] = accent
    out[at + 8] = shape
    out[at + 9] = param
    return count + 1
  }

  /**
   * 把规划在 time 这一刻的样子写进实例数据，返回写了几个。audio 是 0..1 的音量，flow 是「流体」的倍数（漂移的幅度）。
   * 绕着大墨团转的小墨滴时远时近：近了和大墨团融在一起，远了又断开。since 是 cue 开始了多久：还没到 born 的图形不写。
   * 最多写 limit 个（默认留出 METAPHOR_DYNAMIC_RESERVE 给后面现算的那些）。
   */
  function writeMetaphorShapes(shapes, time, audio, flow, out, since, limit) {
    if (since === undefined) since = Number.POSITIVE_INFINITY
    if (limit === undefined) limit = METAPHOR_SHAPE_CAPACITY - METAPHOR_DYNAMIC_RESERVE
    var count = 0
    var xs = []
    var ys = []
    for (var shapeIndex = 0; shapeIndex < shapes.length; shapeIndex += 1) {
      var shape = shapes[shapeIndex]
      if (count >= limit) break
      var x = shape.x + shape.ampX * flow * Math.sin(time * shape.w1 + shape.p1)
      var y = shape.y + shape.ampY * flow * Math.cos(time * shape.w2 + shape.p2)
      if (shape.orbit > 0) {
        var angle = time * shape.orbitSpeed + shape.p1
        var radius = shape.steady ? shape.orbit : shape.orbit * (0.8 + 0.35 * Math.sin(time * 0.3 + shape.p2))
        x = (shape.parent >= 0 ? xs[shape.parent] : x) + Math.cos(angle) * radius
        y = (shape.parent >= 0 ? ys[shape.parent] : y) + Math.sin(angle) * radius
      }
      xs.push(x)
      ys.push(y)
      if (shape.born > since) continue
      var swell = 1 + shape.pulse * (0.06 * Math.sin(time * 0.4 + shape.p2) + 0.14 * audio)
      count = putMetaphorShape(out, count, shape.shape, x, y, shape.sx * swell, shape.sy * swell, shape.rot, shape.ink, shape.tone, shape.accent, shape.param)
    }
    return count
  }

  // 沿螺旋线甩出去的一颗碎片：dir 是出发的方向（弧度）；curl 是每走一个 unit 转多少弧度（正负是往哪边打转，小的碎片转得急）；
  // range 是最远走多远；size 大小；life 寿命。

  // 一次对撞：time 撞上的时刻（cue 里的时间）；x / y 位置；angle 两颗墨球来的那条直线的方向；
  // unit 这一次的尺度（墨球的大小、飞来的距离、碎片走多远都按它算）；fragments 碎片。

  /** 两颗墨球从出发到撞上用多久：开头几乎不动，越来越快。 */
  var METAPHOR_COLLISION_APPROACH = 2.6
  /** 撞完以后碎片最多还活多久。 */
  var METAPHOR_COLLISION_LIFE = 6.5
  var TRAIL_DOTS = 5
  var TRAIL_GAP = 0.3

  /**
   * 一个 cue 里的几次对撞：times 是撞上的时刻（调用方挑好的词开唱时刻，或间奏里隔几秒一个）。
   * 撞的地方在字的包围盒外面（interlude 时在舞台中间），碎片只有小点那么大，飞过字边上也不遮字。
   */
  function planMetaphorCollisions(bounds, rng, times, amount, interlude) {
    if (amount <= 0) return []
    var stage = stageOf(bounds)
    var span = function (min, max) { return min + rng() * (max - min) }
    return times.map(function (time) {
      var unit = Math.max(1, stage.reach * 0.32) * span(0.8, 1.2)
      var place = interlude
        ? { x: span(-0.5, 0.5) * stage.halfW, y: span(-0.5, 0.5) * stage.halfH }
        : outsidePoint(stage, rng, unit * 0.9, stage.reach * 0.5)
      var total = Math.max(3, Math.round(span(5, 9) * Math.min(1.5, amount)))
      var fragments = []
      for (var index = 0; index < total; index += 1) {
        var size = span(0.05, 0.15)
        fragments.push({
          dir: rng() * TAU,
          curl: (rng() < 0.5 ? -1 : 1) * span(0.5, 1.2) * (0.16 / (size + 0.04)),
          range: unit * span(1.2, 3.2),
          size: unit * size,
          life: span(3.5, METAPHOR_COLLISION_LIFE)
        })
      }
      return Object.assign({ time: time }, place, { angle: rng() * TAU, unit: unit, fragments: fragments })
    })
  }

  /** 接着 offset 把对撞在 time 这一刻的样子写进实例数据，返回写到第几个。 */
  function writeMetaphorCollisions(collisions, time, out, offset) {
    var count = offset
    for (var hitIndex = 0; hitIndex < collisions.length; hitIndex += 1) {
      var hit = collisions[hitIndex]
      var since = time - hit.time
      if (since < -METAPHOR_COLLISION_APPROACH || since >= METAPHOR_COLLISION_LIFE) continue
      var cos = Math.cos(hit.angle)
      var sin = Math.sin(hit.angle)
      if (since < 0) {
        // 相向加速：剩下的路程按 1 - u³ 缩短，身后拖三个越来越小的点
        for (var dot = 0; dot <= 3; dot += 1) {
          var u = 1 + since / METAPHOR_COLLISION_APPROACH - dot * 0.035
          if (u < 0) continue
          var left = hit.unit * 5 * (1 - u * u * u)
          var radius = hit.unit * (dot === 0 ? 0.22 : 0.13 - dot * 0.025)
          count = putMetaphorShape(out, count, METAPHOR_SHAPE_BLOB, hit.x + cos * left, hit.y + sin * left, radius, radius, 0, 1, 0.3, 0)
          count = putMetaphorShape(out, count, METAPHOR_SHAPE_BLOB, hit.x - cos * left, hit.y - sin * left, radius, radius, 0, 1, 0.3, 0)
        }
        continue
      }
      // 撞上的一下：一团墨炸开又缩回去，一圈冲击环慢慢扩出去（先是墨线，后来只剩网点）
      var burst = hit.unit * 0.95 * Math.exp(-since * 1.6)
      if (burst > hit.unit * 0.04) count = putMetaphorShape(out, count, METAPHOR_SHAPE_BLOB, hit.x, hit.y, burst, burst, 0, 1, 0.8, 0)
      if (since < 4) {
        var ring = hit.unit * (0.35 + 2.6 * (1 - Math.exp(-since * 0.55)))
        count = putMetaphorShape(out, count, METAPHOR_SHAPE_RING, hit.x, hit.y, ring, ring, 0, since < 2.2 ? 1 : 0, 1, 0)
      }
      for (var fragmentIndex = 0; fragmentIndex < hit.fragments.length; fragmentIndex += 1) {
        var fragment = hit.fragments[fragmentIndex]
        for (var dot = 0; dot <= TRAIL_DOTS; dot += 1) {
          var age = since - dot * TRAIL_GAP
          if (age < 0 || age >= fragment.life) continue
          // 越走越慢；转过的角度跟走过的路成正比，所以轨迹是往里卷的螺旋
          var travelled = fragment.range * (1 - Math.exp(-age * 0.6))
          var angle = fragment.dir + (fragment.curl * travelled) / hit.unit
          var fade = 1 - age / fragment.life
          var radius = fragment.size * fade * (dot === 0 ? 1 : 0.6 - dot * 0.07)
          count = putMetaphorShape(out, count, METAPHOR_SHAPE_BLOB, hit.x + Math.cos(angle) * travelled, hit.y + Math.sin(angle) * travelled, radius, radius, 0, 1, 0.25, 0)
        }
      }
    }
    return count
  }

  var PAIR_LIFE = 3.6

  /**
   * 刚唱到的字放出一对粒子：朝相反的方向出发、各往相反的一边打转，越走越慢越小。
   * 接着 offset 写进实例数据，返回写到第几个。glyphs 的每一项是 { x, y, size, t0, seed, accent }（与 metaphorLayout 的 MetaphorGlyph 一致的字段）。
   */
  function writeMetaphorPairs(glyphs, time, out, offset) {
    var count = offset
    for (var glyphIndex = 0; glyphIndex < glyphs.length; glyphIndex += 1) {
      var glyph = glyphs[glyphIndex]
      var age = time - glyph.t0
      if (age < 0 || age >= PAIR_LIFE) continue
      var life = age / PAIR_LIFE
      var travelled = glyph.size * (0.4 + 1.5 * (1 - Math.exp(-age * 0.7)))
      var radius = glyph.size * (0.07 + glyph.seed * 0.05) * (1 - life * life)
      var curl = 0.9 + glyph.seed * 1.4
      var ink = glyph.accent ? 0 : 1
      var accent = glyph.accent ? 1 : 0
      var sides = [1, -1]
      for (var sideIndex = 0; sideIndex < sides.length; sideIndex += 1) {
        var side = sides[sideIndex]
        var angle = glyph.seed * TAU + (side > 0 ? 0 : Math.PI) + (side * curl * travelled) / glyph.size
        count = putMetaphorShape(out, count, METAPHOR_SHAPE_BLOB, glyph.x + Math.cos(angle) * travelled, glyph.y + Math.sin(angle) * travelled, radius, radius, 0, ink, 0.3, accent)
      }
    }
    return count
  }

  window.FoliaMetaphorShapes = {
    METAPHOR_SHAPE_STRIDE: METAPHOR_SHAPE_STRIDE,
    METAPHOR_SHAPE_CAPACITY: METAPHOR_SHAPE_CAPACITY,
    METAPHOR_DYNAMIC_RESERVE: METAPHOR_DYNAMIC_RESERVE,
    METAPHOR_SHAPE_BLOB: METAPHOR_SHAPE_BLOB,
    METAPHOR_SHAPE_RING: METAPHOR_SHAPE_RING,
    METAPHOR_SHAPE_BAR: METAPHOR_SHAPE_BAR,
    METAPHOR_SHAPE_ARC: METAPHOR_SHAPE_ARC,
    METAPHOR_SHAPE_WAVE: METAPHOR_SHAPE_WAVE,
    staticMetaphorShape: staticMetaphorShape,
    planMetaphorShapes: planMetaphorShapes,
    joinMetaphorShapes: joinMetaphorShapes,
    putMetaphorShape: putMetaphorShape,
    writeMetaphorShapes: writeMetaphorShapes,
    planMetaphorCollisions: planMetaphorCollisions,
    writeMetaphorCollisions: writeMetaphorCollisions,
    writeMetaphorPairs: writeMetaphorPairs,
    METAPHOR_COLLISION_APPROACH: METAPHOR_COLLISION_APPROACH,
    METAPHOR_COLLISION_LIFE: METAPHOR_COLLISION_LIFE
  }
})()
