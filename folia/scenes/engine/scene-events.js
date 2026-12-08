// 场景事件总线：移植自 folia-major engine/sceneEvents.ts。
// ctx.on 的监听、ctx.settings.onChange 这类挂在宿主外面的订阅都记在这里，场景停下时一起放掉；
// 场景的回调抛错就交给 fail（回到用户的歌词样式），之后不再调这个场景的任何回调。
(function () {
  'use strict'

  function createSceneEventBus(fail) {
    var disposed = false
    var listeners = new Map()
    var releases = new Set()

    function guard(fn) {
      return function () {
        if (disposed) return
        try {
          fn.apply(null, arguments)
        } catch (error) {
          fail(error)
        }
      }
    }

    return {
      on: function (type, fn) {
        var set = listeners.get(type)
        if (!set) {
          set = new Set()
          listeners.set(type, set)
        }
        set.add(fn)
        return function () { set.delete(fn) }
      },
      emit: function (type, event) {
        var set = listeners.get(type)
        if (!set) return
        var snapshot = Array.from(set)
        for (var i = 0; i < snapshot.length; i += 1) {
          if (disposed) return
          guard(snapshot[i])(event)
        }
      },
      guard: guard,
      track: function (release) {
        if (disposed) {
          release()
          return function () {}
        }
        var released = false
        function once() {
          if (released) return
          released = true
          releases.delete(once)
          release()
        }
        releases.add(once)
        return once
      },
      dispose: function () {
        disposed = true
        listeners.clear()
        Array.from(releases).forEach(function (release) { release() })
      }
    }
  }

  window.FoliaSceneEvents = {
    createSceneEventBus: createSceneEventBus
  }
})()
