// three 舞台（kit）：移植自 folia-major kit/threeStage.ts。
// 给用 three.js 的场景一块画布：透明底、跟着盒子大小、按画质档的分辨率倍数；
// 以及把世界坐标（米）投到盒子像素上的 project —— 场景每帧用它把荧幕四个角交给 ctx.surfaces.place。
// 依赖先加载的 vendor/three.iife.js（window.THREE）。
(function () {
  'use strict'

  // three vendor 由场景注册表在显示场景时懒加载：本文件在页面启动时就加载，
  // 因此 THREE 只能在用到时取（window.THREE），不能在 IIFE 顶层缓存。
  function createThreeStage(ctx, options) {
    var THREE = window.THREE
    if (!THREE) throw new Error('three-stage 需要先加载 vendor/three.iife.js')
    options = options || {}
    var alpha = options.alpha === undefined ? true : options.alpha
    var renderer = new THREE.WebGLRenderer({
      alpha: alpha,
      antialias: options.antialias === undefined ? true : options.antialias,
      powerPreference: 'high-performance'
    })
    renderer.setClearColor(0x000000, alpha ? 0 : 1)
    var canvas = renderer.domElement
    canvas.style.position = 'absolute'
    canvas.style.inset = '0'
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    ctx.container.appendChild(canvas)

    var camera = new THREE.PerspectiveCamera(
      options.fov === undefined ? 45 : options.fov,
      1,
      options.near === undefined ? 0.05 : options.near,
      options.far === undefined ? 200 : options.far
    )

    var width = 1
    var height = 1
    function resize() {
      width = Math.max(1, ctx.container.clientWidth)
      height = Math.max(1, ctx.container.clientHeight)
      // 画质档的 dpr 是分辨率倍数；没写就用屏幕的。
      var dpr = ctx.quality.get('dpr')
      renderer.setPixelRatio(typeof dpr === 'number' ? dpr : (window.devicePixelRatio || 1))
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
    }
    resize()
    var observer = new ResizeObserver(resize)
    observer.observe(ctx.container)
    // 换画质档就地换分辨率：场景不重载、画面接着演。
    var releaseQuality = ctx.quality.onChange(resize)

    var point = new THREE.Vector3()
    var clip = new THREE.Vector4()

    function project(points) {
      camera.updateMatrixWorld()
      var result = []
      for (var i = 0; i < points.length; i += 1) {
        var corner = points[i]
        point.set(corner[0], corner[1], corner[2]).applyMatrix4(camera.matrixWorldInverse)
        if (point.z > -camera.near) return null
        point.applyMatrix4(camera.projectionMatrix)
        result.push({ x: ((point.x + 1) / 2) * width, y: ((1 - point.y) / 2) * height })
      }
      return result
    }

    function projectQuad(corners) {
      camera.updateMatrixWorld()
      var quad = []
      for (var i = 0; i < 4; i += 1) {
        var corner = corners[i]
        clip.set(corner[0], corner[1], corner[2], 1)
          .applyMatrix4(camera.matrixWorldInverse)
          .applyMatrix4(camera.projectionMatrix)
        quad.push({ x: ((clip.x + clip.w) / 2) * width, y: ((clip.w - clip.y) / 2) * height, w: clip.w })
      }
      // 全在镜头后面也照样放置（浏览器会整块裁掉）：藏起来省不了什么，歌词样式反正还在画，
      // 再露出来反而让浏览器重画整个图层。
      return quad
    }

    return {
      renderer: renderer,
      camera: camera,
      project: project,
      projectQuad: projectQuad,
      render: function (scene) { renderer.render(scene, camera) },
      dispose: function () {
        observer.disconnect()
        releaseQuality()
        renderer.dispose()
        // 上下文现在就放掉，不等垃圾回收：Chromium 超过约 16 个会淘汰最旧的，
        // 那可能是 app 里别的 WebGL 视图。宿主这时已经摘掉了 context lost 的监听。
        renderer.forceContextLoss()
        canvas.remove()
      }
    }
  }

  window.FoliaThreeStage = {
    createThreeStage: createThreeStage
  }
})()
