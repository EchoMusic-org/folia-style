// 隐喻（Metaphor）的 tuning：默认值、每个数值项的范围、布尔项。
// 移植自 folia-major src/components/visualizer/metaphor/types.ts。
// 插件没有全局歌词画质挡位：上游的 render（LyricRenderOverride）收成扁平的 renderScale，
// 取 'global' 或数字挡位 0.5 / 0.75 / 1 / 1.5 / 2。
(function () {
  'use strict'

  var METAPHOR_LIMITS = {
    cutPace: { min: 0.4, max: 2 },
    cameraMotion: { min: 0, max: 2 },
    flow: { min: 0, max: 2 },
    blobs: { min: 0, max: 2 },
    halftone: { min: 0.5, max: 2.5 },
    grain: { min: 0, max: 2 }
  }

  var METAPHOR_BOOLEAN_KEYS = ['negative', 'flip', 'keywordColors', 'transitions']

  var DEFAULT_TUNING = {
    renderScale: 'global',
    cutPace: 1,
    cameraMotion: 1,
    flow: 1,
    blobs: 1,
    halftone: 1,
    grain: 1,
    negative: true,
    flip: false,
    keywordColors: false,
    transitions: true
  }

  window.FoliaMetaphorTypes = {
    DEFAULT_TUNING: DEFAULT_TUNING,
    METAPHOR_LIMITS: METAPHOR_LIMITS,
    METAPHOR_BOOLEAN_KEYS: METAPHOR_BOOLEAN_KEYS
  }
})()
