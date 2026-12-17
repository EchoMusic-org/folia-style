// 调谐小动作姿势：移植自 folia-major src/components/visualizer/tune/tricks.ts
// 小动作（pet.js）怎么动角色：在情绪的姿势上，按小动作的年龄逐帧叠上手、眼、嘴、脚与蹦跳。
// 所有角色关节相同（actor.js / portraits.js），所以一条时间线适用于所有角色。
// 进出（EDGE）时手放下，坐下经过蹲姿，小动作从不硬切到位。平静主题下以半速进行。
(function () {
  'use strict'

  function edge() { return window.FoliaTunePet.EDGE }
  function cycle(c, per, count) { return Math.floor(c / per) % count }

  /** 每个小动作逐拍的动作，作为对姿势的修改。 */
  var ON = {
    // 按实际长度取中间三分之一（平静主题拉长），嘴张开；不蹦
    stretch: function (m) { return { arms: 'up', eyes: 'closed', mouth: m.d.age > m.d.length * 0.35 && m.d.age < m.d.length * 0.7 } },
    yawn: function (m) { return { arms: m.hands ? 'mouth' : 'down', eyes: 'closed', mouth: m.c % 2.2 < 1.6 } },
    swingLegs: function (m) { return { low: 2, kick: cycle(m.c, 0.4, 2) ? 1 : -1, gaze: [0, 1, 0, -1][cycle(m.c, 1.6, 4)] } },
    lookAround: function (m) { return { gaze: [-1, -1, 0, 1, 1, 0][cycle(m.c, 0.6, 6)], up: cycle(m.c, 1.8, 3) === 2 } },
    scratch: function (m) { return { arms: 'head', side: cycle(m.c, 0.15, 2), eyes: cycle(m.c, 1, 3) === 1 ? 'closed' : 'auto' } },
    rubEyes: function (m) { return { arms: 'eyes', side: cycle(m.c, 0.2, 2), eyes: 'closed' } },
    doze: function (m) { return { eyes: 'closed', dip: Math.sin(m.c * 1.4) > 0.2 ? 1 : 0, arms: m.hands ? 'hold' : 'down' } },
    read: function (m) { return { arms: m.hands ? 'hold' : 'down', eyes: 'down' } },
    drink: function (m) {
      var sip = m.hands && m.c % 2.6 > 1.5
      return { arms: m.hands ? (sip ? 'mouth' : 'hold') : 'down', eyes: sip ? 'closed' : 'auto' }
    },
    hum: function (m) { return { eyes: cycle(m.c, 1.2, 3) ? 'closed' : 'auto', mouth: cycle(m.c, 0.5, 2) === 1, gaze: cycle(m.c, 0.8, 2) ? 1 : -1 } },
    bubbles: function (m) { return { mouth: m.c % 1.4 < 0.4, up: true } },
    yoyo: function (m) { return { arms: 'out', eyes: 'down', side: cycle(m.c, 0.45, 2) } },
    juggle: function () { return { arms: 'hold', up: true } },
    paperPlane: function (m) { return m.c < 0.9 ? { arms: 'hold', eyes: 'down' } : m.c < 1.4 ? { arms: 'out', gaze: 1 } : { gaze: 1, up: true } },
    butterfly: function (m) {
      var hop = m.c % 1.8 > 1.3
      return { gaze: Math.sin(m.c * 2 + m.d.variant * 6) > 0 ? 1 : -1, up: true, air: hop ? 1 : 0, arms: hop ? 'up' : 'down' }
    },
    kickStone: function (m) { return (m.c > 0.8 && m.c < 1.15) ? { kick: 1, step: 3, gaze: 1 } : { eyes: m.c < 0.8 ? 'down' : 'auto', gaze: 1 } },
    tinker: function (m) { return { arms: m.c % 1.2 < 0.7 ? 'out' : 'down', gaze: 1 } },
    spin: function (m) { return { flip: cycle(m.c, 0.2, 2) === 1, air: cycle(m.c, 0.4, 2) } },
    umbrella: function (m) { return { arms: m.hands ? 'head' : 'down', side: 0, up: true } },
    stargaze: function () { return { up: true } },
    smellFlower: function (m) { return { arms: 'mouth', eyes: m.c > 0.6 ? 'closed' : 'auto' } },
    petCat: function (m) { return { arms: m.c % 1 < 0.6 ? 'low' : 'out', eyes: 'down', gaze: 1 } },
    catchSnow: function (m) { return { arms: 'out', up: m.c % 2 < 1.2, eyes: m.c % 2 < 1.2 ? 'auto' : 'down' } },
    moonGaze: function () { return { up: true } },
    kite: function (m) { return { arms: 'up', up: true, gaze: 1, side: cycle(m.c, 0.7, 2) } },
    heartHands: function () { return { arms: 'chest', eyes: 'closed' } },
    // 眼睛放平：抬头会在墨镜上方露出一排眼睛
    sunglasses: function () { return { gaze: 0, up: false } },
    birdOnHead: function (m) { return { up: true, gaze: cycle(m.c, 1.5, 2) ? 1 : 0 } },
    fireflies: function (m) { return { gaze: Math.round(Math.sin(m.c * 1.3 + m.d.variant * 6)), up: Math.cos(m.c * 1.3) > 0 } },
    fish: function (m) { return { arms: 'hold', eyes: m.c % 1.6 < 0.8 ? 'down' : 'auto' } },
    waveBye: function (m) { return { arms: 'wave', side: cycle(m.c, 0.3, 2) } }
  }

  /** 落在地上的小动作：进出它们时角色蹲下。 */
  var SITS = { swingLegs: true }

  /** 小动作处于进出段（或没有）：手放下、蹲姿、不蹦。 */
  function edgeOf(d) {
    var EDGE = edge()
    return d.age < EDGE || d.length - d.age < EDGE
  }

  /**
   * 要画的姿势：情绪的姿势叠上小动作。`hands` 为假（茶、火、飞机、书桌、吉他）时手保持动作原样。
   * 随拍的点头与踏步让位给小动作。
   */
  function perform(pose, d, hands) {
    if (!d) return pose
    var base = Object.assign({}, pose, { dip: 0, step: 0 })
    if (edgeOf(d)) {
      // 坐下的进出经过蹲姿；已经在坐着听间奏的保持坐着
      var low = SITS[d.id] && pose.low < 2 ? 1 : pose.low
      return Object.assign({}, base, { low: low, air: low > 0 ? 0 : pose.air })
    }
    var c = d.clock
    var patch = ON[d.id]({ c: c, d: d, hands: hands })
    var merged = Object.assign({}, base, patch, { air: Math.max(pose.air, patch.air === undefined ? 0 : patch.air) })
    // 手忙的地方手保持动作原样；站着的小动作保留情绪的蹲或坐
    if (!hands) merged.arms = pose.arms
    if (!SITS[d.id]) merged.low = pose.low
    // 蹲着或坐着的角色脚不离地，也不点头（同情绪状态机）
    if (merged.low > 0) {
      merged.air = 0
      merged.dip = 0
    }
    return merged
  }

  window.FoliaTuneTricks = { edgeOf: edgeOf, perform: perform }
})()
