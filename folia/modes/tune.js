// 调谐（tune）模式入口：移植自 folia-major tune/VisualizerTune.tsx + entry.tsx + songHandover 提交门
// → 原生 JS 模式接口（mount/setTheme/setLines/setFontScale/setTuning/tick/destroy）。
// React 对应关系：
//   useVisualizerPixiHost → 运行时异步创建 + 帧异常/上下文丢失指数退避自愈重建；
//   useVisualizerSongCommit 切歌提交门 → 原样移植 decideSongCommit 的三种决策（commit/watch/idle）+ 2 秒纯音乐确认/8 秒兜底；
//   useVisualizerRuntime → FoliaVisualizerRuntime（仅用于共享副字幕的当前/最近/下一句）；
//   VisualizerSubtitleOverlay → window.FoliaSubtitleOverlay；
//   runtimeFailed 兜底文字 → 居中当前句（或「等待音乐...」）；
//   props.transparent：上游按背景透明/视频层判定，插件按 FoliaBridge 当前背景模式是否 transparent 判定（预览实例恒 false）；
//   reserveTop（和声行预留）恒 0：插件无和声行覆盖层。
// 与上游的差异：调谐自带像素位图字体（assets/tune/fusion-pixel-10px.fpx，SIL OFL 1.1，授权文本在
// assets/licenses/tune/），不走宿主歌词字体；字体子集缺字时用页面 sans-serif 逐字裁像素兜底（runtime.canvasGlyphs）。
(function () {
  'use strict'

  var RuntimeMod = window.FoliaTuneRuntime
  var Mood = window.FoliaTuneMood
  var RenderHints = window.FoliaRenderHints
  var VisualizerRuntime = window.FoliaVisualizerRuntime

  var SCENES = ['flight', 'hills', 'room', 'snow']
  var EMPTY_LINES = []
  var INSTRUMENTAL_COMMIT_SECONDS = 2
  var READY_GRACE_MS = 8000

  /** 兜底主题（setTheme 之前 / mount 时还没有主题）：与上游默认深色底近似。 */
  var FALLBACK_THEME = {
    backgroundColor: '#09090b',
    primaryColor: '#f4f4f5',
    accentColor: '#f4f4f5',
    secondaryColor: '#71717a',
    fontStyle: 'sans',
    fontFamily: '',
    fontWeight: 700,
    animationIntensity: 'normal',
    wordColors: [],
    lyricsIcons: []
  }

  function normalizeTuning(raw) {
    var t = window.FoliaTunings ? window.FoliaTunings.resolveModeTuning('tune', raw) : (raw || {})
    return {
      character: t.character || 'original',
      scene: t.scene || 'auto',
      keywordColors: t.keywordColors !== false
    }
  }

  /** 自动 → 下一幕：从「自动」出发换到正在画的下一幕，最后一幕后回到「自动」。 */
  function nextScene(current, shown) {
    if (current === 'auto') return SCENES[((shown === null || shown === undefined ? -1 : shown) + 1) % SCENES.length]
    var at = SCENES.indexOf(current)
    return at === SCENES.length - 1 ? 'auto' : SCENES[at + 1]
  }

  // ===== 歌词内容签名（songHandover.ts getLyricsSignature 的插件版） =====
  function linesSignature(lines) {
    if (!lines || lines.length === 0) return ''
    var first = lines[0] ? (lines[0].fullText || '') : ''
    return String(lines.length) + '|' + first
  }

  /** 切歌提交门纯决策（songHandover.ts decideSongCommit 逐行移植）。 */
  function decideSongCommit(input) {
    if (input.seed === input.committedSeed) {
      if (input.lyricsSignature === '') {
        if (input.isCommittedInstrumental) return { action: 'idle' }
        return { action: 'watch' }
      }
      if (input.lyricsSignature !== input.committedSignature) return { action: 'commit', isInstrumental: false }
      return { action: 'idle' }
    }
    // 新歌等它的词落地，而且词必须不同：seed 比 lines 早一帧翻转，相同签名是上一首的残留
    if (input.lyricsSignature !== '' && input.lyricsSignature !== input.committedSignature) {
      return { action: 'commit', isInstrumental: false }
    }
    return { action: 'watch' }
  }

  function createMode(tuning, config) {
    // 第一个参数才是归一化后的 tuning（主页面 switchMode 传 tuning、预览 previewCreate 传 config.tuning）；
    // 第二参 config 只装 theme/lines/fontScale/previewMode 等运行配置
    var TUNING = normalizeTuning(tuning)
    var definitionPreview = Boolean(config && config.previewMode)

    var host = null
    var layerEl = null
    var runtimeHost = null
    var fallback = null
    var runtime = null
    var runtimeFailed = false
    var destroyed = false
    var building = false
    var retryTimer = 0
    var retryDelay = 1500

    var theme = null
    var lines = []
    var linesDirty = true
    var songTitle = ''
    var songArtist = ''
    var songAlbum = ''
    var currentTime = 0
    var currentLineIndex = -1
    var isPlaying = false
    var showText = true
    var fontScale = config && config.fontScale !== undefined ? config.fontScale : 1
    var transparent = false

    // 切歌提交门状态（committed：屏幕上实际呈现的歌；watch：等新歌词语落地或确认纯音乐）
    var gate = { seed: null, lines: EMPTY_LINES, isInstrumental: false, signature: '' }
    var watch = null   // { seed, startWall, sawReset }
    var appliedSongSig = ''

    // 传给调谐运行时的帧属性（read() 每帧读取的普通字段；上游是 React props + MotionValue）
    var props = {
      theme: FALLBACK_THEME,
      currentTime: 0,
      currentLineIndex: -1,
      lines: EMPTY_LINES,
      audioPower: 0,
      audioBands: { bass: 0, lowMid: 0, mid: 0, vocal: 0, treble: 0 },
      paused: true,
      showText: true,
      seed: 'tune',
      lyricsFontScale: fontScale,
      character: TUNING.character,
      scene: TUNING.scene,
      keywordColors: TUNING.keywordColors,
      transparent: false,
      reserveTop: 0,
      staticMode: false,
      isPreviewMode: definitionPreview
    }

    function readProps() { return props }

    function resolveSeed() {
      var title = songTitle || ''
      var artist = songArtist || ''
      if (!title && !artist) return 'tune'
      return title + '|' + artist
    }

    /** 当前应呈现的歌（按切歌提交门推导）：等待新词时歌词留空，不重放上一首的开头。 */
    function displaySong() {
      var seed = resolveSeed()
      var waiting = gate.seed !== seed
      var committedLines = waiting || gate.isInstrumental || !lines.length ? EMPTY_LINES : lines
      return { seed: seed, lines: committedLines, waiting: waiting }
    }

    function applySongIfChanged() {
      var song = displaySong()
      var sig = String(song.seed) + '\n' + (song.waiting ? 'waiting' : 'ready') + '\n' + linesSignature(song.lines)
      if (sig === appliedSongSig) return
      appliedSongSig = sig
      if (runtime) {
        try {
          runtime.swap({ seed: song.seed, lines: song.lines })
        } catch (e) {
          handleRuntimeFailure(e)
        }
      }
    }

    /** 每帧推进一次切歌提交门（等价上游 useEffect 的决策 + rAF 观察）。 */
    function stepSongCommit() {
      var seed = resolveSeed()
      var lyricsSig = linesSignature(lines)
      if (gate.seed === null) {
        // 首次：与上游 useState 初值同口径，直接采用当前 seed 与已有歌词
        gate = { seed: seed, lines: lines || EMPTY_LINES, isInstrumental: false, signature: linesSignature(lines) }
      } else {
        var decision = decideSongCommit({
          seed: seed,
          committedSeed: gate.seed,
          lyricsSignature: lyricsSig,
          committedSignature: gate.signature,
          isCommittedInstrumental: gate.isInstrumental
        })
        if (decision.action === 'idle') {
          watch = null
        } else if (decision.action === 'commit') {
          watch = null
          gate = { seed: seed, lines: lines.slice ? lines : EMPTY_LINES, isInstrumental: decision.isInstrumental, signature: lyricsSig }
        } else {
          // watch：新歌等词；播放走到 2 秒（或 8 秒兜底）仍无词则按纯音乐提交（空词）
          if (!watch || watch.seed !== seed) watch = { seed: seed, startWall: performance.now(), sawReset: false }
          if (!watch.sawReset && currentTime < 1) watch.sawReset = true
          var settled = (watch.sawReset && currentTime >= INSTRUMENTAL_COMMIT_SECONDS)
            || (performance.now() - watch.startWall >= READY_GRACE_MS)
          if (settled) {
            watch = null
            gate = { seed: seed, lines: EMPTY_LINES, isInstrumental: true, signature: '' }
          }
        }
      }
      applySongIfChanged()
    }

    function metadataApplyTheme() {
      var t = theme || FALLBACK_THEME
      props.theme = t
      if (fallback) fallback.style.color = t.primaryColor || '#f4f4f5'
    }

    function updateFallback() {
      if (!fallback) return
      var song = displaySong()
      var showing = showText && !song.waiting && !gate.isInstrumental
      var text = ''
      if (runtimeFailed && showing) {
        var line = currentLineIndex >= 0 && currentLineIndex < lines.length ? lines[currentLineIndex] : null
        text = line ? line.fullText : '等待音乐...'
      }
      fallback.textContent = text
      fallback.style.opacity = text ? '1' : '0'
    }

    function ensureRuntime() {
      if (destroyed || runtime || building || retryTimer) return
      building = true
      var hostEl = runtimeHost
      var song = displaySong()
      RuntimeMod.createRuntime(hostEl, { seed: song.seed, lines: song.lines }, readProps).then(function (rt) {
        building = false
        if (destroyed) {
          try { rt.destroy() } catch (e) { /* 忽略 */ }
          return
        }
        runtime = rt
        retryDelay = 1500
        runtimeFailed = false
        // 创建期间歌或参数变了：补一次 swap / refresh
        appliedSongSig = ''
        applySongIfChanged()
        try { runtime.refresh() } catch (e) { handleRuntimeFailure(e) }
        updateFallback()
      }).catch(function (e) {
        building = false
        if (destroyed) return
        if (!runtimeFailed) {
          runtimeFailed = true
          console.warn('[FoliaModeTune] 运行时创建失败', e)
        }
        scheduleRetry()
        updateFallback()
      })
    }

    function scheduleRetry() {
      if (destroyed || retryTimer) return
      retryTimer = window.setTimeout(function () {
        retryTimer = 0
        if (destroyed) return
        ensureRuntime()
      }, retryDelay)
      retryDelay = Math.min(8000, retryDelay * 1.6)
    }

    function handleRuntimeFailure(e) {
      if (destroyed) return
      if (!runtimeFailed) {
        runtimeFailed = true
        console.warn('[FoliaModeTune] 运行时异常', e)
      }
      if (runtime) {
        try { runtime.destroy() } catch (err) { /* 忽略 */ }
        runtime = null
      }
      scheduleRetry()
      updateFallback()
    }

    function updateSubtitle(runtimeState) {
      if (!window.FoliaSubtitleOverlay) return
      try {
        window.FoliaSubtitleOverlay.update({
          hostEl: host,
          showText: showText,
          activeLine: runtimeState.activeLine,
          recentCompletedLine: runtimeState.recentCompletedLine,
          nextLines: runtimeState.nextLines,
          theme: theme || FALLBACK_THEME
        })
      } catch (e) { /* 字幕层异常不影响模式 */ }
    }

    var instance = {
      mount: function (hostEl) {
        host = hostEl
        layerEl = document.createElement('div')
        layerEl.className = 'folia-mode-tune'
        layerEl.style.cssText = 'position:absolute;inset:0;z-index:10;overflow:hidden;pointer-events:none'
        runtimeHost = document.createElement('div')
        runtimeHost.style.cssText = 'position:absolute;inset:0;z-index:0'
        runtimeHost.setAttribute('aria-hidden', 'true')
        fallback = document.createElement('div')
        fallback.className = 'folia-tune-fallback'
        fallback.style.cssText = 'pointer-events:none;position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:0 10%;text-align:center;color:#f4f4f5;font-size:clamp(2rem,5.4vw,5.6rem);font-weight:800;opacity:0;white-space:pre-wrap'
        layerEl.appendChild(runtimeHost)
        layerEl.appendChild(fallback)
        host.appendChild(layerEl)
        metadataApplyTheme()
        ensureRuntime()
      },
      setTheme: function (next) {
        theme = next || FALLBACK_THEME
        metadataApplyTheme()
        if (runtime) {
          try { runtime.refresh() } catch (e) { handleRuntimeFailure(e) }
        }
        updateFallback()
      },
      setLines: function (nextLines) {
        lines = nextLines || []
        linesDirty = true
      },
      setFontScale: function (scale) {
        var next = scale === undefined ? 1 : scale
        if (next === fontScale) return
        fontScale = next
        props.lyricsFontScale = next
        if (runtime) {
          try { runtime.refresh() } catch (e) { handleRuntimeFailure(e) }
        }
      },
      setTuning: function (nextTuning) {
        TUNING = normalizeTuning(nextTuning)
        props.character = TUNING.character
        props.scene = TUNING.scene
        props.keywordColors = TUNING.keywordColors
        if (runtime) {
          try { runtime.refresh() } catch (e) { handleRuntimeFailure(e) }
        }
      },
      tick: function (frameState) {
        if (destroyed) return
        // 1. 吸收帧状态（歌曲元信息先更新，切歌提交门才能拿到正确 seed）
        if (frameState.theme && frameState.theme !== theme) {
          theme = frameState.theme
          metadataApplyTheme()
        }
        var nextTitle = frameState.songTitle !== undefined ? (frameState.songTitle || '') : songTitle
        var nextArtist = frameState.songArtist !== undefined ? (frameState.songArtist || '') : songArtist
        var nextAlbum = frameState.songAlbum !== undefined ? (frameState.songAlbum || '') : songAlbum
        if (nextTitle !== songTitle || nextArtist !== songArtist || nextAlbum !== songAlbum) {
          songTitle = nextTitle
          songArtist = nextArtist
          songAlbum = nextAlbum
          linesDirty = true
        }
        if (frameState.lines && frameState.lines !== lines) {
          lines = frameState.lines
          linesDirty = true
        }
        currentTime = typeof frameState.currentTime === 'number' ? frameState.currentTime : 0
        currentLineIndex = frameState.currentLineIndex !== undefined ? frameState.currentLineIndex : -1
        isPlaying = frameState.isPlaying !== false
        showText = frameState.showText !== false
        props.currentTime = currentTime
        props.currentLineIndex = currentLineIndex
        props.lines = lines
        props.paused = !isPlaying
        props.showText = showText
        props.audioPower = typeof frameState.audioPower === 'number' ? frameState.audioPower : 0
        var bands = frameState.audioBands
        if (bands) {
          props.audioBands.bass = Number(bands.bass) || 0
          props.audioBands.lowMid = Number(bands.lowMid) || 0
          props.audioBands.mid = Number(bands.mid) || 0
          props.audioBands.vocal = Number(bands.vocal) || 0
          props.audioBands.treble = Number(bands.treble) || 0
        }
        if (!definitionPreview) {
          if (window.FoliaBridge && typeof window.FoliaBridge.getState === 'function') {
            try { transparent = window.FoliaBridge.getState().backgroundMode === 'transparent' } catch (e) { /* 保持原值 */ }
          }
        } else {
          transparent = false
        }
        props.transparent = transparent
        props.seed = resolveSeed()

        // 2. 共享副字幕（当前/最近/下一句）
        if (window.FoliaVisualizerRuntime) {
          var runtimeState = VisualizerRuntime.getRuntimeState({
            lines: lines,
            currentLineIndex: currentLineIndex,
            currentTime: currentTime,
            getLineEndTime: RenderHints ? RenderHints.getLineRenderEndTime : function (line) { return line.endTime }
          })
          updateSubtitle(runtimeState)
        }

        // 3. 切歌提交门 + 运行时创建
        stepSongCommit()
        if (!runtime && !building && !retryTimer) ensureRuntime()

        // 4. 驱动一帧
        if (runtime) {
          var dt = typeof frameState.dt === 'number' && frameState.dt > 0 ? frameState.dt : 1 / 60
          try {
            runtime.tick(dt)
          } catch (e) {
            handleRuntimeFailure(e)
          }
        }
        updateFallback()
      },
      destroy: function () {
        destroyed = true
        window.clearTimeout(retryTimer)
        retryTimer = 0
        if (runtime) {
          try { runtime.destroy() } catch (e) { /* 忽略 */ }
          runtime = null
        }
        if (window.FoliaSubtitleOverlay) {
          try { window.FoliaSubtitleOverlay.destroy() } catch (e) { /* 忽略 */ }
        }
        if (layerEl && layerEl.parentNode) layerEl.parentNode.removeChild(layerEl)
        layerEl = null
        runtimeHost = null
        fallback = null
        host = null
      }
    }

    return instance
  }

  window.FoliaModeTune = {
    create: createMode,
    scenes: SCENES,
    nextScene: nextScene,
    getShownScene: function () { return RuntimeMod ? RuntimeMod.getShownScene() : null },
    decideSongCommit: decideSongCommit
  }
})()
