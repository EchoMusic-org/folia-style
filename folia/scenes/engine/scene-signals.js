// 信号适配层：移植自 folia-major engine/sceneSignals.ts，数据源换成 bridge 的播放页状态。
// 每帧 step() 一次（算歌词阶段），两帧之间的变化由 diffSceneSignals 变成场景的事件。
// 与上游的差异：插件没有自动混音交接（handoff 恒 null、blendStart 永不触发）、
// 没有唱片音效强度（character 恒为干净唱片）。
(function () {
  'use strict'

  // 一帧里宿主拿去和上一帧比较的量（判定场景事件的依据）。
  // A 跳变超过这个秒数（在帧自身推进之外）就算 seek。
  var SEEK_JUMP_SEC = 1.5

  /** 两帧之间的事件，按场景收到的顺序；第一帧不报（场景直接读当前值）。 */
  function diffSceneSignals(previous, next, dt) {
    if (!previous) return []
    var events = []
    var sameSong = previous.seed === next.seed
    if (!sameSong) events.push('songChange')
    if (next.blending && !previous.blending) events.push('blendStart')
    if (previous.paused !== next.paused) events.push(next.paused ? 'pause' : 'play')
    if (sameSong && Math.abs(next.time - (previous.time + (previous.paused ? 0 : dt))) > SEEK_JUMP_SEC) events.push('seek')
    if (next.lineIndex !== previous.lineIndex) events.push('lineChange')
    if (next.phase !== previous.phase) events.push('phaseChange')
    return events
  }

  // 插件里音频值已经是 0..1；仍保留上游的归一化（兼容将来别的来源按 0..255 给值）。
  function unit(value) {
    var number = Number(value)
    if (!isFinite(number)) return 0
    return Math.min(1, Math.max(0, number > 1.5 ? number / 255 : number))
  }

  // 唱片类音效的强度随房间声（第二期）才接上；在那之前是干净唱片。
  var CLEAN_RECORD = { saturation: 0, bitcrush: 0, wobble: 0, vinylNoise: 0, filter: 0 }

  /**
   * 组装场景信号。getProps() 每帧现读 bridge 状态（不缓存引用），返回：
   *   { seed, songTitle, songArtist, songAlbum, coverUrl, duration,
   *     lines, currentTime, paused, audioPower, audioBands, beat,
   *     isDaylight, showText, lyricsFontScale }
   * getSongThemes() 返回 { shown, incoming } 两对亮暗主题（incoming 插件恒同 shown）。
   */
  function createSceneSignals(getProps, getSongThemes) {
    var lyric = window.FoliaLyricPhase.computeLyricPhase([], 0)

    function songOf(props) {
      var themes = getSongThemes()
      return {
        seed: props.seed === undefined ? null : props.seed,
        title: props.songTitle === undefined ? null : props.songTitle,
        artist: props.songArtist === undefined ? null : props.songArtist,
        album: props.songAlbum === undefined ? null : props.songAlbum,
        coverUrl: props.coverUrl === undefined ? null : props.coverUrl,
        theme: themes.shown,
        duration: props.duration === undefined ? 0 : props.duration
      }
    }

    // 插件没有自动混音交接：永远是 null（sceneSignals.ts 的 handoff 在插件里没有数据源）。
    function handoff() {
      return null
    }

    return {
      step: function () {
        var props = getProps()
        var time = props.currentTime
        lyric = window.FoliaLyricPhase.computeLyricPhase(props.lines || [], time)
        return {
          seed: props.seed === undefined ? null : props.seed,
          blending: handoff() !== null,
          lineIndex: lyric.lineIndex,
          phase: lyric.phase,
          paused: Boolean(props.paused),
          time: time
        }
      },
      song: { current: function () { return songOf(getProps()) }, handoff: handoff },
      lyrics: {
        lines: function () { return getProps().lines || [] },
        lineIndex: function () { return lyric.lineIndex },
        phase: function () { return lyric.phase },
        nextLineIn: function () { return lyric.nextLineIn }
      },
      music: {
        power: function () { return unit(getProps().audioPower) },
        bands: function () {
          var bands = getProps().audioBands || {}
          return {
            bass: unit(bands.bass),
            lowMid: unit(bands.lowMid),
            mid: unit(bands.mid),
            vocal: unit(bands.vocal),
            treble: unit(bands.treble)
          }
        },
        beat: function () { return unit(getProps().beat) },
        character: function () { return CLEAN_RECORD }
      },
      player: {
        paused: function () { return Boolean(getProps().paused) },
        lyricTime: function () { return getProps().currentTime }
      },
      display: {
        isDaylight: function () { return Boolean(getProps().isDaylight) },
        showText: function () { return getProps().showText === undefined ? true : getProps().showText },
        lyricsFontScale: function () { return getProps().lyricsFontScale === undefined ? 1 : getProps().lyricsFontScale }
      }
    }
  }

  // 移动超过这么多 CSS 像素的按下才算拖动转头；不足算点击。
  var DRAG_START_PX = 5
  // 拖动转头的角速度（弧度 / CSS 像素）：横跨半个宽窗口约转半圈。
  var LOOK_PER_PX = (0.18 * Math.PI) / 180

  /**
   * 按住拖动转头（所有场景共用）：按在场景上拖动就转头（像游戏按住鼠标看四周）；
   * 按下不动就松开是点击，照常落到歌词上；拖动结束后的那次 click 被吞掉。
   * 样式/背景自己认领的按下不转头：元素带 data-takes-drag（如町景可拖镜头的画布），
   * 或它在 pointerdown 上 preventDefault 过（如莫奈摆好的人像挂架）。
   * 返回 { look(), dispose() }：look() 读走并清零上次以来转过的角度（左、上为正）。
   */
  function trackLook(root) {
    var yaw = 0
    var pitch = 0
    var press = null
    var swallowClick = false

    function onDown(event) {
      swallowClick = false
      if (!event.isPrimary || event.button !== 0) return
      var target = event.target
      if (target && target.closest && target.closest('[data-takes-drag]')) {
        press = null
        return
      }
      press = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false, down: event }
    }

    function onMove(event) {
      if (!press || event.pointerId !== press.id) return
      // 按键在场景听不到的地方松开了（在播放器控件上、在另一个窗口上）。
      if ((event.buttons & 1) === 0) {
        onEnd(event)
        return
      }
      var dx = event.clientX - press.x
      var dy = event.clientY - press.y
      if (!press.dragging) {
        if (Math.hypot(dx, dy) < DRAG_START_PX) return
        // 到这时按下已到歌词样式自己的处理器上：它认领了这一下，就让它自己拖。
        if (press.down.defaultPrevented) {
          press = null
          return
        }
        press.dragging = true
        root.setPointerCapture(event.pointerId)
        root.style.cursor = 'grabbing'
      }
      // 向右看向右、向上看向上（yaw / pitch 以左、上为正）。
      yaw -= dx * LOOK_PER_PX
      pitch -= dy * LOOK_PER_PX
      press.x = event.clientX
      press.y = event.clientY
    }

    function onEnd(event) {
      if (!press || event.pointerId !== press.id) return
      // click（如果有）紧跟 pointerup；pointercancel 之后没有 click。
      swallowClick = press.dragging && event.type === 'pointerup'
      if (swallowClick) window.setTimeout(function () { swallowClick = false }, 0)
      press = null
      root.style.cursor = ''
    }

    function onClick(event) {
      if (!swallowClick) return
      swallowClick = false
      event.stopPropagation()
      event.preventDefault()
    }

    root.addEventListener('pointerdown', onDown, true)
    root.addEventListener('pointermove', onMove)
    root.addEventListener('pointerup', onEnd)
    root.addEventListener('pointercancel', onEnd)
    root.addEventListener('click', onClick, true)

    return {
      look: function () {
        var turned = { yaw: yaw, pitch: pitch }
        yaw = 0
        pitch = 0
        return turned
      },
      dispose: function () {
        root.removeEventListener('pointerdown', onDown, true)
        root.removeEventListener('pointermove', onMove)
        root.removeEventListener('pointerup', onEnd)
        root.removeEventListener('pointercancel', onEnd)
        root.removeEventListener('click', onClick, true)
        root.style.cursor = ''
      }
    }
  }

  window.FoliaSceneSignals = {
    SEEK_JUMP_SEC: SEEK_JUMP_SEC,
    diffSceneSignals: diffSceneSignals,
    createSceneSignals: createSceneSignals,
    trackLook: trackLook
  }
})()
