// 调谐情绪状态机：移植自 folia-major src/components/visualizer/tune/mood.ts
// 小角色跟音乐与歌词做什么，每个场景帧判定一次：站着的停留点上按拍点头/踏步，高能段在重拍上跳起来，
// 重复句（多是副歌）挥手，间奏坐下，新句开始抬头/指向上方的歌词。姿势至少保持 MIN_HOLD，只在拍点上换；
// 蹲下介于站、坐、跳之间，避免闪烁。
// 节拍：智能动感有该曲节拍表时用节拍表时钟（heard），否则按低音起音估拍；响度是 0~255 的播放能量。
(function () {
  'use strict'

  /**
   * 手：情绪状态机用 down/wave/point；小动作（tricks）用其余：
   * 双手举高、一手到嘴边、双手遮眼、一手摸头、胸前托举、胸口合拢、一手伸出、一手放低。
   */
  var REST = { air: 0, dip: 0, low: 0, step: 0, arms: 'down', side: 0, up: false, halt: false, eyes: 'auto', gaze: null, mouth: false, kick: 0, flip: false }

  /** 唱过的行；词句在歌中别处再出现（多为副歌）时标 hook。 */
  function lyricCues(lines) {
    var key = function (line) { return String(line.fullText || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '') }
    var counts = new Map()
    lines.forEach(function (line) {
      var k = key(line)
      if (k.length >= 2) counts.set(k, (counts.get(k) || 0) + 1)
    })
    return lines
      .filter(function (line) { return key(line).length > 0 && line.endTime > line.startTime })
      .map(function (line) { return { start: line.startTime, end: line.endTime, hook: (counts.get(key(line)) || 0) >= 2 } })
      .sort(function (a, b) { return a.start - b.start })
  }

  /** 情绪状态机自己选整副姿势的动作；其余动作只叠加点头与瞥视。 */
  var FREE = { listen: true, look: true }
  var MIN_HOLD = 1.5
  var CROUCH = 0.16
  var LOOK_UP = 1.2
  var POINT = 1.6
  /** 静默，或有词句的歌里两句之间间隔超过它，角色坐下。 */
  var BREAK = 4.5
  /** 走路被安静段停住，最多停这么久，之后照旧走。 */
  var MAX_HOLD = 12

  function ease(value, target, dt, tau) {
    return value + (target - value) * (1 - Math.exp(-dt / tau))
  }

  function lastAtOrBefore(list, time) {
    var lo = 0
    var hi = list.length
    while (lo < hi) {
      var mid = (lo + hi) >>> 1
      var item = list[mid]
      if (('t' in item ? item.t : item.start) <= time) lo = mid + 1
      else hi = mid
    }
    return lo - 1
  }

  function createMood() {
    var fast = 0
    var mean = 0
    var heardFor = 0
    var bassLast = 0
    var bassRise = 0
    var bassSlow = 0
    var quietFor = 0
    var quiet = false
    var loudFor = 0
    var softFor = 0
    var hype = false
    // 节拍时钟：累计拍数（小数部分为相位），姿势与吉他扫弦跟着它走
    var beatIndex = -1
    var beatAt = -Infinity
    var period = 0.5
    var down = false
    var onsets = []
    var lastNow = -Infinity
    // 姿势状态
    var mood = 'idle'
    var since = 0
    var low = 0
    var lowSince = 0
    var jumpAt = -Infinity
    var jumpFor = 0.4
    var holdFor = 0

    /**
     * 响度跨过 seek 保留；拍子计数与姿势重新开始。坐着的人仍经蹲姿站起（low 照旧逐级降），
     * 跳跃直接结束（它所在的时间已经过去了）。
     */
    function restart() {
      down = false
      beatIndex = -1
      beatAt = -Infinity
      period = 0.5
      onsets = []
      mood = 'idle'
      since = holdFor = 0
      jumpAt = -Infinity
    }

    function reset() {
      low = lowSince = 0
      fast = mean = heardFor = bassLast = bassRise = bassSlow = quietFor = loudFor = softFor = 0
      quiet = hype = false
      restart()
      lastNow = -Infinity
    }

    /** 推进节拍时钟；新一拍开始的那帧返回 true。 */
    function hearBeat(h) {
      if (h.beats && h.beats.length > 1) {
        var i = lastAtOrBefore(h.beats, h.heard)
        if (i < 0) return false
        var next = h.beats[Math.min(i + 1, h.beats.length - 1)]
        period = Math.min(1.2, Math.max(0.25, next.t > h.beats[i].t ? next.t - h.beats[i].t : period))
        var fresh = i !== beatIndex
        beatIndex = i
        beatAt = h.beats[i].t
        down = h.beats[i].kind === 'downbeat'
        return fresh
      }
      // 没有节拍表时：起音是低音一帧内的跃升（底鼓；分析器会把铺底的渐强抹成斜坡），至少间隔 0.28 秒
      if (bassRise > Math.max(24, bassSlow * 0.25) && h.now - beatAt > 0.28 && h.power > 8) {
        if (beatAt > -Infinity && h.now - beatAt < 1.5) onsets = onsets.slice(-7).concat([h.now - beatAt])
        var sorted = onsets.slice().sort(function (a, b) { return a - b })
        if (sorted.length >= 3) period = Math.min(1.2, Math.max(0.3, sorted[sorted.length >> 1]))
        beatIndex += 1
        beatAt = h.now
        down = beatIndex % 2 === 0
        return true
      }
      return false
    }

    function choose(h, cues, line) {
      var before = lastAtOrBefore(cues, h.now)
      var next = before + 1 < cues.length ? cues[before + 1] : null
      var at = line ? before - 1 : before
      var previous = at >= 0 ? cues[at] : null
      var gap = cues.length > 0 && !line && (!next || next.start - h.now > BREAK) && (!previous || h.now - previous.end > 1)
      if (quiet || (gap && !hype)) return 'sit'
      if (hype) return h.calm || h.lift <= 0 ? 'step' : 'jump'
      if (line && line.hook) return h.calm ? 'nod' : 'wave'
      if (fast > 20) return fast > mean * 0.9 ? 'step' : 'nod'
      return 'idle'
    }

    /**
     * 一个场景帧。`act` 是脚本此刻的动作。返回姿势、拍子计数（小数部分是相位，供随拍道具用），
     * 以及 `hold`：走路应在原地停下（安静段）。
     */
    function step(h, cues, act) {
      var dt = Math.max(0, Math.min(0.25, h.dt))
      // seek：从这里重新数拍，不重放跳过的那段
      if (h.now < lastNow - 0.5 || h.now > lastNow + 3) restart()
      lastNow = h.now
      var power = h.signal ? h.power : 0
      var bass = h.signal ? h.bass : 0
      fast = ease(fast, power, dt, 0.3)
      if (h.signal) heardFor += dt
      mean = h.signal ? ease(mean, power, dt, Math.min(20, Math.max(0.5, heardFor))) : mean
      bassSlow = ease(bassSlow, bass, dt, 0.45)
      bassRise = dt > 0 ? bass - bassLast : 0
      bassLast = bass
      quietFor = h.signal && fast < Math.max(6, mean * 0.3) ? quietFor + dt : 0
      if (quietFor > 1.2) quiet = true
      else if (!h.signal || fast > Math.max(10, mean * 0.45)) quiet = false
      loudFor = fast > Math.max(60, mean * 1.18) ? loudFor + dt : 0
      softFor = fast < mean * 1.02 ? softFor + dt : 0
      if (loudFor > 1) hype = true
      else if (softFor > 1.5) hype = false
      var fresh = hearBeat(h)
      // 节拍自己的时钟：节拍表的拍在听到的时间上，起音在 now 上抓
      var hasList = h.beats && h.beats.length > 1
      var clock = hasList ? h.heard : h.now
      var phase = beatAt > -Infinity ? Math.min(1, Math.max(0, clock - beatAt) / period) : 0
      var beat = Math.max(0, beatIndex) + phase
      var i = lastAtOrBefore(cues, h.now)
      var line = i >= 0 && h.now < cues[i].end ? cues[i] : null
      var age = line ? h.now - line.start : Infinity
      var up = age < LOOK_UP

      since += dt
      var want = choose(h, cues, line)
      // 有拍子时只在拍上换姿势（上一个姿势已够久），且先落地再换
      var onBeat = fresh || beatAt === -Infinity || clock - beatAt > 1.2
      var airborne = clock - jumpAt >= 0 && clock - jumpAt < jumpFor
      if (want !== mood && since >= MIN_HOLD && onBeat && !airborne) {
        mood = want
        since = 0
      }
      // 站、蹲、坐逐级过渡
      var target = mood === 'sit' ? 2 : 0
      lowSince += dt
      if (low !== target && lowSince >= CROUCH) {
        low += Math.sign(target - low)
        lowSince = 0
      }
      if (mood === 'jump' && fresh && (down || h.beats === null) && low === 0) {
        jumpAt = clock
        jumpFor = Math.min(0.45, period * 0.85)
      }
      var flight = (clock - jumpAt) / jumpFor
      var height = Math.max(1, Math.min(5, Math.round(3 * h.lift)))
      var air = flight >= 0 && flight < 1 ? Math.round(height * 4 * flight * (1 - flight)) : 0
      // 已知重拍前的下蹲与任何跳跃后的落地
      var nextDown = h.beats && mood === 'jump' && phase > 0.8
      var landing = flight >= 1 && flight < 1 + CROUCH / jumpFor
      var music = fast > 20 && !quiet
      // 蹲着或坐着时不点头：否则脚会沉到地面下
      var dip = music && mood !== 'sit' && low === 0 && phase < 0.3 ? 1 : 0

      // 只有真正的安静才停步；两句之间隔得久但音乐还在放不算
      if (act !== 'walk' || !quiet) holdFor = 0
      if (!FREE[act]) {
        // 道具姿势保持；吉他在响段仍随音乐跳，其余随拍点头
        var jumping = act === 'guitar' && mood === 'jump'
        holdFor += dt
        var hold = act === 'walk' && quiet && holdFor < MAX_HOLD
        var fixedPose = Object.assign({}, REST, {
          up: up,
          dip: act === 'walk' || act === 'type' ? 0 : dip,
          air: jumping ? air : 0,
          halt: hold
        })
        return { pose: fixedPose, beat: beat, hold: hold, kind: mood }
      }
      var pointing = line !== null && age < POINT && (i === 0 || cues[i - 1].end < line.start - 3 || (line.hook && !cues[i - 1].hook))
      var pose = {
        air: mood === 'jump' ? air : 0,
        dip: mood === 'nod' || mood === 'wave' ? dip : 0,
        low: low > 0 ? low : (mood === 'jump' && (nextDown || landing)) ? 1 : 0,
        step: mood === 'step' && low === 0 && phase < 0.5 ? (Math.floor(beat) % 2 ? 1 : 3) : 0,
        arms: low === 2 ? 'down' : pointing && mood !== 'jump' ? 'point' : mood === 'wave' ? 'wave' : 'down',
        side: Math.floor(beat) % 2,
        up: up || pointing,
        halt: false,
        eyes: 'auto',
        gaze: null,
        mouth: false,
        kick: 0,
        flip: false
      }
      return { pose: pose, beat: beat, hold: false, kind: mood }
    }

    return { step: step, reset: reset }
  }

  window.FoliaTuneMood = { REST: REST, lyricCues: lyricCues, createMood: createMood }
})()
