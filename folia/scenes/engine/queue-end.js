// 「歌单放完了」：移植自 folia-major engine/queueEnd.ts，外加插件侧的启发式判定。
// 上游由 usePlaybackQueueController 的 stopAtQueueEnd 直接广播；EchoMusic 宿主没有这条正式信号，
// 这里在 snapshot 上做启发式：顺序播放、停在队列最后一首的结尾（暂停且进度到底）时广播一次。
// 命中即触发影厅「厅灯全亮」；漏判只少一个效果，不影响主流程。宿主以后提供正式信号时可直接替换。
(function () {
  'use strict'

  var listeners = new Set()
  var announcedKey = null

  function announceQueueEnd() {
    listeners.forEach(function (listener) { listener() })
  }

  /** 返回退订函数（与上游 onQueueEnd 同义）。 */
  function onQueueEnd(listener) {
    listeners.add(listener)
    return function () { listeners.delete(listener) }
  }

  /**
   * 从宿主 snapshot 的播放状态里识别「歌单放完」。
   * state: { key, playing, duration, currentTime, playMode, queueIndex, queueLength }
   * 只认顺序播放（'sequential'）——列表循环不会停、随机与单曲循环也不会停在队列末尾。
   * 每首歌只报一次（切歌后 key 变化自动复位）。
   */
  function observePlayback(state) {
    if (!state) return
    if (announcedKey !== null && state.key !== announcedKey) announcedKey = null
    if (state.playing) return
    if (!(state.duration > 0) || !(state.currentTime >= state.duration - 0.5)) return
    if (state.playMode !== 'sequential') return
    if (!(state.queueLength > 0) || state.queueIndex !== state.queueLength - 1) return
    if (announcedKey === state.key) return
    announcedKey = state.key
    announceQueueEnd()
  }

  window.FoliaSceneQueueEnd = {
    announceQueueEnd: announceQueueEnd,
    onQueueEnd: onQueueEnd,
    observePlayback: observePlayback
  }
})()
