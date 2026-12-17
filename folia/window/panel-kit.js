// 设置列控件套件（vanilla DOM，复刻上游 settings kit 视觉与语义）：
// 滑条 draft-on-input / save-on-change（松手才 commit，对齐上游 useTuningDrafts gate）
// schema 渲染器：按 FoliaTunings schema（分组/键/控件类型/visibleWhen）生成整页控件
(function () {
  'use strict'

  function el(tag, className, text) {
    var node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined && text !== null) node.textContent = String(text)
    return node
  }

  function getPath(obj, path) {
    var parts = String(path).split('.')
    var cur = obj
    for (var i = 0; i < parts.length; i += 1) {
      if (cur == null || typeof cur !== 'object') return undefined
      cur = cur[parts[i]]
    }
    return cur
  }

  // 数值显示格式：unit x → x1.20 / percent → 75% / px → 24px / deg → 45° / 无 → 原值
  function formatValue(value, spec) {
    var v = Number(value)
    if (!Number.isFinite(v)) return String(value)
    var unit = spec && spec.unit
    if (unit === 'percent') return Math.round(v * 100) + '%'
    if (unit === 'x') return v.toFixed(2) + 'x'
    if (unit === 'px') return (Number.isFinite(v) ? (Math.round(v * 10) / 10) : v) + 'px'
    if (unit === 'deg') return Math.round(v) + '°'
    return spec && spec.integer ? String(Math.round(v)) : (Math.round(v * 100) / 100).toString()
  }

  // ===== 滑条：input 拖动只回调 onDraft；change（松手）回调 onCommit =====
  function slider(opts) {
    var root = el('div', 'fsw-slider')
    var input = document.createElement('input')
    input.type = 'range'
    input.min = String(opts.min)
    input.max = String(opts.max)
    input.step = String(opts.step)
    input.value = String(opts.value)
    var valueEl = el('span', 'fsw-slider-value', formatValue(opts.value, opts))
    input.addEventListener('input', function () {
      var v = Number(input.value)
      valueEl.textContent = formatValue(v, opts)
      if (opts.onDraft) opts.onDraft(v)
    })
    input.addEventListener('change', function () {
      var v = Number(input.value)
      if (opts.onCommit) opts.onCommit(v)
    })
    root.appendChild(input)
    root.appendChild(valueEl)
    return {
      root: root,
      input: input,
      setValue: function (v) {
        input.value = String(v)
        valueEl.textContent = formatValue(v, opts)
      }
    }
  }

  // ===== 开关：invert 时展示值与存储值反相（如 fume 的 disableGeometricBackground） =====
  function switchControl(opts) {
    var btn = el('button', 'fsw-switch')
    btn.type = 'button'
    function render(value) {
      var shown = opts.invert ? !value : value
      btn.classList.toggle('checked', Boolean(shown))
    }
    render(opts.value)
    btn.addEventListener('click', function () {
      var shown = opts.invert ? !opts.value : opts.value
      var next = !shown
      opts.value = opts.invert ? !next : next
      render(opts.value)
      if (opts.onChange) opts.onChange(opts.value)
    })
    return {
      root: btn,
      setValue: function (v) {
        opts.value = v
        render(v)
      }
    }
  }

  // ===== 分段 =====
  function segmented(opts) {
    var root = el('div', 'fsw-seg')
    var buttons = []
    opts.options.forEach(function (option) {
      var btn = el('button', 'fsw-seg-btn', option.label)
      btn.type = 'button'
      btn.addEventListener('click', function () {
        if (opts.value === option.value) return
        opts.value = option.value
        render(opts.value)
        if (opts.onChange) opts.onChange(option.value)
      })
      buttons.push({ btn: btn, value: option.value })
      root.appendChild(btn)
    })
    function render(value) {
      buttons.forEach(function (item) {
        item.btn.classList.toggle('active', item.value === value)
      })
    }
    render(opts.value)
    return {
      root: root,
      setValue: function (v) {
        opts.value = v
        render(v)
      }
    }
  }

  // ===== 网格选项（picture）：按数量自适应列数（spec.columns 可指定）；带 portrait 的选项画像素肖像卡片 =====
  function drawTunePortrait(canvas, character) {
    var painting = window.FoliaTunePainting
    if (!painting || !painting.paintPortrait) return
    var ctx = canvas.getContext('2d')
    if (!ctx) return
    var sheet = document.createElement('canvas')
    sheet.width = 48
    sheet.height = 48
    var art = sheet.getContext('2d')
    if (!art) return
    painting.paintPortrait(art, character)
    var crops = painting.PORTRAIT_CROPS
    var crop = crops[character === 'original' ? 'original' : 'persona']
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(sheet, crop[0], crop[1], crop[2], crop[3], 0, 0, canvas.width, canvas.height)
  }

  function picture(opts) {
    var count = opts.options.length
    var cols = opts.columns || (count <= 2 ? 2 : (count === 3 ? 3 : (count === 4 ? 4 : 5)))
    var root = el('div', 'fsw-picture cols-' + cols)
    var buttons = []
    opts.options.forEach(function (option) {
      var hasPortrait = Boolean(option.portrait)
      var btn = el('button', 'fsw-picture-btn' + (hasPortrait ? ' has-portrait' : ''))
      btn.type = 'button'
      if (hasPortrait) {
        // 设置面板里的角色卡片缩略肖像（调谐：48×48 静息帧裁 16:10，不上 Pixi 实例）
        var canvas = document.createElement('canvas')
        canvas.width = 160
        canvas.height = 100
        drawTunePortrait(canvas, option.portrait)
        btn.appendChild(canvas)
        btn.appendChild(el('span', 'fsw-picture-label', option.label))
      } else {
        btn.textContent = option.label
      }
      btn.addEventListener('click', function () {
        if (opts.value === option.value) return
        opts.value = option.value
        render(opts.value)
        if (opts.onChange) opts.onChange(option.value)
      })
      buttons.push({ btn: btn, value: option.value })
      root.appendChild(btn)
    })
    function render(value) {
      buttons.forEach(function (item) {
        item.btn.classList.toggle('active', item.value === value)
      })
    }
    render(opts.value)
    return {
      root: root,
      setValue: function (v) {
        opts.value = v
        render(v)
      }
    }
  }

  // ===== 颜色 =====
  function colorInput(opts) {
    var input = el('input', 'fsw-color')
    input.type = 'color'
    input.value = opts.value
    input.addEventListener('change', function () {
      if (opts.onChange) opts.onChange(input.value)
    })
    input.addEventListener('input', function () {
      if (opts.onDraft) opts.onDraft(input.value)
    })
    return {
      root: input,
      setValue: function (v) { input.value = v }
    }
  }

  // ===== 文本输入：change/Enter 提交 =====
  function textInput(opts) {
    var root = el('div')
    root.style.cssText = 'flex:1;min-width:0;display:flex;gap:6px;align-items:center'
    var input = el('input', 'fsw-input')
    input.type = 'text'
    input.value = opts.value || ''
    if (opts.placeholder) input.placeholder = opts.placeholder
    input.spellcheck = false
    function commit() {
      if (opts.onCommit) opts.onCommit(input.value)
    }
    input.addEventListener('change', commit)
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); commit() }
    })
    root.appendChild(input)
    if (opts.resetLabel !== undefined) {
      var reset = el('button', 'fsw-mini-btn', opts.resetLabel || '↺')
      reset.type = 'button'
      reset.title = '恢复默认'
      reset.addEventListener('click', function () {
        input.value = opts.defaultValue || ''
        commit()
      })
      root.appendChild(reset)
    }
    return {
      root: root,
      input: input,
      setValue: function (v) { input.value = v }
    }
  }

  // ===== 行（opts.below：控件独占整行排在标签下方，对齐上游 Row below / PictureGrid） =====
  function row(label, controlRoot, opts) {
    opts = opts || {}
    var root = el('div', 'fsw-row' + (opts.sub ? ' sub' : '') + (opts.below ? ' stacked' : ''))
    var labelWrap = el('div')
    // 堆叠行（标签在上、控件整行在下）标签区占满一行，提示文字不会被右侧控件挤压或重叠
    labelWrap.style.cssText = opts.below
      ? 'flex-shrink:0;max-width:100%;min-width:0'
      : 'flex-shrink:0;max-width:44%;min-width:0'
    var labelEl = el('span', 'fsw-row-label', label)
    labelWrap.appendChild(labelEl)
    if (opts.hint) {
      labelWrap.appendChild(el('div', 'fsw-row-hint', opts.hint))
    }
    root.appendChild(labelWrap)
    if (controlRoot) {
      var control = el('div', 'fsw-row-control')
      control.appendChild(controlRoot)
      root.appendChild(control)
    }
    if (opts.below) {
      var belowWrap = el('div', 'fsw-row-below')
      belowWrap.appendChild(opts.below)
      root.appendChild(belowWrap)
    }
    return root
  }

  // ===== 分组标题 =====
  function groupTitle(text) {
    return el('div', 'fsw-group-title', text)
  }

  // ===== 多选开关组：值是数组（成员为 options 的 value 子集，按 options 顺序） =====
  function multiSwitch(opts) {
    var root = el('div', 'fsw-multi')
    var value = normalizeMulti(opts.options, opts.value)
    var buttons = []
    opts.options.forEach(function (option) {
      var btn = el('button', 'fsw-multi-item')
      btn.type = 'button'
      btn.textContent = option.label
      function render() {
        btn.classList.toggle('checked', value.indexOf(option.value) >= 0)
      }
      render()
      btn.addEventListener('click', function () {
        var index = value.indexOf(option.value)
        if (index >= 0) value.splice(index, 1)
        else value.push(option.value)
        render()
        if (opts.onChange) opts.onChange(value.slice())
      })
      buttons.push({ option: option, render: render })
      root.appendChild(btn)
    })
    return {
      root: root,
      setValue: function (v) {
        value = normalizeMulti(opts.options, v)
        buttons.forEach(function (item) { item.render() })
      }
    }
  }

  function normalizeMulti(options, value) {
    var list = Array.isArray(value) ? value : []
    var out = []
    options.forEach(function (option) {
      if (list.indexOf(option.value) >= 0) out.push(option.value)
    })
    return out
  }

  // ===== schema 页渲染器 =====
  // schema: { groups:[{ title, keys:[spec] }] }，spec 来自 FoliaTunings
  // get(key) 读当前值；patch(key, value, commit) 写入（draft 或 commit）
  // 返回 { root, refresh }：refresh 重读全部控件值（外部状态变化时同步）
  function renderSchema(schema, api) {
    // 包装 patch：任何控件写值后立即重算 visibleWhen 联动行的显隐
    // （雾笺切「窗外→梦海流萤」出水面母滑条、町景切自定义视角出三场景视角等，全部即时联动）
    // 注意：原 patch 必须先存进独立变量——api 形参将被重赋值，包装闭包里若还写
    // api.patch 会引用到包装对象自身，变成无限递归爆栈（值写不进、联动也不刷新）
    var refreshVisible = null
    var originalPatch = api.patch
    api = Object.assign({}, api, {
      patch: function (key, value, commit) {
        originalPatch(key, value, commit)
        if (refreshVisible) refreshVisible()
      }
    })
    var root = el('div')
    var controls = []   // [{spec, control, rowEl, visibleWhen, invert}]
    var patchApi = {
      get: api.get,
      patch: api.patch
    }
    schema.groups.forEach(function (group) {
      root.appendChild(groupTitle(group.title))
      var card = el('div', 'fsw-card')
      group.keys.forEach(function (spec) {
        var control = null
        if (spec.type === 'slider') {
          control = slider({
            min: spec.min, max: spec.max, step: spec.step, integer: spec.integer, unit: spec.unit,
            value: getPath(api.get(), spec.key),
            onDraft: function (v) { api.patch(spec.key, v, false) },
            onCommit: function (v) { api.patch(spec.key, v, true) }
          })
        } else if (spec.type === 'switch') {
          control = switchControl({
            value: getPath(api.get(), spec.key), invert: spec.invert,
            onChange: function (v) { api.patch(spec.key, v, true) }
          })
        } else if (spec.type === 'segmented') {
          control = segmented({
            options: spec.options, value: getPath(api.get(), spec.key),
            onChange: function (v) { api.patch(spec.key, v, true) }
          })
        } else if (spec.type === 'picture') {
          control = picture({
            options: spec.options, columns: spec.columns, value: getPath(api.get(), spec.key),
            onChange: function (v) { api.patch(spec.key, v, true) }
          })
        } else if (spec.type === 'color') {
          control = colorInput({
            value: getPath(api.get(), spec.key),
            onDraft: function (v) { api.patch(spec.key, v, false) },
            onChange: function (v) { api.patch(spec.key, v, true) }
          })
        } else if (spec.type === 'multi') {
          // 多选开关组（值是数组，如雾笺的 appear/fade/layouts/scenery）：每项一个小开关
          control = multiSwitch({
            options: spec.options,
            value: getPath(api.get(), spec.key),
            onChange: function (v) { api.patch(spec.key, v, true) }
          })
        }
        if (!control) return
        var rowEl = spec.below
          ? row(spec.label, null, { sub: spec.sub, hint: spec.hint, below: control.root })
          : row(spec.label, control.root, { sub: spec.sub, hint: spec.hint })
        card.appendChild(rowEl)
        controls.push({ spec: spec, control: control, rowEl: rowEl })
      })
      root.appendChild(card)
      if (group.footer) root.appendChild(el('div', 'fsw-group-foot', group.footer))
    })

    function refreshVisibleImpl() {
      var current = api.get()
      controls.forEach(function (item) {
        var vw = item.spec.visibleWhen
        var show = true
        if (vw) {
          // eq：等于才显示；neq：不等于才显示（如雾笺的颠簸在水族箱时隐藏）
          var actual = getPath(current, vw.key)
          show = vw.neq !== undefined ? actual !== vw.neq : actual === vw.eq
        }
        item.rowEl.style.display = show ? '' : 'none'
        // 值同步（外部 reset 等）
        var v = getPath(current, item.spec.key)
        if (item.control.setValue && v !== undefined) item.control.setValue(v)
      })
    }
    refreshVisible = refreshVisibleImpl
    refreshVisibleImpl()
    return { root: root, refresh: refreshVisibleImpl }
  }

  window.FoliaPanelKit = {
    el: el,
    row: row,
    groupTitle: groupTitle,
    slider: slider,
    switchControl: switchControl,
    segmented: segmented,
    picture: picture,
    colorInput: colorInput,
    textInput: textInput,
    renderSchema: renderSchema,
    formatValue: formatValue
  }
})()
