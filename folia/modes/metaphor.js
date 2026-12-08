// 隐喻（metaphor）模式入口：移植自 folia-major src/components/visualizer/metaphor/
//   VisualizerMetaphor.tsx（React 外壳）+ entry.tsx（模式注册）。
// React → 原生转写对照：
//   useState/useRef → 闭包变量；MotionValue（currentTime/audioPower）→ 每帧注入普通数值；
//   useVisualizerSongCommit（已提交歌曲滞后门）→ 「歌词签名 + 2 秒确认纯音乐」；
//   useVisualizerPixiHost（上下文丢失重建/透明重建）→ 销毁重建 + 指数退避自愈；
//   VisualizerSubtitleOverlay → window.FoliaSubtitleOverlay；VisualizerShell/背景层 → 宿主 bridge 管理；
//   metaphorTuning → FoliaTunings schema 归一化传入（支持 setTuning 热更）。
// 字号：隐喻的歌词字号由每个镜头的机位决定，通用字体尺寸只影响底部字幕（上游 ownFontSizeNotice）。
// 透明背景：播放页透明时纸不画、画布带 alpha；背景模式切换时重建运行时（预览/缩略图恒不透明）。
(function () {
  'use strict'

  var Types = window.FoliaMetaphorTypes
  var RuntimeCls = window.FoliaMetaphorRuntime
  var VisualizerRuntime = window.FoliaVisualizerRuntime
  var RenderHints = window.FoliaRenderHints

  /** 轻量歌词签名（只看内容）：行数 + 首尾时间 + 首尾文本（内容变化基本伴随这些变化）。 */
  function linesSignature(lines) {
    if (!lines || lines.length === 0) return ''
    var first = lines[0]
    var last = lines[lines.length - 1]
    return [
      lines.length,
      first.startTime, last.endTime || last.startTime,
      first.fullText || '', last.fullText || ''
    ].join('|')
  }

  function resolveRenderScale(tuning) {
    var value = tuning && tuning.renderScale
    if (value === undefined || value === 'global') return 1
    var numeric = Number(value)
    return Number.isFinite(numeric) && numeric > 0 ? numeric : 1
  }

  function defaultTheme() {
    return {
      name: '', backgroundColor: '#09090b', primaryColor: '#f4f4f5', accentColor: '#f4f4f5', secondaryColor: '#71717a',
      fontStyle: 'sans', animationIntensity: 'normal', wordColors: [], lyricsIcons: [], provider: ''
    }
  }

  function createMode(config) {
    var TUNING = (window.FoliaTunings && window.FoliaTunings.resolveModeTuning('metaphor', config)) || Types.DEFAULT_TUNING
    var definitionPreview = Boolean(config && config.previewMode)
    var host = null
    var layerEl = null
    var runtimeHost = null
    var waitingEl = null
    var runtime = null
    var runtimeFailed = false
    var destroyed = false
    var building = false
    var buildQueued = false
    var retryTimer = 0
    var retryDelay = 1500
    var frameErrorStreak = 0

    var theme = null
    var lines = []
    var linesDirty = false
    var lastMetaKey = ''
    var songTitle = ''
    var songArtist = ''
    var currentTime = 0
    var audioPower = 0
    var isPlaying = false
    var showText = true
    var fontScale = 1
    var transparent = false

    // 已提交歌曲（屏幕上实际呈现的 { seed, lines }）：滞后于 props，免得对着还没到的歌词编分镜。
    var committed = { seed: '', sig: '', lines: [], isInstrumental: false, graceTimer: 0, watchSeed: '' }

    function resolveSeed() {
      var title = songTitle || ''
      var artist = songArtist || ''
      if (!title && !artist) return 'metaphor'
      return title + '|' + artist
    }

    function songContext() {
      return {
        seed: committed.seed || resolveSeed(),
        lines: committed.isInstrumental ? [] : committed.lines,
        title: songTitle || ''
      }
    }

    function commit(seed, nextLines, instrumental) {
      window.clearTimeout(committed.graceTimer)
      committed.graceTimer = 0
      committed.watchSeed = ''
      committed.seed = seed
      committed.sig = instrumental ? '' : linesSignature(nextLines)
      committed.lines = instrumental ? [] : nextLines
      committed.isInstrumental = instrumental
      if (runtime) runtime.swapSong(songContext())
    }

    /** 2 秒内没等到歌词 → 按纯音乐提交（整首是一段一段的间奏）。同一个等待不要每帧重置计时。 */
    function watchInstrumental(seed) {
      if (committed.watchSeed === seed && committed.graceTimer) return
      window.clearTimeout(committed.graceTimer)
      committed.watchSeed = seed
      committed.graceTimer = window.setTimeout(function () {
        if (destroyed || resolveSeed() !== seed) return
        commit(seed, [], true)
      }, 2000)
    }

    /**
     * 切歌门：同一首歌的歌词就地提交；新歌要等新歌词真的到了（和上一首不同的签名）才提交，
     * 免得把上一首的歌词先编进新歌的分镜。空歌词等 2 秒播放确认纯音乐。
     */
    function commitSong() {
      var seed = resolveSeed()
      var sig = linesSignature(lines)
      var committedSig = linesSignature(committed.lines)
      if (seed === committed.seed) {
        if (sig === '') {
          if (committed.isInstrumental) return
          watchInstrumental(seed)
          return
        }
        if (sig !== committedSig) commit(seed, lines, false)
        return
      }
      // 新歌：歌词签名必须和上一首不同，否则还是上一首的歌词留在 props 里
      if (sig !== '' && sig !== committedSig) {
        commit(seed, lines, false)
        return
      }
      watchInstrumental(seed)
    }

    function subtitleEnabled() {
      if (!window.FoliaTunings) return true
      var appearance = window.FoliaTunings.getAppearance()
      return !appearance || !appearance.subtitle || appearance.subtitle.enabled !== false
    }

    // ---------- 等待文案 ----------
    function updateWaitingStyle() {
      if (!waitingEl) return
      var size = 'clamp(' + (1.5 * fontScale).toFixed(3) + 'rem, ' + (3.5 * fontScale).toFixed(3) + 'vw, ' + (2.25 * fontScale).toFixed(3) + 'rem)'
      waitingEl.style.fontSize = size
      waitingEl.style.color = theme ? theme.primaryColor : '#f4f4f5'
      waitingEl.style.fontFamily = typeof window.foliaGetLyricFontFamily === 'function'
        ? window.foliaGetLyricFontFamily()
        : 'sans-serif'
      waitingEl.style.fontWeight = typeof window.foliaGetLyricFontWeight === 'function'
        ? String(window.foliaGetLyricFontWeight(800))
        : '800'
    }

    // ---------- 运行时生命周期 ----------
    function ensureRuntime() {
      if (destroyed || building) return
      if (!window.FoliaMetaphorRuntime) {
        runtimeFailed = true
        return
      }
      building = true
      var hostElement = runtimeHost
      var currentTuning = TUNING
      var initialSong = songContext()
      RuntimeCls.MetaphorRuntime.create({
        host: hostElement,
        song: initialSong,
        theme: theme || defaultTheme(),
        tuning: currentTuning,
        renderScale: definitionPreview ? 1 : resolveRenderScale(currentTuning),
        paused: !isPlaying,
        showText: showText,
        seeThrough: definitionPreview ? false : transparent,
        previewMode: definitionPreview,
        onContextLost: function () { scheduleRebuild() }
      }).then(function (instance) {
        if (destroyed) {
          try { instance.destroy() } catch (e) { /* 忽略 */ }
          building = false
          return
        }
        runtime = instance
        runtimeFailed = false
        retryDelay = 1500
        if (retryTimer) { window.clearTimeout(retryTimer); retryTimer = 0 }
        frameErrorStreak = 0
        // 创建期间设置可能已经变了：按最新值补一次
        runtime.setTheme(theme || defaultTheme())
        runtime.setTuning(TUNING)
        runtime.setRenderScale(definitionPreview ? 1 : resolveRenderScale(TUNING))
        runtime.setShowText(showText)
        runtime.setPlayback(!isPlaying)
        runtime.setInput(currentTime, audioPower, !isPlaying)
        // 创建期间歌词可能已通过 setLines 提交（真实宿主常在 runtime 就绪前就推送歌词）：
        // 建的时候用的是旧 song，就换掉，避免整首歌一直画间奏。
        var latestSong = songContext()
        if (latestSong.seed !== initialSong.seed || latestSong.lines !== initialSong.lines || latestSong.title !== initialSong.title) {
          runtime.swapSong(latestSong)
        }
        runtime.renderFrame()
        building = false
        if (buildQueued) {
          buildQueued = false
          scheduleRebuild()
        }
      }).catch(function (error) {
        console.warn('[FoliaModeMetaphor] 运行时创建失败', error)
        runtimeFailed = true
        runtime = null
        building = false
        scheduleRetry()
      })
    }

    function scheduleRebuild() {
      if (destroyed) return
      if (building) { buildQueued = true; return }
      destroyRuntime()
      ensureRuntime()
    }

    /** 运行时建失败/持续帧异常后的自愈重试：延迟重建，失败指数退避，成功后复位。 */
    function scheduleRetry() {
      if (destroyed || retryTimer) return
      retryTimer = window.setTimeout(function () {
        retryTimer = 0
        if (destroyed) return
        ensureRuntime()
      }, retryDelay)
      retryDelay = Math.min(8000, retryDelay * 1.6)
    }

    function destroyRuntime() {
      if (!runtime) return
      try { runtime.destroy() } catch (e) { /* 忽略 */ }
      runtime = null
    }

    function checkTransparent(force) {
      if (definitionPreview) return false
      var next = transparent
      if (window.FoliaBridge && typeof window.FoliaBridge.getState === 'function') {
        try { next = window.FoliaBridge.getState().backgroundMode === 'transparent' } catch (e) { next = transparent }
      }
      if (!force && next !== transparent) {
        transparent = next
        scheduleRebuild()
      } else {
        transparent = next
      }
      return transparent
    }

    // ---------- 生命周期 ----------
    function mount(hostEl) {
      host = hostEl
      layerEl = document.createElement('div')
      layerEl.className = 'folia-mode-metaphor'
      layerEl.style.cssText = 'position:absolute;inset:0;z-index:10;overflow:hidden;pointer-events:none'

      runtimeHost = document.createElement('div')
      runtimeHost.style.cssText = 'position:absolute;inset:0;z-index:0'
      runtimeHost.setAttribute('aria-hidden', 'true')

      var waitingWrap = document.createElement('div')
      waitingWrap.style.cssText = 'position:relative;z-index:10;width:100%;height:70vh;display:flex;align-items:flex-end;justify-content:center;padding:2rem'
      waitingEl = document.createElement('div')
      waitingEl.style.cssText = 'position:absolute;opacity:0;transition:opacity 0.2s;pointer-events:none;line-height:1.5'
      waitingEl.textContent = '等待音乐...'
      waitingWrap.appendChild(waitingEl)

      layerEl.appendChild(runtimeHost)
      layerEl.appendChild(waitingWrap)
      host.appendChild(layerEl)

      updateWaitingStyle()
      transparent = definitionPreview ? false : checkTransparent(true)
      ensureRuntime()
    }

    function setTheme(newTheme) {
      theme = newTheme
      updateWaitingStyle()
      if (runtime) {
        try { runtime.setTheme(newTheme) } catch (e) { /* 忽略 */ }
      }
    }

    function setLines(newLines) {
      var next = newLines || []
      if (next === lines) return
      lines = next
      // 等下一帧拿到同帧的 songTitle/songArtist 再提交，避免先用占位 seed 编一遍分镜
      linesDirty = true
    }

    function setFontScale(scale) {
      var next = scale === undefined ? 1 : scale
      if (next === fontScale) return
      fontScale = next
      updateWaitingStyle()
    }

    function setTuning(next) {
      TUNING = next || Types.DEFAULT_TUNING
      if (runtime) {
        try {
          runtime.setTuning(TUNING)
          runtime.setRenderScale(definitionPreview ? 1 : resolveRenderScale(TUNING))
        } catch (e) { /* 忽略 */ }
      }
    }

    function tick(frameState) {
      if (destroyed) return

      // 1. 吸收帧状态（歌曲元信息先更新，切歌门才能拿到正确的 seed）
      if (frameState.theme && frameState.theme !== theme) {
        theme = frameState.theme
        updateWaitingStyle()
        if (runtime) {
          try { runtime.setTheme(theme) } catch (e) { /* 忽略 */ }
        }
      }
      var nextTitle = typeof frameState.songTitle !== 'undefined' ? (frameState.songTitle || '') : songTitle
      var nextArtist = typeof frameState.songArtist !== 'undefined' ? (frameState.songArtist || '') : songArtist
      var metaKey = nextTitle + '|' + nextArtist
      if (metaKey !== lastMetaKey) {
        lastMetaKey = metaKey
        songTitle = nextTitle
        songArtist = nextArtist
        linesDirty = true
      }
      if (frameState.lines && frameState.lines !== lines) {
        lines = frameState.lines
        linesDirty = true
      }
      if (linesDirty) {
        linesDirty = false
        commitSong()
      }
      currentTime = typeof frameState.currentTime === 'number' ? frameState.currentTime : 0
      audioPower = typeof frameState.audioPower === 'number' ? frameState.audioPower : 0
      isPlaying = frameState.isPlaying !== false
      showText = frameState.showText !== false
      checkTransparent(false)

      if (!runtime && !building && !retryTimer) ensureRuntime()

      // 2. 画一帧
      if (runtime) {
        try {
          runtime.setInput(currentTime, audioPower, !isPlaying)
          runtime.setShowText(showText)
          runtime.renderFrame()
          frameErrorStreak = 0
        } catch (error) {
          frameErrorStreak += 1
          if (frameErrorStreak >= 3) {
            console.warn('[FoliaModeMetaphor] 连续帧异常，重建运行时', error)
            frameErrorStreak = 0
            runtimeFailed = true
            destroyRuntime()
            scheduleRetry()
          }
        }
      }

      // 3. 等待/兜底文案：运行时没建好或建失败时写当前这一句
      var currentLine = frameState.currentLineIndex >= 0 && frameState.lines ? frameState.lines[frameState.currentLineIndex] : null
      var fallbackText = currentLine ? currentLine.fullText : ''
      var waiting = !runtime || runtimeFailed
      if (waitingEl) {
        waitingEl.textContent = fallbackText || '等待音乐...'
        waitingEl.style.opacity = waiting && showText && !committed.isInstrumental ? '0.55' : '0'
      }

      // 4. 字幕（与上游 VisualizerSubtitleOverlay 一致；预览不需要）
      if (!definitionPreview && window.FoliaSubtitleOverlay && subtitleEnabled()) {
        var runtimeState = VisualizerRuntime.getRuntimeState({
          lines: frameState.lines || [],
          currentLineIndex: typeof frameState.currentLineIndex === 'number' ? frameState.currentLineIndex : -1,
          currentTime: currentTime,
          getLineEndTime: RenderHints.getLineRenderEndTime
        })
        window.FoliaSubtitleOverlay.update({
          hostEl: host,
          showText: showText,
          activeLine: runtimeState.activeLine,
          recentCompletedLine: runtimeState.recentCompletedLine,
          nextLines: runtimeState.nextLines,
          theme: theme
        })
      }
    }

    function destroy() {
      destroyed = true
      window.clearTimeout(committed.graceTimer)
      committed.graceTimer = 0
      if (retryTimer) { window.clearTimeout(retryTimer); retryTimer = 0 }
      destroyRuntime()
      if (window.FoliaSubtitleOverlay) window.FoliaSubtitleOverlay.destroy()
      if (layerEl) {
        layerEl.remove()
        layerEl = null
      }
      runtimeHost = null
      waitingEl = null
      host = null
      committed = { seed: '', sig: '', lines: [], isInstrumental: false, graceTimer: 0, watchSeed: '' }
      lines = []
    }

    return {
      id: 'metaphor',
      mount: mount,
      setTheme: setTheme,
      setLines: setLines,
      setFontScale: setFontScale,
      setTuning: setTuning,
      tick: tick,
      destroy: destroy
    }
  }

  window.FoliaModeMetaphor = { create: createMode }
})()
