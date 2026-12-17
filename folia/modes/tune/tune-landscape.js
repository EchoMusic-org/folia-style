// 调谐户外场景（飞行 / 山丘 / 雪地）：移植自 folia-major src/components/visualizer/tune/landscape.ts
// 用字符画太阳或月亮、山脊、地面、树与营地。字符行的距离考虑了终端 1:2 的单元格长宽比。
(function () {
  'use strict'

  var GridMod = window.FoliaTuneGrid
  var Stage = window.FoliaTuneStage
  var noise = GridMod.noise
  var terrain = GridMod.terrain

  function halo(g, t) {
    var r = Math.min(g.cols * 0.21, g.rows * 0.174)
    for (var y = Math.floor(g.horizon - 1.2 * r); y < g.horizon + r; y++) {
      for (var x = 0; x < g.cols; x++) {
        var dx = (x - g.cols / 2) / (2 * r)
        var d = Math.hypot(dx, (y - g.horizon) / r)
        var k = dx < 0 ? x + y : x - y
        if (d < 0.58) g.put(x, y, noise(x + Math.floor(t * 2), y) > 0.93 ? '~' : ' ', 0.24)
        else if (d < 1 && Math.abs(dx) < 0.8) g.put(x, y, noise(x, y) > 0.97 ? '^' : 'V', 0.85 - 0.4 * d)
        else if (d < 1.16 && k % (d < 1 ? 3 : 4) === 0) g.put(x, y, dx < 0 ? '/' : '\\', 0.44)
      }
    }
    for (var i = 0; i < 6; i += 1) {
      var cx = Math.floor((noise(i, 22) * g.cols + t * (1.5 + i * 0.6)) % (g.cols + 18))
      var len = 5 + Math.floor(noise(i, 21) * 13)
      g.art(cx - 18, Math.floor(g.horizon - r * (0.62 + i * 0.06)), [new Array(len + 1).join('-')], 0.84)
    }
  }

  function tree(g, x, base, size, pine) {
    if (x < -size || x > g.cols + size) return
    for (var i = 0; i < size; i += 1) {
      var w = Math.floor(pine ? i * 0.66 - (i % 3) * 0.4 : size * 0.65 * Math.sin(Math.PI * i / size))
      for (var dx = -w; dx <= w; dx += 1) {
        var n = noise(dx, i)
        if (n > 0.1) {
          var chars = pine ? '/\\A^' : '%@#x'
          g.put(x + dx, base - size + i - 2, chars[Math.floor(n * 4)], 0.65 - i / size * 0.43)
        }
      }
      if (i < size / 2) g.put(x, base - i, '|', 0.43)
    }
  }

  function camp(g, s) {
    var cabin = Math.floor(s.world * 0.7) - s.cam + 6
    g.art(cabin - 9, g.floor, [
      '        /\\____||___', '       /%%\\%%%%%%%%\\', '      /%%%%\\%%%%%%%%\\',
      '     /______\\________\\', '     | .--. | []  [] |', '     | | o| |        |', '_____|_|__|_|________|'
    ])
    for (var i = 0; i < 7; i += 1) g.put(cabin + 5 + Math.round(Math.sin(s.t + i)), g.floor - 7 - i, '~', 0.6 - i / 14)
    var fire = Math.floor(s.world * 0.32) - s.cam + 18
    g.art(fire - 4, g.floor, ['  ( ( )', ' ( ^ ) )', '  )(( (', '==XXXXX=='], 0.92)
    for (var k = 0; k < 17; k += 1) {
      var h = (s.t * 4 + noise(k, 1) * 10) % 10
      g.put(fire + Math.round(Math.sin(h + k) * 2), g.floor - 1 - Math.floor(h), h > 4 ? '*' : '^', 1 - h / 10)
    }
    for (var c = 0; c < g.cols; c += 1) {
      var y = Math.floor((noise(c, 21) * g.rows + s.t * (2 + c % 4)) % g.rows)
      if (y > g.rows * 0.36) g.put(Math.floor((c + 4 * Math.sin(c + s.t)) % g.cols), y, c % 4 ? '.' : '*', 0.83)
    }
  }

  function landscape(g, s) {
    var scene = s.scene
    var t = s.t
    var cam = s.cam
    var world = s.world
    var flight = scene === 0
    var snow = scene === 3
    var scroll = flight ? t * g.cols * 0.04 : cam
    if (flight) halo(g, t)
    else g.art(Math.floor(g.cols * 0.79 - cam * 0.08), Math.floor(g.rows * 0.44), [' ,--.', '/@@( ', '|@@( ', ' \\@@) ', '  -- '], 0.92)

    for (var x = 0; x < g.cols; x += 1) {
      var wx = x + Math.floor(scroll)
      var far = x + Math.floor(scroll * 0.35)
      var ground = scene === 1 ? Stage.hillGround(g, wx) : g.floor
      var ridge = Math.floor(g.horizon + g.rows * (flight ? 0.07 : 0.02)
        - g.rows * ((snow ? 0.16 : 0.08) * terrain(far / 26, 1) + 0.035 * terrain(far / 7, 2)))
      var near = Math.floor(g.horizon + g.rows * (0.13 - terrain((x + scroll * 0.65) / 18, 3) * 0.06))
      for (var y = ridge; y < g.rows; y += 1) {
        var n = noise(y >= near ? wx : far, y)
        if (y < near) {
          g.put(x, y, y === ridge ? '^' : 'xXo=#%/\\|'[Math.floor(n * 9)], (snow && y - ridge < 3 ? 0.78 : 0.46) - (y - ridge) * 0.017)
        } else if (y < ground || flight) {
          g.put(x, y, y === near ? 'A' : ' /\\|,  #'[Math.floor(n * 7)], 0.27 + n * 0.22)
        } else {
          var glow = snow ? 0.5 * Math.exp(-Math.hypot(wx - world * 0.32 - 18, 2 * (y - ground)) / 16) : 0
          g.put(x, y, y === ground ? '_' : '  .,:~'[Math.floor(n * 6)], 0.22 + glow + n * 0.25)
        }
      }
      if (scene === 1 && wx % 7 === 0) g.art(x, ground, ['|------', '|      '], 0.55)
    }
    if (flight) return
    var spots = [0.04, 0.09, 0.23, 0.44, 0.61, 0.79, 0.95]
    for (var i = 0; i < spots.length; i += 1) {
      var tx = Math.floor(spots[i] * world)
      tree(g, tx - cam, snow ? g.floor : Stage.hillGround(g, tx), Math.floor(g.rows * (0.15 + noise(tx, 4) * 0.11)), snow)
    }
    if (snow) camp(g, s)
    else {
      var lx = Math.floor(world * 0.52) + 9
      g.art(lx - cam, Stage.hillGround(g, lx), [' _ ', '(o)', ' | ', ' | ', ' | ', ' | ', ' | ', '_|_'], 0.94)
    }
  }

  window.FoliaTuneLandscape = { landscape: landscape }
})()
