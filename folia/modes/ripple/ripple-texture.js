// 波纹歌词模式：歌词行窗口、背景关键词、Canvas2D 文字光栅与行布局计划 纯逻辑模块。
// IIFE 形式挂载 window.FoliaRippleTexture；不依赖 GPU。
// 布局/测量规则对齐 A:/波纹歌词复刻/index.html，并修复源 >20 词组截断为单一整句的 bug。
(function () {
  'use strict'

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v))
  }

  // ==========================================================================
  // 文本字符类别处理（兼容不支持 Unicode 属性转义的环境）
  // ==========================================================================
  var LEAD_PUNCT_RE
  try {
    // 前导空白 + 标点/符号/引号/括号
    LEAD_PUNCT_RE = /^[\s\p{P}\p{S}]+/u
  } catch (e) {
    LEAD_PUNCT_RE = /^[\s"'“”‘’（）()【】\[\]{}<>《》「」『』.,!?;:、，。！？；：…—\-~`@#$%^&*_+=|\\/]+/
  }

  var NON_CONTENT_RE
  try {
    // 空白或标点（用于判断单字补齐时寻找非空白非标点字素）
    NON_CONTENT_RE = /^[\s\p{P}]+$/u
  } catch (e) {
    NON_CONTENT_RE = /^[\s"'“”‘’（）()【】\[\]{}<>《》「」『』.,!?;:、，。！？；：…—\-~]+$/
  }

  function isContentGrapheme(g) {
    return !!g && !NON_CONTENT_RE.test(g)
  }

  // ==========================================================================
  // 1. 行时间窗口
  // ==========================================================================
  // 返回按输入顺序排列的 [{ index, line, startMs, endMs, durMs }]
  function buildLineWindows(lines) {
    var arr = Array.isArray(lines) ? lines : []
    var starts = new Array(arr.length)
    var i
    for (i = 0; i < arr.length; i++) {
      var ln = arr[i]
      var st = ln && Number(ln.startTime)
      starts[i] = ln && Number.isFinite(st) ? Math.max(0, st * 1000) : 0
    }
    var out = []
    for (var k = 0; k < arr.length; k++) {
      var line = arr[k]
      if (!line) continue
      var startMs = starts[k]
      var rawEndMs = Number(line.endTime) * 1000
      if (!Number.isFinite(rawEndMs) || rawEndMs <= startMs) rawEndMs = startMs + 2000
      var renderEndMs = Number.isFinite(line.renderHints && line.renderHints.renderEndTime)
        ? line.renderHints.renderEndTime * 1000
        : rawEndMs
      // 后续行中第一个起始时间严格大于当前行 startMs 的时间
      var nextStartMs = Infinity
      for (var j = k + 1; j < arr.length; j++) {
        if (starts[j] > startMs) { nextStartMs = starts[j]; break }
      }
      var endMs = Math.min(nextStartMs, Math.max(rawEndMs, renderEndMs))
      var durMs = endMs - startMs
      if (durMs > 0) {
        out.push({ index: k, line: line, startMs: startMs, endMs: endMs, durMs: durMs })
      }
    }
    return out
  }

  // 从后往前找第一个命中的窗口（区间左闭右开）
  function findActiveWindow(windows, tMs) {
    if (!Array.isArray(windows)) return null
    var t = Number(tMs)
    for (var i = windows.length - 1; i >= 0; i--) {
      var w = windows[i]
      if (w && w.startMs <= t && t < w.endMs) return w
    }
    return null
  }

  // 当前行样式/内容缓存 key 的稳定签名
  function getLineSignature(line) {
    if (!line || typeof line !== 'object') return '|||'
    var st = line.startTime === undefined ? '' : line.startTime
    var et = line.endTime === undefined ? '' : line.endTime
    var ft = line.fullText || ''
    var wc = Array.isArray(line.words) ? line.words.length : 0
    var wbw = line.isWordByWord ? 1 : 0
    return String(st) + '|' + String(ft) + '|' + wc + '|' + wbw + '|' + String(et)
  }

  // ==========================================================================
  // 2. 背景大字关键词
  // ==========================================================================
  function pickBgKeyword(line) {
    if (!line) return ''
    var raw = String(line.fullText || line.text || '')
    var text = raw.replace(/^\s+|\s+$/g, '')
    // 去掉前导标点/引号/括号与空白
    text = text.replace(LEAD_PUNCT_RE, '').replace(/^\s+|\s+$/g, '')
    if (!text) return ''

    function fallbackKeyword() {
      var gs = Array.from(text)
      var picked = []
      for (var i = 0; i < gs.length && picked.length < 2; i++) {
        if (!/^\s+$/.test(gs[i])) picked.push(gs[i])
      }
      return picked.join('')
    }

    var wordSeg = null
    try {
      if (typeof Intl !== 'undefined' && Intl && typeof Intl.Segmenter === 'function') {
        var segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })
        var iter = segmenter.segment(text)[Symbol.iterator]()
        var segs = []
        var hasWordLikeField = false
        var step
        while (!(step = iter.next()).done) {
          var item = step.value
          if (item && typeof item.isWordLike === 'boolean') hasWordLikeField = true
          segs.push(item)
        }
        if (hasWordLikeField) {
          for (var si = 0; si < segs.length; si++) {
            if (segs[si] && segs[si].isWordLike) { wordSeg = segs[si]; break }
          }
        }
      }
    } catch (e) {
      wordSeg = null
    }
    if (!wordSeg) return fallbackKeyword()

    var w = String(wordSeg.segment || '')
    if (!w) return fallbackKeyword()

    // 含拉丁字母或数字 → 返回完整单词
    if (/[A-Za-z0-9À-ɏ]/.test(w)) {
      var trimmedW = w.trim()
      return trimmedW || fallbackKeyword()
    }

    // 中文/表意字：保证最终字素数落在 1..5
    var gs = Array.from(w)
    var outGs = gs.length > 5 ? gs.slice(0, 5) : gs.slice()
    if (outGs.length === 0) return fallbackKeyword()
    if (outGs.length === 1) {
      // 单字词：从原文出现位置向后补齐到连续 2 个非空白非标点字素
      var baseIdx = typeof wordSeg.index === 'number' ? wordSeg.index : text.indexOf(w)
      if (!(baseIdx >= 0)) baseIdx = 0
      // 按 UTF-16 子串切出后续文本，再按字素（码点）推进
      var restGs = Array.from(text.slice(baseIdx))
      var picked = []
      for (var k = 0; k < restGs.length && picked.length < 2; k++) {
        if (isContentGrapheme(restGs[k])) picked.push(restGs[k])
      }
      if (!picked.length) picked.push(outGs[0])
      outGs = picked.slice(0, 2)
    }
    return outGs.join('')
  }

  // ==========================================================================
  // 3. 文字光栅与行布局计划
  // ==========================================================================
  var measureCtx = null

  function getDoc() {
    if (typeof document !== 'undefined' && document) return document
    if (typeof window !== 'undefined' && window && window.document) return window.document
    return null
  }

  // 模块内复用的 1×1 测量画布上下文（延迟创建，避免加载期依赖 DOM）
  function getMeasureCtx() {
    if (measureCtx) return measureCtx
    var doc = getDoc()
    if (!doc || typeof doc.createElement !== 'function') return null
    var c = doc.createElement('canvas')
    c.width = 1
    c.height = 1
    measureCtx = c.getContext('2d')
    return measureCtx
  }

  function setTextContext(ctx, fontStr, lsPx) {
    ctx.font = fontStr
    if ('letterSpacing' in ctx) ctx.letterSpacing = lsPx + 'px'
  }

  // 内置材质兜底（字段与源 SKIN_MATERIALS 完全一致）
  var DEFAULT_TEXT_MAT = {
    placeholder: 'text_line:1_1',
    layer: 1,
    pos: [0, 0],
    fontSize: 109,
    letterSpace: 0,
    opacity: 100,
    align: 1,
    rotation: 0,
    in: { id: 'sin000001', dur: 1000.0 },
    loop: { id: 'sloop000001', dur: 1000.0 },
    out: { id: 'sout000001', dur: 1000.0 }
  }
  var DEFAULT_BG_MAT = {
    placeholder: 'bg_line:1_1',
    layer: 0,
    pos: [0, 0],
    fontSize: 262,
    letterSpace: 2,
    opacity: 25,
    align: 1,
    rotation: 0,
    in: { id: 'sin000002', dur: 1000.0 },
    loop: { id: 'sloop000002', dur: 1000.0 },
    out: { id: 'sout000002', dur: 1000.0 }
  }

  function isWhitespaceSlice(s) {
    return !/\S/.test(s)
  }

  // 合并纯空白 token 并补齐间隙，使 token 区间连续覆盖 [0, fullText.length]
  // 且每个 token 至少包含 1 个非空白字符
  function normalizeTokens(fullText, rawTokens) {
    if (!rawTokens || !rawTokens.length) return []
    var merged = []
    var i
    for (i = 0; i < rawTokens.length; i++) {
      var tk = rawTokens[i]
      if (tk.e <= tk.s) continue
      var segText = fullText.slice(tk.s, tk.e)
      if (isWhitespaceSlice(segText) && merged.length > 0) {
        // 纯空白优先并入前一个 token 尾部
        merged[merged.length - 1].e = tk.e
      } else {
        merged.push({ s: tk.s, e: tk.e })
      }
    }
    // 若最前面仍是纯空白 token（后面还有内容），整体并入后一个 token 头部
    while (merged.length > 1 && isWhitespaceSlice(fullText.slice(merged[0].s, merged[0].e))) {
      var first = merged.shift()
      merged[0].s = first.s
    }
    // 间隙字符并入前一个 token 尾部；首 token 从 0 起，末 token 到全文末尾
    if (merged.length) {
      merged[0].s = 0
      for (i = 1; i < merged.length; i++) {
        merged[i - 1].e = merged[i].s
      }
      merged[merged.length - 1].e = fullText.length
    }
    // 最后过滤一遍纯空白/空区间（极端情况下全部为空白时返回空数组）
    var out = []
    for (i = 0; i < merged.length; i++) {
      var t = merged[i]
      if (t.e <= t.s) continue
      if (isWhitespaceSlice(fullText.slice(t.s, t.e))) {
        if (out.length > 0) out[out.length - 1].e = t.e
        else if (i + 1 < merged.length) merged[i + 1].s = t.s
        continue
      }
      out.push({ s: t.s, e: t.e })
    }
    if (out.length) {
      out[0].s = 0
      for (i = 1; i < out.length; i++) {
        out[i - 1].e = out[i].s
      }
      out[out.length - 1].e = fullText.length
    }
    return out
  }

  // 按 words 顺序对齐 fullText 生成 token 区间；对齐失败过多返回 null 以走字素回退
  function buildWordTokens(fullText, words) {
    var tokens = []
    var cursor = 0
    var failed = 0
    var found = 0
    for (var i = 0; i < words.length; i++) {
      var w = words[i]
      var wt = w && typeof w.text === 'string' ? w.text : ''
      if (!wt) continue
      var s = fullText.indexOf(wt, cursor)
      if (s < 0) { failed++; continue }
      var e = s + wt.length
      tokens.push({ s: s, e: e })
      cursor = e
      found++
    }
    if (!found || failed > found) return null
    return normalizeTokens(fullText, tokens)
  }

  // 字素区间回退（优先 Intl.Segmenter('zh-CN', grapheme)，否则按码点推进记录 UTF-16 区间）
  function buildGraphemeTokens(fullText) {
    var tokens = []
    var usedSegmenter = false
    try {
      if (typeof Intl !== 'undefined' && Intl && typeof Intl.Segmenter === 'function') {
        var seg = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
        var iter = seg.segment(fullText)[Symbol.iterator]()
        var step
        while (!(step = iter.next()).done) {
          var item = step.value
          if (!item || !item.segment) continue
          var st = typeof item.index === 'number' ? item.index : 0
          var en = st + item.segment.length
          if (en > st) tokens.push({ s: st, e: en })
        }
        usedSegmenter = tokens.length > 0
      }
    } catch (e) {
      tokens = []
      usedSegmenter = false
    }
    if (!usedSegmenter || tokens.length === 0) {
      tokens = []
      var chars = Array.from(fullText)
      var idx = 0
      for (var ci = 0; ci < chars.length; ci++) {
        var len = chars[ci].length
        tokens.push({ s: idx, e: idx + len })
        idx += len
      }
    }
    return normalizeTokens(fullText, tokens)
  }

  // 构建单个文字层描述（前景分段或背景大字）
  function buildLayerDesc(params) {
    var mat = params.mat
    var text = params.text
    if (!text) return null
    var isBg = !!params.isBg
    var mctx = params.mctx
    var doc = params.doc
    var layoutScale = params.layoutScale
    var fontScale = params.fontScale
    var maxRowW = params.maxRowW
    var fontWeight = params.fontWeight
    var fontFamily = params.fontFamily

    var defaultFontSize = isBg ? 262 : 109
    var matFontSize = Number.isFinite(Number(mat.fontSize)) ? Number(mat.fontSize) : defaultFontSize
    var matLetterSpace = Number.isFinite(Number(mat.letterSpace)) ? Number(mat.letterSpace) : 0

    var fontPx = Math.max(8, Math.round(matFontSize * layoutScale * fontScale))
    var fontFor = function (px) {
      return String(fontWeight) + ' ' + px + 'px ' + fontFamily
    }
    var lsFor = function (px) {
      return matLetterSpace * (px / (matFontSize || defaultFontSize))
    }
    var lsPx = lsFor(fontPx)

    // 超宽缩字：先按初始字号测量整行宽度
    setTextContext(mctx, fontFor(fontPx), lsPx)
    var fullWidth = mctx.measureText(text).width
    if (fullWidth > maxRowW && fullWidth > 0) {
      fontPx = Math.max(8, fontPx * maxRowW / fullWidth)
      lsPx = lsFor(fontPx)
      setTextContext(mctx, fontFor(fontPx), lsPx)
      fullWidth = mctx.measureText(text).width
    }

    // 候选切点（内部字符下标，严格落在 (0, text.length)）
    var rawCuts = isBg ? [] : (Array.isArray(params.cuts) ? params.cuts : [])
    var cleanCuts = []
    for (var ci = 0; ci < rawCuts.length; ci++) {
      var c = rawCuts[ci]
      if (!Number.isFinite(c)) continue
      c = Math.trunc(c)
      if (c > 0 && c < text.length) cleanCuts.push(c)
    }
    cleanCuts.sort(function (a, b) { return a - b })
    var cuts = []
    for (var ui = 0; ui < cleanCuts.length; ui++) {
      if (!cuts.length || cuts[cuts.length - 1] !== cleanCuts[ui]) cuts.push(cleanCuts[ui])
    }

    // 前缀宽度缓存（边界下标 → 像素宽）
    var xCache = new Map()
    xCache.set(0, 0)
    xCache.set(text.length, fullWidth)
    var xOf = function (pos) {
      if (xCache.has(pos)) return xCache.get(pos)
      var w = mctx.measureText(text.slice(0, pos)).width
      xCache.set(pos, w)
      return w
    }

    // 组数超过 20 时，贪心合并相邻合并后最窄的一组，直到 <= 20 组
    while (cuts.length + 1 > 20) {
      var groupCount = cuts.length + 1
      var widths = new Array(groupCount)
      for (var gi = 0; gi < groupCount; gi++) {
        var left = gi === 0 ? 0 : cuts[gi - 1]
        var right = gi === groupCount - 1 ? text.length : cuts[gi]
        widths[gi] = xOf(right) - xOf(left)
      }
      var bestJ = 0
      var bestMerged = Infinity
      for (var gj = 0; gj < groupCount - 1; gj++) {
        var mergedW = widths[gj] + widths[gj + 1]
        if (mergedW < bestMerged) {
          bestMerged = mergedW
          bestJ = gj
        }
      }
      // 删除第 bestJ 个内部切点（即合并第 bestJ 与 bestJ+1 组）
      cuts.splice(bestJ, 1)
    }

    var k = cuts.length + 1
    var boundaries = [0].concat(cuts).concat([text.length])
    var padX = Math.max(4, Math.ceil(fontPx * 0.08))
    var xPos = new Array(k + 1)
    for (var pi = 0; pi <= k; pi++) {
      xPos[pi] = padX + xOf(boundaries[pi])
    }
    var texW = Math.max(4, Math.ceil(xPos[k] + padX))
    var texH = Math.max(4, Math.ceil(fontPx * 1.42))

    // 离屏画布光栅化：整行只 fillText 一次（保留内部空格）
    var c = doc.createElement('canvas')
    c.width = texW
    c.height = texH
    var ctx = c.getContext('2d')
    if (ctx) {
      setTextContext(ctx, fontFor(fontPx), lsPx)
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      ctx.fillStyle = isBg ? params.bgCss : params.fgCss
      ctx.fillText(text, padX, texH * 0.52)
    }

    var wordPosArr = new Float32Array(80)
    for (var wi = 0; wi < k; wi++) {
      wordPosArr[wi * 4] = xPos[wi] / texW
      wordPosArr[wi * 4 + 1] = xPos[wi + 1] / texW
    }

    return {
      mat: mat,
      text: text,
      fontPx: fontPx,
      letterSpacePx: lsPx,
      posX: params.posX,
      posY: params.posY,
      layerZ: params.layerZ,
      isBg: isBg,
      wordCount: k,
      wordPosArr: wordPosArr,
      texW: texW,
      texH: texH,
      canvas: c,
      startMs: params.startMs,
      durMs: params.durMs
    }
  }

  // 生成一行歌词的分段与光栅计划
  // opts: { line, startMs, durMs, canvasW, canvasH, fontScale, fontFamily, fontWeight,
  //         fgCss, bgCss, showBgKeyword, materials? }
  function buildRowPlan(opts) {
    opts = opts || {}
    var line = opts.line || {}
    var fullText = String(line.fullText || line.text || '')
    // 空行或全空白文本直接返回空计划
    if (!fullText || !/\S/.test(fullText)) return { layers: [] }

    var W = Number(opts.canvasW)
    var H = Number(opts.canvasH)
    if (!Number.isFinite(W) || W <= 0) W = 1920
    if (!Number.isFinite(H) || H <= 0) H = 1080
    var layoutScale = Math.min(W / 1920, H / 1080)
    var maxRowW = 1920 * layoutScale * 0.7
    var fontScale = Number(opts.fontScale) || 1
    var fontFamily = (typeof opts.fontFamily === 'string' && opts.fontFamily)
      ? opts.fontFamily
      : 'sans-serif'
    var fontWeight = (opts.fontWeight === undefined || opts.fontWeight === null || opts.fontWeight === '')
      ? 900
      : opts.fontWeight
    var fgCss = opts.fgCss || '#ffffff'
    var bgCss = opts.bgCss || 'rgba(255,255,255,0.25)'
    var startMs = Number.isFinite(Number(opts.startMs)) ? Number(opts.startMs) : 0
    var durMs = Number.isFinite(Number(opts.durMs)) ? Number(opts.durMs) : 0

    var materials = Array.isArray(opts.materials)
      ? opts.materials
      : ((window.FoliaRippleShaders && Array.isArray(window.FoliaRippleShaders.materials))
        ? window.FoliaRippleShaders.materials
        : [])

    var mctx = getMeasureCtx()
    var doc = getDoc()
    if (!mctx || !doc) return { layers: [] }

    // --- token 切分（words 对齐优先，失败回退字素） ---
    var words = Array.isArray(line.words) ? line.words : []
    var tokens = null
    if (words.length) tokens = buildWordTokens(fullText, words)
    if (!tokens || !tokens.length) tokens = buildGraphemeTokens(fullText)
    if (!tokens || !tokens.length) return { layers: [] }

    // --- 初始测量：估计总宽与行数 ---
    var baseFontPx = Math.max(8, Math.round(109 * layoutScale * fontScale))
    var baseFontStr = String(fontWeight) + ' ' + baseFontPx + 'px ' + fontFamily
    setTextContext(mctx, baseFontStr, 0)

    var tokenWidths = new Array(tokens.length)
    var totalW = 0
    for (var ti = 0; ti < tokens.length; ti++) {
      var tokenText = fullText.slice(tokens[ti].s, tokens[ti].e).replace(/^\s+|\s+$/g, '')
      var tw = tokenText ? mctx.measureText(tokenText).width : 0
      tokenWidths[ti] = tw
      totalW += tw
    }

    var maxRowsByTokens = Math.min(3, Math.max(1, tokens.length))
    var nRows = Math.ceil(totalW / maxRowW)
    if (!Number.isFinite(nRows) || nRows < 1) nRows = 1
    nRows = clamp(nRows, 1, maxRowsByTokens)

    // --- 分段（1 行直接用整行；多行用 DP 在 token 边界均分宽度） ---
    var segments = []
    var m = tokens.length
    if (nRows === 1) {
      segments.push({
        tStart: 0,
        tEnd: m,
        charStart: tokens[0].s,
        charEnd: tokens[m - 1].e
      })
    } else {
      var target = totalW / nRows
      var pref = new Float64Array(m + 1)
      for (var pfi = 0; pfi < m; pfi++) pref[pfi + 1] = pref[pfi] + tokenWidths[pfi]

      var INF = Infinity
      var dp = []
      var parent = []
      var kk, ii, jj
      for (kk = 0; kk <= nRows; kk++) {
        var rowDp = new Array(m + 1)
        var rowParent = new Array(m + 1)
        for (ii = 0; ii <= m; ii++) { rowDp[ii] = INF; rowParent[ii] = -1 }
        dp.push(rowDp)
        parent.push(rowParent)
      }
      dp[0][0] = 0
      // dp[k][i] = 前 i 个 token 分 k 段的最小代价 Σ(segWidth - target)^2
      for (kk = 1; kk <= nRows; kk++) {
        var maxI = m - (nRows - kk)
        for (ii = kk; ii <= maxI; ii++) {
          var best = INF
          var bestJ = -1
          for (jj = kk - 1; jj < ii; jj++) {
            var prevCost = dp[kk - 1][jj]
            if (prevCost === INF) continue
            var segW = pref[ii] - pref[jj]
            var diff = segW - target
            var cost = prevCost + diff * diff
            if (cost < best) {
              best = cost
              bestJ = jj
            }
          }
          dp[kk][ii] = best
          parent[kk][ii] = bestJ
        }
      }

      var bounds = []
      if (dp[nRows][m] === INF) {
        // 理论上不会发生；兜底按 token 数均分
        for (var bi = 0; bi <= nRows; bi++) bounds.push(Math.floor(bi * m / nRows))
        for (var bj = 1; bj < nRows; bj++) {
          if (bounds[bj] <= bounds[bj - 1]) bounds[bj] = bounds[bj - 1] + 1
        }
        bounds[nRows] = m
      } else {
        bounds = new Array(nRows + 1)
        bounds[nRows] = m
        for (var bk = nRows; bk >= 1; bk--) {
          bounds[bk - 1] = parent[bk][bounds[bk]]
        }
      }
      for (var si = 0; si < nRows; si++) {
        var a = bounds[si]
        var b = bounds[si + 1]
        if (b <= a) continue
        segments.push({
          tStart: a,
          tEnd: b,
          charStart: tokens[a].s,
          charEnd: tokens[b - 1].e
        })
      }
    }

    // --- 每段生成 rowText 与候选切点（按 rowText 局部坐标） ---
    var rowPlans = []
    for (var rsi = 0; rsi < segments.length; rsi++) {
      var seg = segments[rsi]
      var rawSlice = fullText.slice(seg.charStart, seg.charEnd)
      var leadMatch = rawSlice.match(/^\s*/)
      var leadLen = leadMatch ? leadMatch[0].length : 0
      var rowText = rawSlice.replace(/^\s+|\s+$/g, '')
      if (!rowText) continue

      var cuts = []
      for (var bp = seg.tStart + 1; bp < seg.tEnd; bp++) {
        var local = tokens[bp].s - seg.charStart - leadLen
        if (local > 0 && local < rowText.length) cuts.push(local)
      }
      cuts.sort(function (x, y) { return x - y })
      var uniqCuts = []
      for (var ci2 = 0; ci2 < cuts.length; ci2++) {
        if (!uniqCuts.length || uniqCuts[uniqCuts.length - 1] !== cuts[ci2]) uniqCuts.push(cuts[ci2])
      }
      rowPlans.push({ rowText: rowText, cuts: uniqCuts })
    }
    if (!rowPlans.length) return { layers: [] }

    // --- 材质查找 ---
    var baseMat = null
    var mi
    for (mi = 0; mi < materials.length; mi++) {
      if (materials[mi] && materials[mi].placeholder === 'text_line:1_1') {
        baseMat = materials[mi]
        break
      }
    }
    if (!baseMat) baseMat = DEFAULT_TEXT_MAT

    var layers = []
    var N = rowPlans.length
    for (var ri = 0; ri < N; ri++) {
      var rp = rowPlans[ri]
      var mat = null
      var placeholder = 'text_line:' + N + '_' + (ri + 1)
      var mi2
      for (mi2 = 0; mi2 < materials.length; mi2++) {
        if (materials[mi2] && materials[mi2].placeholder === placeholder) {
          mat = materials[mi2]
          break
        }
      }
      var posX, posY, layerZ
      if (mat) {
        posX = (mat.pos && mat.pos[0]) || 0
        posY = (mat.pos && mat.pos[1]) || 0
        layerZ = mat.layer === undefined ? 0 : mat.layer
      } else {
        // 找不到对应占位符 → 回退 text_line:1_1，按源公式计算行距 posY
        mat = baseMat
        posX = (mat.pos && mat.pos[0]) || 0
        var baseSize = Number.isFinite(Number(mat.fontSize)) ? Number(mat.fontSize) : 109
        posY = ((N - 1) * 0.5 - ri) * (baseSize * layoutScale * 2.4 / H)
        layerZ = mat.layer === undefined ? 0 : mat.layer
      }

      var layer = buildLayerDesc({
        mat: mat,
        text: rp.rowText,
        isBg: false,
        cuts: rp.cuts,
        posX: posX,
        posY: posY,
        layerZ: layerZ,
        mctx: mctx,
        doc: doc,
        layoutScale: layoutScale,
        fontScale: fontScale,
        maxRowW: maxRowW,
        fontWeight: fontWeight,
        fontFamily: fontFamily,
        fgCss: fgCss,
        bgCss: bgCss,
        startMs: startMs,
        durMs: durMs
      })
      if (layer) layers.push(layer)
    }

    // --- 背景大字层（每句一个，文字为 pickBgKeyword） ---
    if (opts.showBgKeyword !== false) {
      var kw = pickBgKeyword(line)
      if (kw) {
        var bgMat = null
        var bmi
        for (bmi = 0; bmi < materials.length; bmi++) {
          if (materials[bmi] && materials[bmi].placeholder === 'bg_line:1_1') {
            bgMat = materials[bmi]
            break
          }
        }
        if (!bgMat) bgMat = DEFAULT_BG_MAT
        var bgPosX = (bgMat.pos && bgMat.pos[0]) || 0
        var bgPosY = (bgMat.pos && bgMat.pos[1]) || 0
        var bgLayerZ = bgMat.layer === undefined ? 0 : bgMat.layer
        var bgLayer = buildLayerDesc({
          mat: bgMat,
          text: kw,
          isBg: true,
          cuts: [],
          posX: bgPosX,
          posY: bgPosY,
          layerZ: bgLayerZ,
          mctx: mctx,
          doc: doc,
          layoutScale: layoutScale,
          fontScale: fontScale,
          maxRowW: maxRowW,
          fontWeight: fontWeight,
          fontFamily: fontFamily,
          fgCss: fgCss,
          bgCss: bgCss,
          startMs: startMs,
          durMs: durMs
        })
        if (bgLayer) layers.push(bgLayer)
      }
    }

    // 按 layerZ 升序稳定排序（bg 层 layer=0 排在最前）
    layers.sort(function (x, y) { return x.layerZ - y.layerZ })
    return { layers: layers }
  }

  window.FoliaRippleTexture = {
    buildLineWindows: buildLineWindows,
    findActiveWindow: findActiveWindow,
    getLineSignature: getLineSignature,
    pickBgKeyword: pickBgKeyword,
    buildRowPlan: buildRowPlan
  }
})()
