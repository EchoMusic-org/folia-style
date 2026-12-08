// 影厅几何：移植自 folia-major src/components/scenes/cinema/cinemaGeometry.ts。
// 把影厅建成供同一个着色器（cinema-shaders.js 的 ROOM_*）使用的两组网格：整个房间合成一个
// 几何体；座椅只建一个几何体，按座位各画一次（instancing）。每个顶点带着它所属的材质
// （aMatShade.x，即下面的 M_* 编号）和一张为褶皱与角落烘焙好的明暗（aMatShade.y）。
(function () {
  'use strict'

  var THREE = window.THREE

  /** 材质编号；room 着色器按这些编号选反照率、花纹与光照（MATERIAL_GLSL）。 */
  var MAT = {
    CARPET: 0,
    WALL: 1,
    PILASTER: 2,
    PILASTER_FACE: 3,
    CEILING: 4,
    BEAM: 5,
    COVE: 6,
    PROSC_WALL: 7,
    GOLD: 8,
    MASKING: 9,
    CURTAIN: 10,
    FRINGE: 11,
    STAGE_FRONT: 12,
    STAGE_TOP: 13,
    SEAT_FABRIC: 14,
    SEAT_SHELL: 15,
    SEAT_ARM: 16,
    DOOR: 17,
    EXIT_SIGN: 18,
    EXIT_HOUSING: 19,
    SCONCE_GLASS: 20,
    BRASS: 21,
    AUDIENCE: 22,
    BOX_FRONT: 23,
    BOX_LAMP: 24
  }

  // 供着色器用的同编号常量（cinema-shaders.js 加载时在顶层读它拼进片元着色器）。
  // 顺序必须与 MAT 的书写顺序一致：GLSL 里的 const int M_XXX = n 依赖它。
  var MATERIAL_GLSL = Object.entries(MAT)
    .map(function (entry) { return `const int M_${entry[0]} = ${entry[1]};` })
    .join('\n')

  // 上游把布局常量写在模块顶层 import；移植版在每次构建入口（readLayout）从 window.FoliaCinemaLayout
  // 取一次，放进模块作用域的同名变量，函数体因此能与上游保持逐字对应。数值与语义完全一致。
  var HALL = null
  var SCREEN = null
  var PROSCENIUM = null
  var STAGE = null
  var ROWS = null
  var BLOCKS = null
  var BAYS = null
  var EXIT_DOOR = null
  var BOXES = null
  var STAGE_LIGHTS = null
  var bayZ = null
  var boxLampPositions = null
  var boxOut = null
  var rowFloor = null
  var rowYaw = null
  var rowZ = null
  var seatXs = null
  var W = 0
  var PW = 0
  var CEIL = 0
  var CURTAIN_INNER = 0
  var VALANCE_HEM = 0
  var CURTAIN_OUTER = 0

  /** 把布局常量取进模块作用域；各公开构建函数入口先调一次。 */
  function readLayout() {
    var Layout = window.FoliaCinemaLayout
    HALL = Layout.HALL
    SCREEN = Layout.SCREEN
    PROSCENIUM = Layout.PROSCENIUM
    STAGE = Layout.STAGE
    ROWS = Layout.ROWS
    BLOCKS = Layout.BLOCKS
    BAYS = Layout.BAYS
    EXIT_DOOR = Layout.EXIT_DOOR
    BOXES = Layout.BOXES
    STAGE_LIGHTS = Layout.STAGE_LIGHTS
    bayZ = Layout.bayZ
    boxLampPositions = Layout.boxLampPositions
    boxOut = Layout.boxOut
    rowFloor = Layout.rowFloor
    rowYaw = Layout.rowYaw
    rowZ = Layout.rowZ
    seatXs = Layout.seatXs
    W = HALL.halfWidth
    PW = PROSCENIUM.halfWidth
    CEIL = HALL.ceiling
    // 边幕内缘（未系起时）落在画面外一点点；檐幔垂花之间的下摆略低于银幕上缘。
    CURTAIN_INNER = SCREEN.width / 2 + 0.12
    VALANCE_HEM = SCREEN.centerY + SCREEN.height / 2 + 0.245
    CURTAIN_OUTER = PW + 0.2
  }

  // 向量小工具。
  var sub = function (a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
  var cross = function (a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ]
  }
  var normalize = function (a) {
    var length = Math.hypot(a[0], a[1], a[2]) || 1
    return [a[0] / length, a[1] / length, a[2] / length]
  }
  var dot = function (a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }

  /** 把四边形、盒子和参数曲面收进一个带索引的几何体。 */
  function MeshBuilder() {
    this.positions = []
    this.normals = []
    this.uvs = []
    this.matShade = []
    this.indices = []
  }

  /** 写入一个顶点，返回它的索引。 */
  MeshBuilder.prototype.vertex = function (p, n, u, v, mat, shade) {
    this.positions.push(p[0], p[1], p[2])
    this.normals.push(n[0], n[1], n[2])
    this.uvs.push(u, v)
    this.matShade.push(mat, shade)
    return this.positions.length / 3 - 1
  }

  /** 一个平面四边形 a→b→c→d，从正面看是逆时针；uv 在它上面铺满 0..1。 */
  MeshBuilder.prototype.quad = function (a, b, c, d, mat, shade) {
    if (shade === undefined) shade = 1
    var n = normalize(cross(sub(b, a), sub(d, a)))
    var first = this.vertex(a, n, 0, 0, mat, shade)
    this.vertex(b, n, 1, 0, mat, shade)
    this.vertex(c, n, 1, 1, mat, shade)
    this.vertex(d, n, 0, 1, mat, shade)
    this.indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
  }

  /**
   * 一个轴对齐盒子：只建列出的面（默认六面全建），指定了面材质的用各自的材质。
   * options: { faces, faceMat, shade }
   */
  MeshBuilder.prototype.box = function (min, max, mat, options) {
    options = options || {}
    var x0 = min[0]
    var y0 = min[1]
    var z0 = min[2]
    var x1 = max[0]
    var y1 = max[1]
    var z1 = max[2]
    var faces = options.faces === undefined || options.faces === null ? ['px', 'nx', 'py', 'ny', 'pz', 'nz'] : options.faces
    var shade = options.shade === undefined || options.shade === null ? 1 : options.shade
    var corners = {
      px: [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]],
      nx: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
      py: [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]],
      ny: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
      pz: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
      nz: [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]]
    }
    var self = this
    faces.forEach(function (face) {
      var c = corners[face]
      var faceMat = options.faceMat ? options.faceMat[face] : undefined
      self.quad(c[0], c[1], c[2], c[3], faceMat === undefined ? mat : faceMat, shade)
    })
  }

  /**
   * 一个曲面 at(u, v)，u、v 都在 0..1，切成 nu × nv 个格子。法线取自曲面自身的导数，
   * 再转向 facing 所指的一侧。shadeAt 为每个顶点烘焙明暗。
   */
  MeshBuilder.prototype.grid = function (nu, nv, at, mat, facing, shadeAt) {
    var eps = 1e-3
    var normalAt = function (u, v) {
      var du = sub(at(Math.min(1, u + eps), v), at(Math.max(0, u - eps), v))
      var dv = sub(at(u, Math.min(1, v + eps)), at(u, Math.max(0, v - eps)))
      return normalize(cross(du, dv))
    }
    var flip = dot(normalAt(0.5, 0.5), facing) < 0
    var first = this.positions.length / 3
    for (var j = 0; j <= nv; j += 1) {
      for (var i = 0; i <= nu; i += 1) {
        var u = i / nu
        var v = j / nv
        var n = normalAt(u, v)
        this.vertex(at(u, v), flip ? [-n[0], -n[1], -n[2]] : n, u, v, mat, shadeAt ? shadeAt(u, v) : 1)
      }
    }
    var row = nu + 1
    for (j = 0; j < nv; j += 1) {
      for (i = 0; i < nu; i += 1) {
        var a = first + j * row + i
        var b = a + 1
        var c = a + row + 1
        var d = a + row
        if (flip) this.indices.push(a, c, b, a, d, c)
        else this.indices.push(a, b, c, a, c, d)
      }
    }
  }

  MeshBuilder.prototype.build = function () {
    var geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2))
    geometry.setAttribute('aMatShade', new THREE.Float32BufferAttribute(this.matShade, 2))
    geometry.setIndex(this.indices)
    geometry.computeBoundingSphere()
    return geometry
  }

  var lerp = function (from, to, t) { return from + (to - from) * t }
  var smooth = function (edge0, edge1, x) {
    var t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)
  }

  /** 丝绒的纵向褶：几条长度互不相关的正弦，让褶子看起来不像印上去的。 */
  var folds = function (s, depth) {
    return depth * (
      0.62 * Math.sin(s * 2 * Math.PI * 7.3 + 1.3)
      + 0.28 * Math.sin(s * 2 * Math.PI * 15.7 + 0.4)
      + 0.1 * Math.sin(s * 2 * Math.PI * 3.1 + 2.2)
    )
  }

  var CURTAIN_TIE_Y = 3.1
  /** 台口墙的后场侧，夹在它与遮罩之间。 */
  var CURTAIN_Z = 0.2
  /** 一幅侧幕横向与纵向的格数：横向要够细，才能表现拉上时布的细褶（整幅宽 31 道）。 */
  var CURTAIN_CELLS = [160, 40]
  /** 拉上时两幅的前缘越过中线这么多；左幕在前，两幅之间因此不漏光。 */
  var CURTAIN_OVERLAP = 0.12

  /**
   * 侧幕挂在 pose 姿态上的一点，以及烘焙好的明暗：u 从前缘（0）到墙（1），v 从下摆（0）到顶部（1）；
   * side 为 -1 是舞台左侧。开帘时它被系带束起；拉上时前缘到达中线，布面直直垂下。
   */
  var curtainPoint = function (side, pose, u, v) {
    var y = lerp(STAGE.height, PROSCENIUM.top + 0.1, v)
    // 前缘在这个高度合上多少：下摆比吊挂点慢，越靠下越慢；到中线为止，正好抵住另一幅。
    var closure = Math.min(1, pose.top - (pose.top - pose.bottom) * Math.pow(1 - v, 1.5))
    var drawn = Math.max(0, closure)
    // 系在系带上时内缘被拉向墙，并在系带上下重新荡开。
    var gather = Math.exp(-Math.pow((y - CURTAIN_TIE_Y) / 1.9, 2)) * (1 - drawn)
    var openInner = CURTAIN_INNER + 0.62 * gather + 0.12 * smooth(CURTAIN_TIE_Y, PROSCENIUM.top, y)
    var x = lerp(lerp(openInner, -CURTAIN_OVERLAP, closure), CURTAIN_OUTER, u)
    // 摊开以后，深褶变成浅波，布上的细褶显出来。
    var depth = (0.07 + 0.07 * gather) * (1 - 0.45 * drawn)
    var fine = 0.05 * drawn
    var wave = folds(u, depth) + fine * Math.sin(u * 2 * Math.PI * 31 + 0.9)
    // 檐幔下布面挂得更平、更靠后，夹在银幕与檐幔之间，两边都不碰。
    // 两幅重叠的地方，左幕的前缘一路都在右幕前缘的前面。
    var under = smooth(8.2, 8.8, y)
    var lip = side < 0 ? 0.1 * drawn * (1 - smooth(0.02, 0.05, u)) * (1 - 0.5 * under) : 0
    var z = lerp(CURTAIN_Z, 0.1, under) + wave * (1 - 0.55 * under) + lip + 0.05 * gather
    return [[side * x, y, z], 0.4 + 0.6 * smooth(-depth - fine, depth + fine, wave)]
  }

  /** 两幅侧幕在银幕中心高度处缝隙宽度的一半：也就是它们让银幕露出多少。 */
  var curtainGap = function (left, right) {
    readLayout()
    var v = (SCREEN.centerY - STAGE.height) / (PROSCENIUM.top + 0.1 - STAGE.height)
    return Math.max(0, (curtainPoint(1, right, 0, v)[0][0] - curtainPoint(-1, left, 0, v)[0][0]) / 2)
  }

  var addSideCurtain = function (builder, side, pose) {
    builder.grid(
      CURTAIN_CELLS[0],
      CURTAIN_CELLS[1],
      function (u, v) { return curtainPoint(side, pose, u, v)[0] },
      MAT.CURTAIN,
      [0, 0, 1],
      function (u, v) { return curtainPoint(side, pose, u, v)[1] }
    )
  }

  /** 墙上的系带：开帘收拢处的一条金色带子。 */
  var addTieBack = function (builder, side) {
    var inner = CURTAIN_INNER + 0.62
    builder.box(
      [side > 0 ? inner - 0.02 : -CURTAIN_OUTER - 0.02, CURTAIN_TIE_Y - 0.06, CURTAIN_Z + 0.05],
      [side > 0 ? CURTAIN_OUTER + 0.02 : -inner + 0.02, CURTAIN_TIE_Y + 0.06, CURTAIN_Z + 0.2],
      MAT.GOLD,
      { faces: ['pz', 'py', 'ny'] }
    )
  }

  /**
   * 两幅侧幕单独成一个几何体，处于敞开状态；set() 让它们挂到新的姿态（幕间休息只在它们
   * 移动时调用）。左幕在前、右幕在后，两边顶点数相同。
   */
  var buildSideCurtains = function () {
    readLayout()
    var open = { top: 0, bottom: 0 }
    var builder = new MeshBuilder()
    addSideCurtain(builder, -1, open)
    addSideCurtain(builder, 1, open)
    var geometry = builder.build()
    var position = geometry.getAttribute('position')
    var uv = geometry.getAttribute('uv')
    var matShade = geometry.getAttribute('aMatShade')
    position.setUsage(THREE.DynamicDrawUsage)
    matShade.setUsage(THREE.DynamicDrawUsage)
    var perSide = position.count / 2
    var set = function (left, right) {
      for (var index = 0; index < position.count; index += 1) {
        var pair = index < perSide
          ? curtainPoint(-1, left, uv.getX(index), uv.getY(index))
          : curtainPoint(1, right, uv.getX(index), uv.getY(index))
        var point = pair[0]
        position.setXYZ(index, point[0], point[1], point[2])
        matShade.setY(index, pair[1])
      }
      position.needsUpdate = true
      matShade.needsUpdate = true
      geometry.computeVertexNormals()
    }
    return { geometry: geometry, set: set }
  }

  /** 台口顶上的檐幔：带褶的垂花幔，下面挂一排金色流苏。 */
  var addValance = function (builder) {
    var half = PW + 0.2
    var swags = 6
    // 在侧幕顶部（curtainPoint）之前，台口墙之后。
    var z0 = 0.26
    var top = PROSCENIUM.top + 0.2
    var hem = function (x) {
      var s = ((x + half) / (2 * half)) * swags
      return VALANCE_HEM - 0.34 * Math.sin(Math.PI * (s - Math.floor(s)))
    }
    var bulge = function (x, v) {
      var s = ((x + half) / (2 * half)) * swags
      return 0.12 * Math.sin(Math.PI * (s - Math.floor(s))) * Math.pow(1 - v, 1.5)
    }
    var at = function (u, v) {
      var x = lerp(-half, half, u)
      var y = lerp(hem(x), top, v)
      return [x, y, z0 + bulge(x, v) + 0.04 * Math.sin(u * 2 * Math.PI * 34)]
    }
    builder.grid(340, 12, at, MAT.CURTAIN, [0, 0, 1], function (u, v) {
      var pleat = 0.5 + 0.5 * Math.sin(u * 2 * Math.PI * 34)
      return (0.55 + 0.45 * pleat) * (0.6 + 0.4 * smooth(0, 0.5, 1 - v)) * (0.75 + 0.25 * v)
    })
    var fringe = function (u, v) {
      var x = lerp(-half, half, u)
      return [x, hem(x) - 0.17 + 0.18 * v, z0 + bulge(x, 0) + 0.02]
    }
    builder.grid(340, 1, fringe, MAT.FRINGE, [0, 0, 1])
  }

  var addFloor = function (builder) {
    // 从舞台到第一排：平的。
    builder.grid(64, 4, function (u, v) {
      var x = lerp(-W, W, u)
      return [x, 0, lerp(STAGE.front, rowZ(0, x) - ROWS.treadFront, v)]
    }, MAT.CARPET, [0, 1, 0])
    // 每排一段弧形的踏面，各配自己的踢面：在座位上转身就能看见它们。
    var lastRow = ROWS.count + 1
    for (var row = 0; row <= lastRow; row += 1) {
      var y = rowFloor(row)
      var below = row > 0 ? rowFloor(row - 1) : 0
      var edge = function (r, x) { return rowZ(r, x) - ROWS.treadFront }
      builder.grid(64, 2, function (u, v) {
        var x = lerp(-W, W, u)
        return [x, y, lerp(edge(row, x), edge(row + 1, x), v)]
      }, MAT.CARPET, [0, 1, 0])
      if (y > below) {
        builder.grid(64, 1, function (u, v) {
          var x = lerp(-W, W, u)
          return [x, lerp(below, y, v), edge(row, x)]
        }, MAT.CARPET, [0, 0, -1], function () { return 0.55 })
      }
    }
    // 最后一排之后，平铺到后墙。
    var top = rowFloor(lastRow)
    builder.grid(64, 2, function (u, v) {
      var x = lerp(-W, W, u)
      return [x, top, lerp(rowZ(lastRow + 1, x) - ROWS.treadFront, HALL.back, v)]
    }, MAT.CARPET, [0, 1, 0])
  }

  var addWalls = function (builder) {
    var back = HALL.back
    var sides = [-1, 1]
    for (var si = 0; si < sides.length; si += 1) {
      var side = sides[si]
      var x = side * W
      builder.box(
        side > 0 ? [x, -1, PROSCENIUM.z] : [x - 0.1, -1, PROSCENIUM.z],
        side > 0 ? [x + 0.1, CEIL, back] : [x, CEIL, back],
        MAT.WALL,
        { faces: [side > 0 ? 'nx' : 'px'] }
      )
      // 沿大厅通长的金色挂镜线。
      var inward = side > 0 ? 'nx' : 'px'
      builder.box(
        side > 0 ? [x - 0.05, 7.3, PROSCENIUM.z] : [x, 7.3, PROSCENIUM.z],
        side > 0 ? [x, 7.4, back] : [x + 0.05, 7.4, back],
        MAT.GOLD,
        { faces: [inward, 'py', 'ny'] }
      )
      for (var bay = 1; bay < BAYS.count; bay += 1) {
        var z = bayZ(bay)
        var face = side > 0 ? W - 0.3 : -W + 0.3
        var faceMat = {}
        faceMat[inward] = MAT.PILASTER_FACE
        builder.box(
          side > 0 ? [face, -1, z - 0.28] : [-W, -1, z - 0.28],
          side > 0 ? [W, CEIL, z + 0.28] : [face, CEIL, z + 0.28],
          MAT.PILASTER,
          { faces: [inward, 'pz', 'nz'], faceMat: faceMat }
        )
        addSconce(builder, side, face, z)
      }
      addExitDoor(builder, side)
    }
  }

  /** 壁柱上的装饰艺术扇形壁灯：黄铜底板上扣一只玻璃半穹顶。 */
  var addSconce = function (builder, side, face, z) {
    var y = BAYS.sconceY
    var out = -side
    builder.box(
      side > 0 ? [face - 0.03, y - 0.34, z - 0.2] : [face, y - 0.34, z - 0.2],
      side > 0 ? [face, y + 0.06, z + 0.2] : [face + 0.03, y + 0.06, z + 0.2],
      MAT.BRASS,
      { faces: [side > 0 ? 'nx' : 'px', 'py', 'ny', 'pz', 'nz'] }
    )
    builder.grid(24, 6, function (u, v) {
      var angle = u * Math.PI
      var radius = 0.05 + 0.27 * v
      var dome = 0.11 * (1 - v * v)
      return [face + out * (0.035 + dome), y - 0.1 + radius * Math.sin(angle), z + radius * Math.cos(angle)]
    }, MAT.SCONCE_GLASS, [out, 0, 0])
  }

  var addExitDoor = function (builder, side) {
    var z = EXIT_DOOR.z
    var half = EXIT_DOOR.width / 2
    var inward = side > 0 ? 'nx' : 'px'
    var wall = side * W
    var at = function (depth) { return wall - side * depth }
    builder.box(
      side > 0 ? [at(0.02), 0, z - half] : [wall, 0, z - half],
      side > 0 ? [wall, EXIT_DOOR.height, z + half] : [at(0.02), EXIT_DOOR.height, z + half],
      MAT.DOOR,
      { faces: [inward] }
    )
    // 门四周的金色门套。
    var frame = function (z0, z1, y0, y1) {
      return builder.box(
        side > 0 ? [at(0.07), y0, z0] : [wall, y0, z0],
        side > 0 ? [wall, y1, z1] : [at(0.07), y1, z1],
        MAT.GOLD,
        { faces: [inward, 'pz', 'nz', 'py'] }
      )
    }
    frame(z - half - 0.12, z - half, 0, EXIT_DOOR.height + 0.12)
    frame(z + half, z + half + 0.12, 0, EXIT_DOOR.height + 0.12)
    frame(z - half - 0.12, z + half + 0.12, EXIT_DOOR.height, EXIT_DOOR.height + 0.12)
    var signY = EXIT_DOOR.signY
    var faceMat = {}
    faceMat[inward] = MAT.EXIT_SIGN
    builder.box(
      side > 0 ? [at(0.16), signY - 0.13, z - 0.3] : [wall, signY - 0.13, z - 0.3],
      side > 0 ? [wall, signY + 0.13, z + 0.3] : [at(0.16), signY + 0.13, z + 0.3],
      MAT.EXIT_HOUSING,
      { faces: [inward, 'py', 'ny', 'pz', 'nz'], faceMat: faceMat }
    )
  }

  var addCeiling = function (builder) {
    builder.box([-W, CEIL, PROSCENIUM.z], [W, CEIL + 0.1, HALL.back], MAT.CEILING, { faces: ['ny'] })
    for (var bay = 0; bay < BAYS.count; bay += 1) {
      var z = bayZ(bay)
      builder.box([-W, CEIL - 0.62, z - 0.3], [W, CEIL, z + 0.3], MAT.BEAM, { faces: ['ny', 'pz', 'nz'] })
      // 梁下沿朝向观众的灯槽。
      builder.box([-W, CEIL - 0.68, z + 0.26], [W, CEIL - 0.6, z + 0.36], MAT.COVE, { faces: ['pz', 'ny'] })
    }
  }

  var addProscenium = function (builder) {
    var z = PROSCENIUM.z
    var top = PROSCENIUM.top
    builder.quad([-W, -1, z], [-PW, -1, z], [-PW, CEIL, z], [-W, CEIL, z], MAT.PROSC_WALL)
    builder.quad([PW, -1, z], [W, -1, z], [W, CEIL, z], [PW, CEIL, z], MAT.PROSC_WALL)
    builder.quad([-PW, top, z], [PW, top, z], [PW, CEIL, z], [-PW, CEIL, z], MAT.PROSC_WALL)
    // 遮罩：开口之后、银幕四周的黑色丝绒。
    builder.quad([-PW, STAGE.height, 0], [PW, STAGE.height, 0], [PW, top, 0], [-PW, top, 0], MAT.MASKING)
    // 开口四周的台阶式金框。
    var trims = [[0, 0.24], [0.42, 0.5]]
    trims.forEach(function (trim, index) {
      var from = trim[0]
      var to = trim[1]
      var depth = z + (index === 0 ? 0.16 : 0.08)
      builder.box([-PW - to, 0, z], [-PW - from, top + to, depth], MAT.GOLD, { faces: ['pz', 'px', 'nx'] })
      builder.box([PW + from, 0, z], [PW + to, top + to, depth], MAT.GOLD, { faces: ['pz', 'px', 'nx'] })
      builder.box([-PW - from, top + from, z], [PW + from, top + to, depth], MAT.GOLD, { faces: ['pz', 'ny', 'py'] })
    })
    // 舞台两侧带凹槽的壁柱，各有金色柱头和柱脚一盏灯。
    var sides = [-1, 1]
    for (var si = 0; si < sides.length; si += 1) {
      var side = sides[si]
      var x0 = side * PROSCENIUM.pilasterInner
      var x1 = side * PROSCENIUM.pilasterOuter
      var pair = side > 0 ? [x0, x1] : [x1, x0]
      var left = pair[0]
      var right = pair[1]
      builder.box([left, -1, z], [right, top + 0.1, z + 0.34], MAT.PILASTER, {
        faces: ['pz', 'px', 'nx'],
        faceMat: { pz: MAT.PILASTER_FACE }
      })
      builder.box([left - 0.08, top + 0.1, z], [right + 0.08, top + 0.4, z + 0.42], MAT.GOLD, { faces: ['pz', 'px', 'nx', 'ny'] })
      builder.box([left - 0.04, 0, z], [right + 0.04, 0.3, z + 0.4], MAT.BRASS, { faces: ['pz', 'px', 'nx', 'py'] })
    }
  }

  var addStage = function (builder) {
    var h = STAGE.height
    builder.box([-PW, -1, 0], [PW, h, STAGE.front], MAT.STAGE_TOP, {
      faces: ['py', 'pz'],
      faceMat: { pz: MAT.STAGE_FRONT }
    })
    // 台唇上的黄铜包边，以及脚灯的带罩灯槽。
    builder.box([-PW, h - 0.06, STAGE.front], [PW, h, STAGE.front + 0.03], MAT.BRASS, { faces: ['pz', 'py'] })
    var half = STAGE_LIGHTS.footHalfWidth + 0.15
    builder.box([-half, h, STAGE_LIGHTS.footZ + 0.02], [half, h + 0.09, STAGE.front], MAT.BRASS, { faces: ['pz', 'py'] })
  }

  /** 侧墙上的一个包厢：外凸的胡桃木正面、丝绒扶手、金饰，开口带金框和一段短帷。 */
  var addBox = function (builder, side) {
    var z0 = BOXES.z0
    var z1 = BOXES.z1
    var floorY = BOXES.floorY
    var railY = BOXES.railY
    var inward = [-side, 0, 0]
    var foot = floorY - 0.3
    var xAt = function (t, extra) {
      if (extra === undefined) extra = 0
      return side * (W - boxOut(t) - extra)
    }
    var zAt = function (t) { return lerp(z0, z1, t) }
    builder.grid(48, 6, function (u, v) { return [xAt(u), lerp(foot + 0.1, railY - 0.07, v), zAt(u)] }, MAT.BOX_FRONT, inward)
    // 底部和扶手下的金带，略凸出正面。
    builder.grid(48, 1, function (u, v) { return [xAt(u, 0.015), lerp(foot, foot + 0.1, v), zAt(u)] }, MAT.GOLD, inward)
    builder.grid(48, 1, function (u, v) { return [xAt(u, 0.015), lerp(railY - 0.07, railY, v), zAt(u)] }, MAT.GOLD, inward)
    // 丝绒扶手：沿顶部的一条圆润软垫。
    builder.grid(48, 6, function (u, v) {
      return [
        side * (W - boxOut(u) + 0.2 - v * 0.24),
        railY + 0.07 * Math.sin(Math.PI * v),
        zAt(u)
      ]
    }, MAT.CURTAIN, [0, 1, 0])
    // 包厢下方的天花。
    builder.grid(24, 2, function (u, v) { return [side * (W - v * boxOut(u)), foot, zAt(u)] }, MAT.PROSC_WALL, [0, -1, 0])
    // 开口两端的金柱和上方过梁，梁下挂一段短帷。
    var postIn = W - BOXES.endOut - 0.1
    var ends = [z0, z1]
    for (var zi = 0; zi < ends.length; zi += 1) {
      var z = ends[zi]
      builder.box(
        side > 0 ? [postIn, railY, z - 0.07] : [-W, railY, z - 0.07],
        side > 0 ? [W, 7.25, z + 0.07] : [-postIn, 7.25, z + 0.07],
        MAT.GOLD,
        { faces: [side > 0 ? 'nx' : 'px', 'pz', 'nz'] }
      )
    }
    builder.box(
      side > 0 ? [postIn, 7.05, z0 - 0.07] : [-W, 7.05, z0 - 0.07],
      side > 0 ? [W, 7.3, z1 + 0.07] : [-postIn, 7.3, z1 + 0.07],
      MAT.GOLD,
      { faces: [side > 0 ? 'nx' : 'px', 'ny'] }
    )
    builder.grid(60, 6, function (u, v) {
      var y = lerp(6.45 + 0.18 * Math.sin(Math.PI * ((u * 2) % 1)), 7.05, v)
      return [side * (postIn + 0.04 - folds(u * 0.6, 0.04)), y, zAt(u)]
    }, MAT.CURTAIN, inward, function (u) { return 0.55 + 0.45 * smooth(-0.04, 0.04, folds(u * 0.6, 0.04)) })
    // 两盏灯的灯罩。
    boxLampPositions().filter(function (p) { return Math.sign(p[0]) === side }).forEach(function (p) {
      var x = p[0]
      var y = p[1]
      var z = p[2]
      builder.box([x - 0.06, y - 0.09, z - 0.06], [x + 0.06, y + 0.03, z + 0.06], MAT.BOX_LAMP, { faces: ['px', 'nx', 'pz', 'nz', 'py'] })
    })
  }

  /** 除了座椅和侧幕（见 buildSideCurtains）之外的整个房间：墙、天花、舞台、台口、檐幔和地面。 */
  var buildRoomGeometry = function () {
    readLayout()
    var builder = new MeshBuilder()
    addFloor(builder)
    addWalls(builder)
    addBox(builder, -1)
    addBox(builder, 1)
    addCeiling(builder)
    addProscenium(builder)
    addStage(builder)
    addTieBack(builder, -1)
    addTieBack(builder, 1)
    addValance(builder)
    return builder.build()
  }

  /** 把一个部件挪到位，并给每个顶点写材质和明暗：越靠地面越暗。 */
  var part = function (geometry, matrix, mat) {
    geometry.applyMatrix4(matrix)
    var position = geometry.getAttribute('position')
    var matShade = new Float32Array(position.count * 2)
    for (var index = 0; index < position.count; index += 1) {
      matShade[index * 2] = mat
      // 座椅下面几乎照不到光。
      matShade[index * 2 + 1] = 0.3 + 0.7 * smooth(0.05, 1.05, position.getY(index))
    }
    geometry.setAttribute('aMatShade', new THREE.BufferAttribute(matShade, 2))
    return geometry
  }

  var mergeParts = function (parts, what) {
    var addons = window.FoliaThreeAddons
    if (!addons || !addons.mergeGeometries) {
      throw new Error('缺少 vendor/three-addons.iife.js（window.FoliaThreeAddons），影厅几何无法构建')
    }
    var merged = addons.mergeGeometries(parts)
    parts.forEach(function (geometry) { geometry.dispose() })
    if (!merged) throw new Error(`[Cinema] Could not merge the ${what} geometry`)
    return merged
  }

  /** 一张座椅，椅背朝 +z：丝绒靠背与坐垫、后面的木质外壳、左侧扶手。 */
  var buildSeatGeometry = function () {
    var addons = window.FoliaThreeAddons
    if (!addons || !addons.RoundedBoxGeometry || !addons.mergeGeometries) {
      throw new Error('缺少 vendor/three-addons.iife.js（window.FoliaThreeAddons），影厅几何无法构建')
    }
    var RoundedBoxGeometry = addons.RoundedBoxGeometry
    var lean = new THREE.Matrix4().makeRotationX(0.17)
    var at = function (x, y, z) { return new THREE.Matrix4().makeTranslation(x, y, z) }
    var backAt = function (x, y, z) { return at(0, 0.78, -0.1).multiply(lean).multiply(at(x, y, z)) }
    var parts = [
      part(new RoundedBoxGeometry(0.5, 0.74, 0.13, 3, 0.055), backAt(0, 0, 0), MAT.SEAT_FABRIC),
      part(new RoundedBoxGeometry(0.53, 0.66, 0.05, 2, 0.022), backAt(0, -0.06, 0.075), MAT.SEAT_SHELL),
      part(new RoundedBoxGeometry(0.48, 0.12, 0.46, 3, 0.045), at(0, 0.44, -0.38), MAT.SEAT_FABRIC),
      part(new RoundedBoxGeometry(0.075, 0.06, 0.5, 2, 0.026), at(-0.28, 0.67, -0.32), MAT.SEAT_ARM),
      part(new RoundedBoxGeometry(0.05, 0.64, 0.4, 1, 0.012), at(-0.28, 0.32, -0.32), MAT.SEAT_SHELL)
    ]
    return mergeParts(parts, 'seat')
  }

  /**
   * 坐在 buildSeatGeometry 那张座椅上的人：背贴着椅背（跟着它一起倾），臀在坐垫上，
   * 大腿沿坐垫、小腿垂到地面，所以没有一块穿进座椅。
   */
  var buildAudienceGeometry = function () {
    var addons = window.FoliaThreeAddons
    if (!addons || !addons.RoundedBoxGeometry || !addons.mergeGeometries) {
      throw new Error('缺少 vendor/three-addons.iife.js（window.FoliaThreeAddons），影厅几何无法构建')
    }
    var RoundedBoxGeometry = addons.RoundedBoxGeometry
    var at = function (x, y, z) { return new THREE.Matrix4().makeTranslation(x, y, z) }
    // 椅背自己的坐标系（与 buildSeatGeometry 的 backAt 一致）：它的正面在 z = -0.065。
    var leaning = function (x, y, z) {
      return at(0, 0.78, -0.1).multiply(new THREE.Matrix4().makeRotationX(0.17)).multiply(at(x, y, z))
    }
    // 圆角盒没有索引；其余的也转成同样的形式，才能合并。
    var flat = function (geometry) {
      var result = geometry.toNonIndexed()
      geometry.dispose()
      return result
    }
    var head = flat(new THREE.SphereGeometry(0.105, 14, 10))
    head.applyMatrix4(new THREE.Matrix4().makeScale(0.92, 1.12, 1))
    var neck = flat(new THREE.CylinderGeometry(0.05, 0.06, 0.16, 10))
    return mergeParts([
      part(head, leaning(0, 0.46, -0.18), MAT.AUDIENCE),
      part(neck, leaning(0, 0.35, -0.18), MAT.AUDIENCE),
      part(new RoundedBoxGeometry(0.4, 0.56, 0.2, 3, 0.08), leaning(0, 0.02, -0.18), MAT.AUDIENCE),
      part(new RoundedBoxGeometry(0.36, 0.14, 0.44, 3, 0.06), at(0, 0.57, -0.4), MAT.AUDIENCE),
      part(new RoundedBoxGeometry(0.32, 0.5, 0.12, 2, 0.05), at(0, 0.26, -0.64), MAT.AUDIENCE)
    ], 'audience')
  }

  /** 0 到 1 之间的一个数，同一个座位每次进来都一样。 */
  var seatHash = function (row, x) {
    var value = Math.sin(row * 127.1 + x * 311.7) * 43758.5453
    return value - Math.floor(value)
  }

  /** 这个座位是否有人坐（row 从 0 起，x 是横向位置）；座位图把这些显示为已占。 */
  var isSeatTaken = function (row, x) {
    readLayout()
    return row < ROWS.count - 1 && row !== 6 && row !== 7 && seatHash(row, x) <= 0.34
  }

  /**
   * 人坐在哪里：约三分之一的座位；镜头经过的第 6、7 排不坐；两个包厢各坐两人，
   * 朝向舞台。
   */
  var buildAudienceMatrices = function () {
    readLayout()
    var matrices = []
    var up = new THREE.Vector3(0, 1, 0)
    var rotation = new THREE.Quaternion()
    for (var row = 0; row < ROWS.count - 1; row += 1) {
      if (row === 6 || row === 7) continue
      seatXs().forEach(function (x) {
        if (!isSeatTaken(row, x)) return
        var lean = (seatHash(row + 31, x) - 0.5) * 0.5
        rotation.setFromAxisAngle(up, rowYaw(row, x) + lean * 0.3)
        var size = 0.92 + 0.16 * seatHash(row + 7, x)
        matrices.push(new THREE.Matrix4().compose(
          new THREE.Vector3(x + lean * 0.06, rowFloor(row) - (1 - size) * 0.8, rowZ(row, x)),
          rotation,
          new THREE.Vector3(size, size, size)
        ))
      })
    }
    var sides = [-1, 1]
    for (var si = 0; si < sides.length; si += 1) {
      var side = sides[si]
      var ts = [0.38, 0.62]
      ts.forEach(function (t, index) {
        // 在包厢里：扶手与墙之间的中间位置。
        var x = side * (W - boxOut(t) / 2)
        var z = lerp(BOXES.z0, BOXES.z1, t)
        rotation.setFromAxisAngle(up, Math.atan2(x, z + 9) * 0.6 + (index - 0.5) * 0.2)
        // 坐在台阶上：头和肩越过栏杆，像在约 0.9 米高的女儿墙后面一样。
        matrices.push(new THREE.Matrix4().compose(new THREE.Vector3(x, BOXES.floorY + 0.15, z), rotation, new THREE.Vector3(1, 1, 1)))
      })
    }
    return matrices
  }

  /** 每张座椅摆在哪里：只摆镜头所在那排之前的排，后面的永远看不到。 */
  var buildSeatMatrices = function () {
    readLayout()
    var matrices = []
    var xs = seatXs()
    var rotation = new THREE.Quaternion()
    var up = new THREE.Vector3(0, 1, 0)
    var scale = new THREE.Vector3(1, 1, 1)
    for (var row = 0; row < ROWS.count; row += 1) {
      xs.forEach(function (x) {
        rotation.setFromAxisAngle(up, rowYaw(row, x))
        matrices.push(new THREE.Matrix4().compose(new THREE.Vector3(x, rowFloor(row), rowZ(row, x)), rotation, scale))
      })
    }
    return matrices
  }

  /*
   * 大厅里的一个光点（GlowPoint）：
   * position 位置；color 线性颜色乘亮度；size 直径（米）；
   * kind 0 常亮、1 闪烁的星、2 被灯槽颜色染色。
   */
  var AMBER = [1.0, 0.5, 0.16]
  var WARM = [1.0, 0.62, 0.3]
  var scaled = function (color, k) { return [color[0] * k, color[1] * k, color[2] * k] }

  /** 大厅里每盏小灯都画成一个柔和光点：过道地灯、脚灯、壁灯、灯槽、星星。 */
  var buildGlowPoints = function () {
    readLayout()
    var points = []
    var edges = [BLOCKS.aisleInner + 0.03, BLOCKS.aisleOuter - 0.03, BLOCKS.aisleOuter + BLOCKS.sideSeats * BLOCKS.seatPitch + 0.03]
    var sides = [-1, 1]
    for (var row = 0; row <= ROWS.count; row += 1) {
      for (var si = 0; si < sides.length; si += 1) {
        var side = sides[si]
        edges.forEach(function (edge) {
          points.push({ position: [side * edge, rowFloor(row) + 0.2, rowZ(row, edge) - 0.3], color: scaled(AMBER, 0.9), size: 0.16, kind: 0 })
        })
      }
    }
    for (var x = -STAGE_LIGHTS.footHalfWidth + 0.2; x <= STAGE_LIGHTS.footHalfWidth - 0.2 + 1e-6; x += 0.5) {
      points.push({ position: [x, STAGE.height + 0.1, STAGE_LIGHTS.footZ + 0.08], color: scaled(WARM, 0.55), size: 0.24, kind: 0 })
    }
    for (var bay = 1; bay < BAYS.count; bay += 1) {
      for (var sj = 0; sj < sides.length; sj += 1) {
        var sconceSide = sides[sj]
        var position = [sconceSide * (W - 0.45), BAYS.sconceY + 0.02, bayZ(bay)]
        points.push({ position: position, color: scaled(WARM, 0.22), size: 1.5, kind: 0 })
        points.push({ position: position, color: scaled(WARM, 0.9), size: 0.34, kind: 0 })
      }
    }
    boxLampPositions().forEach(function (p) {
      points.push({ position: [p[0], p[1] - 0.03, p[2]], color: scaled(WARM, 0.25), size: 1.2, kind: 0 })
      points.push({ position: [p[0], p[1] - 0.03, p[2]], color: scaled(WARM, 1.1), size: 0.2, kind: 0 })
    })
    for (var sk = 0; sk < sides.length; sk += 1) {
      var exitSide = sides[sk]
      points.push({ position: [exitSide * (W - 0.2), EXIT_DOOR.signY, EXIT_DOOR.z], color: [0.05, 0.42, 0.16], size: 1.1, kind: 0 })
      points.push({ position: [exitSide * (PROSCENIUM.pilasterInner + PROSCENIUM.pilasterOuter) / 2, 0.32, PROSCENIUM.z + 0.45], color: scaled(WARM, 0.6), size: 0.5, kind: 0 })
    }
    for (var bay2 = 0; bay2 < BAYS.count; bay2 += 1) {
      for (var x2 = -W + 0.4; x2 < W; x2 += 0.75) {
        points.push({ position: [x2, CEIL - 0.66, bayZ(bay2) + 0.37], color: [0.16, 0.16, 0.16], size: 0.65, kind: 2 })
      }
    }
    // 天花上梁与梁之间的星点，用固定序列散布，每次进来都一模一样。
    var state = 7
    var random = function () {
      state = (state * 16807) % 2147483647
      return state / 2147483647
    }
    for (var count = 0; count < 170;) {
      var z = lerp(PROSCENIUM.z + 1, bayZ(BAYS.count - 1), random())
      var nearest = Math.round((z - BAYS.first) / BAYS.pitch)
      if (Math.abs(z - bayZ(nearest)) < 0.45) continue
      var brightness = 0.5 + 1.5 * Math.pow(random(), 3)
      points.push({ position: [lerp(-W + 0.3, W - 0.3, random()), CEIL - 0.02, z], color: [0.9 * brightness, 0.85 * brightness, 0.75 * brightness], size: 0.07 + 0.07 * random(), kind: 1 })
      count += 1
    }
    return points
  }

  window.FoliaCinemaGeometry = {
    MAT: MAT,
    MATERIAL_GLSL: MATERIAL_GLSL,
    curtainGap: curtainGap,
    buildSideCurtains: buildSideCurtains,
    buildRoomGeometry: buildRoomGeometry,
    buildSeatGeometry: buildSeatGeometry,
    buildAudienceGeometry: buildAudienceGeometry,
    isSeatTaken: isSeatTaken,
    buildAudienceMatrices: buildAudienceMatrices,
    buildSeatMatrices: buildSeatMatrices,
    buildGlowPoints: buildGlowPoints
  }
})()
