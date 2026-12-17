// 调谐场景脚本：移植自 folia-major src/components/visualizer/tune/stage.ts
// 角色在一幕场景里的剧本：走到哪、停下、每个时刻做什么。停靠点用世界坐标，窗口缩放不改变行走循环。
(function () {
  'use strict'

  var GridMod = window.FoliaTuneGrid
  var Mood = window.FoliaTuneMood

  /** 行走速度（屏幕宽/秒）。 */
  var WALK_SPEED = 0.09
  var GAIT_STRIDE = 3
  // 每幕两个以上 listen/look 停靠点：此刻整个身体交给情绪的姿势和桌宠小动作（pet.js）；
  // 飞行幕一个都没有，所以那里只有脸和头参与。
  var scripts = [
    [],
    [[0.2, 'guitar', 14], [0.52, 'look', 9], [0.68, 'listen', 10], [0.84, 'guitar', 12]],
    [[0.3, 'type', 12], [0.53, 'listen', 11], [0.75, 'tea', 7], [0.91, 'guitar', 12], [0.13, 'look', 9]],
    [[0.32, 'warm', 14], [0.5, 'listen', 9], [0.7, 'look', 9], [0.12, 'look', 8]]
  ]

  function actorAt(stops, world, t) {
    function walk(i) {
      return (stops[(i + 1) % stops.length][0] - stops[i][0]) * world / WALK_SPEED
    }
    var duration = 0
    for (var s = 0; s < stops.length; s += 1) duration += stops[s][2] + Math.abs(walk(s))
    var time = ((t % duration) + duration) % duration
    for (var i = 0; i < stops.length; i += 1) {
      var x = stops[i][0]
      var act = stops[i][1]
      var stay = stops[i][2]
      if (time < stay) return { x: x * world, act: act, dir: 0, time: time, left: stay - time }
      time -= stay
      var dir = Math.sign(walk(i))
      if (time < Math.abs(walk(i))) {
        return { x: x * world + dir * WALK_SPEED * time, act: 'walk', dir: dir, time: time, left: Math.abs(walk(i)) - time }
      }
      time -= Math.abs(walk(i))
    }
    return { x: stops[0][0] * world, act: stops[0][1], dir: 0, time: 0, left: stops[0][2] }
  }

  function hillGround(g, x) {
    return Math.floor(g.floor + g.rows * (0.04 - 0.1 * GridMod.terrain(x / (g.cols * 0.45) + 0.3, 5)))
  }

  /**
   * `t` 驱动景物；`walk`（脚本自己的时钟）驱动角色：runtime 在安静段把它停掉，
   * 于是雨和云照走，角色却停在原地。`pose` 来自情绪（叠加了小动作），`trick` 是进行中的小动作，供道具与场景效果用。
   */
  function stage(g, scene, t, walk, pose, trick) {
    if (walk === undefined) walk = t
    if (pose === undefined) pose = Mood.REST
    if (trick === undefined) trick = null
    var stops = scripts[scene] || []
    if (!stops.length) {
      return {
        scene: scene, t: t, gait: 0, world: g.cols, cam: 0,
        x: g.cols * (0.5 + Math.sin(t * 0.21) * 0.12),
        y: g.horizon + Math.sin(t * 0.33) * g.rows * 0.018,
        act: 'fly', dir: 0, time: t, left: Infinity, spot: 0, pose: pose, trick: trick
      }
    }
    var world = scene === 3 ? 2.6 : 3
    var actor = actorAt(stops, world, walk)
    var avg = 0
    for (var i = 0; i < 8; i += 1) avg += actorAt(stops, world, walk - 0.2 * i).x / 8
    // 景物按整格滚动。角色对着未取整的镜头摆放、只取整一次：世界位置与镜头各自取整时，
    // 一帧差一格下一帧不差，镜头跟随时角色会来回抽动；这样跟随时它在屏幕上稳稳不动。
    var view = Math.max(0, Math.min(world - 1, avg - 0.5)) * g.cols
    var cam = Math.floor(view)
    var x = Math.round(actor.x * g.cols - view) + cam
    // 四帧走路（触地、左脚过、触地、右脚过），每走 GAIT_STRIDE 个美术像素换一帧，
    // 这样任何窗口大小下脚步都与地面合拍。一个美术像素是 min(cols, 2 rows) / 115 格。
    var walked = actor.time * WALK_SPEED * g.cols * 115 / Math.min(g.cols, 2 * g.rows)
    var stride = Math.floor(walked / GAIT_STRIDE) % 4
    // 安静段停步时站在停下的地方旁边的触地帧上
    var gait = actor.act === 'walk' ? (pose.halt ? stride & ~1 : stride) : 0
    var y = scene === 1 ? hillGround(g, x) : g.floor
    if (actor.act === 'type') y -= 4
    if (scene === 2 && actor.act === 'guitar') y -= 3
    // `spot`：角色在世界里的位置 0..1（第几个停靠点，供用场景的桌宠动作取用）
    return Object.assign({}, actor, {
      gait: gait, t: t, scene: scene, world: g.cols * world, cam: cam, x: x - cam, y: y + 0.85,
      spot: actor.x / world, pose: pose, trick: trick
    })
  }

  /** 此刻剧本的动作与在该动作剩下的秒数（绘制前就要知道：情绪据此挑姿势，小动作据此安排时长）。 */
  function actAt(scene, walk) {
    var stops = scripts[scene] || []
    if (!stops.length) return { act: 'fly', left: Infinity }
    var at = actorAt(stops, scene === 3 ? 2.6 : 3, walk)
    return { act: at.act, left: at.left }
  }

  window.FoliaTuneStage = { WALK_SPEED: WALK_SPEED, hillGround: hillGround, stage: stage, actAt: actAt }
})()
