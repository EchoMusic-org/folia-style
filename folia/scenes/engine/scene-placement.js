// 图层规划：移植自 folia-major engine/scenePlacement.ts。
// 按清单决定借来的歌词样式和背景放在哪，以及显示时场景接不接用户选的那一个。
// 选择器不看场景、存着的值不改：用户选的样式/背景不合适时，只在显示时换第一个合适的。
(function () {
  'use strict'

  /** 每帧由清单推出的图层计划：surface 盒子（贴歌词/背景/两者）、整窗歌词、整窗背景。 */
  function planSceneLayers(manifest) {
    var plan = { surfaces: [], overlayLyrics: false, behindBackground: false }
    function onSurface(id) {
      var found = null
      for (var i = 0; i < plan.surfaces.length; i += 1) {
        if (plan.surfaces[i].id === id) { found = plan.surfaces[i]; break }
      }
      if (!found) {
        found = { id: id, lyrics: false, background: false }
        plan.surfaces.push(found)
      }
      return found
    }
    var style = manifest.lyrics.style
    if (style === 'overlay') plan.overlayLyrics = true
    else if (typeof style === 'object') onSurface(style.surface).lyrics = true
    var host = manifest.background.host
    if (host === 'behind') plan.behindBackground = true
    else if (typeof host === 'object') onSurface(host.surface).background = true
    return plan
  }

  /** 场景能不能显示这个歌词样式（只在显示时判断，不影响选择器）。 */
  function sceneOffersLyricStyle(manifest, mode) {
    if (manifest.lyrics.style === 'none') return false
    return (manifest.lyrics.exclude || []).indexOf(mode) < 0
  }

  function sceneOffersBackground(manifest, mode) {
    if (manifest.background.host === 'none') return false
    return (manifest.background.exclude || []).indexOf(mode) < 0
  }

  /** 场景里显示的样式：能用用户选的就用，否则按顺序取第一个能用的（存的值不动）。 */
  function resolveSceneOffered(offered, mode, inOrder) {
    if (offered(mode)) return mode
    for (var i = 0; i < inOrder.length; i += 1) {
      if (offered(inOrder[i])) return inOrder[i]
    }
    return mode
  }

  window.FoliaScenePlacement = {
    planSceneLayers: planSceneLayers,
    sceneOffersLyricStyle: sceneOffersLyricStyle,
    sceneOffersBackground: sceneOffersBackground,
    resolveSceneOffered: resolveSceneOffered
  }
})()
