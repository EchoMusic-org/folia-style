// 机位工具（kit）：移植自 folia-major kit/camera.ts。
// viewpointRig 坐在座位上；pathRig 沿 path 锚点慢慢走；phaseDirector 按歌词阶段选机位
// （下一句还很远时去巡游，下一句前几秒回到座位）。用户按住拖动转头（Head，turnHead），
// 拿到 Head 的机位在自己看的方向上再转这么多。只动摄像机，听者不跟它。
(function () {
  'use strict'

  // three vendor 由场景注册表在显示场景时懒加载：本文件在页面启动时就加载，
  // 因此 THREE 只能在函数里取（window.THREE），模块顶层不放任何 three 对象。
  var DEG = Math.PI / 180
  // 抬头/低头到接近正上/正下为止（像游戏里一样留一点）。
  var PITCH_LIMIT = 89 * DEG
  // 坐着的人左右转头的极限。
  var YAW_LIMIT = 80 * DEG

  /** 把这一帧的拖动量（ctx.input.look()）累加进 head：每帧一次，在机位之前。左右夹在 YAW_LIMIT。 */
  function turnHead(ctx, head) {
    var THREE = window.THREE
    var turned = ctx.input.look()
    head.yaw = THREE.MathUtils.clamp(head.yaw + turned.yaw, -YAW_LIMIT, YAW_LIMIT)
    head.pitch += turned.pitch
  }

  var direction = null

  /** 把摄像机放到 position 看向 target，再叠加 head 的转动。 */
  function aimCamera(camera, position, target, head) {
    var THREE = window.THREE
    if (!direction) direction = new THREE.Vector3()
    direction.subVectors(target, position)
    var baseYaw = Math.atan2(-direction.x, -direction.z)
    var basePitch = Math.atan2(direction.y, Math.hypot(direction.x, direction.z))
    // 夹在相对基准范围内：视线到了正上方之后再往回拖也立刻有反应。
    head.pitch = THREE.MathUtils.clamp(head.pitch, -PITCH_LIMIT - basePitch, PITCH_LIMIT - basePitch)
    camera.position.copy(position)
    camera.up.set(0, 1, 0)
    camera.rotation.set(basePitch + head.pitch, baseYaw + head.yaw, 0, 'YXZ')
  }

  /**
   * 坐在座位上。选座顺序：显式 id → 用户选的（ctx.viewpoints）→ preferred → 第一个；
   * 被占的座位不坐（与座位图显示一致），改用 preferred。
   * options: { viewpoint?: string|function, head?: Head }
   */
  function viewpointRig(ctx, options) {
    options = options || {}
    var still = { yaw: 0, pitch: 0 }
    var eye = new THREE.Vector3()
    var target = new THREE.Vector3()
    return {
      update: function (camera) {
        var seats = ctx.anchors.list('viewpoint')
        var wanted = typeof options.viewpoint === 'function' ? options.viewpoint() : options.viewpoint
        if (wanted === undefined || wanted === null) wanted = ctx.viewpoints.chosen()
        var seat = null
        for (var i = 0; i < seats.length; i += 1) {
          if (seats[i].id === wanted && !seats[i].occupied) { seat = seats[i]; break }
        }
        if (!seat) {
          for (var p = 0; p < seats.length; p += 1) {
            if (seats[p].preferred) { seat = seats[p]; break }
          }
        }
        if (!seat) seat = seats[0]
        if (!seat) return
        aimCamera(camera, eye.set(seat.eye[0], seat.eye[1], seat.eye[2]), target.set(seat.lookAt[0], seat.lookAt[1], seat.lookAt[2]), options.head || still)
      }
    }
  }

  /** 沿 path 锚点的点慢慢走：每段按 seconds、smoothstep 缓动、循环。 */
  function pathRig(ctx, pathId) {
    var elapsed = 0
    var from = new THREE.Vector3()
    var to = new THREE.Vector3()
    var look = new THREE.Vector3()
    var lookTo = new THREE.Vector3()
    return {
      update: function (camera, dt) {
        var paths = ctx.anchors.list('path')
        var points = []
        for (var i = 0; i < paths.length; i += 1) {
          if (paths[i].id === pathId) { points = paths[i].points; break }
        }
        if (points.length === 0) return
        var total = 0
        for (var s = 0; s < points.length; s += 1) total += Math.max(0.001, points[s].seconds)
        elapsed = (elapsed + dt) % total
        var index = 0
        var start = 0
        while (start + Math.max(0.001, points[index].seconds) < elapsed) {
          start += Math.max(0.001, points[index].seconds)
          index += 1
        }
        var a = points[index]
        var b = points[(index + 1) % points.length]
        var t = THREE.MathUtils.smoothstep((elapsed - start) / Math.max(0.001, a.seconds), 0, 1)
        camera.position.copy(from.set(a.position[0], a.position[1], a.position[2]).lerp(to.set(b.position[0], b.position[1], b.position[2]), t))
        camera.lookAt(
          look.set(a.lookAt[0], a.lookAt[1], a.lookAt[2]).lerp(lookTo.set(b.lookAt[0], b.lookAt[1], b.lookAt[2]), t)
        )
      }
    }
  }

  var DEFAULT_DIRECTOR_TIMING = { tourAfterSec: 10, leadInSec: 2.5 }

  /** 这一刻该用哪个机位（两个阈值之间的间隔防抖，避免来回切）。 */
  function chooseDirectorShot(current, phase, nextLineIn, timing) {
    timing = timing || DEFAULT_DIRECTOR_TIMING
    // 一首歌从座位上开场：巡游只在唱起来之后的空档里。
    if (phase === 'singing' || phase === 'intro' || phase === 'instrumental') return 'seat'
    if (current === 'seat') return nextLineIn >= timing.tourAfterSec ? 'tour' : 'seat'
    return nextLineIn <= timing.leadInSec ? 'seat' : 'tour'
  }

  /** 按歌词阶段在座位与巡游之间选机位，并在 blendSec 内平滑过渡。 */
  function phaseDirector(ctx, rigs, options) {
    options = options || {}
    var timing = {
      tourAfterSec: options.tourAfterSec === undefined ? DEFAULT_DIRECTOR_TIMING.tourAfterSec : options.tourAfterSec,
      leadInSec: options.leadInSec === undefined ? DEFAULT_DIRECTOR_TIMING.leadInSec : options.leadInSec
    }
    var blendSec = options.blendSec === undefined ? 2 : options.blendSec
    var shot = 'seat'
    var leaving = null
    var blend = 1
    var from = new THREE.PerspectiveCamera()
    return {
      update: function (camera, dt) {
        var next = chooseDirectorShot(shot, ctx.lyrics.phase(), ctx.lyrics.nextLineIn(), timing)
        if (next !== shot) {
          leaving = shot
          shot = next
          blend = 0
        }
        rigs[shot].update(camera, dt)
        if (!leaving) return
        blend = Math.min(1, blend + dt / blendSec)
        rigs[leaving].update(from, dt)
        var t = THREE.MathUtils.smootherstep(blend, 0, 1)
        camera.position.lerpVectors(from.position, camera.position, t)
        camera.quaternion.slerpQuaternions(from.quaternion, camera.quaternion.clone(), t)
        if (blend >= 1) leaving = null
      }
    }
  }

  window.FoliaSceneCamera = {
    YAW_LIMIT: YAW_LIMIT,
    DEFAULT_DIRECTOR_TIMING: DEFAULT_DIRECTOR_TIMING,
    turnHead: turnHead,
    aimCamera: aimCamera,
    viewpointRig: viewpointRig,
    pathRig: pathRig,
    chooseDirectorShot: chooseDirectorShot,
    phaseDirector: phaseDirector
  }
})()
