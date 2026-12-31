// 模式内限帧节拍器（波纹 / 米偌共用）。
// 放在模式 tick 内而不是 bridge 主循环：模式实例同时被主循环、样式窗口预览舞台和场景表面三处驱动，
// 只有在实例内部节流才能让三处口径一致，且跳过帧时实例仍能保存最新快照、未出首帧前不节流。
(function () {
  'use strict'

  // 提前量：vsync 时间戳自身有零点几毫秒抖动，恰好落在节拍边界前的帧不能被推迟到下一个 vsync
  var EARLY_TOLERANCE_MS = 1

  function nowMs() {
    return (window.performance && window.performance.now) ? window.performance.now() : Date.now()
  }

  function create() {
    var slotAt = 0        // 当前节拍基准（0 表示尚未建立）
    var renderedAt = 0    // 上次实际渲染的真实时刻
    var api = {
      // 距上次实际渲染的真实秒数；首帧或 reset 后为 null（调用方按自己的默认 dt 处理）
      elapsedSec: null,
      reset: function () {
        slotAt = 0
        renderedAt = 0
        api.elapsedSec = null
      },
      // 本帧是否渲染。force 为真时无条件渲染并重新对齐节拍（首帧、脏帧）。
      // 节拍基准按整周期累加而不是直接取当前时刻：刷新率不是目标帧率整数倍时，
      // 余数留到下一拍，长期平均帧率才等于标称值（144Hz 限 60 不会掉到 48）。
      shouldRender: function (fps, force) {
        var now = nowMs()
        var interval = 1000 / fps
        if (slotAt > 0 && !force) {
          var sinceSlot = now - slotAt
          if (sinceSlot < interval - EARLY_TOLERANCE_MS) return false
          // 落后不足两拍按整周期推进；掉帧、暂停或刷新率低于目标帧率时直接对齐当前时刻，不追帧
          slotAt = sinceSlot < interval * 2 ? slotAt + interval : now
        } else {
          slotAt = now
        }
        api.elapsedSec = renderedAt > 0 ? (now - renderedAt) / 1000 : null
        renderedAt = now
        return true
      }
    }
    return api
  }

  window.FoliaFrameLimiter = { create: create }
})()
