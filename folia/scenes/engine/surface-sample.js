// 表面画面采样（降级实现）：移植自 folia-major engine/surfaceSample.ts。
// 上游靠 Electron 桌面端的 globalThis.electron.sceneScreen.capture 截屏，把借来的歌词/背景画面
// 缩成小图给场景打光；EchoMusic 插件没有截屏 API，这里恒返回 null（上游 web 版也是这条路径）。
// 影厅对 null 有内建降级：大厅灯光改用封面三段色（cinemaReel.thirdColors）+ 歌曲主题色 + 频谱能量。
(function () {
  'use strict'

  /** 拿不到时返回 null；契约要求 Promise<ImageBitmap|null>。 */
  function sampleSurface() {
    return Promise.resolve(null)
  }

  window.FoliaSceneSurfaceSample = {
    sampleSurface: sampleSurface
  }
})()
