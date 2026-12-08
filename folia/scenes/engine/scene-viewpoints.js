// 视点发布/订阅：移植自 folia-major engine/sceneViewpoints.ts。
// 运行中的场景发布的 viewpoint 锚点（座位），给座位图用：宿主在场景加载完时发布、停止时清空
// （且只在还是该场景的才清），座位图永远不 import 场景代码。
(function () {
  'use strict'

  var NO_VIEWPOINTS = []
  var published = null
  var listeners = new Set()

  /** 设置运行中场景的视点；传 null 清空（只清自己的）。 */
  function publishSceneViewpoints(sceneId, viewpoints) {
    if (!viewpoints && (!published || published.sceneId !== sceneId)) return
    published = viewpoints ? { sceneId: sceneId, viewpoints: viewpoints } : null
    listeners.forEach(function (listener) { listener() })
  }

  /** 该场景运行期间的视点；没有时为空数组。 */
  function getSceneViewpoints(sceneId) {
    return published && published.sceneId === sceneId ? published.viewpoints : NO_VIEWPOINTS
  }

  /** 订阅变化（座位图重画用），返回退订函数。 */
  function subscribeSceneViewpoints(listener) {
    listeners.add(listener)
    return function () { listeners.delete(listener) }
  }

  window.FoliaSceneViewpoints = {
    publishSceneViewpoints: publishSceneViewpoints,
    getSceneViewpoints: getSceneViewpoints,
    subscribeSceneViewpoints: subscribeSceneViewpoints
  }
})()
