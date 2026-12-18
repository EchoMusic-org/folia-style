// 照片墙单画布 WebGPU：入口负责能力提示，本模块不创建任何渲染回退
(function () {
  'use strict'

  if (window.FoliaWallGPU) return

  var documents = new WeakMap()
  var FLOATS = 32
  var STRIDE = FLOATS * 4
  var CONCURRENCY = 6
  var QUALITIES = {
    ultra: { edge: 512, dpr: 2, cache: 512, prefetch: 256 },
    high: { edge: 448, dpr: 2, cache: 224 },
    medium: { edge: 384, dpr: 1.5, cache: 192 },
    low: { edge: 256, dpr: 1, cache: 160 },
    minimal: { edge: 192, dpr: 1, cache: 128 }
  }

  var SHADER = [
    'struct Frame { camera: mat4x4<f32>, viewport: vec4<f32> };',
    'struct Card {',
    '  rect: vec4<f32>, pose: vec4<f32>, uvRect: vec4<f32>, image: vec4<f32>,',
    '  radial: vec4<f32>, baseA: vec4<f32>, baseB: vec4<f32>, effect: vec4<f32>',
    '};',
    '@group(0) @binding(0) var<uniform> frame: Frame;',
    '@group(0) @binding(1) var<storage, read> cards: array<Card>;',
    '@group(0) @binding(2) var coverSampler: sampler;',
    '@group(0) @binding(3) var covers: texture_2d_array<f32>;',
    'struct VertexOut {',
    '  @builtin(position) position: vec4<f32>,',
    '  @location(0) local: vec2<f32>,',
    '  @location(1) @interpolate(flat) index: u32',
    '};',
    '@vertex fn vertexMain(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> VertexOut {',
    '  var corners = array<vec2<f32>, 6>(',
    '    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),',
    '    vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0));',
    '  let card = cards[index];',
    // 在圆角边界外保留少量空间，让抗锯齿不会被四边形裁掉
    '  let local = (corners[vertex] - vec2<f32>(0.5)) * (card.rect.zw + vec2<f32>(2.0));',
    '  let world = vec4<f32>(card.rect.x + card.rect.z * 0.5 + local.x * cos(card.pose.y),',
    '    card.rect.y + card.rect.w * 0.5 + local.y, card.pose.x - local.x * sin(card.pose.y), 1.0);',
    '  let clip = frame.camera * world;',
    '  var out: VertexOut;',
    // CSS 相机的深度不适用于 WebGPU；保留真实透视 w，固定合法的裁剪深度
    '  out.position = vec4<f32>(clip.xy, 0.5 * clip.w, clip.w);',
    '  out.local = local;',
    '  out.index = index;',
    '  return out;',
    '}',
    '@fragment fn fragmentMain(input: VertexOut) -> @location(0) vec4<f32> {',
    '  let card = cards[input.index];',
    '  let size = card.rect.zw;',
    '  let radius = min(max(card.pose.z, 0.0), min(size.x, size.y) * 0.5);',
    '  let q = abs(input.local) - size * 0.5 + vec2<f32>(radius);',
    '  let distance = length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - radius;',
    '  let aa = max(fwidth(distance), 0.0001);',
    '  let alpha = 1.0 - smoothstep(-aa * 0.5, aa * 0.5, distance);',
    '  let uv = clamp(input.local / size + vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(1.0));',
    // CSS 角度从上方顺时针计量，渐变长度随长方形尺寸变化
    '  let direction = vec2<f32>(sin(card.effect.y), -cos(card.effect.y));',
    '  let span = max(dot(abs(direction), size), 0.0001);',
    '  let linear = clamp(dot((uv - vec2<f32>(0.5)) * size, direction) / span + 0.5, 0.0, 1.0);',
    '  let bottom = mix(card.baseA.rgb, card.baseB.rgb, linear);',
    '  let radialDistance = length((uv - vec2<f32>(0.2, 0.1)) / vec2<f32>(0.8, 0.9)) / sqrt(2.0);',
    '  let radialAlpha = card.radial.a * (1.0 - clamp(radialDistance / card.effect.z, 0.0, 1.0));',
    '  let placeholder = mix(bottom, card.radial.rgb, radialAlpha);',
    // 先按原始宽高比做 object-fit:cover，再映射到层内的居中子区域
    '  let ratio = card.image.x / (size.x / size.y);',
    '  let coverScale = vec2<f32>(min(1.0, 1.0 / ratio), min(1.0, ratio));',
    '  let coverUV = ((uv - vec2<f32>(0.5)) * coverScale + vec2<f32>(0.5)) * card.uvRect.xy + card.uvRect.zw;',
    '  let halfTexel = vec2<f32>(frame.viewport.z);',
    '  let sampleUV = clamp(coverUV, card.uvRect.zw + halfTexel, card.uvRect.zw + card.uvRect.xy - halfTexel);',
    '  let cover = textureSample(covers, coverSampler, sampleUV, i32(card.image.y));',
    '  let luminance = dot(cover.rgb, vec3<f32>(0.213, 0.715, 0.072));',
    '  let filtered = clamp(mix(vec3<f32>(luminance), cover.rgb, card.image.z) * card.image.w, vec3<f32>(0.0), vec3<f32>(1.0));',
    '  let color = mix(placeholder, filtered, cover.a * card.pose.w);',
    '  let shaded = mix(color, vec3<f32>(6.0 / 255.0, 0.0, 16.0 / 255.0), card.effect.x);',
    '  return vec4<f32>(shaded * alpha, alpha);',
    '}'
  ].join('\n')

  function errorOf(message, code, cause) {
    var error = new Error(message + (cause && cause.message ? '：' + cause.message : ''))
    error.code = code
    if (cause) error.cause = cause
    return error
  }

  function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value))
  }

  function number(value, fallback) {
    return typeof value === 'number' && isFinite(value) ? value : fallback
  }

  // 对齐 opacity/filter 使用的 cubic-bezier(.22,1,.36,1)，时间单位为毫秒
  function ease(value) {
    var x = clamp(value, 0, 1)
    if (x === 0 || x === 1) return x
    var t = x
    for (var i = 0; i < 7; i += 1) {
      var estimate = 0.66 * t + -0.24 * t * t + 0.58 * t * t * t
      var slope = 0.66 - 0.48 * t + 1.74 * t * t
      t = clamp(t - (estimate - x) / slope, 0, 1)
    }
    return 1 - Math.pow(1 - t, 3)
  }

  // 错误作用域在同一同步栈中入栈和出栈，避免多个渲染器的异步初始化互相串栈
  function checked(device, action) {
    var result
    var thrown
    var checks = []
    var pushed = 0
    try {
      var filters = ['internal', 'out-of-memory', 'validation']
      filters.forEach(function (filter) {
        device.pushErrorScope(filter)
        pushed += 1
      })
      result = action()
    } catch (error) {
      thrown = error
    }
    while (pushed > 0) {
      pushed -= 1
      try { checks.push(device.popErrorScope()) } catch (error) { thrown = thrown || error }
    }
    // 同时接住管线 Promise 的拒绝，不能等错误作用域结束才挂拒绝处理
    return Promise.all([Promise.resolve(result), Promise.all(checks)]).then(function (values) {
      if (thrown) throw thrown
      for (var i = 0; i < values[1].length; i += 1) {
        if (values[1][i]) throw errorOf('WebGPU 资源或命令验证失败', 'WALL_GPU_VALIDATION', values[1][i])
      }
      return values[0]
    })
  }

  function sharedFor(doc, view) {
    var shared = documents.get(doc)
    if (shared) return shared
    shared = { promise: null, device: null, error: null, listeners: new Set(), canvases: new WeakSet() }
    documents.set(doc, shared)

    function stop(error) {
      if (shared.error) return
      shared.error = error
      if (shared.device && shared.uncaptured) shared.device.removeEventListener('uncapturederror', shared.uncaptured)
      Array.from(shared.listeners).forEach(function (listener) { listener(error) })
      shared.listeners.clear()
    }

    shared.promise = Promise.resolve().then(function () {
      if (!view.navigator || !view.navigator.gpu) throw errorOf('当前环境不支持 WebGPU', 'WALL_GPU_UNSUPPORTED')
      return view.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
    }).then(function (adapter) {
      if (!adapter) throw errorOf('未找到可用的 WebGPU 适配器', 'WALL_GPU_UNSUPPORTED')
      var info = adapter.info || {}
      if (adapter.isFallbackAdapter || info.isFallbackAdapter) throw errorOf('照片墙不接受软件回退适配器', 'WALL_GPU_FALLBACK')
      shared.info = {
        cores: number(view.navigator.hardwareConcurrency, 0),
        memoryGb: number(view.navigator.deviceMemory, 0),
        renderer: info.description || [info.vendor, info.architecture, info.device].filter(Boolean).join(' ') || 'WebGPU',
        fallback: false
      }
      return adapter.requestDevice()
    }).then(function (device) {
      shared.device = device
      shared.uncaptured = function (event) {
        if (event.preventDefault) event.preventDefault()
        stop(errorOf('WebGPU 发生未捕获的设备错误', 'WALL_GPU_DEVICE_ERROR', event.error))
      }
      device.addEventListener('uncapturederror', shared.uncaptured)
      device.lost.then(function (info) {
        stop(errorOf('WebGPU 设备已丢失' + (info && info.message ? '：' + info.message : ''), 'WALL_GPU_LOST'))
      }, function (cause) {
        stop(errorOf('WebGPU 设备已丢失', 'WALL_GPU_LOST', cause))
      })
      return device
    }).catch(function (cause) {
      shared.error = cause.code ? cause : errorOf('WebGPU 设备初始化失败', 'WALL_GPU_INIT', cause)
      throw shared.error
    })
    return shared
  }

  function hsl(hue, saturation, lightness, alpha) {
    var h = ((hue % 360) + 360) % 360 / 60
    var s = clamp(saturation / 100, 0, 1)
    var l = clamp(lightness / 100, 0, 1)
    var c = (1 - Math.abs(2 * l - 1)) * s
    var x = c * (1 - Math.abs(h % 2 - 1))
    var values = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x]
    var m = l - c / 2
    return [values[0] + m, values[1] + m, values[2] + m, clamp(alpha, 0, 1)]
  }

  function parseGradient(text) {
    var colors = []
    var expression = /hsla?\(\s*([-+\d.]+)(?:deg)?\s*,\s*([-+\d.]+)%\s*,\s*([-+\d.]+)%(?:\s*,\s*([-+\d.]+))?\s*\)/gi
    var match
    while ((match = expression.exec(text)) && colors.length < 3) {
      colors.push(hsl(+match[1], +match[2], +match[3], match[4] === undefined ? 1 : +match[4]))
    }
    var angle = /linear-gradient\(\s*([-+\d.]+)deg/i.exec(text)
    var stop = /transparent\s+([\d.]+)%/i.exec(text)
    return {
      radial: colors[0] || [88 / 255, 98 / 255, 113 / 255, 0.66],
      baseA: colors[1] || [0.153, 0.165, 0.188, 1],
      baseB: colors[2] || [0.09, 0.1, 0.125, 1],
      angle: (angle ? number(+angle[1], 155) : 155) * Math.PI / 180,
      stop: stop ? clamp(number(+stop[1] / 100, 0.72), 0.01, 1) : 0.72
    }
  }

  function createRenderer(canvas, options, shared, device, view) {
    var context = null
    var configured = false
    var initialized = false
    var destroyed = false
    var fatal = null
    var cleaned = false
    var uniform = null
    var storage = null
    var capacity = 0
    var data = null
    var sampler = null
    var layout = null
    var pipeline = null
    var blank = null
    var pages = []
    var entries = new Map()
    var records = new Map()
    var gradients = new Map()
    var queue = []
    var inFlight = new Set()
    var epoch = 0
    var frameId = 0
    var lastNow = 0
    var quality = 'high'
    var edge = Math.min(QUALITIES.high.edge, device.limits.maxTextureDimension2D)
    var cacheLimit = QUALITIES.high.cache
    // LRU 上限约束闲置封面；当前绘制和预取的唯一封面必须驻留，不能因缓存已满永久变成占位
    var liveTextureLimit = cacheLimit
    var pageLayers = Math.min(32, device.limits.maxTextureArrayLayers)
    var allocatedLayers = 0
    var drawCalls = 0
    var instanceCount = 0
    var dpr = 1
    var axios = null
    var frameData = new Float32Array(20)
    var format

    function clock() {
      return view.performance && view.performance.now ? view.performance.now() : Date.now()
    }

    function releasePage(page) {
      if (!page || page.destroyed) return
      page.destroyed = true
      page.texture.destroy()
      page.bindGroup = null
      if (page !== blank) {
        allocatedLayers -= page.layers
        var index = pages.indexOf(page)
        if (index >= 0) pages.splice(index, 1)
      }
    }

    function releaseSlot(entry) {
      if (!entry.page) return
      var page = entry.page
      entry.page = null
      if (page.destroyed) return
      page.free.push(entry.layer)
      page.live -= 1
      if (!page.live) releasePage(page)
    }

    function discard(entry) {
      entry.cancelled = true
      if (entry.controller) entry.controller.abort()
      if (entry.timer) view.clearTimeout(entry.timer)
      entry.timer = null
      releaseSlot(entry)
      if (entries.get(entry.url) === entry) entries.delete(entry.url)
    }

    function resetTextures() {
      epoch += 1
      entries.forEach(discard)
      entries.clear()
      queue = []
      pages.slice().forEach(releasePage)
      allocatedLayers = 0
      // 已取消的解码仍计入并发，完成时关闭 bitmap，不能把旧任务当作已经结束
    }

    function cleanup() {
      if (cleaned) return
      cleaned = true
      shared.listeners.delete(fail)
      shared.canvases.delete(canvas)
      resetTextures()
      releasePage(blank)
      blank = null
      if (storage) storage.destroy()
      if (uniform) uniform.destroy()
      storage = null
      uniform = null
      data = null
      sampler = null
      pipeline = null
      layout = null
      gradients.clear()
      records.clear()
      if (configured && context) {
        try { context.unconfigure() } catch (error) { /* 设备丢失后允许取消配置失败 */ }
      }
      configured = false
      context = null
    }

    function fail(cause) {
      if (destroyed || fatal) return
      fatal = cause && cause.code ? cause : errorOf('WebGPU 照片墙渲染失败', 'WALL_GPU_RENDER', cause)
      cleanup()
      if (initialized && typeof options.onLost === 'function') {
        try { options.onLost(fatal) } catch (error) { /* 入口回调不能中断资源释放 */ }
      }
    }

    function alive() {
      if (fatal || shared.error) throw fatal || shared.error
      if (destroyed) throw errorOf('照片墙渲染器已销毁', 'WALL_GPU_DESTROYED')
    }

    function bindPage(page) {
      page.bindGroup = device.createBindGroup({
        layout: layout,
        entries: [
          { binding: 0, resource: { buffer: uniform } },
          { binding: 1, resource: { buffer: storage } },
          { binding: 2, resource: sampler },
          { binding: 3, resource: page.view }
        ]
      })
    }

    function makePage(size, layers, empty) {
      var page = { texture: null, view: null, bindGroup: null, layers: layers, free: [], live: 0, destroyed: false }
      try {
        page.texture = device.createTexture({
          label: empty ? '照片墙空页' : '照片墙封面页',
          size: { width: size, height: size, depthOrArrayLayers: layers },
          format: 'rgba8unorm',
          usage: view.GPUTextureUsage.TEXTURE_BINDING | view.GPUTextureUsage.COPY_DST | view.GPUTextureUsage.RENDER_ATTACHMENT
        })
        page.view = page.texture.createView({ dimension: '2d-array' })
        bindPage(page)
        for (var i = layers - 1; i >= 0; i -= 1) page.free.push(i)
        if (!empty) {
          pages.push(page)
          allocatedLayers += layers
        }
        return page
      } catch (error) {
        if (page.texture) page.texture.destroy()
        throw error
      }
    }

    function ensureStorage(count) {
      if (count <= capacity) return
      var maximum = Math.floor(Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize) / STRIDE)
      if (count > maximum) throw errorOf('照片墙实例数超出 WebGPU 缓冲区限制', 'WALL_GPU_LIMIT')
      var next = Math.min(maximum, Math.max(64, capacity * 2))
      while (next < count) next = Math.min(maximum, next * 2)
      var buffer = device.createBuffer({ label: '照片墙实例', size: next * STRIDE, usage: view.GPUBufferUsage.STORAGE | view.GPUBufferUsage.COPY_DST })
      var previous = storage
      storage = buffer
      capacity = next
      try {
        data = new Float32Array(next * FLOATS)
        if (blank) bindPage(blank)
        pages.forEach(bindPage)
      } finally {
        if (previous) previous.destroy()
      }
    }

    function reserve(entry) {
      var page = null
      for (var i = 0; i < pages.length; i += 1) {
        if (pages[i].free.length) { page = pages[i]; break }
      }
      if (!page && allocatedLayers >= cacheLimit) {
        var oldest = null
        entries.forEach(function (candidate) {
          if (candidate.page && !candidate.refs && candidate.status === 'ready' && (!oldest || candidate.used < oldest.used)) oldest = candidate
        })
        if (oldest) {
          discard(oldest)
          for (var j = 0; j < pages.length; j += 1) {
            if (pages[j].free.length) { page = pages[j]; break }
          }
        } else if (allocatedLayers >= liveTextureLimit) {
          return false
        }
      }
      if (!page) page = makePage(edge, Math.min(pageLayers, liveTextureLimit - allocatedLayers), false)
      entry.page = page
      entry.layer = page.free.pop()
      page.live += 1
      return true
    }

    function current(entry) {
      return !destroyed && !fatal && !shared.error && !entry.cancelled && entry.epoch === epoch && entry.refs > 0 && entries.get(entry.url) === entry
    }

    function cancellation() {
      return errorOf('封面请求已取消', 'WALL_GPU_CANCELLED')
    }

    function loadBlob(entry) {
      var node = typeof process !== 'undefined' && process.versions && process.versions.node
      entry.controller = new view.AbortController()
      entry.timer = view.setTimeout(function () { if (entry.controller) entry.controller.abort() }, 20000)
      // Electron 的 Node 网络使用已有 axios，不安装依赖，也不让 Node fetch 绕过宿主网络约定
      if (node) {
        if (!axios) {
          axios = view.axios || (typeof require === 'function' ? require('axios') : view.require && view.require('axios'))
          axios = axios && (axios.default || axios)
        }
        if (!axios || typeof axios.get !== 'function') throw errorOf('Node 环境缺少可用的 axios 封面网络接口', 'WALL_GPU_IMAGE_NETWORK')
        return axios.get(entry.url, { responseType: 'arraybuffer', signal: entry.controller.signal, timeout: 20000 }).then(function (response) {
          var headers = response.headers || {}
          var type = typeof headers.get === 'function' ? headers.get('content-type') : headers['content-type']
          return new view.Blob([response.data], { type: type || 'application/octet-stream' })
        })
      }
      if (typeof view.fetch !== 'function') throw errorOf('当前环境没有可用的封面网络接口', 'WALL_GPU_IMAGE_NETWORK')
      return view.fetch(entry.url, { signal: entry.controller.signal }).then(function (response) {
        if (!response.ok) throw errorOf('封面请求失败（' + response.status + '）', 'WALL_GPU_IMAGE_NETWORK')
        return response.blob()
      })
    }

    function closeBitmap(bitmap) {
      if (bitmap && typeof bitmap.close === 'function') bitmap.close()
    }

    function decode(blob, entry) {
      if (!current(entry)) throw cancellation()
      return view.createImageBitmap(blob, { premultiplyAlpha: 'none' }).then(function (original) {
        var width = original.width
        var height = original.height
        if (!current(entry) || !width || !height) {
          closeBitmap(original)
          throw cancellation()
        }
        var scale = Math.min(1, edge / width, edge / height)
        var w = Math.max(1, Math.round(width * scale))
        var h = Math.max(1, Math.round(height * scale))
        if (w === width && h === height) return { bitmap: original, width: w, height: h, aspect: width / height }
        // 等比缩小而非拉成正方形；不使用 DOM、WebGL 或 2D 画布进行绘制
        return Promise.resolve().then(function () {
          return view.createImageBitmap(original, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high', premultiplyAlpha: 'none' })
        }).then(function (resized) {
          closeBitmap(original)
          if (resized.width !== w || resized.height !== h) {
            closeBitmap(resized)
            throw errorOf('图片解码器没有执行等比缩放', 'WALL_GPU_IMAGE_DECODE')
          }
          return { bitmap: resized, width: w, height: h, aspect: width / height }
        }, function (error) {
          closeBitmap(original)
          throw error
        })
      })
    }

    function startJob(entry) {
      var decoded = null
      entry.status = 'loading'
      inFlight.add(entry)
      Promise.resolve().then(function () {
        if (!current(entry)) throw cancellation()
        return loadBlob(entry)
      }).then(function (blob) {
        if (entry.timer) view.clearTimeout(entry.timer)
        entry.timer = null
        return decode(blob, entry)
      }).then(function (image) {
        decoded = image
        if (!current(entry)) throw cancellation()
        var x = Math.floor((edge - image.width) / 2)
        var y = Math.floor((edge - image.height) / 2)
        entry.uv = [image.width / edge, image.height / edge, x / edge, y / edge]
        entry.aspect = image.aspect
        return checked(device, function () {
          device.queue.copyExternalImageToTexture(
            { source: image.bitmap },
            { texture: entry.page.texture, origin: [x, y, entry.layer], premultipliedAlpha: false },
            { width: image.width, height: image.height, depthOrArrayLayers: 1 }
          )
        }).catch(function (cause) {
          fail(cause.code ? cause : errorOf('WebGPU 封面上传失败', 'WALL_GPU_UPLOAD', cause))
          throw cause
        })
      }).then(function () {
        if (!current(entry)) throw cancellation()
        entry.status = 'ready'
        entry.readyAt = clock()
        entry.prefetchedReady = entry.drawRefs === 0
      }).catch(function () {
        // 网络/解码失败只是继续显示 GPU 渐变占位；GPU 错误由 fail 通知入口
        if (current(entry)) {
          releaseSlot(entry)
          entry.status = 'failed'
          entry.retryAt = clock() + 15000
        } else {
          discard(entry)
        }
      }).then(function () {
        if (decoded) closeBitmap(decoded.bitmap)
        if (entry.timer) view.clearTimeout(entry.timer)
        entry.timer = null
        entry.controller = null
        inFlight.delete(entry)
        pump()
      })
    }

    function pump() {
      if (destroyed || fatal || shared.error || !queue.length) return
      if (quality === 'ultra') {
        // 每帧优先真实绘制，其余按本帧传入的接近视口顺序预取
        queue.sort(function (a, b) {
          var priority = (b.drawRefs > 0 ? 1 : 0) - (a.drawRefs > 0 ? 1 : 0)
          return priority || (a.drawRefs > 0 ? 0 : a.prefetchOrder - b.prefetchOrder)
        })
        var waitingDraw = 0
        queue.forEach(function (entry) { if (current(entry) && entry.status === 'queued' && entry.drawRefs > 0) waitingDraw += 1 })
        var availableSoon = CONCURRENCY - inFlight.size
        inFlight.forEach(function (entry) { if (entry.cancelled) availableSoon += 1 })
        var preempt = Math.max(0, Math.min(CONCURRENCY, waitingDraw) - availableSoon)
        inFlight.forEach(function (entry) {
          if (preempt > 0 && current(entry) && entry.drawRefs === 0 && entry.status === 'loading') {
            discard(entry)
            preempt -= 1
          }
        })
        // abort 只发出取消信号，必须等任务收尾真实移出 inFlight 后才能启动可见任务
      }
      if (inFlight.size >= CONCURRENCY) return
      checked(device, function () {
        while (queue.length && inFlight.size < CONCURRENCY) {
          var entry = queue[0]
          if (!current(entry) || entry.status !== 'queued') { queue.shift(); continue }
          if (!reserve(entry)) break
          queue.shift()
          startJob(entry)
        }
      }).catch(fail)
    }

    function touch(url, isDraw) {
      if (!url) return null
      var entry = entries.get(url)
      if (!entry) {
        entry = { url: url, refs: 0, drawRefs: 0, prefetchOrder: 0, used: frameId, epoch: epoch, status: 'queued', page: null, layer: 0, uv: [1, 1, 0, 0], aspect: 1, readyAt: 0, prefetchedReady: false, cancelled: false }
        entries.set(url, entry)
        queue.push(entry)
      } else if (entry.status === 'failed' && clock() >= entry.retryAt) {
        entry.status = 'queued'
        queue.push(entry)
      }
      entry.refs += 1
      if (isDraw) entry.drawRefs += 1
      entry.used = frameId
      return entry
    }

    function gradient(text) {
      text = String(text || '')
      var value = gradients.get(text)
      if (value) gradients.delete(text)
      else value = parseGradient(text)
      gradients.set(text, value)
      if (gradients.size > 512) gradients.delete(gradients.keys().next().value)
      return value
    }

    function stateFor(item, entry, now, index) {
      var key = item.key === undefined ? index : item.key
      var state = records.get(key)
      var saturation = item.focused ? 1 : item.active ? 1.08 : 0.92
      var brightness = !item.focused && item.active ? 1.045 : 1
      var shade = item.active || item.focused ? 0 : 0.1
      var url = String(item.cover || '')
      if (!state) {
        state = { saturation: saturation, brightness: brightness, shade: shade, target: [saturation, brightness, shade], from: [saturation, brightness, shade], start: now, url: url, texture: null, fadeStart: now }
        records.set(key, state)
      }
      var t = ease((now - state.start) / 420)
      state.saturation = state.from[0] + (state.target[0] - state.from[0]) * t
      state.brightness = state.from[1] + (state.target[1] - state.from[1]) * t
      state.shade = state.from[2] + (state.target[2] - state.from[2]) * t
      if (state.target[0] !== saturation || state.target[1] !== brightness || state.target[2] !== shade) {
        state.from = [state.saturation, state.brightness, state.shade]
        state.target = [saturation, brightness, shade]
        state.start = now
      }
      if (state.url !== url) { state.url = url; state.texture = null }
      var texture = entry && entry.status === 'ready' ? entry : null
      if (state.texture !== texture) {
        state.texture = texture
        state.fadeStart = quality === 'ultra' && texture ? texture.readyAt : now
      }
      // 屏外已经完成上传的最高画质封面直接显示，其余加载仍保留原来的淡入
      state.fade = texture ? (quality === 'ultra' && texture.prefetchedReady ? 1 : ease((now - state.fadeStart) / 440)) : 0
      state.used = frameId
      return state
    }

    function writeCard(item, entry, now, index) {
      var offset = index * FLOATS
      var state = stateFor(item, entry, now, index)
      var ready = entry && entry.status === 'ready'
      // 强透视时屏内卡片可能超过全局渐变缓存上限，按数值记录缓存，避免每帧重新解析颜色
      if (!state.gradientColors || state.gradientText !== item.gradient) {
        state.gradientText = item.gradient
        state.gradientColors = gradient(item.gradient)
      }
      var colors = state.gradientColors
      data.set([number(item.x, 0), number(item.y, 0), Math.max(0.001, number(item.width, 1)), Math.max(0.001, number(item.height, 1))], offset)
      data.set([number(item.z, 0), number(item.turn, 0) * Math.PI / 180, number(item.radius, 14), state.fade], offset + 4)
      data.set(ready ? entry.uv : [1, 1, 0, 0], offset + 8)
      data.set([ready ? entry.aspect : 1, ready ? entry.layer : 0, state.saturation, state.brightness], offset + 12)
      data.set(colors.radial, offset + 16)
      data.set(colors.baseA, offset + 20)
      data.set(colors.baseB, offset + 24)
      data.set([state.shade, colors.angle, colors.stop, 0], offset + 28)
      return ready ? entry.page : blank
    }

    function render(camera, instances, settings) {
      if (destroyed || fatal) return false
      settings = settings || {}
      drawCalls = 0
      try {
        alive()
        var width = number(settings.width, canvas.clientWidth)
        var height = number(settings.height, canvas.clientHeight)
        if (!(width > 0 && height > 0)) return false
        var matrix = camera && camera.matrix
        if (!matrix || matrix.length !== 16) throw errorOf('照片墙相机必须提供 16 项列主序矩阵', 'WALL_GPU_CAMERA')
        // Geo.project 只读取 x/y/w 行；其屏幕平移未传 z，第三行可能为 NaN
        // 该行会被合法的 0.5*w 完全替换，不能据此拒绝实际 Geo.makeCamera 的矩阵
        for (var m = 0; m < 16; m += 1) {
          if (m % 4 !== 2 && !isFinite(matrix[m])) throw errorOf('照片墙相机投影行包含无效数值', 'WALL_GPU_CAMERA')
        }
        instances = instances || []
        var nextQuality = Object.prototype.hasOwnProperty.call(QUALITIES, settings.quality) ? settings.quality : 'high'
        var profile = QUALITIES[nextQuality]
        var now = Math.max(lastNow, number(settings.now, clock()))
        lastNow = now
        frameId += 1
        instanceCount = instances.length
        dpr = Math.min(Math.max(0.1, number(view.devicePixelRatio, 1)), profile.dpr, device.limits.maxTextureDimension2D / width, device.limits.maxTextureDimension2D / height)
        checked(device, function () {
          if (nextQuality !== quality) {
            resetTextures()
            releasePage(blank)
            blank = null
            quality = nextQuality
            edge = Math.min(profile.edge, device.limits.maxTextureDimension2D)
            cacheLimit = profile.cache
            blank = makePage(1, 1, true)
          }
          var pixelWidth = Math.max(1, Math.floor(width * dpr))
          var pixelHeight = Math.max(1, Math.floor(height * dpr))
          if (canvas.width !== pixelWidth) canvas.width = pixelWidth
          if (canvas.height !== pixelHeight) canvas.height = pixelHeight
          ensureStorage(Math.max(1, instances.length))
          // 左乘像素到 NDC 的视口矩阵，不能右乘或把平移直接除以宽高
          for (var column = 0; column < 4; column += 1) {
            var base = column * 4
            frameData[base] = 2 * matrix[base] / width - matrix[base + 3]
            frameData[base + 1] = matrix[base + 3] - 2 * matrix[base + 1] / height
            frameData[base + 2] = 0.5 * matrix[base + 3]
            frameData[base + 3] = matrix[base + 3]
          }
          frameData.set([width, height, 0.5 / edge, 0], 16)
          device.queue.writeBuffer(uniform, 0, frameData)
          entries.forEach(function (entry) { entry.refs = 0; entry.drawRefs = 0 })
          var textures = new Array(instances.length)
          for (var i = 0; i < instances.length; i += 1) textures[i] = touch(String(instances[i].cover || ''), true)
          // 预取只登记 URL 引用，不创建卡片状态、绘制实例或 DOM；绘制 URL 不占额外预算
          if (quality === 'ultra' && Array.isArray(settings.preloadCovers)) {
            var preloadURLs = new Set()
            var preloadCount = 0
            for (var p = 0; p < settings.preloadCovers.length && preloadCount < profile.prefetch; p += 1) {
              var url = String(settings.preloadCovers[p] || '')
              var existing = entries.get(url)
              if (!url || preloadURLs.has(url) || (existing && existing.drawRefs > 0)) continue
              preloadURLs.add(url)
              touch(url, false).prefetchOrder = preloadCount
              preloadCount += 1
            }
          }
          var liveCovers = 0
          entries.forEach(function (entry) {
            if (entry.refs) liveCovers += 1
            else if (entry.status !== 'ready') discard(entry)
          })
          liveTextureLimit = Math.max(cacheLimit, liveCovers)
          // 切换队列/视口后释放超出闲置预算的旧槽；空纹理页随最后一个槽位一起销毁
          var idle = []
          entries.forEach(function (entry) { if (!entry.refs && entry.status === 'ready') idle.push(entry) })
          idle.sort(function (a, b) { return a.used - b.used })
          for (var old = 0; old < idle.length && allocatedLayers > liveTextureLimit; old += 1) discard(idle[old])
          queue = queue.filter(function (entry) { return current(entry) && entry.status === 'queued' })
          var runs = []
          for (var j = 0; j < instances.length; j += 1) {
            var page = writeCard(instances[j], textures[j], now, j)
            var run = runs[runs.length - 1]
            if (run && run.page === page) run.count += 1
            else runs.push({ page: page, first: j, count: 1 })
          }
          records.forEach(function (state, key) { if (state.used !== frameId) records.delete(key) })
          if (instances.length) device.queue.writeBuffer(storage, 0, data, 0, instances.length * FLOATS)
          var encoder = device.createCommandEncoder({ label: '照片墙帧' })
          var pass = encoder.beginRenderPass({
            colorAttachments: [{ view: context.getCurrentTexture().createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }]
          })
          pass.setPipeline(pipeline)
          // 只合并连续页 run；A/B/A 必须仍然提交为 A/B/A，绝不按纹理页重排
          for (var r = 0; r < runs.length; r += 1) {
            pass.setBindGroup(0, runs[r].page.bindGroup)
            pass.draw(6, runs[r].count, 0, runs[r].first)
          }
          pass.end()
          device.queue.submit([encoder.finish()])
          drawCalls = runs.length
        }).catch(fail)
        pump()
        return !fatal
      } catch (cause) {
        fail(cause)
        return false
      }
    }

    function destroy() {
      if (destroyed) return
      destroyed = true
      cleanup()
    }

    function getStats() {
      var ready = 0
      var failed = 0
      var prefetch = 0
      var prefetchReady = 0
      entries.forEach(function (entry) {
        if (entry.status === 'ready') ready += 1
        if (entry.status === 'failed') failed += 1
        if (entry.refs > 0 && entry.drawRefs === 0) {
          prefetch += 1
          if (entry.status === 'ready') prefetchReady += 1
        }
      })
      return {
        destroyed: destroyed, errorCode: fatal ? fatal.code : null, quality: quality, dpr: dpr,
        textureSize: edge, cacheLimit: cacheLimit, liveTextureLimit: liveTextureLimit, pages: pages.length, layers: allocatedLayers,
        textureBytes: allocatedLayers * edge * edge * 4 + (blank ? 4 : 0),
        ready: ready, failed: failed, queued: queue.length, inFlight: inFlight.size,
        prefetch: prefetch, prefetchReady: prefetchReady,
        instances: instanceCount, drawCalls: drawCalls
      }
    }

    shared.listeners.add(fail)
    return checked(device, function () {
      alive()
      if (!pageLayers || !edge) throw errorOf('WebGPU 纹理限制不足以绘制照片墙', 'WALL_GPU_LIMIT')
      if (typeof view.createImageBitmap !== 'function' || typeof view.AbortController !== 'function') throw errorOf('当前环境不支持可取消的封面位图解码', 'WALL_GPU_UNSUPPORTED')
      context = canvas.getContext('webgpu')
      if (!context) throw errorOf('无法创建 WebGPU 画布上下文', 'WALL_GPU_UNSUPPORTED')
      format = view.navigator.gpu.getPreferredCanvasFormat()
      uniform = device.createBuffer({ label: '照片墙相机', size: 80, usage: view.GPUBufferUsage.UNIFORM | view.GPUBufferUsage.COPY_DST })
      ensureStorage(1)
      sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' })
      layout = device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: view.GPUShaderStage.VERTEX | view.GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: 80 } },
        { binding: 1, visibility: view.GPUShaderStage.VERTEX | view.GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage', minBindingSize: STRIDE } },
        { binding: 2, visibility: view.GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 3, visibility: view.GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array', multisampled: false } }
      ] })
      blank = makePage(1, 1, true)
      return device.createShaderModule({ label: '照片墙着色器', code: SHADER })
    }).then(function (shader) {
      alive()
      return shader.getCompilationInfo().then(function (info) {
        var errors = info.messages.filter(function (message) { return message.type === 'error' })
        if (errors.length) throw errorOf('照片墙着色器编译失败：' + errors.map(function (message) { return message.lineNum + ':' + message.linePos + ' ' + message.message }).join('\n'), 'WALL_GPU_SHADER')
        alive()
        return checked(device, function () {
          return device.createRenderPipelineAsync({
            label: '照片墙预乘透明管线',
            layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
            vertex: { module: shader, entryPoint: 'vertexMain' },
            fragment: { module: shader, entryPoint: 'fragmentMain', targets: [{
              format: format,
              blend: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } }
            }] },
            primitive: { topology: 'triangle-list', cullMode: 'none' }
          })
        })
      })
    }).then(function (created) {
      alive()
      pipeline = created
      return checked(device, function () {
        context.configure({ device: device, format: format, alphaMode: 'premultiplied' })
        configured = true
      })
    }).then(function () {
      alive()
      initialized = true
      return { canvas: canvas, hardwareInfo: Object.assign({}, shared.info), render: render, destroy: destroy, getStats: getStats }
    }).catch(function (cause) {
      var error = fatal || shared.error || (cause.code ? cause : errorOf('WebGPU 照片墙初始化失败', 'WALL_GPU_INIT', cause))
      cleanup()
      throw error
    })
  }

  function create(canvas, options) {
    return Promise.resolve().then(function () {
      if (!canvas || typeof canvas.getContext !== 'function') throw errorOf('照片墙需要有效的 canvas', 'WALL_GPU_CANVAS')
      var doc = canvas.ownerDocument || window.document
      var view = doc && doc.defaultView || window
      if (!doc) throw errorOf('照片墙需要有效的 document', 'WALL_GPU_CANVAS')
      var shared = sharedFor(doc, view)
      return shared.promise.then(function (device) {
        if (shared.error) throw shared.error
        if (shared.canvases.has(canvas)) throw errorOf('该 canvas 已有照片墙渲染器', 'WALL_GPU_CANVAS')
        shared.canvases.add(canvas)
        return createRenderer(canvas, options || {}, shared, device, view)
      })
    })
  }

  window.FoliaWallGPU = { create: create }
})()
