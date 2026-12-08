// 声音（降级实现）：移植自 folia-major engine/sceneSound.ts 的 silentSceneSound。
// 上游主窗口播放页能通过 src/services/sceneSound 给场景接房间声；EchoMusic 宿主没有 PCM/音频注入，
// 这里保留完整契约、实现为空（tier 'off'），场景照常调 setAcoustics / setListener：
// 将来宿主若开放音频能力，只需换掉这一个实现，场景代码零改动。
(function () {
  'use strict'

  var silentSceneSound = {
    setAcoustics: function () {},
    moveObject: function () {},
    setListener: function () {},
    play: function () { return { stop: function () {} } },
    tier: 'off'
  }

  window.FoliaSceneSound = {
    silentSceneSound: silentSceneSound
  }
})()
