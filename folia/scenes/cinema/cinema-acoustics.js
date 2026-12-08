// 影厅声学：移植自 folia-major cinema/cinemaAcoustics.ts。
// 声音听到的影厅，和画面用同一套尺寸（cinema-layout.js），两个房间不会各自漂移
// （scene-engine-design.md 4.5）。移植自被测量与试听过的原型（proto/scene-sound phonon.cjs
// buildHall）：房间外壳、幕墙与台口、舞台、阶梯踏面、座位区块，以及画面上凸出外壳的东西
// （侧面包厢、壁柱、天花梁）。约 0.3 m 以下的东西（栏杆、灯具、壁灯）略去：它们比携带大部分
// 混响的波长还短。材质 id 是 services/sceneSound/acousticMaterials.ts 里的。单位米，Y 朝上。
(function () {
  'use strict'

  /**
   * THX 要求侧墙与后墙用厚吸声体，对天花只字未提；吸声天花让这座厅约 0.3 s，刷漆的天花约 0.55 s
   * （原型）。原型是按前者听的。
   */
  var CEILING = 'ceiling-absorber'

  /** 影厅的一块静态网格；三角形朝向声音所在的那一侧。 */
  function cinemaAcousticWorld() {
    var Layout = window.FoliaCinemaLayout
    var BAYS = Layout.BAYS
    var BLOCKS = Layout.BLOCKS
    var BOXES = Layout.BOXES
    var HALL = Layout.HALL
    var PROSCENIUM = Layout.PROSCENIUM
    var ROWS = Layout.ROWS
    var SCREEN = Layout.SCREEN
    var STAGE = Layout.STAGE
    var bayZ = Layout.bayZ
    var boxOut = Layout.boxOut
    var rowFloor = Layout.rowFloor

    var materials = []
    var positions = []
    var indices = []
    var triangleMaterials = []
    // P = [number, number, number]：三角形的一个顶点（米）。
    function quad(a, b, c, d, material) {
      var base = positions.length / 3
      positions.push(...a, ...b, ...c, ...d)
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
      var m = materials.indexOf(material)
      if (m < 0) m = materials.push(material) - 1
      triangleMaterials.push(m, m)
    }
    function box(x0, x1, y0, y1, z0, z1, material) { // 朝外的面
      quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], material) // 顶
      quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], material) // +z
      quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], material) // -z
      quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], material) // +x
      quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], material) // -x
      quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], material) // 底
    }
    var W = HALL.halfWidth
    var H = HALL.ceiling
    var B = HALL.back
    quad([-W, 0, 0], [-W, 0, B], [W, 0, B], [W, 0, 0], 'carpet') // 地面，朝 +y
    quad([-W, H, 0], [W, H, 0], [W, H, B], [-W, H, B], CEILING) // 天花，朝 -y
    quad([-W, 0, 0], [-W, H, 0], [-W, H, B], [-W, 0, B], 'wall-absorber') // 左墙，朝 +x
    quad([W, 0, B], [W, H, B], [W, H, 0], [W, 0, 0], 'wall-absorber') // 右墙，朝 -x
    quad([W, 0, B], [-W, 0, B], [-W, H, B], [W, H, B], 'wall-absorber') // 后墙，朝 -z
    // 台口以内的幕墙（z = 0，朝 +z）：屏幕，周围是遮幅与幕布。台口墙立在它前面 PROSCENIUM.z 处，
    // 两者之间是开口的侧壁。
    var sx = SCREEN.width / 2
    var sy0 = SCREEN.centerY - SCREEN.height / 2
    var sy1 = SCREEN.centerY + SCREEN.height / 2
    var px = PROSCENIUM.halfWidth
    var pt = PROSCENIUM.top
    var pz = PROSCENIUM.z
    var xs = [-W, -px, -sx, sx, px, W]
    var ys = [0, sy0, sy1, pt, H]
    for (var i = 0; i < xs.length - 1; i += 1) {
      for (var j = 0; j < ys.length - 1; j += 1) {
        var cx = (xs[i] + xs[i + 1]) / 2
        var cy = (ys[j] + ys[j + 1]) / 2
        var inside = Math.abs(cx) < px && cy < pt
        var material = Math.abs(cx) < sx && cy > sy0 && cy < sy1 ? 'perforated-screen' : inside ? 'velvet-heavy' : 'wall-absorber'
        var z = inside ? 0 : pz
        quad([xs[i], ys[j], z], [xs[i + 1], ys[j], z], [xs[i + 1], ys[j + 1], z], [xs[i], ys[j + 1], z], material)
      }
    }
    quad([-px, 0, pz], [-px, 0, 0], [-px, pt, 0], [-px, pt, pz], 'wall-absorber') // 开口侧壁，左，朝 +x
    quad([px, 0, 0], [px, 0, pz], [px, pt, pz], [px, pt, 0], 'wall-absorber') // 开口侧壁，右，朝 -x
    quad([-px, pt, 0], [px, pt, 0], [px, pt, pz], [-px, pt, pz], 'wall-absorber') // 开口侧壁，顶，朝 -y
    // 台口两侧带凹槽的壁柱，以及侧墙每一处柱距的一根（凸出 0.3 m，宽 0.56 m）。
    for (var side of [-1, 1]) {
      var sortedX = [side * PROSCENIUM.pilasterInner, side * PROSCENIUM.pilasterOuter].sort(function (p, q) { return p - q })
      var a = sortedX[0]
      var b = sortedX[1]
      box(a, b, 0, pt + 0.4, pz, pz + 0.34, 'wall-absorber')
      for (var bay = 1; bay < BAYS.count; bay += 1) {
        var bayZAt = bayZ(bay)
        var spanX = side > 0 ? [W - 0.3, W] : [-W, -W + 0.3]
        box(spanX[0], spanX[1], 0, H, bayZAt - 0.28, bayZAt + 0.28, 'wall-absorber')
      }
    }
    // 天花梁，每一处柱距一根，纵深 0.62 m、横跨大厅宽 0.6 m，做法同天花。
    for (var bay = 0; bay < BAYS.count; bay += 1) {
      var zBeam = bayZ(bay)
      box(-W, W, H - 0.62, H, zBeam - 0.3, zBeam + 0.3, CEILING)
    }
    // 包厢：木制弧形前板从每侧墙面凸出，从它的脚（包厢地板下 0.3 m）到扶手，下面是木质底板，
    // 里面是铺地毯的地板；扶手以上向大厅敞开。
    var bz0 = BOXES.z0
    var bz1 = BOXES.z1
    var floorY = BOXES.floorY
    var railY = BOXES.railY
    var foot = floorY - 0.3
    var top = railY + 0.07
    var segments = 12
    for (var side of [-1, 1]) {
      var at = function (t) { return [side * (W - boxOut(t)), bz0 + (bz1 - bz0) * t] }
      var wall = side * W
      for (var k = 0; k < segments; k += 1) {
        var start = at(k / segments)
        var end = at((k + 1) / segments)
        var xa = start[0]
        var za = start[1]
        var xb = end[0]
        var zb = end[1]
        if (side < 0) {
          quad([xa, foot, za], [xa, top, za], [xb, top, zb], [xb, foot, zb], 'wood') // 前板，朝向大厅
          quad([xa, foot, za], [xb, foot, zb], [wall, foot, zb], [wall, foot, za], 'wood') // 底板，朝下
          quad([xa, floorY, za], [wall, floorY, za], [wall, floorY, zb], [xb, floorY, zb], 'carpet') // 地板，朝上
        } else {
          quad([xa, foot, za], [xb, foot, zb], [xb, top, zb], [xa, top, za], 'wood')
          quad([xa, foot, za], [wall, foot, za], [wall, foot, zb], [xb, foot, zb], 'wood')
          quad([xa, floorY, za], [xb, floorY, zb], [wall, floorY, zb], [wall, floorY, za], 'carpet')
        }
      }
      // 前板的两端，从墙面伸到它起止的位置。
      for (var endSpec of [[0, bz0, -1], [1, bz1, 1]]) {
        var t = endSpec[0]
        var zEnd = endSpec[1]
        var facing = endSpec[2]
        var endX = at(t)[0]
        var edge = (side > 0) === (facing > 0) ? [endX, wall] : [wall, endX]
        quad([edge[0], foot, zEnd], [edge[1], foot, zEnd], [edge[1], top, zEnd], [edge[0], top, zEnd], 'wood')
      }
    }
    box(-px, px, 0, STAGE.height, 0, STAGE.front, 'wood')
    // 阶梯踏面：横贯大厅的直线（地板上忽略排座的 40 m 弧线），每个抬高的排一个盒子。
    var backZ = function (row) { return ROWS.first + row * ROWS.pitch }
    for (var row = 0; row < ROWS.count; row += 1) {
      var h = rowFloor(row)
      if (h <= 0) continue
      var z1 = row === ROWS.count - 1 ? B : backZ(row) - ROWS.treadFront + ROWS.pitch
      box(-W, W, 0, h, backZ(row) - ROWS.treadFront, z1, 'carpet')
    }
    // 座位区块：每个区块、每一排一块厚板，深度同该排踏面，高度到座椅靠背，于是排与排相接、
    // 座椅材质铺在观众平面上。公布的座椅吸声按每 m2 座位地面计（Beranek 的方法）；
    // 排与排之间留空隙的盒子会把它重复计算好几次。
    var sideEdge = BLOCKS.aisleOuter + BLOCKS.sideSeats * BLOCKS.seatPitch
    var blocks = [[-BLOCKS.aisleInner, BLOCKS.aisleInner], [-sideEdge, -BLOCKS.aisleOuter], [BLOCKS.aisleOuter, sideEdge]]
    for (var row = 0; row < ROWS.count; row += 1) {
      var h = rowFloor(row)
      var z0 = backZ(row) - ROWS.treadFront
      var z1 = row === ROWS.count - 1 ? B : z0 + ROWS.pitch
      for (var block of blocks) {
        box(block[0], block[1], h, h + 1.0, z0, z1, 'seat-upholstered')
      }
    }
    return {
      meshes: [{
        id: 'hall',
        positions: Float32Array.from(positions),
        indices: Uint32Array.from(indices),
        triangleMaterials: Uint16Array.from(triangleMaterials),
        materials: materials
      }]
    }
  }

  /**
   * 两台幕布扬声器，如声音所听到的（原型 SPEAKERS）：正好在画面边缘以内（距中心 0.45 个宽度），
   * 在画面三分之二高度处，并在幕前 0.3 m——Steam Audio 的反射不会穿过表面，挡在幕后的扬声器
   * 会一点反射都收不到。
   */
  function cinemaSpeakers() {
    var SCREEN = window.FoliaCinemaLayout.SCREEN
    return {
      L: [-0.45 * SCREEN.width, SCREEN.centerY - SCREEN.height / 2 + (2 / 3) * SCREEN.height, 0.3],
      R: [0.45 * SCREEN.width, SCREEN.centerY - SCREEN.height / 2 + (2 / 3) * SCREEN.height, 0.3]
    }
  }

  // registry 的文件顺序保证 layout 先加载，所以模块初始化时就能算出来；之后按常量用。
  var CINEMA_SPEAKERS = cinemaSpeakers()

  window.FoliaCinemaAcoustics = {
    cinemaAcousticWorld: cinemaAcousticWorld,
    CINEMA_SPEAKERS: CINEMA_SPEAKERS
  }
})()
