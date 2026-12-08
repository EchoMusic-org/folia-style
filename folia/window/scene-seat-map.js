// 座位图：移植自 folia-major scenes/settings/SeatMap.tsx（React → 原生 DOM）。
// 通用组件：只读视点锚点（eye 的 x/z 定位置、lookAt 的 z 判银幕在哪一侧），从不 import 场景代码。
// 俯视座位、上方一条银幕线；已占座位灰且不可点；最佳座位描边；当前坐的座位填充。
(function () {
  'use strict'

  function mean(values) {
    var sum = 0
    for (var i = 0; i < values.length; i += 1) sum += values[i]
    return sum / Math.max(1, values.length)
  }

  /**
   * options: { getSeats() → viewpoint 锚点数组, getChosen() → 座位 id|null, onPick(id) }
   * 返回 { root, refresh, destroy }。
   */
  function create(options) {
    var root = document.createElement('div')
    root.className = 'fsw-seat-map'

    function seatName(seat) {
      return seat.row && seat.number !== undefined ? seat.row + ' 排 ' + seat.number + ' 号' : seat.id
    }

    function render() {
      root.innerHTML = ''
      var seats = options.getSeats() || []
      if (!seats.length) {
        var hint = document.createElement('div')
        hint.className = 'fsw-empty-hint'
        hint.textContent = '场景运行后显示座位图'
        root.appendChild(hint)
        return
      }
      var i
      var xs = []
      var zs = []
      var lookZ = []
      for (i = 0; i < seats.length; i += 1) {
        xs.push(seats[i].eye[0])
        zs.push(seats[i].eye[2])
        lookZ.push(seats[i].lookAt ? seats[i].lookAt[2] : 0)
      }
      var minX = Math.min.apply(null, xs)
      var minZ = Math.min.apply(null, zs)
      var spanX = Math.max.apply(null, xs) - minX || 1
      var spanZ = Math.max.apply(null, zs) - minZ || 1
      // 银幕在座位看向的方向；放在图的上方。
      var screenAtSmallZ = mean(lookZ) < mean(zs)
      // 座位占相邻间距的大部分宽度。
      var sorted = xs.slice().sort(function (a, b) { return a - b })
      var gaps = []
      for (i = 1; i < sorted.length; i += 1) {
        var gap = sorted[i] - sorted[i - 1]
        if (gap > 1e-3) gaps.push(gap)
      }
      var size = Math.min(8, ((gaps.length ? Math.min.apply(null, gaps) : spanX) / spanX) * 80)
      var chosen = options.getChosen()
      var sitting = null
      if (chosen) {
        for (i = 0; i < seats.length; i += 1) {
          if (seats[i].id === chosen && !seats[i].occupied) { sitting = chosen; break }
        }
      }
      if (!sitting) {
        for (i = 0; i < seats.length; i += 1) {
          if (seats[i].preferred) { sitting = seats[i].id; break }
        }
      }

      var screenLine = document.createElement('div')
      screenLine.className = 'fsw-seat-screen-line'
      var screenLabel = document.createElement('div')
      screenLabel.className = 'fsw-seat-screen-label'
      screenLabel.textContent = '银幕'
      root.appendChild(screenLine)
      root.appendChild(screenLabel)

      var boxWrap = document.createElement('div')
      boxWrap.className = 'fsw-seat-box-wrap'
      var box = document.createElement('div')
      box.className = 'fsw-seat-box'
      box.style.paddingBottom = ((spanZ / spanX) * 100) + '%'
      box.setAttribute('role', 'group')
      box.setAttribute('aria-label', '座位')
      for (i = 0; i < seats.length; i += 1) {
        var seat = seats[i]
        var left = ((seat.eye[0] - minX) / spanX) * 100
        var depth = (seat.eye[2] - minZ) / spanZ
        var top = (screenAtSmallZ ? depth : 1 - depth) * 100
        var isChosen = seat.id === sitting
        var label = seatName(seat) + (seat.occupied ? ' · 已占' : '') + (seat.preferred ? ' · 最佳' : '')
        var btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'fsw-seat' + (isChosen ? ' chosen' : '') + (seat.occupied ? ' taken' : '') + (seat.preferred ? ' preferred' : '')
        btn.disabled = Boolean(seat.occupied)
        btn.title = label
        btn.setAttribute('aria-label', label)
        btn.setAttribute('aria-pressed', isChosen ? 'true' : 'false')
        btn.style.left = left + '%'
        btn.style.top = top + '%'
        btn.style.width = size + '%'
        btn.dataset.seatId = seat.id
        btn.addEventListener('click', function (event) {
          var id = event.currentTarget.dataset.seatId
          if (options.onPick) options.onPick(id)
        })
        box.appendChild(btn)
      }
      boxWrap.appendChild(box)
      root.appendChild(boxWrap)

      var legend = document.createElement('div')
      legend.className = 'fsw-seat-legend'
      ;[
        { cls: 'accent', text: '你的座位' },
        { cls: 'preferred', text: '最佳' },
        { cls: 'taken', text: '已占' }
      ].forEach(function (entry) {
        var item = document.createElement('span')
        var swatch = document.createElement('i')
        swatch.className = 'sw ' + entry.cls
        item.appendChild(swatch)
        item.appendChild(document.createTextNode(entry.text))
        legend.appendChild(item)
      })
      root.appendChild(legend)
    }

    render()
    return {
      root: root,
      refresh: render,
      destroy: function () {
        while (root.firstChild) root.removeChild(root.firstChild)
      }
    }
  }

  window.FoliaSceneSeatMap = {
    create: create
  }
})()
