// 米偌「雾笺 · 雪夜街道」轻量背景层：移植自 folia-major src/components/visualizer/miro/MiroSnowNight.tsx
// 与其直接依赖的小模块：nebbiaGlUtils.ts（compileShader/startProgram/checkLinked）、nebbiaSnowFall.ts（远/中两层雪）、
// FLAKE_FLOATS=10（雪花 pack 步长常量）。街景 GLSL 取自本目录 miro-snow-glsl.js（新版，含雪地/雪人分支），
// 主题色板复用 FoliaNebbiaCore.resolveNebbiaPalette（与上游 resolveNebbiaPalette(theme, 'none') 同值）。
// 只取雾笺的一层模糊街景和远、中景飘雪，不建玻璃、字形遮罩、楼群缓存（uBldOn 恒 false 走着色器现场楼群计算），
// 雪花用 2D 圆点画在独立 canvas 上；WebGL2 不可用或着色器失败时退化为 #172236 底色 + 渐变遮罩 + 飘雪，不影响歌词。
(function () {
  'use strict'

  var FLAKE_FLOATS = 10
  var speed = 0.55
  var ARRIVING_MARK = 'data-picture-arriving'

  // 两层雪参数（相对 1280×720 面积，k = H/1000），与上游 nebbiaSnowFall.ts LAYERS 一致
  var LAYERS = [
    { n: 240, r: [0.9, 1.7], vy: [45, 75], alpha: 0.3, p: 0.2, sway: [1, 3] },
    { n: 70, r: [2, 3.2], vy: [95, 140], alpha: 0.5, p: 0.55, sway: [2, 5] }
  ]

  function rand(a, b) { return a + Math.random() * (b - a) }
  function gustOf(wind) { return wind * (1 + 0.5 * (wind - 1)) }
  function slantOf(wind) { return -0.45 * Math.max(0, gustOf(wind)) }

  // 精简版 NebbiaSnowFall（避免加载 nebbia-snow.js 顶层对水滴/遮罩模块的依赖链）
  function createSnowFall(rows) {
    var layers = LAYERS.map(function () { return [] })
    var W = 0, H = 0, k = 1

    function make(li, y) {
      var spec = LAYERS[li]
      return {
        x: Math.random() * W, y: y, r: rand(spec.r[0], spec.r[1]) * k,
        rot: Math.random() * Math.PI * 2, spin: rand(-0.6, 0.6),
        row: Math.floor(Math.random() * rows), vy: rand(spec.vy[0], spec.vy[1]) * k,
        sa: rand(spec.sway[0], spec.sway[1]) * k, sf: rand(0.8, 1.6), sp: Math.random() * Math.PI * 2
      }
    }

    function resize(width, height) {
      W = width
      H = height
      k = H / 1000
      for (var i = 0; i < layers.length; i += 1) layers[i].length = 0
    }

    function count() { return layers[0].length + layers[1].length }

    function step(dt, amount, wind) {
      var slant = slantOf(wind), area = W * H / (1280 * 720), m = 20 * k
      for (var li = 0; li < LAYERS.length; li += 1) {
        var spec = LAYERS[li], list = layers[li]
        var want = Math.round(spec.n * amount * area)
        while (list.length < want) list.push(make(li, Math.random() * H))
        if (list.length > want) list.length = want
        for (var i = 0; i < list.length; i += 1) {
          var f = list[i]
          f.y += f.vy * dt
          f.x += f.vy * slant * dt
          f.rot += f.spin * dt
          if (f.y > H + m) {
            var fresh = make(li, -m)
            for (var key in fresh) f[key] = fresh[key]
          }
          if (f.x < -m) f.x += W + 2 * m
          else if (f.x > W + m) f.x -= W + 2 * m
        }
      }
    }

    function pack(out, t) {
      var o = 0
      for (var li = 0; li < LAYERS.length; li += 1) {
        var spec = LAYERS[li], list = layers[li]
        for (var i = 0; i < list.length; i += 1) {
          var f = list[i]
          out[o] = f.x + Math.sin(t * f.sf + f.sp) * f.sa
          out[o + 1] = f.y
          out[o + 2] = f.r
          out[o + 3] = f.rot
          out[o + 4] = 0
          out[o + 5] = f.row
          out[o + 6] = spec.alpha
          out[o + 7] = spec.p
          out[o + 8] = 1
          out[o + 9] = 1
          o += FLAKE_FLOATS
        }
      }
    }

    return { resize: resize, count: count, step: step, pack: pack }
  }

  // WebGL2 小工具（移植自 nebbiaGlUtils.ts / 插件 nebbia-gl.js 同名函数）
  function compileShader(gl, type, src) {
    var s = gl.createShader(type)
    gl.shaderSource(s, src)
    gl.compileShader(s)
    return s
  }

  function startProgram(gl, vs, fs, attribs) {
    var p = gl.createProgram()
    gl.attachShader(p, vs)
    gl.attachShader(p, fs)
    var keys = Object.keys(attribs)
    for (var i = 0; i < keys.length; i += 1) gl.bindAttribLocation(p, attribs[keys[i]], keys[i])
    gl.linkProgram(p)
    return p
  }

  function checkLinked(gl, p) {
    if (gl.getProgramParameter(p, gl.LINK_STATUS)) return
    var shaders = gl.getAttachedShaders(p) || []
    var logs = shaders.map(function (s) { return gl.getShaderInfoLog(s) }).filter(Boolean).join('\n')
    throw new Error('Miro snow street program: ' + gl.getProgramInfoLog(p) + (logs ? '\n' + logs : ''))
  }

  function createMiroSnow() {
    var rootEl = null
    var streetCanvas = null
    var snowCanvas = null
    var gl = null
    var snowCtx = null
    var fall = createSnowFall(1)
    var data = new Float32Array(0)
    var program = null
    var quad = null
    var dummyTex = null
    var uTime = null
    var uRes = null
    var colorUniforms = null
    var samplerUniforms = null
    var observer = null
    var frame = 0
    var destroyed = false
    var mounted = false
    var ready = false       // 街景 program 已完成链接与 uniform 初始化
    var settled = false     // 街景已就绪或已确定降级（供缩略图冻结等待）
    var latestTheme = null
    var previous = -Infinity
    var lastT = 74
    var latestFrozen = true

    function release() {
      if (frame) {
        try { window.cancelAnimationFrame(frame) } catch (e) { /* 忽略 */ }
        frame = 0
      }
      if (gl) {
        if (quad) { try { gl.deleteBuffer(quad) } catch (e) { /* 忽略 */ } }
        if (program) { try { gl.deleteProgram(program) } catch (e) { /* 忽略 */ } }
        if (dummyTex) { try { gl.deleteTexture(dummyTex) } catch (e) { /* 忽略 */ } }
      }
      quad = null
      program = null
      dummyTex = null
      uTime = null
      uRes = null
      colorUniforms = null
      samplerUniforms = null
      ready = false
    }

    function applyPalette() {
      if (!gl || !ready || !colorUniforms) return
      var theme = latestTheme || {}
      var Core = window.FoliaNebbiaCore
      var palette = Core.resolveNebbiaPalette(theme)
      gl.useProgram(program)
      gl.uniform3fv(colorUniforms.sky0, palette.sky0)
      gl.uniform3fv(colorUniforms.sky1, palette.sky1)
      gl.uniform3fv(colorUniforms.la, palette.la)
      gl.uniform3fv(colorUniforms.lb, palette.lb)
      gl.uniform3fv(colorUniforms.lc, palette.lc)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }

    // 画一帧街景与飘雪；force 供 resize / renderForFreeze / 主题刷新跳过 30fps 节流
    function draw(t, frozen, force) {
      if (destroyed || !mounted || !snowCanvas || !snowCtx) return
      if (typeof t === 'number' && Number.isFinite(t)) lastT = t
      if (typeof frozen === 'boolean') latestFrozen = frozen
      var drawT = latestFrozen ? 74 : lastT
      var dt = drawT - previous
      if (!force && Math.abs(dt) < 1 / 30) return
      previous = drawT
      if (gl && quad && ready && !gl.isContextLost()) {
        gl.useProgram(program)
        gl.uniform1f(uTime, drawT)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      fall.step(dt > 0 && dt < 0.25 ? dt : 0, 1, speed)
      var end = fall.count() * FLAKE_FLOATS
      if (data.length < end) data = new Float32Array(end)
      fall.pack(data, drawT)
      snowCtx.clearRect(0, 0, snowCanvas.width, snowCanvas.height)
      snowCtx.fillStyle = '#fff'
      for (var i = 0; i < end; i += FLAKE_FLOATS) {
        snowCtx.globalAlpha = data[i + 6]
        snowCtx.beginPath()
        snowCtx.arc(data[i], data[i + 1], data[i + 2], 0, Math.PI * 2)
        snowCtx.fill()
      }
      snowCtx.globalAlpha = 1
    }

    function resize() {
      if (destroyed || !mounted || !streetCanvas || !snowCanvas) return
      var w = streetCanvas.clientWidth
      var h = streetCanvas.clientHeight
      if (!w || !h) return
      var scale = Math.min(0.25, 384 / w, 216 / h)
      streetCanvas.width = Math.max(1, Math.round(w * scale))
      streetCanvas.height = Math.max(1, Math.round(h * scale))
      if (gl && quad && !gl.isContextLost()) {
        gl.viewport(0, 0, streetCanvas.width, streetCanvas.height)
        if (program) {
          gl.useProgram(program)
          gl.uniform2f(uRes, w, h)
        }
      }
      var ratio = Math.min(1, 1440 / w, 900 / h)
      snowCanvas.width = Math.max(1, Math.round(w * ratio))
      snowCanvas.height = Math.max(1, Math.round(h * ratio))
      fall.resize(snowCanvas.width, snowCanvas.height)
      previous = -Infinity
      draw(lastT, latestFrozen, true)
    }

    function setup(linked) {
      if (!gl) return
      try {
        checkLinked(gl, linked)
        gl.useProgram(linked)
        quad = gl.createBuffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, quad)
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
        gl.enableVertexAttribArray(0)
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

        // 建一张 1×1 占位纹理给 uBld0..uBld5 采样器（uBldOn=false 分支不会采样，绑定只为驱动层干净）
        dummyTex = gl.createTexture()
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, dummyTex)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]))
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)

        var uniform = function (name) { return gl.getUniformLocation(linked, name) }
        uTime = uniform('uTime')
        uRes = uniform('uRes')
        colorUniforms = { sky0: uniform('uSky0'), sky1: uniform('uSky1'), la: uniform('uLa'), lb: uniform('uLb'), lc: uniform('uLc') }
        samplerUniforms = ['uBld0', 'uBld1', 'uBld2', 'uBld3', 'uBld4', 'uBld5'].map(uniform)
        for (var i = 0; i < samplerUniforms.length; i += 1) {
          if (samplerUniforms[i]) gl.uniform1i(samplerUniforms[i], 0)
        }

        gl.uniform1f(uniform('uFogB'), 0.048)
        gl.uniform1f(uniform('uBus'), speed)
        gl.uniform1f(uniform('uNeon'), 1)
        gl.uniform1f(uniform('uSnowNight'), 1)
        gl.uniform1f(uniform('uSnowLight'), 0.18)
        gl.uniform1i(uniform('uScenery'), 1 | 2 | 4 | 8)
        gl.uniform1f(uniform('uSpotI'), 0)
        ready = true
        streetCanvas.style.visibility = 'visible'
        rootEl.setAttribute('data-snow-state', 'ready')
      } catch (error) {
        release()
        settled = true
        if (rootEl) rootEl.setAttribute('data-snow-state', 'fallback')
        console.warn('[Folia][miro] 雪夜街景不可用，退回底色与飘雪', error)
      }
    }

    function restore() {
      streetCanvas.style.visibility = 'hidden'
      ready = false
      settled = false
      if (rootEl) rootEl.setAttribute('data-snow-state', 'loading')
      resize()
      if (!gl || gl.isContextLost()) {
        settled = true
        if (rootEl) rootEl.setAttribute('data-snow-state', 'fallback')
        return
      }
      var Shaders = window.FoliaMiroSnowGlsl
      if (!Shaders || !Shaders.NEBBIA_VS || !Shaders.NEBBIA_FOG_FS) {
        settled = true
        if (rootEl) rootEl.setAttribute('data-snow-state', 'fallback')
        return
      }
      var parallel = gl.getExtension('KHR_parallel_shader_compile')
      var vs = compileShader(gl, gl.VERTEX_SHADER, Shaders.NEBBIA_VS)
      var fs = compileShader(gl, gl.FRAGMENT_SHADER, Shaders.NEBBIA_FOG_FS)
      var linked = startProgram(gl, vs, fs, { aPos: 0 })
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      program = linked
      streetCanvas.setAttribute(ARRIVING_MARK, '')

      // 非阻塞冷编：KHR_parallel_shader_compile 轮询完成后再查链接，期间先画雪和歌词
      var paintStreet = function () {
        if (destroyed || !gl || gl.isContextLost()) return
        if (parallel && !gl.getProgramParameter(linked, parallel.COMPLETION_STATUS_KHR)) {
          frame = window.requestAnimationFrame(paintStreet)
          return
        }
        frame = 0
        setup(linked)
        resize()
        applyPalette()
        streetCanvas.removeAttribute(ARRIVING_MARK)
        settled = true
      }
      paintStreet()
    }

    function onContextLost(event) {
      if (event && event.preventDefault) event.preventDefault()
      if (streetCanvas) streetCanvas.style.visibility = 'hidden'
      release()
      settled = true
      if (rootEl) rootEl.setAttribute('data-snow-state', 'lost')
    }

    function onContextRestored() {
      release()
      restore()
    }

    function mount(parentEl) {
      if (destroyed || mounted || !parentEl) return
      mounted = true
      var doc = parentEl.ownerDocument || document
      rootEl = doc.createElement('div')
      rootEl.setAttribute('aria-hidden', 'true')
      rootEl.setAttribute('data-snow-state', 'loading')
      rootEl.style.cssText = 'position:absolute;inset:0;z-index:0;overflow:hidden;pointer-events:none;background:#172236'

      streetCanvas = doc.createElement('canvas')
      streetCanvas.className = 'fm-snow-street'
      streetCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;opacity:0.7;visibility:hidden;display:block'

      var veil = doc.createElement('div')
      // 上游 Tailwind 色值原样（#fff1d840 / #17223633 / #101a3080，0%/50%/100% 停靠点）
      veil.style.cssText = 'position:absolute;inset:0;pointer-events:none;background:linear-gradient(to bottom, #fff1d840 0%, #17223633 50%, #101a3080 100%)'

      snowCanvas = doc.createElement('canvas')
      snowCanvas.className = 'fm-snow-flakes'
      snowCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'

      rootEl.appendChild(streetCanvas)
      rootEl.appendChild(veil)
      rootEl.appendChild(snowCanvas)
      parentEl.appendChild(rootEl)

      snowCtx = snowCanvas.getContext('2d')
      try {
        gl = streetCanvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true })
      } catch (e) {
        gl = null
      }

      streetCanvas.addEventListener('webglcontextlost', onContextLost)
      streetCanvas.addEventListener('webglcontextrestored', onContextRestored)
      restore()

      if (window.ResizeObserver) {
        observer = new window.ResizeObserver(function () { resize() })
        try { observer.observe(streetCanvas) } catch (e) { observer = null }
      }
      resize()
    }

    function setTheme(theme) {
      latestTheme = theme
      if (ready) applyPalette()
    }

    function isSettled() {
      return settled
    }

    function destroy() {
      if (destroyed) return
      destroyed = true
      release()
      if (observer) {
        try { observer.disconnect() } catch (e) { /* 忽略 */ }
        observer = null
      }
      if (streetCanvas) {
        streetCanvas.removeEventListener('webglcontextlost', onContextLost)
        streetCanvas.removeEventListener('webglcontextrestored', onContextRestored)
      }
      if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl)
      // 画布脱离 DOM 后释放 WebGL 上下文配额（对齐上游与 frozen-picture 约定）
      if (gl && !gl.isContextLost()) {
        try {
          var ext = gl.getExtension('WEBGL_lose_context')
          if (ext) ext.loseContext()
        } catch (e) { /* 忽略 */ }
      }
      rootEl = null
      streetCanvas = null
      snowCanvas = null
      snowCtx = null
      gl = null
      mounted = false
    }

    return {
      mount: mount,
      setTheme: setTheme,
      draw: draw,
      resize: resize,
      isSettled: isSettled,
      destroy: destroy
    }
  }

  window.FoliaMiroSnow = {
    createMiroSnow: createMiroSnow,
    createSnowFall: createSnowFall,
    FLAKE_FLOATS: FLAKE_FLOATS
  }
})()
