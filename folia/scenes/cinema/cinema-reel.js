// 片盘：移植自 folia-major cinema/cinemaReel.ts。
// 一个片盘：放映机放映的东西（歌曲封面作为纹理）以及它投进大厅的光，
// 即封面左、中、右三段平均颜色（线性色）。
(function () {
  'use strict'

  var THREE = window.THREE

  // CinemaReel：{ texture, aspect（画面宽高比）, colors（三段 THREE.Color） }。

  var SAMPLE_WIDTH = 24
  var SAMPLE_HEIGHT = 8

  /** 把饱和度略微提高，并让很暗的封面不会完全变黑。 */
  function asLight(r, g, b) {
    var color = new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace)
    var luminance = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b
    function vivid(channel) {
      return Math.max(0, luminance + (channel - luminance) * 1.3)
    }
    color.setRGB(vivid(color.r), vivid(color.g), vivid(color.b))
    if (luminance < 0.05) color.multiplyScalar(Math.sqrt(0.05 / Math.max(luminance, 0.004)))
    return color
  }

  /** 一张画面投出的光，即它左、中、右三段平均颜色（线性色）；读不到时返回 null。 */
  function thirdColors(source) {
    var canvas = document.createElement('canvas')
    canvas.width = SAMPLE_WIDTH
    canvas.height = SAMPLE_HEIGHT
    var context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return null
    context.drawImage(source, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT)
    var pixels
    try {
      pixels = context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data
    } catch (error) {
      // 没有 CORS 头的跨源封面会污染画布；它照样显示，只是用灰色光。
      console.warn('[Cinema] Cannot read the cover colours, lighting the hall in grey', error)
      return null
    }
    var third = SAMPLE_WIDTH / 3
    var sums = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    for (var y = 0; y < SAMPLE_HEIGHT; y += 1) {
      for (var x = 0; x < SAMPLE_WIDTH; x += 1) {
        var index = (y * SAMPLE_WIDTH + x) * 4
        var sum = sums[Math.min(2, Math.floor(x / third))]
        sum[0] += pixels[index]
        sum[1] += pixels[index + 1]
        sum[2] += pixels[index + 2]
      }
    }
    var count = third * SAMPLE_HEIGHT
    var colors = sums.map(function (entry) {
      return asLight(entry[0] / count, entry[1] / count, entry[2] / count)
    })
    var left = colors[0]
    var middle = colors[1]
    var right = colors[2]
    return [left, middle, right]
  }

  function greyColors() {
    return [asLight(120, 116, 110), asLight(128, 124, 118), asLight(120, 116, 110)]
  }

  function configure(texture) {
    texture.colorSpace = THREE.SRGBColorSpace
    texture.generateMipmaps = true
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.anisotropy = 4
    texture.needsUpdate = true
    return texture
  }

  /** 片头：荧幕上没有封面时显示的东西，一片柔和的暖光，片盘上什么都没有。 */
  function createLeaderReel() {
    var canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 64
    var context = canvas.getContext('2d')
    if (context) {
      var gradient = context.createRadialGradient(32, 30, 4, 32, 32, 46)
      gradient.addColorStop(0, '#8a8478')
      gradient.addColorStop(1, '#4a4640')
      context.fillStyle = gradient
      context.fillRect(0, 0, 64, 64)
    }
    return { texture: configure(new THREE.CanvasTexture(canvas)), aspect: 1, colors: greyColors() }
  }

  /** 把封面加载成片盘；加载不了时返回 null。 */
  function loadCinemaReel(url) {
    return new Promise(function (resolve) {
      var image = new Image()
      image.crossOrigin = 'anonymous'
      image.decoding = 'async'
      image.onload = function () {
        var aspect = image.naturalWidth > 0 && image.naturalHeight > 0 ? image.naturalWidth / image.naturalHeight : 1
        var colors = thirdColors(image)
        resolve({ texture: configure(new THREE.Texture(image)), aspect: aspect, colors: colors === null ? greyColors() : colors })
      }
      image.onerror = function () {
        console.warn('[Cinema] Cover failed to load; the screen keeps its current reel')
        resolve(null)
      }
      image.src = url
    })
  }

  window.FoliaCinemaReel = {
    thirdColors: thirdColors,
    createLeaderReel: createLeaderReel,
    loadCinemaReel: loadCinemaReel
  }
})()
