// 照片墙聚焦卡片歌词层：复刻 KUGOU-WAVE 首页漫游墙聚焦卡片的同步歌词区
// （roaming-focus-card-lyrics：遮色 veil + 滚动窗口 + 当前行逐字填充 + 前后行淡显）。
// 逐字时间轴复用插件 runtime/grapheme-timing.js，行数据沿用 folia 秒制 Line 结构。
(function () {
  'use strict'

  var GraphemeTiming = window.FoliaGraphemeTiming
  // 对齐上游聚焦歌词：逐字填充最多每 16ms 刷新一次（约 60fps），避免 165/180Hz 屏幕下每帧写样式触发绘制
  var LYRIC_FILL_INTERVAL_MS = 16

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value))
  }

  function buildLineTimeline(line) {
    var text = line && line.fullText ? line.fullText : ''
    if (!text) return []
    var timeline = []
    if (GraphemeTiming && GraphemeTiming.buildLineGraphemeTimeline) {
      timeline = GraphemeTiming.buildLineGraphemeTimeline(line) || []
    }
    if (timeline.length) return timeline
    // 兜底：按字形均匀分配整行时长
    var chars = GraphemeTiming && GraphemeTiming.splitLyricGraphemes
      ? GraphemeTiming.splitLyricGraphemes(text)
      : text.split('')
    var start = Number(line.startTime) || 0
    var end = Number(line.endTime) || start
    var duration = Math.max(0.001, end - start)
    var unit = duration / Math.max(1, chars.length)
    return chars.map(function (char, index) {
      return { char: char, startTime: start + unit * index, endTime: start + unit * (index + 1) }
    })
  }

  function create() {
    var root = document.createElement('div')
    root.className = 'fw-focus-lyrics'
    root.style.display = 'none'

    var veil = document.createElement('div')
    veil.className = 'fw-focus-veil'
    var windowEl = document.createElement('div')
    windowEl.className = 'fw-focus-window'
    var trackEl = document.createElement('div')
    trackEl.className = 'fw-focus-track'
    windowEl.appendChild(trackEl)
    root.appendChild(veil)
    root.appendChild(windowEl)

    var lines = []
    var currentIndex = -2
    var currentLineEl = null
    var currentSpans = []
    var currentTimings = []
    var scrollY = 0
    var lastFillAt = 0
    var layoutDirty = false
    var lineEls = new Map()
    var resizeObserver = null

    function clearSpans() {
      currentLineEl = null
      currentSpans = []
      currentTimings = []
    }

    function setLines(nextLines) {
      lines = Array.isArray(nextLines) ? nextLines : []
      currentIndex = -2
      clearSpans()
      trackEl.innerHTML = ''
      lineEls.clear()
      scrollY = 0
      trackEl.style.transform = 'translate3d(0,0,0)'
      windowEl.removeAttribute('data-overflow')
      windowEl.style.height = ''
      root.style.display = lines.length ? '' : 'none'
      layoutDirty = true
    }

    function buildCurrentLine(line) {
      currentSpans = []
      currentTimings = []
      var timeline = buildLineTimeline(line)
      for (var i = 0; i < timeline.length; i += 1) {
        var timing = timeline[i]
        var span = document.createElement('span')
        span.textContent = timing.char
        span.setAttribute('data-text', timing.char)
        span.setAttribute('aria-hidden', 'true')
        currentSpans.push(span)
        currentTimings.push(timing)
      }
      return timeline
    }

    function renderWindow(activeIndex) {
      clearSpans()
      if (!lines.length) return
      var start = activeIndex >= 0 ? Math.max(0, activeIndex - 2) : 0
      var end = activeIndex >= 0 ? Math.min(lines.length - 1, activeIndex + 2) : Math.min(lines.length - 1, 2)
      // 复用行节点，仅当前行重建逐字 span，避免每次换行重建整窗 DOM
      lineEls.forEach(function (_el, index) {
        if (index < start || index > end) lineEls.delete(index)
      })
      var frag = document.createDocumentFragment()
      for (var i = start; i <= end; i += 1) {
        var line = lines[i] || {}
        var p = lineEls.get(i)
        if (!p) {
          p = document.createElement('p')
          p.className = 'fw-focus-line'
          lineEls.set(i, p)
        }
        if (i === activeIndex) {
          p.setAttribute('data-role', 'current')
          p.setAttribute('data-started', 'false')
          var timeline = buildCurrentLine(line)
          p.textContent = ''
          if (!timeline.length) {
            p.textContent = line.fullText || ''
          } else {
            for (var s = 0; s < currentSpans.length; s += 1) p.appendChild(currentSpans[s])
          }
          currentLineEl = p
        } else {
          if (i === activeIndex - 1) p.setAttribute('data-role', 'past')
          else if (i === activeIndex + 1) p.setAttribute('data-role', 'next')
          else p.removeAttribute('data-role')
          p.removeAttribute('data-started')
          p.textContent = line.fullText || ''
        }
        frag.appendChild(p)
      }
      if (trackEl.replaceChildren) trackEl.replaceChildren(frag)
      else {
        trackEl.innerHTML = ''
        trackEl.appendChild(frag)
      }
    }

    function applyScroll(animate) {
      var winHeight = windowEl.clientHeight
      var trackHeight = trackEl.scrollHeight
      if (winHeight <= 0 || trackHeight <= 0) return
      var maxScroll = Math.max(0, trackHeight - winHeight)
      var target = 0
      if (currentLineEl && currentLineEl.offsetParent === trackEl) {
        // 当前行居中偏上（约 45% 高度），让上一行与下一行同时露出
        target = currentLineEl.offsetTop + currentLineEl.offsetHeight / 2 - winHeight * 0.45
      }
      target = clamp(target, 0, maxScroll)
      var overflow = trackHeight > winHeight + 1
      if (windowEl.getAttribute('data-overflow') !== String(overflow)) {
        windowEl.setAttribute('data-overflow', String(overflow))
      }
      if (Math.abs(target - scrollY) < 0.5) return
      scrollY = target
      var transform = 'translate3d(0,' + (-target) + 'px,0)'
      if (!animate) {
        trackEl.style.transition = 'none'
        trackEl.style.transform = transform
        trackEl.offsetHeight
        trackEl.style.transition = ''
      } else {
        trackEl.style.transform = transform
      }
    }

    function updateFill(time) {
      if (currentIndex < 0 || !currentLineEl) return
      var line = lines[currentIndex]
      if (!line) return
      var started = time >= line.startTime
      var flag = String(started)
      if (currentLineEl.getAttribute('data-started') !== flag) {
        currentLineEl.setAttribute('data-started', flag)
      }
      for (var i = 0; i < currentSpans.length; i += 1) {
        var span = currentSpans[i]
        var timing = currentTimings[i]
        var fraction = 0
        if (timing) {
          var duration = Math.max(0.0001, timing.endTime - timing.startTime)
          fraction = clamp((time - timing.startTime) / duration, 0, 1)
        } else {
          fraction = started ? 1 : 0
        }
        var rounded = Math.round(fraction * 1000) / 1000
        if (span._fwFill === rounded) continue
        span._fwFill = rounded
        var phase = rounded <= 0 ? 'pending' : rounded >= 1 ? 'complete' : 'active'
        if (span.getAttribute('data-phase') !== phase) span.setAttribute('data-phase', phase)
        if (phase === 'active') span.style.setProperty('--fw-fill', String(rounded))
        else if (span.style.getPropertyValue('--fw-fill')) span.style.removeProperty('--fw-fill')
      }
    }

    function update(time, nextLines, activeIndex) {
      if (Array.isArray(nextLines) && nextLines !== lines) setLines(nextLines)
      if (!lines.length) {
        if (root.style.display !== 'none') root.style.display = 'none'
        return
      }
      if (root.style.display === 'none') root.style.display = ''
      var active = Math.floor(Number(activeIndex))
      if (!isFinite(active) || active < 0) active = -1
      if (active >= lines.length) active = lines.length - 1
      var indexChanged = active !== currentIndex
      var nowPerf = typeof performance !== 'undefined' ? performance.now() : 0
      if (indexChanged) {
        var animateScroll = currentIndex !== -2
        currentIndex = active
        renderWindow(active)
        updateFill(time)
        lastFillAt = nowPerf
        layoutDirty = false
        // 仅换行/尺寸变化时读取布局，避免每帧 clientHeight/offsetTop 触发同步布局
        applyScroll(animateScroll)
        return
      }
      if (layoutDirty) {
        layoutDirty = false
        applyScroll(false)
      }
      if (nowPerf - lastFillAt >= LYRIC_FILL_INTERVAL_MS) {
        lastFillAt = nowPerf
        updateFill(time)
      }
    }

    function setFontScale(scale) {
      var value = Number(scale)
      if (!isFinite(value) || value <= 0) value = 1
      root.style.setProperty('--fw-font-scale', String(value))
      layoutDirty = false
      applyScroll(false)
    }

    function destroy() {
      if (resizeObserver) {
        try { resizeObserver.disconnect() } catch (e) { /* 忽略 */ }
      }
      resizeObserver = null
      lines = []
      clearSpans()
      lineEls.clear()
      trackEl.innerHTML = ''
      if (root.parentNode) root.parentNode.removeChild(root)
    }

    // 聚焦卡片形态/尺寸变化时只标记重算，由下一帧 update 统一处理，避免每帧强制同步布局
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(function () {
        if (lines.length) layoutDirty = true
      })
      resizeObserver.observe(root)
    }

    return {
      el: root,
      setLines: setLines,
      update: update,
      setFontScale: setFontScale,
      destroy: destroy
    }
  }

  window.FoliaWallLyrics = { create: create }
})()
