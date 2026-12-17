// 调谐角色装饰：移植自 folia-major src/components/visualizer/tune/decorations.ts
// 每个角色的场景点缀（乐器、星光等）以其强调色画进网格。每格两行点阵，蓝色通道带强调强度，歌词保持墨色。
(function () {
  'use strict'

  var GridMod = window.FoliaTuneGrid
  var noise = GridMod.noise

  var music = ['..#######', '..#######', '..#.....#', '..#.....#', '..#.....#', '..#...###', '###...###', '###......']
  var note = ['..##.', '..#.#', '..#..', '..#..', '###..', '###..']
  var crescent = ['...####..', '..###....', '.###.....', '###......', '###......', '###.....#', '.###...##', '..######.', '...####..']
  var prism = ['...#...', '..#.#..', '.#...#.', '#######']
  var bell = ['....#....', '...###...', '..#...#..', '.#.....#.', '.#.....#.', '.#.....#.', '#.......#', '#########', '...###...']
  var sleep = ['#####', '...#.', '..#..', '.#...', '#####']
  var crystal = ['..#..', '.#.#.', '#...#', '#.#.#', '.#.#.', '..#..']
  var knot = [
    '....###....', '...#...#...', '..####..##.', '.#....##..#', '#..##..#..#',
    '#.#..#..##.', '.##..#..#.#', '#..#..##..#', '#..##....#.', '.##..####..', '...#...#...', '....###....'
  ]
  var flower = ['....#....', '.#..#..#.', '..#...#..', '....#....', '##.###.##', '....#....', '..#...#..', '.#..#..#.', '....#....']
  var book = ['.###...###.', '#...#.#...#', '#....#....#', '#.##.#.##.#', '#....#....#', '#.##.#.##.#', '#....#....#', '.####.####.', '.....#.....']
  var whale = ['...#.#........', '..#.#.#.......', '....#.........', '...#####...#.#', '.########..###', '###.######..#.', '###########.#.', '.##.....####..', '..#####.......']
  var bubble = ['.##.', '#..#', '#..#', '.##.']
  var star = ['....#....', '....#....', '...###...', '..#####..', '#########', '..#####..', '...###...', '....#....', '....#....']
  var pair = ['..#......', '.###.....', '#####....', '.###..#..', '..#..###.', '......#..']

  var accents = {
    original: [1, 1, 1],
    kimi: [0.77, 0.76, 1],
    glm: [0.57, 0.75, 0.94],
    folia: [0.44, 0.7, 1],
    chatgpt: [0.82, 0.74, 1],
    claude: [1, 0.59, 0.29],
    deepseek: [0.36, 0.79, 1],
    gemini: [0.94, 0.53, 1]
  }
  var motifs = {
    folia: [music, note], chatgpt: [knot, crystal], claude: [book, flower], deepseek: [whale, bubble],
    gemini: [star, pair], kimi: [crescent, prism], glm: [bell, sleep]
  }

  /** 块元素艺术画进网格，每格两行点阵，强调色沿图案向下渐隐。 */
  function stamp(g, x, y, art, light) {
    for (var row = 0; row < art.length; row += 2) {
      for (var col = 0; col < art[row].length; col += 1) {
        var block = (art[row][col] === '#' ? 1 : 0) + (art[row + 1] && art[row + 1][col] === '#' ? 2 : 0)
        if (block) g.put(x + col, y + row / 2, String.fromCharCode(252 + block), light, 1 - row / art.length * 0.5)
      }
    }
  }

  function decorate(g, s, character) {
    if (character === 'original' || !motifs[character]) return
    var large = motifs[character][0]
    var small = motifs[character][1]
    var t = s.t
    var cam = s.cam
    var drift = s.scene === 0 ? t * 1.7 : cam * 0.15
    var high = Math.ceil(g.rows * 0.37)
    for (var i = 0; i < 2; i += 1) {
      var x = Math.round(g.cols * (i ? 0.85 : 0.15) - large[0].length / 2)
      var y = high + Math.round(1 + Math.sin(t * 0.85 + i * 3))
      if (s.scene === 2) {
        for (var row = high; row < y + 3; row += 1) g.put(x + 4, row, '|', 0.58, 1)
      }
      stamp(g, x, y + (s.scene === 2 ? 3 : 0), i ? small : large, 0.76)
    }
    var count = Math.ceil(g.cols / 26)
    for (var k = 0; k < count; k += 1) {
      var px = Math.floor(((k + 0.5) / count * g.cols - drift % g.cols + g.cols) % g.cols)
      var rise = (noise(k, 45) + t * 0.06) % 1
      var py = Math.floor(g.rows * (0.79 - 0.26 * rise))
      if (Math.abs(px - s.x) < g.cols * 0.12 + 6) continue
      var pulse = 0.5 + 0.16 * Math.sin(t * 2 + k)
      if (character === 'claude' && s.scene !== 0) {
        var bottom = g.floor + 1
        for (var j = 0; j < 3; j += 1) g.put(px + 4, bottom - j, '|', 0.45, 1)
        stamp(g, px, bottom - 7, flower, pulse)
      } else if (character === 'folia') {
        var bounce = Math.round(2 * Math.sin(t * 3 + k))
        stamp(g, px, Math.floor(g.rows * (0.56 + noise(k, 2) * 0.1)) + bounce, k % 3 ? note : music, pulse)
      } else if (character === 'glm') {
        stamp(g, px, py, sleep, Math.sin(rise * Math.PI) * 0.65)
      } else if (character === 'deepseek') {
        stamp(g, px, py, bubble, Math.sin(rise * Math.PI) * 0.65)
      } else {
        stamp(g, px, Math.round(g.rows * (0.55 + noise(k, 2) * 0.11) + Math.sin(t + k)), small, pulse)
      }
    }
  }

  window.FoliaTuneDecorations = {
    accents: accents,
    note: note,
    star: star,
    crescent: crescent,
    stamp: stamp,
    decorate: decorate
  }
})()
