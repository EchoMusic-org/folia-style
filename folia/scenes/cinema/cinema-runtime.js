// 影厅运行体：移植自 folia-major cinema/cinemaRuntime.ts。
// 影厅作为一个场景运行体：kit 的透明画布；大厅（cinema-scene.js）始终从用户的座位看出去
// （摄像机从不自己移动，按住拖动才转头）；荧幕四角每帧交给宿主，用户的歌词样式与背景贴在那里
// （影厅自己不画歌词、也不自带画面）。
// 暂停 = 幕间（cinema-intermission.js）：放映机遮光板关上、大幕合拢、厅灯升到一半；继续播放时
// 音乐立刻响、幕布随即打开；歌单放完（queueEnd）厅灯全亮，直到再次播放。
// 大厅的灯属于场景自己：app 的亮暗模式到不了这里；灯带只取歌曲暗主题 accent 的一点点。
// 声音：大厅声学（cinema-acoustics.js）交给 ctx.sound 一次（插件侧为 silent 实现，接口保留）。
(function () {
  'use strict'

  var THREE = window.THREE
  var WARM_WHITE = '#ffd6a8'
  var SURFACE = 'screen'
  // 荧幕画面采样间隔（秒）；插件宿主拿不到截屏，sample 恒 null，这里的分支自然不生效。
  var SAMPLE_SECONDS = 0.25

  // 灯带取歌曲暗主题 accent 的一点点（40% 暖白，线性色）。
  function coveOf(song) {
    var colors = window.FoliaColorMix
    var tinted = colors.parseColorChannels(colors.mixColors(WARM_WHITE, song.theme.dark.accentColor, 0.4))
    if (!tinted) tinted = { r: 255, g: 214, b: 168 }
    return new THREE.Color().setRGB(tinted.r / 255, tinted.g / 255, tinted.b / 255, THREE.SRGBColorSpace)
  }

  async function createCinemaRuntime(ctx) {
    // 镜头链自己处理抗锯齿；荧幕处留透明洞露出宿主贴的歌词/背景。
    var stage = window.FoliaThreeStage.createThreeStage(ctx, { alpha: true, antialias: false, fov: 36, near: 0.1, far: 90 })
    stage.renderer.domElement.style.pointerEvents = 'none'
    stage.camera.position.set(0, 4, 18)
    window.FoliaCinemaAnchors.publishCinemaAnchors(ctx.anchors)
    ctx.sound.setAcoustics(window.FoliaCinemaAcoustics.cinemaAcousticWorld())

    // 分片构建，并在第一帧前编译全部着色器：第一次绘制才编译的 program 会把页面卡住。
    var started = performance.now()
    var hall = null
    try {
      hall = await window.FoliaCinemaScene.createCinemaScene()
      var built = performance.now()
      await hall.compile(stage.renderer, stage.camera)
      ctx.log.info('built in ' + Math.round(built - started) + ' ms, shaders compiled in ' + Math.round(performance.now() - built) + ' ms')
    } catch (error) {
      if (hall) hall.dispose()
      stage.dispose()
      throw error
    }

    var disposers = []
    var lightsUpAtEnd = false

    // 用户的座位；按住拖动转头。
    var head = { yaw: 0, pitch: 0 }
    var seat = window.FoliaSceneCamera.viewpointRig(ctx, { head: head })

    // 放映机的光：封面颜色投到片盘上；切歌换片（交接时立刻换，让大厅的光跟着音乐走）。
    var onProjector
    var reelToken = 0
    function project(url, animate) {
      if (url === onProjector) return
      onProjector = url
      var token = (reelToken += 1)
      if (!url) {
        hall.setReel(null, animate)
        return
      }
      window.FoliaCinemaReel.loadCinemaReel(url).then(function (reel) {
        if (token !== reelToken) {
          if (reel) reel.texture.dispose()
          return
        }
        if (reel) hall.setReel(reel, animate)
      })
    }
    var cove = coveOf(ctx.song.current())
    project(ctx.song.current().coverUrl, false)
    disposers.push(ctx.on('songChange', function (event) {
      cove = coveOf(event.song)
      project(event.song.coverUrl, !ctx.player.paused())
      lightsUpAtEnd = false
    }))
    disposers.push(ctx.on('blendStart', function (event) {
      cove = coveOf(event.next)
      project(event.next.coverUrl, true)
    }))

    // 厅灯：按场景设置常亮；歌单放完后全亮，直到再次播放。
    function houseLights() { return ctx.settings.get().houseLights === true }
    var lightsByHand = houseLights()
    // 暂停合幕，除非用户关了：关了之后暂停也不再合幕。
    function curtainsOnPause() { return ctx.settings.get().curtainsOnPause !== false }
    var closeOnPause = curtainsOnPause()
    disposers.push(ctx.settings.onChange(function () {
      lightsByHand = houseLights()
      closeOnPause = curtainsOnPause()
    }))
    disposers.push(ctx.on('queueEnd', function () { lightsUpAtEnd = true }))
    disposers.push(ctx.on('play', function () { lightsUpAtEnd = false }))

    // 大厅由荧幕画面照亮（用户的歌词样式与背景），放映中每秒采样几次；
    // 拿不到采样（插件无截屏、静止模式）时由片盘的光（封面三段色）兜底——上游内建的降级路径。
    var sampledAt = 0
    var sampling = false
    var disposed = false
    function sampleScreen(now) {
      if (sampling || now - sampledAt < SAMPLE_SECONDS) return
      sampling = true
      sampledAt = now
      ctx.surfaces.sample(SURFACE, 24, 8).then(function (picture) {
        sampling = false
        if (!picture) return
        var colors = disposed ? null : window.FoliaCinemaReel.thirdColors(picture)
        picture.close()
        if (colors) hall.setScreenLight(colors)
      }, function () {
        sampling = false
      })
    }

    var bufferSize = new THREE.Vector2()
    var lastNow = 0
    var frames = 0
    return {
      frame: function (frameInput) {
        var now = frameInput.now
        // 宿主在暂停时给 dt=0，但幕间和空气里的尘埃要继续走。
        var dt = lastNow ? Math.min(0.1, Math.max(0, now - lastNow)) : 0
        lastNow = now
        var running = !ctx.player.paused()
        var camera = stage.camera
        var renderer = stage.renderer
        window.FoliaSceneCamera.turnHead(ctx, head)
        seat.update(camera, running ? dt : 0)
        window.FoliaCinemaCamera.fitView(camera, window.FoliaCinemaCamera.SEAT_HALF_TAN)
        camera.updateMatrixWorld()
        renderer.getDrawingBufferSize(bufferSize)
        // 减少动态效果：大厅不随音乐律动，暂停也不演幕间（与静止模式一致）。
        var calm = ctx.host.reducedMotion
        var shutter = hall.update({
          dt: dt,
          running: running,
          power: calm ? 0 : ctx.music.power(),
          bass: calm ? 0 : ctx.music.bands().bass,
          lightsUp: lightsByHand || lightsUpAtEnd,
          curtainsOnPause: closeOnPause,
          still: ctx.host.staticMode || calm,
          cove: cove,
          camera: camera,
          bufferSize: bufferSize
        })
        hall.render(renderer, camera)
        if (ctx.host.staticMode) hall.setScreenLight(null)
        else if (running && shutter > 0) sampleScreen(now)
        // 遮光板关上时用裸幕盖住荧幕画面（盒子藏起来，也不接点击）。
        ctx.surfaces.place(SURFACE, shutter > 0 ? stage.projectQuad(window.FoliaCinemaAnchors.SCREEN_CORNERS) : null)
        frames += 1
        if (frames === 2) ctx.ready()
      },
      dispose: function () {
        disposers.forEach(function (release) { release() })
        disposed = true
        reelToken += 1
        hall.dispose()
        stage.dispose()
      }
    }
  }

  window.FoliaCinemaRuntime = {
    createCinemaRuntime: createCinemaRuntime
  }
})()
