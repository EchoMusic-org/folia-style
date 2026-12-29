// 波纹单画布 WebGPU：负责着色器管线/色板 LUT 共享缓存与实例级文字纹理、uniform 槽位池绘制。
// 不提供 WebGL/Canvas2D 回退；无 WebGPU 或设备丢失时由入口显示提示。
(function () {
  'use strict'

  if (window.FoliaRippleGPU) return

  var UNIFORM_BYTES = 92 * 4 // 23 个 vec4<f32> = 368 字节
  // 背景是平滑低频色块，全屏重片元计算降到半分辨率离屏执行再线性上采样，像素开销降为 1/4；
  // 文字层仍在主画布原分辨率绘制，清晰度不受影响。
  var BG_RENDER_SCALE = 0.5
  var BG_BLIT_WGSL = [
    '@group(0) @binding(1) var bgSrcTex: texture_2d<f32>;',
    '@group(0) @binding(2) var bgSrcSampler: sampler;',
    'struct BgBlitVsOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };',
    '@vertex fn bgBlitVs(@builtin(vertex_index) vi: u32) -> BgBlitVsOut {',
    '  var positions = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));',
    '  let p = positions[vi];',
    '  var out: BgBlitVsOut;',
    '  out.pos = vec4<f32>(p, 0.0, 1.0);',
    '  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);',
    '  return out;',
    '}',
    '@fragment fn bgBlitFs(in: BgBlitVsOut) -> @location(0) vec4<f32> {',
    '  return textureSampleLevel(bgSrcTex, bgSrcSampler, in.uv, 0.0);',
    '}'
  ].join('\n')
  var documents = new WeakMap()
  var blitPipelines = new WeakMap() // 按 device 缓存上采样管线

  function errorOf(message, code, cause) {
    var error = new Error(message + (cause && cause.message ? '：' + cause.message : ''))
    error.code = code
    if (cause) error.cause = cause
    return error
  }

  // 错误作用域在同一同步栈入栈/出栈，Promise 结果随后统一 await（与 wall-gpu.js 同款，避免并发初始化串栈）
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
    return Promise.all([Promise.resolve(result), Promise.all(checks)]).then(function (values) {
      if (thrown) throw thrown
      for (var i = 0; i < values[1].length; i += 1) {
        if (values[1][i]) throw errorOf('WebGPU 资源或命令验证失败', 'RIPPLE_GPU_VALIDATION', values[1][i])
      }
      return values[0]
    })
  }

  function loadLutTexture(device, lutUrl) {
    var img = new Image()
    img.src = lutUrl
    return img.decode().then(function () {
      return createImageBitmap(img)
    }).then(function (bmp) {
      try {
        var w = bmp.width
        var h = bmp.height
        if (w !== 256 || h !== 8) throw errorOf('波纹色板尺寸异常：' + w + '×' + h, 'RIPPLE_GPU_LUT_SIZE')
        var texture = device.createTexture({
          label: 'ripple-bg-lut',
          size: [w, h],
          format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
        })
        // 与源 loadLutTexture 一致：LUT 上传不加 premultipliedAlpha，flipY 默认 false
        device.queue.copyExternalImageToTexture({ source: bmp }, { texture: texture }, [w, h])
        return { texture: texture, view: texture.createView() }
      } finally {
        if (bmp.close) bmp.close()
      }
    })
  }

  function sharedFor(doc) {
    var shared = documents.get(doc)
    if (shared) return shared
    shared = {
      promise: null,
      device: null,
      format: null,
      bgl: null,
      pipelineLayout: null,
      sampler: null,
      pipelines: null,
      lutTexture: null,
      lutView: null,
      listeners: new Set(),
      error: null,
      uncaptured: null
    }
    documents.set(doc, shared)

    function notifyFailure(error) {
      if (shared.error) return
      shared.error = error
      if (shared.device && shared.uncaptured) {
        try { shared.device.removeEventListener('uncapturederror', shared.uncaptured) } catch (e) { /* 忽略 */ }
      }
      Array.from(shared.listeners).forEach(function (listener) {
        try { listener(error) } catch (e) { /* 单个实例回调异常不影响其它实例 */ }
      })
      shared.listeners.clear()
    }

    var view = doc.defaultView || window
    shared.promise = Promise.resolve().then(function () {
      if (!view.navigator || !view.navigator.gpu) throw errorOf('当前环境不支持 WebGPU', 'RIPPLE_GPU_UNSUPPORTED')
      return view.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
    }).then(function (adapter) {
      if (!adapter) throw errorOf('未找到可用的 WebGPU 适配器', 'RIPPLE_GPU_UNSUPPORTED')
      var info = adapter.info || {}
      if (adapter.isFallbackAdapter || info.isFallbackAdapter) {
        throw errorOf('波纹不接受软件回退适配器', 'RIPPLE_GPU_FALLBACK')
      }
      return adapter.requestDevice()
    }).then(function (device) {
      shared.device = device
      shared.format = view.navigator.gpu.getPreferredCanvasFormat()
      shared.uncaptured = function (event) {
        if (event.preventDefault) event.preventDefault()
        notifyFailure(errorOf('WebGPU 发生未捕获的设备错误', 'RIPPLE_GPU_DEVICE_ERROR', event.error))
      }
      device.addEventListener('uncapturederror', shared.uncaptured)
      device.lost.then(function (info) {
        notifyFailure(errorOf('WebGPU 设备已丢失' + (info && info.message ? '：' + info.message : ''), 'RIPPLE_GPU_LOST'))
      }, function (cause) {
        notifyFailure(errorOf('WebGPU 设备已丢失', 'RIPPLE_GPU_LOST', cause))
      })

      var shaders = window.FoliaRippleShaders
      if (!shaders || !shaders.sources) throw errorOf('波纹着色器模块未加载', 'RIPPLE_GPU_NO_SHADERS')

      return checked(device, function () {
        shared.bgl = device.createBindGroupLayout({
          label: 'ripple-bgl',
          entries: [
            { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
            { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
            { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } }
          ]
        })
        shared.pipelineLayout = device.createPipelineLayout({ label: 'ripple-layout', bindGroupLayouts: [shared.bgl] })
        shared.sampler = device.createSampler({
          magFilter: 'linear',
          minFilter: 'linear',
          addressModeU: 'clamp-to-edge',
          addressModeV: 'clamp-to-edge'
        })

        var premulBlend = {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
        }
        var keys = Object.keys(shaders.sources)
        // 先在同步栈内创建全部 shader module，再并发 await 编译信息并异步创建管线
        var jobs = keys.map(function (key) {
          var meta = shaders.fragments[key]
          var code = shaders.common + '\n' + shaders.sources[key] +
            '\n@fragment fn fsMain(in: VSOut) -> @location(0) vec4<f32> { return ' +
            meta.fn + '(' + meta.args + '); }\n'
          var module = device.createShaderModule({ label: key, code: code })
          return module.getCompilationInfo().then(function (info) {
            var errs = []
            for (var i = 0; i < info.messages.length; i += 1) {
              if (info.messages[i].type === 'error') {
                var m = info.messages[i]
                errs.push('L' + m.lineNum + ':' + m.linePos + ' ' + m.message)
              }
            }
            if (errs.length) {
              throw errorOf('着色器 ' + key + ' 编译失败：' + errs.join('\n'), 'RIPPLE_GPU_SHADER')
            }
            return device.createRenderPipelineAsync({
              label: key,
              layout: shared.pipelineLayout,
              vertex: { module: module, entryPoint: 'vsMain' },
              fragment: { module: module, entryPoint: 'fsMain', targets: [{ format: shared.format, blend: premulBlend }] },
              primitive: { topology: 'triangle-list', cullMode: 'none' }
            })
          }).then(function (pipeline) { return { key: key, pipeline: pipeline } })
        })
        return Promise.all(jobs)
      }).then(function (pairs) {
        var map = {}
        pairs.forEach(function (item) { map[item.key] = item.pipeline })
        shared.pipelines = map
        return loadLutTexture(device, shaders.lutUrl)
      }).then(function (lut) {
        shared.lutTexture = lut.texture
        shared.lutView = lut.view
        return shared
      })
    }).catch(function (cause) {
      var err = cause && cause.code ? cause : errorOf('WebGPU 初始化失败', 'RIPPLE_GPU_INIT', cause)
      // 若已绑定设备但管线/LUT 阶段失败，也标记共享失败并通知监听者
      if (shared.device && !shared.error) notifyFailure(err)
      else if (!shared.error) shared.error = err
      throw err
    })
    return shared
  }

  function getBlitPipeline(device, format, pipelineLayout) {
    var cached = blitPipelines.get(device)
    if (cached && cached.format === format) return cached.pipeline
    var module = device.createShaderModule({ label: 'ripple-bg-blit', code: BG_BLIT_WGSL })
    var pipeline = device.createRenderPipeline({
      label: 'ripple-bg-blit',
      layout: pipelineLayout,
      vertex: { module: module, entryPoint: 'bgBlitVs' },
      fragment: { module: module, entryPoint: 'bgBlitFs', targets: [{ format: format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' }
    })
    blitPipelines.set(device, { format: format, pipeline: pipeline })
    return pipeline
  }

  function createRenderer(canvas, shared, device, format, options) {
    var context = canvas.getContext('webgpu')
    if (!context) throw errorOf('无法获取 WebGPU canvas 上下文', 'RIPPLE_GPU_CONTEXT')
    context.configure({ device: device, format: format, alphaMode: 'opaque' })
    var blitPipeline = getBlitPipeline(device, format, shared.pipelineLayout)

    var width = 2
    var height = 2
    var destroyed = false
    var submittedFrames = 0
    var bgUniformBuf = device.createBuffer({
      label: 'ripple-bg-uniform',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    })
    var bgBindGroup = device.createBindGroup({
      layout: shared.bgl,
      entries: [
        { binding: 0, resource: { buffer: bgUniformBuf } },
        { binding: 1, resource: shared.lutView },
        { binding: 2, resource: shared.sampler }
      ]
    })
    var uniformSlots = []
    var textEntries = []
    var bgTargetTexture = null
    var bgTargetView = null
    var bgTargetW = 0
    var bgTargetH = 0
    var bgBlitBindGroup = null

    function ensureBgTarget() {
      var bw = Math.max(2, Math.round(width * BG_RENDER_SCALE))
      var bh = Math.max(2, Math.round(height * BG_RENDER_SCALE))
      if (bgTargetTexture && bw === bgTargetW && bh === bgTargetH) return
      if (bgTargetTexture) {
        try { bgTargetTexture.destroy() } catch (e) { /* 忽略重复销毁 */ }
      }
      bgTargetW = bw
      bgTargetH = bh
      bgTargetTexture = device.createTexture({
        label: 'ripple-bg-scaled',
        size: [bw, bh],
        format: format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      })
      bgTargetView = bgTargetTexture.createView()
      bgBlitBindGroup = device.createBindGroup({
        layout: shared.bgl,
        entries: [
          { binding: 0, resource: { buffer: bgUniformBuf } },
          { binding: 1, resource: bgTargetView },
          { binding: 2, resource: shared.sampler }
        ]
      })
    }

    function ensureSlots(count) {
      while (uniformSlots.length < count) {
        var arrayBuffer = new ArrayBuffer(UNIFORM_BYTES)
        uniformSlots.push({
          buffer: device.createBuffer({
            label: 'ripple-layer-uniform-' + uniformSlots.length,
            size: UNIFORM_BYTES,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
          }),
          arrayBuffer: arrayBuffer,
          u32: new Uint32Array(arrayBuffer),
          f32: new Float32Array(arrayBuffer)
        })
      }
    }
    ensureSlots(4)

    // 设备丢失/致命错误回调只通知本渲染器对应的实例回调
    var lossListener = function (error) {
      if (destroyed) return
      if (options && typeof options.onLost === 'function') options.onLost(error)
    }
    shared.listeners.add(lossListener)

    function releaseTextEntries(list) {
      for (var i = 0; i < list.length; i += 1) {
        try { list[i].texture.destroy() } catch (e) { /* 忽略重复销毁 */ }
        list[i].bindGroup = null
        list[i].texture = null
      }
    }

    function replaceTextLayers(layerDescs) {
      if (destroyed) return
      var list = Array.isArray(layerDescs) ? layerDescs : []
      ensureSlots(Math.max(4, list.length))
      var next = []
      try {
        for (var i = 0; i < list.length; i += 1) {
          var d = list[i]
          var texW = Math.max(1, Math.floor(d.texW))
          var texH = Math.max(1, Math.floor(d.texH))
          var texture = device.createTexture({
            label: 'ripple-text-' + i,
            size: [texW, texH],
            format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
          })
          device.queue.copyExternalImageToTexture(
            { source: d.canvas, premultipliedAlpha: true },
            { texture: texture, premultipliedAlpha: true },
            [texW, texH]
          )
          var bindGroup = device.createBindGroup({
            layout: shared.bgl,
            entries: [
              { binding: 0, resource: { buffer: uniformSlots[i].buffer } },
              { binding: 1, resource: texture.createView() },
              { binding: 2, resource: shared.sampler }
            ]
          })
          next.push({ texture: texture, bindGroup: bindGroup, desc: d })
        }
      } catch (e) {
        releaseTextEntries(next)
        throw e
      }
      releaseTextEntries(textEntries)
      textEntries = next
    }

    function renderFrame(params) {
      if (destroyed) return
      var bgUniform = params.bgUniform
      if (!bgUniform) return
      device.queue.writeBuffer(bgUniformBuf, 0, bgUniform.buffer, bgUniform.byteOffset, bgUniform.byteLength)

      var items = Array.isArray(params.layers) ? params.layers : []
      for (var i = 0; i < items.length; i += 1) {
        var item = items[i]
        var entry = textEntries[item.layerIndex]
        var slot = uniformSlots[item.layerIndex]
        if (!entry || !slot) continue
        var mat = entry.desc.mat || {}
        window.FoliaRippleWave.writeLayerUniform(slot.u32, slot.f32, {
          wordCount: item.wordCount,
          texW: item.texW,
          texH: item.texH,
          canvasW: width,
          canvasH: height,
          posX: item.posX !== undefined ? item.posX : (mat.pos ? mat.pos[0] : 0),
          posY: item.posY !== undefined ? item.posY : (mat.pos ? mat.pos[1] : 0),
          align: mat.align,
          rotation: mat.rotation || 0,
          phaseTime: item.phaseTime,
          phaseDur: item.phaseDur,
          wordPosArr: item.wordPosArr
        })
        device.queue.writeBuffer(slot.buffer, 0, slot.arrayBuffer, 0, UNIFORM_BYTES)
      }

      ensureBgTarget()
      var enc = device.createCommandEncoder()
      // 第一趟：重片元背景画到半分辨率离屏纹理
      var bgPass = enc.beginRenderPass({
        colorAttachments: [{
          view: bgTargetView,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store'
        }]
      })
      bgPass.setPipeline(shared.pipelines.AudioVisualizerEffect)
      bgPass.setBindGroup(0, bgBindGroup)
      bgPass.draw(3, 1, 0, 0)
      bgPass.end()

      // 第二趟：主画布先线性上采样贴背景，再按原分辨率叠画文字层
      var targetView = params.targetView || context.getCurrentTexture().createView()
      var pass = enc.beginRenderPass({
        colorAttachments: [{
          view: targetView,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store'
        }]
      })
      pass.setPipeline(blitPipeline)
      pass.setBindGroup(0, bgBlitBindGroup)
      pass.draw(3, 1, 0, 0)
      for (var j = 0; j < items.length; j += 1) {
        var drawItem = items[j]
        var layerEntry = textEntries[drawItem.layerIndex]
        var pipe = shared.pipelines[drawItem.animId]
        if (!layerEntry || !pipe) continue
        pass.setPipeline(pipe)
        pass.setBindGroup(0, layerEntry.bindGroup)
        pass.draw(3, 1, 0, 0)
      }
      pass.end()
      device.queue.submit([enc.finish()])
      submittedFrames += 1
    }

    function resize(W, H) {
      if (destroyed) return false
      var maxDim = device.limits.maxTextureDimension2D
      W = Math.max(2, Math.min(maxDim, Math.floor(W)))
      H = Math.max(2, Math.min(maxDim, Math.floor(H)))
      if (canvas.width === W && canvas.height === H) return false
      canvas.width = W
      canvas.height = H
      width = W
      height = H
      return true
    }

    function renderToView(targetView, params) {
      params = params || {}
      params.targetView = targetView
      renderFrame(params)
    }

    function getSubmittedFrames() { return submittedFrames }
    function getCanvasSize() { return { width: width, height: height } }

    function destroy() {
      if (destroyed) return
      destroyed = true
      shared.listeners.delete(lossListener)
      releaseTextEntries(textEntries)
      textEntries = []
      for (var i = 0; i < uniformSlots.length; i += 1) {
        try { uniformSlots[i].buffer.destroy() } catch (e) { /* 忽略 */ }
      }
      uniformSlots = []
      if (bgTargetTexture) {
        try { bgTargetTexture.destroy() } catch (e) { /* 忽略 */ }
        bgTargetTexture = null
        bgTargetView = null
      }
      try { bgUniformBuf.destroy() } catch (e) { /* 忽略 */ }
      try { context.unconfigure() } catch (e) { /* 忽略 */ }
      // 共享的 device / pipelines / lut / sampler 不在这里销毁，供后续实例复用
    }

    return {
      canvas: canvas,
      device: device,
      format: format,
      context: context,
      resize: resize,
      getCanvasSize: getCanvasSize,
      replaceTextLayers: replaceTextLayers,
      renderFrame: renderFrame,
      renderToView: renderToView,
      getSubmittedFrames: getSubmittedFrames,
      destroy: destroy
    }
  }

  function create(canvas, options) {
    options = options || {}
    var doc = canvas.ownerDocument || document
    var shared = sharedFor(doc)
    return shared.promise.then(function (s) {
      if (shared.error) throw shared.error
      return createRenderer(canvas, s, s.device, s.format, options)
    })
  }

  // 测试专用：允许 fallback adapter（供无独显/软件 WebGPU 环境编译校验着色器与像素，模式入口不使用）
  function createForTest(canvas, options) {
    options = options || {}
    var doc = canvas.ownerDocument || document
    var view = doc.defaultView || window
    if (!view.navigator || !view.navigator.gpu) return Promise.reject(errorOf('当前环境不支持 WebGPU', 'RIPPLE_GPU_UNSUPPORTED'))
    return view.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).then(function (adapter) {
      if (!adapter) throw errorOf('未找到适配器', 'RIPPLE_GPU_UNSUPPORTED')
      return adapter.requestDevice().then(function (device) {
        var s = {
          device: device,
          format: view.navigator.gpu.getPreferredCanvasFormat(),
          listeners: new Set(),
          pipelines: null,
          sampler: device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' })
        }
        device.addEventListener('uncapturederror', function (e) {
          console.error('[RippleTest] WebGPU uncaptured error:', e.error && e.error.message)
        })
        var shaders = window.FoliaRippleShaders
        s.bgl = device.createBindGroupLayout({
          entries: [
            { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
            { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
            { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } }
          ]
        })
        s.pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [s.bgl] })
        var premulBlend = {
          color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
        }
        var jobs = Object.keys(shaders.sources).map(function (key) {
          var meta = shaders.fragments[key]
          var code = shaders.common + '\n' + shaders.sources[key] +
            '\n@fragment fn fsMain(in: VSOut) -> @location(0) vec4<f32> { return ' + meta.fn + '(' + meta.args + '); }\n'
          var module = device.createShaderModule({ label: key, code: code })
          return module.getCompilationInfo().then(function (info) {
            var errs = info.messages.filter(function (m) { return m.type === 'error' }).map(function (m) {
              return 'L' + m.lineNum + ':' + m.linePos + ' ' + m.message
            })
            if (errs.length) throw new Error('着色器 ' + key + ' 编译失败：' + errs.join('\n'))
            return device.createRenderPipelineAsync({
              label: key,
              layout: s.pipelineLayout,
              vertex: { module: module, entryPoint: 'vsMain' },
              fragment: { module: module, entryPoint: 'fsMain', targets: [{ format: s.format, blend: premulBlend }] },
              primitive: { topology: 'triangle-list', cullMode: 'none' }
            })
          }).then(function (p) { return { key: key, p: p } })
        })
        return Promise.all(jobs).then(function (pairs) {
          s.pipelines = {}
          pairs.forEach(function (it) { s.pipelines[it.key] = it.p })
          return loadLutTexture(device, shaders.lutUrl)
        }).then(function (lut) {
          s.lutView = lut.view
          s.lutTexture = lut.texture
          return createRenderer(canvas, s, device, s.format, options)
        })
      })
    })
  }

  window.FoliaRippleGPU = { create: create, createForTest: createForTest }
})()
