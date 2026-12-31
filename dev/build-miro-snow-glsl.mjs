// 从 folia-major 提取米偌「雪夜街道」所需的街景 GLSL（NEBBIA_VS / NEBBIA_FOG_FS，含雪地与雪人分支），
// 生成插件内自包含模块 folia/modes/miro/miro-snow-glsl.js（随仓库提交、直接进发布 zip，无需 CI 联网）。
// 背景：插件 modes/nebbia/nebbia-glsl.js 是较早版本，缺少 uSnowNight/uSnowLight/snowGround/snowman 分支，
// 因此米偌单独携带一份新版街景着色器，不改共享的雾笺着色器，避免影响雾笺现有画面。
// 用法：node dev/build-miro-snow-glsl.mjs <folia-major 根目录> [上游 commit]
//   源目录也可用环境变量 FOLIA_MAJOR_DIR 给出；必须显式指定，脚本不带任何机器相关的默认路径。
//   上游修订依次取：第二个参数 / 环境变量 FOLIA_MAJOR_COMMIT / 源目录的 git HEAD；
//   源目录是不带 .git 的源码包时请手动传入，否则产物只能记下 package.json 版本号，无法精确回溯。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const majorArg = process.argv[2] || process.env.FOLIA_MAJOR_DIR
if (!majorArg) {
    console.error('用法：node dev/build-miro-snow-glsl.mjs <folia-major 根目录> [上游 commit]（或设环境变量 FOLIA_MAJOR_DIR）')
    process.exit(1)
}
const majorDir = path.resolve(majorArg)
const nebbiaDir = path.join(majorDir, 'src', 'components', 'visualizer', 'nebbia')
if (!fs.existsSync(nebbiaDir)) {
    console.error(`未找到上游雾笺源码目录：${nebbiaDir}`)
    process.exit(1)
}

function resolveUpstreamRevision() {
    const explicit = String(process.argv[3] || process.env.FOLIA_MAJOR_COMMIT || '').trim()
    if (explicit) return `commit ${explicit}`
    // 只认源目录自己的仓库：源码包若解压在别的仓库里，git 会向上找到无关仓库的 HEAD
    if (fs.existsSync(path.join(majorDir, '.git'))) {
        try {
            const head = execFileSync('git', ['-C', majorDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
            const dirty = execFileSync('git', ['-C', majorDir, 'status', '--porcelain', '--', 'src/components/visualizer/nebbia'], { encoding: 'utf8' }).trim()
            if (head) return `commit ${head}${dirty ? '（雾笺目录有未提交改动）' : ''}`
        } catch (error) { /* 没装 git 或仓库损坏：退回版本号 */ }
    }
    let version = ''
    try { version = String(JSON.parse(fs.readFileSync(path.join(majorDir, 'package.json'), 'utf8')).version || '') } catch (error) { /* 忽略 */ }
    return `commit 未记录（源目录不是 git 仓库${version ? `，package.json 版本 ${version}` : ''}）`
}
const upstreamRevision = resolveUpstreamRevision()
const OUT_FILE = path.join(ROOT, 'folia', 'modes', 'miro', 'miro-snow-glsl.js')

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex')

function extractTemplate(source, exportName) {
    const marker = `export const ${exportName} = /* glsl */ \``
    const start = source.indexOf(marker)
    if (start < 0) throw new Error(`未找到导出模板 ${exportName}`)
    const bodyStart = start + marker.length
    const end = source.indexOf('`;', bodyStart)
    if (end < 0) throw new Error(`${exportName} 模板未闭合`)
    return source.slice(bodyStart, end)
}

const commonText = fs.readFileSync(path.join(nebbiaDir, 'nebbiaSceneCommonGlsl.ts'), 'utf8')
const spotText = fs.readFileSync(path.join(nebbiaDir, 'nebbiaSpotGlsl.ts'), 'utf8')
const sceneText = fs.readFileSync(path.join(nebbiaDir, 'nebbiaSceneGlsl.ts'), 'utf8')
const shadersText = fs.readFileSync(path.join(nebbiaDir, 'nebbiaShaders.ts'), 'utf8')

const commonGlsl = extractTemplate(commonText, 'NEBBIA_SCENE_COMMON_GLSL')
const spotGlsl = extractTemplate(spotText, 'NEBBIA_SPOT_GLSL')
let sceneGlsl = extractTemplate(sceneText, 'NEBBIA_SCENE_GLSL')
    .split('${NEBBIA_SCENE_COMMON_GLSL}').join(commonGlsl)
    .split('${NEBBIA_SPOT_GLSL}').join(spotGlsl)
if (sceneGlsl.includes('${')) throw new Error('NEBBIA_SCENE_GLSL 还残留未解析的模板插值')
if (!sceneGlsl.includes('snowGround') || !sceneGlsl.includes('snowman')) {
    throw new Error('上游 NEBBIA_SCENE_GLSL 缺少雪夜分支（snowGround/snowman），请确认源码版本')
}

const nebbiaVs = extractTemplate(shadersText, 'NEBBIA_VS')

// 与上游 nebbiaShaders.ts 的 sceneUniforms / fogFs 逐字一致（去掉 TS 类型标注），拼回 fogFs(sceneUniforms(NEBBIA_SCENE_GLSL))。
// 生成后同时核对上游源码片段仍包含相同的 uniform 行与 main()，上游改动模板时在此报错提醒同步。
const sceneUniforms = (scene) => `precision highp float;
uniform vec2 uRes, uSceneShift; uniform float uTime, uBus, uNeon, uSnowNight, uDay, uSnowLight;
uniform vec3 uSky0, uSky1, uLa, uLb, uLc;
// 聚光灯：光源（远处楼底）、照到玻璃上的点、光斑半径，都在 scene 坐标；uSpotI 强度
uniform vec2 uSpotSrc, uSpotSrc2, uSpotTgt; uniform float uSpotR, uSpotI;
// 窗外画哪几样（位见 nebbiaSceneGlsl.ts 的 SCN_*）
uniform int uScenery;
// 楼群缓存（nebbiaBuildingCache.ts）：三档模糊 × 远近两层，预乘颜色；uBldOn 每档画好了没有，uBldGeo 每档 (y0, y1, 横向周期)
uniform bvec3 uBldOn; uniform sampler2D uBld0, uBld1, uBld2, uBld3, uBld4, uBld5; uniform vec3 uBldGeo[3];
in vec2 vUv; layout(location = 0) out vec4 outColor;
${scene}`
const fogFs = (uniforms) => `#version 300 es
${uniforms}
uniform float uFogB;
void main() {
  vec2 s0 = vUv + uSceneShift, q0 = vec2(s0.x * uRes.x / uRes.y, s0.y);
  outColor = vec4(scene(q0, uFogB), 1.0);
}`
if (!shadersText.includes('void main() {\n  vec2 s0 = vUv + uSceneShift, q0 = vec2(s0.x * uRes.x / uRes.y, s0.y);')) {
    throw new Error('上游 fogFs main() 模板有变化，请同步更新本生成脚本')
}
const miroFogFs = fogFs(sceneUniforms(sceneGlsl))

const inputDigest = sha256([commonText, spotText, sceneText, shadersText].join('\n---\n'))
const asLines = (text) => '[\n' + text.split('\n').map(line => '      ' + JSON.stringify(line)).join(',\n') + '\n    ].join(\'\\n\')'

const output = [
    '// 米偌雪夜街景 GLSL（由 dev/build-miro-snow-glsl.mjs 从 folia-major 提取生成，请勿手改）',
    `// 源文件：nebbiaSceneCommonGlsl.ts / nebbiaSpotGlsl.ts / nebbiaSceneGlsl.ts / nebbiaShaders.ts（输入合并 SHA-256：${inputDigest}）`,
    `// 上游 folia-major：${upstreamRevision}`,
    '// 与雾笺共享版 nebbia-glsl.js 相互独立：仅包含街景预渲染 NEBBIA_VS + NEBBIA_FOG_FS（含雪地与雪人分支）。',
    '(function () {',
    "  'use strict'",
    '',
    `  var NEBBIA_VS = ${asLines(nebbiaVs)}`,
    `  var NEBBIA_FOG_FS = ${asLines(miroFogFs)}`,
    '',
    '  window.FoliaMiroSnowGlsl = {',
    '    NEBBIA_VS: NEBBIA_VS,',
    '    NEBBIA_FOG_FS: NEBBIA_FOG_FS',
    '  }',
    '})()',
    ''
].join('\n')

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true })
fs.writeFileSync(OUT_FILE, output)
console.log(`[miro-snow-glsl] 生成完成：VS ${nebbiaVs.length} 字符、FS ${miroFogFs.length} 字符（SHA-256 ${inputDigest.slice(0, 12)}…，上游 ${upstreamRevision}）→ ${path.relative(ROOT, OUT_FILE)}`)
