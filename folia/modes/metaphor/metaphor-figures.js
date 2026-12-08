// 隐喻（metaphor）线稿模块：移植自 folia-major src/components/visualizer/metaphor/metaphorFigures.ts
// 隐喻的线稿（纯函数）：用细线、弧、波浪线、点和注记小字画出来的图，像论文和演算纸上的插图。两类：
// 1. 图（planMetaphorFigures）：行星轨道、星图、晶格、晶胞、分子、对撞机探测器的截面、费曼图、路径积分、演算草稿，
//    和十张高能物理的草稿图——电磁簇射、衰变链、气泡室照片、不变质量谱、企鹅图、箱图、加速器环、希格斯势、跑动耦合常数、切伦科夫光锥。
//    一个 cue 挑几张，摆在字的包围盒外面的四边（间奏时在舞台里排开），一笔一笔隔 0.2 秒冒出来，冒出来以后不动（轨道上的行星除外）。
//    另外有一张大的垫在字后面：只进半调（网点画出来的粗线），不是墨，不碍着读字——全景里字占满画面时，看得见的主要是它。
// 2. 版面（planMetaphorBackdrop）：字后面的一层网点（色带、方格纸、同心弧、点阵），和贴着字块的规线、裁切标记、
//    行号与时间码——版面设计里的那些零件。
// 注记是公式和标签，用另一种字体（metaphor-glyphs.js 的注记字体）画成细的墨字；这里只管放在哪，字宽由外面量。
// 依赖：window.FoliaMetaphorShapes（注册顺序保证 shapes 在 figures 之前）。
(function () {
  'use strict'

  var Shapes = window.FoliaMetaphorShapes
  var METAPHOR_SHAPE_ARC = Shapes.METAPHOR_SHAPE_ARC
  var METAPHOR_SHAPE_BAR = Shapes.METAPHOR_SHAPE_BAR
  var METAPHOR_SHAPE_BLOB = Shapes.METAPHOR_SHAPE_BLOB
  var METAPHOR_SHAPE_WAVE = Shapes.METAPHOR_SHAPE_WAVE
  var staticMetaphorShape = Shapes.staticMetaphorShape

  // 注记：text 文字；x / y 锚点（align 是 0 时是左端，0.5 是中点，1 是右端；竖直方向是字的中线）；
  // size 字高（em 的倍数）；rot 转角；align 见上；born 是 cue 开始后多久冒出来。
  // 注记排成的一个字：char、x、y、size、rot、born。

  var METAPHOR_FIGURE_KINDS = [
    'orbit', 'starmap', 'lattice', 'cell', 'molecule', 'detector', 'feynman', 'paths', 'draft',
    // 高能物理的草稿图
    'shower', 'decay', 'bubble', 'spectrum', 'penguin', 'box', 'collider', 'potential', 'running', 'cherenkov'
  ]

  /** 一张图、一层版面各自最多这么多个图形。 */
  var FIGURE_LIMIT = 240
  var BACKDROP_LIMIT = 48

  var TAU = Math.PI * 2
  /** 线的半宽（世界单位）。 */
  var STROKE = 0.016
  /** 融球阈值以上的那块是它半轴的多少（metaphorShaders.ts 的融球：k³ × 1.45 过 0.5）。 */
  var BLOB_CORE = 0.55
  /** 弧画在它那一格的多少处（metaphorShaders.ts 的 ARC_AT）。 */
  var ARC_AT = 0.9
  /** 波浪线的振幅是它那一格半高的多少（metaphorShaders.ts 的 WAVE_AMP）。 */
  var WAVE_AMP = 0.75

  /** 一支笔：在一张图自己的坐标里画（图大约占半径 1），落到世界里时平移、缩放、转一个角度。 */
  class Pen {
    constructor(cx, cy, scale, rot, delay, mix, heavy) {
      this.shapes = []
      this.notes = []
      this.cx = cx
      this.cy = cy
      this.scale = scale
      this.rot = rot
      this.delay = delay
      this.mix = mix === undefined ? { ink: 1, tone: 0, accent: 0 } : mix
      /** 线宽的倍数。 */
      this.heavy = heavy === undefined ? 1 : heavy
      this.cos = Math.cos(rot)
      this.sin = Math.sin(rot)
      this.stroke = 0
    }

    at(x, y) {
      return [this.cx + (x * this.cos - y * this.sin) * this.scale, this.cy + (x * this.sin + y * this.cos) * this.scale]
    }

    /** 三笔一组，一组比上一组晚 0.2 秒。 */
    born() {
      var born = this.delay + Math.floor(this.stroke / 3) * 0.2
      this.stroke += 1
      return born
    }

    line(x0, y0, x1, y1, dashes, weight) {
      if (dashes === undefined) dashes = 0
      if (weight === undefined) weight = 1
      var a = this.at(x0, y0)
      var b = this.at(x1, y1)
      var ax = a[0]
      var ay = a[1]
      var bx = b[0]
      var by = b[1]
      this.shapes.push(staticMetaphorShape(METAPHOR_SHAPE_BAR, Object.assign({
        x: (ax + bx) / 2, y: (ay + by) / 2, sx: Math.hypot(bx - ax, by - ay) / 2, sy: STROKE * weight * this.heavy,
        rot: Math.atan2(by - ay, bx - ax), param: dashes, born: this.born()
      }, this.mix)))
    }

    /** 两点之间的波浪线：halfWaves 个半波（两头都落在点上），amp 是振幅。 */
    wave(x0, y0, x1, y1, halfWaves, amp) {
      var a = this.at(x0, y0)
      var b = this.at(x1, y1)
      var ax = a[0]
      var ay = a[1]
      var bx = b[0]
      var by = b[1]
      this.shapes.push(staticMetaphorShape(METAPHOR_SHAPE_WAVE, Object.assign({
        x: (ax + bx) / 2, y: (ay + by) / 2, sx: Math.hypot(bx - ax, by - ay) / 2, sy: (amp * this.scale) / WAVE_AMP + STROKE * 3,
        rot: Math.atan2(by - ay, bx - ax), param: halfWaves, born: this.born()
      }, this.mix, { tone: this.mix.tone + (this.heavy > 1 ? 0.2 : 0) })))
    }

    /** 圆弧：圆心、半径、弧的中点方向和半张角（默认整圆）。 */
    arc(x, y, radius, mid, half, weight) {
      if (mid === undefined) mid = 0
      if (half === undefined) half = Math.PI
      if (weight === undefined) weight = 1
      var c = this.at(x, y)
      var cx = c[0]
      var cy = c[1]
      var size = (radius * this.scale) / ARC_AT
      this.shapes.push(staticMetaphorShape(METAPHOR_SHAPE_ARC, Object.assign({
        x: cx, y: cy, sx: size, sy: weight * this.heavy, rot: mid + this.rot, param: Math.min(1, half / Math.PI), born: this.born()
      }, this.mix)))
    }

    dot(x, y, radius) {
      var c = this.at(x, y)
      var cx = c[0]
      var cy = c[1]
      var size = (radius * this.scale) / BLOB_CORE
      this.shapes.push(staticMetaphorShape(METAPHOR_SHAPE_BLOB, Object.assign({ x: cx, y: cy, sx: size, sy: size, born: this.born() }, this.mix)))
    }

    /** 绕着一个点匀速转的点（行星）。 */
    orbiter(x, y, orbit, radius, speed, phase) {
      var c = this.at(x, y)
      var cx = c[0]
      var cy = c[1]
      var size = (radius * this.scale) / BLOB_CORE
      this.shapes.push(staticMetaphorShape(METAPHOR_SHAPE_BLOB, Object.assign({
        x: cx, y: cy, sx: size, sy: size, orbit: orbit * this.scale, orbitSpeed: speed, p1: phase, steady: true, born: this.born()
      }, this.mix)))
    }

    /** 带箭头的线：箭头在线上 at 处，朝终点。 */
    arrow(x0, y0, x1, y1, at) {
      if (at === undefined) at = 0.55
      this.line(x0, y0, x1, y1)
      var angle = Math.atan2(y1 - y0, x1 - x0)
      var hx = x0 + (x1 - x0) * at
      var hy = y0 + (y1 - y0) * at
      var sides = [0.45, -0.45]
      for (var index = 0; index < sides.length; index += 1) {
        var side = sides[index]
        this.line(hx, hy, hx - Math.cos(angle + side) * 0.11, hy - Math.sin(angle + side) * 0.11)
      }
    }

    note(text, x, y, size, align, rot) {
      if (align === undefined) align = 0
      if (rot === undefined) rot = 0
      var a = this.at(x, y)
      var ax = a[0]
      var ay = a[1]
      this.notes.push({ text: text, x: ax, y: ay, size: size * this.scale, rot: rot + this.rot, align: align, born: this.born() })
    }
  }

  function span(rng, min, max) { return min + rng() * (max - min) }
  function choose(rng, items) { return items[Math.min(items.length - 1, Math.floor(rng() * items.length))] }
  function shuffle(rng, items) {
    var list = items.slice()
    for (var index = list.length - 1; index > 0; index -= 1) {
      var other = Math.floor(rng() * (index + 1))
      var swap = list[index]
      list[index] = list[other]
      list[other] = swap
    }
    return list
  }

  /** 行星轨道：太阳、几圈轨道和轨道上慢慢走的行星（外圈走得慢），一条量半长轴的虚线。 */
  function drawOrbit(pen, rng) {
    var rings = 3 + Math.floor(rng() * 2)
    pen.dot(0, 0, 0.085)
    for (var index = 0; index < rings; index += 1) {
      var radius = 0.3 + (index * 0.7) / (rings - 1)
      pen.arc(0, 0, radius)
      pen.orbiter(0, 0, radius, span(rng, 0.03, 0.055), ((rng() < 0.85 ? 1 : -1) * 0.1) / radius ** 1.5, rng() * TAU)
    }
    var angle = span(rng, 0.2, 1.2)
    pen.line(0, 0, Math.cos(angle), Math.sin(angle), 9)
    pen.arc(0, 0, 0.16, angle / 2, angle / 2)
    pen.note(choose(rng, ['T² ∝ a³', 'a = 1.52 AU', 'e = 0.0167', 'v² = GM/r']), Math.cos(angle) * 1.08, Math.sin(angle) * 1.08, 0.15)
    // 一段彗星的远轨道
    pen.arc(span(rng, -0.4, 0.4), span(rng, 0.9, 1.3), 1.5, -Math.PI / 2, 0.55)
  }

  /** 星图：几颗星连成的星座，一颗圈起来标了名，一颗打了十字，一段带刻度的赤经弧。 */
  function drawStarmap(pen, rng) {
    var stars = []
    for (var tries = 0; stars.length < 7 && tries < 60; tries += 1) {
      var angle = rng() * TAU
      var radius = Math.sqrt(rng()) * 0.85
      var x = Math.cos(angle) * radius
      var y = Math.sin(angle) * radius
      var clear = true
      for (var other = 0; other < stars.length; other += 1) {
        if (Math.hypot(stars[other][0] - x, stars[other][1] - y) <= 0.32) {
          clear = false
          break
        }
      }
      if (clear) stars.push([x, y])
    }
    stars.sort(function (a, b) { return a[0] - b[0] })
    stars.forEach(function (star, index) {
      var x = star[0]
      var y = star[1]
      pen.dot(x, y, span(rng, 0.03, 0.07))
      if (index > 0) pen.line(stars[index - 1][0], stars[index - 1][1], x, y)
    })
    var named = stars.length > 1 ? stars[1] : stars[0]
    var crossed = stars.length > 0 ? stars[stars.length - 1] : stars[0]
    pen.arc(named[0], named[1], 0.14)
    pen.note(choose(rng, ['α', 'β', 'γ', 'δ']), named[0] + 0.18, named[1] + 0.14, 0.17)
    var arms = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    for (var arm = 0; arm < arms.length; arm += 1) {
      var dx = arms[arm][0]
      var dy = arms[arm][1]
      pen.line(crossed[0] + dx * 0.1, crossed[1] + dy * 0.1, crossed[0] + dx * 0.24, crossed[1] + dy * 0.24)
    }
    var mid = span(rng, 0.9, 2.2)
    pen.arc(0, 0, 1.08, mid, 0.5)
    for (var tick = -2; tick <= 2; tick += 1) {
      var tickAngle = mid + tick * 0.22
      pen.line(Math.cos(tickAngle) * 1.08, Math.sin(tickAngle) * 1.08, Math.cos(tickAngle) * 1.16, Math.sin(tickAngle) * 1.16)
    }
    pen.note(choose(rng, ['δ −05° 23′', 'RA 05h 35m', 'z = 0.0073', 'd = 4.2 ly']), -0.95, -1.05, 0.14)
  }

  /** 晶格：斜的二维点阵和键，一个描粗的原胞，两条基矢的名字，布拉格条件。 */
  function drawLattice(pen, rng) {
    var gamma = choose(rng, [Math.PI / 3, Math.PI / 2, 1.3])
    var pitch = 0.46
    var bx = Math.cos(gamma) * pitch
    var by = Math.sin(gamma) * pitch
    var at = function (column, row) { return [(column - 1.5) * pitch + (row - 1) * bx, (row - 1) * by] }
    for (var row = 0; row < 3; row += 1) {
      for (var column = 0; column < 4; column += 1) {
        var point = at(column, row)
        var x = point[0]
        var y = point[1]
        if (column < 3) {
          var nextColumn = at(column + 1, row)
          pen.line(x, y, nextColumn[0], nextColumn[1])
        }
        if (row < 2) {
          var nextRow = at(column, row + 1)
          pen.line(x, y, nextRow[0], nextRow[1])
        }
        pen.dot(x, y, 0.045)
      }
    }
    var origin = at(1, 0)
    var ox = origin[0]
    var oy = origin[1]
    var alongA = at(2, 0)
    pen.line(ox, oy, alongA[0], alongA[1], 0, 2.2)
    var alongB = at(1, 1)
    pen.line(ox, oy, alongB[0], alongB[1], 0, 2.2)
    pen.note('a', ox + pitch / 2, oy - 0.14, 0.16, 0.5)
    pen.note('b', ox + bx / 2 - 0.14, oy + by / 2, 0.16, 0.5)
    // 原胞里的第二种原子：空心圆
    for (var column = 0; column < 3; column += 1) {
      var cellPoint = at(column, 1)
      pen.arc(cellPoint[0] + (pitch + bx) / 2, cellPoint[1] + by / 2, 0.05)
    }
    pen.note(choose(rng, ['nλ = 2d sinθ', 'a = 5.43 Å', '(1 1 1)', 'G · R = 2πn']), -0.9, -0.82, 0.15)
  }

  /** 晶胞：斜着看的立方体（后面的棱是虚线），角上的原子，面心或体心。 */
  function drawCell(pen, rng) {
    var half = 0.52
    var front = [[-half - 0.2, -half - 0.14], [half - 0.2, -half - 0.14], [half - 0.2, half - 0.14], [-half - 0.2, half - 0.14]]
    var back = front.map(function (point) { return [point[0] + 0.44, point[1] + 0.32] })
    for (var index = 0; index < 4; index += 1) {
      var next = (index + 1) % 4
      pen.line(front[index][0], front[index][1], front[next][0], front[next][1])
      pen.line(back[index][0], back[index][1], back[next][0], back[next][1], index === 0 || index === 3 ? 7 : 0)
      pen.line(front[index][0], front[index][1], back[index][0], back[index][1], index === 0 ? 5 : 0)
      pen.dot(front[index][0], front[index][1], 0.055)
      pen.dot(back[index][0], back[index][1], 0.045)
    }
    var faceCentred = rng() < 0.5
    if (faceCentred) {
      var faces = [front, back]
      for (var faceIndex = 0; faceIndex < faces.length; faceIndex += 1) {
        var face = faces[faceIndex]
        pen.arc((face[0][0] + face[2][0]) / 2, (face[0][1] + face[2][1]) / 2, 0.06)
      }
      var corners = [0, 1, 2, 3]
      for (var cornerIndex = 0; cornerIndex < corners.length; cornerIndex += 1) {
        var corner = corners[cornerIndex]
        var nextCorner = (corner + 1) % 4
        pen.arc((front[corner][0] + back[nextCorner][0]) / 2, (front[corner][1] + back[nextCorner][1]) / 2, 0.05)
      }
    } else {
      pen.dot(0.02, 0.02, 0.075)
      pen.line(front[0][0], front[0][1], back[2][0], back[2][1], 9)
    }
    pen.note(faceCentred ? 'fcc' : 'bcc', -half - 0.2, half + 0.38, 0.18)
    pen.note(choose(rng, ['a = 3.61 Å', 'a = 2.87 Å', '[1 0 0]', 'Z = 4']), -half - 0.2, -half - 0.36, 0.14)
  }

  /** 分子：苯环的骨架式（带取代基），或者球棍式的小分子（标着键角）。 */
  function drawMolecule(pen, rng) {
    if (rng() < 0.55) {
      var vertex = function (index, radius) { return [Math.cos(Math.PI / 6 + (index * Math.PI) / 3) * radius, Math.sin(Math.PI / 6 + (index * Math.PI) / 3) * radius] }
      for (var index = 0; index < 6; index += 1) {
        var first = vertex(index, 0.5)
        var second = vertex(index + 1, 0.5)
        pen.line(first[0], first[1], second[0], second[1])
        if (index % 2 === 0) {
          var innerA = vertex(index, 0.39)
          var innerB = vertex(index + 1, 0.39)
          var ax = innerA[0]
          var ay = innerA[1]
          var bx = innerB[0]
          var by = innerB[1]
          pen.line(ax + (bx - ax) * 0.12, ay + (by - ay) * 0.12, bx + (ax - bx) * 0.12, by + (ay - by) * 0.12)
        }
      }
      var groups = shuffle(rng, ['OH', 'NH₂', 'CH₃', 'Cl', 'COOH'])
      var indices = shuffle(rng, [0, 1, 2, 3, 4, 5])
      indices.slice(0, 1 + Math.floor(rng() * 2)).forEach(function (index, order) {
        var at = vertex(index, 0.5)
        var out = vertex(index, 0.86)
        pen.line(at[0], at[1], out[0], out[1])
        var tip = vertex(index, 1.02)
        pen.note(groups[order], tip[0], tip[1], 0.16, 0.5)
      })
      pen.note(choose(rng, ['C₆H₆', 'sp²', 'π', '1.39 Å']), 0, -1.05, 0.15, 0.5)
      return
    }
    var choice = choose(rng, [[2, 104.5, 'H₂O'], [3, 120, 'BF₃'], [4, 109.5, 'CH₄'], [2, 180, 'CO₂']])
    var arms = choice[0]
    var angle = choice[1]
    var formula = choice[2]
    var spread = arms === 2 ? (angle * Math.PI) / 180 : TAU / arms
    var start = Math.PI / 2 - (arms === 2 ? spread / 2 : 0)
    pen.dot(0, 0, 0.13)
    for (var index = 0; index < arms; index += 1) {
      var direction = start + index * spread
      pen.line(Math.cos(direction) * 0.14, Math.sin(direction) * 0.14, Math.cos(direction) * 0.62, Math.sin(direction) * 0.62, 0, 1.6)
      pen.dot(Math.cos(direction) * 0.7, Math.sin(direction) * 0.7, 0.08)
    }
    if (angle < 180) {
      pen.arc(0, 0, 0.3, start + spread / 2, spread / 2)
      pen.note(`${angle}°`, Math.cos(start + spread / 2) * 0.42, Math.sin(start + spread / 2) * 0.42, 0.13, 0.5)
    }
    pen.note(formula, 0, -0.95, 0.18, 0.5)
  }

  /** 探测器的截面：几层探测器，从对撞点出来、在磁场里弯的径迹，外面一圈量能器的能量柱。 */
  function drawDetector(pen, rng) {
    pen.arc(0, 0, 0.32)
    pen.arc(0, 0, 0.62)
    pen.arc(0, 0, 1, 0, Math.PI, 1.6)
    pen.dot(0, 0, 0.035)
    for (var track = 5 + Math.floor(rng() * 4); track > 0; track -= 1) {
      var bend = span(rng, 0.55, 2.4)
      var direction = rng() * TAU
      var side = rng() < 0.5 ? 1 : -1
      var reach = rng() < 0.3 ? 0.62 : 1
      var centre = direction + (side * Math.PI) / 2
      var half = Math.asin(Math.min(1, reach / (2 * bend)))
      pen.arc(Math.cos(centre) * bend, Math.sin(centre) * bend, bend, centre + Math.PI + side * half, half)
    }
    var jets = [rng() * TAU, rng() * TAU]
    for (var tower = 7 + Math.floor(rng() * 4); tower > 0; tower -= 1) {
      var angle = choose(rng, jets) + span(rng, -0.35, 0.35)
      var height = span(rng, 0.05, 0.3)
      pen.line(Math.cos(angle) * 1.04, Math.sin(angle) * 1.04, Math.cos(angle) * (1.04 + height), Math.sin(angle) * (1.04 + height), 0, 2.4)
    }
    pen.note(choose(rng, ['√s = 13 TeV', 'pT > 20 GeV', '|η| < 2.5', 'B = 3.8 T']), -1, -1.3, 0.14)
  }

  /** 费曼图：s 道湮灭、t 道交换，或者传播子上的一个圈。 */
  function drawFeynman(pen, rng) {
    var variant = Math.floor(rng() * 3)
    if (variant === 0) {
      var pair = choose(rng, [['e⁻', 'e⁺', 'γ', 'μ⁻', 'μ⁺'], ['u', 'd', 'W', 'e', 'ν'], ['q', 'q', 'g', 't', 't']])
      var inA = pair[0]
      var inB = pair[1]
      var boson = pair[2]
      var outA = pair[3]
      var outB = pair[4]
      pen.arrow(-1, 0.6, -0.35, 0)
      pen.arrow(-0.35, 0, -1, -0.6)
      pen.wave(-0.35, 0, 0.35, 0, 7, 0.07)
      pen.arrow(0.35, 0, 1, 0.6)
      pen.arrow(1, -0.6, 0.35, 0)
      pen.dot(-0.35, 0, 0.04)
      pen.dot(0.35, 0, 0.04)
      pen.note(inA, -1.02, 0.78, 0.17, 0.5)
      pen.note(inB, -1.02, -0.78, 0.17, 0.5)
      pen.note(boson, 0, 0.22, 0.17, 0.5)
      pen.note(outA, 1.02, 0.78, 0.17, 0.5)
      pen.note(outB, 1.02, -0.78, 0.17, 0.5)
    } else if (variant === 1) {
      var lines = [0.45, -0.45]
      for (var lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        var y = lines[lineIndex]
        pen.arrow(-1, y, 0, y)
        pen.arrow(0, y, 1, y)
        pen.dot(0, y, 0.04)
      }
      pen.wave(0, 0.45, 0, -0.45, 9, 0.07)
      pen.note('e⁻', -1.02, 0.64, 0.17, 0.5)
      pen.note('p', -1.02, -0.66, 0.17, 0.5)
      pen.note('γ', 0.2, 0, 0.17, 0.5)
      pen.note('−ie γμ', 0.2, 0.68, 0.13)
    } else {
      pen.wave(-1, 0, -0.4, 0, 7, 0.07)
      pen.arc(0, 0, 0.4)
      pen.wave(0.4, 0, 1, 0, 7, 0.07)
      pen.dot(-0.4, 0, 0.04)
      pen.dot(0.4, 0, 0.04)
      pen.line(0, 0.4, -0.1, 0.46)
      pen.line(0, 0.4, -0.1, 0.34)
      pen.line(0, -0.4, 0.1, -0.34)
      pen.line(0, -0.4, 0.1, -0.46)
      pen.note('γ', -0.72, 0.2, 0.17, 0.5)
      pen.note('k', 0, 0.6, 0.15, 0.5)
      pen.note('O(α²)', 0.5, -0.66, 0.14)
    }
    pen.line(-0.9, -1, 0.9, -1, 0, 0.8)
    pen.line(0.9, -1, 0.8, -0.95, 0, 0.8)
    pen.line(0.9, -1, 0.8, -1.05, 0, 0.8)
    pen.note('t', 1, -1, 0.14)
  }

  /** 路径积分：两点之间所有可能的路径——一条直的经典路径和一族越绕越远的。 */
  function drawPaths(pen, rng) {
    pen.dot(-0.9, 0, 0.06)
    pen.dot(0.9, 0, 0.06)
    pen.line(-0.9, 0, 0.9, 0, 0, 1.5)
    for (var halfWaves = 1; halfWaves <= 6; halfWaves += 1) pen.wave(-0.9, 0, 0.9, 0, halfWaves, span(rng, 0.12, 0.6) / Math.sqrt(halfWaves))
    pen.note('A', -1.08, 0, 0.17, 0.5)
    pen.note('B', 1.08, 0, 0.17, 0.5)
    pen.note(choose(rng, ['Z = ∫Dφ exp(iS/ħ)', 'δS = 0', 'S = ∫ L dt', '⟨B|A⟩ = Σ exp(iS/ħ)']), -0.9, -0.85, 0.15)
  }

  var FORMULAS = [
    'E² = p²c² + m²c⁴', 'S = ∫ L d⁴x', '∇·E = ρ/ε₀', 'Δx Δp ≥ ħ/2', 'r = 2GM/c²', '1/(p² − m² + iε)', '∫ d⁴k/(2π)⁴', 'α ≈ 1/137',
    'Σ 1/n² = π²/6', 'H ψ = E ψ', '∂μ Fμν = Jν', 'T = 2.725 K', 'F = G m₁m₂/r²', 'dS ≥ 0', 'β = −11 + 2n/3'
  ]

  /** 演算草稿：几行公式，一行划掉、一行底下划线、一行框起来；旁边一张小图，共振峰上落着数据点。 */
  function drawDraft(pen, rng) {
    var lines = shuffle(rng, FORMULAS).slice(0, 4)
    var struck = Math.floor(rng() * 2)
    var boxed = 3
    lines.forEach(function (text, row) {
      var y = 0.85 - row * 0.3
      var width = Array.from(text).length * 0.085
      pen.note(text, -1, y, 0.16)
      if (row === struck) pen.line(-1.04, y - 0.03, -1 + width + 0.04, y + 0.04)
      if (row === 2) pen.line(-1, y - 0.12, -1 + width, y - 0.12)
      if (row === boxed) {
        var x0 = -1.08
        var x1 = -1 + width + 0.08
        var y0 = y - 0.14
        var y1 = y + 0.14
        pen.line(x0, y0, x1, y0)
        pen.line(x1, y0, x1, y1)
        pen.line(x1, y1, x0, y1)
        pen.line(x0, y1, x0, y0)
      }
    })
    var ox = -0.2
    var oy = -1.1
    pen.line(ox, oy, ox + 1.2, oy)
    pen.line(ox, oy, ox, oy + 0.62)
    var peak = span(rng, 0.45, 0.8)
    for (var index = 0; index < 11; index += 1) {
      var x = 0.08 + index * 0.1
      var offset = (x - peak) / 0.11
      pen.dot(ox + x, oy + 0.06 + 0.5 / (1 + offset * offset) + span(rng, -0.025, 0.025), 0.022)
    }
    pen.line(ox + peak, oy, ox + peak, oy + 0.6, 7)
    pen.note(choose(rng, ['m = 125 GeV', 'Γ', 'm₀', 'σ(E)']), ox + peak + 0.06, oy + 0.64, 0.13)
    pen.note(choose(rng, ['∴', '= 0 ?', '→ ∞', '+ h.c.', 'QED']), 0.55, 0.55, 0.2)
  }

  /** 电磁簇射：一个电子进来，每过一个辐射长度一分为二（电子辐射出光子，光子变成电子对），四代以后是一把刷子。 */
  function drawShower(pen, rng) {
    pen.arrow(-1.05, 0, -0.6, 0)
    pen.note('e⁻', -1.05, 0.16, 0.16)
    var layer = [{ x: -0.6, y: 0, photon: false }]
    for (var generation = 0; generation < 4; generation += 1) {
      var spread = 0.42 / 2 ** generation
      var next = []
      if (generation > 0) pen.line(layer[0].x, -0.95, layer[0].x, 0.95, 11)
      for (var nodeIndex = 0; nodeIndex < layer.length; nodeIndex += 1) {
        var node = layer[nodeIndex]
        pen.dot(node.x, node.y, 0.022)
        var sides = [1, -1]
        for (var sideIndex = 0; sideIndex < sides.length; sideIndex += 1) {
          var side = sides[sideIndex]
          var child = { x: node.x + 0.38, y: node.y + side * spread * span(rng, 0.8, 1.15), photon: node.photon ? false : side > 0 }
          if (child.photon) pen.wave(node.x, node.y, child.x, child.y, 5, 0.028)
          else pen.line(node.x, node.y, child.x, child.y)
          next.push(child)
        }
      }
      layer = next
    }
    pen.note('X₀', -0.22, -1.08, 0.15, 0.5)
    pen.note(choose(rng, ['N ≈ 2ⁿ', 'E/2ⁿ < Ec', 'tmax ∝ ln E']), 0.2, 1.1, 0.14)
  }

  /** 衰变链：一个重粒子衰变成两个玻色子，各自再衰变成一对，末态四个粒子。 */
  function drawDecay(pen, rng) {
    var choice = choose(rng, [
      ['H', 'Z', 'μ⁺', 'μ⁻', 'e⁺', 'e⁻', 'm = 125 GeV'],
      ['H', 'W', 'ℓ', 'ν', 'q', 'q', 'BR ≈ 21%'],
      ['t t', 'W', 'b', 'ℓν', 'b', 'jj', 'm = 173 GeV']
    ])
    var parent = choice[0]
    var boson = choice[1]
    var a = choice[2]
    var b = choice[3]
    var c = choice[4]
    var d = choice[5]
    var tail = choice[6]
    pen.dot(-0.95, 0, 0.07)
    pen.line(-0.95, 0, -0.4, 0, 5)
    pen.dot(-0.4, 0, 0.035)
    pen.note(parent, -0.95, 0.2, 0.18, 0.5)
    var leaves = [[a, b], [c, d]]
    var branches = [1, -1]
    branches.forEach(function (side, branch) {
      var y = side * 0.52
      pen.wave(-0.4, 0, 0.2, y, 7, 0.045)
      pen.dot(0.2, y, 0.035)
      pen.note(boson, -0.16, y * 0.5 + side * 0.2, 0.16, 0.5)
      var forks = [1, -1]
      forks.forEach(function (fork, leaf) {
        var end = y + fork * 0.3
        pen.arrow(0.2, y, 0.9, end)
        pen.note(leaves[branch][leaf], 1.04, end, 0.16, 0.5)
      })
    })
    pen.note(tail, -1, -1, 0.14)
  }

  /** 一条越卷越紧的螺旋：几段半圆接起来，圆心在两个点之间来回换，每换一次半径小一截。flip 是 -1 时上下反过来卷。 */
  function spiral(pen, x, y, radius, shrink, direction, flip) {
    for (var turn = 0; turn < 5 && radius - turn * shrink > 0.03; turn += 1) {
      var centre = x + direction * (radius - (turn % 2 === 0 ? 0 : shrink))
      pen.arc(centre, y, radius - turn * shrink, (turn % 2 === 0 ? 1 : -1) * flip * (Math.PI / 2), Math.PI / 2)
    }
  }

  /** 气泡室照片：一条看不见的中性粒子飞进来，在一点上变出一对电荷相反、在磁场里往两边卷的螺旋，再带几条直的径迹和定位十字。 */
  function drawBubble(pen, rng) {
    var vx = span(rng, -0.15, 0.15)
    var vy = span(rng, -0.25, 0.05)
    pen.line(-1.1, vy - 0.25, vx, vy, 9)
    pen.dot(vx, vy, 0.03)
    spiral(pen, vx, vy, span(rng, 0.3, 0.42), 0.07, -1, 1)
    spiral(pen, vx, vy, span(rng, 0.36, 0.5), 0.085, 1, -1)
    for (var track = 2 + Math.floor(rng() * 2); track > 0; track -= 1) {
      var angle = span(rng, -0.5, 0.5)
      pen.line(vx, vy, vx + Math.cos(angle) * 1.1, vy + Math.sin(angle) * 1.1)
    }
    // 一条慢的径迹：一串越来越密的气泡
    for (var bubble = 0; bubble < 7; bubble += 1) pen.dot(-0.95 + bubble * (0.2 - bubble * 0.012), 0.75 + bubble * 0.03, 0.02)
    var crosses = [[-0.85, -0.85], [0.85, 0.8]]
    for (var crossIndex = 0; crossIndex < crosses.length; crossIndex += 1) {
      var cx = crosses[crossIndex][0]
      var cy = crosses[crossIndex][1]
      pen.line(cx - 0.1, cy, cx + 0.1, cy)
      pen.line(cx, cy - 0.1, cx, cy + 0.1)
    }
    pen.note('γ → e⁺e⁻', vx - 0.5, vy - 0.62, 0.15)
    pen.note(choose(rng, ['B = 2 T', 'p = 0.3 B r', 'Λ → p π⁻']), 0.3, -1, 0.14)
  }

  /** 不变质量谱：指数下降的本底上鼓起一个峰；每个 bin 一段台阶、一个带误差棒的数据点。 */
  function drawSpectrum(pen, rng) {
    var ox = -0.9
    var oy = -0.8
    pen.line(ox, oy, 1, oy)
    pen.line(ox, oy, ox, 0.85)
    var peak = 6 + Math.floor(rng() * 4)
    var bins = 14
    var width = 1.8 / bins
    for (var bin = 0; bin < bins; bin += 1) {
      var offset = (bin - peak) / 0.9
      var height = 1.35 * Math.exp(-bin * 0.2) + 0.3 * Math.exp(-offset * offset) + 0.05
      var x = ox + 0.05 + bin * width
      pen.line(x, oy + height, x + width, oy + height)
      var point = oy + height + span(rng, -0.06, 0.06)
      pen.dot(x + width / 2, point, 0.022)
      pen.line(x + width / 2, point - 0.07, x + width / 2, point + 0.07)
    }
    var px = ox + 0.05 + (peak + 0.5) * width
    pen.line(px, oy, px, oy + 0.95, 7)
    pen.note(choose(rng, ['125', '91.2', '3.1']), px, oy - 0.14, 0.14, 0.5)
    pen.note(choose(rng, ['m(γγ)  GeV', 'm(μμ)  GeV', 'm(4ℓ)  GeV']), 1, oy - 0.14, 0.14, 1)
    pen.note('Events', ox - 0.14, 0.85, 0.14, 1, Math.PI / 2)
    pen.note(choose(rng, ['5σ', 'S/√B', 'χ²/ndf = 1.1']), px + 0.12, oy + 1.02, 0.16)
  }

  /** 企鹅图：b 夸克借一个 W 圈变成 s 夸克，圈上掉下来一个胶子，再变成一对夸克。 */
  function drawPenguin(pen, rng) {
    pen.arrow(-1.05, 0.15, -0.45, 0.15)
    pen.arrow(-0.45, 0.15, 0.45, 0.15, 0.3)
    pen.arrow(0.45, 0.15, 1.05, 0.15)
    pen.arc(0, 0.15, 0.45, Math.PI / 2, Math.PI / 2)
    pen.dot(-0.45, 0.15, 0.035)
    pen.dot(0.45, 0.15, 0.035)
    pen.dot(0, 0.15, 0.035)
    pen.wave(0, 0.15, 0, -0.5, 9, 0.05)
    pen.dot(0, -0.5, 0.035)
    pen.arrow(0, -0.5, 0.75, -0.3)
    pen.arrow(0.75, -0.8, 0, -0.5)
    pen.note('b', -1.05, 0.33, 0.17, 0.5)
    pen.note('s', 1.05, 0.33, 0.17, 0.5)
    pen.note('W', 0, 0.76, 0.17, 0.5)
    pen.note(choose(rng, ['t', 'u, c, t']), -0.22, 0.02, 0.14, 0.5)
    pen.note('g', 0.18, -0.2, 0.16, 0.5)
    pen.note('q', 0.88, -0.28, 0.15, 0.5)
    pen.note('q', 0.88, -0.84, 0.15, 0.5)
    pen.note(choose(rng, ['b → s g', 'Vtb V*ts', 'O(GF αs)']), -1, -0.95, 0.14)
  }

  /** 箱图：中性介子和自己的反粒子互相变——两条夸克线、两条 W，围成一个方框。 */
  function drawBox(pen, rng) {
    var choice = choose(rng, [['K⁰', 's', 'd'], ['B⁰', 'b', 'd'], ['D⁰', 'c', 'u']])
    var meson = choice[0]
    var upper = choice[1]
    var lower = choice[2]
    pen.arrow(-1.05, 0.38, -0.42, 0.38)
    pen.arrow(-0.42, 0.38, 0.42, 0.38)
    pen.arrow(0.42, 0.38, 1.05, 0.38)
    pen.arrow(1.05, -0.38, 0.42, -0.38)
    pen.arrow(0.42, -0.38, -0.42, -0.38)
    pen.arrow(-0.42, -0.38, -1.05, -0.38)
    pen.wave(-0.42, 0.38, -0.42, -0.38, 7, 0.05)
    pen.wave(0.42, 0.38, 0.42, -0.38, 7, 0.05)
    var posts = [-0.42, 0.42]
    for (var postIndex = 0; postIndex < posts.length; postIndex += 1) {
      var x = posts[postIndex]
      pen.dot(x, 0.38, 0.035)
      pen.dot(x, -0.38, 0.035)
    }
    pen.note(upper, -0.75, 0.56, 0.16, 0.5)
    pen.note(lower, -0.75, -0.58, 0.16, 0.5)
    pen.note(lower, 0.75, 0.56, 0.16, 0.5)
    pen.note(upper, 0.75, -0.58, 0.16, 0.5)
    pen.note('u, c, t', 0, 0.56, 0.13, 0.5)
    pen.note('W', -0.62, 0, 0.16, 0.5)
    pen.note('W', 0.62, 0, 0.16, 0.5)
    pen.note(meson, -1.25, 0, 0.18, 0.5)
    pen.note(choose(rng, ['Δm', 'ΔF = 2', 'ε ≈ 2.2×10⁻³']), -0.3, -1, 0.15)
  }

  /** 加速器：直线加速器、增强器、注入环一级一级送进大环，大环上四个对撞点，两束粒子相向而行。 */
  function drawCollider(pen, rng) {
    pen.arc(0.15, 0.1, 0.85, 0, Math.PI, 1.4)
    pen.arc(0.15, 0.1, 0.79)
    pen.arc(-0.52, -0.68, 0.27)
    pen.arc(-0.92, -0.9, 0.1)
    pen.line(-1.3, -1.02, -1, -0.96, 0, 2.2)
    pen.line(-0.84, -0.84, -0.72, -0.86)
    pen.line(-0.33, -0.49, -0.42, -0.52)
    var turn = rng() * 0.6
    var points = [1, 2, 5, 8]
    for (var point = 0; point < 4; point += 1) {
      var angle = turn + (point * Math.PI) / 2
      var cos = Math.cos(angle)
      var sin = Math.sin(angle)
      pen.dot(0.15 + cos * 0.82, 0.1 + sin * 0.82, 0.05)
      pen.line(0.15 + cos * 0.7, 0.1 + sin * 0.7, 0.15 + cos * 0.95, 0.1 + sin * 0.95, 0, 1.6)
      pen.note(`IP${points[point]}`, 0.15 + cos * 1.12, 0.1 + sin * 1.12, 0.13, 0.5)
    }
    // 两束粒子的方向：环上相对的两处各一个箭头
    var beams = [[turn + 0.8, 0.85, 1], [turn + 0.8 + Math.PI, 0.79, -1]]
    for (var beamIndex = 0; beamIndex < beams.length; beamIndex += 1) {
      var beamAngle = beams[beamIndex][0]
      var radius = beams[beamIndex][1]
      var way = beams[beamIndex][2]
      var x = 0.15 + Math.cos(beamAngle) * radius
      var y = 0.1 + Math.sin(beamAngle) * radius
      var along = beamAngle + (way * Math.PI) / 2
      var sides = [0.5, -0.5]
      for (var sideIndex = 0; sideIndex < sides.length; sideIndex += 1) {
        var side = sides[sideIndex]
        pen.line(x, y, x - Math.cos(along + side) * 0.12, y - Math.sin(along + side) * 0.12)
      }
    }
    pen.note(choose(rng, ['27 km', 'C = 26.7 km', '2808 bunches']), 0.15, 0.1, 0.16, 0.5)
    pen.note(choose(rng, ['√s = 13.6 TeV', 'L = 2×10³⁴', 'B = 8.3 T']), 0.15, -0.14, 0.13, 0.5)
    pen.note('LINAC', -1.3, -1.18, 0.12)
  }

  /** 希格斯势：中间鼓、两边有谷的那条曲线；小球从顶上滚进一边的谷底，对称就破了。 */
  function drawPotential(pen, rng) {
    var curve = function (x) { return 3.2 * (x * x - 0.5) ** 2 - 0.6 }
    pen.line(-1.15, -0.78, 1.15, -0.78)
    pen.line(0, -0.9, 0, 0.9)
    var steps = 22
    for (var step = 0; step < steps; step += 1) {
      var x0 = -1.05 + (step * 2.1) / steps
      var x1 = -1.05 + ((step + 1) * 2.1) / steps
      pen.line(x0, curve(x0), x1, curve(x1), 0, 1.3)
    }
    var side = rng() < 0.5 ? 1 : -1
    var valley = side * Math.SQRT1_2
    pen.arc(0, curve(0) + 0.07, 0.06)
    pen.dot(valley, curve(valley) + 0.07, 0.065)
    pen.line(side * 0.1, curve(0) + 0.02, valley - side * 0.12, curve(valley) + 0.24, 6)
    pen.line(valley, -0.78, valley, curve(valley), 5)
    pen.note('V(φ)', 0.08, 0.92, 0.16)
    pen.note('φ', 1.2, -0.92, 0.16, 0.5)
    pen.note('v', valley, -0.92, 0.15, 0.5)
    pen.note(choose(rng, ['v = 246 GeV', 'μ² < 0', 'V = μ²φ² + λφ⁴', 'mH² = 2λv²']), -1.1, -1.12, 0.14)
  }

  /** 跑动耦合常数：三种相互作用强度的倒数随能量走的三条直线，在很高的能量上差一点交到一起。 */
  function drawRunning(pen, rng) {
    var ox = -0.9
    var oy = -0.8
    pen.line(ox, oy, 1.05, oy)
    pen.line(ox, oy, ox, 0.85)
    for (var tick = 1; tick <= 6; tick += 1) pen.line(ox + tick * 0.28, oy, ox + tick * 0.28, oy + (tick % 2 === 0 ? 0.08 : 0.05))
    var meet = span(rng, 0.5, 0.7)
    var gap = rng() < 0.5 ? 0.09 : 0.02
    var starts = [0.62, 0.05, -0.5]
    starts.forEach(function (start, index) {
      var end = -0.02 + (index - 1) * -gap
      var slope = (end - start) / (meet - ox)
      pen.line(ox, start, 1, start + slope * (1 - ox), 0, index === 2 ? 1.6 : 1)
      pen.note(`α${['₁', '₂', '₃'][index]}⁻¹`, ox + 0.08, start + 0.13, 0.15)
    })
    pen.line(meet, oy, meet, 0.6, 9)
    pen.note(choose(rng, ['10¹⁶ GeV', 'MGUT', 'Λ']), meet, oy - 0.14, 0.14, 0.5)
    pen.note('log Q', 1.05, oy - 0.14, 0.14, 1)
    pen.note(choose(rng, ['β₀ = 11 − 2n/3', 'dα/d ln Q = β(α)', 'SUSY ?']), 0, 0.92, 0.14)
  }

  /** 切伦科夫光：带电粒子跑得比介质里的光快，一路发出的球面波叠成一个锥面。 */
  function drawCherenkov(pen, rng) {
    var sine = span(rng, 0.42, 0.6)
    var angle = Math.asin(sine)
    pen.arrow(-1.1, 0, 1.05, 0, 0.92)
    for (var wave = 0; wave < 6; wave += 1) {
      var x = -0.85 + wave * 0.3
      pen.arc(x, 0, (0.9 - x) * sine)
      pen.dot(x, 0, 0.02)
    }
    var reach = 1.75 * Math.cos(angle)
    var sides = [1, -1]
    for (var sideIndex = 0; sideIndex < sides.length; sideIndex += 1) {
      var side = sides[sideIndex]
      pen.line(0.9, 0, 0.9 - Math.cos(angle) * reach, side * Math.sin(angle) * reach, 0, 1.5)
      // 光是垂直于锥面往外走的
      var fx = 0.9 - Math.cos(angle) * reach * 0.55
      var fy = side * Math.sin(angle) * reach * 0.55
      pen.wave(fx, fy, fx + Math.sin(angle) * 0.5, fy + side * Math.cos(angle) * 0.5, 6, 0.035)
    }
    pen.arc(0.9, 0, 0.3, Math.PI - angle / 2, angle / 2)
    pen.note('θ', 0.5, 0.1, 0.15, 0.5)
    pen.note('cos θ = 1/nβ', -1.1, -1.12, 0.15)
    pen.note(choose(rng, ['β > 1/n', 'n = 1.33', 'v > c/n']), 0.35, 1.02, 0.14)
  }

  var DRAW = {
    orbit: drawOrbit, starmap: drawStarmap, lattice: drawLattice, cell: drawCell, molecule: drawMolecule,
    detector: drawDetector, feynman: drawFeynman, paths: drawPaths, draft: drawDraft,
    shower: drawShower, decay: drawDecay, bubble: drawBubble, spectrum: drawSpectrum, penguin: drawPenguin,
    box: drawBox, collider: drawCollider, potential: drawPotential, running: drawRunning, cherenkov: drawCherenkov
  }

  /** 垫在字后面的那张：只进半调，线粗到网点画得出来。 */
  var TONE_MIX = { ink: 0, tone: 0.75, accent: 0 }
  var TONE_HEAVY = 2.6

  /** 一张图单独画出来：中心在 (x, y)，大小 scale。toned 时画成垫在字后面的那种（只进半调、粗线、不带注记）。 */
  function drawMetaphorFigure(kind, rng, x, y, scale, rot, delay, toned) {
    if (x === undefined) x = 0
    if (y === undefined) y = 0
    if (scale === undefined) scale = 1
    if (rot === undefined) rot = 0
    if (delay === undefined) delay = 0
    if (toned === undefined) toned = false
    var pen = toned ? new Pen(x, y, scale, rot, delay, TONE_MIX, TONE_HEAVY) : new Pen(x, y, scale, rot, delay)
    DRAW[kind](pen, rng)
    if (toned) return { shapes: pen.shapes, notes: [] }
    return { shapes: pen.shapes, notes: pen.notes }
  }

  /** 间奏时图摆在舞台的这几处（半宽、半高的倍数）。 */
  var STAGE_SLOTS = [[-0.72, 0.3], [0.72, -0.3], [0, -0.1]]
  /** 一张图连注记大约占它 scale 的多少倍。 */
  var FIGURE_REACH = 1.35

  /** 全景镜头留的边（metaphorCamera.ts 的 WIDE_MARGIN）；图往画面外再多排这么多，远一点的镜头里也有东西。 */
  var WIDE_MARGIN = 1.1
  var FRAME_SPILL = 1.15

  /**
   * 歌词的图摆在哪：把全景镜头看得见的那一块（按画面的宽高比算）切成几个大格，去掉碰到字的，剩下的格子里挑一半左右，
   * 一格一张。字偏在一边、另一边空着一大片时，空的那片也分得到图；但只挑一部分格子，画面不会四处都匀匀地摆满。
   * 画面太窄、字块外面没有整格时返回空（调用方改成贴着字块的四边摆）。
   */
  function freeCells(halfW, halfH, aspect, rng) {
    var frameH = Math.max(halfH, 0.6, Math.max(halfW, 0.8) / aspect) * WIDE_MARGIN * FRAME_SPILL
    var frameW = frameH * aspect
    var cell = Math.min(5, Math.max(2.4, Math.min(frameW, frameH) / 1.1))
    var columns = Math.max(1, Math.round((frameW * 2) / cell))
    var rows = Math.max(1, Math.round((frameH * 2) / cell))
    var cellW = (frameW * 2) / columns
    var cellH = (frameH * 2) / rows
    var cells = []
    for (var row = 0; row < rows; row += 1) {
      for (var column = 0; column < columns; column += 1) {
        var x0 = -frameW + column * cellW
        var y0 = -frameH + row * cellH
        if (x0 < halfW + 0.15 && x0 + cellW > -halfW - 0.15 && y0 < halfH + 0.15 && y0 + cellH > -halfH - 0.15) continue
        cells.push({ x: x0 + cellW / 2, y: y0 + cellH / 2, scale: Math.min(2.4, Math.min(cellW, cellH) / (2 * FIGURE_REACH)) })
      }
    }
    return shuffle(rng, cells)
  }

  /**
   * 一个 cue 的几张图。歌词：摆在字的包围盒外面、画面里空着的地方（aspect 是画面的宽高比），不压字。间奏：在舞台里排开。
   * amount 是设置里「融球」的倍数（0 就没有）。
   */
  function planMetaphorFigures(bounds, rng, amount, interlude, aspect) {
    if (aspect === undefined) aspect = 1.6
    var figures = { shapes: [], notes: [] }
    if (amount <= 0) return figures
    var halfW = (bounds.x1 - bounds.x0) / 2
    var halfH = (bounds.y1 - bounds.y0) / 2
    var reach = Math.max(halfW, halfH, 2)
    var cells = interlude ? [] : freeCells(halfW, halfH, Math.min(4, Math.max(0.25, aspect)), rng)
    var wanted = cells.length > 0 ? cells.length * 0.5 * Math.min(1.5, amount) + rng() * 0.6 : 1.6 * amount + rng() * 0.9
    var total = interlude ? Math.min(STAGE_SLOTS.length, 1 + Math.round(amount)) : Math.min(4, Math.max(1, Math.round(wanted)))
    var kinds = shuffle(rng, METAPHOR_FIGURE_KINDS)
    var sides = shuffle(rng, [0, 1, 2, 3])
    // 垫在字后面的那张：和字块差不多大，略偏一点
    var under = drawMetaphorFigure(
      kinds[total], rng, span(rng, -0.35, 0.35) * halfW, span(rng, -0.35, 0.35) * halfH,
      reach * (interlude ? 0.6 : 0.85) * span(rng, 0.85, 1.2), span(rng, -0.3, 0.3), 0, true
    )
    figures.shapes.push.apply(figures.shapes, under.shapes)
    for (var index = 0; index < total; index += 1) {
      var scale = (interlude ? 1.2 : Math.min(2, Math.max(1, reach * 0.36))) * span(rng, 0.85, 1.15)
      var x
      var y
      if (interlude) {
        var slot = STAGE_SLOTS[index % STAGE_SLOTS.length]
        x = slot[0] * halfW + span(rng, -0.25, 0.25)
        y = slot[1] * halfH + span(rng, -0.3, 0.3)
      } else if (index < cells.length) {
        // 格子里：图比格子小一圈，在里面挪一点
        var cell = cells[index]
        var fit = span(rng, 0.7, 0.95)
        scale = Math.max(0.8, cell.scale * fit)
        x = cell.x + span(rng, -1, 1) * cell.scale * (1 - fit) * FIGURE_REACH
        y = cell.y + span(rng, -1, 1) * cell.scale * (1 - fit) * FIGURE_REACH
      } else {
        var out = scale * FIGURE_REACH + 0.2
        var side = sides[index]
        var along = span(rng, -0.7, 0.7)
        // 上、下、左、右
        x = side < 2 ? along * halfW : (side === 2 ? -1 : 1) * (halfW + out)
        y = side < 2 ? (side === 0 ? 1 : -1) * (halfH + out) : along * halfH
      }
      var figure = drawMetaphorFigure(kinds[index % kinds.length], rng, x, y, scale, span(rng, -0.12, 0.12), 0.3 + index * 0.7)
      figures.shapes.push.apply(figures.shapes, figure.shapes)
      figures.notes.push.apply(figures.notes, figure.notes)
    }
    figures.shapes.length = Math.min(figures.shapes.length, FIGURE_LIMIT)
    return figures
  }

  // cue 的信息：index 第几句（从 1 数），间奏是 0；time 开唱的时刻（秒）。

  function pad2(value) { return String(Math.max(0, Math.floor(value))).padStart(2, '0') }
  function timecode(seconds) { return `${pad2(seconds / 60)}:${pad2(seconds % 60)}` }

  /**
   * 一个 cue 的版面：字后面的一层网点，和贴着字块的规线、裁切标记、行号与时间码（只有歌词有）。
   * 网点那层只进半调，不是墨，压在字后面不碍着读字。
   */
  function planMetaphorBackdrop(bounds, rng, amount, interlude, info) {
    var halfW = (bounds.x1 - bounds.x0) / 2
    var halfH = (bounds.y1 - bounds.y0) / 2
    var reach = Math.max(halfW, halfH, 2)
    var shapes = []
    var tone = function (shape, patch) { shapes.push(staticMetaphorShape(shape, Object.assign({ ink: 0, accent: 0 }, patch))) }

    if (amount > 0) {
      var layer = choose(rng, ['band', 'band', 'grid', 'arcs', 'dots', 'plain'])
      if (layer === 'band') {
        // 一条平的网点色带，横着、竖着或者斜着穿过字块
        var upright = rng() < 0.3
        var half = (upright ? halfW : halfH) * span(rng, 0.3, 0.75)
        var shift = (upright ? halfW : halfH) * span(rng, -0.7, 0.7)
        tone(METAPHOR_SHAPE_BAR, {
          x: upright ? shift : 0, y: upright ? 0 : shift, sx: reach * 9, sy: half, tone: span(rng, 0.3, 0.5),
          rot: (upright ? Math.PI / 2 : 0) + (rng() < 0.4 ? span(rng, -0.2, 0.2) : 0)
        })
      } else if (layer === 'grid') {
        // 方格纸
        var pitch = Math.max(1, reach / 3.5)
        var columns = Math.min(7, Math.ceil((halfW + pitch * 2) / pitch))
        var rows = Math.min(5, Math.ceil((halfH + pitch * 2) / pitch))
        for (var column = -columns; column <= columns; column += 1) {
          tone(METAPHOR_SHAPE_BAR, { x: column * pitch, sx: rows * pitch, sy: 0.022, rot: Math.PI / 2, tone: column === 0 ? 0.8 : 0.4 })
        }
        for (var row = -rows; row <= rows; row += 1) {
          tone(METAPHOR_SHAPE_BAR, { y: row * pitch, sx: columns * pitch, sy: 0.022, tone: row === 0 ? 0.8 : 0.4 })
        }
      } else if (layer === 'arcs') {
        // 圆心在画外一角的几圈同心弧
        var cx = (rng() < 0.5 ? -1 : 1) * (halfW + reach * 0.6)
        var cy = (rng() < 0.5 ? -1 : 1) * (halfH + reach * 0.4)
        for (var ring = 1; ring <= 5; ring += 1) {
          tone(METAPHOR_SHAPE_ARC, { x: cx, y: cy, sx: (reach * 0.7 * ring) / ARC_AT, sy: 2.5, param: 1, tone: 0.55 })
        }
      } else if (layer === 'dots') {
        // 点阵
        var dotPitch = Math.max(0.9, reach / 3)
        var skew = rng() < 0.5 ? 0.5 : 0
        for (var dotRow = -2; dotRow <= 2; dotRow += 1) {
          for (var dotColumn = -3; dotColumn <= 3; dotColumn += 1) {
            tone(METAPHOR_SHAPE_BLOB, { x: (dotColumn + (dotRow % 2 === 0 ? 0 : skew)) * dotPitch, y: dotRow * dotPitch * 0.87, sx: 0.2, sy: 0.2, tone: 1 })
          }
        }
      }
    }
    shapes.length = Math.min(shapes.length, BACKDROP_LIMIT)
    if (interlude) return { shapes: shapes, notes: [] }

    // 版面零件：贴着字块，画成墨线，开头就在
    var pen = new Pen(0, 0, 1, 0, 0)
    var furniture = choose(rng, ['rules', 'rules', 'crop', 'margin', 'none'])
    var left = -halfW - 0.1
    var right = halfW + 0.1
    var size = Math.min(0.34, Math.max(0.2, reach * 0.07))
    if (furniture === 'rules') {
      // 上面一道粗线、下面一道细线，行号和时间码压在线外
      pen.line(left, halfH + 0.3, right, halfH + 0.3, 0, 2.6)
      pen.line(left, -halfH - 0.3, right, -halfH - 0.3)
      pen.note(pad2(info.index), left, halfH + 0.3 + size * 0.95, size)
      pen.note(timecode(info.time), right, -halfH - 0.3 - size * 0.95, size, 1)
    } else if (furniture === 'crop') {
      // 四角的裁切标记
      var sxSides = [-1, 1]
      for (var sxIndex = 0; sxIndex < sxSides.length; sxIndex += 1) {
        var sx = sxSides[sxIndex]
        var sySides = [-1, 1]
        for (var syIndex = 0; syIndex < sySides.length; syIndex += 1) {
          var sy = sySides[syIndex]
          var x = sx * (halfW + 0.3)
          var y = sy * (halfH + 0.3)
          pen.line(x + sx * 0.12, y, x + sx * 0.5, y)
          pen.line(x, y + sy * 0.12, x, y + sy * 0.5)
        }
      }
      pen.note(`${pad2(info.index)} — ${timecode(info.time)}`, 0, -halfH - 0.3 - size * 1.1, size, 0.5)
    } else if (furniture === 'margin') {
      // 左边一道竖线带刻度，行号竖着写在线外
      var x = left - 0.3
      pen.line(x, -halfH, x, halfH, 0, 1.8)
      for (var tick = 0; tick <= 4; tick += 1) {
        var y = -halfH + (tick * halfH) / 2
        pen.line(x, y, x + (tick % 2 === 0 ? 0.22 : 0.12), y)
      }
      pen.note(`${pad2(info.index)} / ${timecode(info.time)}`, x - size * 0.9, halfH, size, 1, Math.PI / 2)
    }
    return { shapes: shapes.concat(pen.shapes), notes: pen.notes }
  }

  /** 注记排成一个个字：按量出来的字宽沿注记的方向排开。 */
  function layoutMetaphorNotes(notes, measure) {
    var glyphs = []
    for (var noteIndex = 0; noteIndex < notes.length; noteIndex += 1) {
      var note = notes[noteIndex]
      var chars = Array.from(note.text)
      var advances = chars.map(function (char) { return measure(char) * note.size })
      var total = advances.reduce(function (sum, advance) { return sum + advance }, 0)
      var cos = Math.cos(note.rot)
      var sin = Math.sin(note.rot)
      var pen = -total * note.align
      chars.forEach(function (char, index) {
        var along = pen + advances[index] / 2
        pen += advances[index]
        if (char.trim() === '') return
        glyphs.push({ char: char, x: note.x + along * cos, y: note.y + along * sin, size: note.size, rot: note.rot, born: note.born })
      })
    }
    return glyphs
  }

  window.FoliaMetaphorFigures = {
    METAPHOR_FIGURE_KINDS: METAPHOR_FIGURE_KINDS,
    drawMetaphorFigure: drawMetaphorFigure,
    planMetaphorFigures: planMetaphorFigures,
    planMetaphorBackdrop: planMetaphorBackdrop,
    layoutMetaphorNotes: layoutMetaphorNotes
  }
})()
