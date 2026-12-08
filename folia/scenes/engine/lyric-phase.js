// 歌词阶段：移植自 folia-major engine/lyricPhase.ts。
// 宿主替所有场景算的阶段：前奏 / 唱着 / 句间 / 间奏 / 尾奏 / 纯音乐。纯函数，按歌词时间（秒）算。
// 输入是插件已适配好的秒制 Line（startTime / endTime 均为秒，见 runtime/lyrics-data.js 的 adaptLines）。
(function () {
  'use strict'

  // 两句之间空这么久（秒）以上算间奏，短的算句间。
  var INTERLUDE_GAP_SEC = 5

  /**
   * time（歌词秒）落在 lines 的哪里。
   * lines 按开始时间升序（解析器给的顺序即如此）。
   */
  function computeLyricPhase(lines, time, interludeGapSec) {
    var gapLimit = interludeGapSec === undefined ? INTERLUDE_GAP_SEC : interludeGapSec
    if (!lines || lines.length === 0) return { phase: 'instrumental', lineIndex: -1, nextLineIn: Infinity }
    if (time < lines[0].startTime) return { phase: 'intro', lineIndex: -1, nextLineIn: lines[0].startTime - time }

    // 最后一条已开始的行（二分查找：长歌词上每帧都要跑）。
    var low = 0
    var high = lines.length - 1
    while (low < high) {
      var middle = (low + high + 1) >> 1
      if (lines[middle].startTime <= time) low = middle
      else high = middle - 1
    }
    var line = lines[low]
    var next = lines[low + 1]
    var nextLineIn = next ? next.startTime - time : Infinity
    if (time < line.endTime) return { phase: 'singing', lineIndex: low, nextLineIn }
    if (!next) return { phase: 'outro', lineIndex: low, nextLineIn }
    var gap = next.startTime - line.endTime
    return { phase: gap >= gapLimit ? 'interlude' : 'between-lines', lineIndex: low, nextLineIn: nextLineIn }
  }

  window.FoliaLyricPhase = {
    INTERLUDE_GAP_SEC: INTERLUDE_GAP_SEC,
    computeLyricPhase: computeLyricPhase
  }
})()
