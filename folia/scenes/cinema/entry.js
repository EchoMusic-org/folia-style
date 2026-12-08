// 影厅入口：移植自 folia-major cinema/entry.ts。
// 清单在这里（纯数据）；画面的代码与 three.js 第一次显示时才加载（cinema-registry 的 requireRuntime）。
// 荧幕宽高比来自 cinema-layout.js 的 SCREEN（14 × 7.57）。
(function () {
  'use strict'

  var manifest = {
    format: 1,
    engine: '^1.0',
    id: 'cinema',
    version: '1.0.0',
    name: { 'zh-CN': '影厅', en: 'Cinema' },
    description: {
      'zh-CN': '老式影院，歌词和背景显示在荧幕上。',
      en: 'A classic cinema with your lyrics and background on the screen.'
    },
    order: 10,
    surfaces: [{ id: 'screen', aspect: 14 / 7.57, occludable: true }],
    lyrics: { style: { surface: 'screen' } },
    background: { host: { surface: 'screen' } },
    viewpoints: 'anchors',
    sound: { acoustics: 'mesh', music: 'speakers' },
    quality: {
      default: 'medium',
      presets: {
        low: { dpr: 1 },
        medium: { dpr: 1.25 },
        high: { dpr: 1.5 }
      }
    },
    settings: [
      {
        key: 'houseLights',
        type: 'boolean',
        label: { 'zh-CN': '开灯', en: 'House lights' },
        defaultValue: false
      },
      {
        key: 'curtainsOnPause',
        type: 'boolean',
        label: { 'zh-CN': '幕布', en: 'Curtains' },
        defaultValue: true
      }
    ]
  }

  window.FoliaSceneCinema = {
    manifest: manifest,
    // 惰性加载：第一次显示时才拉 vendor 与全部运行体脚本。
    load: function () {
      return window.FoliaSceneRegistry.requireRuntime('cinema', 'FoliaCinemaRuntime', 'createCinemaRuntime')
    }
  }
})()
