// 「场景」页签的内容：移植自 folia-major scenes/settings/{SceneRow,SceneSettingsPanel,SceneWindow}.tsx 的语义。
// 场景是与歌词模式/背景并列的第三类：这里只做「关 / 各场景」的选择与场景自己的设置
// （画质、清单 settings 表、座位图、静态模式/减少动态效果的通用偏好），以及每个场景的「默认」重置。
// 场景不在样式窗口里实时预览（宿主只认播放页；与上游一致，选择器只显示名称与说明）。
(function () {
  'use strict'

  var cleanup = null

  function labelOf(label) {
    if (!label) return ''
    if (typeof label === 'string') return label
    return label['zh-CN'] || label.en || label[Object.keys(label)[0]] || ''
  }

  function release() {
    if (cleanup) {
      try { cleanup() } catch (e) { /* 忽略 */ }
      cleanup = null
    }
  }

  /** 渲染场景页（每次 renderTab 调用一次；内部自己异步等注册表就绪）。 */
  function render(colBody) {
    var Kit = window.FoliaPanelKit
    release()
    var body = Kit.el('div', 'fsw-scene-panel')
    colBody.appendChild(body)
    var alive = true

    function paint() {
      if (!alive) return
      body.innerHTML = ''
      var sceneId = window.FoliaSceneTunings.getSceneId()
      var status = window.FoliaBridge.getSceneStatus()

      // ===== 场景选择 =====
      body.appendChild(Kit.groupTitle('场景'))
      var grid = Kit.el('div', 'fsw-scene-grid')
      var noneCard = Kit.el('button', 'fsw-scene-card' + (sceneId ? '' : ' active'))
      noneCard.type = 'button'
      noneCard.appendChild(Kit.el('div', 'fsw-scene-card-title', '无场景'))
      noneCard.appendChild(Kit.el('div', 'fsw-scene-card-desc', '普通播放页（歌词样式 + 背景）'))
      noneCard.addEventListener('click', function () {
        window.FoliaBridge.setSceneId(null).then(paint)
      })
      grid.appendChild(noneCard)
      var options = window.FoliaSceneRegistry.ready ? window.FoliaSceneRegistry.list() : []
      options.forEach(function (definition) {
        var manifest = definition.manifest
        var card = Kit.el('button', 'fsw-scene-card' + (sceneId === manifest.id ? ' active' : ''))
        card.type = 'button'
        card.appendChild(Kit.el('div', 'fsw-scene-card-title', labelOf(manifest.name)))
        var desc = labelOf(manifest.description)
        if (desc) card.appendChild(Kit.el('div', 'fsw-scene-card-desc', desc))
        card.addEventListener('click', function () {
          window.FoliaBridge.setSceneId(manifest.id).then(paint)
        })
        grid.appendChild(card)
      })
      body.appendChild(grid)
      if (sceneId && status !== 'running') {
        var statusHint = Kit.el('div', 'fsw-empty-hint', status === 'failed' ? '场景加载失败，已回退为原歌词样式' : '场景在播放页加载中…')
        body.appendChild(statusHint)
      }

      // ===== 选中场景的设置 =====
      var definition = sceneId ? window.FoliaSceneRegistry.get(sceneId) : null
      if (!definition) {
        renderPrefs(body, Kit)
        return
      }
      var manifest = definition.manifest
      var id = manifest.id

      body.appendChild(Kit.groupTitle(labelOf(manifest.name) + '设置'))
      var card = Kit.el('div', 'fsw-card')
      // 画质三档（用户自己选，宿主从不自动调；换档就地换分辨率，场景不重载）
      var preset = window.FoliaSceneTunings.getQuality(id, manifest.quality.default)
      var qualityControl = Kit.segmented({
        options: [
          { value: 'low', label: '低' },
          { value: 'medium', label: '中' },
          { value: 'high', label: '高' }
        ],
        value: preset,
        onChange: function (value) { window.FoliaSceneTunings.setQuality(id, value) }
      })
      card.appendChild(Kit.row('画质', qualityControl.root, { hint: '渲染分辨率倍率' }))
      // 清单 settings 表（当前影厅是开灯/幕布两个布尔）
      var values = window.FoliaSceneTunings.getValues(id)
      ;(manifest.settings || []).forEach(function (field) {
        if (!field || field.type !== 'boolean') return
        var stored = values[field.key]
        var control = Kit.switchControl({
          value: stored === undefined ? field.defaultValue === true : stored === true,
          onChange: function (value) { window.FoliaSceneTunings.setValue(id, field.key, value) }
        })
        card.appendChild(Kit.row(labelOf(field.label) || field.key, control.root))
      })
      body.appendChild(card)

      // ===== 座位图（场景发布了视点锚点才有） =====
      if (manifest.viewpoints === 'anchors') {
        body.appendChild(Kit.groupTitle('座位'))
        var seatCard = Kit.el('div', 'fsw-card')
        var seatMap = window.FoliaSceneSeatMap.create({
          getSeats: function () { return window.FoliaSceneViewpoints.getSceneViewpoints(id) },
          getChosen: function () { return window.FoliaSceneTunings.getViewpoint(id) },
          onPick: function (seatId) {
            window.FoliaSceneTunings.setViewpoint(id, seatId)
            seatMap.refresh()
          }
        })
        seatCard.appendChild(seatMap.root)
        body.appendChild(seatCard)
        cleanup = window.FoliaSceneViewpoints.subscribeSceneViewpoints(function () {
          seatMap.refresh()
        })
      }

      // 每个场景的「默认」：清除该场景的全部设置
      var reset = Kit.el('button', 'fsw-scene-reset', '恢复默认')
      reset.type = 'button'
      reset.addEventListener('click', function () {
        window.FoliaSceneTunings.resetScene(id)
        paint()
      })
      body.appendChild(reset)

      renderPrefs(body, Kit)
    }

    // 通用偏好（所有场景共用）：静态模式 / 减少动态效果
    function renderPrefs(container, Kit) {
      container.appendChild(Kit.groupTitle('通用'))
      var prefs = window.FoliaSceneTunings.getPrefs()
      var card = Kit.el('div', 'fsw-card')
      var staticControl = Kit.switchControl({
        value: prefs.staticMode,
        onChange: function (value) { window.FoliaSceneTunings.setPrefs({ staticMode: value }) }
      })
      card.appendChild(Kit.row('静态模式', staticControl.root, { hint: '场景不采样、不演幕间' }))
      var motionControl = Kit.segmented({
        options: [
          { value: 'auto', label: '自动' },
          { value: 'on', label: '开' },
          { value: 'off', label: '关' }
        ],
        value: prefs.reducedMotion,
        onChange: function (value) { window.FoliaSceneTunings.setPrefs({ reducedMotion: value }) }
      })
      card.appendChild(Kit.row('减少动态效果', motionControl.root, { hint: '自动：跟随动画强度「平静」' }))
      container.appendChild(card)
    }

    // 注册表就绪后才能列出场景清单；失败时给出可见提示（不抛到窗口外）
    window.FoliaSceneRegistry.ready().then(paint).catch(function (error) {
      if (!alive) return
      body.innerHTML = ''
      body.appendChild(Kit.groupTitle('场景'))
      body.appendChild(Kit.el('div', 'fsw-empty-hint', '场景清单加载失败：' + (error && error.message ? error.message : error)))
    })

    return {
      destroy: function () {
        alive = false
        release()
      }
    }
  }

  window.FoliaSceneSettingsPanel = {
    render: render
  }
})()
