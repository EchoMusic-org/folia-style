// 场景设置持久化：移植自 folia-major settings/useSceneSettingsStore.ts + useSoundTracingStore.ts 的语义。
// 不复用 runtime/tunings.js：那边是「每个 id 一份 schema、按 key 落 localStorage」，
// 场景这边是「一个场景一份 {quality, viewpoint, values}」，形状不同，硬套要改 tunings 核心。
// localStorage 键加 folia- 前缀（与宿主同源，避免与宿主自己的键冲突）：
//   folia-scene-id     选中的场景 id（缺省/null = 不用场景）
//   folia-scene-options  { [sceneId]: { quality?, viewpoint?, values? } }
//   folia-scene-prefs    { staticMode, reducedMotion: 'auto'|'on'|'off' }
// 写入时做净化：非法 id / 非法画质 / 非 string|number|boolean 的值一律丢弃；传 undefined 等于清除。
(function () {
  'use strict'

  var KEY_ID = 'folia-scene-id'
  var KEY_OPTIONS = 'folia-scene-options'
  var KEY_PREFS = 'folia-scene-prefs'
  var QUALITY_PRESETS = ['low', 'medium', 'high']
  var observers = new Set()

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key)
      if (!raw) return fallback
      var parsed = JSON.parse(raw)
      return parsed === null || parsed === undefined ? fallback : parsed
    } catch (e) {
      return fallback
    }
  }

  function writeJson(key, value) {
    try {
      if (value === null || value === undefined) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify(value))
    } catch (e) { /* 存储失败不影响内存态 */ }
    notify()
  }

  function notify() {
    observers.forEach(function (listener) {
      try { listener() } catch (e) { /* 单个订阅失败不阻塞其它 */ }
    })
  }

  function isSceneId(value) {
    return window.FoliaSceneDef.isSceneId(value)
  }

  function sanitizeValue(value) {
    var type = typeof value
    if (type === 'string' || type === 'number' || type === 'boolean') return value
    return undefined
  }

  function sanitizeOptions(raw) {
    var output = {}
    if (typeof raw !== 'object' || raw === null) return output
    Object.keys(raw).forEach(function (sceneId) {
      if (!isSceneId(sceneId)) return
      var entry = raw[sceneId]
      if (typeof entry !== 'object' || entry === null) return
      var clean = {}
      if (QUALITY_PRESETS.indexOf(entry.quality) >= 0) clean.quality = entry.quality
      if (typeof entry.viewpoint === 'string' && entry.viewpoint !== '') clean.viewpoint = entry.viewpoint
      if (typeof entry.values === 'object' && entry.values !== null) {
        var values = {}
        Object.keys(entry.values).forEach(function (key) {
          var value = sanitizeValue(entry.values[key])
          if (value !== undefined) values[key] = value
        })
        clean.values = values
      }
      if (Object.keys(clean).length > 0) output[sceneId] = clean
    })
    return output
  }

  function sanitizePrefs(raw) {
    var prefs = { staticMode: false, reducedMotion: 'auto' }
    if (typeof raw === 'object' && raw !== null) {
      prefs.staticMode = raw.staticMode === true
      if (raw.reducedMotion === 'on' || raw.reducedMotion === 'off') prefs.reducedMotion = raw.reducedMotion
    }
    return prefs
  }

  function getSceneId() {
    var id = null
    try { id = localStorage.getItem(KEY_ID) } catch (e) { /* 忽略 */ }
    return isSceneId(id) && window.FoliaSceneRegistry.resolveId(id) ? id : null
  }

  function setSceneId(id) {
    try {
      if (id && isSceneId(id)) localStorage.setItem(KEY_ID, id)
      else localStorage.removeItem(KEY_ID)
    } catch (e) { /* 忽略 */ }
    notify()
  }

  function getOptions(sceneId) {
    var all = sanitizeOptions(readJson(KEY_OPTIONS, {}))
    return all[sceneId] || {}
  }

  function patchOptions(sceneId, patch) {
    if (!isSceneId(sceneId)) return
    var all = sanitizeOptions(readJson(KEY_OPTIONS, {}))
    var next = Object.assign({}, all[sceneId] || {}, patch || {})
    // undefined 等于清除该字段；清空后的场景整条移除
    Object.keys(next).forEach(function (key) {
      if (next[key] === undefined) delete next[key]
    })
    if (Object.keys(next).length > 0) all[sceneId] = next
    else delete all[sceneId]
    writeJson(KEY_OPTIONS, Object.keys(all).length > 0 ? all : null)
  }

  function getQuality(sceneId, fallback) {
    var options = getOptions(sceneId)
    return QUALITY_PRESETS.indexOf(options.quality) >= 0 ? options.quality : fallback
  }

  function setQuality(sceneId, preset) {
    patchOptions(sceneId, { quality: QUALITY_PRESETS.indexOf(preset) >= 0 ? preset : undefined })
  }

  function getViewpoint(sceneId) {
    var options = getOptions(sceneId)
    return typeof options.viewpoint === 'string' ? options.viewpoint : null
  }

  function setViewpoint(sceneId, viewpoint) {
    patchOptions(sceneId, { viewpoint: typeof viewpoint === 'string' && viewpoint !== '' ? viewpoint : undefined })
  }

  function getValues(sceneId) {
    var options = getOptions(sceneId)
    return options.values || {}
  }

  function setValue(sceneId, key, value) {
    var values = Object.assign({}, getValues(sceneId))
    var clean = sanitizeValue(value)
    if (clean === undefined) delete values[key]
    else values[key] = clean
    patchOptions(sceneId, { values: Object.keys(values).length > 0 ? values : undefined })
  }

  /** 清除某个场景的全部设置（「默认」按钮）。 */
  function resetScene(sceneId) {
    patchOptions(sceneId, { quality: undefined, viewpoint: undefined, values: undefined })
  }

  function getPrefs() {
    return sanitizePrefs(readJson(KEY_PREFS, null))
  }

  function setPrefs(patch) {
    var next = Object.assign({}, getPrefs(), patch || {})
    writeJson(KEY_PREFS, sanitizePrefs(next))
  }

  /** 变化订阅（写入后广播），返回退订函数。 */
  function subscribe(listener) {
    observers.add(listener)
    return function () { observers.delete(listener) }
  }

  window.FoliaSceneTunings = {
    getSceneId: getSceneId,
    setSceneId: setSceneId,
    getOptions: getOptions,
    getQuality: getQuality,
    setQuality: setQuality,
    getViewpoint: getViewpoint,
    setViewpoint: setViewpoint,
    getValues: getValues,
    setValue: setValue,
    resetScene: resetScene,
    getPrefs: getPrefs,
    setPrefs: setPrefs,
    subscribe: subscribe
  }
})()
