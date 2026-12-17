// 调谐手持道具：移植自 folia-major src/components/visualizer/tune/props.ts
// 小动作拿着或带到画布上的东西，用和角色相同的像素字符串：书、杯子、溜溜球、雨伞、脚边的猫。
// 按角色的关节（Body）摆放，所以对每个角色都合适；颜色是固定道具色，浅色纸张上的单像素描边（actor.js）保证可读。
(function () {
  'use strict'

  var COLORS = {
    k: '#2b2b33', w: '#fff9f5', b: '#8a5a3a', c: '#f2ebe0', r: '#e0605a', y: '#f6c945', g: '#5fae5a',
    p: '#f29bc0', u: '#5b8fd6', o: '#e8964a', s: '#9a9a9a', l: '#d8ecff'
  }

  var BOOK = ['bbbbb.bbbbb', 'bcccckccccb', 'bckkcbckkcb', 'bcccckccccb', 'bbbbbbbbbbb']
  var PAGE = ['....c', '...cc', '..ccc']
  var CUP = ['ccc.', 'cccc', 'ccc.']
  var PLANE = ['w....', 'www..', 'wwwww']
  var STONE = ['ss', 'ss']
  var SPROUT = [['g...g', '.g.g.', '..g..', '..g..'], ['.g..g', '..gg.', '..g..', '..g..']]
  var UMBRELLA = ['.......rrrrrrr.......', '....rrrrrrrrrrrrr....', '.rrrrrrrrrrrrrrrrrrr.', 'rrrrrrrrrrrrrrrrrrrrr', 'k....k....k....k....k']
  var FLOWER = ['.p.', 'pyp', '.p.', '.g.', '.g.']
  var CAT = [
    ['.o...o....', '.ooooo...o', '.okook..o.', '.ooooooo..', '..oooooo..', '..o.o.o.o.'],
    ['.o...o....', '.ooooo....', '.okook...o', '.oooooooo.', '..oooooo..', '..o.o.o.o.']
  ]
  var SHADES = ['kkkkkkkkkkk', '.kkk...kkk.']
  var BIRD = [['..uu..', '.uuku.', 'uuuuuy', '..y.y.'], ['......', '..uu..', '.uukuy', 'uuuuu.']]
  var FISH = [['..u....u', '.uuuu.uu', 'ukuuuuu.', '.uuuu.uu'], ['..u.....', '.uuuu..u', 'ukuuuuuu', '.uuuu..u']]

  function stamp(ctx, x, y, rows) {
    for (var i = 0; i < rows.length; i += 1) {
      for (var j = 0; j < rows[i].length; j += 1) {
        var color = COLORS[rows[i][j]]
        if (!color) continue
        ctx.fillStyle = color
        ctx.fillRect(x + j, y + i, 1, 1)
      }
    }
  }

  function dot(ctx, x, y, color, w, h) {
    ctx.fillStyle = color
    ctx.fillRect(x, y, w === undefined ? 1 : w, h === undefined ? 1 : h)
  }

  function edge() { return window.FoliaTunePet.EDGE }

  /** tinker 小动作的对象，按角色站位：场景里已有的东西，或它带来的一株新芽。 */
  function tinkerTarget(s) {
    var near = function (spot) { return Math.abs(s.spot - spot) < 0.01 }
    if (s.scene === 2 && near(0.53)) return 'deck'
    if (s.scene === 1 && near(0.52)) return 'lamp'
    if (s.scene === 3 && near(0.7)) return 'cabin'
    return 'sprout'
  }

  function paintProps(ctx, s, body) {
    var d = s.trick
    if (!d) return
    var EDGE = edge()
    // 道具随小动作的进出出现与收起，只在中间段拿着
    var on = d.age >= EDGE && d.length - d.age >= EDGE
    var c = d.clock
    var hx = body.hand[0]
    var hy = body.hand[1]
    var mx = body.held[0]
    var my = body.held[1]
    switch (d.id) {
      case 'read':
      case 'doze':
        if (!on || s.pose.arms !== 'hold') return
        // 坐着捧在腿上时高于地面
        stamp(ctx, mx - 5, Math.min(my - 1, body.ground - BOOK.length - 1), BOOK)
        if (d.id === 'read' && c % 3 > 2.6) stamp(ctx, mx - 4, my - 4, PAGE)
        return
      case 'drink':
        if (!on || s.pose.arms === 'down') return
        stamp(ctx, s.pose.arms === 'mouth' ? hx - 1 : mx - 2, s.pose.arms === 'mouth' ? hy - 1 : my - 1, CUP)
        return
      case 'yoyo': {
        if (!on) return
        // 沿绳子上下来回，绝不低于脚
        var length = Math.min(3 + Math.round(6 * Math.abs(Math.sin(c * 3))), Math.max(2, body.ground - 3 - hy))
        for (var i = 1; i < length; i += 1) dot(ctx, hx + 1, hy + 1 + i, COLORS.c)
        dot(ctx, hx, hy + length, COLORS.r, 3, 2)
        return
      }
      case 'juggle': {
        if (!on) return
        var offsets = [0, 0.5]
        for (var ji = 0; ji < offsets.length; ji += 1) {
          var offset = offsets[ji]
          var u = (c * 0.9 + offset) % 1
          var x = Math.round(mx - 5 + 10 * (u < 0.5 ? u * 2 : 2 - u * 2))
          // 从一只手到另一只手，抛过头顶
          var y = Math.round(my - 2 - (my - body.top + 5) * Math.sin(u * Math.PI))
          dot(ctx, x, y, offset ? COLORS.y : COLORS.r, 2, 2)
        }
        return
      }
      case 'paperPlane':
        if (on && c < 0.9) stamp(ctx, mx - 2, my - 2, PLANE)
        return
      case 'kickStone': {
        if (c < 1) {
          stamp(ctx, 33, body.ground - 2, STONE)
          return
        }
        var sx = Math.round(33 + (c - 1) * 22)
        var hop = Math.round(3 * Math.max(0, Math.sin((c - 1) * 6)) * Math.exp(-(c - 1)))
        if (sx < 47) stamp(ctx, sx, body.ground - 2 - hop, STONE)
        return
      }
      case 'tinker':
        if (tinkerTarget(s) === 'sprout' && d.age > 0.1) {
          var poked = s.pose.arms === 'out' ? 1 : 0
          stamp(ctx, 34 + poked, body.ground - 4, SPROUT[poked && Math.floor(c * 8) % 2 ? 1 : 0])
        }
        return
      case 'umbrella':
        if (!on) return
        // 由摸头的手举着：柄从手上向上，伞盖罩住整个角色（x 14..34）
        stamp(ctx, 14, body.top - 8, UMBRELLA)
        for (var uy = body.top - 4; uy < hy; uy += 1) dot(ctx, hx + 1, uy, COLORS.k)
        return
      case 'smellFlower':
        if (on) stamp(ctx, hx - 2, hy - 4, FLOWER)
        return
      case 'petCat': {
        var purr = Math.floor(c * 3) % 2
        var enter = Math.min(1, d.age / 0.6)
        var leave = Math.min(1, (d.length - d.age) / 0.6)
        // 停在被放低的手够得到的地方（x 30–32）
        var catX = Math.round(33 + (1 - Math.min(enter, leave)) * 14)
        if (catX < 46) stamp(ctx, catX, body.ground - 6, CAT[purr])
        return
      }
      case 'catchSnow':
        if (on && c % 2 > 1.2) dot(ctx, hx + 1, hy - 1, COLORS.l)
        return
      case 'kite':
        if (!on) return
        // 线从抬起的手伸向风筝，向右上飞出画布（effects.js 画它）
        for (var ki = 1; ki < 12; ki += 2) dot(ctx, hx + 1 + ki, hy - Math.round(ki * 0.9), COLORS.c)
        return
      case 'sunglasses':
        if (!on) return
        stamp(ctx, 19, body.eyes, SHADES)
        if (c % 2.5 < 0.25) dot(ctx, 21, body.eyes, COLORS.w)
        return
      case 'birdOnHead': {
        var arrive = Math.min(1, d.age / 0.5)
        var leaveBird = Math.min(1, (d.length - d.age) / 0.5)
        var away = Math.round((1 - Math.min(arrive, leaveBird)) * 14)
        var hopBird = Math.floor(c * 2.5) % 3 === 0 ? 1 : 0
        stamp(ctx, 22 + away, body.top - 4 - hopBird - away, BIRD[(Math.floor(c * 5) % 2 && away) ? 1 : 0])
        return
      }
      case 'fish':
        if (on) stamp(ctx, mx - 4, my - 2, FISH[Math.floor(c * 6) % 2])
        return
      // 只有姿势（tricks.js）或网格（effects.js）：没有手持物
      case 'bubbles': case 'butterfly': case 'fireflies': case 'heartHands': case 'hum': case 'lookAround':
      case 'moonGaze': case 'rubEyes': case 'scratch': case 'spin': case 'stargaze': case 'stretch': case 'swingLegs':
      case 'waveBye': case 'yawn':
        return
    }
  }

  window.FoliaTuneProps = { tinkerTarget: tinkerTarget, paintProps: paintProps }
})()
