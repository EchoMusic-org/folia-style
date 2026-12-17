// 调谐场景绘制：移植自 folia-major src/components/visualizer/tune/scenes.ts
// 把一幕场景画进网格：天空与角色身后的房间/景色。屋里那幕的家具与角色停靠点共用同一个滚动世界。
(function () {
  'use strict'

  var GridMod = window.FoliaTuneGrid
  var noise = GridMod.noise
  var terrain = GridMod.terrain
  var Landscape = window.FoliaTuneLandscape
  var Stage = window.FoliaTuneStage

  function room(g, s) {
    var cam = s.cam
    var world = s.world
    var t = s.t
    function at(p) { return Math.floor(world * p) - cam }
    var f = g.floor
    for (var x = 0; x < g.cols; x += 1) {
      var wx = x + cam
      for (var y = 0; y < g.rows; y += 1) {
        var beam = Math.abs(wx - world * 0.3 + 12)
        var light = 0.17 + 0.47 * Math.exp(-Math.hypot(beam, (y - f + 6) * 2) / 16)
        if (y > f) {
          var seam = Math.floor((x - g.cols / 2) / (1 + (y - f) / 12) + cam) % 11 === 0
          g.put(x, y, seam ? (x > g.cols / 2 ? '\\' : '/') : y % 4 === 0 ? '_' : '.', light)
        } else {
          var wall = y > f - 5 ? '|   ' : ['|   .   ', '|  .:.  ', '|   .   ', '|       '][y % 4]
          g.put(x, y, y === f || y === f - 5 ? '=' : wall[wx % wall.length], light)
        }
      }
      var wire = Math.floor(g.rows * 0.38 + 1.6 * Math.sin(wx / 9))
      g.put(x, wire, '-', 0.38)
      if (wx % 5 === 0) g.put(x, wire + 1, '*', 0.8 + 0.2 * Math.sin(wx + t))
    }
    for (var dx = -14; dx <= 14; dx += 1) {
      for (var dy = 0; dy < 12; dy += 1) {
        var rain = noise(dx, dy - Math.floor(t * 11))
        var pane = dx % 14 === 0 ? '|' : dy % 11 === 0 ? '=' : rain > 0.86 ? '/' : ' '
        g.put(at(0.13) + dx, f - 15 + dy, pane, 0.55)
      }
    }
    g.art(at(0.13) - 9, f - 11, [" .-. ", "(   )", " '-' "], 0.95)
    g.art(at(0.13) - 9, f - 1, ['.----------------.', '||||||||||||||||||', "'----------------'"])
    var desk = at(0.3)
    g.art(desk - 16, f, ['________________________________', '|                   |__________|', '|                   |    o     |', '|                   |__________|', '|                              |'])
    g.art(desk - 15, f - 5, ['  /__\\ ', '   :\\  ', '  .:.\\ ', ' .::./ ', '...:|..', '  _|_  '], 0.9)
    g.art(desk + 10, f - 5, ['\\|/', 'vYv', '\\_/'])
    g.art(desk - 7, f - 12, ['+-------------+', '| [] ~~  *  []|', '|  ~~~  []  ~ |', '+-------------+'])
    var deck = at(0.53) + 8
    // 在它旁边 listen 停靠点被角色拨弄（tinker 小动作）时唱片转得快
    var spin = s.trick && s.trick.id === 'tinker' && Math.abs(s.spot - 0.53) < 0.01 ? 24 : 6
    g.art(deck, f, ['  ___________  ', ' |  ( ' + '|/-\\'[Math.floor(t * spin) % 4] + ' )  o | ', ' |===========| ', ' |  [_] [_]  | ', ' |___________| '])
    var standX = [deck - 5, deck + 16]
    for (var i = 0; i < standX.length; i += 1) g.art(standX[i], f, ['.--.', '|()|', '|  |', '|()|', "'--'"])
    g.art(deck + 2, f - 9, ['+---------+', '|  .-"-.  |', '| ( (@) ) |', "|  '-.-'  |", '+---------+'])
    var k = at(0.75)
    g.art(k - 22, f, [' ______ ', '|      |', '|    ==|', '|______|', '|      |', '|    ==|', '|      |', '|      |', '|______|'])
    g.art(k - 12, f, ['=========================', '|     |     |     |     |', '|   o |  o  |  o  | o   |', '|_____|_____|_____|_____|'])
    g.art(k + 6, f - 4, ['  _  ', ' (_)_', '|___|D'])
    g.art(k - 13, f - 10, [' ________________________ ', '|     |     |     |     |', '|   o |  o  |  o  | o   |', '|_____|_____|_____|_____|'])
    g.art(at(0.91) - 12, f, [' ______________________ ', '/|  .--.        .--.  |\\', "||__'--'________'--'__||", '|/%%%%%%%%%%%%%%%%%%%%\\|', ' ||                  || '])
    g.art(at(0.91) + 14, f, [' ___ ', '/___\\', '  |  ', '  |  ', '  |  ', '  |  ', '  |  ', ' _|_ '])
  }

  function drawScene(g, scene, t, walk, pose, trick) {
    if (walk === undefined) walk = t
    if (trick === undefined) trick = null
    var s = Stage.stage(g, scene, t, walk, pose, trick)
    g.data.fill(0)
    if (scene === 2) room(g, s)
    else {
      for (var x = 0; x < g.cols; x += 1) {
        var wx = x + Math.floor(s.cam * 0.12)
        var cloud = terrain((wx + t * 2) / 13, 9)
        for (var y = 0; y < g.horizon + 6; y += 1) {
          var n = noise(wx, y)
          var v = y / g.rows
          if (n > 0.984) g.put(x, y, n > 0.997 ? '*' : '.', 0.63 + 0.26 * Math.sin(t * 2 + wx))
          else if (scene === 3 && v > 0.32 && v < 0.41 + cloud * 0.09) g.put(x, y, '|:.'[Math.floor(n * 3)], cloud * 0.53)
          else if (v > 0.4 && Math.abs(v - 0.49 + cloud * 0.06) < 0.023 && n < cloud) g.put(x, y, '~-='[Math.floor(n * 3)], 0.41)
          else if (n < v * 0.72) g.put(x, y, n < 0.1 ? '.' : ':', v * 0.6)
        }
      }
      Landscape.landscape(g, s)
    }
    for (var fy = 0; fy < g.rows; fy += 1) {
      var fade = fy < g.rows * 0.36 ? 0.28 : Math.max(0.25, 1 - Math.max(0, fy / g.rows - 0.8) * 5)
      if (fade === 1) continue
      for (var fx = 0; fx < g.cols; fx += 1) g.data[(fy * g.cols + fx) * 4 + 1] *= fade
    }
    return s
  }

  window.FoliaTuneScenes = { drawScene: drawScene }
})()
