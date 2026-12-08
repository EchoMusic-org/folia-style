// 影厅尺寸：移植自 folia-major cinema/cinemaLayout.ts。
// 影厅的尺寸（米），几何（cinema-geometry.js）与着色器（cinema-shaders.js 读取 LAYOUT_GLSL）共用，
// 灯光与被它照亮的东西不会各自漂移。屏幕立在 z = 0 平面、朝向 +z；观众坐在 +z 一侧，y 朝上。
(function () {
  'use strict'

  var HALL = {
    halfWidth: 9.5,
    ceiling: 10.6,
    back: 30
  }

  /**
   * 1.85 : 1 的平幕，大到台口在幕布仍拉开在两侧时允许的极限：
   * 14 m 宽从最后一排（19.3 m 外）看约占 40 度视野，是 THX 对高级影厅的要求（至少 36 度），
   * 远高于 SMPTE EG 18 的 30 度。幕脚正好立在舞台上方。
   */
  var SCREEN = {
    width: 14,
    height: 7.57,
    centerY: 4.885
  }

  /** 开口的金色边框比 halfWidth 再向外 0.5 m；两侧各立一根带凹槽的壁柱。 */
  var PROSCENIUM = {
    z: 0.4,
    halfWidth: 8.2,
    top: 9.7,
    pilasterInner: 8.8,
    pilasterOuter: 9.3
  }

  var STAGE = {
    front: 2.0,
    height: 0.95
  }

  /** 阶梯式排座：以屏幕前一个焦点为圆心的弧线上弯曲，向后方逐排升高。 */
  var ROWS = {
    first: 5.6,
    pitch: 1.05,
    count: 14,
    flatRows: 3,
    rise: 0.32,
    arcRadius: 40,
    /** 一排的踏面前缘在它座椅靠背前多远开始。 */
    treadFront: 0.62
  }

  /** 厅内的座位分块：|x| 在中央区块内，然后一条过道，再是两侧区块。 */
  var BLOCKS = {
    seatPitch: 0.56,
    centerSeats: 7,
    aisleInner: 3.92,
    aisleOuter: 5.08,
    sideSeats: 6
  }

  /** 侧墙的柱距（bay）；每一处立一根带壁灯的壁柱和一根天花梁。 */
  var BAYS = {
    first: 2.6,
    pitch: 3.4,
    count: 8,
    sconceY: 4.6
  }

  var EXIT_DOOR = {
    z: 3.4,
    width: 1.3,
    height: 2.4,
    signY: 2.78
  }

  /**
   * 侧墙高处、台口与第一根壁柱之间的包厢：向厅内凸出的弧形前板、顶上一道天鹅绒扶手、
   * 扶手上两盏小灯。
   */
  var BOXES = {
    z0: 1.15,
    z1: 5.35,
    /** 包厢的地板；前板的脚略垂到它下方。 */
    floorY: 4.1,
    railY: 5.15,
    /** 前板凸出墙面多少：两端，以及中部最多。 */
    endOut: 0.35,
    bowOut: 0.75,
    lampY: 5.42,
    /** 两盏灯在前板上的位置，按它长度的比例。 */
    lampAt: [0.26, 0.74]
  }

  /** 前板在 t（0..1 沿它）处凸出墙面多少。 */
  function boxOut(t) {
    return BOXES.endOut + BOXES.bowOut * Math.sin(Math.PI * t)
  }
  function boxLampZ(index) {
    return BOXES.z0 + (BOXES.z1 - BOXES.z0) * BOXES.lampAt[index]
  }
  function boxLampX() {
    return HALL.halfWidth - boxOut(BOXES.lampAt[0]) + 0.08
  }

  /** 放映机镜头在观众后方的放映间里：在后墙之外，所以光束是从墙里射出来的。 */
  var PROJECTOR = {
    y: 8.9,
    z: HALL.back + 1
  }

  var STAGE_LIGHTS = {
    footY: 1.02,
    footZ: 1.92,
    footHalfWidth: PROSCENIUM.halfWidth - 0.7
  }

  function rowRadius(row) {
    return ROWS.arcRadius + row * ROWS.pitch
  }
  var focusZ = ROWS.first - ROWS.arcRadius

  /** 一排座椅靠背在横向位置 x 处的 z（两侧的排朝屏幕弯曲）。 */
  function rowZ(row, x) {
    var radius = rowRadius(row)
    return focusZ + Math.sqrt(radius * radius - x * x)
  }

  /** x 处的座位朝厅中轴转多少，绕 y 的弧度。 */
  function rowYaw(row, x) {
    return Math.asin(x / rowRadius(row))
  }

  /** 一排踏面的地面高度。 */
  function rowFloor(row) {
    return Math.max(0, row - ROWS.flatRows + 1) * ROWS.rise
  }

  /** 一排里各座位从左到右的横向位置。 */
  function seatXs() {
    var xs = []
    var half = BLOCKS.seatPitch / 2
    for (var index = 0; index < BLOCKS.centerSeats; index += 1) {
      var x = half + index * BLOCKS.seatPitch
      xs.push(-x, x)
    }
    for (var index = 0; index < BLOCKS.sideSeats; index += 1) {
      var x = BLOCKS.aisleOuter + half + index * BLOCKS.seatPitch
      xs.push(-x, x)
    }
    return xs.sort(function (left, right) { return left - right })
  }

  function bayZ(index) {
    return BAYS.first + index * BAYS.pitch
  }

  function f(value) {
    return value.toFixed(4)
  }

  /** 与几何相同的尺寸，作为 GLSL 常量供着色器使用。 */
  var LAYOUT_GLSL = `
const float HALL_HALF_WIDTH = ${f(HALL.halfWidth)};
const float HALL_CEILING = ${f(HALL.ceiling)};
const float SCREEN_W = ${f(SCREEN.width)};
const float SCREEN_H = ${f(SCREEN.height)};
const float SCREEN_CY = ${f(SCREEN.centerY)};
const float PROSC_Z = ${f(PROSCENIUM.z)};
const float PROSC_HALF_WIDTH = ${f(PROSCENIUM.halfWidth)};
const float PILASTER_X = ${f((PROSCENIUM.pilasterInner + PROSCENIUM.pilasterOuter) / 2)};
const float ROW_FIRST = ${f(ROWS.first)};
const float ROW_PITCH = ${f(ROWS.pitch)};
const float ROW_COUNT = ${f(ROWS.count)};
const float ROW_FLAT = ${f(ROWS.flatRows)};
const float ROW_RISE = ${f(ROWS.rise)};
const float ROW_RADIUS = ${f(ROWS.arcRadius)};
const float ROW_TREAD_FRONT = ${f(ROWS.treadFront)};
const float AISLE_INNER = ${f(BLOCKS.aisleInner)};
const float AISLE_OUTER = ${f(BLOCKS.aisleOuter)};
const float SIDE_EDGE = ${f(BLOCKS.aisleOuter + BLOCKS.sideSeats * BLOCKS.seatPitch)};
const float BAY_FIRST = ${f(BAYS.first)};
const float BAY_PITCH = ${f(BAYS.pitch)};
const float BAY_COUNT = ${f(BAYS.count)};
const float SCONCE_Y = ${f(BAYS.sconceY)};
const float EXIT_Z = ${f(EXIT_DOOR.z)};
const float EXIT_SIGN_Y = ${f(EXIT_DOOR.signY)};
const float FOOT_Y = ${f(STAGE_LIGHTS.footY)};
const float FOOT_Z = ${f(STAGE_LIGHTS.footZ)};
const float FOOT_HALF_WIDTH = ${f(STAGE_LIGHTS.footHalfWidth)};
const float PROJ_Y = ${f(PROJECTOR.y)};
const float PROJ_Z = ${f(PROJECTOR.z)};
const float BOX_LAMP_X = ${f(boxLampX())};
const float BOX_LAMP_Y = ${f(BOXES.lampY)};
const float BOX_LAMP_Z0 = ${f(boxLampZ(0))};
const float BOX_LAMP_Z1 = ${f(boxLampZ(1))};
`

  /** 包厢灯的位置，先左包厢后右包厢。 */
  function boxLampPositions() {
    return [-1, 1].flatMap(function (side) {
      return [0, 1].map(function (index) {
        return [side * boxLampX(), BOXES.lampY, boxLampZ(index)]
      })
    })
  }

  window.FoliaCinemaLayout = {
    HALL: HALL,
    SCREEN: SCREEN,
    PROSCENIUM: PROSCENIUM,
    STAGE: STAGE,
    ROWS: ROWS,
    BLOCKS: BLOCKS,
    BAYS: BAYS,
    EXIT_DOOR: EXIT_DOOR,
    BOXES: BOXES,
    boxOut: boxOut,
    PROJECTOR: PROJECTOR,
    STAGE_LIGHTS: STAGE_LIGHTS,
    rowZ: rowZ,
    rowYaw: rowYaw,
    rowFloor: rowFloor,
    seatXs: seatXs,
    bayZ: bayZ,
    LAYOUT_GLSL: LAYOUT_GLSL,
    boxLampPositions: boxLampPositions
  }
})()
