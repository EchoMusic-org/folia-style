// 照片墙场景引擎：移植自 KUGOU-WAVE 首页漫游墙（MusicHome 的 RoamingQueueCollage，drift 展示）。
// 卡片由单个 WebGPU canvas 绘制；DOM 仅保留恒定的聚焦歌词与悬停卡面。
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
  var MAX_TILE_BUDGET = 336
  var ULTRA_PRELOAD_COVER_LIMIT = 256
  var CAMERA_PROJECTION_INDICES = [0, 1, 3, 4, 5, 7, 12, 13, 15]
  var PAINT_MAX_WIDTH = 520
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

  var DEFAULT_TUNING = { quality: 'auto', driftSpeed: 1, cardScale: 1, hoverLift: 12 }

  // 硬件画像由已完成能力检测的 WebGPU 渲染器提供，不再创建其它图形上下文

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
    if ((hardware && hardware.fallback) || /swiftshader|llvmpipe|software rasterizer|microsoft basic render/.test(renderer)) return 'minimal'
    if (/rtx|radeon rx|geforce (gtx|rtx)|apple m[1-9]|intel.*arc|arc\(tm\)|nvidia.*(blackwell|ada|ampere|turing|pascal)|amd.*rdna/.test(renderer)) score += 2
    else if (/intel.*(hd|uhd) graphics|mali|adreno|powervr|iris (plus|xe)/.test(renderer)) score -= 2
    if (score >= 5) return 'ultra'
    if (score >= 3) return 'high'
    if (score >= 1) return 'medium'
    if (score >= -1) return 'low'
    return 'minimal'
  }

  // 原版 Ye：auto 时电池供电直接省电档，否则按硬件打分；指定档位则直接用
  function resolveQualityProfile(qualityMode, onBattery, hardware) {
    var mode = String(qualityMode || 'auto')
    if (mode !== 'auto' && QUALITY_PROFILES[mode]) return mode
    if (onBattery) return 'minimal'
    return scoreHardwareQuality(hardware)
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

    // ===== 单个 GPU 画布与恒定数量的文字覆盖层 =====
    var renderer = options.renderer
    if (!renderer || !renderer.canvas) throw new Error('照片墙 WebGPU 渲染器尚未就绪')
    var collage = document.createElement('div')
    collage.className = 'fw-collage'
    collage.tabIndex = 0
    collage.setAttribute('role', 'region')
    collage.setAttribute('aria-label', '照片墙，可拖拽、缩放，单击聚焦，双击播放，右键切换形态')
    collage.appendChild(renderer.canvas)
    var plane = document.createElement('div')
    plane.className = 'fw-overlay-plane'
    collage.appendChild(plane)
    var edge = document.createElement('div')
    edge.className = 'fw-edge'
    collage.appendChild(edge)

    var lanes = []
    for (var li = 0; li < LANE_COUNT; li += 1) {
      lanes.push({
        id: li,
        widthTween: Geo.makeTween(Geo.laneWidth(li)),
        phase: 0,
        velocity: 0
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
    var hasCoverTracks = false
    var currentIndex = -1
    var pendingFocus = false
    var hasEverFocused = false
    var focusedMode = false
    var focus = { laneId: -1, row: 0, key: '', queueIndex: -1, trackId: '', track: null }
    var collapsingFocus = null
    var focusCardEl = null
    var focusCardLeaveTimer = null
    var expansions = []
    // 仅保存可见卡片的数值状态，不保存卡片节点，不设对象复用池
    var tiles = new Map()
    var hitList = []
    var faceEl = null
    var faceShadeEl = null
    var faceTitle = null
    var faceArtist = null
    var facePlayEl = null
    var facePlayPress = null
    var faceRecord = null
    var laneTurns = new Map()
    var dirty = true
    var themeColors = { accent: '#8ea2ff', secondary: '#71717a', background: '#09090b' }
    var resolvedQuality = 'ultra'
    var profile = QUALITY_PROFILES.ultra
    var batteryOnBattery = false
    var batteryManager = null
    var batteryChargingHandler = null
    var lastCullAt = -1e9
    var lastCullCamera = { x: 0, y: 0, scale: 0, blend: -1 }
    var cullForced = true
    var desiredList = []
    // 封面预取与绘制集合分离，屏外预取不增加实例或 DOM
    var preloadCandidates = []
    var desiredKeys = new Set()
    var shadeWorker = null
    var shadeWorkerUrl = ''
    var shadeWorkerBroken = false
    var shadeRequestId = 0
    var shadeRequests = new Map()
    var shadeUrlPending = new Map()
    var shadeCache = new Map()
    var shadeFailed = new Set()
    var shadeTimers = new Set()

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
      var nextId = resolveQualityProfile(tuning.quality, batteryOnBattery, renderer.hardwareInfo)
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
      if (!record || !record.corners) return null
      // 沿用旧包围盒中心语义，但直接由同源相机投影计算，无布局读回
      return projectedCenter(record.corners)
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
        if (!record.paintVisible || !record.corners) return
        var center = projectedCenter(record.corners)
        var dx = center.x - W / 2
        var dy = center.y - H / 2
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

    // ===== GPU 占位渐变：颜色种子与旧卡片完全一致 =====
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
          try { if (shadeWorker) shadeWorker.terminate() } catch (e) { /* 忽略 */ }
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
      var timeout = setTimeout(function () {
        shadeTimers.delete(timeout)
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
      shadeTimers.add(timeout)
    }

    // ===== 单实例悬停文字层与阴影缓存 =====
    function clearFaceShadeTimer(record) {
      if (record && record.shadeTimer) {
        clearTimeout(record.shadeTimer)
        record.shadeTimer = null
      }
    }

    function applyShadeToFace(record, objectUrl) {
      if (!mounted || faceRecord !== record || !faceShadeEl || !objectUrl) return
      faceShadeEl.style.setProperty('--fw-shade-image', 'url("' + objectUrl.replace(/"/g, '%22') + '")')
      faceShadeEl.setAttribute('data-shade-cache', 'ready')
    }

    function requestFaceShade(record) {
      var cover = record.coverUrl
      if (!cover) return
      requestShade(cover, function (objectUrl) {
        if (record.coverUrl !== cover || hoverKey !== record.key) return
        applyShadeToFace(record, objectUrl)
      })
    }

    // 保留上游 80ms 悬停延迟与 133×133 PNG 缓存，快速扫过不产生阴影任务
    function scheduleFaceShade(record) {
      clearFaceShadeTimer(record)
      if (!record || !record.coverUrl || faceRecord !== record) return
      if (shadeCache.has(record.coverUrl)) {
        requestFaceShade(record)
        return
      }
      if (shadeFailed.has(record.coverUrl) || shadeWorkerBroken) return
      var cover = record.coverUrl
      record.shadeTimer = setTimeout(function () {
        record.shadeTimer = null
        if (!mounted || faceRecord !== record || hoverKey !== record.key || record.coverUrl !== cover) return
        requestFaceShade(record)
      }, 80)
    }

    function isFacePlayTarget(event) {
      return !!(facePlayEl && event && event.target &&
        (event.target === facePlayEl || facePlayEl.contains(event.target)))
    }

    function onFacePlayPointerDown(event) {
      // 按钮按下不进入墙面拖拽，记录原曲目，避免单实例卡面换位后播放错歌
      event.stopPropagation()
      // 连续点击同一按钮时保留首击的放大任务，换卡才取消旧任务
      if (!faceRecord || !pendingFocusClick || pendingFocusClick.key !== faceRecord.key) cancelPendingFocusClick()
      facePlayPress = faceRecord ? { record: faceRecord, track: faceRecord.track, queueIndex: faceRecord.queueIndex } : null
    }

    function onFacePlayClick(event) {
      event.preventDefault()
      event.stopPropagation()
      var pressed = facePlayPress
      facePlayPress = null
      if (!mounted || !facePlayEl || facePlayEl.disabled || event.detail > 1) return
      cancelPendingFocusClick()
      var record = faceRecord
      if (!record || record.queueIndex < 0 || typeof options.onTrackPick !== 'function') return
      if (event.detail !== 0 && pressed && (pressed.record !== record || pressed.track !== record.track || pressed.queueIndex !== record.queueIndex)) return
      // 与普通单击共用延迟聚焦，先执行放大，再发送播放命令
      var now = nowMs()
      var key = record.key
      var queueIndex = record.queueIndex
      var track = record.track
      lastActed = { key: key, at: now }
      scheduleSingleClickFocus(key, now, function () {
        if (focus.queueIndex === queueIndex && focus.track === track) options.onTrackPick(queueIndex, track, key)
      })
    }

    function stopFacePlayDoubleClick(event) {
      // 双击按钮只保留首次 click 的播放，不落入卡片双击或重复切歌
      event.preventDefault()
      event.stopPropagation()
    }

    function onFacePlayPointerCancel(event) {
      facePlayPress = null
      event.stopPropagation()
    }

    function onFacePlayKeyDown(event) {
      if (event.key === 'Enter' || event.key === ' ') {
        cancelPendingFocusClick()
        event.stopPropagation()
      }
    }

    function buildFace(record) {
      if (!faceEl) {
        faceEl = document.createElement('div')
        faceEl.className = 'fw-face'
        faceShadeEl = document.createElement('span')
        faceShadeEl.className = 'fw-face-shade'
        faceShadeEl.setAttribute('aria-hidden', 'true')
        var meta = document.createElement('div')
        meta.className = 'fw-face-meta'
        faceTitle = document.createElement('strong')
        faceArtist = document.createElement('span')
        meta.appendChild(faceTitle)
        meta.appendChild(faceArtist)
        faceEl.appendChild(faceShadeEl)
        faceEl.appendChild(meta)
        facePlayEl = document.createElement('button')
        facePlayEl.className = 'fw-face-play'
        facePlayEl.type = 'button'
        var svgNS = 'http://www.w3.org/2000/svg'
        var icon = document.createElementNS(svgNS, 'svg')
        icon.setAttribute('viewBox', '0 0 24 24')
        icon.setAttribute('fill', 'currentColor')
        icon.setAttribute('aria-hidden', 'true')
        var triangle = document.createElementNS(svgNS, 'path')
        triangle.setAttribute('d', 'M6 3.5L20 12 6 20.5Z')
        icon.appendChild(triangle)
        facePlayEl.appendChild(icon)
        facePlayEl.addEventListener('pointerdown', onFacePlayPointerDown)
        facePlayEl.addEventListener('click', onFacePlayClick)
        facePlayEl.addEventListener('dblclick', stopFacePlayDoubleClick)
        facePlayEl.addEventListener('pointercancel', onFacePlayPointerCancel)
        facePlayEl.addEventListener('keydown', onFacePlayKeyDown)
        faceEl.appendChild(facePlayEl)
        plane.appendChild(faceEl)
      }
      if (faceRecord !== record) {
        clearFaceShadeTimer(faceRecord)
        faceRecord = record
        faceShadeEl.removeAttribute('data-shade-cache')
        faceShadeEl.style.removeProperty('--fw-shade-image')
        faceTitle.textContent = record.track && record.track.title ? String(record.track.title) : '未知歌曲'
        faceTitle.title = faceTitle.textContent
        faceArtist.textContent = record.track && record.track.artist ? String(record.track.artist) : '未知歌手'
        scheduleFaceShade(record)
      }
      facePlayEl.disabled = options.canPlay === false || typeof options.onTrackPick !== 'function' || record.queueIndex < 0
      facePlayEl.setAttribute('aria-label', '播放：' + faceTitle.textContent)
      facePlayEl.title = facePlayEl.disabled ? '预览模式不支持播放' : '播放：' + faceTitle.textContent
      faceEl.setAttribute('data-hover', 'true')
    }

    function hideFace() {
      clearFaceShadeTimer(faceRecord)
      faceRecord = null
      if (faceEl) faceEl.setAttribute('data-hover', 'false')
    }

    // GPU 卡片只保存数值状态，移出裁剪集合时直接删除，不建立 DOM/对象复用池
    function removeTile(record) {
      if (!record) return
      clearFaceShadeTimer(record)
      if (faceRecord === record) hideFace()
    }

    function setHover(key, laneId) {
      if (hoverKey === key) return
      hideFace()
      hoverKey = key || null
      hoverLaneId = laneId === undefined || laneId === null ? null : laneId
      var record = key ? tiles.get(key) : null
      if (record && !(focusedMode && focus.key === key)) buildFace(record)
      markDirty()
    }

    function effectiveHoverLift() {
      return Math.max(0, Number(tuning.hoverLift) || 0) * (profile.hoverLift / 12)
    }

    // 覆盖层与 GPU 使用同一个世界矩形和相机；聚焦歌词保持 520px 合成布局
    function positionOverlay(element, record, focusLayer) {
      if (!element) return
      var scale = focusLayer ? record.width / PAINT_MAX_WIDTH : 1
      var width = focusLayer ? PAINT_MAX_WIDTH : record.width
      var height = record.height / scale
      var widthText = width.toFixed(3) + 'px'
      var heightText = height.toFixed(3) + 'px'
      if (element.style.width !== widthText) element.style.width = widthText
      if (element.style.height !== heightText) element.style.height = heightText
      var transform = 'translate3d(' + record.x.toFixed(3) + 'px,' + record.y.toFixed(3) + 'px,' + record.z.toFixed(3) + 'px)'
      if (focusLayer) transform += ' scale(' + scale.toFixed(6) + ')'
      if (element.style.transform !== transform) element.style.transform = transform
      var radius = (14 / scale).toFixed(3) + 'px'
      if (element.style.borderRadius !== radius) element.style.borderRadius = radius
    }

    function projectedCenter(corners) {
      var xs = corners.map(function (point) { return point.x })
      var ys = corners.map(function (point) { return point.y })
      return {
        x: (Math.min.apply(null, xs) + Math.max.apply(null, xs)) / 2,
        y: (Math.min.apply(null, ys) + Math.max.apply(null, ys)) / 2
      }
    }

    function projectCard(cam, record, margin) {
      var points = [
        { x: record.x, y: record.y, z: record.z },
        { x: record.x + record.width, y: record.y, z: record.z },
        { x: record.x + record.width, y: record.y + record.height, z: record.z },
        { x: record.x, y: record.y + record.height, z: record.z }
      ]
      var corners = []
      var depth = 0
      for (var i = 0; i < points.length; i += 1) {
        var point = cam.project(points[i])
        if (!point || point.w <= 0.04 || !isFinite(point.x) || !isFinite(point.y)) {
          // 仅一角越过近裁剪面不代表整卡不可见；交给同源齐次裁剪保留可见部分
          var clipped = cam.screenBounds({ x: record.x, y: record.y, width: record.width, height: record.height, z: record.z }, margin, true)
          if (!clipped || !clipped.corners || clipped.corners.length < 3) return null
          record.depth = clipped.depth
          record.screenBounds = { left: clipped.x, right: clipped.x + clipped.width, top: clipped.y, bottom: clipped.y + clipped.height }
          return clipped.corners
        }
        depth += point.w
        corners.push(point)
      }
      record.depth = depth / 4
      var xs = corners.map(function (point) { return point.x })
      var ys = corners.map(function (point) { return point.y })
      record.screenBounds = {
        left: Math.min.apply(null, xs), right: Math.max.apply(null, xs),
        top: Math.min.apply(null, ys), bottom: Math.max.apply(null, ys)
      }
      return corners
    }

    function pointInCard(point, corners) {
      var sign = 0
      for (var i = 0; i < corners.length; i += 1) {
        var a = corners[i]
        var b = corners[(i + 1) % corners.length]
        var cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
        if (Math.abs(cross) < 1e-5) continue
        var nextSign = cross > 0 ? 1 : -1
        if (sign && sign !== nextSign) return false
        sign = nextSign
      }
      return sign !== 0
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

      // 按每列与投影视锥的交集取行，不能用整面墙的世界 AABB 代替各列可见范围
      var scaleNow = (ROAMING_SCALE + (baseScale - ROAMING_SCALE) * blend) * zoom * tuning.cardScale
      // 漫游态向四周多保留一圈卡片，避免倾斜/视差时角落提前消失；聚焦态维持原范围
      var roamingPadding = (squareSize + ROAMING_GAP) * (1 - blend)
      var paintMargin = 4 + roamingPadding * scaleNow

      // 裁剪节流（原版 cullIntervalMs / 140px 位移阈值）：
      // 到期、相机位移超阈值、缩放/形态变化或结构变化时才重算卡片集合
      var cameraDistance = Math.hypot(panX - lastCullCamera.x, panY - lastCullCamera.y)
      var cameraChanged = false
      if (lastCullCamera.matrix) {
        for (var projectionIndex = 0; projectionIndex < CAMERA_PROJECTION_INDICES.length; projectionIndex += 1) {
          var matrixIndex = CAMERA_PROJECTION_INDICES[projectionIndex]
          if (Math.abs(cam.matrix[matrixIndex] - lastCullCamera.matrix[matrixIndex]) > 1e-5) {
            cameraChanged = true
            break
          }
        }
      }
      var needsCull = cullForced || cameraChanged ||
        (desiredList.length === 0 && tracks.length > 0) ||
        now - lastCullAt >= profile.cullIntervalMs ||
        cameraDistance >= CULL_DISTANCE_THRESHOLD ||
        Math.abs(scaleNow - lastCullCamera.scale) > 1e-4 ||
        Math.abs(blend - lastCullCamera.blend) > 1e-4
      var cullRan = false
      if (needsCull) {
        cullRan = true
        var candidateMargin = paintMargin + profile.overscan * scaleNow
        // 最高画质在额外约四分之三短边视口范围提前加载，不扩大 GPU 实际绘制范围
        var preloadMargin = resolvedQuality === 'ultra' && hasCoverTracks
          ? Math.max(candidateMargin, paintMargin * 2, Math.min(W, H) * 0.75)
          : 0
        var cullMargin = Math.max(candidateMargin, preloadMargin)
        var nextPreloads = []
        var candidates = []
        var candidateKeys = new Set()
        var expansionMargin = 420
        for (var ci = 0; ci < LANE_COUNT; ci += 1) {
          var shape = shapes[ci]
          var laneView = cam.viewportBounds(shape.x, shape.x + shape.width, cullMargin, true)
          if (!(laneView.width > 0 && laneView.height > 0)) continue
          var localMin = laneView.y + shape.offset - expansionMargin
          var localMax = laneView.y + laneView.height + shape.offset + expansionMargin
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
          // 行数由本列视锥交集长度决定；固定扫描 30 行会在强透视下漏掉后段屏内卡片
          var minStep = Math.min(squareSize + ROAMING_GAP, 190 + FOCUS_GAP)
          var rowLimit = Math.ceil((localMax - localMin) / Math.max(40, minStep)) + 6
          while (rowCount < rowLimit) {
            var localY = tileLocalY(ci, row, shape.phaseFloor, blend, squareSize)
            if (localY >= localMax) break
            var geom = tileGeometry(ci, row, shape, now)
            var worldTop = geom.y - shape.offset
            var worldBottom = worldTop + geom.height
            if (worldBottom >= laneView.y && worldTop <= laneView.y + laneView.height) {
              var key = ci + ':' + row
              if (!candidateKeys.has(key)) {
                var queueIndex = Geo.queueIndexForTile(tracks.length, ci, row)
                var track = queueIndex >= 0 && queueIndex < tracks.length ? tracks[queueIndex] : null
                var worldRect = { x: shape.x, y: worldTop, width: geom.width, height: geom.height }
                var screen = cam.screenBounds(worldRect, 0)
                var buffered = screen || cam.screenBounds(worldRect, paintMargin)
                var projected = buffered || cam.screenBounds(worldRect, candidateMargin)
                if (preloadMargin > 0 && track) {
                  var preloadCover = String(track.cover || track.coverUrl || '')
                  if (preloadCover) {
                    var preloadBounds = projected || cam.screenBounds(worldRect, preloadMargin)
                    if (preloadBounds) {
                      var edgeX = Math.max(0, -preloadBounds.x - preloadBounds.width, preloadBounds.x - W)
                      var edgeY = Math.max(0, -preloadBounds.y - preloadBounds.height, preloadBounds.y - H)
                      nextPreloads.push({ cover: preloadCover, distance: Math.hypot(edgeX, edgeY) })
                    }
                  }
                }
                if (projected) {
                  var inViewport = !!screen
                  var visible = !!buffered
                  var screenCenterX = projected.x + projected.width / 2
                  var screenCenterY = projected.y + projected.height / 2
                  var distance = Math.abs(screenCenterX - W / 2) + Math.abs(screenCenterY - H / 2)
                  candidates.push({
                    key: key,
                    laneId: ci,
                    row: row,
                    queueIndex: queueIndex,
                    track: track,
                    visible: visible,
                    inViewport: inViewport,
                    // 必须按真实屏幕投影区分屏内/缓冲/预取，不能让世界 AABB 外角抢占名额
                    score: (inViewport ? -1e12 : visible ? -1e9 : 0) + distance
                  })
                  candidateKeys.add(key)
                }
              }
            }
            row += 1
            rowCount += 1
          }
        }

        nextPreloads.sort(function (a, b) { return a.distance - b.distance })
        preloadCandidates = nextPreloads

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

        // 焦点即使在屏外也必须保留；已存在于候选时同样提升优先级
        if (keepFocus && keepFocus.key) {
          for (var fi = 0; fi < candidates.length; fi += 1) {
            if (candidates[fi].key !== keepFocus.key) continue
            candidates[fi].score = -1e15
            candidates[fi].visible = true
            candidates[fi].inViewport = true
            break
          }
        }
        var visibleCount = 0
        var inViewportCount = 0
        for (var vi = 0; vi < candidates.length; vi += 1) {
          if (candidates[vi].visible) visibleCount += 1
          if (candidates[vi].inViewport) inViewportCount += 1
        }
        var tileLimit = profile.tileLimit
        var limit = visibleCount > tileLimit ? Math.min(profile.wideTileLimit, visibleCount + 24) : tileLimit
        // 数量预算只压缩屏外预取；强透视下真正屏内数量超预算时不能截掉整片可见卡片
        limit = Math.max(inViewportCount, Math.min(limit, MAX_TILE_BUDGET))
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
        lastCullCamera = { x: panX, y: panY, scale: scaleNow, blend: blend, matrix: cam.matrix.slice() }
        cullForced = false
      }

      var activeFocusKey = focusedMode && focus.key ? focus.key : (collapsingFocus ? collapsingFocus.key : '')
      var instances = []
      for (var di = 0; di < desiredList.length; di += 1) {
        var item = desiredList[di]
        var itemShape = shapes[item.laneId]
        if (!itemShape) continue
        var geom = tileGeometry(item.laneId, item.row, itemShape, now)
        var record = tiles.get(item.key)
        if (!record) {
          record = {
            key: item.key, laneId: item.laneId, row: item.row,
            liftTween: Geo.makeTween(0), liftTarget: 0, shadeTimer: null,
            track: null, queueIndex: -1, coverUrl: '', gradient: ''
          }
          tiles.set(item.key, record)
        }
        var trackChanged = record.track !== item.track
        record.track = item.track
        record.queueIndex = item.queueIndex
        var cover = item.track ? String(item.track.cover || item.track.coverUrl || '') : ''
        if (record.coverUrl !== cover || trackChanged) {
          record.coverUrl = cover
          record.gradient = gradientFor(item.track, item.key)
          if (faceRecord === record) {
            hideFace()
            buildFace(record)
          }
        }
        record.focused = activeFocusKey !== '' && activeFocusKey === item.key
        record.active = hoverKey === item.key && !record.focused
        var targetLift = record.active ? effectiveHoverLift() : 0
        if (record.liftTarget !== targetLift) {
          record.liftTarget = targetLift
          record.liftTween = Geo.retargetTween(record.liftTween, targetLift, now, animDuration(Geo.HOVER_LIFT_MS))
        }
        record.x = itemShape.x
        record.y = geom.y - itemShape.offset
        record.width = geom.width
        record.height = geom.height
        record.z = record.focused ? 0 : Geo.sampleTween(record.liftTween, now)
        record.corners = projectCard(cam, record, paintMargin)
        var bounds = record.screenBounds
        record.paintVisible = !!record.corners && bounds.right >= -paintMargin && bounds.left <= W + paintMargin &&
          bounds.bottom >= -paintMargin && bounds.top <= H + paintMargin
        if (record.focused && focusCardEl) {
          if (focusCardEl.parentNode !== plane) plane.appendChild(focusCardEl)
          positionOverlay(focusCardEl, record, true)
        }
        if (record.active) {
          buildFace(record)
          positionOverlay(faceEl, record, false)
        }
        if (!record.paintVisible && !record.focused && !record.active) continue
        if (!record.corners) continue
        instances.push(record)
      }

      if (cullRan) {
        var staleKeys = []
        tiles.forEach(function (record, key) {
          if (!desiredKeys.has(key)) staleKeys.push(key)
        })
        for (var si = 0; si < staleKeys.length; si += 1) {
          removeTile(tiles.get(staleKeys[si]))
          tiles.delete(staleKeys[si])
        }
        if (hoverKey && !tiles.has(hoverKey)) setHover(null, null)
      }
      // Painter 顺序与 CPU 命中共用；相机 w 越大越远，聚焦卡片始终最后绘制
      instances.sort(function (a, b) {
        if (a.focused !== b.focused) return a.focused ? 1 : -1
        return b.depth - a.depth || a.laneId - b.laneId || a.row - b.row
      })
      hitList = instances
      var preloadCovers = []
      if (resolvedQuality === 'ultra') {
        var requestedCovers = new Set()
        for (var painted = 0; painted < instances.length; painted += 1) {
          if (instances[painted].coverUrl) requestedCovers.add(instances[painted].coverUrl)
        }
        for (var preload = 0; preload < preloadCandidates.length && preloadCovers.length < ULTRA_PRELOAD_COVER_LIMIT; preload += 1) {
          var preloadUrl = preloadCandidates[preload].cover
          if (requestedCovers.has(preloadUrl)) continue
          requestedCovers.add(preloadUrl)
          preloadCovers.push(preloadUrl)
        }
      }
      renderer.render(cam, instances.map(function (record) {
        return {
          key: record.key, cover: record.coverUrl, gradient: record.gradient,
          x: record.x, y: record.y, width: record.width, height: record.height,
          z: record.z, turn: 0, radius: 14, active: record.active, focused: record.focused
        }
      }), { width: W, height: H, quality: resolvedQuality, now: now, preloadCovers: preloadCovers })
      dirty = false
    }

    // ===== 投影命中：不依赖事件目标节点，取 GPU 绘制顺序最上方的凸四边形 =====
    function hitTile(event) {
      if (!event || !isFinite(event.clientX) || !isFinite(event.clientY)) return null
      var rect = collage.getBoundingClientRect()
      var point = {
        x: (event.clientX - rect.left) * W / Math.max(1, rect.width),
        y: (event.clientY - rect.top) * H / Math.max(1, rect.height)
      }
      for (var i = hitList.length - 1; i >= 0; i -= 1) {
        var record = hitList[i]
        if (record.corners && pointInCard(point, record.corners)) return record
      }
      return null
    }

    function onCollagePointerMove(event) {
      if (pinch) return
      if (drag && drag.moved) return
      if (isFacePlayTarget(event) && faceRecord) {
        setHover(faceRecord.key, faceRecord.laneId)
        return
      }
      var rect = collage.getBoundingClientRect()
      var px = event.clientX - rect.left
      var py = event.clientY - rect.top
      if (!reducedMotion && profile.animate && profile.tilt > 0) parallax.hover({ x: px, y: py }, W, H)
      var record = hitTile(event)
      if (record) {
        setHover(record.key, record.laneId)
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
      if (isFacePlayTarget(event)) return
      facePlayPress = null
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

    function scheduleSingleClickFocus(key, now, onFocused) {
      cancelPendingFocusClick()
      // 单击放大约延迟 100ms：双击过快时可在第二击取消，避免卡片提前移位造成误触发
      var timer = setTimeout(function () {
        if (!pendingFocusClick || pendingFocusClick.timer !== timer) return
        pendingFocusClick = null
        if (!mounted) return
        if (!focusedMode || focus.key !== key) {
          focusTileByKey(key)
          markDirty()
        }
        // 播放按钮的命令只能在目标卡片已执行聚焦后发送
        if (focusedMode && focus.key === key && typeof onFocused === 'function') onFocused()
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
      if (isFacePlayTarget(event)) return
      if (facePlayPress) {
        // 从按钮按下后移出再松手的 click 不能误触发卡片单击放大
        facePlayPress = null
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (performance.now() < suppressClickUntil) return
      var target = hitTile(event)
      var now = nowMs()
      if (!target) return
      var key = target.key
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
      if (isFacePlayTarget(event)) {
        stopFacePlayDoubleClick(event)
        return
      }
      cancelPendingFocusClick()
      var now = nowMs()
      var target = hitTile(event)
      var key = ''
      if (lastActed.key && now - lastActed.at <= DOUBLE_CLICK_WINDOW_MS && tiles.has(lastActed.key)) {
        // 首击放大后次击可能命中邻卡；仍以首击身份为准，不能因 GPU 投影命中新卡而切错歌
        key = lastActed.key
      } else if (target) {
        key = target.key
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
      hasCoverTracks = tracks.some(function (track) { return !!(track && (track.cover || track.coverUrl)) })
      currentIndex = index >= 0 && index < tracks.length ? Math.floor(index) : (tracks.length ? 0 : -1)
      if (!tracks.length) {
        if (focusedMode) collapseFocus(false)
        tiles.forEach(function (record) { removeTile(record) })
        tiles.clear()
        desiredList = []
        preloadCandidates = []
        hitList = []
        setHover(null, null)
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
      if (!mounted) return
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
      shadeTimers.forEach(function (timer) { clearTimeout(timer) })
      shadeTimers.clear()
      shadeRequests.clear()
      shadeUrlPending.clear()
      shadeCache.forEach(function (objectUrl) {
        try { if (objectUrl) URL.revokeObjectURL(objectUrl) } catch (e) { /* 忽略 */ }
      })
      shadeCache.clear()
      shadeFailed.clear()
      desiredList = []
      preloadCandidates = []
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
      tiles.forEach(function (record) { removeTile(record) })
      tiles.clear()
      hitList = []
      faceRecord = null
      facePlayPress = null
      if (facePlayEl) {
        facePlayEl.removeEventListener('pointerdown', onFacePlayPointerDown)
        facePlayEl.removeEventListener('click', onFacePlayClick)
        facePlayEl.removeEventListener('dblclick', stopFacePlayDoubleClick)
        facePlayEl.removeEventListener('pointercancel', onFacePlayPointerCancel)
        facePlayEl.removeEventListener('keydown', onFacePlayKeyDown)
      }
      facePlayEl = null
      faceEl = null
      faceShadeEl = null
      faceTitle = null
      faceArtist = null
      renderer.destroy()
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
