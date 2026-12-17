// 调谐显示层：移植自 folia-major src/components/visualizer/tune/display.ts
// 单个 Pixi 四边形采样网格与等宽字形图集；块元素绕过字体光栅化。
(function () {
  'use strict'

  var Decorations = window.FoliaTuneDecorations
  var Actor = window.FoliaTuneActor

  var vertex = [
    'in vec2 aPosition;',
    'out vec2 vUV;',
    'void main() {',
    '    vUV = aPosition;',
    '    gl_Position = vec4(aPosition * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);',
    '}'
  ].join('\n')

  var fragment = [
    'in vec2 vUV;',
    'out vec4 finalColor;',
    'uniform sampler2D uCells;',
    'uniform sampler2D uAtlas;',
    'uniform vec4 uStyle;',
    'uniform vec3 uPaper;',
    'uniform vec3 uInk;',
    'uniform vec3 uAccent;',
    'uniform float uPrism;',
    'uniform float uWeight;',
    '',
    'float block(float code, float y) {',
    '    if (code < 253.) return 0.;',
    '    return code > 254. ? 1. : (code > 253. ? step(0.5, y) : 1. - step(0.5, y));',
    '}',
    'void main() {',
    '    vec2 p = vUV * uStyle.xy;',
    '    vec2 local = fract(p);',
    '    vec3 cell = texture(uCells, (floor(p) + 0.5) / uStyle.xy).rgb;',
    '    float code = floor(cell.r * 255. + 0.5);',
    '    float a = cell.g * (code > 252. ? block(code, local.y)',
    '        : texture(uAtlas, vec2((code + local.x) / 128., local.y)).a);',
    '    // 只伸宽或收窄连续位图笔画的右缘。',
    '    if (cell.b == 0. && uWeight > 0. && local.x < uWeight && p.x >= 1.) {',
    '        vec3 prev = texture(uCells, (floor(p) + vec2(-0.5, 0.5)) / uStyle.xy).rgb;',
    '        if (prev.b == 0.) a = max(a, prev.g * block(floor(prev.r * 255. + 0.5), local.y));',
    '    } else if (cell.b == 0. && code > 252. && uWeight < 0. && local.x > 1. + uWeight) {',
    '        vec3 next = texture(uCells, (floor(p) + vec2(1.5, 0.5)) / uStyle.xy).rgb;',
    '        a *= next.b == 0. ? block(floor(next.r * 255. + 0.5), local.y) : 0.;',
    '    }',
    '    // 纸张与墨色取主题背景色与主色；浅纸上强调色压暗。',
    '    vec3 accent = mix(uAccent, uAccent * 0.55, uStyle.z);',
    '    if (uPrism > 0.5 && cell.b > 0.) {',
    '        accent = mix(vec3(0.35, 0.88, 1.), vec3(1., 0.53, 0.93), smoothstep(0.56, 1., cell.b));',
    '        accent *= 1. - uStyle.z * 0.45;',
    '    }',
    '    vec3 ink = mix(uInk, accent, min(1., cell.b * 1.2));',
    '    finalColor = mix(vec4(uPaper, 1.) * (1. - uStyle.w), vec4(ink, 1.), a);',
    '}'
  ].join('\n')

  function sheet(width, height, willReadFrequently) {
    var canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    var ctx = canvas.getContext('2d', { willReadFrequently: Boolean(willReadFrequently) })
    if (!ctx) throw new Error('Canvas 2D unavailable')
    return ctx
  }

  function display(pixi, app, grid, weight) {
    var atlas = sheet(128 * 12, 24)
    atlas.font = String(weight) + ' 20px Consolas, monospace'
    atlas.textBaseline = 'middle'
    atlas.textAlign = 'center'
    for (var c = 33; c < 127; c += 1) atlas.fillText(String.fromCharCode(c), c * 12 + 6, 12, 12)
    var glyphs = new pixi.CanvasSource({ resource: atlas.canvas })
    var cells = new pixi.BufferImageSource({
      resource: grid.data, width: grid.cols, height: grid.rows, format: 'rgba8unorm', scaleMode: 'nearest'
    })
    var style = new Float32Array([grid.cols, grid.rows, 0, 0])
    var paper = new Float32Array(3)
    var ink = new Float32Array(3)
    var accent = new Float32Array(3)
    var uniforms = new pixi.UniformGroup({
      uPrism: { value: 0, type: 'f32' },
      uPaper: { value: paper, type: 'vec3<f32>' },
      uInk: { value: ink, type: 'vec3<f32>' },
      uAccent: { value: accent, type: 'vec3<f32>' },
      uStyle: { value: style, type: 'vec4<f32>' },
      uWeight: { value: (weight - 500) / 1000, type: 'f32' }
    })
    var geometry = new pixi.Geometry({
      attributes: { aPosition: [0, 0, 1, 0, 1, 1, 0, 1] },
      indexBuffer: [0, 1, 2, 0, 2, 3]
    })
    var shader = new pixi.Shader({
      glProgram: pixi.GlProgram.from({ vertex: vertex, fragment: fragment, name: 'tune' }),
      resources: { uCells: cells, uAtlas: glyphs, uniforms: uniforms }
    })
    var mesh = new pixi.Mesh({ geometry: geometry, shader: shader })
    // 浅纸上的描边需要读回像素：留在 CPU 上
    var ctx = sheet(48, 48, true)
    var texture = new pixi.Texture({ source: new pixi.CanvasSource({ resource: ctx.canvas, scaleMode: 'nearest' }) })
    var sprite = new pixi.Sprite(texture)
    var front = new pixi.Container()
    app.stage.addChild(mesh, sprite, front)
    return {
      /** 歌词精灵挂这里，在景物与角色之上。 */
      front: front,
      /** 上传网格并重画角色：每个场景帧一次。 */
      draw: function (s, beat, colors, transparent, character) {
        style[2] = Number(colors.light)
        style[3] = Number(transparent)
        paper.set(colors.paper)
        ink.set(colors.ink)
        uniforms.uniforms.uPrism = Number(character === 'gemini')
        accent.set(Decorations.accents[character] || Decorations.accents.original)
        uniforms.update()
        cells.update()
        var rim
        if (colors.light) {
          var inkRgb = colors.ink.map(function (c) { return Math.round(c * 255) }).join(' ')
          rim = 'rgb(' + inkRgb + ' / 0.4)'
        }
        var anchor = Actor.paintActor(ctx, s, beat, character, rim)
        texture.source.update()
        var width = app.screen.width
        var height = app.screen.height
        sprite.scale.set(Math.min(width, height) / 115)
        sprite.anchor.set(0.5, anchor / 48)
        sprite.position.set(Math.round(s.x * width / grid.cols), Math.round(s.y * height / grid.rows))
      },
      destroy: function () {
        if (mesh.destroyed) return
        front.destroy({ children: true })
        sprite.destroy()
        texture.destroy(true)
        mesh.destroy()
        geometry.destroy(true)
        shader.destroy()
        cells.destroy()
        glyphs.destroy()
      }
    }
  }

  window.FoliaTuneDisplay = { display: display }
})()
