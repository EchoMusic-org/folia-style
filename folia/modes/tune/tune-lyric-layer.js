// 调谐歌词横幅精灵层：移植自 folia-major src/components/visualizer/tune/lyricLayer.ts
// 横幅以精灵叠在角色网格之上。网格只按场景帧率重绘、整格移动；横幅每帧按小数位置滑动，所以飘动平滑。
// 横幅按真实颜色（墨色、关键字色）用整块不透明像素画好、最近邻采样，关键字边缘和其他字一样锐利；
// 只有尚未唱到的部分通过精灵透明度淡出。
(function () {
  'use strict'

  var SCALE = 4

  function css(color) {
    return '#' + color.toString(16).padStart(6, '0')
  }

  function paintBanner(item, height, weight, tones) {
    var rows = 2 * height
    var canvas = document.createElement('canvas')
    canvas.width = Math.max(1, item.width * SCALE + SCALE)
    canvas.height = Math.max(1, rows * SCALE)
    var ctx = canvas.getContext('2d')
    if (!ctx) return canvas
    var colors = tones.of(item)
    ctx.fillStyle = css(tones.ink)
    // 粗体主题伸宽每笔的右缘，细体收窄左缘，与网格着色器一致
    var extend = Math.round(weight * SCALE)
    item.letters.forEach(function (letter, i) {
      if (colors) ctx.fillStyle = css(colors[i])
      var on = new Set()
      var bits = []
      for (var p = 0; p < letter.glyph.pixels.length; p += 1) {
        var px = letter.glyph.pixels[p]
        var code = px[2].charCodeAt(0)
        if (code !== 254) bits.push([px[0], px[1] * 2])
        if (code !== 253) bits.push([px[0], px[1] * 2 + 1])
      }
      for (var bi = 0; bi < bits.length; bi += 1) on.add(bits[bi][0] + ',' + bits[bi][1])
      for (var bj = 0; bj < bits.length; bj += 1) {
        var bx = bits[bj][0]
        var by = bits[bj][1]
        var end = !on.has((bx + 1) + ',' + by)
        var width = end ? Math.max(1, SCALE + extend) : SCALE
        ctx.fillRect((letter.offset + bx) * SCALE, by * SCALE, width, SCALE)
      }
    })
    return canvas
  }

  function lyricLayer(pixi, parent) {
    var layer = new pixi.Container()
    parent.addChild(layer)
    var slots = new Map()
    var weight = 0
    var tones = { key: '', ink: 0xffffff, of: function () { return null } }

    function release(slot) {
      // 销毁精灵会丢掉纹理引用，所以先把纹理取出来
      var pieces = [slot.sung.texture, slot.rest.texture]
      slot.sung.destroy()
      slot.rest.destroy()
      for (var i = 0; i < pieces.length; i += 1) pieces[i].destroy(false)
      slot.base.destroy(true)
    }

    function slotFor(item, height) {
      var slot = slots.get(item)
      if (slot) return slot
      var source = new pixi.CanvasSource({ resource: paintBanner(item, height, weight, tones), scaleMode: 'nearest' })
      var base = new pixi.Texture({ source: source })
      // dynamic：精灵只跟随 dynamic 纹理的 frame 变化；否则会一直停在最初的 UV 上
      var piece = function () {
        return new pixi.Texture({
          source: source,
          frame: new pixi.Rectangle(0, 0, source.width, source.height),
          dynamic: true
        })
      }
      slot = { item: item, sung: new pixi.Sprite(piece()), rest: new pixi.Sprite(piece()), base: base, used: false }
      layer.addChild(slot.sung, slot.rest)
      slots.set(item, slot)
      return slot
    }

    function crop(sprite, from, to) {
      var texture = sprite.texture
      var width = Math.max(0, to - from) * SCALE
      sprite.visible = width > 0
      if (!sprite.visible) return
      if (texture.frame.x !== from * SCALE || texture.frame.width !== width) {
        texture.frame.x = from * SCALE
        texture.frame.width = width
        texture.update()
      }
    }

    return {
      /** 字重同网格着色器的笔画调整；改变会重画所有横幅。 */
      setWeight: function (next) {
        if (next === weight) return
        weight = next
        this.clear()
      },
      draw: function (layout, height, cellWidth, cellHeight, colors) {
        if (colors.key !== tones.key) this.clear()
        tones = colors
        slots.forEach(function (slot) { slot.used = false })
        for (var i = 0; i < layout.length; i += 1) {
          var entry = layout[i]
          var item = entry.item
          var left = entry.left
          var lit = entry.lit
          var light = entry.light
          var slot = slotFor(item, height)
          slot.used = true
          // 高亮在第一个尚未唱到的字形处结束，以整字切分
          var split = lit < 0 ? 0 : lit >= item.letters.length ? item.width + 1 : item.letters[lit].offset
          var x = left * cellWidth
          var scaleX = cellWidth / SCALE
          var scaleY = cellHeight / 2 / SCALE
          var pairs = [
            [slot.sung, 0, split, 1],
            [slot.rest, split, item.width + 1, light]
          ]
          for (var p = 0; p < pairs.length; p += 1) {
            var sprite = pairs[p][0]
            var from = pairs[p][1]
            var to = pairs[p][2]
            var alpha = pairs[p][3]
            crop(sprite, from, to)
            sprite.scale.set(scaleX, scaleY)
            sprite.position.set(x + from * cellWidth, item.y * cellHeight)
            sprite.alpha = alpha
          }
        }
        var doomed = []
        slots.forEach(function (slot, item) {
          if (!slot.used) doomed.push([item, slot])
        })
        for (var d = 0; d < doomed.length; d += 1) {
          release(doomed[d][1])
          slots.delete(doomed[d][0])
        }
      },
      clear: function () {
        slots.forEach(function (slot) { release(slot) })
        slots = new Map()
      },
      destroy: function () {
        this.clear()
        layer.destroy()
      }
    }
  }

  window.FoliaTuneLyricLayer = { lyricLayer: lyricLayer }
})()
