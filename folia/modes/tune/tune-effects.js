// 调谐场景效果：移植自 folia-major src/components/visualizer/tune/effects.ts
// 小动作放进场景里的字符，像场景点缀（decorations.js）那样写进网格：打盹头上的 Z、音符、气泡、问号、
// 滑走的纸飞机、蝴蝶、伞沿雨滴、星星、月亮、雪花、风筝、爱心、萤火虫，以及拨弄的手点亮的场景物件。
// 位置由角色画布（actor.js）推出，所以跟着任何角色、任何大小与跳跃走。
(function () {
  'use strict'

  var Actor = window.FoliaTuneActor
  var Decorations = window.FoliaTuneDecorations
  var Pet = window.FoliaTunePet
  var Props = window.FoliaTuneProps
  var Stage = window.FoliaTuneStage

  var HEART = ['.#.#.', '#####', '#####', '.###.', '..#..']
  /** 块元素艺术画（两行一格的装饰元素）画进网格，在场景字符上仍可读。 */
  var PLANE = ['##...', '.####', '##...', '.....']
  var KITE = ['.#.', '###', '###', '.#.']
  var TWINKLE = ['.#.', '###', '.#.', '...']
  var DOT = ['...', '.#.']
  /** 飘落的雪花与更小的雪点，块元素画（decorations.stamp：两行一格）。 */
  var FLAKE = ['#', '#']
  var SPECK = ['#', '.']
  /** stargaze 头顶的星星，画布偏移：x 以中线计，y 以头顶计。 */
  var STARS = [-12, -10, 10, -14, 2, -20]

  /** 低于它的格子留给场景：几乎全黑的字符会在场景里戳出个洞。 */
  var FAINT = 0.05

  /** `beat` 同 paintActor，让头的位置与精灵一致。 */
  function drawEffects(g, s, character, beat) {
    var d = s.trick
    if (!d) return
    // 每个美术像素占的格数：横向与纵向（一格高是宽的两倍）
    var ux = Math.min(g.cols, 2 * g.rows) / 115
    var uy = ux / 2
    var base = Actor.sheetBase(s.act)
    function at(ax, ay) {
      return [s.x + (ax - 24) * ux, s.y - (base - ay) * uy]
    }
    function put(x, y, char, light) {
      if (light >= FAINT) g.put(Math.round(x), Math.round(y), char, light, 1)
    }
    function art(x, y, rows, light) {
      if (light >= FAINT) Decorations.stamp(g, Math.round(x), Math.round(y), rows, light)
    }
    var head = Actor.headOnSheet(s, character, beat)
    var persona = character !== 'original'
    var top = at(24, head.top)[1]
    // 越过右侧头发：精灵不透明，画在头后面的东西会被挡住
    var edgeX = persona ? 37 : 31
    var right = at(edgeX, head.top)[0]
    var outPos = at(33, head.top + (persona ? 13 : 3))
    var outX = outPos[0]
    var outY = outPos[1]
    var upPos = at(34, head.top + (persona ? 4 : -2))
    var upX = upPos[0]
    var upY = upPos[1]
    var c = d.clock
    var fade = Math.min(1, d.age / Pet.EDGE, (d.length - d.age) / Pet.EDGE)
    switch (d.id) {
      case 'doze':
        for (var k = 0; k < 3; k += 1) {
          var ph = (c * 0.45 + k / 3) % 1
          put(right + ph * 5, top - 1 - ph * 4, ph < 0.4 ? 'z' : 'Z', 0.85 * Math.sin(ph * Math.PI) * fade)
        }
        return
      case 'hum':
        for (var hk = 0; hk < 2; hk += 1) {
          var hph = (c * 0.5 + hk / 2) % 1
          art(right + 1 + hph * 6 + hk * 3, top - 3 - hph * 4, Decorations.note, 0.8 * Math.sin(hph * Math.PI) * fade)
        }
        return
      case 'bubbles':
        for (var bk = 0; bk < 4; bk += 1) {
          var bph = (c * 0.6 + bk / 4) % 1
          var bchar = bph < 0.3 ? 'o' : bph < 0.88 ? 'O' : '*'
          // 从嘴边吹出越过头发，一路升起
          var bpos = at(edgeX + bph * 12 + Math.sin(bph * 6 + bk), head.mouth - bph * 16)
          put(bpos[0], bpos[1], bchar, 0.75 * fade)
        }
        return
      case 'scratch':
      case 'lookAround':
        if (d.id === 'scratch' || (c > 1.2 && c < 2.8)) put(right + 1, top - 2, '?', (Math.floor(c * 3) % 3 ? 0.9 : 0.6) * fade)
        return
      case 'paperPlane': {
        if (c < 1.1) return
        var pu = Math.min(1, (c - 1.1) / Math.max(0.5, d.length - 1.1))
        var px = outX + pu * g.cols * 0.3
        var py = outY - 6 * Math.sin(pu * Math.PI) + pu * 3
        var plight = 0.9 * Math.min(1, (1 - pu) * 4)
        art(px - 2, py - 1, PLANE, plight)
        return
      }
      case 'butterfly': {
        // 绕着头飞，比头稍宽，免得被角色挡住
        var angle = c * 1.6 + d.variant * 6
        var bt = at(24 + Math.cos(angle) * 15, head.top - 3 + Math.sin(angle * 1.3) * 4)
        var open = Math.floor(c * 8) % 2
        put(bt[0], bt[1], open ? '}' : ')', 0.9 * fade)
        put(bt[0] + 1, bt[1], open ? '{' : '(', 0.9 * fade)
        return
      }
      case 'tinker':
        tinker(g, s, c, s.pose.arms === 'out', fade)
        return
      case 'umbrella': {
        // 从伞盖两边（props.js：x 14..34，头顶之上四行）落到地面
        var umLeft = at(13, head.top - 4)
        var left = umLeft[0]
        var rim = umLeft[1]
        var edgeRight = at(35, head.top - 4)[0]
        var ground = at(24, base)[1]
        for (var uk = 0; uk < 4; uk += 1) {
          var uph = (c * 1.5 + uk / 4) % 1
          put(uk % 2 ? edgeRight : left, rim + uph * (ground - rim), uph < 0.5 ? "'" : ',', 0.85 * fade)
        }
        for (var rk = 0; rk < 8; rk += 1) put(s.x + (rk - 3.5) * 4, rim - 7 + ((c * 8 + rk * 1.7) % 6), '/', 0.6 * fade)
        return
      }
      case 'stargaze':
        for (var sk = 0; sk < STARS.length; sk += 2) {
          var spos = at(24 + STARS[sk], head.top + STARS[sk + 1])
          art(spos[0] - 1, spos[1], Math.floor(c * 2 + sk) % 3 ? TWINKLE : DOT, (0.65 + 0.3 * Math.sin(c * 4 + sk)) * fade)
        }
        return
      case 'moonGaze':
        art(s.x + 4, top - 9, Decorations.crescent, 0.85 * fade)
        return
      case 'catchSnow':
        for (var ck = 0; ck < 5; ck += 1) {
          var cph = (c * 0.5 + ck * 0.37) % 1
          // 小块元素而不是 '*'：雪地场景自己的雪片与雪堆已经是字符了
          art(outX + (ck - 2) * 2 + Math.sin(c + ck), outY - 8 + cph * 8, ck % 2 ? FLAKE : SPECK, 0.9 * Math.sin(cph * Math.PI) * fade)
        }
        return
      case 'kite': {
        var kx = upX + 12 + Math.sin(c * 1.2) * 2
        var ky = upY - 8 + Math.sin(c * 1.7)
        var klight = 0.9 * fade
        art(kx - 1, ky - 1, KITE, klight)
        for (var ki = 0; ki < 3; ki += 1) put(kx - 2 - ki, ky + 2 + ki * 0.6, (Math.floor(c * 4) + ki) % 2 ? '~' : '-', klight * 0.8)
        var steps = Math.max(2, Math.round(Math.hypot(kx - upX, ky - upY) / 2))
        for (var si = 1; si < steps; si += 1) put(upX + (kx - upX) * si / steps, upY + (ky + 1 - upY) * si / steps, '.', 0.5 * fade)
        return
      }
      case 'heartHands': {
        var hhph = Math.min(1, Math.max(0, (c - 0.3) / 2))
        art(s.x - 2, top - 2 - hhph * 5, HEART, 0.9 * (1 - hhph * 0.5) * fade)
        return
      }
      case 'fireflies':
        for (var fk = 0; fk < 6; fk += 1) {
          var fangle = c * (0.8 + fk * 0.15) + fk
          var pulse = Math.max(0, Math.sin(c * 4 + fk * 1.3))
          // 绕着角色，比它宽：在里面会被精灵挡住
          var fpos = at(24 + Math.cos(fangle) * 19, head.top + 10 + Math.sin(fangle) * 8)
          put(fpos[0], fpos[1], pulse > 0.6 ? '*' : '.', (0.35 + 0.6 * pulse) * fade)
        }
        return
      // 只有姿势（tricks.js）或画布上的道具（props.js）：网格里什么都不画
      case 'birdOnHead': case 'drink': case 'fish': case 'juggle': case 'kickStone': case 'petCat': case 'read':
      case 'rubEyes': case 'smellFlower': case 'spin': case 'stretch': case 'sunglasses': case 'swingLegs':
      case 'waveBye': case 'yawn': case 'yoyo':
        return
    }
  }

  /**
   * 拨弄的手点亮的场景：唱片机转快（scenes.js），路灯闪亮，木屋窗亮起烟囱冒烟。
   * 没有东西可拨弄的地方，新芽画在画布上（props.js）。
   */
  function tinker(g, s, age, poking, fade) {
    var target = Props.tinkerTarget(s)
    function put(x, y, char, light) {
      if (light >= FAINT) g.put(x, y, char, light, 1)
    }
    if (target === 'lamp') {
      var x = Math.floor(s.world * 0.52) + 9
      put(x - s.cam + 1, Stage.hillGround(g, x) - 6, poking && Math.floor(age * 8) % 2 ? 'O' : '*', 0.7 + 0.3 * fade)
    } else if (target === 'cabin') {
      var cabin = Math.floor(s.world * 0.7) - s.cam + 6
      var light = poking ? 1 : 0.7
      var wins = [cabin + 5, cabin + 9]
      for (var wi = 0; wi < wins.length; wi += 1) {
        put(wins[wi], g.floor - 2, '#', light * fade)
        put(wins[wi] + 1, g.floor - 2, '#', light * fade)
      }
      for (var k = 0; k < 3; k += 1) {
        var ph = (age * 0.7 + k / 3) % 1
        put(cabin + 6 + Math.round(ph * 3), g.floor - 9 - Math.round(ph * 6), 'O', 0.6 * Math.sin(ph * Math.PI) * fade)
      }
    } else if (target === 'deck') {
      var deck = Math.floor(s.world * 0.53) - s.cam + 8
      for (var dk = 0; dk < 2; dk += 1) {
        var dph = (age * 0.6 + dk / 2) % 1
        var dlight = 0.8 * Math.sin(dph * Math.PI) * fade
        if (dlight >= FAINT) Decorations.stamp(g, deck + 8 + dk * 4, Math.round(g.floor - 6 - dph * 5), Decorations.note, dlight)
      }
    }
  }

  window.FoliaTuneEffects = { drawEffects: drawEffects }
})()
