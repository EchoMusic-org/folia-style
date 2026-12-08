// 场景契约：插件版 folia-major src/components/scenes/definition.ts。
// 场景作者只依赖这个文件（和可选的 kit/）：一个场景 = 一份纯数据的清单 + 第一次显示时才加载的运行体。
// 与上游的差异：插件没有模组/数据包，id 只有内建裸 id（^[a-z][a-z0-9-]*$），不再有 mod:/pkg: 前缀。
// 其余约定保持不变：坐标单位是米、Y 朝上、右手系；听者与摄像机分开；契约里没有 three.js 与 React，
// 场景只拿到一个盒子（ctx.container），怎么画都行；清单是纯数据，能原样写成 JSON。
//
// @typedef {Object} SceneManifest
// @property {1} format 包文件格式版本
// @property {string} engine 要求的场景接口版本范围（如 '^1.0'）
// @property {string} id 场景 id
// @property {string} version 场景自己的版本
// @property {Object} name 多语言名称 { 'zh-CN': '影厅', en: 'Cinema' }
// @property {Object} [description] 多语言描述
// @property {string} [preview] 选择器里的图
// @property {number} [order] 排序
// @property {Array<{id:string,aspect:number,occludable?:boolean,tone?:'dark'|'light'}>} [surfaces]
// @property {{style:'none'|'overlay'|{surface:string},exclude?:string[]}} lyrics
// @property {{host:'none'|'behind'|{surface:string},exclude?:string[]}} background
// @property {'anchors'|'none'} [viewpoints]
// @property {{acoustics:'mesh'|'none',music:'speakers'|'off'}} [sound]
// @property {{presets:Object<string,Object<string,number|boolean>>,default:'low'|'medium'|'high'}} quality
// @property {Array<Object>} [settings] 场景设置表（与 FoliaTunings 的 schema 同形状）
//
// @typedef {Object} SceneContext 宿主交给场景的全部输入（见 scene-host.js 组装）：
//   container / manifest / host{kind,staticMode,reducedMotion} / song{song(),handoff()}
//   / lyrics{lines(),lineIndex(),phase(),nextLineIn()} / music{power(),bands(),beat(),character()}
//   / player{paused(),lyricTime()} / input{look()} / display{isDaylight(),showText(),lyricsFontScale()}
//   / settings{get(),onChange()} / quality{preset(),get(),onChange()}
//   / anchors{add(),list()} / surfaces{place(),sample()} / viewpoints{chosen()}
//   / sound / on() / ready() / log
//
// @typedef {Object} SceneRuntime 运行体：frame({dt,now}) 每帧一次、resize?({width,height,dpr})、
//   dispose() 必填。SceneFactory = function (ctx) → SceneRuntime | Promise<SceneRuntime>。
//   SceneDefinition = { manifest, load() → Promise<SceneFactory> }，load 第一次显示时才调。
//   SceneAnchor 联合类型（kind）：surface / viewpoint / speaker / emitter / lyricPlace / path / slot。
//   SceneEvents 八类：songChange / blendStart / lineChange / phaseChange / play / pause / seek / queueEnd。
(function () {
  'use strict'

  // 场景接口的版本。清单的 engine 写它能用的范围，比如 '^1.0'；1.x 之内接口只增不改。
  var SCENE_ENGINE_VERSION = '1.0.0'
  // 内建场景名单：目录/清单不一致时注册表在启动时抛错（与上游 assertBuiltinSceneList 同义）
  var BUILTIN_SCENE_IDS = ['cinema']
  var QUALITY_PRESETS = ['low', 'medium', 'high']

  /** 插件场景 id：小写字母开头，允许数字与连字符。 */
  function isSceneId(value) {
    return typeof value === 'string' && /^[a-z][a-z0-9-]*$/.test(value)
  }

  /** 宿主读得懂的 engine 范围：主版本是 1。 */
  function engineRangeFits(range) {
    return typeof range === 'string' && /^[\^~]?1(\.\d+){0,2}$/.test(range.trim())
  }

  /** 摆放方式：字符串关键字之一，或 { surface } 对象。 */
  function isPlacement(value, words) {
    if (typeof value === 'string') return words.indexOf(value) >= 0
    return typeof value === 'object' && value !== null && typeof value.surface === 'string'
  }

  /**
   * 清单哪里不对，返回问题句子数组；空数组表示宿主可用。
   * 内建场景走同一个校验入口（与上游 checkSceneManifest 同义）。
   */
  function checkSceneManifest(manifest) {
    if (typeof manifest !== 'object' || manifest === null) return ['清单不是对象']
    var problems = []
    if (manifest.format !== 1) problems.push('format ' + String(manifest.format) + ' 不是 1')
    if (!engineRangeFits(manifest.engine)) problems.push('engine "' + String(manifest.engine) + '" 与 ' + SCENE_ENGINE_VERSION + ' 不兼容')
    if (typeof manifest.id !== 'string' || manifest.id === '') problems.push('id 缺失')
    else if (!isSceneId(manifest.id)) problems.push('id "' + manifest.id + '" 不是内建场景 id 格式')
    if (typeof manifest.version !== 'string' || manifest.version === '') problems.push('version 缺失')
    if (typeof manifest.name !== 'object' || manifest.name === null) problems.push('name 缺失')
    if (!manifest.lyrics || !isPlacement(manifest.lyrics.style, ['none', 'overlay'])) problems.push('lyrics 不是 { style }')
    if (!manifest.background || !isPlacement(manifest.background.host, ['none', 'behind'])) problems.push('background 不是 { host }')

    var surfaces = manifest.surfaces || []
    var surfaceIds = {}
    for (var i = 0; i < surfaces.length; i += 1) {
      var surface = surfaces[i]
      surfaceIds[surface.id] = true
      if (surface.tone !== undefined && surface.tone !== 'dark' && surface.tone !== 'light') {
        problems.push('surface "' + surface.id + '" 的 tone 只能是 dark 或 light')
      }
    }
    var placements = [manifest.lyrics && manifest.lyrics.style, manifest.background && manifest.background.host]
    for (var p = 0; p < placements.length; p += 1) {
      var placement = placements[p]
      if (typeof placement === 'object' && placement !== null && !surfaceIds[placement.surface]) {
        problems.push('surface "' + placement.surface + '" 不在 surfaces 里')
      }
    }

    var quality = manifest.quality
    var presets = quality && quality.presets
    if (!presets || !presets.low || !presets.medium || !presets.high || !presets[quality.default]) {
      problems.push('quality 需要 low、medium、high 三档，default 在其中')
    }

    // 设置表：key 必须唯一（面板按 key 存值，重复会互相覆盖）
    var settings = manifest.settings || []
    var seenKeys = {}
    for (var k = 0; k < settings.length; k += 1) {
      var key = settings[k] && settings[k].key
      if (typeof key !== 'string' || key === '') problems.push('settings[' + k + '] 缺少 key')
      else if (seenKeys[key]) problems.push('settings 里 key "' + key + '" 重复')
      else seenKeys[key] = true
    }
    return problems
  }

  /** 恒等函数：让 entry.js 的写法与上游 defineScene 一致。 */
  function defineScene(definition) {
    return definition
  }

  window.FoliaSceneDef = {
    SCENE_ENGINE_VERSION: SCENE_ENGINE_VERSION,
    BUILTIN_SCENE_IDS: BUILTIN_SCENE_IDS,
    QUALITY_PRESETS: QUALITY_PRESETS,
    isSceneId: isSceneId,
    engineRangeFits: engineRangeFits,
    checkSceneManifest: checkSceneManifest,
    defineScene: defineScene
  }
})()
