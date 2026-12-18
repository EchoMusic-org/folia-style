// 照片墙场景引擎：移植自 KUGOU-WAVE 首页漫游墙（MusicHome 的 RoamingQueueCollage，drift 展示）。
// 保留原版的核心视觉与交互：
//   - 无限列布局：36 列、方形卡片 Ce（漫游态，间隙 38）与变宽变高卡片（聚焦态，间隙 8）之间 morph；
//   - 漂移：各列按 32px/s 的金比例扰动速度交替上下缓慢滚动，悬停列暂停并抬升卡片；
//   - 3D 相机：旋转 tilt/turn + 景深 depth + 视差，聚焦/收起时在 3D 漫游态与平面聚焦态之间平滑过渡；
//   - 聚焦卡片：点击任一卡片放大到中心 560×560 方形并加宽所在列，聚焦当前曲目时承载歌词；
//   - 手势：拖拽平移（带惯性甩动与视差转角）、滚轮/触控板缩放或平移、触屏双指缩放（以双指中点为锚并跟随平移）、方向键平移、Home 重置、Esc 收起；
//   - 其余（顶部场景切换、搜索、详情面板/信息列、播放/收藏/加歌单按钮、封面取色排序）按需求不移植，
//     曲目与封面数据由主程序队列提供，点击非当前卡片只会通过宿主播放命令切歌。
(function () {
  'use strict'

  var Geo = window.FoliaWallGeometry
  var LANE_COUNT = Geo.LANE_COUNT
  var FOCUS_SIZE = Geo.FOCUS_SIZE
  var ROAMING_SCALE = 1.18
  var ROAMING_GAP = 38
  var FOCUS_GAP = 8
  var HOVER_LIFT_FALLBACK = 12
  var MAX_TILES_HARD = 336
  var MAX_ROWS_PER_LANE = 28
  var PAINT_MAX_WIDTH = 520
  var PAINT_MIN_WIDTH = 500
  var SHADE_CACHE_LIMIT = 64
  var SHADE_FAILED_LIMIT = 128
  var SHADE_TIMEOUT_MS = 3000
  var CULL_DISTANCE_THRESHOLD = 140
  var ZOOM_MIN = 0.55
  var ZOOM_MAX = 1.8
  var DRIFT_SPEED = 32
  var FLING_DURATION_MS = 840
  var FLING_MAX_DISTANCE = 560
  // 原生触控板原始触点平移：毫米→屏幕像素增益、缺省物理尺寸与手势结束后的 wheel 屏蔽时长
  var TOUCHPAD_PX_PER_MM = 10
  var TOUCHPAD_DEFAULT_WIDTH_MM = 100
  var TOUCHPAD_DEFAULT_HEIGHT_MM = 60
  var TOUCHPAD_FLING_WINDOW_MS = 80
  var TOUCHPAD_WHEEL_BLOCK_MS = 150
  var TOUCHPAD_WHEEL_STREAM_GAP_MS = 100
  var DOUBLE_CLICK_WINDOW_MS = 500
  var SINGLE_CLICK_FOCUS_DELAY_MS = 100
  var ROW_AVG_HEIGHT = 268
  // 形态切换（聚焦/收起）期间的尺寸缓存容差：保持旧宽高并按缩放补偿精确视觉尺寸，减少逐帧布局写入
  var LAYOUT_TWEEN_REF_MS = 260
  var LAYOUT_DIM_TOLERANCE = 0.06

  // 视觉画质分档（对齐 KUGOU-WAVE ultra/high/medium/low/minimal 的墙面参数）
  var QUALITY_PROFILES = {
    ultra: {
      animate: true, tileLimit: 144, wideTileLimit: 336, overscan: 300,
      tilt: 12, depth: 160, hoverLift: 12, hoverPauseMs: 200, arrival: true, cullIntervalMs: 60
    },
    high: {
      animate: true, tileLimit: 120, wideTileLimit: 240, overscan: 240,
      tilt: 9, depth: 120, hoverLift: 8, hoverPauseMs: 200, arrival: true, cullIntervalMs: 60
    },
    medium: {
      animate: true, tileLimit: 96, wideTileLimit: 180, overscan: 180,
      tilt: 6, depth: 80, hoverLift: 4, hoverPauseMs: 160, arrival: false, cullIntervalMs: 90
    },
    low: {
      animate: true, tileLimit: 72, wideTileLimit: 120, overscan: 120,
      tilt: 0, depth: 0, hoverLift: 0, hoverPauseMs: 0, arrival: false, cullIntervalMs: 120
    },
    minimal: {
      animate: false, tileLimit: 48, wideTileLimit: 72, overscan: 80,
      tilt: 0, depth: 0, hoverLift: 0, hoverPauseMs: 0, arrival: false, cullIntervalMs: 240
    }
  }
  var QUALITY_IDS = ['ultra', 'high', 'medium', 'low', 'minimal']

  var DEFAULT_TUNING = { quality: 'auto', driftSpeed: 1, cardScale: 1, hoverLift: 12 }

  // 运行环境硬件画像只探测一次（核心数/设备内存/WebGL 渲染器），临时 WebGL 上下文用完即释放
  var cachedHardwareInfo = null
  function detectHardwareInfo() {
    if (cachedHardwareInfo) return cachedHardwareInfo
    var info = { cores: null, memoryGb: null, renderer: '' }
    try {
      if (typeof navigator !== 'undefined') {
        info.cores = Number.isFinite(Number(navigator.hardwareConcurrency)) ? Number(navigator.hardwareConcurrency) : null
        info.memoryGb = Number.isFinite(Number(navigator.deviceMemory)) ? Number(navigator.deviceMemory) : null
      }
      var canvas = document.createElement('canvas')
      var gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
      if (gl) {
        var debugInfo = gl.getExtension('WEBGL_debug_renderer_info')
        var renderer = debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
        if (typeof renderer === 'string') info.renderer = renderer
        var loseContext = gl.getExtension('WEBGL_lose_context')
        if (loseContext) loseContext.loseContext()
      }
    } catch (e) { /* 探测失败按普通设备处理 */ }
    cachedHardwareInfo = info
    return info
  }

  // 原版 Qe：按核心数/内存/显卡型号打分；软件渲染直接落 minimal
  function scoreHardwareQuality(hardware) {
    var cores = Number(hardware && hardware.cores)
    var memoryGb = Number(hardware && hardware.memoryGb)
    var renderer = String((hardware && hardware.renderer) || '').toLowerCase()
    var hasCores = Number.isFinite(cores) && cores > 0
    var hasMemory = Number.isFinite(memoryGb) && memoryGb > 0
    if (!hasCores && !hasMemory && !renderer) return 'medium'
    var score = 0
    if (hasCores) score += cores >= 12 ? 2 : cores >= 8 ? 1 : cores <= 4 ? -2 : 0
    if (hasMemory) score += memoryGb >= 16 ? 2 : memoryGb >= 8 ? 1 : memoryGb <= 4 ? -2 : 0
    if (/swiftshader|llvmpipe|software rasterizer|microsoft basic render/.test(renderer)) return 'minimal'
    if (/rtx|radeon rx|geforce (gtx|rtx)|apple m[1-9]|intel.*arc|arc\(tm\)/.test(renderer)) score += 2
    else if (/intel.*(hd|uhd) graphics|mali|adreno|powervr|iris (plus|xe)/.test(renderer)) score -= 2
    if (score >= 5) return 'ultra'
    if (score >= 3) return 'high'
    if (score >= 1) return 'medium'
    if (score >= -1) return 'low'
    return 'minimal'
  }

  // 原版 Ye：auto 时电池供电直接省电档，否则按硬件打分；指定档位则直接用
  function resolveQualityProfile(qualityMode, onBattery) {
    var mode = String(qualityMode || 'auto')
    if (mode !== 'auto' && QUALITY_PROFILES[mode]) return mode
    if (onBattery) return 'minimal'
    return scoreHardwareQuality(detectHardwareInfo())
  }

  // 阴影栅格 Worker（内联 Blob 启动，避免 file:// 下独立 Worker 文件受路径限制）：
  // 把封面裁切模糊、按封面平均色着色并加底部渐隐，产出 133×133 PNG 作为卡面悬浮阴影缓存
  var SHADE_WORKER_SOURCE = [
    '(function () {',
    "  'use strict'",
    '  self.onmessage = function (event) {',
    '    var data = event.data || {}',
    '    var id = data.id',
    '    var url = data.url',
    '    function reply(ok, blob) {',
    '      try { self.postMessage({ id: id, ok: !!ok, blob: blob || null }) } catch (e) {}',
    '    }',
    "    if (!url || typeof fetch !== 'function' || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') { reply(false); return }",
    '    fetch(url).then(function (response) {',
    "      if (!response.ok) throw new Error('fetch-failed')",
    '      return response.blob()',
    '    }).then(function (blob) {',
    '      return createImageBitmap(blob)',
    '    }).then(function (bitmap) {',
    '      try {',
    '        var size = 133',
    '        var canvas = new OffscreenCanvas(size, size)',
    "        // 强制 CPU 绘制，避免 getImageData/convertToBlob 触发 GPU Readback 同步阻塞合成器",
    "        var ctx = canvas.getContext('2d', { willReadFrequently: true })",
    "        if (!ctx) throw new Error('no-ctx')",
    '        var sample = new OffscreenCanvas(16, 16)',
    "        var sampleCtx = sample.getContext('2d', { willReadFrequently: true })",
    '        sampleCtx.drawImage(bitmap, 0, 0, 16, 16)',
    '        var pixels = sampleCtx.getImageData(0, 0, 16, 16).data',
    '        var r = 0, g = 0, b = 0, total = 0',
    '        for (var i = 0; i < pixels.length; i += 4) {',
    '          var alpha = pixels[i + 3] / 255',
    '          r += pixels[i] * alpha',
    '          g += pixels[i + 1] * alpha',
    '          b += pixels[i + 2] * alpha',
    '          total += alpha',
    '        }',
    '        if (total > 0) { r = Math.round(r / total); g = Math.round(g / total); b = Math.round(b / total) }',
    '        else { r = 28; g = 30; b = 44 }',
    '        var scale = Math.max(size / bitmap.width, size / bitmap.height)',
    '        var drawW = bitmap.width * scale + 16',
    '        var drawH = bitmap.height * scale + 16',
    "        ctx.filter = 'blur(5px)'",
    '        ctx.drawImage(bitmap, (size - drawW) / 2, (size - drawH) / 2, drawW, drawH)',
    "        ctx.filter = 'none'",
    "        ctx.globalCompositeOperation = 'color'",
    "        ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')'",
    '        ctx.fillRect(0, 0, size, size)',
    "        ctx.globalCompositeOperation = 'source-over'",
    "        ctx.fillStyle = 'rgba(4,8,18,0.35)'",
    '        ctx.fillRect(0, 0, size, size)',
    "        ctx.globalCompositeOperation = 'destination-in'",
    '        var gradient = ctx.createLinearGradient(0, 0, 0, size)',
    "        gradient.addColorStop(0, 'rgba(0,0,0,0)')",
    "        gradient.addColorStop(0.42, 'rgba(0,0,0,0)')",
    "        gradient.addColorStop(0.72, 'rgba(0,0,0,0.55)')",
    "        gradient.addColorStop(1, 'rgba(0,0,0,0.88)')",
    '        ctx.fillStyle = gradient',
    '        ctx.fillRect(0, 0, size, size)',
    "        ctx.globalCompositeOperation = 'source-over'",
    "        return canvas.convertToBlob({ type: 'image/png' })",
    '      } finally {',
    '        if (bitmap && bitmap.close) bitmap.close()',
    '      }',
    '    }).then(function (outBlob) {',
    '      reply(true, outBlob)',
    '    }).catch(function () { reply(false) })',
    '  }',
    '})()'
  ].join('\n')

  function hashString(text) {
    var value = 2166136261
    var source = String(text || '')
    for (var i = 0; i < source.length; i += 1) {
      value ^= source.charCodeAt(i)
      value = Math.imul(value, 16777619)
    }
    return value >>> 0
  }

  function goldenJitter(id, amplitude) {
    return 1 + amplitude * ((((id * 0.6180339887 + 0.35) % 1) * 2) - 1)
  }

  function nowMs() {
    if (typeof document !== 'undefined' && document.timeline && typeof document.timeline.currentTime === 'number') {
      return document.timeline.currentTime
    }
    return performance.now()
  }

  function trackIdOf(track) {
    if (!track) return ''
    if (track.id !== undefined && track.id !== null && track.id !== '') return String(track.id)
    return 't:' + String(track.title || '')
  }

  function createScene(root, opts) {
    var options = opts || {}
    var tuning = Object.assign({}, DEFAULT_TUNING, options.tuning || {})
    var reducedMotion = false
    try {
      if (window.matchMedia) reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    } catch (e) { /* 忽略 */ }

    // ===== DOM 骨架 =====
    var collage = document.createElement('div')
    collage.className = 'fw-collage'
    collage.tabIndex = 0
    collage.setAttribute('role', 'region')
    collage.setAttribute('aria-label', '照片墙')

    var viewport = document.createElement('div')
    viewport.className = 'fw-viewport'
    var plane = document.createElement('div')
    plane.className = 'fw-plane'
    viewport.appendChild(plane)
    collage.appendChild(viewport)

    var edge = document.createElement('div')
    edge.className = 'fw-edge'
    collage.appendChild(edge)

    var lanes = []
    for (var li = 0; li < LANE_COUNT; li += 1) {
      var laneEl = document.createElement('div')
      laneEl.className = 'fw-lane'
      laneEl.setAttribute('data-lane-id', String(li))
      plane.appendChild(laneEl)
      lanes.push({
        id: li,
        el: laneEl,
        widthTween: Geo.makeTween(Geo.laneWidth(li)),
        phase: 0,
        velocity: 0,
        paint: null
      })
    }
    root.appendChild(collage)

    // ===== 状态 =====
    var mounted = true
    var W = 1
    var H = 1
    var sized = false
    var lanesInitialized = false
    var squareSize = 220
    var baseScale = 0.8
    var zoomTween = Geo.makeTween(1)
    var morphTween = Geo.makeTween(0)
    var panX = 0
    var panY = 0
    var panTweenX = null
    var panTweenY = null
    var panLock = false
    var pendingFocusPan = null
    var inPlacePan = null
    var inertia = null
    var drag = null
    var touchPointers = new Map()
    var pinch = null
    var touchpadGesture = null
    var touchpadWheelBlockUntil = 0
    var touchpadWheelBlockArmed = false
    var touchpadWheelLastBlockedAt = 0
    var suppressClickUntil = 0
    var lastActed = { key: '', at: 0 }
    var pendingFocusClick = null
    var hoverKey = null
    var hoverLaneId = null
    var roamCamera = { panX: 0, panY: 0, zoom: 1 }
    var parallax = Geo.createParallax()
    var lastCamera = null
    var tracks = []
    var currentIndex = -1
    var pendingFocus = false
    var hasEverFocused = false
    var focusedMode = false
    var focus = { laneId: -1, row: 0, key: '', queueIndex: -1, trackId: '', track: null }
    var collapsingFocus = null
    var focusCardEl = null
    var focusCardLeaveTimer = null
    var expansions = []
    var tiles = new Map()
    var tilePool = []
    var laneTurns = new Map()
    var dirty = true
    var themeColors = { accent: '#8ea2ff', secondary: '#71717a', background: '#09090b' }
    var qualityMode = 'auto'
    var resolvedQuality = 'ultra'
    var profile = QUALITY_PROFILES.ultra
    var batteryOnBattery = false
    var batteryManager = null
    var batteryChargingHandler = null
    var lastCullAt = -1e9
    var lastCullCamera = { x: 0, y: 0, scale: 0, blend: -1 }
    var lastFlatPresentation = null
    var cullForced = true
    var desiredList = []
    var desiredKeys = new Set()
    var shadeWorker = null
    var shadeWorkerUrl = ''
    var shadeWorkerBroken = false
    var shadeRequestId = 0
    var shadeRequests = new Map()
    var shadeUrlPending = new Map()
    var shadeCache = new Map()
    var shadeFailed = new Set()

    function markDirty() {
      dirty = true
    }

    function markNeedsCull() {
      cullForced = true
      dirty = true
    }

    function animDuration(ms) {
      if (reducedMotion || !profile.animate) return 0
      return ms
    }

    function applyQuality() {
      var nextId = resolveQualityProfile(tuning.quality, batteryOnBattery)
      var nextProfile = QUALITY_PROFILES[nextId] || QUALITY_PROFILES.ultra
      var changed = resolvedQuality !== nextId || profile !== nextProfile
      resolvedQuality = nextId
      profile = nextProfile
      if (nextProfile.animate) {
        collage.setAttribute('data-quality', resolvedQuality)
      } else {
        parallax.reset(true)
        collage.setAttribute('data-quality', resolvedQuality)
      }
      if (changed) markNeedsCull()
      return changed
    }

    function initBatteryMonitoring() {
      if (typeof navigator === 'undefined' || typeof navigator.getBattery !== 'function') return
      try {
        navigator.getBattery().then(function (manager) {
          if (!mounted) return
          batteryManager = manager
          var nextBattery = manager.charging === false
          if (nextBattery !== batteryOnBattery) {
            batteryOnBattery = nextBattery
            applyQuality()
          }
          batteryChargingHandler = function () {
            var next = batteryManager && batteryManager.charging === false
            if (next === batteryOnBattery) return
            batteryOnBattery = next
            applyQuality()
          }
          manager.addEventListener('chargingchange', batteryChargingHandler)
        }).catch(function () { /* 无法读取电源状态时按交流供电处理 */ })
      } catch (e) { /* 忽略 */ }
    }

    applyQuality()
    initBatteryMonitoring()

    // ===== 尺寸与初始分布 =====
    function computeSquareSize() {
      return Math.max(220 * Math.max(0.62, Math.min(1, W / 1000)), (H * 1.6) / 6 - 38)
    }

    function computeBaseScale() {
      return Math.max(0.42, Math.min(1, W / 1450, (H - 218) / 560))
    }

    function initLanephases(now) {
      var spanRows = Math.ceil((H * 1.6) / (220 + 38))
      var baseRows = (H * 0.8 - 19) / (220 + 38)
      for (var i = 0; i < LANE_COUNT; i += 1) {
        // 原版 setSize 首次布局：各列相位按 0.37 错开，铺满 1.6 屏的初始行范围
        lanes[i].phase = baseRows + spanRows * ((i * 0.37) % 1)
        lanes[i].velocity = 0
        lanes[i].paint = null
        lanes[i].widthTween = Geo.makeTween(Geo.laneWidth(i))
      }
    }

    function measure() {
      var width = Math.round(root.clientWidth || 0)
      var height = Math.round(root.clientHeight || 0)
      if (width < 1 || height < 1) {
        var rect = root.getBoundingClientRect()
        width = Math.round(rect.width || 0)
        height = Math.round(rect.height || 0)
      }
      width = Math.max(1, width)
      height = Math.max(1, height)
      if (sized && width === W && height === H) return
      W = width
      H = height
      sized = true
      baseScale = computeBaseScale()
      squareSize = computeSquareSize()
      if (!lanesInitialized) {
        initLanephases(nowMs())
        lanesInitialized = true
      }
      if (pendingFocus && tracks.length) {
        pendingFocus = false
        startInitialFocus()
      }
      markNeedsCull()
      markDirty()
    }

    // ===== 缓动与相位（原版 zs：按当前 morph 行高把像素位移换算成行坐标） =====
    function advancePhase(laneId, phase, deltaPx, blend, square) {
      var row = Math.floor(phase)
      var frac = phase - row
      var remaining = deltaPx
      var guard = 0
      while (Math.abs(remaining) > 1e-8 && guard < 160) {
        if (remaining < 0 && frac < 1e-10) {
          row -= 1
          frac = 1
        }
        var step = (square + ROAMING_GAP) * (1 - blend) + (Geo.tileHeight(laneId, row) + FOCUS_GAP) * blend
        var capacity = remaining > 0 ? (1 - frac) * step : frac * step
        var take = Math.min(Math.abs(remaining), capacity) * (remaining >= 0 ? 1 : -1)
        frac += take / step
        remaining -= take
        if (frac >= 1 - 1e-10 && remaining >= 0) {
          row += 1
          frac = 0
        }
        guard += 1
      }
      return row + frac
    }

    // ===== 列形态（原版 Us：morph 间的列宽、间隙、偏移与行坐标） =====
    function tileLocalY(laneId, row, phaseFloor, blend, square) {
      var linear = (row - phaseFloor) * (square + ROAMING_GAP)
      var broken = Geo.rowY(laneId, row) - Geo.rowY(laneId, phaseFloor)
      return linear + (broken - linear) * blend
    }

    function tileBaseHeight(laneId, row, blend, square) {
      var height = Geo.tileHeight(laneId, row)
      return square + (height - square) * blend
    }

    function laneOffsetOf(laneId, phase, blend, square) {
      var phaseFloor = Math.floor(phase)
      var step = (square + ROAMING_GAP) * (1 - blend) + (Geo.tileHeight(laneId, phaseFloor) + FOCUS_GAP) * blend
      return { floor: phaseFloor, offset: (phase - phaseFloor) * step }
    }

    function computeShapes(now) {
      var blend = Geo.sampleTween(morphTween, now)
      var gap = ROAMING_GAP * (1 - blend) + FOCUS_GAP * blend
      var widths = new Array(LANE_COUNT)
      var total = gap * (LANE_COUNT - 1)
      for (var i = 0; i < LANE_COUNT; i += 1) {
        var baseWidth = Geo.sampleTween(lanes[i].widthTween, now)
        var rhythm = Geo.laneWidth(i)
        // 原版：n*(1-t) + xs*t + width - xs
        var width = squareSize * (1 - blend) + rhythm * blend + baseWidth - rhythm
        widths[i] = Math.max(40, width)
        total += widths[i]
      }
      var cursor = -total / 2
      var shapes = new Array(LANE_COUNT)
      for (var j = 0; j < LANE_COUNT; j += 1) {
        var lane = lanes[j]
        var info = laneOffsetOf(j, lane.phase, blend, squareSize)
        shapes[j] = {
          id: j,
          x: cursor,
          baseX: cursor,
          width: widths[j],
          offset: info.offset,
          phaseFloor: info.floor,
          blend: blend,
          gap: gap
        }
        cursor += widths[j] + gap
      }
      return shapes
    }

    // 横向无限画布（原版 Ws）：所有列按整周期平铺并各自选取离当前视口中心最近的一份拷贝，
    // 平移时列在远离视口处整周期换位，形成左右无限延伸；带上一帧 turn 的迟滞避免边界抖动
    function wrapLanes(shapes, cam) {
      var centerPoint = cam.unproject({ x: W / 2, y: H / 2 })
      var centerX = centerPoint ? centerPoint.x : 0
      var wrapView = cam.viewportBounds(centerX - 1000000, centerX + 1000000)
      var viewCenterX = wrapView.x + wrapView.width / 2
      var viewLeft = wrapView.x - 24
      var viewRight = wrapView.x + wrapView.width + 24
      var cycle = 0
      for (var i = 0; i < LANE_COUNT; i += 1) {
        cycle += shapes[i].width + shapes[i].gap
      }
      if (cycle <= 0) return
      for (var j = 0; j < LANE_COUNT; j += 1) {
        var shape = shapes[j]
        var laneCenter = shape.baseX + shape.width / 2
        var turn = Math.round((viewCenterX - laneCenter) / cycle)
        var previous = laneTurns.get(shape.id)
        if (previous !== undefined && previous !== turn) {
          var previousX = shape.baseX + previous * cycle
          if (previousX + shape.width >= viewLeft && previousX <= viewRight) turn = previous
        }
        laneTurns.set(shape.id, turn)
        shape.turn = turn
        shape.x = shape.baseX + turn * cycle
      }
    }

    // ===== 展开（聚焦卡片把所在行拉高为 560 方形，同行上下行等量让位） =====
    function expansionAmount(laneId, row, now) {
      var amount = 0
      for (var i = 0; i < expansions.length; i += 1) {
        var entry = expansions[i]
        if (entry.laneId === laneId && entry.row === row) amount += Geo.sampleTween(entry.tween, now)
      }
      return amount
    }

    function laneHasExpansion(laneId) {
      for (var i = 0; i < expansions.length; i += 1) {
        if (expansions[i].laneId === laneId) return true
      }
      return false
    }

    function tileGeometry(laneId, row, shape, now) {
      var y = tileLocalY(laneId, row, shape.phaseFloor, shape.blend, squareSize)
      var height = tileBaseHeight(laneId, row, shape.blend, squareSize)
      for (var i = 0; i < expansions.length; i += 1) {
        var entry = expansions[i]
        if (entry.laneId !== laneId) continue
        var amount = Geo.sampleTween(entry.tween, now)
        if (!amount) continue
        if (row === entry.row) {
          y -= amount / 2
          height += amount
        } else if (row < entry.row) {
          y -= amount / 2
        } else {
          y += amount / 2
        }
      }
      return { y: y, height: height, width: shape.width }
    }

    function retractExpansion(laneId, row, now, duration) {
      for (var i = 0; i < expansions.length; i += 1) {
        var entry = expansions[i]
        if (entry.laneId !== laneId || entry.row !== row) continue
        var current = Geo.sampleTween(entry.tween, now)
        entry.tween = duration > 0
          ? { from: current, to: 0, start: now, duration: duration }
          : { from: 0, to: 0, start: now, duration: 0 }
      }
    }

    function pruneExpansions(now) {
      var kept = []
      for (var i = 0; i < expansions.length; i += 1) {
        var entry = expansions[i]
        var finished = now >= entry.tween.start + entry.tween.duration
        if (entry.tween.to === 0 && finished && Math.abs(Geo.sampleTween(entry.tween, now)) < 0.01) continue
        kept.push(entry)
      }
      if (kept.length !== expansions.length) expansions = kept
    }

    // ===== 聚焦 =====
    function pickFocusLane(seed) {
      var central = Geo.centralLanes()
      var candidates = central.slice(0, Math.min(3, central.length))
      if (!candidates.length) return 17
      return candidates[hashString(seed) % candidates.length]
    }

    function cameraCenterWorldY() {
      if (!lastCamera) return 0
      var center = lastCamera.unproject({ x: W / 2, y: H / 2 })
      return center ? center.y : 0
    }

    function tileScreenCenter(laneId, row) {
      var record = tiles.get(laneId + ':' + row)
      if (!record || !record.el) return null
      var rect = record.el.getBoundingClientRect()
      var base = collage.getBoundingClientRect()
      return {
        x: rect.left + rect.width / 2 - base.left,
        y: rect.top + rect.height / 2 - base.top
      }
    }

    function pickFocusRow(laneId, queueIndex, targetWorldY) {
      var now = nowMs()
      var blend = Geo.sampleTween(morphTween, now)
      var lane = lanes[laneId]
      var info = laneOffsetOf(laneId, lane.phase, blend, squareSize)
      var phaseFloor = info.floor
      var stepAvg = (squareSize + ROAMING_GAP) * (1 - blend) + ROW_AVG_HEIGHT * blend
      var estimateRow = Math.floor(lane.phase + targetWorldY / Math.max(80, stepAvg))
      var count = tracks.length
      if (count < 2) return estimateRow
      var step = Geo.coprimeStep(count)
      var inverse = Geo.modInverse(step, count)
      var residue = Geo.mod((queueIndex - laneId) * inverse, count)
      var k = Math.round((estimateRow - residue) / count)
      var bestRow = residue + k * count
      var bestDistance = Infinity
      for (var d = -1; d <= 1; d += 1) {
        var candidate = residue + (k + d) * count
        var centerY = tileLocalY(laneId, candidate, phaseFloor, blend, squareSize) +
          tileBaseHeight(laneId, candidate, blend, squareSize) / 2 - info.offset
        var distance = Math.abs(centerY - targetWorldY)
        if (distance < bestDistance) {
          bestDistance = distance
          bestRow = candidate
        }
      }
      return bestRow
    }

    function notifyFocus() {
      if (!options.onFocusChange) return
      if (focusedMode && focus.track) options.onFocusChange(focus.track, focus.queueIndex, focus.key)
      else options.onFocusChange(null, -1, null)
    }

    function startInitialFocus() {
      var idx = currentIndex >= 0 && currentIndex < tracks.length ? currentIndex : 0
      if (!tracks.length) return
      var track = tracks[idx]
      var laneId = pickFocusLane(trackIdOf(track) + '|' + idx + '|' + tracks.length)
      var row = pickFocusRow(laneId, idx, 0)
      enterFocus(laneId, row, idx, track, false)
    }

    function syncFocusedToCurrent(animate) {
      if (!tracks.length) return
      var idx = currentIndex >= 0 && currentIndex < tracks.length ? currentIndex : 0
      var track = tracks[idx]
      var trackKey = trackIdOf(track)
      if (!focusedMode || !focus.key) {
        startInitialFocus()
        return
      }
      if (focus.trackId !== trackKey || focus.queueIndex !== idx) {
        var laneId = pickFocusLane(trackKey + '|' + idx + '|' + tracks.length)
        var row = pickFocusRow(laneId, idx, cameraCenterWorldY())
        enterFocus(laneId, row, idx, track, animate)
        return
      }
      var mapped = Geo.queueIndexForTile(tracks.length, focus.laneId, focus.row)
      if (mapped !== idx) {
        var nextRow = pickFocusRow(focus.laneId, idx, cameraCenterWorldY())
        enterFocus(focus.laneId, nextRow, idx, track, animate)
        return
      }
      focus.track = track
      notifyFocus()
      markDirty()
    }

    function clearFocusCardLeave() {
      if (focusCardLeaveTimer) {
        clearTimeout(focusCardLeaveTimer)
        focusCardLeaveTimer = null
      }
      collapsingFocus = null
      if (focusCardEl) focusCardEl.removeAttribute('data-leaving')
    }

    function enterFocus(laneId, row, queueIndex, track, animate, inPlace) {
      cancelPendingFocusClick()
      clearFocusCardLeave()
      var now = nowMs()
      if (!focusedMode && animate) {
        roamCamera = { panX: panX, panY: panY, zoom: Geo.sampleTween(zoomTween, now) }
      }
      var duration = animate ? animDuration(Geo.FOCUS_LAYOUT_MS) : 0
      var key = laneId + ':' + row
      if (inPlace) {
        // 原位切换：记录目标卡片当前屏幕位置，形变期间由相机锚定保持该点不动
        var targetScreen = tileScreenCenter(laneId, row)
        inPlacePan = duration > 0 && targetScreen
          ? { laneId: laneId, row: row, screen: targetScreen, until: now + duration }
          : null
      } else {
        inPlacePan = null
      }
      if (focusedMode && focus.key && focus.key !== key) {
        retractExpansion(focus.laneId, focus.row, now, duration)
      }
      var targetAmount = FOCUS_SIZE - Geo.tileHeight(laneId, row)
      var existing = null
      for (var i = 0; i < expansions.length; i += 1) {
        if (expansions[i].laneId === laneId && expansions[i].row === row) {
          existing = expansions[i]
          break
        }
      }
      var fromAmount = existing ? Geo.sampleTween(existing.tween, now) : 0
      var tween = duration > 0
        ? { from: fromAmount, to: targetAmount, start: now, duration: duration }
        : { from: targetAmount, to: targetAmount, start: now, duration: 0 }
      if (existing) existing.tween = tween
      else expansions.push({ laneId: laneId, row: row, tween: tween })

      for (var j = 0; j < LANE_COUNT; j += 1) {
        var targetWidth = j === laneId ? FOCUS_SIZE : Geo.laneWidth(j)
        if (duration > 0) {
          lanes[j].widthTween = Geo.retargetTween(lanes[j].widthTween, targetWidth, now, duration)
        } else {
          lanes[j].widthTween = { from: targetWidth, to: targetWidth, start: now, duration: 0 }
        }
      }
      morphTween = duration > 0
        ? Geo.retargetTween(morphTween, 1, now, duration)
        : { from: 1, to: 1, start: now, duration: 0 }

      focus = {
        laneId: laneId,
        row: row,
        key: key,
        queueIndex: queueIndex,
        trackId: trackIdOf(track),
        track: track
      }
      focusedMode = true
      hasEverFocused = true
      panLock = !inPlace
      pendingFocusPan = !inPlace && duration > 0
        ? { start: now, duration: animDuration(Geo.FOCUS_PAN_MS), fromScreen: null }
        : null
      inertia = null
      panTweenX = null
      panTweenY = null
      setHover(null, null)
      markNeedsCull()
      notifyFocus()
      markDirty()
    }

    function collapseFocus(animate, inPlace) {
      cancelPendingFocusClick()
      if (!focusedMode) return
      var now = nowMs()
      var duration = animate ? animDuration(Geo.FOCUS_LAYOUT_MS) : 0
      if (inPlace) {
        var collapseScreen = focus.key ? tileScreenCenter(focus.laneId, focus.row) : null
        inPlacePan = duration > 0 && collapseScreen
          ? { laneId: focus.laneId, row: focus.row, screen: collapseScreen, until: now + duration }
          : null
      } else {
        inPlacePan = null
      }
      if (focus.key) retractExpansion(focus.laneId, focus.row, now, duration)
      var collapseTarget = focus.key
        ? {
            key: focus.key, laneId: focus.laneId, row: focus.row,
            queueIndex: focus.queueIndex, trackId: focus.trackId, track: focus.track
          }
        : null
      for (var i = 0; i < LANE_COUNT; i += 1) {
        var targetWidth = Geo.laneWidth(i)
        if (duration > 0) {
          lanes[i].widthTween = Geo.retargetTween(lanes[i].widthTween, targetWidth, now, duration)
        } else {
          lanes[i].widthTween = { from: targetWidth, to: targetWidth, start: now, duration: 0 }
        }
      }
      morphTween = duration > 0
        ? Geo.retargetTween(morphTween, 0, now, duration)
        : { from: 0, to: 0, start: now, duration: 0 }
      focusedMode = false
      pendingFocusPan = null
      // 对齐上游 undocking：收起期间仍保留焦点卡片身份（继续低分辨率合成、内容淡出），
      // 动画结束后再移除焦点内容与焦点标记，避免收起半途焦点卡布局/合成模式切换引起掉帧
      if (duration > 0) collapsingFocus = collapseTarget
      else collapsingFocus = null
      if (focusCardEl && focusCardEl.parentNode) {
        if (duration > 0) {
          focusCardEl.setAttribute('data-leaving', 'true')
          if (focusCardLeaveTimer) clearTimeout(focusCardLeaveTimer)
          var collapseKey = collapseTarget ? collapseTarget.key : ''
          focusCardLeaveTimer = setTimeout(function () {
            focusCardLeaveTimer = null
            if (collapsingFocus && collapsingFocus.key === collapseKey) collapsingFocus = null
            if (!focusCardEl) return
            focusCardEl.removeAttribute('data-leaving')
            if (focusCardEl.parentNode) focusCardEl.parentNode.removeChild(focusCardEl)
            markDirty()
          }, duration)
        } else {
          focusCardEl.removeAttribute('data-leaving')
          focusCardEl.parentNode.removeChild(focusCardEl)
        }
      }
      focus = { laneId: -1, row: 0, key: '', queueIndex: -1, trackId: '', track: null }
      panLock = false
      pendingFocusPan = null
      inertia = null
      if (inPlace) {
        // 原位切换：保持当前相机位置，由 inPlacePan 在形变期间锚定焦点卡片屏幕位置
        panTweenX = null
        panTweenY = null
      } else if (duration > 0) {
        panTweenX = { from: panX, to: roamCamera.panX, start: now, duration: duration }
        panTweenY = { from: panY, to: roamCamera.panY, start: now, duration: duration }
        zoomTween = Geo.retargetTween(zoomTween, roamCamera.zoom, now, duration)
      } else {
        panX = roamCamera.panX
        panY = roamCamera.panY
        zoomTween = { from: roamCamera.zoom, to: roamCamera.zoom, start: 0, duration: 0 }
        panTweenX = null
        panTweenY = null
      }
      setHover(null, null)
      markNeedsCull()
      notifyFocus()
      markDirty()
    }

    function focusTileByKey(key) {
      if (!tracks.length) return false
      var parts = String(key).split(':')
      var laneId = Number(parts[0])
      var row = Number(parts[1])
      if (!isFinite(laneId) || !isFinite(row) || laneId < 0 || laneId >= LANE_COUNT) return false
      var idx = Geo.queueIndexForTile(tracks.length, laneId, row)
      if (idx < 0 || idx >= tracks.length) return false
      if (focusedMode && focus.key === key) return false
      enterFocus(laneId, row, idx, tracks[idx], true)
      return true
    }

    // 原位切到紧凑模式：选出当前稀疏画面中离视口中心最近的当前曲目卡片并锚定原位放大
    function focusCurrentInPlace() {
      if (!tracks.length) return false
      var idx = currentIndex >= 0 && currentIndex < tracks.length ? currentIndex : 0
      var track = tracks[idx]
      var bestLane = -1
      var bestRow = 0
      var bestDistance = Infinity
      tiles.forEach(function (record) {
        if (record.queueIndex !== idx) return
        if (record.el.getAttribute('data-paint-visible') !== 'true') return
        var rect = record.el.getBoundingClientRect()
        var base = collage.getBoundingClientRect()
        var dx = rect.left + rect.width / 2 - base.left - W / 2
        var dy = rect.top + rect.height / 2 - base.top - H / 2
        var distance = dx * dx + dy * dy
        if (distance < bestDistance) {
          bestDistance = distance
          bestLane = record.laneId
          bestRow = record.row
        }
      })
      if (bestLane < 0) {
        var trackKey = trackIdOf(track)
        bestLane = pickFocusLane(trackKey + '|' + idx + '|' + tracks.length)
        bestRow = pickFocusRow(bestLane, idx, cameraCenterWorldY())
      }
      enterFocus(bestLane, bestRow, idx, track, true, true)
      return true
    }

    // 一键回到当前播放曲目：漫游态或聚焦在别的卡片时重新聚焦当前曲目；
    // 已聚焦当前曲目则回正到居中视角（拖走/缩放后也能一键回来）
    function returnToCurrent() {
      if (!tracks.length) return
      var idx = currentIndex >= 0 && currentIndex < tracks.length ? currentIndex : 0
      var track = tracks[idx]
      var trackKey = trackIdOf(track)
      if (focusedMode && focus.queueIndex === idx && focus.trackId === trackKey) {
        resetView()
        return
      }
      if (focusedMode && focus.trackId === trackKey) {
        var mapped = Geo.queueIndexForTile(tracks.length, focus.laneId, focus.row)
        if (mapped === idx) {
          resetView()
          return
        }
      }
      var laneId = focusedMode && focus.laneId >= 0 && focus.trackId === trackKey
        ? focus.laneId
        : pickFocusLane(trackKey + '|' + idx + '|' + tracks.length)
      var row = pickFocusRow(laneId, idx, cameraCenterWorldY())
      enterFocus(laneId, row, idx, track, true)
    }

    function resetView() {
      var now = nowMs()
      var duration = animDuration(520)
      setHover(null, null)
      parallax.reset(true)
      inertia = null
      inPlacePan = null
      panTweenX = null
      panTweenY = null
      if (focusedMode) {
        panLock = true
        pendingFocusPan = duration > 0 ? { start: now, duration: duration, fromScreen: null } : null
        zoomTween = duration > 0
          ? Geo.retargetTween(zoomTween, 1, now, duration)
          : { from: 1, to: 1, start: now, duration: 0 }
      } else {
        panLock = false
        if (duration > 0) {
          panTweenX = { from: panX, to: 0, start: now, duration: duration }
          panTweenY = { from: panY, to: 0, start: now, duration: duration }
          zoomTween = Geo.retargetTween(zoomTween, 1, now, duration)
        } else {
          panX = 0
          panY = 0
          zoomTween = { from: 1, to: 1, start: now, duration: 0 }
        }
      }
      markNeedsCull()
      markDirty()
    }

    // ===== 列绘制（原版 xc：WAAPI 线性外推列位移，低帧率/暂停下仍平滑漂移） =====
    function paintLane(lane, x, offset, velocity, timelineNow, animate) {
      var previous = lane.paint
      if (
        previous && previous.animation && previous.x === x && previous.velocity === velocity &&
        timelineNow >= previous.at && timelineNow - previous.at < 30000 &&
        Math.abs(previous.offset + (previous.velocity * (timelineNow - previous.at)) / 1000 - offset) < 0.05
      ) {
        return
      }
      var transform = 'translate3d(' + x + 'px,' + (-offset) + 'px,0)'
      if (lane.el.style.transform !== transform) lane.el.style.transform = transform
      if (previous && previous.animation) {
        try { previous.animation.cancel() } catch (e) { /* 忽略 */ }
      }
      if (!animate || !velocity || typeof lane.el.animate !== 'function') {
        lane.paint = { x: x, offset: offset, velocity: 0, at: timelineNow, animation: null }
        return
      }
      var endTransform = 'translate3d(' + x + 'px,' + (-(offset + (velocity * 60000) / 1000)) + 'px,0)'
      var animation = lane.el.animate(
        [{ transform: transform }, { transform: endTransform }],
        { duration: 60000, easing: 'linear', fill: 'forwards' }
      )
      try { animation.startTime = timelineNow } catch (e) { /* 忽略 */ }
      lane.paint = { x: x, offset: offset, velocity: velocity, at: timelineNow, animation: animation }
    }

    // ===== 卡片 DOM =====
    function gradientFor(track, key) {
      if (options.gradientFor) {
        try {
          var custom = options.gradientFor(track, key)
          if (custom) return custom
        } catch (e) { /* 忽略 */ }
      }
      var seed = hashString((track ? track.id || track.title || '' : '') + '|' + key)
      var hue = seed % 360
      var sat = 42 + ((seed >>> 8) % 18)
      return 'radial-gradient(ellipse at 20% 10%, hsla(' + hue + ', ' + (sat + 20) + '%, 62%, 0.85), transparent 72%), ' +
        'linear-gradient(155deg, hsl(' + hue + ', ' + sat + '%, 34%), hsl(' + ((hue + 48) % 360) + ', ' + (sat - 10) + '%, 16%))'
    }

    // ===== 阴影 Worker 缓存（原版 canvas-png.worker 的卡面阴影栅格缓存） =====
    function handleShadeWorkerMessage(data) {
      if (!data || typeof data.id === 'undefined') return
      var url = shadeRequests.get(data.id)
      if (!url) return
      shadeRequests.delete(data.id)
      var objectUrl = ''
      if (data.ok && data.blob) {
        try { objectUrl = URL.createObjectURL(data.blob) } catch (e) { objectUrl = '' }
      }
      if (!objectUrl) {
        if (!shadeFailed.has(url)) {
          shadeFailed.add(url)
          if (shadeFailed.size > SHADE_FAILED_LIMIT) {
            var firstFailed = shadeFailed.values().next().value
            shadeFailed.delete(firstFailed)
          }
        }
      } else {
        shadeFailed.delete(url)
        shadeCache.delete(url)
        shadeCache.set(url, objectUrl)
        if (shadeCache.size > SHADE_CACHE_LIMIT) {
          var oldestKey = shadeCache.keys().next().value
          var oldestUrl = shadeCache.get(oldestKey)
          shadeCache.delete(oldestKey)
          try { if (oldestUrl) URL.revokeObjectURL(oldestUrl) } catch (e) { /* 忽略 */ }
        }
      }
      flushShadeUrl(url, objectUrl)
    }

    function flushShadeUrl(url, objectUrl) {
      var callbacks = shadeUrlPending.get(url)
      if (!callbacks) return
      shadeUrlPending.delete(url)
      for (var i = 0; i < callbacks.length; i += 1) {
        try { callbacks[i](objectUrl) } catch (e) { /* 忽略 */ }
      }
    }

    function ensureShadeWorker() {
      if (shadeWorker) return shadeWorker
      if (shadeWorkerBroken) return null
      if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        shadeWorkerBroken = true
        return null
      }
      try {
        shadeWorkerUrl = URL.createObjectURL(new Blob([SHADE_WORKER_SOURCE], { type: 'text/javascript' }))
        shadeWorker = new Worker(shadeWorkerUrl)
        shadeWorker.onmessage = function (event) { handleShadeWorkerMessage(event.data) }
        shadeWorker.onerror = function () {
          shadeWorkerBroken = true
          var pendingUrls = []
          shadeUrlPending.forEach(function (callbacks, url) { pendingUrls.push(url) })
          shadeRequests.clear()
          shadeWorker = null
          for (var i = 0; i < pendingUrls.length; i += 1) flushShadeUrl(pendingUrls[i], '')
        }
        return shadeWorker
      } catch (e) {
        shadeWorkerBroken = true
        shadeWorker = null
        return null
      }
    }

    function requestShade(coverUrl, callback) {
      if (!coverUrl || typeof callback !== 'function') return
      if (shadeCache.has(coverUrl)) {
        var cached = shadeCache.get(coverUrl)
        shadeCache.delete(coverUrl)
        shadeCache.set(coverUrl, cached)
        callback(cached)
        return
      }
      if (shadeFailed.has(coverUrl) || shadeWorkerBroken) {
        callback('')
        return
      }
      var waiting = shadeUrlPending.get(coverUrl)
      if (waiting) {
        waiting.push(callback)
        return
      }
      shadeUrlPending.set(coverUrl, [callback])
      var worker = ensureShadeWorker()
      if (!worker) {
        flushShadeUrl(coverUrl, '')
        return
      }
      shadeRequestId += 1
      var requestId = shadeRequestId
      shadeRequests.set(requestId, coverUrl)
      try {
        worker.postMessage({ id: requestId, url: coverUrl })
      } catch (e) {
        shadeRequests.delete(requestId)
        flushShadeUrl(coverUrl, '')
        return
      }
      setTimeout(function () {
        if (!shadeRequests.has(requestId)) return
        shadeRequests.delete(requestId)
        if (!shadeFailed.has(coverUrl)) {
          shadeFailed.add(coverUrl)
          if (shadeFailed.size > SHADE_FAILED_LIMIT) {
            shadeFailed.delete(shadeFailed.values().next().value)
          }
        }
        flushShadeUrl(coverUrl, '')
      }, SHADE_TIMEOUT_MS)
    }

    // ===== 悬停卡面（按需创建并随卡片复用，离开仅由 CSS 隐藏） =====
    function clearFaceShadeTimer(record) {
      if (record && record.shadeTimer) {
        clearTimeout(record.shadeTimer)
        record.shadeTimer = null
      }
    }

    // 对齐上游 optics 延迟：悬停稳定 80ms 后才请求阴影栅格，快速划过卡片不堆积 Worker 任务
    function scheduleFaceShade(record) {
      if (!record) return
      clearFaceShadeTimer(record)
      var cover = record.coverUrl
      if (!cover || !record.faceEl) return
      if (shadeCache.has(cover)) {
        requestFaceShade(record)
        return
      }
      if (shadeFailed.has(cover) || shadeWorkerBroken) return
      var timer = setTimeout(function () {
        if (record.shadeTimer !== timer) return
        record.shadeTimer = null
        if (!record.faceEl || record.coverUrl !== cover || hoverKey !== record.key) return
        requestFaceShade(record)
      }, 80)
      record.shadeTimer = timer
    }

    function updateFaceMeta(record) {
      if (!record.faceEl) return
      var track = record.track
      var title = track && track.title ? String(track.title) : ''
      var artist = track && track.artist ? String(track.artist) : ''
      var displayTitle = title || '未知歌曲'
      var displayArtist = artist || '未知歌手'
      if (record.faceTitle.textContent !== displayTitle) record.faceTitle.textContent = displayTitle
      if (record.faceTitle.title !== displayTitle) record.faceTitle.title = displayTitle
      if (record.faceArtist.textContent !== displayArtist) record.faceArtist.textContent = displayArtist
    }

    function applyShadeToFace(record, objectUrl) {
      if (!record.faceEl || !record.faceShadeEl || !objectUrl) return
      record.faceShadeEl.style.setProperty('--fw-shade-image', 'url("' + objectUrl.replace(/"/g, '%22') + '")')
      record.faceShadeEl.setAttribute('data-shade-cache', 'ready')
    }

    function requestFaceShade(record) {
      var cover = record.coverUrl
      if (!cover) return
      requestShade(cover, function (objectUrl) {
        if (!record.faceEl || record.coverUrl !== cover || !objectUrl) return
        applyShadeToFace(record, objectUrl)
      })
    }

    function setCoverReady(record, ready) {
      if (record.coverReady === ready) return
      record.coverReady = ready
      record.el.setAttribute('data-cover-ready', ready ? 'true' : 'false')
    }

    function buildFace(record) {
      if (record.faceEl) return
      var face = document.createElement('div')
      face.className = 'fw-face'
      var faceShade = document.createElement('span')
      faceShade.className = 'fw-face-shade'
      faceShade.setAttribute('aria-hidden', 'true')
      var meta = document.createElement('div')
      meta.className = 'fw-face-meta'
      var title = document.createElement('strong')
      var artist = document.createElement('span')
      meta.appendChild(title)
      meta.appendChild(artist)
      face.appendChild(faceShade)
      face.appendChild(meta)
      record.faceEl = face
      record.faceShadeEl = faceShade
      record.faceTitle = title
      record.faceArtist = artist
      updateFaceMeta(record)
      record.el.appendChild(face)
    }

    function removeFace(record) {
      if (!record.faceEl) return
      if (record.faceEl.parentNode) record.faceEl.parentNode.removeChild(record.faceEl)
      record.faceEl = null
      record.faceShadeEl = null
      record.faceTitle = null
      record.faceArtist = null
    }

    // 创建卡片 DOM 节点与记录对象；复用池空时才调用
    function createTile() {
      var el = document.createElement('div')
      el.className = 'fw-tile'

      var poster = document.createElement('div')
      poster.className = 'fw-poster'
      var fallback = document.createElement('span')
      fallback.className = 'fw-fallback'
      fallback.setAttribute('aria-hidden', 'true')
      var img = document.createElement('img')
      img.className = 'fw-cover'
      img.alt = ''
      img.draggable = false
      img.decoding = 'async'
      var shade = document.createElement('span')
      shade.className = 'fw-shade'
      shade.setAttribute('aria-hidden', 'true')
      poster.appendChild(fallback)
      poster.appendChild(img)
      poster.appendChild(shade)
      el.appendChild(poster)

      var record = {
        key: '',
        laneId: 0,
        row: 0,
        el: el,
        img: img,
        fallback: fallback,
        fallbackSeed: '',
        faceEl: null,
        faceShadeEl: null,
        faceTitle: null,
        faceArtist: null,
        shadeTimer: null,
        track: null,
        queueIndex: -1,
        coverUrl: '',
        failedCover: '',
        coverReady: false,
        liftTween: Geo.makeTween(0),
        liftTarget: 0,
        paintComposited: false,
        paintVisible: false,
        focusedFlag: false,
        hoverFlag: false,
        activeFlag: false,
        compositedFlag: false,
        hasLayout: false,
        layoutComposite: false,
        layoutWidth: 0,
        layoutHeight: 0,
        lastWidth: 220,
        lastHeight: 220,
        lastTransform: '',
        lastPaintScale: '',
        lastZIndex: '',
        imgLoadHandler: null,
        imgErrorHandler: null
      }
      record.imgLoadHandler = function () {
        if (record.coverUrl && record.coverUrl === img.getAttribute('src')) {
          setCoverReady(record, true)
        }
      }
      record.imgErrorHandler = function () {
        record.failedCover = record.coverUrl
        setCoverReady(record, false)
      }
      img.addEventListener('load', record.imgLoadHandler)
      img.addEventListener('error', record.imgErrorHandler)
      return record
    }

    // 复用池取出一张卡片并重置为全新状态
    function acquireTile(key, laneId, row) {
      var record = tilePool.length ? tilePool.pop() : createTile()
      record.key = key
      record.laneId = laneId
      record.row = row
      record.track = null
      record.queueIndex = -1
      record.coverUrl = ''
      record.failedCover = ''
      record.coverReady = false
      record.liftTween = Geo.makeTween(0)
      record.liftTarget = 0
      record.paintComposited = false
      record.paintVisible = false
      record.focusedFlag = false
      record.hoverFlag = false
      record.activeFlag = false
      record.compositedFlag = false
      record.hasLayout = false
      record.layoutComposite = false
      record.layoutWidth = 0
      record.layoutHeight = 0
      record.lastWidth = 220
      record.lastHeight = 220
      record.lastTransform = ''
      record.lastPaintScale = ''
      record.lastZIndex = ''
      record.fallbackSeed = ''
      record.fallback.style.backgroundImage = ''
      clearFaceShadeTimer(record)
      record.img.removeAttribute('src')
      var el = record.el
      el.setAttribute('data-tile-key', key)
      el.setAttribute('data-lane', String(laneId))
      el.setAttribute('data-row', String(row))
      el.setAttribute('data-focused', 'false')
      el.setAttribute('data-hover', 'false')
      el.setAttribute('data-active', 'false')
      el.setAttribute('data-cover-ready', 'false')
      el.setAttribute('data-paint-visible', 'false')
      el.setAttribute('data-roaming-composited', 'false')
      el.removeAttribute('data-queue-index')
      el.removeAttribute('data-track-id')
      el.style.width = '220px'
      el.style.height = '220px'
      el.style.transform = 'translate3d(0,0,0)'
      el.style.zIndex = ''
      el.style.setProperty('--roaming-paint-scale', '1')
      if (record.faceShadeEl) {
        record.faceShadeEl.removeAttribute('data-shade-cache')
        record.faceShadeEl.style.removeProperty('--fw-shade-image')
      }
      return record
    }

    // 回收卡片节点：移出文档并清空数据源，放回复用池，避免反复创建/销毁 DOM 与图片加载器
    function releaseTile(record) {
      if (!record) return
      clearFaceShadeTimer(record)
      if (record.el.parentNode) record.el.parentNode.removeChild(record.el)
      record.img.removeAttribute('src')
      record.coverUrl = ''
      record.failedCover = ''
      record.track = null
      record.queueIndex = -1
      record.coverReady = false
      record.paintVisible = false
      record.focusedFlag = false
      record.hoverFlag = false
      record.activeFlag = false
      record.el.setAttribute('data-cover-ready', 'false')
      record.el.setAttribute('data-focused', 'false')
      record.el.setAttribute('data-hover', 'false')
      record.el.setAttribute('data-active', 'false')
      record.el.setAttribute('data-paint-visible', 'false')
      record.el.removeAttribute('data-queue-index')
      record.el.removeAttribute('data-track-id')
      if (record.el.style.zIndex) record.el.style.zIndex = ''
      if (record.faceShadeEl) {
        record.faceShadeEl.removeAttribute('data-shade-cache')
        record.faceShadeEl.style.removeProperty('--fw-shade-image')
      }
      if (tilePool.length < MAX_TILES_HARD) {
        tilePool.push(record)
      } else {
        disposeTile(record)
      }
    }

    // 彻底销毁单个卡片（仅在销毁场景或复用池溢出时调用）
    function disposeTile(record) {
      if (!record) return
      clearFaceShadeTimer(record)
      removeFace(record)
      if (record.el.parentNode) record.el.parentNode.removeChild(record.el)
      if (record.img) {
        if (record.imgLoadHandler) record.img.removeEventListener('load', record.imgLoadHandler)
        if (record.imgErrorHandler) record.img.removeEventListener('error', record.imgErrorHandler)
        record.img.removeAttribute('src')
      }
    }

    function bindTileTrack(record, track, queueIndex) {
      record.track = track
      record.queueIndex = queueIndex
      record.el.setAttribute('data-queue-index', String(queueIndex))
      record.el.setAttribute('data-track-id', track ? String(track.id || '') : '')
      if (record.faceEl) updateFaceMeta(record)
      var cover = track && (track.cover || track.coverUrl) ? String(track.cover || track.coverUrl) : ''
      if (cover !== record.coverUrl) {
        record.coverUrl = cover
        record.failedCover = ''
        setCoverReady(record, false)
        if (cover) {
          record.img.src = cover
        } else {
          record.img.removeAttribute('src')
        }
        if (record.faceShadeEl) {
          record.faceShadeEl.removeAttribute('data-shade-cache')
          record.faceShadeEl.style.removeProperty('--fw-shade-image')
        }
        if (record.faceEl && hoverKey === record.key) scheduleFaceShade(record)
      } else if (cover && record.failedCover === cover) {
        setCoverReady(record, false)
      }
      var fallbackKey = (track ? track.id || track.title || '' : '') + '|' + record.key
      if (record.fallbackSeed !== fallbackKey) {
        record.fallbackSeed = fallbackKey
        record.fallback.style.backgroundImage = gradientFor(track, record.key)
      }
    }

    // 移除卡片（转入复用池）
    function removeTile(record) {
      releaseTile(record)
    }

    // ===== 悬浮 =====
    function setHover(key, laneId) {
      if (hoverKey === key) return
      var oldRecord = hoverKey ? tiles.get(hoverKey) : null
      if (oldRecord) {
        clearFaceShadeTimer(oldRecord)
        oldRecord.hoverFlag = false
        oldRecord.activeFlag = false
        oldRecord.el.setAttribute('data-hover', 'false')
        oldRecord.el.setAttribute('data-active', 'false')
      }
      hoverKey = key || null
      hoverLaneId = laneId === undefined || laneId === null ? null : laneId
      var newRecord = key ? tiles.get(key) : null
      if (newRecord) {
        var isFocus = focusedMode && focus.key === key
        if (!isFocus && !newRecord.faceEl) buildFace(newRecord)
        newRecord.hoverFlag = !isFocus
        newRecord.activeFlag = !isFocus
        newRecord.el.setAttribute('data-hover', isFocus ? 'false' : 'true')
        newRecord.el.setAttribute('data-active', isFocus ? 'false' : 'true')
        if (!isFocus) scheduleFaceShade(newRecord)
      }
      markDirty()
    }

    function effectiveHoverLift() {
      return Math.max(0, Number(tuning.hoverLift) || 0) * (profile.hoverLift / 12)
    }

    // 布局补间进度（0~1）：对齐上游 ft()，形态切换期间用旧尺寸加 transform 缩放补偿减少布局写入
    function layoutTransitionProgress(now) {
      var remaining = 0
      var consider = function (tween) {
        if (!tween || !(tween.duration > 0)) return
        var rest = tween.start + tween.duration - now
        if (rest > remaining) remaining = rest
      }
      consider(morphTween)
      for (var i = 0; i < LANE_COUNT; i += 1) consider(lanes[i].widthTween)
      for (var j = 0; j < expansions.length; j += 1) consider(expansions[j].tween)
      if (remaining <= 0) return 0
      return Math.min(1, remaining / LAYOUT_TWEEN_REF_MS)
    }

    // 对齐上游 pc()：变化在容差内时保持旧尺寸（配合 scale 补偿精确视觉尺寸）
    function holdTileDimension(previous, next, tolerance) {
      if (tolerance > 0 && previous !== undefined && previous > 0 &&
        Math.abs(next / previous - 1) <= tolerance) {
        return previous
      }
      return next
    }

    // ===== 相机 =====
    function buildCamera(now, blend, zoom) {
      var scale = (ROAMING_SCALE + (baseScale - ROAMING_SCALE) * blend) * zoom * tuning.cardScale
      var baseTilt = profile.tilt
      return Geo.makeCamera({
        width: W,
        height: H,
        scale: Math.max(0.05, scale),
        tilt: (baseTilt + parallax.current.y) * (1 - blend),
        turn: parallax.current.x * (baseTilt / 12) * (1 - blend),
        depth: profile.depth * (1 - blend),
        panX: panX,
        panY: panY,
        perspective: Math.max(900, W * 0.75)
      })
    }

    // ===== 每帧主循环 =====
    function tick(frameState) {
      if (!mounted) return
      measure()
      if (!sized || !lanesInitialized) return
      var now = nowMs()
      var dt = frameState && isFinite(frameState.dt) ? frameState.dt : 0
      dt = Math.max(0, Math.min(0.1, dt))
      var blend = Geo.sampleTween(morphTween, now)
      pruneExpansions(now)
      var layoutProgress = layoutTransitionProgress(now)
      // 对齐上游 flat/drift 两种呈现：flat 才用 preserve-3d + WAAPI 列位移；
      // drift 与形态切换期间用 JS 更新列位移，避免 3D 相机变化时大量合成层逐帧重新栅格化
      var flatPresentation = blend >= 0.999
      // 形态切换/聚焦期间先展平 3D 上下文（相机 3D 矩阵仍作用于平面整体），避免多张卡片作为独立 3D 层随相机缩放逐帧重新栅格化
      var flatTransform = flatPresentation || layoutProgress > 0.0001
      if (lastFlatPresentation !== flatTransform) {
        lastFlatPresentation = flatTransform
        collage.setAttribute('data-flat', flatTransform ? 'true' : 'false')
      }

      if (dt > 0 && profile.animate) parallax.advance(dt)

      // 列漂移速度：聚焦列、悬停列、有展开中的列暂停，其余按交替方向缓慢漂移；省电档不动
      var driftAllowed = profile.animate && !reducedMotion && document.visibilityState !== 'hidden'
      for (var ui = 0; ui < LANE_COUNT; ui += 1) {
        var lane = lanes[ui]
        var targetVelocity = 0
        if (driftAllowed) {
          var laneFocused = focusedMode && focus.laneId === lane.id
          var laneHovered = hoverLaneId === lane.id
          var laneExpanding = laneHasExpansion(lane.id)
          if (!laneFocused && !laneHovered && !laneExpanding) {
            targetVelocity = DRIFT_SPEED * goldenJitter(lane.id, 0.55) * (lane.id % 2 ? -1 : 1) * tuning.driftSpeed
          }
        }
        lane.velocity = targetVelocity
        if (Math.abs(lane.velocity) > 1e-4 && dt > 0) {
          lane.phase = advancePhase(lane.id, lane.phase, lane.velocity * dt, blend, squareSize)
        }
      }

      var zoom = Math.max(0.05, Geo.sampleTween(zoomTween, now))
      if (panTweenX) {
        panX = Geo.sampleTween(panTweenX, now)
        if (now >= panTweenX.start + panTweenX.duration) panTweenX = null
      }
      if (panTweenY) {
        panY = Geo.sampleTween(panTweenY, now)
        if (now >= panTweenY.start + panTweenY.duration) panTweenY = null
      }

      var shapes = computeShapes(now)
      var cam = buildCamera(now, blend, zoom)
      wrapLanes(shapes, cam)

      // 拖拽后的惯性甩动
      if (inertia) {
        var progress = (now - inertia.start) / inertia.duration
        if (progress >= 1) {
          progress = 1
        }
        var eased = Geo.easeOutCubic(progress)
        var screen = {
          x: inertia.screen.x + inertia.dx * eased,
          y: inertia.screen.y + inertia.dy * eased
        }
        var pan = cam.panForAnchor(inertia.world, screen)
        panX = pan.x
        panY = pan.y
        if (progress >= 1) inertia = null
        cam = buildCamera(now, blend, zoom)
        wrapLanes(shapes, cam)
      }

      // 原位切换锚定：在形变期间把目标卡片钉在其起始屏幕位置，整面墙围绕该点缩放/倾斜/形变
      if (inPlacePan) {
        var anchorShape = shapes[inPlacePan.laneId]
        if (anchorShape) {
          var anchorGeom = tileGeometry(inPlacePan.laneId, inPlacePan.row, anchorShape, now)
          var anchorWorld = {
            x: anchorShape.x + anchorShape.width / 2,
            y: anchorGeom.y + anchorGeom.height / 2 - anchorShape.offset,
            z: 0
          }
          var anchorPan = cam.panForAnchor(anchorWorld, inPlacePan.screen)
          panX = anchorPan.x
          panY = anchorPan.y
          cam = buildCamera(now, blend, zoom)
        }
        if (now >= inPlacePan.until) {
          inPlacePan = null
          if (focusedMode) {
            // 原位进入紧凑态后记录当前机位，后续 Esc/收起返回同一视角
            roamCamera = { panX: panX, panY: panY, zoom: zoom }
          }
        }
      }

      // 聚焦锁定：聚焦卡片吸附到画面中心；新进入聚焦时按原版 je 的方式把
      // 卡片初始屏幕位置平滑过渡到画面中心（360ms），之后持续居中
      if (focusedMode && focus.key && panLock) {
        var focusedShape = shapes[focus.laneId]
        if (focusedShape) {
          var focusedGeom = tileGeometry(focus.laneId, focus.row, focusedShape, now)
          var focusWorld = {
            x: focusedShape.x + focusedShape.width / 2,
            y: focusedGeom.y + focusedGeom.height / 2 - focusedShape.offset,
            z: 0
          }
          var focusScreen = { x: W / 2, y: H / 2 }
          if (pendingFocusPan) {
            if (!pendingFocusPan.fromScreen) {
              var projected = cam.project(focusWorld)
              pendingFocusPan.fromScreen = projected ? { x: projected.x, y: projected.y } : { x: W / 2, y: H / 2 }
            }
            var panProgress = pendingFocusPan.duration > 0
              ? Geo.clamp((now - pendingFocusPan.start) / pendingFocusPan.duration, 0, 1)
              : 1
            var panEase = Geo.cubicInOut(panProgress)
            focusScreen = {
              x: pendingFocusPan.fromScreen.x + ((W / 2) - pendingFocusPan.fromScreen.x) * panEase,
              y: pendingFocusPan.fromScreen.y + ((H / 2) - pendingFocusPan.fromScreen.y) * panEase
            }
            if (panProgress >= 1) pendingFocusPan = null
          }
          var lockedPan = cam.panForAnchor(focusWorld, focusScreen)
          panX = lockedPan.x
          panY = lockedPan.y
          cam = buildCamera(now, blend, zoom)
        }
      }

      var planeTransform = cam.css
      if (plane.style.transform !== planeTransform) plane.style.transform = planeTransform
      lastCamera = cam

      if (!focusedMode && !panTweenX && !panTweenY && !inertia && !drag) {
        roamCamera = { panX: panX, panY: panY, zoom: zoom }
      }

      // 世界可见矩形（用于裁剪与 content-visibility 可见性判定）
      var minLaneX = Infinity
      var maxLaneX = -Infinity
      for (var mi = 0; mi < LANE_COUNT; mi += 1) {
        var sx = shapes[mi].x
        var sw = shapes[mi].width
        if (sx < minLaneX) minLaneX = sx
        if (sx + sw > maxLaneX) maxLaneX = sx + sw
      }
      var view = cam.viewportBounds(minLaneX - 20, maxLaneX + 20)
      var scaleNow = (ROAMING_SCALE + (baseScale - ROAMING_SCALE) * blend) * zoom * tuning.cardScale

      // 裁剪节流（原版 cullIntervalMs / 140px 位移阈值）：
      // 到期、相机位移超阈值、缩放/形态变化或结构变化时才重算卡片集合
      var cameraDistance = Math.hypot(panX - lastCullCamera.x, panY - lastCullCamera.y)
      var needsCull = cullForced ||
        (desiredList.length === 0 && tracks.length > 0) ||
        now - lastCullAt >= profile.cullIntervalMs ||
        cameraDistance >= CULL_DISTANCE_THRESHOLD ||
        Math.abs(scaleNow - lastCullCamera.scale) > 1e-4 ||
        Math.abs(blend - lastCullCamera.blend) > 1e-4
      var cullRan = false
      if (needsCull) {
        cullRan = true
        var overscan = profile.overscan
        var viewLeft = view.x - overscan
        var viewRight = view.x + view.width + overscan
        var viewTop = view.y - overscan
        var viewBottom = view.y + view.height + overscan
        var viewCenterX = view.x + view.width / 2
        var viewCenterY = view.y + view.height / 2
        var candidates = []
        var candidateKeys = new Set()
        var expansionMargin = 420
        for (var ci = 0; ci < LANE_COUNT; ci += 1) {
          var shape = shapes[ci]
          if (shape.x + shape.width < viewLeft || shape.x > viewRight) continue
          var localMin = viewTop + shape.offset - expansionMargin
          var localMax = viewBottom + shape.offset + expansionMargin
          var stepAvg = (squareSize + ROAMING_GAP) * (1 - blend) + ROW_AVG_HEIGHT * blend
          var estimateRow = Math.floor(shape.phaseFloor + localMin / Math.max(80, stepAvg)) - 2
          var guard = 0
          while (guard < 120 && tileLocalY(ci, estimateRow + 1, shape.phaseFloor, blend, squareSize) <= localMin) {
            estimateRow += 1
            guard += 1
          }
          guard = 0
          while (guard < 160 && tileLocalY(ci, estimateRow, shape.phaseFloor, blend, squareSize) > localMin) {
            estimateRow -= 1
            guard += 1
          }
          var row = estimateRow - 1
          var rowCount = 0
          while (rowCount < MAX_ROWS_PER_LANE + 2) {
            var localY = tileLocalY(ci, row, shape.phaseFloor, blend, squareSize)
            if (localY >= localMax) break
            var geom = tileGeometry(ci, row, shape, now)
            var worldTop = geom.y - shape.offset
            var worldBottom = worldTop + geom.height
            if (worldBottom >= viewTop && worldTop <= viewBottom) {
              var key = ci + ':' + row
              if (!candidateKeys.has(key)) {
                var queueIndex = Geo.queueIndexForTile(tracks.length, ci, row)
                var track = queueIndex >= 0 && queueIndex < tracks.length ? tracks[queueIndex] : null
                var tileCenterX = shape.x + shape.width / 2
                var tileCenterY = worldTop + geom.height / 2
                var visible = worldTop <= view.y + view.height + 2 && worldBottom >= view.y - 2 &&
                  shape.x + shape.width >= view.x - 2 && shape.x <= view.x + view.width + 2
                var distance = Math.abs(tileCenterX - viewCenterX) + Math.abs(tileCenterY - viewCenterY)
                candidates.push({
                  key: key,
                  laneId: ci,
                  row: row,
                  queueIndex: queueIndex,
                  track: track,
                  visible: visible,
                  score: (visible ? -1e9 : 0) + distance
                })
                candidateKeys.add(key)
              }
            }
            row += 1
            rowCount += 1
          }
        }

        // 聚焦卡片始终保留（即使被拖出视野外）
        var keepFocus = focusedMode && focus.key ? focus : collapsingFocus
        if (keepFocus && keepFocus.key && !candidateKeys.has(keepFocus.key)) {
          var fShape = shapes[keepFocus.laneId]
          if (fShape) {
            candidates.push({
              key: keepFocus.key,
              laneId: keepFocus.laneId,
              row: keepFocus.row,
              queueIndex: keepFocus.queueIndex,
              track: tracks[keepFocus.queueIndex] || keepFocus.track,
              visible: true,
              score: -1e15
            })
            candidateKeys.add(keepFocus.key)
          }
        }

        // 原版 tileLimit / wideTileLimit：可见卡片超过 tileLimit 时放宽到 min(wideTileLimit, 可见数 + 24)
        var visibleCount = 0
        for (var vi = 0; vi < candidates.length; vi += 1) {
          if (candidates[vi].visible) visibleCount += 1
        }
        var tileLimit = profile.tileLimit
        var limit = visibleCount > tileLimit ? Math.min(profile.wideTileLimit, visibleCount + 24) : tileLimit
        limit = Math.min(limit, MAX_TILES_HARD)
        candidates.sort(function (a, b) {
          if (a.score !== b.score) return a.score - b.score
          return a.laneId - b.laneId || a.row - b.row
        })
        if (candidates.length > limit) candidates = candidates.slice(0, limit)
        candidates.sort(function (a, b) { return a.laneId - b.laneId || a.row - b.row })
        desiredList = candidates.map(function (item) {
          return { key: item.key, laneId: item.laneId, row: item.row, queueIndex: item.queueIndex, track: item.track }
        })
        desiredKeys = new Set(desiredList.map(function (item) { return item.key }))
        lastCullAt = now
        lastCullCamera = { x: panX, y: panY, scale: scaleNow, blend: blend }
        cullForced = false
      }

      var activeFocusKey = focusedMode && focus.key ? focus.key : (collapsingFocus ? collapsingFocus.key : '')
      // 同步卡片节点与几何（每帧只更新视口内/悬停/聚焦卡片；屏外 overscan 卡片仅维护可见标记，大幅减少样式与布局写入）
      for (var di = 0; di < desiredList.length; di += 1) {
        var item = desiredList[di]
        var itemShape = shapes[item.laneId]
        if (!itemShape) continue
        var tileGeom = tileGeometry(item.laneId, item.row, itemShape, now)
        var tileTop = tileGeom.y - itemShape.offset
        var tileBottom = tileTop + tileGeom.height
        var tileLeft = itemShape.x
        var tileRight = tileLeft + itemShape.width
        var inViewport = tileTop <= view.y + view.height + 4 && tileBottom >= view.y - 4 &&
          tileRight >= view.x - 4 && tileLeft <= view.x + view.width + 4
        var record = tiles.get(item.key)
        if (!record) {
          record = acquireTile(item.key, item.laneId, item.row)
          tiles.set(item.key, record)
        }
        if (record.el.parentNode !== lanes[item.laneId].el) {
          lanes[item.laneId].el.appendChild(record.el)
        }
        if (record.track !== item.track || record.queueIndex !== item.queueIndex) {
          bindTileTrack(record, item.track, item.queueIndex)
        }
        var isFocused = activeFocusKey !== '' && activeFocusKey === item.key
        var isHovered = hoverKey === item.key && !isFocused
        // 屏外卡片（含 overscan 内）跳过渲染：原版 data-paint-visible + content-visibility
        var paintVisible = isFocused || isHovered || inViewport
        if (record.paintVisible !== paintVisible) {
          record.paintVisible = paintVisible
          record.el.setAttribute('data-paint-visible', paintVisible ? 'true' : 'false')
        }
        if (record.focusedFlag !== isFocused) {
          record.focusedFlag = isFocused
          record.el.setAttribute('data-focused', isFocused ? 'true' : 'false')
        }
        if (record.hoverFlag !== isHovered) {
          record.hoverFlag = isHovered
          record.el.setAttribute('data-hover', isHovered ? 'true' : 'false')
        }
        if (record.activeFlag !== isHovered) {
          record.activeFlag = isHovered
          record.el.setAttribute('data-active', isHovered ? 'true' : 'false')
        }
        if (isFocused && focusCardEl && focusCardEl.parentNode !== record.el) {
          record.el.appendChild(focusCardEl)
        }
        // 悬停卡面按需创建并随卡片缓存，不再反复移除/重建带 backdrop-filter 的 DOM
        if (isHovered) {
          if (!record.faceEl) {
            buildFace(record)
            scheduleFaceShade(record)
          }
        }
        if (!paintVisible) continue
        var targetLift = isHovered ? effectiveHoverLift() : 0
        if (isFocused) targetLift = 0
        if (record.liftTarget !== targetLift) {
          record.liftTarget = targetLift
          record.liftTween = Geo.retargetTween(record.liftTween, targetLift, now, animDuration(Geo.HOVER_LIFT_MS))
        }
        var lift = isFocused ? 0 : Geo.sampleTween(record.liftTween, now)
        var naturalWidth = itemShape.width
        var naturalHeight = tileGeom.height
        // 低分辨率合成（原版 mc）：聚焦且封面就绪的卡片始终保持 520 布局宽度再 transform 缩放，
        // 收起/切入过程中尺寸变化不再触发焦点卡内部 cqw 布局重排
        var hasCover = record.coverReady && !!record.coverUrl
        var composite = isFocused && hasCover
        record.paintComposited = composite
        var compositeScale = composite ? naturalWidth / PAINT_MAX_WIDTH : 1
        // 对齐上游 mc()：形态切换期间非聚焦卡片宽高在 6% 容差内保持旧值，用 transform scale 补偿精确视觉尺寸，
        // 避免每帧批量写 width/height 触发整墙布局；聚焦卡片保持精确尺寸保证歌词排版不缩放变形
        var tolerance = isFocused ? 0 : layoutProgress * LAYOUT_DIM_TOLERANCE
        var prevWidth = record.hasLayout && record.layoutComposite === composite ? record.layoutWidth : undefined
        var prevHeight = record.hasLayout && record.layoutComposite === composite ? record.layoutHeight : undefined
        var targetPaintWidth = composite ? PAINT_MAX_WIDTH : naturalWidth
        var targetPaintHeight = composite ? naturalHeight / compositeScale : naturalHeight
        var paintWidth = holdTileDimension(prevWidth, targetPaintWidth, tolerance)
        var paintHeight = holdTileDimension(prevHeight, targetPaintHeight, tolerance)
        record.hasLayout = true
        record.layoutComposite = composite
        record.layoutWidth = paintWidth
        record.layoutHeight = paintHeight
        var scaleX = composite ? compositeScale : naturalWidth / Math.max(0.01, paintWidth)
        var scaleY = naturalHeight / Math.max(0.01, paintHeight)
        var transform = 'translate3d(0,' + tileGeom.y.toFixed(2) + 'px,' + lift.toFixed(2) + 'px)'
        if (Math.abs(scaleX - scaleY) < 1e-4) {
          if (Math.abs(scaleX - 1) > 1e-4) transform += ' scale(' + scaleX.toFixed(5) + ')'
        } else {
          transform += ' scale(' + scaleX.toFixed(5) + ',' + scaleY.toFixed(5) + ')'
        }
        if (Math.abs(record.lastWidth - paintWidth) > 0.02) {
          record.lastWidth = paintWidth
          record.el.style.width = paintWidth.toFixed(2) + 'px'
        }
        if (Math.abs(record.lastHeight - paintHeight) > 0.02) {
          record.lastHeight = paintHeight
          record.el.style.height = paintHeight.toFixed(2) + 'px'
        }
        if (record.lastTransform !== transform) {
          record.lastTransform = transform
          record.el.style.transform = transform
        }
        var paintScaleText = compositeScale.toFixed(4)
        if (record.lastPaintScale !== paintScaleText) {
          record.lastPaintScale = paintScaleText
          record.el.style.setProperty('--roaming-paint-scale', paintScaleText)
        }
        if (record.compositedFlag !== composite) {
          record.compositedFlag = composite
          record.el.setAttribute('data-roaming-composited', composite ? 'true' : 'false')
        }
        var zIndex = isFocused ? '7' : ''
        if (record.lastZIndex !== zIndex) {
          record.lastZIndex = zIndex
          record.el.style.zIndex = zIndex
        }
      }

      // 移除裁剪集合之外的旧卡片（仅重算裁剪后执行），节点回收到复用池
      if (cullRan) {
        var staleKeys = []
        tiles.forEach(function (record, key) {
          if (!desiredKeys.has(key)) staleKeys.push(key)
        })
        for (var si = 0; si < staleKeys.length; si += 1) {
          var stale = tiles.get(staleKeys[si])
          if (stale && stale.el.contains && stale.el.contains(focusCardEl) && focusCardEl) {
            if (focusCardEl.parentNode) focusCardEl.parentNode.removeChild(focusCardEl)
          }
          releaseTile(stale)
          tiles.delete(staleKeys[si])
        }
        if (hoverKey && !tiles.has(hoverKey)) {
          hoverKey = null
          hoverLaneId = null
        }
      }

      // 列位移绘制
      for (var pi = 0; pi < LANE_COUNT; pi += 1) {
        var laneShape = shapes[pi]
        paintLane(lanes[pi], laneShape.x, laneShape.offset, lanes[pi].velocity, now, driftAllowed && flatPresentation)
      }
      dirty = false
    }

    // ===== 指针交互 =====
    function eventTargetTile(event) {
      if (!event || !event.target || !event.target.closest) return null
      var target = event.target.closest('.fw-tile')
      if (!target || !collage.contains(target)) return null
      return target
    }

    function onCollagePointerMove(event) {
      if (pinch) return
      if (drag && drag.moved) return
      var rect = collage.getBoundingClientRect()
      var px = event.clientX - rect.left
      var py = event.clientY - rect.top
      if (!reducedMotion && profile.animate && profile.tilt > 0) parallax.hover({ x: px, y: py }, W, H)
      var target = eventTargetTile(event)
      if (target) {
        var key = target.getAttribute('data-tile-key')
        var record = tiles.get(key)
        setHover(key, record ? record.laneId : null)
      } else {
        setHover(null, null)
      }
      markDirty()
    }

    function onCollagePointerLeave() {
      if (drag && drag.moved) return
      setHover(null, null)
      parallax.hold()
      markDirty()
    }

    function releasePointerCapture(pointerId) {
      try {
        if (collage.hasPointerCapture && collage.hasPointerCapture(pointerId)) collage.releasePointerCapture(pointerId)
      } catch (e) { /* 忽略 */ }
    }

    function beginDrag(pointerId, clientX, clientY) {
      setHover(null, null)
      panTweenX = null
      panTweenY = null
      inertia = null
      drag = {
        id: pointerId,
        x: clientX,
        y: clientY,
        lastX: clientX,
        lastY: clientY,
        moved: false,
        anchor: null,
        samples: [{ x: clientX, y: clientY, at: performance.now() }]
      }
    }

    // 取当前按下的前两根触摸指针（Map 保持按下顺序）
    function firstTwoTouchIds() {
      var ids = []
      touchPointers.forEach(function (_point, pointerId) {
        if (ids.length < 2) ids.push(pointerId)
      })
      return ids
    }

    // 进入双指捏合：终止单指拖拽/惯性/平移补间，以双指初始中点为世界锚点；
    // 缩放过程中锚点跟随双指中点移动（等价于同时双指平移），聚焦锁定（panLock）时仍由聚焦卡片居中
    function beginPinch() {
      var ids = firstTwoTouchIds()
      if (ids.length < 2) return
      var a = touchPointers.get(ids[0])
      var b = touchPointers.get(ids[1])
      if (!a || !b) return
      var now = nowMs()
      cancelPendingFocusClick()
      suppressClickUntil = performance.now() + 300
      if (drag) {
        releasePointerCapture(drag.id)
        drag = null
        collage.removeAttribute('data-dragging')
      }
      panTweenX = null
      panTweenY = null
      inertia = null
      inPlacePan = null
      parallax.hold()
      setHover(null, null)
      var rect = collage.getBoundingClientRect()
      var midX = (a.x + b.x) / 2 - rect.left
      var midY = (a.y + b.y) / 2 - rect.top
      var dist = Math.hypot(b.x - a.x, b.y - a.y)
      pinch = {
        ids: ids,
        lastDist: Math.max(1, dist),
        zoom: Geo.sampleTween(zoomTween, now),
        anchorWorld: lastCamera ? lastCamera.unproject({ x: midX, y: midY }) : null
      }
      markDirty()
    }

    function updatePinch() {
      if (!pinch) return
      var a = touchPointers.get(pinch.ids[0])
      var b = touchPointers.get(pinch.ids[1])
      if (!a || !b) return
      var now = nowMs()
      var rect = collage.getBoundingClientRect()
      var midX = (a.x + b.x) / 2 - rect.left
      var midY = (a.y + b.y) / 2 - rect.top
      var dist = Math.hypot(b.x - a.x, b.y - a.y)
      var ratio = dist / pinch.lastDist
      pinch.lastDist = Math.max(1, dist)
      var nextZoom = Geo.clamp(pinch.zoom * ratio, ZOOM_MIN, ZOOM_MAX)
      pinch.zoom = nextZoom
      zoomTween = Geo.retargetTween(zoomTween, nextZoom, now, 0)
      if (pinch.anchorWorld && !panLock) {
        var blend = Geo.sampleTween(morphTween, now)
        var cam = buildCamera(now, blend, nextZoom)
        var pan = cam.panForAnchor(pinch.anchorWorld, { x: midX, y: midY })
        panX = pan.x
        panY = pan.y
      }
      markDirty()
    }

    function onCollagePointerDown(event) {
      if (event.pointerType === 'touch') {
        touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
        if (touchPointers.size >= 2) {
          event.preventDefault()
          if (!pinch) beginPinch()
          return
        }
      } else if (event.button !== 0 || !event.isPrimary) {
        return
      }
      try { collage.focus({ preventScroll: true }) } catch (e) { /* 忽略 */ }
      beginDrag(event.pointerId, event.clientX, event.clientY)
    }

    function onWindowPointerMove(event) {
      if (event.pointerType === 'touch' && touchPointers.has(event.pointerId)) {
        var contact = touchPointers.get(event.pointerId)
        contact.x = event.clientX
        contact.y = event.clientY
        if (pinch) {
          event.preventDefault()
          updatePinch()
          return
        }
      }
      if (!drag || event.pointerId !== drag.id) return
      if (event.pointerType !== 'touch' && !(event.buttons & 1)) {
        finishDrag(event, false)
        return
      }
      var dx = event.clientX - drag.x
      var dy = event.clientY - drag.y
      if (!drag.moved && Math.hypot(dx, dy) <= 4) return
      if (!drag.moved) {
        drag.moved = true
        panLock = false
        pendingFocusPan = null
        inPlacePan = null
        var rect = collage.getBoundingClientRect()
        drag.anchor = lastCamera ? lastCamera.unproject({ x: drag.x - rect.left, y: drag.y - rect.top }) : null
        parallax.beginDrag()
        try { collage.setPointerCapture(event.pointerId) } catch (e) { /* 忽略 */ }
        collage.setAttribute('data-dragging', 'true')
        setHover(null, null)
      }
      event.preventDefault()
      var moveX = event.clientX - drag.lastX
      var moveY = event.clientY - drag.lastY
      drag.lastX = event.clientX
      drag.lastY = event.clientY
      if (profile.animate) parallax.drag(moveX, moveY, W, H)
      if (drag.anchor && lastCamera) {
        var rect2 = collage.getBoundingClientRect()
        var pan = lastCamera.panForAnchor(drag.anchor, {
          x: event.clientX - rect2.left,
          y: event.clientY - rect2.top
        })
        panX = pan.x
        panY = pan.y
      } else {
        var scale = Math.max(0.01, (ROAMING_SCALE + (baseScale - ROAMING_SCALE) * Geo.sampleTween(morphTween, nowMs())) *
          Geo.sampleTween(zoomTween, nowMs()) * tuning.cardScale)
        panX -= moveX / scale
        panY -= moveY / scale
      }
      drag.samples.push({ x: event.clientX, y: event.clientY, at: performance.now() })
      if (drag.samples.length > 12) drag.samples.shift()
      markDirty()
    }

    function finishDrag(event, allowClick) {
      if (!drag) return
      var current = drag
      drag = null
      releasePointerCapture(current.id)
      collage.removeAttribute('data-dragging')
      parallax.hold()
      if (current.moved) {
        suppressClickUntil = performance.now() + 300
        var samples = current.samples
        var last = samples[samples.length - 1]
        var first = samples[0]
        if (samples.length > 1 && performance.now() - last.at < 90) {
          var elapsed = Math.max(16, last.at - first.at)
          var vx = (last.x - first.x) / elapsed
          var vy = (last.y - first.y) / elapsed
          var speed = Math.hypot(vx, vy)
          if (speed > 0.025 && lastCamera && profile.animate) {
            var rect = collage.getBoundingClientRect()
            var world = lastCamera.unproject({ x: last.x - rect.left, y: last.y - rect.top })
            if (world) {
              var distance = Math.min((speed * FLING_DURATION_MS) / 3, FLING_MAX_DISTANCE)
              inertia = {
                world: world,
                screen: { x: last.x - rect.left, y: last.y - rect.top },
                dx: (vx / speed) * distance,
                dy: (vy / speed) * distance,
                start: nowMs(),
                duration: FLING_DURATION_MS
              }
            }
          }
        }
        markDirty()
      }
      if (!allowClick && event) suppressClickUntil = performance.now() + 300
    }

    function handleTouchPointerEnd(event, allowClick) {
      var id = event.pointerId
      if (!touchPointers.has(id)) {
        if (drag && drag.id === id) finishDrag(event, allowClick)
        return
      }
      touchPointers.delete(id)
      if (pinch) {
        if (pinch.ids[0] !== id && pinch.ids[1] !== id) return
        pinch = null
        suppressClickUntil = performance.now() + 300
        cancelPendingFocusClick()
        parallax.hold()
        if (touchPointers.size >= 2) {
          beginPinch()
          return
        }
        if (touchPointers.size === 1) {
          // 双指之一抬起：剩余手指无缝接续为单指拖拽
          var remainingId = null
          touchPointers.forEach(function (_point, pointerId) { remainingId = pointerId })
          var remaining = touchPointers.get(remainingId)
          if (remaining) beginDrag(remainingId, remaining.x, remaining.y)
          markDirty()
          return
        }
        drag = null
        markDirty()
        return
      }
      if (drag && drag.id === id) finishDrag(event, allowClick)
    }

    function onWindowPointerUp(event) {
      if (event.pointerType === 'touch') {
        handleTouchPointerEnd(event, true)
        return
      }
      if (!drag || event.pointerId !== drag.id) return
      finishDrag(event, true)
    }

    function onWindowPointerCancel(event) {
      if (event.pointerType === 'touch') {
        handleTouchPointerEnd(event, false)
        return
      }
      if (!drag || event.pointerId !== drag.id) return
      finishDrag(event, false)
    }

    function cancelPendingFocusClick() {
      if (!pendingFocusClick) return
      clearTimeout(pendingFocusClick.timer)
      pendingFocusClick = null
    }

    function scheduleSingleClickFocus(key, now) {
      cancelPendingFocusClick()
      // 单击放大约延迟 100ms：双击过快时可在第二击取消，避免卡片提前移位造成误触发
      var timer = setTimeout(function () {
        if (!pendingFocusClick || pendingFocusClick.timer !== timer) return
        pendingFocusClick = null
        if (!mounted) return
        if (focusedMode && focus.key === key) return
        focusTileByKey(key)
        markDirty()
      }, SINGLE_CLICK_FOCUS_DELAY_MS)
      pendingFocusClick = { key: key, timer: timer, at: now }
    }

    // 右键在紧凑模式（聚焦卡片 / 平面紧密卡片墙）与稀疏模式（三维漫游方形照片墙）之间切换
    function onCollageContextMenu(event) {
      event.preventDefault()
      event.stopPropagation()
      cancelPendingFocusClick()
      if (focusedMode) {
        collapseFocus(true, true)
      } else {
        focusCurrentInPlace()
      }
      markDirty()
    }

    function onCollageClick(event) {
      if (performance.now() < suppressClickUntil) return
      var target = eventTargetTile(event)
      var now = nowMs()
      if (!target) return
      var key = target.getAttribute('data-tile-key')
      // 第二次 click 交给 dblclick 事件处理：取消待执行的单击放大，避免重复放大/提前移位
      if (event.detail >= 2) {
        cancelPendingFocusClick()
        event.preventDefault()
        event.stopPropagation()
        return
      }
      // 单击放大：聚焦该卡片（不切歌）；已聚焦卡片保持放大，收起漫游用 Esc
      lastActed = { key: key, at: now }
      if (focusedMode && focus.key === key) return
      scheduleSingleClickFocus(key, now)
    }

    function onCollageDblClick(event) {
      cancelPendingFocusClick()
      var now = nowMs()
      var target = eventTargetTile(event)
      var key = ''
      if (target) {
        key = target.getAttribute('data-tile-key')
      } else if (lastActed.key && now - lastActed.at <= DOUBLE_CLICK_WINDOW_MS && tiles.has(lastActed.key)) {
        // 首击放大后卡片移动导致第二击落到空白/其它元素：仍按首击卡片判定双击
        key = lastActed.key
      }
      if (key && tiles.has(key)) {
        var record = tiles.get(key)
        if (!focusedMode || focus.key !== key) focusTileByKey(key)
        lastActed = { key: key, at: now }
        if (record && record.queueIndex >= 0 && options.onTrackPick) {
          options.onTrackPick(record.queueIndex, record.track, key)
        }
        event.preventDefault()
        event.stopPropagation()
        markDirty()
        return
      }
      resetView()
    }

    // ===== 原生触控板双指平移与缩放（Windows 精确式触控板原始触点，绕开系统轴向锁定） =====
    // 每帧同时用双指中点位移平移、双指间距变化缩放，并以手势起点的屏幕中心世界点为锚，
    // 确保两个方向与缩放逐帧同步响应，不经过系统 ctrl+wheel 捏合合成，因而没有阈值延迟
    function applyTouchpadTransform(gesture, nextZoom, dxPx, dyPx, now) {
      // 直接落定缩放补间，避免现有 320ms 缓动拖慢细微缩放反馈
      zoomTween = Geo.retargetTween(zoomTween, nextZoom, now, 0)
      var blend = Geo.sampleTween(morphTween, now)
      if (gesture.anchorWorld) {
        var target = {
          x: gesture.baseX + gesture.accX,
          y: gesture.baseY + gesture.accY
        }
        var cam = buildCamera(now, blend, nextZoom)
        var pan = cam.panForAnchor(gesture.anchorWorld, target)
        panX = pan.x
        panY = pan.y
        return
      }
      // 极早期尚未拿到相机时的兜底：按相对位移累加（平面平移下与当前 pan 无关）
      var scale = Math.max(0.01, (ROAMING_SCALE + (baseScale - ROAMING_SCALE) * blend) *
        nextZoom * tuning.cardScale)
      panX += dxPx / scale
      panY += dyPx / scale
    }

    function beginTouchpadGesture(frame, idKey, widthMm, heightMm, cx, cy, distMm, perfNow) {
      // 与 wheel 平移分支一致：开始手势即解除聚焦锁定并清理补间/惯性
      panLock = false
      pendingFocusPan = null
      inPlacePan = null
      inertia = null
      panTweenX = null
      panTweenY = null
      touchpadWheelBlockArmed = false
      touchpadWheelBlockUntil = 0
      touchpadWheelLastBlockedAt = 0
      var now = nowMs()
      var startZoom = Geo.clamp(Geo.sampleTween(zoomTween, now), ZOOM_MIN, ZOOM_MAX)
      zoomTween = Geo.retargetTween(zoomTween, startZoom, now, 0)
      var anchorCam = lastCamera
      if (!anchorCam) {
        anchorCam = buildCamera(now, Geo.sampleTween(morphTween, now), startZoom)
      }
      var anchorWorld = anchorCam ? anchorCam.unproject({ x: W / 2, y: H / 2 }) : null
      touchpadGesture = {
        idKey: idKey,
        device: String((frame && frame.device) || ''),
        widthMm: widthMm,
        heightMm: heightMm,
        lastX: cx,
        lastY: cy,
        lastDist: Math.max(0.5, distMm),
        zoom: startZoom,
        anchorWorld: anchorWorld,
        accX: 0,
        accY: 0,
        baseX: W / 2,
        baseY: H / 2,
        samples: [{ x: W / 2, y: H / 2, at: perfNow }]
      }
      markDirty()
    }

    // 结束触控板手势：用手势末尾约 80ms 的样本速度启动现有 inertia；
    // 空帧（宿主失焦/隐藏/停用补发）只中止手势不甩动
    function endTouchpadGesture(allowFling) {
      var gesture = touchpadGesture
      if (!gesture) return
      touchpadGesture = null
      var perfNow = performance.now()
      // 抬手后系统惯性仍会补发 wheel，先屏蔽平移再按连续事件间隔续期
      touchpadWheelBlockUntil = perfNow + TOUCHPAD_WHEEL_BLOCK_MS
      touchpadWheelBlockArmed = false
      if (allowFling) {
        var samples = gesture.samples
        if (samples.length >= 2) {
          var last = samples[samples.length - 1]
          if (perfNow - last.at <= 90) {
            var windowStart = last.at - TOUCHPAD_FLING_WINDOW_MS
            var first = samples[0]
            for (var i = 0; i < samples.length - 1; i += 1) {
              if (samples[i + 1].at >= windowStart) {
                first = samples[i]
                break
              }
            }
            var elapsed = Math.max(16, last.at - first.at)
            var vx = (last.x - first.x) / elapsed
            var vy = (last.y - first.y) / elapsed
            var speed = Math.hypot(vx, vy)
            if (speed > 0.025 && profile.animate) {
              // 以当前 pan 状态重建一次相机求锚点世界坐标，保证惯性首帧与抬手位置连续
              var now = nowMs()
              var blend = Geo.sampleTween(morphTween, now)
              var zoom = Math.max(0.05, Geo.sampleTween(zoomTween, now))
              var cam = buildCamera(now, blend, zoom)
              var world = cam.unproject({ x: last.x, y: last.y })
              if (world) {
                var distance = Math.min((speed * FLING_DURATION_MS) / 3, FLING_MAX_DISTANCE)
                inertia = {
                  world: world,
                  screen: { x: last.x, y: last.y },
                  dx: (vx / speed) * distance,
                  dy: (vy / speed) * distance,
                  start: now,
                  duration: FLING_DURATION_MS
                }
              }
            }
          }
        }
      }
      markDirty()
    }

    // 宿主转发的触控板帧：仅「恰好两指 tip 为真且非手掌误触」时平移；
    // 抬手帧以 tip:false 出现、之后直接停报，因此结束条件按有效触点数判断而非 contacts.length
    function onTouchpadFrame(frame) {
      if (!mounted) return
      var contacts = frame && Array.isArray(frame.contacts) ? frame.contacts : []
      var perfNow = performance.now()
      if (!contacts.length) {
        if (touchpadGesture) endTouchpadGesture(false)
        return
      }
      var active = []
      for (var i = 0; i < contacts.length; i += 1) {
        var contact = contacts[i]
        if (contact && contact.tip === true && contact.confident !== false) active.push(contact)
      }
      if (active.length !== 2) {
        if (touchpadGesture) endTouchpadGesture(true)
        return
      }
      var a = active[0]
      var b = active[1]
      var ax = Number(a.x)
      var ay = Number(a.y)
      var bx = Number(b.x)
      var by = Number(b.y)
      if (!isFinite(ax) || !isFinite(ay) || !isFinite(bx) || !isFinite(by)) return
      var idKey = [String(a.id), String(b.id)].sort().join(',')
      var device = String((frame && frame.device) || '')
      if (touchpadGesture && (touchpadGesture.idKey !== idKey || touchpadGesture.device !== device)) {
        // 触点换了一批（旧两指抬起后新两指落下）：结束旧手势，按新手势重新开始
        endTouchpadGesture(false)
      }
      var widthMm = Number(frame.widthMm)
      if (!(widthMm > 0)) widthMm = TOUCHPAD_DEFAULT_WIDTH_MM
      var heightMm = Number(frame.heightMm)
      if (!(heightMm > 0)) heightMm = TOUCHPAD_DEFAULT_HEIGHT_MM
      if (!touchpadGesture) {
        var startDist = Math.hypot((bx - ax) * widthMm, (by - ay) * heightMm)
        beginTouchpadGesture(frame, idKey, widthMm, heightMm,
          ((ax + bx) / 2) * widthMm, ((ay + by) / 2) * heightMm, startDist, perfNow)
        return
      }
      var gesture = touchpadGesture
      var cx = ((ax + bx) / 2) * gesture.widthMm
      var cy = ((ay + by) / 2) * gesture.heightMm
      var dxMm = cx - gesture.lastX
      var dyMm = cy - gesture.lastY
      gesture.lastX = cx
      gesture.lastY = cy
      // 双指间距按物理毫米计算，和同帧中点位移一起驱动缩放与平移
      var distMm = Math.max(0.5, Math.hypot((bx - ax) * gesture.widthMm, (by - ay) * gesture.heightMm))
      var ratio = distMm / gesture.lastDist
      gesture.lastDist = distMm
      var nextZoom = Geo.clamp(gesture.zoom * ratio, ZOOM_MIN, ZOOM_MAX)
      var zoomChanged = nextZoom !== gesture.zoom
      gesture.zoom = nextZoom
      if (dxMm === 0 && dyMm === 0 && !zoomChanged) return
      // 自然滚动方向与 wheel 平移一致：内容跟随手指移动（毫米 → 屏幕像素）
      var dxPx = dxMm * TOUCHPAD_PX_PER_MM
      var dyPx = dyMm * TOUCHPAD_PX_PER_MM
      gesture.accX += dxPx
      gesture.accY += dyPx
      applyTouchpadTransform(gesture, nextZoom, dxPx, dyPx, nowMs())
      gesture.samples.push({ x: gesture.baseX + gesture.accX, y: gesture.baseY + gesture.accY, at: perfNow })
      if (gesture.samples.length > 32) gesture.samples.shift()
      markDirty()
    }

    // 原生触控板手势进行中或刚结束时，系统仍会补发 wheel（含系统合成的 ctrl+wheel 捏合缩放）；
    // 手势期间直接屏蔽，结束后按连续事件间隔续期屏蔽，避免与原始触点叠加成双倍位移/缩放
    function touchpadWheelBlocked(perfNow) {
      if (touchpadGesture) {
        touchpadWheelBlockArmed = true
        touchpadWheelLastBlockedAt = perfNow
        touchpadWheelBlockUntil = perfNow + TOUCHPAD_WHEEL_BLOCK_MS
        return true
      }
      if (perfNow < touchpadWheelBlockUntil) {
        if (!touchpadWheelBlockArmed || perfNow - touchpadWheelLastBlockedAt <= TOUCHPAD_WHEEL_STREAM_GAP_MS) {
          touchpadWheelBlockArmed = true
          touchpadWheelLastBlockedAt = perfNow
          touchpadWheelBlockUntil = perfNow + TOUCHPAD_WHEEL_BLOCK_MS
          return true
        }
      }
      touchpadWheelBlockArmed = false
      return false
    }

    function onCollageWheel(event) {
      if (!collage.contains(event.target)) return
      event.preventDefault()
      var now = nowMs()
      var deltaX = event.deltaX || 0
      var deltaY = event.deltaY || 0
      if (!deltaX && !deltaY) return
      var discrete = event.deltaMode !== 0 ||
        (Math.abs(deltaX) < 1 && Math.abs(deltaY) >= 80 && Math.floor(deltaY) === deltaY)
      var perfNow = performance.now()
      if (event.ctrlKey || discrete) {
        // 原生触控板双指缩放已由原始触点逐帧直接处理，这里屏蔽其触发的 ctrl+wheel 合成缩放；
        // 普通鼠标 ctrl+滚轮缩放在无触控板手势时照常生效
        if (event.ctrlKey && touchpadWheelBlocked(perfNow)) return
        var clampedDelta = Geo.clamp(deltaY, -180, 180)
        var factor = Math.exp(-clampedDelta * (event.ctrlKey ? 0.01 : 0.0015))
        var nextZoom = Geo.clamp(zoomTween.to * factor, ZOOM_MIN, ZOOM_MAX)
        zoomTween = Geo.retargetTween(zoomTween, nextZoom, now, animDuration(320))
      } else {
        if (touchpadWheelBlocked(perfNow)) return
        panLock = false
        pendingFocusPan = null
        inertia = null
        panTweenX = null
        panTweenY = null
        var rect = collage.getBoundingClientRect()
        var px = event.clientX - rect.left
        var py = event.clientY - rect.top
        var world = lastCamera ? lastCamera.unproject({ x: px, y: py }) : null
        if (lastCamera && world) {
          // lastCamera 只在每帧 tick 里刷新，一帧内可能连续到达多个 wheel 事件
          // （触控板斜向滑动常拆成仅含 deltaX、仅含 deltaY 的交替事件）。
          // 若直接把 panForAnchor 的绝对结果写回，后一个事件会以上一帧的 pan 为基准
          // 覆盖前一个事件的位移，表现为一次只动一个方向的卡顿；
          // 这里改为取相对位移并累加到当前 pan 上（平面平移下该位移与 pan 无关）
          var from = lastCamera.panForAnchor(world, { x: px, y: py })
          var to = lastCamera.panForAnchor(world, { x: px - deltaX, y: py - deltaY })
          panX += to.x - from.x
          panY += to.y - from.y
        } else {
          var scale = Math.max(0.01, (ROAMING_SCALE + (baseScale - ROAMING_SCALE) * Geo.sampleTween(morphTween, now)) *
            Geo.sampleTween(zoomTween, now) * tuning.cardScale)
          panX -= deltaX / scale
          panY -= deltaY / scale
        }
      }
      markDirty()
    }

    function zoomBy(delta) {
      var now = nowMs()
      var nextZoom = Geo.clamp(zoomTween.to + delta, ZOOM_MIN, ZOOM_MAX)
      zoomTween = Geo.retargetTween(zoomTween, nextZoom, now, animDuration(420))
      markDirty()
    }

    function panBy(deltaX, deltaY) {
      var now = nowMs()
      panLock = false
      pendingFocusPan = null
      inPlacePan = null
      inertia = null
      var zoom = Math.max(0.05, Geo.sampleTween(zoomTween, now))
      var blend = Geo.sampleTween(morphTween, now)
      var scale = Math.max(0.01, (ROAMING_SCALE + (baseScale - ROAMING_SCALE) * blend) * zoom * tuning.cardScale)
      var baseX = panTweenX ? Geo.sampleTween(panTweenX, now) : panX
      var baseY = panTweenY ? Geo.sampleTween(panTweenY, now) : panY
      var panDuration = animDuration(280)
      if (panDuration > 0) {
        panTweenX = { from: baseX, to: baseX + deltaX / scale, start: now, duration: panDuration }
        panTweenY = { from: baseY, to: baseY + deltaY / scale, start: now, duration: panDuration }
      } else {
        panX = baseX + deltaX / scale
        panY = baseY + deltaY / scale
        panTweenX = null
        panTweenY = null
      }
      markDirty()
    }

    function onCollageKeyDown(event) {
      if (event.target && event.target.closest && event.target.closest('input,textarea,select,[contenteditable="true"]')) return
      if (event.key === 'Escape') {
        if (focusedMode) {
          event.preventDefault()
          event.stopPropagation()
          collapseFocus(true)
        }
        return
      }
      if (event.key === 'Home') {
        event.preventDefault()
        resetView()
        return
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        zoomBy(0.15)
        return
      }
      if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        zoomBy(-0.15)
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        panBy(-180, 0)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        panBy(180, 0)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        panBy(0, -200)
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        panBy(0, 200)
      }
    }

    // ===== 监听与观察器 =====
    var resizeObserver = null
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(function () { measure() })
      resizeObserver.observe(root)
    }
    collage.addEventListener('pointermove', onCollagePointerMove)
    collage.addEventListener('pointerleave', onCollagePointerLeave)
    collage.addEventListener('pointerdown', onCollagePointerDown, { passive: false })
    collage.addEventListener('click', onCollageClick)
    collage.addEventListener('dblclick', onCollageDblClick)
    collage.addEventListener('contextmenu', onCollageContextMenu)
    collage.addEventListener('wheel', onCollageWheel, { passive: false })
    collage.addEventListener('keydown', onCollageKeyDown)
    window.addEventListener('pointermove', onWindowPointerMove, { passive: false })
    window.addEventListener('pointerup', onWindowPointerUp)
    window.addEventListener('pointercancel', onWindowPointerCancel)

    // ===== 对外接口 =====
    function setTracks(list, index) {
      tracks = Array.isArray(list) ? list : []
      currentIndex = index >= 0 && index < tracks.length ? Math.floor(index) : (tracks.length ? 0 : -1)
      if (!tracks.length) {
        if (focusedMode) collapseFocus(false)
        tiles.forEach(function (record) { removeTile(record) })
        tiles.clear()
        desiredList = []
        desiredKeys = new Set()
        markNeedsCull()
        markDirty()
        return
      }
      if (!sized || !lanesInitialized) {
        pendingFocus = true
        markNeedsCull()
        markDirty()
        return
      }
      if (focusedMode) {
        syncFocusedToCurrent(true)
      } else if (!hasEverFocused) {
        startInitialFocus()
      }
      markNeedsCull()
      markDirty()
    }

    function setFocusCard(element) {
      focusCardEl = element || null
      markDirty()
    }

    function setTheme(theme) {
      if (!theme) return
      themeColors = {
        accent: theme.accentColor || '#8ea2ff',
        secondary: theme.secondaryColor || '#71717a',
        background: theme.backgroundColor || '#09090b'
      }
      markDirty()
    }

    function setTuning(partial) {
      if (!partial) return
      var next = Object.assign({}, tuning)
      var keyNames = ['driftSpeed', 'cardScale', 'hoverLift']
      for (var i = 0; i < keyNames.length; i += 1) {
        var name = keyNames[i]
        if (partial[name] !== undefined && isFinite(Number(partial[name]))) {
          next[name] = Number(partial[name])
        }
      }
      if (typeof partial.quality === 'string' && (partial.quality === 'auto' || QUALITY_PROFILES[partial.quality])) {
        next.quality = partial.quality
      }
      tuning = next
      applyQuality()
      markDirty()
    }

    function destroy() {
      mounted = false
      cancelPendingFocusClick()
      if (focusCardLeaveTimer) {
        clearTimeout(focusCardLeaveTimer)
        focusCardLeaveTimer = null
      }
      if (batteryManager && batteryChargingHandler) {
        try { batteryManager.removeEventListener('chargingchange', batteryChargingHandler) } catch (e) { /* 忽略 */ }
      }
      batteryManager = null
      batteryChargingHandler = null
      if (shadeWorker) {
        shadeWorker.onmessage = null
        shadeWorker.onerror = null
        try { shadeWorker.terminate() } catch (e) { /* 忽略 */ }
      }
      shadeWorker = null
      if (shadeWorkerUrl) {
        try { URL.revokeObjectURL(shadeWorkerUrl) } catch (e) { /* 忽略 */ }
        shadeWorkerUrl = ''
      }
      shadeRequests.clear()
      shadeUrlPending.clear()
      shadeCache.forEach(function (objectUrl) {
        try { if (objectUrl) URL.revokeObjectURL(objectUrl) } catch (e) { /* 忽略 */ }
      })
      shadeCache.clear()
      shadeFailed.clear()
      desiredList = []
      desiredKeys = new Set()
      touchPointers.clear()
      pinch = null
      touchpadGesture = null
      touchpadWheelBlockUntil = 0
      touchpadWheelBlockArmed = false
      touchpadWheelLastBlockedAt = 0
      if (resizeObserver) resizeObserver.disconnect()
      collage.removeEventListener('pointermove', onCollagePointerMove)
      collage.removeEventListener('pointerleave', onCollagePointerLeave)
      collage.removeEventListener('pointerdown', onCollagePointerDown)
      collage.removeEventListener('click', onCollageClick)
      collage.removeEventListener('dblclick', onCollageDblClick)
      collage.removeEventListener('contextmenu', onCollageContextMenu)
      collage.removeEventListener('wheel', onCollageWheel)
      collage.removeEventListener('keydown', onCollageKeyDown)
      window.removeEventListener('pointermove', onWindowPointerMove)
      window.removeEventListener('pointerup', onWindowPointerUp)
      window.removeEventListener('pointercancel', onWindowPointerCancel)
      for (var i = 0; i < lanes.length; i += 1) {
        var paint = lanes[i].paint
        if (paint && paint.animation) {
          try { paint.animation.cancel() } catch (e) { /* 忽略 */ }
        }
      }
      tiles.forEach(function (record) { disposeTile(record) })
      tiles.clear()
      for (var pi = 0; pi < tilePool.length; pi += 1) disposeTile(tilePool[pi])
      tilePool = []
      expansions = []
      if (focusCardEl && focusCardEl.parentNode) focusCardEl.parentNode.removeChild(focusCardEl)
      if (collage.parentNode) collage.parentNode.removeChild(collage)
      pendingFocusPan = null
      lastCamera = null
    }

    return {
      el: collage,
      setTracks: setTracks,
      setFocusCard: setFocusCard,
      setTheme: setTheme,
      setTuning: setTuning,
      resetView: resetView,
      returnToCurrent: returnToCurrent,
      collapseFocus: collapseFocus,
      focusTileByKey: focusTileByKey,
      onTouchpadFrame: onTouchpadFrame,
      tick: tick,
      destroy: destroy,
      isFocused: function () { return focusedMode },
      getThemeColors: function () { return themeColors }
    }
  }

  window.FoliaWallScene = { create: createScene }
})()
