// 调谐网格：移植自 folia-major src/components/visualizer/tune/grid.ts
// RGBA8 单元纹理：可打印 ASCII 用码点，块元素用最后三个码点（252..254）。
(function () {
  'use strict'

  function Grid(cols, rows) {
    this.cols = cols
    this.rows = rows
    this.data = new Uint8Array(cols * rows * 4)
    this.floor = Math.floor(rows * 0.74)
    this.horizon = Math.floor(rows * 0.56)
  }

  Grid.prototype.put = function (x, y, char, light, accent) {
    if (accent === undefined) accent = 0
    if (x < 0 || x >= this.cols || y < 0 || y >= this.rows) return
    var i = (y * this.cols + x) * 4
    this.data[i] = char.charCodeAt(0)
    this.data[i + 1] = Math.min(255, Math.max(0, light * 255))
    this.data[i + 2] = accent * 255
    this.data[i + 3] = 255
  }

  Grid.prototype.art = function (x, bottom, lines, light) {
    if (light === undefined) light = 0.65
    var self = this
    lines.forEach(function (line, row) {
      for (var i = 0; i < line.length; i++) self.put(x + i, bottom + row + 1 - lines.length, line[i], light)
    })
  }

  Grid.prototype.wipe = function (previous, progress) {
    for (var y = 0; y < this.rows; y++) {
      for (var x = 0; x < this.cols; x++) {
        if (noise(Math.floor(x / 3), y) * 0.35 + y / this.rows * 0.65 < progress) continue
        var i = (y * this.cols + x) * 4
        this.data[i] = previous.data[i]
        this.data[i + 1] = previous.data[i + 1]
        this.data[i + 2] = previous.data[i + 2]
        this.data[i + 3] = previous.data[i + 3]
      }
    }
  }

  // 整数空间噪声：镜头平移时仍锚定在景物上
  function noise(x, y) {
    var n = Math.imul(x, 374761393) + Math.imul(y, 668265263)
    n = Math.imul(n ^ (n >>> 13), 1274126177)
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296
  }

  function terrain(x, seed) {
    var i = Math.floor(x)
    var f = x - i
    var a = noise(i, seed)
    return a + (noise(i + 1, seed) - a) * f * f * (3 - 2 * f)
  }

  window.FoliaTuneGrid = { Grid: Grid, noise: noise, terrain: terrain }
})()
