// 影厅装配：移植自 folia-major cinema/cinemaScene.ts。
// 把影厅变成一堆普通 three 对象：大厅与座椅（一个着色器）、侧幕、座椅上的人、荧幕、放映机光束、
// 光束里的尘埃与小灯；由运行体移动的摄像机经由镜头通道（cinema-post.js）拍摄。
// update() 只吃数字、推进一帧；dispose() 释放它建的全部 GPU 资源。
// 荧幕的画面区留透明：用户的歌词样式与背景在画布下面（即宿主的表面）。
// 片盘（封面）从不直接显示，它只给放映机投进大厅的光上色，直到荧幕自己的画面被采样
// （setScreenLight）；拿不到采样时（插件恒如此）回落到片盘的光。
(function () {
  'use strict'

  var THREE = window.THREE
  // 换片过渡时长（秒）。
  var REEL_SECONDS = 1.7
  var DUST_COUNT = 520
  var SCREEN_MARGIN = 0.32
  // 封面自己铺满荧幕每一段的份额；其余是压暗的底。
  var THIRD_WEIGHTS = [0.32, 1, 0.32]

  // 光束里烟雾用的可平铺 3D 值噪声，软化一次，过滤时不显网格。
  function createSmokeNoise() {
    var Layout = window.FoliaCinemaLayout
    var size = 32
    var raw = new Float32Array(size * size * size)
    for (var index = 0; index < raw.length; index += 1) raw[index] = Math.random()
    function at(x, y, z) {
      return raw[((z + size) % size) * size * size + ((y + size) % size) * size + ((x + size) % size)]
    }
    var data = new Uint8Array(raw.length)
    for (var z = 0; z < size; z += 1) {
      for (var y = 0; y < size; y += 1) {
        for (var x = 0; x < size; x += 1) {
          var sum = 0
          var weight = 0
          for (var dz = -1; dz <= 1; dz += 1) {
            for (var dy = -1; dy <= 1; dy += 1) {
              for (var dx = -1; dx <= 1; dx += 1) {
                var w = (2 - Math.abs(dx)) * (2 - Math.abs(dy)) * (2 - Math.abs(dz))
                sum += at(x + dx, y + dy, z + dz) * w
                weight += w
              }
            }
          }
          // 把软化后的值拉回满范围。
          data[z * size * size + y * size + x] = Math.round(Math.min(1, Math.max(0, (sum / weight - 0.5) * 2.6 + 0.5)) * 255)
        }
      }
    }
    var texture = new THREE.Data3DTexture(data, size, size, size)
    texture.format = THREE.RedFormat
    texture.type = THREE.UnsignedByteType
    texture.minFilter = THREE.LinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.wrapS = THREE.RepeatWrapping
    texture.wrapT = THREE.RepeatWrapping
    texture.wrapR = THREE.RepeatWrapping
    texture.unpackAlignment = 1
    texture.needsUpdate = true
    return texture
  }

  // 光束金字塔的四个面（镜头到荧幕四边），表示为（朝内的法线, 偏移）。
  function beamPlanes() {
    var Layout = window.FoliaCinemaLayout
    var lens = new THREE.Vector3(0, Layout.PROJECTOR.y, Layout.PROJECTOR.z)
    var bottom = Layout.SCREEN.centerY - Layout.SCREEN.height / 2
    var top = Layout.SCREEN.centerY + Layout.SCREEN.height / 2
    var half = Layout.SCREEN.width / 2
    var corners = [
      new THREE.Vector3(-half, bottom, 0),
      new THREE.Vector3(half, bottom, 0),
      new THREE.Vector3(half, top, 0),
      new THREE.Vector3(-half, top, 0)
    ]
    var centre = new THREE.Vector3(0, Layout.SCREEN.centerY, 0).sub(lens)
    return corners.map(function (corner, index) {
      var next = corners[(index + 1) % 4]
      var normal = new THREE.Vector3().crossVectors(corner.clone().sub(lens), next.clone().sub(lens)).normalize()
      if (normal.dot(centre) < 0) normal.negate()
      return new THREE.Vector4(normal.x, normal.y, normal.z, -normal.dot(lens))
    })
  }

  function smoothstep(edge0, edge1, x) {
    var t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)
  }
  function lerp(from, to, t) { return from + (to - from) * t }
  function ease(current, target, rate, dt) { return current + (target - current) * (1 - Math.exp(-rate * dt)) }

  // 让一帧穿过去（在较重的构建片之间各 5~30 ms），建大厅不会长时间卡住页面。
  function breathe() {
    return new Promise(function (resolve) { setTimeout(resolve, 0) })
  }

  async function createCinemaScene() {
    var Layout = window.FoliaCinemaLayout
    var Geometry = window.FoliaCinemaGeometry
    var leader = window.FoliaCinemaReel.createLeaderReel()
    var noise = createSmokeNoise()
    var uniforms = {
      uTime: { value: 0 },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uExposure: { value: 1 },
      uFocus: { value: 14 },
      uAperture: { value: 0.1 },
      uScreenL: { value: new THREE.Vector3() },
      uScreenC: { value: new THREE.Vector3() },
      uScreenR: { value: new THREE.Vector3() },
      uAmbient: { value: new THREE.Vector3() },
      uHaze: { value: new THREE.Vector3() },
      uCove: { value: new THREE.Vector3() },
      uHouse: { value: 0 },
      uSconce: { value: 0.55 },
      uFoot: { value: 0.9 },
      uDay: { value: 0 },
      uBoxLamp: { value: 1 },
      uTexA: { value: leader.texture },
      uTexB: { value: leader.texture },
      uAspectA: { value: 1 },
      uAspectB: { value: 1 },
      uChange: { value: 1 },
      uShutter: { value: 1 },
      uMargin: { value: new THREE.Vector2(SCREEN_MARGIN / Layout.SCREEN.width, SCREEN_MARGIN / Layout.SCREEN.height) },
      uInvViewProj: { value: new THREE.Matrix4() },
      uBeamPlanes: { value: beamPlanes() },
      uNoise: { value: noise },
      uBeamGain: { value: 0.05 },
      uSmokeTime: { value: 0 },
      uDustTime: { value: 0 },
      uProjScale: { value: 1000 },
      uDustGain: { value: 0.04 },
      uGlowGain: { value: 1 }
    }

    var scene = new THREE.Scene()
    var geometries = []
    var materials = []
    function keep(item) {
      if (item instanceof THREE.Material) materials.push(item)
      else geometries.push(item)
      return item
    }

    var roomMaterial = keep(new THREE.ShaderMaterial(Object.assign({}, window.FoliaCinemaShaders.CINEMA_SHADERS.room, { uniforms: uniforms })))
    function instanced(geometry, matrices) {
      var mesh = new THREE.InstancedMesh(keep(geometry), roomMaterial, matrices.length)
      matrices.forEach(function (matrix, index) { mesh.setMatrixAt(index, matrix) })
      mesh.instanceMatrix.needsUpdate = true
      return mesh
    }
    await breathe()
    var seats = instanced(Geometry.buildSeatGeometry(), Geometry.buildSeatMatrices())
    seats.renderOrder = 0
    var audience = instanced(Geometry.buildAudienceGeometry(), Geometry.buildAudienceMatrices())
    audience.renderOrder = 0
    await breathe()
    var room = new THREE.Mesh(keep(Geometry.buildRoomGeometry()), roomMaterial)
    room.renderOrder = 1
    await breathe()
    // 侧幕在幕间移动（cinema-intermission.js）：独立网格，只在移动时重新挂一次。
    var curtains = Geometry.buildSideCurtains()
    var curtainMesh = new THREE.Mesh(keep(curtains.geometry), roomMaterial)
    curtainMesh.renderOrder = 1
    await breathe()
    var intermission = window.FoliaCinemaIntermission.createIntermission()
    var hung = { left: { top: 0, bottom: 0 }, right: { top: 0, bottom: 0 } }
    function moved(pose, last) {
      return Math.abs(pose.top - last.top) > 1e-4 || Math.abs(pose.bottom - last.bottom) > 1e-4
    }

    var screen = new THREE.Mesh(
      keep(new THREE.PlaneGeometry(Layout.SCREEN.width + SCREEN_MARGIN * 2, Layout.SCREEN.height + SCREEN_MARGIN * 2)),
      keep(new THREE.ShaderMaterial(Object.assign({}, window.FoliaCinemaShaders.CINEMA_SHADERS.screen, { uniforms: uniforms })))
    )
    screen.position.set(0, Layout.SCREEN.centerY, 0.02)
    screen.renderOrder = 2

    // 加在已有画面上的光；alpha（像素有多虚）保持表面写入的值。
    function additive(shader, depthTest) {
      return keep(new THREE.ShaderMaterial(Object.assign({}, shader, {
        uniforms: uniforms,
        transparent: true,
        depthWrite: false,
        depthTest: depthTest,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor
      })))
    }

    var glowPoints = Geometry.buildGlowPoints()
    var glowGeometry = keep(new THREE.BufferGeometry())
    glowGeometry.setAttribute('position', new THREE.Float32BufferAttribute(glowPoints.flatMap(function (point) { return point.position }), 3))
    glowGeometry.setAttribute('aColor', new THREE.Float32BufferAttribute(glowPoints.flatMap(function (point) { return point.color }), 3))
    glowGeometry.setAttribute('aSizeKind', new THREE.Float32BufferAttribute(glowPoints.flatMap(function (point) { return [point.size, point.kind] }), 2))
    var glows = new THREE.Points(glowGeometry, additive(window.FoliaCinemaShaders.CINEMA_SHADERS.glow, true))
    glows.renderOrder = 5

    var dustGeometry = keep(new THREE.BufferGeometry())
    var seeds = new Float32Array(DUST_COUNT * 4)
    for (var seedIndex = 0; seedIndex < seeds.length; seedIndex += 1) seeds[seedIndex] = Math.random()
    dustGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(DUST_COUNT * 3), 3))
    dustGeometry.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 4))
    var dust = new THREE.Points(dustGeometry, additive(window.FoliaCinemaShaders.CINEMA_SHADERS.dust, true))
    dust.renderOrder = 6

    // 光束由镜头通道在大厅之后按深度画出（cinema-post.js）：它停在幕布与墙上。
    var beam = keep(new THREE.ShaderMaterial(Object.assign({}, window.FoliaCinemaShaders.CINEMA_SHADERS.beam, {
      uniforms: Object.assign({}, uniforms),
      depthTest: false,
      depthWrite: false
    })))
    var post = window.FoliaCinemaPost.createCinemaPost(beam)

    ;[seats, audience, room, curtainMesh, screen, glows, dust].forEach(function (object) {
      object.frustumCulled = false
      scene.add(object)
    })

    var reelA = leader
    var reelB = leader
    var change = 1
    var time = 0
    var day = 0
    var power = 0
    var bass = 0
    var smokeTime = 0
    var dustTime = 0
    var lightA = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    var lightB = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    function reelLights(reel, out) {
      reel.colors.forEach(function (color, index) {
        out[index].set(color.r, color.g, color.b).multiplyScalar(THIRD_WEIGHTS[index])
      })
    }
    reelLights(leader, lightA)
    reelLights(leader, lightB)

    function releaseReel(reel) {
      if (reel !== leader && reel !== reelA && reel !== reelB) reel.texture.dispose()
    }

    function setReel(reel, animate) {
      var next = reel || leader
      if (next === reelA) return
      var dropped = reelB
      reelB = reelA
      reelA = next
      releaseReel(dropped)
      change = animate ? 0 : 1
      uniforms.uTexA.value = reelA.texture
      uniforms.uTexB.value = reelB.texture
      uniforms.uAspectA.value = reelA.aspect
      uniforms.uAspectB.value = reelB.aspect
      reelLights(reelA, lightA)
      reelLights(reelB, lightB)
    }

    // 荧幕自己的画面，每秒采样几次：大厅的光缓动到它，没有采样时回到片盘的光。
    var liveTarget = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    var live = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    var liveOn = false
    var liveWeight = 0
    function setScreenLight(colors) {
      if (colors) {
        colors.forEach(function (color, index) { liveTarget[index].set(color.r, color.g, color.b) })
        // 第一次采样直接采用，之后的缓动过去。
        if (liveWeight === 0) live.forEach(function (light, index) { light.copy(liveTarget[index]) })
      }
      liveOn = colors !== null
    }

    var average = new THREE.Vector3()
    // 荧幕投影出来的光（不看幕布）：光束强度按它取值。
    var projected = new THREE.Vector3()
    var mixed = new THREE.Vector3()

    function update(input) {
      var dt = input.dt
      var running = input.running
      time += dt
      power = running ? ease(power, input.power, 5, dt) : power
      bass = running ? ease(bass, input.bass, 7, dt) : bass
      // 厅灯、遮光板与幕布：暂停变成一场幕间。
      var show = intermission.step(dt, running, input.lightsUp, input.still, input.curtainsOnPause)
      day = show.lights
      var shutter = show.shutter
      if (moved(show.left, hung.left) || moved(show.right, hung.right)) {
        curtains.set(show.left, show.right)
        Object.assign(hung.left, show.left)
        Object.assign(hung.right, show.right)
      }
      change = running ? Math.min(1, change + dt / REEL_SECONDS) : 1
      smokeTime += dt * (1 + 1.4 * power)
      dustTime += dt * (1 + 1.8 * power)

      // 无论摄像机在哪，都聚焦荧幕中心。
      var camera = input.camera
      uniforms.uFocus.value = Math.hypot(camera.position.x, camera.position.y - Layout.SCREEN.centerY, camera.position.z)
      uniforms.uInvViewProj.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse)
      uniforms.uProjScale.value = input.bufferSize.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2))
      uniforms.uResolution.value.copy(input.bufferSize)

      var cross = smoothstep(0.42, 0.58, change)
      var breathing = 1 + 0.08 * bass
      var screenPower = lerp(6.5, 1.1, day) * breathing
      var lights = [uniforms.uScreenL.value, uniforms.uScreenC.value, uniforms.uScreenR.value]
      // 拉上的幕布接住放映机的光：幕后的荧幕在阴影里、不发光。每段露出来的份额：
      var gap = Geometry.curtainGap(show.left, show.right)
      var third = Layout.SCREEN.width / 6
      var side = Math.min(1, Math.max(0, (gap - third) / (2 * third)))
      var uncovered = [side, Math.min(1, gap / third), side]
      average.set(0, 0, 0)
      projected.set(0, 0, 0)
      liveWeight = ease(liveWeight, liveOn ? 1 : 0, 2, dt)
      if (liveWeight < 1e-3 && !liveOn) liveWeight = 0
      lights.forEach(function (light, index) {
        live[index].lerp(liveTarget[index], 1 - Math.exp(-3 * dt))
        mixed.lerpVectors(lightB[index], lightA[index], cross).lerp(live[index], liveWeight).multiplyScalar((1 - day) * shutter)
        // 白天时厅灯把荧幕洗白：它回馈一片苍白、均匀的光。
        mixed.addScalar(day * 0.32)
        light.copy(mixed).multiplyScalar(screenPower)
        projected.add(light)
        light.multiplyScalar(uncovered[index])
        average.add(light)
      })
      average.multiplyScalar(1 / 3)

      uniforms.uTime.value = time
      uniforms.uDay.value = day
      uniforms.uShutter.value = shutter
      uniforms.uChange.value = change
      uniforms.uAmbient.value.copy(average).multiplyScalar(0.012).add(new THREE.Vector3(0.0018, 0.002, 0.0027).multiplyScalar(1 - day))
      // 白天只留一点暖空气：更多雾霭会把远处的大厅糊灰、把颜色洗掉。
      uniforms.uHaze.value.copy(average).multiplyScalar(0.004 * (1 - day)).add(new THREE.Vector3(0.2, 0.15, 0.1).multiplyScalar(day * 0.1))
      // 夜里留一层暗淡的放映亮度，无论荧幕投什么颜色，座位排都不会消失。
      uniforms.uHouse.value = lerp(0.085, 1.7, day)
      uniforms.uSconce.value = lerp(1.05, 0.9, day)
      uniforms.uFoot.value = lerp(0.7, 0.55, day)
      uniforms.uBoxLamp.value = lerp(0.78, 0.6, day)
      uniforms.uCove.value.set(input.cove.r, input.cove.g, input.cove.b).multiplyScalar(lerp(0.32, 0.5, day))
      // 亮封面会把大厅灌满雾：对每种封面，把光束束缚在相近的强度。
      var screenLuminance = (0.2126 * projected.x + 0.7152 * projected.y + 0.0722 * projected.z) / (3 * Math.max(screenPower, 1e-3))
      uniforms.uBeamGain.value = lerp(0.06, 0.006, day) * (1 + 0.18 * bass) * Math.min(1.6, 0.16 / Math.max(screenLuminance, 0.02)) * shutter
      uniforms.uSmokeTime.value = smokeTime
      uniforms.uDustTime.value = dustTime
      // 尘埃只在光束里可见。
      uniforms.uDustGain.value = lerp(0.35, 0.03, day) * (1 + 0.6 * power) * shutter
      return shutter
    }

    var postFrame = { time: 0, grain: 0, vignette: 0, bloom: 0, focus: 14, aperture: 0.1 }
    function render(renderer, camera) {
      var night = 1 - Math.max(0, day)
      postFrame.time = time
      postFrame.grain = lerp(0.022, 0.05, night)
      postFrame.vignette = lerp(0.22, 0.5, night)
      postFrame.bloom = lerp(0.15, 0.5, night)
      postFrame.focus = uniforms.uFocus.value
      postFrame.aperture = uniforms.uAperture.value
      post.render(renderer, scene, camera, postFrame)
    }

    function dispose() {
      post.dispose()
      geometries.forEach(function (geometry) { geometry.dispose() })
      materials.forEach(function (material) { material.dispose() })
      seats.dispose()
      audience.dispose()
      noise.dispose()
      ;[reelA, reelB].forEach(function (reel) {
        if (reel !== leader) reel.texture.dispose()
      })
      leader.texture.dispose()
    }

    function compile(renderer, camera) {
      return post.compile(renderer, scene, camera)
    }

    return { setReel: setReel, setScreenLight: setScreenLight, update: update, render: render, compile: compile, dispose: dispose }
  }

  window.FoliaCinemaScene = {
    createCinemaScene: createCinemaScene
  }
})()
