// 照片墙模式入口：把 KUGOU-WAVE 首页漫游墙（照片墙）复刻为 folia-style 歌词样式。
// 场景与几何在 modes/wall/ 下拆分：
//   wall-geometry.js 列/行节律、队列映射与 3D 相机数学
//   wall-lyrics.js   聚焦卡片同步歌词层（逐字填充、前后行淡显）
//   wall-scene.js    照片墙场景引擎（漂移、聚焦/漫游两态 morph、拖拽缩放等）
// 本文件负责模式生命周期、主题/字体/快捷键参数接线、主程序队列数据同步、聚焦卡片外壳与共享副字幕。
(function () {
  'use strict'

  var STYLE_ID = 'folia-wall-style'
  var DEFAULT_TUNING = { quality: 'auto', driftSpeed: 1, cardScale: 1, hoverLift: 12 }

  var STYLE_TEXT = [
    '.fw-root{position:absolute;inset:0;overflow:hidden;pointer-events:auto;color:#fff;font-family:var(--lyric-font-family,"Inter","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif);-webkit-font-smoothing:antialiased;user-select:none;-webkit-user-select:none}',
    '.fw-collage{position:absolute;inset:0;overflow:hidden;cursor:grab;outline:none;touch-action:none;isolation:isolate;background:transparent}',
    '.fw-collage[data-dragging=true]{cursor:grabbing}',
    '.fw-collage:focus-visible{outline:none}',
    '.fw-viewport{position:absolute;inset:0;overflow:clip;pointer-events:none;border-radius:inherit}',
    '.fw-plane{position:absolute;top:0;left:0;width:0;height:0;transform-origin:0 0;pointer-events:none;transform-style:preserve-3d}',
    '.fw-lane{position:absolute;top:0;left:0;height:0;transform-origin:0 0;pointer-events:none;transform-style:preserve-3d}',
    '.fw-collage[data-flat=true] .fw-plane,.fw-collage[data-flat=true] .fw-lane{transform-style:flat}',
    '.fw-edge{position:absolute;inset:0;z-index:2;pointer-events:none;border-radius:inherit;background:linear-gradient(rgba(0,0,0,.08),transparent 65px calc(100% - 40px),rgba(0,0,0,.125));box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}',
    '.fw-tile{position:absolute;top:0;left:0;transform-origin:0 0;pointer-events:auto;overflow:hidden;border-radius:calc(14px / var(--roaming-paint-scale,1));background:radial-gradient(ellipse at 20% 10%,rgba(88,98,113,.66),transparent 75%),#272a30;color:#fff;contain:layout paint;isolation:isolate;will-change:transform;cursor:pointer}',
    '.fw-tile[data-paint-visible=false]{visibility:hidden;content-visibility:hidden}',
    '.fw-collage[data-quality=minimal] .fw-tile *{transition:none!important;animation:none!important}',
    '.fw-poster{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none}',
    '.fw-fallback{position:absolute;inset:0;display:block;background-position:center;background-size:cover}',
    '.fw-cover{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .44s cubic-bezier(.22,1,.36,1),filter .42s cubic-bezier(.22,1,.36,1);pointer-events:none;display:block;filter:saturate(.92);-webkit-user-drag:none}',
    '.fw-tile[data-cover-ready=true] .fw-cover{opacity:1}',
    '.fw-tile[data-active=true] .fw-cover{filter:saturate(1.08) brightness(1.045)}',
    '.fw-tile[data-focused=true] .fw-cover{filter:none}',
    '.fw-shade{position:absolute;inset:0;pointer-events:none;background:#060010;opacity:.1;transition:opacity .42s cubic-bezier(.22,1,.36,1)}',
    '.fw-tile[data-active=true] .fw-shade,.fw-tile[data-focused=true] .fw-shade{opacity:0}',
    '.fw-face{position:absolute;inset:0;z-index:3;pointer-events:none;border-radius:inherit;overflow:hidden;container-type:size;display:none;opacity:0;transition:opacity .22s cubic-bezier(.22,1,.36,1);color:#fff}',
    '.fw-tile[data-hover=true]:not([data-focused=true]) .fw-face{display:block;opacity:1;animation:fw-face-in .18s ease both}',
    '.fw-face-shade{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;background:rgba(4,8,18,.4)}',
    '.fw-face-shade:before,.fw-face-shade:after{content:"";position:absolute;inset:0}',
    '.fw-face-shade:before{-webkit-backdrop-filter:blur(3cqw);backdrop-filter:blur(3cqw);-webkit-mask-image:linear-gradient(180deg,transparent 60.8%,#000 80%);mask-image:linear-gradient(180deg,transparent 60.8%,#000 80%)}',
    '.fw-face-shade:after{-webkit-backdrop-filter:blur(19.2cqw);backdrop-filter:blur(19.2cqw);-webkit-mask-image:linear-gradient(180deg,transparent 78%,#000 100%);mask-image:linear-gradient(180deg,transparent 78%,#000 100%)}',
    '.fw-face-shade[data-shade-cache=ready]{background-color:rgba(4,8,18,.4);background-image:var(--fw-shade-image);background-position:0 0;background-size:100% 100%;background-repeat:no-repeat}',
    '.fw-face-shade[data-shade-cache=ready]:before,.fw-face-shade[data-shade-cache=ready]:after{content:none;display:none}',
    '.fw-face-meta{position:absolute;left:clamp(12px,9.2cqw,36px);right:clamp(64px,34cqw,132px);bottom:clamp(12px,10cqw,38px);display:flex;flex-direction:column;gap:clamp(4px,2.6cqw,10px);z-index:1}',
    '.fw-face-meta strong{font-size:clamp(14px,7.5cqw,30px);font-weight:600;line-height:1.2;letter-spacing:-.01em;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}',
    '.fw-face-meta span{color:rgba(255,255,255,.6);font-size:clamp(11px,4cqw,16px);line-height:1.3;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}',
    '.fw-focus{position:absolute;inset:0;z-index:4;border-radius:inherit;overflow:hidden;pointer-events:none;color:#fff;container-type:size;background:#171b24;background-position:center;background-size:cover;transition:opacity .52s cubic-bezier(.22,1,.36,1)}',
    '.fw-focus[data-leaving=true]{opacity:0;pointer-events:none}',
    '.fw-focus[data-has-cover=true]{background-color:transparent;background-image:none}',
    '.fw-focus-blur{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:blur(3cqw);transform:scale(1.06);-webkit-mask-image:linear-gradient(180deg,transparent 53.6%,#000 81%);mask-image:linear-gradient(180deg,transparent 53.6%,#000 81%);pointer-events:none;opacity:0}',
    '.fw-focus[data-has-cover=true] .fw-focus-blur{opacity:1}',
    '.fw-focus-shade{position:absolute;inset:0;pointer-events:none;background:linear-gradient(180deg,color-mix(in srgb,var(--fw-tint,#101420) 80%,transparent) 1cqw,transparent 16.55cqw)}',
    '.fw-focus-magic{position:absolute;left:-2px;right:-2px;bottom:-2px;height:calc(46.35% + 2px);border-radius:inherit;pointer-events:none;background:linear-gradient(180deg,transparent,color-mix(in srgb,var(--fw-tint,#101420) 50%,transparent) 60%,color-mix(in srgb,var(--fw-tint,#101420) 50%,transparent))}',
    '.fw-focus[data-lyrics=open] .fw-focus-shade,.fw-focus[data-lyrics=open] .fw-focus-magic{display:none}',
    '.fw-focus-lyrics{position:absolute;inset:0;border-radius:inherit;pointer-events:none;animation:fw-lyrics-in .52s cubic-bezier(.22,1,.36,1) both}',
    '.fw-focus[data-lyrics=closed] .fw-focus-lyrics{display:none}',
    '@keyframes fw-lyrics-in{from{transform:translateY(100%)}to{transform:translateY(0)}}',
    '.fw-focus-veil{position:absolute;inset:0;border-radius:inherit;background:color-mix(in srgb,var(--fw-tint,#101420) 40%,transparent);pointer-events:none}',
    '.fw-focus-window{position:absolute;top:26.75cqw;left:6.17cqw;right:27.1cqw;max-height:52.3cqw;overflow:hidden}',
    '.fw-focus-window[data-overflow=true]{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 4cqw),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 4cqw),transparent)}',
    '.fw-focus-track{position:relative;display:flex;flex-direction:column;gap:4.62cqw;transition:transform .48s cubic-bezier(.22,1,.36,1)}',
    '.fw-focus-line{margin:0;min-height:1.4em;color:rgba(255,255,255,.5);font-size:calc(4.62cqw * var(--fw-font-scale,1));font-weight:400;line-height:1.4;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}',
    '.fw-focus-line[data-role=current]{white-space:normal;text-overflow:clip;overflow-wrap:anywhere;min-height:1.27em;color:#fff;font-size:calc(5.38cqw * var(--fw-font-scale,1));font-weight:var(--fw-line-weight,700);line-height:1.27;overflow:visible}',
    '.fw-focus-line[data-role=current][data-started=false],.fw-focus-line[data-role=current]>span{color:rgba(255,255,255,.7)}',
    '.fw-focus-line[data-role=current]>span{white-space:pre-wrap;display:inline-block;position:relative}',
    '.fw-focus-line[data-role=current]>span[data-phase=complete]{color:#fff}',
    '.fw-focus-line[data-role=current]>span[data-phase=active]:after{content:attr(data-text);white-space:pre-wrap;color:#fff;pointer-events:none;clip-path:inset(0 calc((1 - var(--fw-fill,0)) * 100%) 0 0);position:absolute;inset:0}',
    '.fw-focus-meta{position:absolute;top:83.67cqw;left:6.01cqw;width:60.12cqw;display:flex;flex-direction:column;gap:.77cqw;pointer-events:none;animation:fw-focus-content-in .52s cubic-bezier(.22,1,.36,1) both}',
    '.fw-focus-meta h2{margin:0;font-size:5cqw;font-weight:700;line-height:1.32;color:#fff;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;text-shadow:0 2px 16px rgba(0,0,0,.35)}',
    '.fw-focus-meta span{font-size:2.69cqw;line-height:1.32;color:rgba(255,255,255,.62);white-space:nowrap;text-overflow:ellipsis;overflow:hidden}',
    '.fw-return-btn{position:absolute;right:24px;bottom:96px;z-index:30;width:42px;height:42px;display:flex;align-items:center;justify-content:center;padding:0;border:1px solid rgba(255,255,255,.16);border-radius:50%;background:rgba(18,18,24,.55);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);color:rgba(255,255,255,.9);cursor:pointer;pointer-events:auto;box-shadow:0 8px 24px rgba(0,0,0,.28);transition:transform .18s ease,background .18s ease,border-color .18s ease}',
    '@keyframes fw-focus-content-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}',
    '@keyframes fw-face-in{from{opacity:0}to{opacity:1}}',
    '.fw-return-btn:hover{background:rgba(30,30,40,.74);border-color:rgba(255,255,255,.3);transform:scale(1.06)}',
    '.fw-return-btn:active{transform:scale(.92)}',
    '.fw-return-btn:focus-visible{outline:2px solid rgba(255,255,255,.7);outline-offset:3px}',
    '.fw-return-btn[data-off-current=true]{background:color-mix(in srgb,var(--fw-tint,#101420) 55%,rgba(24,24,34,.6));border-color:rgba(255,255,255,.34)}',
    '.fw-return-btn svg{width:20px;height:20px;display:block;pointer-events:none}'
  ].join('')

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return
    var style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = STYLE_TEXT
    document.head.appendChild(style)
  }

  function hashString(text) {
    var value = 2166136261
    var source = String(text || '')
    for (var i = 0; i < source.length; i += 1) {
      value ^= source.charCodeAt(i)
      value = Math.imul(value, 16777619)
    }
    return value >>> 0
  }

  function gradientFor(track, key) {
    var seed = hashString((track ? track.id || track.title || '' : '') + '|' + key)
    var hue = seed % 360
    var sat = 42 + ((seed >>> 8) % 18)
    return 'radial-gradient(ellipse at 20% 10%,hsla(' + hue + ',' + (sat + 20) + '%,62%,0.85),transparent 72%),' +
      'linear-gradient(155deg,hsl(' + hue + ',' + sat + '%,34%),hsl(' + ((hue + 48) % 360) + ',' + (sat - 10) + '%,16%))'
  }

  function createMode(config) {
    var TUNING = (window.FoliaTunings && window.FoliaTunings.resolveModeTuning('wall', config)) || Object.assign({}, DEFAULT_TUNING)
    for (var key in DEFAULT_TUNING) {
      if (TUNING[key] === undefined) TUNING[key] = DEFAULT_TUNING[key]
    }

    var host = null
    var rootEl = null
    var scene = null
    var focusCard = null
    var focusBlur = null
    var focusTitle = null
    var focusArtist = null
    var currentFocusTrack = null
    var returnBtn = null
    var lyricsView = null
    var mountedAlive = false
    var theme = null
    var lines = []
    var fontScale = 1
    var lastFrameTheme = null
    var lastWeight = -1
    var lastQueueRef = null
    var lastQueueIndex = -2
    var lastSingleKey = ''
    var trackList = []
    var currentQueueIndex = -1
    var focusedIndex = -1
    var lastIsPlaying = false

    function isMainInteractiveHost() {
      if (!host) return false
      if (host.id === 'folia-mode-host') return true
      if (host.closest && host.closest('#folia-scene-root')) return true
      return false
    }

    function refreshFocusCard() {
      if (!focusCard) return
      if (!currentFocusTrack) {
        focusTitle.textContent = ''
        focusArtist.textContent = ''
        focusBlur.removeAttribute('src')
        focusCard.setAttribute('data-has-cover', 'false')
        focusCard.style.backgroundImage = ''
        return
      }
      var track = currentFocusTrack
      focusTitle.textContent = track.title || '未知歌曲'
      focusArtist.textContent = track.artist || '未知歌手'
      var cover = track.cover || track.coverUrl || ''
      if (cover) {
        if (focusBlur.getAttribute('src') !== cover) focusBlur.setAttribute('src', cover)
        focusCard.setAttribute('data-has-cover', 'true')
        focusCard.style.backgroundImage = ''
      } else {
        focusBlur.removeAttribute('src')
        focusCard.setAttribute('data-has-cover', 'false')
        focusCard.style.backgroundImage = gradientFor(track, 'focus')
      }
    }

    function handleFocusChange(track, queueIndex) {
      focusedIndex = track ? queueIndex : -1
      currentFocusTrack = track || null
      refreshFocusCard()
    }

    // 双击卡片播放：非当前曲目按队列下标切歌；当前曲目暂停时恢复播放，播放中不重复起播
    function handleTrackPick(queueIndex) {
      if (!isMainInteractiveHost()) return
      if (queueIndex < 0) return
      if (!window.FoliaBridge || typeof window.FoliaBridge.sendCmd !== 'function') return
      if (queueIndex === currentQueueIndex) {
        if (!lastIsPlaying) window.FoliaBridge.sendCmd('toggle-play')
        return
      }
      window.FoliaBridge.sendCmd('play-index', { index: queueIndex })
    }

    function applyTheme(nextTheme) {
      if (nextTheme) theme = nextTheme
      if (!rootEl) return
      var backgroundColor = (theme && theme.backgroundColor) || '#09090b'
      var accentColor = (theme && theme.accentColor) || '#f4f4f5'
      var tint = backgroundColor
      if (window.FoliaColorMix && window.FoliaColorMix.mixColors) {
        try { tint = window.FoliaColorMix.mixColors(backgroundColor, accentColor, 0.16) } catch (e) { /* 忽略 */ }
      }
      rootEl.style.setProperty('--fw-tint', tint)
      if (scene) scene.setTheme(theme || { accentColor: accentColor, secondaryColor: '#71717a', backgroundColor: backgroundColor })
    }

    function buildFocusCard() {
      focusCard = document.createElement('div')
      focusCard.className = 'fw-focus'
      focusCard.setAttribute('data-lyrics', 'closed')
      focusCard.setAttribute('data-has-cover', 'false')
      focusBlur = document.createElement('img')
      focusBlur.className = 'fw-focus-blur'
      focusBlur.alt = ''
      focusBlur.setAttribute('aria-hidden', 'true')
      focusBlur.draggable = false
      focusBlur.decoding = 'async'
      focusBlur.addEventListener('error', function () {
        if (!currentFocusTrack) return
        focusCard.setAttribute('data-has-cover', 'false')
        focusCard.style.backgroundImage = gradientFor(currentFocusTrack, 'focus')
      })
      var shade = document.createElement('div')
      shade.className = 'fw-focus-shade'
      shade.setAttribute('aria-hidden', 'true')
      var magic = document.createElement('div')
      magic.className = 'fw-focus-magic'
      magic.setAttribute('aria-hidden', 'true')
      lyricsView = window.FoliaWallLyrics.create()
      lyricsView.setFontScale(fontScale)
      var meta = document.createElement('div')
      meta.className = 'fw-focus-meta'
      focusTitle = document.createElement('h2')
      focusArtist = document.createElement('span')
      meta.appendChild(focusTitle)
      meta.appendChild(focusArtist)
      focusCard.appendChild(focusBlur)
      focusCard.appendChild(shade)
      focusCard.appendChild(magic)
      focusCard.appendChild(lyricsView.el)
      focusCard.appendChild(meta)
    }

    // 「回到当前播放」悬浮按钮：仅宿主页面/场景表面显示（预览舞台与缩略图不挂 UI）
    function buildReturnButton() {
      if (!isMainInteractiveHost()) return
      returnBtn = document.createElement('button')
      returnBtn.type = 'button'
      returnBtn.className = 'fw-return-btn'
      returnBtn.title = '回到当前播放'
      returnBtn.setAttribute('aria-label', '回到当前播放')
      returnBtn.setAttribute('data-off-current', 'true')
      var svgNS = 'http://www.w3.org/2000/svg'
      var svg = document.createElementNS(svgNS, 'svg')
      svg.setAttribute('viewBox', '0 0 24 24')
      svg.setAttribute('fill', 'none')
      svg.setAttribute('stroke', 'currentColor')
      svg.setAttribute('stroke-width', '1.8')
      svg.setAttribute('stroke-linecap', 'round')
      svg.setAttribute('aria-hidden', 'true')
      var circle = document.createElementNS(svgNS, 'circle')
      circle.setAttribute('cx', '12')
      circle.setAttribute('cy', '12')
      circle.setAttribute('r', '3.2')
      circle.setAttribute('fill', 'currentColor')
      circle.setAttribute('stroke', 'none')
      svg.appendChild(circle)
      var outer = document.createElementNS(svgNS, 'circle')
      outer.setAttribute('cx', '12')
      outer.setAttribute('cy', '12')
      outer.setAttribute('r', '7')
      svg.appendChild(outer)
      var ticks = [
        ['M12 2.6v2.4'], ['M12 19v2.4'], ['M2.6 12H5'], ['M19 12h2.4']
      ]
      for (var i = 0; i < ticks.length; i += 1) {
        var path = document.createElementNS(svgNS, 'path')
        path.setAttribute('d', ticks[i][0])
        svg.appendChild(path)
      }
      returnBtn.appendChild(svg)
      returnBtn.addEventListener('click', function (event) {
        event.preventDefault()
        event.stopPropagation()
        if (scene) scene.returnToCurrent()
      })
      rootEl.appendChild(returnBtn)
    }

    function syncQueue(frameState) {
      var queue = Array.isArray(frameState.queue) && frameState.queue.length ? frameState.queue : null
      if (queue) {
        var index = Number(frameState.queueIndex)
        if (!(index >= 0 && index < queue.length)) index = 0
        if (queue === lastQueueRef && index === lastQueueIndex) return
        lastQueueRef = queue
        lastQueueIndex = index
        lastSingleKey = ''
        var list = []
        for (var i = 0; i < queue.length; i += 1) {
          var item = queue[i] || {}
          list.push({
            id: item.id !== undefined && item.id !== null && item.id !== '' ? String(item.id) : String(item.hash || ''),
            title: String(item.title || item.name || ''),
            artist: String(item.artist || ''),
            cover: String(item.cover || item.coverUrl || '')
          })
        }
        trackList = list
        currentQueueIndex = index
        if (scene) scene.setTracks(list, index)
        return
      }
      lastQueueRef = null
      lastQueueIndex = -2
      var title = frameState.songTitle || ''
      var artist = frameState.songArtist || ''
      var cover = frameState.coverUrl || ''
      var singleKey = title + '|' + artist + '|' + cover
      if (singleKey === lastSingleKey) return
      lastSingleKey = singleKey
      if (!title && !cover && !artist) {
        trackList = []
        currentQueueIndex = -1
        if (scene) scene.setTracks([], -1)
        return
      }
      trackList = [{ id: 'current', title: title || '未知歌曲', artist: artist || '', cover: cover }]
      currentQueueIndex = 0
      if (scene) scene.setTracks(trackList, 0)
    }

    function updateSubtitle(frameState) {
      if (!window.FoliaSubtitleOverlay || !host) return
      var showText = frameState.showText !== false
      var activeLine = null
      var recentCompletedLine = null
      var nextLines = []
      var lineList = Array.isArray(frameState.lines) ? frameState.lines : []
      if (window.FoliaVisualizerRuntime && window.FoliaVisualizerRuntime.getRuntimeState) {
        var runtimeState = window.FoliaVisualizerRuntime.getRuntimeState({
          lines: lineList,
          currentLineIndex: frameState.currentLineIndex,
          currentTime: frameState.currentTime,
          getLineEndTime: window.FoliaRenderHints.getLineRenderEndTime
        })
        activeLine = runtimeState.activeLine
        recentCompletedLine = runtimeState.recentCompletedLine
        nextLines = runtimeState.nextLines
      }
      window.FoliaSubtitleOverlay.update({
        hostEl: host,
        showText: showText,
        activeLine: activeLine,
        recentCompletedLine: recentCompletedLine,
        nextLines: nextLines,
        theme: theme
      })
    }

    function mountMode(hostEl) {
      ensureStyle()
      host = hostEl
      rootEl = document.createElement('div')
      rootEl.className = 'fw-root'
      hostEl.appendChild(rootEl)
      buildFocusCard()
      scene = window.FoliaWallScene.create(rootEl, {
        tuning: TUNING,
        gradientFor: gradientFor,
        onFocusChange: handleFocusChange,
        onTrackPick: handleTrackPick
      })
      scene.setFocusCard(focusCard)
      buildReturnButton()
      applyTheme(theme)
    }

    function setTheme(nextTheme) {
      applyTheme(nextTheme)
    }

    function setLines(nextLines) {
      lines = Array.isArray(nextLines) ? nextLines : []
      if (lyricsView) lyricsView.setLines(lines)
    }

    function setFontScale(scale) {
      var value = Number(scale)
      fontScale = isFinite(value) && value > 0 ? value : 1
      if (lyricsView) lyricsView.setFontScale(fontScale)
    }

    function setTuning(partial) {
      if (!partial) return
      if (window.FoliaTunings && window.FoliaTunings.resolveModeTuning) {
        TUNING = window.FoliaTunings.resolveModeTuning('wall', Object.assign({}, TUNING, partial))
      } else {
        TUNING = Object.assign({}, TUNING, partial)
      }
      if (scene) scene.setTuning(TUNING)
    }

    // 原生触控板原始触点帧（宿主仅在照片墙激活时订阅并转发）：转交场景做双指平移与松手惯性
    function onTouchpadFrame(frame) {
      if (!scene || !frame) return
      if (typeof scene.onTouchpadFrame === 'function') scene.onTouchpadFrame(frame)
    }

    function tick(frameState) {
      if (!rootEl || !scene || !mountedAlive) return
      lastIsPlaying = frameState.isPlaying === true
      if (frameState.theme && frameState.theme !== lastFrameTheme) {
        lastFrameTheme = frameState.theme
        applyTheme(frameState.theme)
      }
      syncQueue(frameState)
      scene.tick(frameState)
      if (focusCard) {
        var frameLines = Array.isArray(frameState.lines) ? frameState.lines : []
        var hasLyrics = focusedIndex >= 0 && focusedIndex === currentQueueIndex && frameLines.length > 0
        focusCard.setAttribute('data-lyrics', hasLyrics ? 'open' : 'closed')
        if (lyricsView) {
          if (hasLyrics) {
            lyricsView.update(frameState.currentTime, frameLines, frameState.currentLineIndex)
          } else if (lyricsView.el.style.display !== 'none') {
            // 聚焦非当前曲目或无歌词时清空歌词层，避免停留上一首/当前播放歌曲的歌词
            lyricsView.setLines([])
          }
        }
        lines = frameLines
      }
      if (returnBtn) {
        var onCurrent = focusedIndex >= 0 && focusedIndex === currentQueueIndex
        var offCurrent = onCurrent ? 'false' : 'true'
        if (returnBtn.getAttribute('data-off-current') !== offCurrent) {
          returnBtn.setAttribute('data-off-current', offCurrent)
        }
      }
      var weight = window.foliaGetLyricFontWeight ? window.foliaGetLyricFontWeight(700) : 700
      if (focusCard && weight !== lastWeight) {
        lastWeight = weight
        focusCard.style.setProperty('--fw-line-weight', String(weight))
      }
      updateSubtitle(frameState)
    }

    function destroy() {
      mountedAlive = false
      if (scene) {
        try { scene.destroy() } catch (e) { /* 忽略 */ }
        scene = null
      }
      if (lyricsView) {
        try { lyricsView.destroy() } catch (e) { /* 忽略 */ }
        lyricsView = null
      }
      if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl)
      rootEl = null
      returnBtn = null
      focusCard = null
      focusBlur = null
      focusTitle = null
      focusArtist = null
      currentFocusTrack = null
      lastQueueRef = null
      lastQueueIndex = -2
      lastSingleKey = ''
      lines = []
      if (window.FoliaSubtitleOverlay) {
        try { window.FoliaSubtitleOverlay.destroy() } catch (e) { /* 忽略 */ }
      }
      host = null
    }

    return {
      id: 'wall',
      mount: function (hostEl) {
        mountedAlive = true
        mountMode(hostEl)
      },
      setTheme: setTheme,
      setLines: setLines,
      setFontScale: setFontScale,
      setTuning: setTuning,
      onTouchpadFrame: onTouchpadFrame,
      tick: tick,
      // 纯音乐或无歌词阶段也要持续驱动照片墙与队列卡片
      tickWithoutLyrics: true,
      destroy: destroy
    }
  }

  window.FoliaModeWall = { create: createMode }
})()
