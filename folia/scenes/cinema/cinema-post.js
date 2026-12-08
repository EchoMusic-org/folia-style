// 影厅后处理：移植自 folia-major cinema/cinemaPost.ts。
// 影厅画完之后的镜头：影厅进入一个 4x 多重采样 target（每根栏杆、每排座位、每幅幕布边缘都干净），
// 然后它的两份模糊拷贝（半尺寸与四分之一尺寸）给出景深，四分之一尺寸的亮部模糊给出灯光的 bloom，
// 最后一趟把它们混合、加上暗角与胶片颗粒，画到画布上。
// 每个像素离焦多远来自影厅那一趟的深度与摄像机的焦点。
// alpha 是覆盖率，会一直带到画布：影厅处为 1，屏幕画面区域接近 0（cinema-scene.js），
// 于是画布下面用户自己的画面原样透出：影厅的任何东西（bloom、光束、尘埃、暗角、颗粒）都不画在它上面。
// 纯 8 位 target：着色器自己做色调映射；半浮点的多重采样 target 在 Chrome 的 ANGLE d3d11 上画出来是黑的。
(function () {
  'use strict'

  var THREE = window.THREE

  // CinemaPostFrame 一帧的参数：
  //   time      时间（颗粒动画用）
  //   grain     胶片颗粒与暗角强度
  //   vignette  暗角强度
  //   bloom     灯与屏幕的辉光强度
  //   focus     清晰的焦平面距离（米），以及离开它时模糊增长的速度 aperture

  var QUAD_VERTEX = `
varying vec2 vUv;
void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

  // uv 处的表面对焦外有多远（0 清晰 .. 1 全软），来自影厅的深度。
  var COC_GLSL = `
uniform sampler2D uDepth;
uniform mat4 uInvProj;
uniform float uFocus;
uniform float uAperture;
float cocAt(vec2 uv) {
    vec4 view = uInvProj * vec4(uv * 2.0 - 1.0, texture2D(uDepth, uv).r * 2.0 - 1.0, 1.0);
    float dist = length(view.xyz / view.w);
    return clamp(uAperture * (uFocus / max(dist, 0.05) - 1.0), 0.0, 1.0);
}
`

  // 从四个双线性取样点做 2x 盒式降采样；带 uBright 时只留下比拐点更亮的部分。
  // 带 uFromDepth（从影厅降下来的第一步）时，alpha 变成模糊量，来自深度。
  var DOWN_FRAGMENT = `
${COC_GLSL}
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uBright;
uniform float uFromDepth;
varying vec2 vUv;
void main() {
    vec4 c = texture2D(uSource, vUv + uTexel * vec2(-0.5, -0.5))
        + texture2D(uSource, vUv + uTexel * vec2(0.5, -0.5))
        + texture2D(uSource, vUv + uTexel * vec2(-0.5, 0.5))
        + texture2D(uSource, vUv + uTexel * vec2(0.5, 0.5));
    c *= 0.25;
    if (uFromDepth > 0.5) {
        c.a = 0.25 * (cocAt(vUv + uTexel * vec2(-0.5, -0.5)) + cocAt(vUv + uTexel * vec2(0.5, -0.5))
            + cocAt(vUv + uTexel * vec2(-0.5, 0.5)) + cocAt(vUv + uTexel * vec2(0.5, 0.5)));
    }
    if (uBright > 0.5) {
        float l = max(c.r, max(c.g, c.b));
        float k = smoothstep(0.55, 1.0, l);
        c = vec4(c.rgb * k * k, 1.0);
    }
    gl_FragColor = c;
}
`

  // 沿一个方向的 9 次取样高斯模糊；alpha（模糊量）也被模糊，于是近处物体的模糊会漫到
  // 它周围清晰的东西上。
  var BLUR_FRAGMENT = `
uniform sampler2D uSource;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
    vec4 c = texture2D(uSource, vUv) * 0.2042;
    c += (texture2D(uSource, vUv + uStep) + texture2D(uSource, vUv - uStep)) * 0.1802;
    c += (texture2D(uSource, vUv + uStep * 2.0) + texture2D(uSource, vUv - uStep * 2.0)) * 0.1238;
    c += (texture2D(uSource, vUv + uStep * 3.0) + texture2D(uSource, vUv - uStep * 3.0)) * 0.0663;
    c += (texture2D(uSource, vUv + uStep * 4.0) + texture2D(uSource, vUv - uStep * 4.0)) * 0.0276;
    gl_FragColor = c;
}
`

  var COMPOSITE_FRAGMENT = `
${COC_GLSL}
uniform sampler2D uSharp;
uniform sampler2D uSoft;
uniform sampler2D uSofter;
uniform sampler2D uBloom;
uniform vec2 uResolution;
uniform float uTime;
uniform float uGrain;
uniform float uVignette;
uniform float uBloomGain;
uniform sampler2D uVolume;
varying vec2 vUv;

float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

void main() {
    vec4 sharp = texture2D(uSharp, vUv);
    vec4 soft = texture2D(uSoft, vUv);
    vec4 softer = texture2D(uSofter, vUv);
    // Out of focus: the pixel's own blur, or the blur of a near thing spreading over it.
    float cover = sharp.a;
    float coc = max(cocAt(vUv), max(soft.a, softer.a * 0.9));
    vec3 c = mix(sharp.rgb, soft.rgb, smoothstep(0.02, 0.3, coc));
    c = mix(c, softer.rgb, smoothstep(0.3, 0.85, coc));
    // Bloom: added light, so it never darkens; a gentle shoulder keeps the brightest parts from clipping flat.
    vec2 bt = 0.5 / uResolution * 4.0;
    vec3 bloom = (texture2D(uBloom, vUv + vec2(bt.x, bt.y)) + texture2D(uBloom, vUv - vec2(bt.x, bt.y))
        + texture2D(uBloom, vUv + vec2(bt.x, -bt.y)) + texture2D(uBloom, vUv - vec2(bt.x, -bt.y))).rgb * 0.25 * uBloomGain;
    c = c + bloom * (1.0 - c * 0.5);
    // The light in the air (the projector's beam), already stopped at whatever the eye sees first.
    c += texture2D(uVolume, vUv).rgb;
    vec2 q = vUv - 0.5;
    q.x *= uResolution.x / uResolution.y;
    float vignette = 1.0 - uVignette * smoothstep(0.3, 1.15, length(q));
    c *= vignette;
    // Grain on a 1.5-pixel cell, weaker in the highlights as on film.
    float g = hash12(floor(gl_FragCoord.xy / 1.5) + fract(uTime * 7.13) * 917.0) - 0.5;
    c += g * uGrain * (0.35 + 0.65 * (1.0 - c)) * cover;
    // Premultiplied, and no colour beyond the coverage: the beam, the dust, the bloom and the blur add
    // nothing over the user's picture, which shows exactly as on the player page.
    gl_FragColor = vec4(min(c, vec3(cover)), cover);
}
`

  /**
   * `volume` 在影厅之后按半尺寸画空气里的光（光束），并用影厅的深度让它停在视线最先看到的东西上：
   * 它在这里拿到 uDepth、uInvProj 与 uEye。
   */
  function createCinemaPost(volume) {
    function target(samples, depth, float) {
      if (float === undefined) float = false
      return new THREE.WebGLRenderTarget(1, 1, {
        samples: samples,
        depthBuffer: depth,
        stencilBuffer: false,
        type: float ? THREE.HalfFloatType : THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false
      })
    }
    var main = target(4, true)
    main.depthTexture = new THREE.DepthTexture(1, 1)
    function depthUniforms() {
      return {
        uDepth: { value: main.depthTexture },
        uInvProj: { value: new THREE.Matrix4() },
        uFocus: { value: 14 },
        uAperture: { value: 0.1 }
      }
    }
    // 模糊拷贝保持半浮点：8 位的暗部模糊会出色带。只有多重采样主 target 是 8 位。
    var half = [target(0, false, true), target(0, false, true)]
    var quarter = [target(0, false, true), target(0, false, true)]
    var bloom = [target(0, false, true), target(0, false, true)]
    var air = target(0, false, true)
    var targets = [main, ...half, ...quarter, ...bloom, air]
    Object.assign(volume.uniforms, depthUniforms(), { uEye: { value: new THREE.Vector3() } })

    function material(fragmentShader, uniforms) {
      return new THREE.ShaderMaterial({
        vertexShader: QUAD_VERTEX,
        fragmentShader: fragmentShader,
        uniforms: uniforms,
        depthTest: false,
        depthWrite: false
      })
    }
    var down = material(DOWN_FRAGMENT, { ...depthUniforms(), uSource: { value: null }, uTexel: { value: new THREE.Vector2() }, uBright: { value: 0 }, uFromDepth: { value: 0 } })
    var blur = material(BLUR_FRAGMENT, { uSource: { value: null }, uStep: { value: new THREE.Vector2() } })
    var composite = material(COMPOSITE_FRAGMENT, {
      ...depthUniforms(),
      uSharp: { value: main.texture },
      uSoft: { value: half[0].texture },
      uSofter: { value: quarter[0].texture },
      uBloom: { value: bloom[0].texture },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 },
      uGrain: { value: 0 },
      uVignette: { value: 0 },
      uBloomGain: { value: 0 },
      uVolume: { value: air.texture }
    })

    var geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
    var quad = new THREE.Mesh(geometry, down)
    quad.frustumCulled = false
    var quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    var size = new THREE.Vector2()
    var width = 0
    var height = 0

    function pass(renderer, shader, into) {
      quad.material = shader
      renderer.setRenderTarget(into)
      renderer.render(quad, quadCamera)
    }
    function downInto(renderer, from, into, bright) {
      down.uniforms.uSource.value = from.texture
      down.uniforms.uTexel.value.set(1 / from.width, 1 / from.height)
      down.uniforms.uBright.value = bright ? 1 : 0
      down.uniforms.uFromDepth.value = from === main ? 1 : 0
      pass(renderer, down, into)
    }
    /** 把 pair[0] 经 pair[1] 原地模糊，每档之间隔 spread 个纹素。 */
    function blurPair(renderer, pair, spread) {
      blur.uniforms.uSource.value = pair[0].texture
      blur.uniforms.uStep.value.set(spread / pair[0].width, 0)
      pass(renderer, blur, pair[1])
      blur.uniforms.uSource.value = pair[1].texture
      blur.uniforms.uStep.value.set(0, spread / pair[0].height)
      pass(renderer, blur, pair[0])
    }

    function render(renderer, scene, camera, frame) {
      renderer.getDrawingBufferSize(size)
      if (size.x !== width || size.y !== height) {
        width = size.x
        height = size.y
        main.setSize(width, height)
        var halfW = Math.max(1, Math.floor(width / 2))
        var halfH = Math.max(1, Math.floor(height / 2))
        var airSized = [...half, air]
        airSized.forEach(function (item) { item.setSize(halfW, halfH) })
        var quarterSized = [...quarter, ...bloom]
        quarterSized.forEach(function (item) { item.setSize(Math.max(1, Math.floor(halfW / 2)), Math.max(1, Math.floor(halfH / 2))) })
      }
      var autoClear = renderer.autoClear
      renderer.autoClear = true
      // 以不透明清屏：只有写出 alpha 0 的表面才挖出一个洞。
      renderer.setClearColor(0x000000, 1)
      renderer.setRenderTarget(main)
      renderer.render(scene, camera)
      var injected = [down, composite, volume]
      injected.forEach(function (item) {
        item.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse)
        item.uniforms.uFocus.value = frame.focus
        item.uniforms.uAperture.value = frame.aperture
      })
      volume.uniforms.uEye.value.setFromMatrixPosition(camera.matrixWorld)
      pass(renderer, volume, air)

      downInto(renderer, main, half[0], false)
      downInto(renderer, half[0], bloom[0], true)
      blurPair(renderer, half, 1.4)
      downInto(renderer, half[0], quarter[0], false)
      blurPair(renderer, quarter, 1.6)
      blurPair(renderer, bloom, 1.5)
      blurPair(renderer, bloom, 3.2)

      composite.uniforms.uResolution.value.set(width, height)
      composite.uniforms.uTime.value = frame.time
      composite.uniforms.uGrain.value = frame.grain
      composite.uniforms.uVignette.value = frame.vignette
      composite.uniforms.uBloomGain.value = frame.bloom
      pass(renderer, composite, null)
      renderer.autoClear = autoClear
    }

    // program 的 key 带着它绘制目标的色彩空间：场景与模糊 pass 画进 target，合成 pass 画到画布，
    // 所以每个都要在对应 target 绑定时编译。
    async function compile(renderer, scene, camera) {
      var passes = new THREE.Scene()
      var shaders = [down, blur, volume]
      shaders.forEach(function (shader) { passes.add(new THREE.Mesh(geometry, shader)) })
      renderer.setRenderTarget(main)
      var intoTargets = [renderer.compileAsync(scene, camera), renderer.compileAsync(passes, quadCamera)]
      renderer.setRenderTarget(null)
      await Promise.all([...intoTargets, renderer.compileAsync(new THREE.Mesh(geometry, composite), quadCamera)])
    }

    function dispose() {
      targets.forEach(function (item) { item.dispose() })
      var gadgets = [down, blur, composite]
      gadgets.forEach(function (item) { item.dispose() })
      geometry.dispose()
    }

    return { render: render, compile: compile, dispose: dispose }
  }

  window.FoliaCinemaPost = {
    createCinemaPost: createCinemaPost
  }
})()
