// 影厅机位：移植自 folia-major cinema/cinemaCamera.ts。
// 影厅里的视野宽度：摄像机留在用户的座位上（kit viewpointRig）；只有拖动才会转头。
(function () {
  'use strict'

  var THREE = window.THREE

  /** 坐姿视野：横向约 70 度，屏幕和周围一部分影厅。 */
  var SEAT_HALF_TAN = 0.7

  /** 为给定的横向半宽（正切）设置纵向视野，为高窗口封顶。 */
  function fitView(camera, halfTan) {
    var fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.min(halfTan / camera.aspect, 0.78)))
    if (Math.abs(fov - camera.fov) > 1e-4) {
      camera.fov = fov
      camera.updateProjectionMatrix()
    }
  }

  window.FoliaCinemaCamera = {
    SEAT_HALF_TAN: SEAT_HALF_TAN,
    fitView: fitView
  }
})()
