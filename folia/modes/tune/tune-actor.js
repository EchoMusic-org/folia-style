// 调谐角色绘制：移植自 folia-major src/components/visualizer/tune/actor.ts
// 作为 48 × 48 像素画的小角色：原版角色与各人格皮肤（portraits.js）的所有姿势。
// 精灵坐标是原版 48 × 32 画布上的美术像素。
(function () {
  'use strict'

  var orange = '#d77757'
  var shade = '#b25d40'
  var dark = '#383838'
  var cream = '#f2ebe0'
  var gray = '#999999'
  var brown = '#8a5a3a'
  var guitar = ['..................hh', '...............nnnh.', '..bbb.......nnn.....',
    '.bbbbbb..nnn........', 'bbpkpbbnn...........', 'bbbppbbb............', '.bbbbbb.............']

  // 设置面板角色卡片裁剪（同上游 TuneSettingsPanel）：按卡片 16:10 比例裁 48×48 静息帧
  var PORTRAIT_CROPS = { original: [12, 24, 24, 15], persona: [4, 14, 40, 25] }
  var PREVIEW_REST = { air: 0, dip: 0, low: 0, step: 0, arms: 'down', side: 0, up: false, halt: false, eyes: 'auto', gaze: null, mouth: false, kick: 0, flip: false }

  /**
   * 角色各部位的位置（以跳跃腾空之前的美术像素计）：每个角色关节相同，
   * 所以小动作拿的道具（props.js）与放进场景的东西（effects.js）无需按角色区分。
   * top: 头顶行；eyes: 眼睛行；mouth: 嘴行；ground: 地面行（不含）；hand: 右手（小动作用手）；
   * held: 双手在身前托举时的中点。
   */
  function figureY(s, beat) {
    if (beat === undefined) beat = 0
    var act = s.act
    var t = s.t
    var pose = s.pose
    var gait = act === 'walk' ? s.gait : pose.step
    var rise = gait % 2
    var bob = beat % 1 < 0.3 ? 1 : 0
    // 自由停靠点吃情绪的点头与下蹲；吉他保留自己的扫弦起伏，茶保留它的点头
    var free = act === 'listen' || act === 'look'
    return act === 'fly' ? 9 + Math.round(Math.sin(t * 1.7) * 1.4) + pose.dip
      : act === 'type' ? 5 + bob
        : act === 'warm' ? 14 + bob
          : 12 - rise - (act === 'guitar' ? bob : 0) + (free || act === 'tea' ? pose.dip : 0) + (free ? pose.low : 0)
  }

  /** 精灵锚定的画布行（角色脚下的地面，或书桌、原木、机舱）。 */
  function sheetBase(act) {
    return 16 + (act === 'fly' ? 16 : act === 'type' ? 18 : act === 'warm' ? 26 : 22)
  }

  /**
   * 头顶与嘴在 48 × 48 画布上的位置（含抬升）：effects.js 据此放 Z、音符和气泡。
   * `beat` 同 paintActor（扫弦与打字随它起伏）。
   */
  function headOnSheet(s, character, beat) {
    var y = figureY(s, beat)
    var lift = 16 - s.pose.air
    // 原版角色的雪地帽（第 3 幕）高出头顶六像素
    if (character === 'original') return { top: lift + y - (s.scene === 3 ? 6 : 0), mouth: lift + y + 5 }
    // 人格皮肤在自由停靠点坐着时画得低一像素（portraits.js）
    var sits = s.pose.low === 2 && (s.act === 'listen' || s.act === 'look') ? 1 : 0
    var chin = y + sits + (s.act === 'fly' ? 5 : 3)
    return { top: lift + chin - 12, mouth: lift + chin - 2 }
  }

  /** `outline` 为 CSS 颜色：角色周围一像素描边，浅色纸张上白发白袍也看得清。 */
  function paintActor(ctx, s, beat, character, outline) {
    ctx.clearRect(0, 0, 48, 48)
    ctx.save()
    // 头顶多留几行给角与耳朵，也给跳跃
    ctx.translate(0, 16 - s.pose.air)
    // 转身（spin 小动作）沿中轴镜像
    if (s.pose.flip) {
      ctx.translate(48, 0)
      ctx.scale(-1, 1)
    }
    var result = paintPose(ctx, s, beat, character)
    if (result.body && s.trick && window.FoliaTuneProps) window.FoliaTuneProps.paintProps(ctx, s, result.body)
    ctx.restore()
    if (outline) paintOutline(ctx, outline)
    return 16 + result.anchor
  }

  function paintOutline(ctx, color) {
    var data = ctx.getImageData(0, 0, 48, 48).data
    function solid(x, y) { return x >= 0 && y >= 0 && x < 48 && y < 48 && data[(y * 48 + x) * 4 + 3] > 0 }
    ctx.fillStyle = color
    for (var y = 0; y < 48; y += 1) {
      for (var x = 0; x < 48; x += 1) {
        if (!solid(x, y) && (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1))) ctx.fillRect(x, y, 1, 1)
      }
    }
  }

  /** 原版角色各姿势的手：两个方块，以及把抬起的手连到身体的像素。 */
  function originalHands(y, arms, side, raised, gait, typing) {
    var left = [16, y + 4 - (gait === 3 ? 1 : 0) - typing]
    switch (arms) {
      case 'wave': return { right: [30 + side, y - 2], left: left, links: [[30, y]] }
      case 'point': return { right: [31, y - 2], left: left, links: [[30, y]] }
      case 'up': return { right: [31, y - 2], left: [15, y - 2], links: [[30, y], [17, y]] }
      // 在身体前方、嘴边（行 y + 5，x 23–24）：端杯或举花在那里读作喝或闻
      case 'mouth': return { right: [26, y + 4], left: left, front: true }
      case 'eyes': return { right: [30, y + 1 - side], left: [16, y + side] }
      case 'head': return { right: [29 + side, y - 2], left: left, links: [[29 + side, y]] }
      case 'hold': return { right: [27, y + 5], left: [19, y + 5], front: true }
      case 'chest': return { right: [25, y + 4], left: [21, y + 4], front: true }
      case 'out': return { right: [32, y + 3], left: left, links: [[30, y + 4], [31, y + 4]] }
      case 'low': return { right: [31, y + 7], left: left, links: [[30, y + 6]] }
      default: return { right: [30, y + 4 - raised], left: left }
    }
  }

  function paintPose(ctx, s, beat, character) {
    var rect = function (x, y, w, h, color) {
      ctx.fillStyle = color === undefined ? orange : color
      ctx.fillRect(x, y, w, h)
    }
    var act = s.act
    var time = s.time
    var t = s.t
    var pose = s.pose
    // 走路帧：0 与 2 双脚落地，1 左脚抬，3 右脚抬；过脚时身体上升。随拍原地踏步抬同样的脚
    var gait = act === 'walk' ? s.gait : pose.step
    var bob = beat % 1 < 0.3 ? 1 : 0
    var fly = act === 'fly'
    var typing = act === 'type'
    var warm = act === 'warm'
    var sip = act === 'tea' && time % 3 > 2
    var y = figureY(s, beat)
    var glance = pose.gaze !== null && pose.gaze !== undefined
      ? pose.gaze
      : (act === 'look' && !pose.up ? [0, -1, 0, 1][Math.floor(time / 1.2) % 4] : s.dir)
    var lookUp = pose.up ? 1 : pose.eyes === 'down' ? -1 : 0
    var shut = t % 4.3 > 4.15 || sip || pose.eyes === 'closed'
    var eyes = shut ? 1 : 2
    var key = Math.floor(t * 9) % 3
    var raised = sip ? 3 : warm ? 2 : (typing && key === 1) ? 1 : (gait === 1 ? 1 : 0)
    var body
    if (character === 'original') {
      rect(18, y, 12, 8)
      var hands = originalHands(y, pose.arms, pose.side, raised, gait, typing && key === 0 ? 1 : 0)
      // 抬起的手离身体角落一像素；身前的两只手颜色深一档
      var links = hands.links || []
      for (var li = 0; li < links.length; li += 1) rect(links[li][0], links[li][1], 1, 1)
      rect(hands.left[0], hands.left[1], 2, 2, hands.front ? shade : orange)
      rect(hands.right[0], hands.right[1], 2, 2, hands.front ? shade : orange)
      var eyeX = [20, 27]
      for (var ei = 0; ei < eyeX.length; ei += 1) rect(eyeX[ei] + glance, y + 4 - eyes - lookUp, 1, eyes, '#1c1c1c')
      if (pose.mouth) rect(23, y + 5, 2, 2, '#1c1c1c')
      body = { top: y, eyes: y + 2, mouth: y + 5, ground: 22, hand: hands.right, held: [24, y + 5] }
    } else {
      body = window.FoliaTunePortraits.paintPersona(ctx, character, s, y, shut, gait)
    }
    if (fly && character === 'original') {
      rect(18, y, 12, 1, dark)
      var earX = [19, 26]
      for (var fi = 0; fi < earX.length; fi += 1) {
        rect(earX[fi], y - 2, 3, 2, gray)
        rect(earX[fi], y - 2, 1, 1, cream)
      }
    }
    if (fly) {
      for (var i = 0; i < 6; i += 1) rect(4, y - 1 + i, 2 + Math.floor(i / 2), 1, cream)
      rect(4, y, 1, 5)
      rect(6, y + 5, 36, 6, cream)
      rect(8, y + 8, 32, 1)
      rect(42, y + 6, 2, 4, brown)
      rect(16, y + 11, 18, 2, '#cbc1b2')
      rect(16, y + 12, 18, 1, dark)
      var spin = Math.floor(t * 12) % 2
      rect(44, y + 2 + spin * 4, 1, 12 - spin * 8, gray)
      return { anchor: 16, body: body }
    }
    if (character === 'original' && s.scene === 2) {
      rect(17, y - 1, 14, 1, dark)
      var cupX = [16, 30]
      for (var ci = 0; ci < cupX.length; ci += 1) rect(cupX[ci], y + 1, 2, 3, gray)
    } else if (character === 'original' && s.scene === 3) {
      rect(19, y - 3, 10, 2, cream)
      rect(20, y - 4, 8, 1, cream)
      rect(18, y - 1, 12, 1, gray)
      rect(23, y - 6, 2, 2, cream)
      // 帽子现在算头顶：鸟落在帽子上，雨伞要避开它
      body = Object.assign({}, body, { top: y - 6 })
    }
    if (typing) {
      rect(18, 13, 12, 5, gray)
      rect(18, 13, 12, 1, cream)
      rect(23, 15, 3, 1)
      rect(24, 14, 1, 3)
      return { anchor: 18, body: body }
    }
    if (character === 'original') {
      var legX = [19, 21, 26, 28]
      legX.forEach(function (x, i) {
        // 一、三腿一起抬，然后二、四；绝不低于地面
        var lift = gait === 1 + 2 * (i % 2) ? 1 : 0
        var length = (warm ? 24 : 22) - y - 8 - lift
        if (length > 0) rect(x, y + 8, 1, length)
      })
      // 坐着时一只脚向一侧翘出
      if (pose.kick && pose.low === 2) rect(pose.kick < 0 ? 16 : 30, 21, 2, 1)
    }
    if (act === 'tea' || warm) {
      var mug = (sip ? 29 : 32) - (character === 'original' ? 0 : 3)
      var top = y + (character === 'original' ? 2 - (sip ? 1 : 0) : sip ? -1 : 4)
      rect(mug, top, 2, 3, cream)
      rect(mug + 2, top + 1, 1, 1, cream)
    }
    if (warm) {
      rect(9, 24, 30, 2, brown)
      rect(9, 24, 30, 1, cream)
      return { anchor: 26, body: body }
    }
    if (act === 'guitar') {
      // 吉他单独在人格皮肤上向上向左移；之后画的道具留在角色身上
      var shift = character === 'original' ? 0 : -2
      guitar.forEach(function (line, i) {
        for (var j = 0; j < line.length; j += 1) {
          var c = line[j]
          if (c !== '.') rect(16 + j + shift, y + 4 + i + shift, 1, 1, c === 'b' ? cream : c === 'n' ? brown : c === 'p' ? orange : dark)
        }
      })
      rect(18 + shift, y + 7 + bob + shift, 2, 1, character === 'original' ? orange : '#ffe3d3')
    }
    return { anchor: 22, body: body }
  }

  /** 设置面板角色卡片：把静息 look 姿势画到 48×48 画布（上游 TuneSettingsPanel.Portrait 同款入参）。 */
  function paintPortrait(ctx, character) {
    paintActor(ctx, {
      act: 'look', t: 1, time: 0, dir: 0, gait: 0, scene: 1, world: 0, x: 0, y: 0, cam: 0, left: 0, spot: 0,
      pose: PREVIEW_REST, trick: null
    }, 0.5, character)
  }

  window.FoliaTuneActor = {
    figureY: figureY,
    sheetBase: sheetBase,
    headOnSheet: headOnSheet,
    paintActor: paintActor,
    PORTRAIT_CROPS: PORTRAIT_CROPS
  }
  // 设置窗口（style-window / panel-kit）画角色卡片肖像用的入口，只加载 portraits + actor 两个脚本即可
  window.FoliaTunePainting = {
    paintPortrait: paintPortrait,
    PORTRAIT_CROPS: PORTRAIT_CROPS
  }
})()
