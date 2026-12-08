// 场景拿到的歌曲颜色：移植自 folia-major engine/sceneTheme.ts，按插件的主题链路改写。
// 契约要求 SceneSong.theme 是一对「亮 / 暗」主题：场景按自己的画面挑一个（影厅用 dark），
// 不跟 app 的亮暗模式走。插件平时只维护单侧当前主题（bridge 的 currentTheme），这里补齐「对」：
//   - 主题来源是 AI / 自定义（FoliaDualTheme.getState().mode）时，直接取存档里的双侧主题（同步）；
//   - 默认来源时按封面取色生成双侧主题（异步，按封面 URL 缓存，LRU 30），期间先用默认对顶上；
//   - 任何一步拿不到都回落内置默认对，绝不抛错（场景颜色不值得让画面失败）。
// 歌词字体在插件里走 CSS 变量（--lyric-font-family / --lyric-font-weight），模式自己读，
// withLyricFonts 只负责把主题里已有的字体字段原样带到两侧。
(function () {
  'use strict'

  var FALLBACK_PAIR = null
  var resolvedByCover = new Map() // 封面 URL → DualTheme（LRU 30）
  var pendingByCover = new Map()  // 封面 URL → Promise<DualTheme>

  function defaultPair() {
    if (FALLBACK_PAIR) return FALLBACK_PAIR
    var dual = window.FoliaDualTheme
    if (dual && dual.DEFAULT_LIGHT_THEME && dual.DEFAULT_DARK_THEME) {
      FALLBACK_PAIR = { light: dual.DEFAULT_LIGHT_THEME, dark: dual.DEFAULT_DARK_THEME }
    } else if (window.FoliaTheme) {
      var theme = window.FoliaTheme.DEFAULT_THEME
      FALLBACK_PAIR = { light: theme, dark: theme }
    } else {
      FALLBACK_PAIR = { light: {}, dark: {} }
    }
    return FALLBACK_PAIR
  }

  function remember(coverUrl, pair) {
    resolvedByCover.set(coverUrl, pair)
    if (resolvedByCover.size > 30) {
      var oldest = resolvedByCover.keys().next().value
      resolvedByCover.delete(oldest)
    }
    return pair
  }

  function startResolve(coverUrl) {
    if (pendingByCover.has(coverUrl)) return pendingByCover.get(coverUrl)
    var promise = window.FoliaTheme.extractColors(coverUrl, 5).then(function (colors) {
      return window.FoliaTheme.generateBuiltinDualTheme(colors)
    }).then(function (pair) {
      pendingByCover.delete(coverUrl)
      return remember(coverUrl, pair)
    }).catch(function () {
      pendingByCover.delete(coverUrl)
      return defaultPair()
    })
    pendingByCover.set(coverUrl, promise)
    return promise
  }

  /**
   * 歌曲的一对主题。同步返回当前可用值（缓存命中或默认对），并在后台按封面取色刷新；
   * 场景下一次读 song.current() 时自然拿到新值（与上游 getSongThemes().shown 的异步语义一致）。
   */
  function songThemePair(coverUrl) {
    var dual = window.FoliaDualTheme
    var state = dual ? dual.getState() : null
    if (state && state.mode === 'ai' && state.ai) return state.ai
    if (state && state.mode === 'custom' && state.custom) return state.custom
    if (!coverUrl || !window.FoliaTheme) return defaultPair()
    var cached = resolvedByCover.get(coverUrl)
    if (cached) return cached
    startResolve(coverUrl)
    return defaultPair()
  }

  /** 把当前显示主题里的字体字段带到亮暗两侧（上游 withLyricFonts）。 */
  function withLyricFonts(pair, shown) {
    if (!shown) return pair
    var fonts = {}
    if (shown.fontStyle !== undefined) fonts.fontStyle = shown.fontStyle
    if (shown.fontWeight !== undefined) fonts.fontWeight = shown.fontWeight
    if (shown.fontFamily !== undefined) fonts.fontFamily = shown.fontFamily
    if (shown.fontFamilyStack !== undefined) fonts.fontFamilyStack = shown.fontFamilyStack
    return {
      light: Object.assign({}, pair.light, fonts),
      dark: Object.assign({}, pair.dark, fonts)
    }
  }

  /**
   * 借来的渲染器在某个表面上画时用哪一侧主题（上游 surfaceRendererTheme）：
   * 贴着用户背景的表面 = 用户播放页原样（pageTheme / pageDaylight）；
   * 只贴歌词、场景自己画面有明暗 tone 的表面 = 歌曲主题里对应的那一侧，不跟 app 亮暗模式走；
   * 没写 tone 的表面保持用户播放页原样。
   */
  function surfaceRendererTheme(surface, pageTheme, pageDaylight, pair) {
    if (surface.background || !surface.tone) {
      return { theme: pageTheme, isDaylight: pageDaylight }
    }
    return { theme: pair[surface.tone], isDaylight: surface.tone === 'light' }
  }

  window.FoliaSceneTheme = {
    songThemePair: songThemePair,
    withLyricFonts: withLyricFonts,
    surfaceRendererTheme: surfaceRendererTheme,
    defaultPair: defaultPair
  }
})()
