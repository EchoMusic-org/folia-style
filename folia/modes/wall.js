// 照片墙模式入口：WebGPU 绘制卡片，CPU 命中检测，CSS 仅承载聚焦歌词与悬停覆盖层。
// 场景与几何在 modes/wall/ 下拆分：
//   wall-gpu.js      异步能力检测与 WebGPU 实例绘制（不支持时仅显示模式内提示）
//   wall-geometry.js 列/行节律、队列映射与 3D 相机数学
//   wall-lyrics.js   聚焦卡片同步歌词层（逐字填充、前后行淡显）
//   wall-scene.js    照片墙场景引擎（漂移、聚焦/漫游两态 morph、拖拽缩放等）
// 本文件负责模式生命周期、主题/字体/快捷键参数接线、主程序队列数据同步、聚焦卡片外壳与共享副字幕。
(function () {
  'use strict'

  var STYLE_ID = 'folia-wall-style'
  var DEFAULT_TUNING = { quality: 'auto', driftSpeed: 1, cardScale: 1, hoverLift: 12 }

  var STYLE_TEXT = [
    '.fw-root{position:absolute;inset:0;overflow:hidden;container-type:size;pointer-events:auto;color:#fff;font-family:var(--global-font-family,"Inter","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif);-webkit-font-smoothing:antialiased;user-select:none;-webkit-user-select:none}',
    '.fw-collage{position:absolute;inset:0;overflow:hidden;cursor:grab;outline:none;touch-action:none;isolation:isolate;background:transparent}',
    '.fw-collage[data-dragging=true]{cursor:grabbing}',
    '.fw-collage:focus-visible{outline:none}',
    '.fw-canvas{position:absolute;inset:0;z-index:0;width:100%;height:100%;display:block;pointer-events:none}',
    '.fw-overlay-plane{position:absolute;top:0;left:0;width:0;height:0;z-index:1;transform-origin:0 0;pointer-events:none;transform-style:preserve-3d}',
    '.fw-collage[data-quality=minimal] .fw-overlay-plane,.fw-collage[data-quality=minimal] .fw-overlay-plane *{transition:none!important;animation:none!important}',
    '.fw-edge{position:absolute;inset:0;z-index:2;pointer-events:none;border-radius:inherit;background:linear-gradient(rgba(0,0,0,.08),transparent 65px calc(100% - 40px),rgba(0,0,0,.125));box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}',
    '.fw-status{position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:clamp(4px,1.5cqw,12px);padding:clamp(8px,4cqw,36px);box-sizing:border-box;text-align:center;overflow:auto;background:color-mix(in srgb,var(--fw-tint,#101420) 45%,#09090b);color:#fff}',
    '.fw-status strong{max-width:100%;font-size:clamp(12px,3cqw,22px);font-weight:600;line-height:1.4;overflow-wrap:anywhere}',
    '.fw-status p{max-width:36em;margin:0;font-size:clamp(10px,2cqw,16px);line-height:1.65;color:rgba(255,255,255,.72);overflow-wrap:anywhere}',
    '.fw-face{position:absolute;inset:auto;top:0;left:0;z-index:3;transform-origin:0 0;pointer-events:none;border-radius:14px;overflow:hidden;container-type:size;display:none;opacity:0;transition:opacity .22s cubic-bezier(.22,1,.36,1);color:#fff}',
    '.fw-face[data-hover=true]{display:block;opacity:1;animation:fw-face-in .18s ease both}',
    '.fw-face-shade{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;background:rgba(4,8,18,.4)}',
    '.fw-face-shade:before,.fw-face-shade:after{content:"";position:absolute;inset:0}',
    '.fw-face-shade:before{-webkit-backdrop-filter:blur(3cqw);backdrop-filter:blur(3cqw);-webkit-mask-image:linear-gradient(180deg,transparent 60.8%,#000 80%);mask-image:linear-gradient(180deg,transparent 60.8%,#000 80%)}',
    '.fw-face-shade:after{-webkit-backdrop-filter:blur(19.2cqw);backdrop-filter:blur(19.2cqw);-webkit-mask-image:linear-gradient(180deg,transparent 78%,#000 100%);mask-image:linear-gradient(180deg,transparent 78%,#000 100%)}',
    '.fw-face-shade[data-shade-cache=ready]{background-color:rgba(4,8,18,.4);background-image:var(--fw-shade-image);background-position:0 0;background-size:100% 100%;background-repeat:no-repeat}',
    '.fw-face-shade[data-shade-cache=ready]:before,.fw-face-shade[data-shade-cache=ready]:after{content:none;display:none}',
    '.fw-face-meta{position:absolute;left:clamp(12px,9.2cqw,36px);right:clamp(64px,34cqw,132px);bottom:clamp(12px,10cqw,38px);display:flex;flex-direction:column;gap:clamp(4px,2.6cqw,10px);z-index:1}',
    '.fw-face-meta strong{font-size:clamp(14px,7.5cqw,30px);font-weight:600;line-height:1.2;letter-spacing:-.01em;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}',
    '.fw-face-meta span{color:rgba(255,255,255,.6);font-size:clamp(11px,4cqw,16px);line-height:1.3;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}',
    '.fw-face-play{position:absolute;right:clamp(12px,9.2cqw,36px);bottom:clamp(12px,10cqw,38px);z-index:2;display:flex;align-items:center;justify-content:center;width:clamp(28px,15cqw,56px);height:clamp(28px,15cqw,56px);padding:0;border:1px solid rgba(255,255,255,.35);border-radius:50%;background:rgba(255,255,255,.92);color:#161922;box-shadow:0 4px 16px rgba(0,0,0,.24);cursor:pointer;pointer-events:auto;touch-action:manipulation;transition:transform .18s ease,background .18s ease}',
    '.fw-face-play:not(:disabled):hover{background:#fff;transform:scale(1.06)}',
    '.fw-face-play:not(:disabled):active{transform:scale(.94)}',
    '.fw-face-play:focus-visible{outline:2px solid #fff;outline-offset:3px}',
    '.fw-face-play:disabled{opacity:.45;cursor:not-allowed}',
    '.fw-face-play svg{width:48%;height:48%;margin-left:5%;display:block;pointer-events:none}',
    '.fw-focus{position:absolute;inset:auto;top:0;left:0;width:520px;z-index:4;transform-origin:0 0;border-radius:14px;overflow:hidden;pointer-events:none;color:#fff;container-type:size;background:#171b24;background-position:center;background-size:cover;transition:opacity .52s cubic-bezier(.22,1,.36,1)}',
    '.fw-focus[data-leaving=true]{opacity:0;pointer-events:none}',
    '.fw-focus[data-has-cover=true]{background-color:transparent;background-image:none}',
    '.fw-focus-blur{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:blur(3cqw);transform:scale(1.06);-webkit-mask-image:linear-gradient(180deg,transparent 53.6%,#000 81%);mask-image:linear-gradient(180deg,transparent 53.6%,#000 81%);pointer-events:none;opacity:0}',
    '.fw-focus[data-has-cover=true] .fw-focus-blur{opacity:1}',
    '.fw-focus-shade{position:absolute;inset:0;pointer-events:none;background:linear-gradient(180deg,color-mix(in srgb,var(--fw-tint,#101420) 80%,transparent) 1cqw,transparent 16.55cqw)}',
    '.fw-focus-magic{position:absolute;left:-2px;right:-2px;bottom:-2px;height:calc(46.35% + 2px);border-radius:inherit;pointer-events:none;background:linear-gradient(180deg,transparent,color-mix(in srgb,var(--fw-tint,#101420) 50%,transparent) 60%,color-mix(in srgb,var(--fw-tint,#101420) 50%,transparent))}',
    '.fw-focus[data-lyrics=open] .fw-focus-shade,.fw-focus[data-lyrics=open] .fw-focus-magic{display:none}',
    '.fw-focus-lyrics{position:absolute;inset:0;border-radius:inherit;pointer-events:none;font-family:var(--lyric-font-family,"Inter","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif);animation:fw-lyrics-in .52s cubic-bezier(.22,1,.36,1) both}',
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
    // 场景接管之前的渲染器由入口回收；接管后仅由 scene.destroy 回收
    var pendingRenderer = null
    var ready = false
    var generation = 0
    var statusEl = null
    var subtitleEl = null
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
    var lastQueueSig = null
    var lastSingleKey = null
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
      // 收起身份已解除，但旧封面和元信息要随覆盖层一起淡出，不能在 leaving 的首帧清空
      if (!track && focusCard && focusCard.getAttribute('data-leaving') === 'true') return
      currentFocusTrack = track || null
      refreshFocusCard()
    }

    // 悬停播放按钮与双击共用命令：非当前曲目按队列下标切歌；当前曲目暂停时恢复播放，播放中不重复起播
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

    function buildFocusCard(token) {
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
        if (!isCurrent(token) || !focusCard || !currentFocusTrack) return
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
      lyricsView.setLines(lines)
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
    function buildReturnButton(token) {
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
        if (isCurrent(token) && ready && scene) scene.returnToCurrent()
      })
      rootEl.appendChild(returnBtn)
    }

    function syncQueue(frameState) {
      var queue = Array.isArray(frameState.queue) && frameState.queue.length ? frameState.queue : null
      // 当前播放曲目（宿主快照）：下一首不在原歌单内时队列里找不到它，需要以它为准兜底
      var songId = frameState.songId === undefined || frameState.songId === null ? '' : String(frameState.songId)
      var title = String(frameState.songTitle || '')
      var artist = String(frameState.songArtist || '')
      var cover = String(frameState.coverUrl || '')
      var currentSig = songId + '|' + title + '|' + artist + '|' + cover
      if (queue) {
        var rawIndex = Number(frameState.queueIndex)
        if (queue === lastQueueRef && rawIndex === lastQueueIndex && currentSig === lastQueueSig) return
        lastQueueRef = queue
        lastQueueIndex = rawIndex
        lastQueueSig = currentSig
        lastSingleKey = null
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
        var index = rawIndex >= 0 && rawIndex < list.length ? rawIndex : -1
        var matched = -1
        if (songId) {
          // 按当前曲目身份重新定位：队列下标可能仍是上一首或 -1（队列内找不到当前曲目）
          for (var j = 0; j < list.length; j += 1) {
            if (list[j].id === songId) {
              matched = j
              break
            }
          }
        } else {
          // 旧快照无 songId（含预览示例队列）时沿用原下标逻辑
          matched = index
        }
        if (matched >= 0) {
          index = matched
        } else if (songId || title || artist || cover) {
          // 当前曲目不在队列内：追加为额外卡片并聚焦它（追加在末尾，不影响原队列下标与播放命令映射）
          list.push({ id: songId || 'current', title: title || '未知歌曲', artist: artist, cover: cover })
          index = list.length - 1
        } else if (list.length) {
          index = 0
        }
        trackList = list
        currentQueueIndex = index
        if (scene) scene.setTracks(list, index)
        return
      }
      lastQueueRef = null
      lastQueueIndex = -2
      lastQueueSig = null
      var singleKey = currentSig
      if (singleKey === lastSingleKey) return
      lastSingleKey = singleKey
      if (!songId && !title && !cover && !artist) {
        trackList = []
        currentQueueIndex = -1
        if (scene) scene.setTracks([], -1)
        return
      }
      trackList = [{ id: songId || 'current', title: title || '未知歌曲', artist: artist, cover: cover }]
      currentQueueIndex = 0
      if (scene) scene.setTracks(trackList, 0)
    }

    function updateSubtitle(frameState) {
      // 副字幕是全局单例，预览/缩略图不得更新主页面或其它实例的字幕
      if (!window.FoliaSubtitleOverlay || !isMainInteractiveHost()) return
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
      var element = host.querySelector('.folia-subtitle-overlay')
      if (element && element.parentNode === host) subtitleEl = element
    }

    function isCurrent(token) {
      return mountedAlive && token === generation && !!rootEl
    }

    function destroyRenderer(renderer) {
      if (!renderer) return
      try { renderer.destroy() } catch (e) { /* 回收失败不影响其它模式 */ }
    }

    function hideOwnSubtitle() {
      // 接口没有按实例销毁能力，只隐藏确实挂在本宿主且曾由本实例更新的字幕
      if (subtitleEl && subtitleEl.parentNode === host && window.FoliaSubtitleOverlay) {
        try { window.FoliaSubtitleOverlay.hide() } catch (e) { /* 忽略 */ }
      }
      subtitleEl = null
    }

    function releaseContent() {
      ready = false
      var previousScene = scene
      scene = null
      if (previousScene) {
        try { previousScene.destroy() } catch (e) { /* 忽略 */ }
      }
      var renderer = pendingRenderer
      pendingRenderer = null
      destroyRenderer(renderer)
      if (lyricsView) {
        try { lyricsView.destroy() } catch (e) { /* 忽略 */ }
        lyricsView = null
      }
      if (focusCard && focusCard.parentNode) focusCard.parentNode.removeChild(focusCard)
      if (returnBtn && returnBtn.parentNode) returnBtn.parentNode.removeChild(returnBtn)
      returnBtn = null
      focusCard = null
      focusBlur = null
      focusTitle = null
      focusArtist = null
      currentFocusTrack = null
      focusedIndex = -1
    }

    function showStatus(title, text) {
      if (!rootEl) return
      if (!statusEl) {
        statusEl = document.createElement('div')
        statusEl.className = 'fw-status'
        statusEl.setAttribute('role', 'status')
        statusEl.setAttribute('aria-live', 'polite')
        rootEl.appendChild(statusEl)
      }
      statusEl.textContent = ''
      var heading = document.createElement('strong')
      heading.textContent = title
      statusEl.appendChild(heading)
      if (text) {
        var body = document.createElement('p')
        body.textContent = text
        statusEl.appendChild(body)
      }
    }

    function failMode(token, lost) {
      if (!isCurrent(token)) return
      // 先作废所有回调，避免 destroy 引发的设备丢失通知再次进入清理
      generation += 1
      releaseContent()
      hideOwnSubtitle()
      rootEl.textContent = ''
      rootEl.setAttribute('data-gpu-state', 'unsupported')
      statusEl = null
      if (lost) {
        showStatus('WebGPU 设备已丢失', '照片墙无法继续显示，请切换到其它模式。')
      } else {
        showStatus('当前设备不支持 WebGPU', '照片墙需要 WebGPU 才能渲染，当前设备或显卡驱动不支持。请在歌词样式中切换到其它模式。')
      }
      statusEl.className = 'fw-status fw-unsupported'
    }

    function resetQueue() {
      lastQueueRef = null
      lastQueueIndex = -2
      lastQueueSig = null
      lastSingleKey = null
      trackList = []
      currentQueueIndex = -1
      focusedIndex = -1
      lastIsPlaying = false
      lastFrameTheme = null
      lastWeight = -1
    }

    function mountMode(hostEl) {
      if (mountedAlive || rootEl) destroy()
      ensureStyle()
      mountedAlive = true
      var token = ++generation
      host = hostEl
      resetQueue()
      rootEl = document.createElement('div')
      rootEl.className = 'fw-root'
      rootEl.setAttribute('data-gpu-state', 'initializing')
      hostEl.appendChild(rootEl)
      applyTheme(theme)
      showStatus('正在初始化照片墙…')
      // 画布在能力检测期间保持游离，只有就绪的 scene 才能把它挂到 collage
      var canvas = document.createElement('canvas')
      canvas.className = 'fw-canvas'
      canvas.setAttribute('aria-hidden', 'true')
      Promise.resolve().then(function () {
        if (!isCurrent(token)) return null
        if (!window.FoliaWallGPU || typeof window.FoliaWallGPU.create !== 'function') {
          throw new Error('照片墙 WebGPU 模块不可用')
        }
        return window.FoliaWallGPU.create(canvas, {
          onLost: function () {
            if (isCurrent(token)) failMode(token, true)
          }
        })
      }).then(function (renderer) {
        if (!isCurrent(token)) {
          // 初始化完成前被销毁/重挂，晚到的设备不能留在后台
          destroyRenderer(renderer)
          return
        }
        if (!renderer) {
          failMode(token, false)
          return
        }
        pendingRenderer = renderer
        if (!renderer.canvas || (renderer.hardwareInfo && renderer.hardwareInfo.fallback)) {
          failMode(token, false)
          return
        }
        buildFocusCard(token)
        // create 同步接管渲染器；构造失败由入口回收，回调使本代失效则回收返回的场景
        pendingRenderer = null
        var nextScene = null
        try {
          nextScene = window.FoliaWallScene.create(rootEl, {
            renderer: renderer,
            tuning: TUNING,
            gradientFor: gradientFor,
            canPlay: isMainInteractiveHost(),
            onFocusChange: function (track, queueIndex) {
              if (isCurrent(token)) handleFocusChange(track, queueIndex)
            },
            onTrackPick: function (queueIndex) {
              if (isCurrent(token) && ready) handleTrackPick(queueIndex)
            }
          })
        } catch (e) {
          destroyRenderer(renderer)
          throw e
        }
        if (!isCurrent(token)) {
          try { nextScene.destroy() } catch (e) { /* 忽略 */ }
          return
        }
        scene = nextScene
        pendingRenderer = null
        scene.setFocusCard(focusCard)
        // 回填初始化期间接收到的最新状态；首个就绪 tick 再正常同步队列
        scene.setTuning(TUNING)
        lyricsView.setLines(lines)
        lyricsView.setFontScale(fontScale)
        applyTheme(theme)
        if (!isCurrent(token)) return
        buildReturnButton(token)
        if (statusEl && statusEl.parentNode) statusEl.parentNode.removeChild(statusEl)
        statusEl = null
        rootEl.setAttribute('data-gpu-state', 'ready')
        ready = true
      }).catch(function (error) {
        if (!isCurrent(token)) return
        // 设备在 ready 前丢失也使用独立文案；能力/适配器/上下文申请失败仍提示不支持
        var lost = error && (error.code === 'WALL_GPU_LOST' || error.code === 'WALL_GPU_DEVICE_ERROR' || error.code === 'WALL_GPU_RENDER')
        failMode(token, !!lost)
      })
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
      if (!mountedAlive || !ready || !scene || !frame) return
      if (typeof scene.onTouchpadFrame === 'function') scene.onTouchpadFrame(frame)
    }

    function tick(frameState) {
      if (!rootEl || !scene || !mountedAlive || !ready || !frameState) return
      var token = generation
      lastIsPlaying = frameState.isPlaying === true
      if (frameState.theme && frameState.theme !== lastFrameTheme) {
        lastFrameTheme = frameState.theme
        applyTheme(frameState.theme)
      }
      try {
        syncQueue(frameState)
        scene.tick(frameState)
      } catch (e) {
        failMode(token, true)
        return
      }
      // render 的 onLost 可能在当前 tick 内同步清理场景，不再更新已销毁的覆盖层
      if (!isCurrent(token) || !ready || !scene) return
      if (focusCard) {
        var frameLines = Array.isArray(frameState.lines) ? frameState.lines : []
        var hasLyrics = focusedIndex >= 0 && focusedIndex === currentQueueIndex && frameLines.length > 0
        var leaving = focusCard.getAttribute('data-leaving') === 'true'
        if (!leaving) {
          if (focusedIndex < 0 && currentFocusTrack) {
            currentFocusTrack = null
            refreshFocusCard()
          }
          focusCard.setAttribute('data-lyrics', hasLyrics ? 'open' : 'closed')
          if (lyricsView) {
            if (hasLyrics) {
              lyricsView.update(frameState.currentTime, frameLines, frameState.currentLineIndex)
            } else if (lyricsView.el.style.display !== 'none') {
              // 聚焦非当前曲目或无歌词时清空歌词层；收起中的旧内容则保留至淡出结束
              lyricsView.setLines([])
            }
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
      generation += 1
      releaseContent()
      hideOwnSubtitle()
      if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl)
      rootEl = null
      statusEl = null
      resetQueue()
      host = null
    }

    return {
      id: 'wall',
      // 保持同步生命周期；WebGPU 的异步失败只在照片墙内部显示，不抛给注册表
      mount: mountMode,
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
