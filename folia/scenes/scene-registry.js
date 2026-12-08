// 场景注册表：插件版 folia-major src/components/scenes/registry.ts + src/types/sceneIds.ts。
// 与上游的差异：没有 Vite glob 自动发现，场景清单就是下面的 SCENES 表（新增场景时在这里登记）。
// 发现分两步，和上游一样「清单先行、运行体惰性」：
//   1) ready() 只加载每个场景的 entry.js（小文件，只含 manifest 与 load 闭包），供选择器/设置面板读清单；
//   2) definition.load() 被调用（第一次显示场景）时才经 requireRuntime 拉 vendor 与全部运行体脚本。
// 启动断言：每个 entry 的 manifest.id 必须与登记 id 一致，内建名单必须与 BUILTIN_SCENE_IDS 一致（漏了/多了直接抛错）。
(function () {
  'use strict'

  // 登记表：entry 先加载；files 是运行体脚本，按依赖顺序（layout → intermission → acoustics → geometry
  // → anchors → camera → reel → shaders → post → scene → runtime）。
  var SCENES = [
    {
      id: 'cinema',
      label: '影厅',
      order: 10,
      entry: 'scenes/cinema/entry.js',
      globalName: 'FoliaSceneCinema',
      vendor: ['three', 'threeAddons'],
      files: [
        'scenes/cinema/cinema-layout.js',
        'scenes/cinema/cinema-intermission.js',
        'scenes/cinema/cinema-acoustics.js',
        'scenes/cinema/cinema-geometry.js',
        'scenes/cinema/cinema-anchors.js',
        'scenes/cinema/cinema-camera.js',
        'scenes/cinema/cinema-reel.js',
        'scenes/cinema/cinema-shaders.js',
        'scenes/cinema/cinema-post.js',
        'scenes/cinema/cinema-scene.js',
        'scenes/cinema/cinema-runtime.js'
      ]
    }
  ]

  var entriesPromise = null
  var filesLoaded = {}
  var runtimeLoaded = {}

  function byId(id) {
    for (var i = 0; i < SCENES.length; i += 1) {
      if (SCENES[i].id === id) return SCENES[i]
    }
    return null
  }

  /** 非法/空 id 一律当作「不用场景」，返回 null（与上游 resolveId 的宽松语义对应）。 */
  function resolveId(id) {
    return byId(id) ? id : null
  }

  function loadScript(file) {
    return window.FoliaRegistry.loadScript(file)
  }

  async function loadVendor(names) {
    var libs = window.FoliaRegistry.VENDOR_LIBS
    for (var i = 0; i < (names || []).length; i += 1) {
      var lib = libs[names[i]]
      if (!lib) continue
      if (!lib.globalCheck()) {
        // vendor 失败不吞：交给场景加载失败路径回退歌词样式（vendor 是刚性依赖，不存在降级运行）
        await loadScript(lib.file)
      }
    }
  }

  function definitionOf(def) {
    var module = window[def.globalName]
    if (!module || !module.manifest) throw new Error('场景缺少入口模块: ' + def.globalName)
    return module
  }

  /**
   * 加载全部 entry.js（只读清单，不加载运行体），并核对外置断言。
   * 只跑一次；重复调用返回同一个 Promise。
   */
  function ready() {
    if (entriesPromise) return entriesPromise
    entriesPromise = (async function () {
      for (var i = 0; i < SCENES.length; i += 1) {
        await loadScript(SCENES[i].entry)
        var module = definitionOf(SCENES[i])
        var problems = window.FoliaSceneDef.checkSceneManifest(module.manifest)
        if (problems.length > 0) throw new Error('[SceneRegistry] ' + SCENES[i].entry + ' 清单不合法: ' + problems.join('；'))
        if (module.manifest.id !== SCENES[i].id) {
          throw new Error('[SceneRegistry] ' + SCENES[i].entry + ' 声明的 id "' + module.manifest.id + '" 与登记的 "' + SCENES[i].id + '" 不一致')
        }
      }
      var declared = SCENES.map(function (def) { return def.id }).sort().join(',')
      var builtin = window.FoliaSceneDef.BUILTIN_SCENE_IDS.slice().sort().join(',')
      if (declared !== builtin) {
        throw new Error('[SceneRegistry] 内建场景名单 ' + declared + ' 与 BUILTIN_SCENE_IDS ' + builtin + ' 不一致')
      }
      return list()
    })()
    return entriesPromise
  }

  /** ready() 之后的场景定义列表，按 order 排序。 */
  function list() {
    return SCENES.slice()
      .sort(function (a, b) { return (numberOf(a, 'order')) - (numberOf(b, 'order')) })
      .map(function (def) { return definitionOf(def) })
  }

  function numberOf(def, field) {
    var module = window[def.globalName]
    return module && module.manifest && typeof module.manifest[field] === 'number' ? module.manifest[field] : 0
  }

  /** 按 id 取场景定义（清单必须已由 ready() 加载）。 */
  function get(id) {
    var def = byId(id)
    return def ? definitionOf(def) : null
  }

  /** 加载某个场景的全部运行体脚本（幂等）。 */
  function loadFiles(id) {
    var def = byId(id)
    if (!def) return Promise.reject(new Error('未知场景: ' + id))
    if (filesLoaded[id]) return filesLoaded[id]
    filesLoaded[id] = (async function () {
      await loadVendor(def.vendor)
      for (var i = 0; i < def.files.length; i += 1) {
        await loadScript(def.files[i])
      }
    })().catch(function (error) {
      // 失败不缓存：下次切到该场景时自动重试（与模式注册表 loadScript 的约定一致）
      delete filesLoaded[id]
      throw error
    })
    return filesLoaded[id]
  }

  /**
   * 场景 load() 的公共实现：拉运行体脚本 → 从全局取工厂函数。
   * globalName/exportName 由 entry.js 指定（如 FoliaCinemaRuntime.createCinemaRuntime）。
   */
  async function requireRuntime(id, globalName, exportName) {
    await loadFiles(id)
    var module = window[globalName]
    var factory = module && module[exportName]
    if (typeof factory !== 'function') throw new Error('场景运行体缺少工厂: ' + globalName + '.' + exportName)
    return factory
  }

  /** 选择器用：id 与名称（不读 manifest，设置窗口在 ready() 后即可画架）。 */
  function getSceneOptions() {
    return SCENES.slice()
      .sort(function (a, b) { return a.order - b.order })
      .map(function (def) { return { id: def.id, label: def.label } })
  }

  window.FoliaSceneRegistry = {
    SCENES: SCENES,
    byId: byId,
    resolveId: resolveId,
    ready: ready,
    list: list,
    get: get,
    loadFiles: loadFiles,
    requireRuntime: requireRuntime,
    getSceneOptions: getSceneOptions
  }
})()
