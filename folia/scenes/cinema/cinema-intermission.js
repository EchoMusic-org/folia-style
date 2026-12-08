// 幕间：移植自 folia-major cinema/cinemaIntermission.ts。
// 暂停即幕间（claude-notes/cinema-scene-ideas.md 第二部分的 2）：音乐停下几秒后放映机遮光板关上，
// 然后两侧大幕从两边合拢，接着厅灯升到约一半。继续播放时厅灯在约一秒内暗下，幕布在音乐已经响起时
// 打开。短暂的暂停什么也不做，所以快速暂停再播放不会闪一下。只有数值，没有 three.js：
// cinema-scene.js 每帧读取状态。
//
// 幕布像在真实轨道上一样运动：电机驱动顶部的滑车（先加速到速度，再减速停住），
// 下摆像钟摆一样挂在它下面，所以滑车行进时下摆被拖在后面，停下后还会摆动一会儿，慢慢停稳。
(function () {
  'use strict'

  /**
   * 幕布姿态 CurtainPose { top, bottom }：领先边合到了多少，0 打开（贴在自己的束带上）、
   * 1 合上（到中线），分别给顶部滑车（top）与下摆（bottom）。
   *
   * 幕间状态 IntermissionState：
   *   shutter      放映机遮光板，1 打开（画面映在幕上）到 0 关上。
   *   lights       厅灯，0 全暗到 1 全亮；幕间把它升到一半。
   *   left / right 左右两幅幕布的姿态。
   */

  /** 暂停多少秒后遮光板关上；比这短的暂停不改变任何东西。 */
  var SHUTTER_AFTER = 3
  /** 暂停多少秒后大幕开始合拢：那时遮光板已经关上。 */
  var CURTAINS_AFTER = 3.8
  /** 大幕合到这个程度后厅灯升起。 */
  var LIGHTS_AT_CLOSURE = 0.85
  var INTERMISSION_LIGHTS = 0.5

  var SHUTTER_CLOSE_SECONDS = 0.7
  var SHUTTER_OPEN_SECONDS = 0.25
  /** 厅灯：慢慢升（约 3 秒），约一秒内暗下。 */
  var LIGHTS_UP_RATE = 0.9
  var LIGHTS_DOWN_RATE = 4.5

  /** 滑车：最高速度（每秒合拢量；全程约 7 m，约 6 秒走完）、减速停下的力度、加速到最高速的快慢。 */
  var CARRIAGE_SPEED = 0.17
  var CARRIAGE_GAIN = 0.8
  var CARRIAGE_ACCEL = 2.5
  /** 滑车下方的下摆像钟摆：6 m 垂下的厚重天鹅绒，阻尼很轻。两侧略有不同，像两幅真实的幕布。 */
  var HEM_OMEGA = [1.6, 1.72]
  var HEM_DAMPING = 0.12
  var SUBSTEP = 1 / 120

  function ease(current, target, rate, dt) {
    return current + (target - current) * (1 - Math.exp(-rate * dt))
  }
  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value))
  }

  /**
   * 幕间状态机 { step }；step 返回当前（原地更新的）状态。
   */
  function createIntermission() {
    var pausedFor = 0
    var lit = false
    var first = true
    var carriage = 0
    var carriageSpeed = 0
    var hems = HEM_OMEGA.map(function (omega) { return { omega: omega, at: 0, speed: 0 } })
    var state = { shutter: 1, lights: 0, left: { top: 0, bottom: 0 }, right: { top: 0, bottom: 0 } }

    /**
     * 把幕间推进一帧。playing：音乐在放；lightsUp：手动开厅灯；still（app 的静止模式）：
     * 不演过渡，一切直接到位。onPause false（用户的设置）：暂停不算幕间，画面留着、幕布保持打开
     * （已经合上的会打开）。
     */
    function step(dt, playing, lightsUp, still, onPause) {
      if (still === undefined) still = false
      if (onPause === undefined) onPause = true
      if (still) {
        pausedFor = 0
        lit = false
        carriage = 0
        carriageSpeed = 0
        hems.forEach(function (hem) {
          hem.at = 0
          hem.speed = 0
        })
        state.shutter = 1
        state.lights = lightsUp ? 1 : 0
      } else {
        pausedFor = playing || !onPause ? 0 : pausedFor + dt
        state.shutter = pausedFor > SHUTTER_AFTER
          ? Math.max(0, state.shutter - dt / SHUTTER_CLOSE_SECONDS)
          : Math.min(1, state.shutter + dt / SHUTTER_OPEN_SECONDS)
        var target = pausedFor > CURTAINS_AFTER ? 1 : 0
        var count = Math.max(1, Math.ceil(dt / SUBSTEP))
        var h = dt / count
        for (var index = 0; index < count; index += 1) {
          var wanted = clamp(CARRIAGE_GAIN * (target - carriage), -CARRIAGE_SPEED, CARRIAGE_SPEED)
          carriageSpeed += (wanted - carriageSpeed) * (1 - Math.exp(-CARRIAGE_ACCEL * h))
          carriage += carriageSpeed * h
          hems.forEach(function (hem) {
            hem.speed += (hem.omega * hem.omega * (carriage - hem.at) - 2 * HEM_DAMPING * hem.omega * hem.speed) * h
            hem.at += hem.speed * h
          })
        }
        // 大幕快合上时厅灯升起，并一直亮到播放。
        lit = !playing && (lit || carriage > LIGHTS_AT_CLOSURE)
        var lightsTarget = Math.max(lightsUp ? 1 : 0, lit ? INTERMISSION_LIGHTS : 0)
        state.lights = first ? lightsTarget : ease(state.lights, lightsTarget, lightsTarget > state.lights ? LIGHTS_UP_RATE : LIGHTS_DOWN_RATE, dt)
      }
      first = false
      state.left.top = carriage
      state.left.bottom = hems[0].at
      state.right.top = carriage
      state.right.bottom = hems[1].at
      return state
    }

    return { step: step }
  }

  window.FoliaCinemaIntermission = {
    SHUTTER_AFTER: SHUTTER_AFTER,
    CURTAINS_AFTER: CURTAINS_AFTER,
    createIntermission: createIntermission
  }
})()
