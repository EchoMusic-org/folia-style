// 影厅锚点：移植自 folia-major cinema/cinemaAnchors.ts。
// 影厅的锚点，和它的几何用同一套尺寸（cinema-layout.js）：屏幕、每个座位（被占的标记出来，
// 首选座在后三分之二的中部）、两台幕布扬声器（影厅的声音从这里计算，cinema-acoustics.js）、
// 放映机和歌词位置。这里没有 three.js：座位图也读这些。
(function () {
  'use strict'

  // layout 先加载，顶层只做一次常量计算。
  var Layout = window.FoliaCinemaLayout
  var SCREEN = Layout.SCREEN

  /** 屏幕的画面区域，在屏幕网格所在的平面内：左上、右上、右下、左下。 */
  var SURFACE_Z = 0.02
  var SCREEN_CORNERS = [
    [-SCREEN.width / 2, SCREEN.centerY + SCREEN.height / 2, SURFACE_Z],
    [SCREEN.width / 2, SCREEN.centerY + SCREEN.height / 2, SURFACE_Z],
    [SCREEN.width / 2, SCREEN.centerY - SCREEN.height / 2, SURFACE_Z],
    [-SCREEN.width / 2, SCREEN.centerY - SCREEN.height / 2, SURFACE_Z]
  ]

  /** 首选座位所在的排：大约后三分之二处（影厅校准的位置）。 */
  var PREFERRED_ROW = Math.round((Layout.ROWS.count - 1) * (2 / 3))

  /** 每个座位，从前往后排、从左到右；id 为 `R<排>-<号>`。返回 viewpoint 锚点数组。 */
  function cinemaSeats() {
    var Layout = window.FoliaCinemaLayout
    var ROWS = Layout.ROWS
    var rowFloor = Layout.rowFloor
    var rowZ = Layout.rowZ
    var seatXs = Layout.seatXs
    var isSeatTaken = window.FoliaCinemaGeometry.isSeatTaken
    var xs = seatXs()
    var seats = []
    for (var row = 0; row < ROWS.count; row += 1) {
      xs.forEach(function (x, index) {
        var eye = [x, rowFloor(row) + 1.15, rowZ(row, x) - 0.3]
        seats.push({
          kind: 'viewpoint',
          id: `R${row + 1}-${index + 1}`,
          ear: eye,
          eye: eye,
          lookAt: [0, SCREEN.centerY - 0.2, 0],
          row: String(row + 1),
          number: index + 1,
          occupied: isSeatTaken(row, x)
        })
      })
    }
    // 该排里离中轴最近的空座。
    var preferred = seats
      .filter(function (seat) { return seat.row === String(PREFERRED_ROW + 1) && !seat.occupied })
      .sort(function (left, right) { return Math.abs(left.eye[0]) - Math.abs(right.eye[0]) })[0]
    if (preferred) preferred.preferred = true
    return seats
  }

  function publishCinemaAnchors(anchors) {
    var Layout = window.FoliaCinemaLayout
    var CINEMA_SPEAKERS = window.FoliaCinemaAcoustics.CINEMA_SPEAKERS
    anchors.add({ kind: 'surface', id: 'screen', corners: SCREEN_CORNERS })
    cinemaSeats().forEach(function (seat) { anchors.add(seat) })
    anchors.add({ kind: 'speaker', id: 'L', position: CINEMA_SPEAKERS.L })
    anchors.add({ kind: 'speaker', id: 'R', position: CINEMA_SPEAKERS.R })
    anchors.add({ kind: 'emitter', id: 'projector', position: [0, Layout.PROJECTOR.y, Layout.PROJECTOR.z] })
    anchors.add({ kind: 'lyricPlace', id: 'screen', surface: 'screen', rect: { x: 1 / 6, y: 1 / 6, width: 2 / 3, height: 2 / 3 } })
  }

  window.FoliaCinemaAnchors = {
    SCREEN_CORNERS: SCREEN_CORNERS,
    cinemaSeats: cinemaSeats,
    publishCinemaAnchors: publishCinemaAnchors
  }
})()
