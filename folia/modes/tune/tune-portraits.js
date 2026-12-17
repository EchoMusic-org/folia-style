// 调谐角色（人格皮肤）：移植自 folia-major src/components/visualizer/tune/portraits.ts
// 每个终端美术像素画一个方格。脸、刘海与肩部与原版角色共用一套网格。
(function () {
  'use strict'

  var skin = '#ffe3d3'
  var ink = '#27232b'
  var white = '#fff9f5'
  var palettes = {
    chatgpt: { h: white, a: '#c8a8e6', w: white, s: skin, k: ink },
    claude: { h: '#f58440', a: '#ffda66', w: '#fff0d7', s: skin, k: ink },
    deepseek: { h: '#5076bd', a: '#65c5ef', w: white, s: skin, k: '#384d84' },
    folia: { h: '#d1dcf6', a: '#659fff', w: white, s: skin, k: '#383342' },
    kimi: { h: '#d9d3f7', a: '#a0baf3', w: white, s: skin, k: '#292954', r: '#ff7064', y: '#ffe267', b: '#44dfbf' },
    glm: { h: '#49455b', a: '#577ec5', w: white, s: skin, k: '#242331', b: '#aabbdb' },
    gemini: { h: '#8980de', a: '#73e2f3', w: white, s: skin, k: '#47317a', p: '#ef9ad5' }
  }

  var head = [
    '.....hhhhhh.....',
    '...hhhhhhhhhh...',
    '..hhhhhhhhhhhh..',
    '.hhhhhhhhhhhhhh.',
    '.hhhhhhhhhhhhhh.',
    '.hhhhshhhhshhhh.',
    '.hhhssshhssshhh.',
    '.hhsssssssssshh.',
    '.hhsssssssssshh.',
    '.hhsssssssssshh.',
    '.hhhsssssssshhh.',
    '.hhhhsssssshhhh.'
  ]

  var outfits = {
    chatgpt: ['.aaawwwaaa.', '.aawwwwwaa.', '...awwwa...', '..wwawaww..', '..wwwwwww..', '.wwwwwwwww.'],
    claude: ['.wwkkkkkww.', '.wwwkkkwww.', '..wkkwkkw..', '..kkwhwkk..', '.kkwwwwwkk.', '.kwwwwwwwk.'],
    deepseek: ['.kkwwkwwkk.', '.kkwkkkwkk.', '..kkwwwkk..', '..kwwwwwk..', '.kwwwwwwwk.', '.kkkkkkkkk.'],
    folia: ['.wwaawaaww.', '.wwaaaaaww.', '...wawaw...', '..waawaaw..', '..wwwwwww..', '.wwwwwwwww.'],
    kimi: ['.wwkkwkkww.', '.wwwkkkwww.', '...kwawk...', '..kkkwkkk..', '.kkkwwwkkk.', 'kkkwwwwwkkk'],
    glm: ['.wwkkwkkww.', '.wwwkkkwww.', '..kkkakkk..', '..kkkwkkk..', '.kkkwwwkkk.', '.kkwwwwwkk.'],
    gemini: ['.kkkwswkkk.', '.kkkwwwkkk.', '..kkkakkk..', '..kkahakk..', '.kkhhahhkk.', '.kwwwwwwwk.']
  }

  var wings = ['.....aa', '...aaaa', '.aaaaaa', 'aaaaaa.', 'aa..a..', 'a......']
  var foliaLocks = ['hhhhh', 'hhhhh', 'hhhhh', 'hhhhh', '.hhhh', '.hhhh', '..hh.']
  var silverLocks = ['..hhh', '.hhhh', '.hahh', 'hhahh', 'haah.', '.aa..', '..a..']
  var darkLocks = ['hhhh', 'hhhk', 'hhhk', 'hahk', 'hahk', 'ahh.', '.h..']
  var tail = ['.....hh..', '...hhhhh.', '..hhhhhhh', 'hhhhhhhww', '.hhhhwww.', '....www..', '....w....']
  var locks = ['..hhh', '.hhhh', 'hhhhh', 'hhhhh', 'h.hh.', '..h..']

  // 抬手的姿势画在右肩头发之上：挥手随拍左右摆，指向迎着歌词横幅伸出。`c` 是袖子。
  var raised = {
    wave0: ['...ss.', '...ss.', '...ss.', '..cc..', '..cc..', '.cc...', 'cc....', 'c.....'],
    wave1: ['.....ss', '.....ss', '....ss.', '...cc..', '..cc...', '.cc....', 'cc.....', 'c......'],
    point: ['.......ss', '......ss.', '.....ss..', '....cc...', '...cc....', '..cc.....', '.cc......', 'cc.......']
  }
  // 桌宠小动作的手臂（tricks.js），像抬手那样画在头上。行自上而下；`c` 是袖子。
  var toMouth = ['ss..', 'ss..', '.cc.', '..cc']
  var toEye = ['ss..', 'ss..', '.c..', '.cc.', '..c.', '..cc', '...c']
  var toHead = ['ss.', 'ss.', '.c.', '.c.', '.c.', '.c.', '.c.', '.c.', '.c.', '.c.', '.c.', '.c.', '.c.', 'cc.']
  var held = ['ss....ss', 'ss....ss']
  var together = ['.ssss.', 'ssssss']
  var outward = ['cccss', '...ss']
  var downward = ['cc...', '.cc..', '..ss.', '..ss.']

  /** 离开身体的姿势手臂、它们替换的下垂手臂，以及小动作右手的位置。 */
  function armsFor(arms, side, chin, top) {
    function one(x, y, art, hand) {
      return { list: [{ x: x, y: y, art: art }], left: true, right: false, hand: hand }
    }
    switch (arms) {
      case 'wave': return one(30, chin - 8, side ? raised.wave1 : raised.wave0, [33 + side * 2, chin - 8])
      case 'point': return one(30, chin - 8, raised.point, [37, chin - 8])
      case 'up': return { list: [{ x: 30, y: chin - 8, art: raised.wave0 }, { x: 13, y: chin - 8, art: raised.wave0, mirror: true }], left: false, right: false, hand: [33, chin - 8] }
      case 'mouth': return one(25, chin - 2, toMouth, [25, chin - 2])
      case 'eyes': return { list: [{ x: 26, y: chin - 5 + side, art: toEye }, { x: 18, y: chin - 4 - side, art: toEye, mirror: true }], left: false, right: false, hand: [26, chin - 5] }
      case 'head': return one(29 + side, top - 1, toHead, [29 + side, top - 1])
      case 'hold': return { list: [{ x: 20, y: chin + 2, art: held }], left: false, right: false, hand: [26, chin + 2] }
      case 'chest': return { list: [{ x: 21, y: chin + 1, art: together }], left: false, right: false, hand: [24, chin + 1] }
      case 'out': return one(28, chin + 1, outward, [31, chin + 1])
      case 'low': return one(28, chin + 1, downward, [30, chin + 3])
      default: return { list: [], left: true, right: true, hand: [28, chin + 1] }
    }
  }

  function paintPersona(ctx, id, s, y, closed, gait) {
    var sitting = s.pose.low === 2 && (s.act === 'listen' || s.act === 'look')
    if (!sitting) return paintFigure(ctx, id, s, y, closed, gait, false)
    // 坐在地上：比蹲着低一个像素，会沉到地面下的部分裁掉
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, -64, 48, 64 + 22)
    ctx.clip()
    try {
      return paintFigure(ctx, id, s, y + 1, closed, gait, true)
    } finally {
      ctx.restore()
    }
  }

  function paintFigure(ctx, id, s, y, closed, gait, sitting) {
    var palette = palettes[id]
    function stamp(x, top, rows, mirror) {
      for (var i = 0; i < rows.length; i += 1) {
        var row = rows[i]
        for (var j = 0; j < row.length; j += 1) {
          var color = palette[row[j]]
          if (!color) continue
          ctx.fillStyle = color
          ctx.fillRect(x + (mirror ? row.length - j - 1 : j), top + i, 1, 1)
        }
      }
    }
    var act = s.act
    var t = s.t
    var time = s.time
    var pose = s.pose
    var fly = act === 'fly'
    // Folia 在自由停靠点扶着耳机，除非手正忙着挥手/指向，或小动作占用了脸（它的眼和嘴已经画好）
    var listening = id === 'folia' && (fly || act === 'listen' || act === 'look') && pose.arms === 'down' && !s.trick
    var chin = y + (fly ? 5 : 3)
    var top = chin - head.length
    var sway = Math.round(Math.sin(t * 2))
    var sleeve = id === 'deepseek' || id === 'gemini' ? 'kk' : 'ww'
    var arms = armsFor(fly ? 'down' : pose.arms, pose.side, chin, top)
    function body() {
      return { top: top, eyes: top + 7, mouth: top + 10, ground: 22, hand: arms.hand, held: [24, chin + 2] }
    }
    if (!fly) {
      var sides = [false, true]
      for (var si = 0; si < sides.length; si += 1) {
        var right = sides[si]
        if (id === 'kimi') {
          stamp((right ? 29 : 14) + sway, chin - 2, silverLocks, right)
        } else if (id === 'glm') {
          stamp(right ? 29 : 15, chin - 2, darkLocks, right)
        } else if (id === 'folia') {
          stamp(right ? 28 : 15, chin - 2, foliaLocks, right)
        } else {
          stamp((right ? 29 : 14) + sway, chin - 2, locks, right)
        }
        if (id === 'chatgpt') stamp(right ? 28 : 13, chin + 1, wings, right)
        if (sitting) {
          // 坐着：脚向两侧伸出而不是站在袍子下；一只翘起摆动
          ctx.fillStyle = white
          if (pose.kick === (right ? 1 : -1)) ctx.fillRect(right ? 29 : 16, 20, 3, 1)
          else ctx.fillRect(right ? 28 : 17, 21, 3, 1)
        } else if (act !== 'type' && act !== 'warm') {
          // 触地帧两脚分开；经过帧一只脚在另一只旁边抬起
          var lift = gait === (right ? 3 : 1) ? 1 : 0
          var spread = gait % 2 === 0 && act === 'walk' ? (right ? 1 : -1) : 0
          ctx.fillStyle = white
          ctx.fillRect((right ? 25 : 21) + spread, chin + 5, 2, 22 - chin - 5 - lift)
        }
      }
      if (id === 'glm') stamp(29, chin - 1 + sway, tail)
      if (id === 'deepseek') stamp(28, chin + 1 + sway, ['..hh..hh', '...hhhh.', '....hh..', '...hh...', 'hhhh....'])
      if (id === 'gemini') stamp(28, chin + 2 + sway, ['......h', '.....hh', 'h..hhhh', 'hhhhhh.', '.hhhh..'])
      stamp(19, chin, outfits[id])
      var typing = Math.floor(t * 9) % 2
      // 每条手臂随对侧脚向前摆
      var left = act === 'type' ? typing : (gait === 3 ? 1 : 0)
      var rightArm = act === 'type' ? 1 - typing : (gait === 1 ? 1 : 0)
      if (!listening) {
        if (arms.left) stamp(19, chin + 1 - left, [sleeve, 'ss'])
        if (arms.right) stamp(28, chin + 1 - rightArm, [sleeve, 'ss'])
      }
    }
    stamp(16, top, head)
    if (id === 'chatgpt') {
      for (var ci = 0; ci < 2; ci += 1) {
        var rc = ci === 1
        stamp(rc ? 27 : 17, top - 3, ['.hh.', 'hh..', 'hh..', 'hhh.', '.hhh'], rc)
        stamp(rc ? 30 : 14, top + 7, ['sss', '.ss'], rc)
      }
      stamp(22, top - 2, ['.hh', 'hh.'])
      stamp(27, top + 2, ['.aaa.', 'aawwa', 'awawa', 'awwaa', '.aaa.', '..a..', '..a..'])
    } else if (id === 'claude') {
      stamp(29, top + 3, ['kkk.', 'kkk.', 'kkww', '.k.w', '...w'])
      stamp(27, top, ['a.a.a', '.aaa.', 'aahaa', '.aaa.', 'a.a.a'])
    } else if (id === 'deepseek') {
      stamp(18, top - 3, ['..hhh.', '.h...h', '.h....', '..h...'])
      stamp(17, top - 1, ['....ww.ww.....', '..wwwwwwwwww..', '.wwwhhhhhhhww.', 'wwhhhhhhhhhhww', 'whhhhhhhhhhhhw'])
      stamp(29, top + 2, ['a..a', 'aaaa', 'a..a'])
      for (var di = 0; di < 2; di += 1) {
        var dr = di === 1
        stamp(dr ? 31 : 13, top + 7, ['..h', '.hh', 'www'], dr)
      }
    } else if (id === 'kimi') {
      stamp(17, top - 2, ['....ww.ww.....', '..wwwwwwwww...', '.wwaaaaaaaaww.', 'wwahhhhhhhhaww', 'wahhhhhhhhhhha'])
      stamp(28, top + 3, ['kk..kk', 'kkwwkk', '.kkkk.', '.k..k.', 'k...kk'])
      stamp(26, top - 1, ['...w......', '..wkw..rrr', '.wkkkw.yyy', 'wkkkkkwbbb', 'wwwwwww...'])
      stamp(31, top + 5, ['a', 'a', 'a', 'ww', 'ww'])
    } else if (id === 'glm') {
      for (var gi = 0; gi < 2; gi += 1) {
        var gr = gi === 1
        stamp(gr ? 29 : 12, top, ['....hhh', '..hhhhh', 'hhhhhhh', '.hwwwhh', '...wwhh'], gr)
      }
      stamp(18, top - 2, ['...ww..ww...', '.wwwwwwwwww.', 'wwkkkkkkkkww', 'wkkkkkkkkkkw', 'wkbkkbbkkbkw', '.kkbbkkbbkk.', '..www..www..'])
      stamp(30, top + 3, ['aw.', 'a.w', 'a..', 'a..', 'bb.', 'bw.', 'b..'])
    } else if (id === 'folia') {
      stamp(23, top - 3, ['hh.', '.hh', '.h.'])
      for (var fi = 0; fi < 2; fi += 1) {
        var fr = fi === 1
        stamp(fr ? 27 : 17, top - 2, ['w...', 'www.', 'wwww', '.www'], fr)
        stamp(fr ? 29 : 14, top + 4, ['..hkh', '.hhkh', '.hkhh', '.hkkk', 'hhkkk', 'hhkkk', '.hkkh', '.hhhh'], fr)
        if (listening) stamp(fr ? 27 : 16, top + 9, ['.s...', '.ss..', '..ss.', '...sw', '...ww'], fr)
      }
      stamp(17, top, ['....hhhhhh....', '..kkkkkkkkkk..', '.kkhhhhhhhhkk.', 'kkhhhhhhhhhhkk', 'khhhhhhhhhhhhk'])
      stamp(28, top + 3, ['aaa', 'a..', 'aaa', 'a..', 'a..'])
      if (listening) {
        stamp(20, top + 8, ['kkk..kkk'])
        return body()
      }
    } else {
      for (var ei = 0; ei < 2; ei += 1) {
        var er = ei === 1
        stamp(er ? 27 : 17, top - 2, ['ph..', 'pph.', 'ppph', 'pphh', 'phhh'], er)
      }
      stamp(22, top - 3, ['.hhh', 'hh..', 'h...'])
      stamp(27, top + 2, ['..a..', '..a..', 'aaaaa', '..a..', '..a..'])
      for (var bi = 0; bi < 2; bi += 1) {
        var br = bi === 1
        stamp(br ? 30 : 15, top + 5, ['.hh', 'hhh', 'hhh', '.hh'], br)
      }
    }
    for (var ai = 0; ai < arms.list.length; ai += 1) {
      var arm = arms.list[ai]
      var art = arm.art.map(function (row) { return row.split('c').join(sleeve[0]) })
      stamp(arm.x, arm.y, art, arm.mirror)
    }
    var glance = pose.gaze !== null && pose.gaze !== undefined
      ? pose.gaze
      : (act === 'look' && !pose.up ? [0, -1, 0, 1][Math.floor(time / 1.2) % 4] : s.dir)
    var up = pose.up ? 1 : pose.eyes === 'down' ? -1 : 0
    for (var yl = 0; yl < 2; yl += 1) {
      var yr = yl === 1
      ctx.fillStyle = id === 'gemini' ? (yr ? '#f6bb10' : '#ca3889') : ink
      ctx.fillRect((yr ? 26 : 21) + glance, top + (closed ? 9 : 7) - up, closed ? 2 : 1, closed ? 1 : 3)
    }
    if (pose.mouth) {
      ctx.fillStyle = ink
      ctx.fillRect(23, top + 10, 2, 2)
    }
    return body()
  }

  window.FoliaTunePortraits = { paintPersona: paintPersona }
})()
