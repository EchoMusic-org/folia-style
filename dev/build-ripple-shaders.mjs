// 构建期生成 folia/modes/ripple/ripple-shaders.js：
// 从 A:/波纹歌词复刻/index.html（原生 JS + WebGPU 波纹歌词复刻页）中纯文本提取
// WGSL 公共段/效果着色器源码、片元入口元数据、背景 LUT、皮肤材质与调色板预设，
// 序列化成可在经典脚本中直接加载的 window.FoliaRippleShaders。
// 产物入库（发布 zip 整个 folia/ 目录，CI 不跑本脚本）；源文件哈希已钉死，源变更需人工核对后重跑，不要手工编辑产物。
// 用法：node plugins/folia-style/dev/build-ripple-shaders.mjs [源 HTML 路径] [--verify] [--allow-source-mismatch]
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const DEFAULT_SOURCE_HTML = 'A:/波纹歌词复刻/index.html';
const SOURCE_SHA256 = '7746ed76f7d1423cbab9e795f3ccb24ba94cfef60b214b0e5c9af600fc9dad6a';
const EXPECTED_SKIN_PLACEHOLDERS = [
    'text_line:1_1',
    'text_line:2_1',
    'text_line:2_2',
    'text_line:3_1',
    'text_line:3_2',
    'text_line:3_3',
    'bg_line:1_1',
];
const EXPECTED_SOURCE_KEYS = [
    'AudioVisualizerEffect',
    'sin000001',
    'sin000002',
    'sloop000001',
    'sloop000002',
    'sout000001',
    'sout000002',
];
const EXPECTED_WGSL_TOTAL_LENGTH = 378725;
const EXPECTED_PALETTE_IDS = ['purple', 'blue', 'orange', 'green', 'pink'];
const EXPECTED_PALETTE_COLORS = [
    ['#8f6bf2', '#c9b3ff', '#241b52'], // 星黛紫
    ['#4c8dff', '#a8d8ff', '#10284d'], // 冰川蓝
    ['#ff7a45', '#ffc59e', '#3b1622'], // 落日橙
    ['#35c79a', '#a5f2d2', '#0d2e2a'], // 翡翠绿
    ['#ef5da8', '#ffc2e2', '#33142b'], // 玫瑰粉
];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = path.join(ROOT, 'folia', 'modes', 'ripple', 'ripple-shaders.js');

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** 解析命令行参数：第一个非 flag 参数为源 HTML 路径，未给出时读环境变量再退回默认路径。 */
function parseCliArgs(argv) {
    const allowedFlags = new Set(['--verify', '--allow-source-mismatch']);
    const flags = new Set();
    const positional = [];
    for (const arg of argv) {
        if (arg.startsWith('-')) {
            if (!allowedFlags.has(arg)) throw new Error(`未知参数：${arg}`);
            flags.add(arg);
            continue;
        }
        positional.push(arg);
    }
    if (positional.length > 1) {
        throw new Error(`只能指定一个源 HTML 路径，收到多余参数：${positional.slice(1).join(' ')}`);
    }
    return {
        verifyOnly: flags.has('--verify'),
        allowSourceMismatch: flags.has('--allow-source-mismatch'),
        sourcePath: positional[0] || process.env.RIPPLE_SOURCE_HTML || DEFAULT_SOURCE_HTML,
    };
}

// 连续二维 simplex 噪声（标准 Ashima 实现，WGSL f32 下连续无晶格断点）
const SNOISE_FIX_HELPER_WGSL = [
    '// 连续二维 simplex 噪声：替代 .cso 反编译后在晶格边界产生阶跃失真的两段内联噪声块',
    'fn srMod289v3(x: vec3<f32>) -> vec3<f32> { return x - floor(x * (1.0 / 289.0)) * 289.0; }',
    'fn srMod289v2(x: vec2<f32>) -> vec2<f32> { return x - floor(x * (1.0 / 289.0)) * 289.0; }',
    'fn srPermute(v: vec3<f32>) -> vec3<f32> { return srMod289v3(((v * 34.0) + 1.0) * v); }',
    'fn snoiseRipple(v: vec2<f32>) -> f32 {',
    '  let C = vec4<f32>(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);',
    '  var i = floor(v + vec2<f32>(dot(v, C.yy)));',
    '  let x0 = v - i + vec2<f32>(dot(i, C.xx));',
    '  let i1 = select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), x0.x > x0.y);',
    '  var x12 = vec4<f32>(x0.x, x0.y, x0.x, x0.y) + vec4<f32>(C.x, C.x, C.z, C.z);',
    '  x12 = vec4<f32>(x12.x - i1.x, x12.y - i1.y, x12.z, x12.w);',
    '  i = srMod289v2(i);',
    '  let p = srPermute(srPermute(vec3<f32>(i.y) + vec3<f32>(0.0, i1.y, 1.0)) + vec3<f32>(i.x) + vec3<f32>(0.0, i1.x, 1.0));',
    '  var m = max(vec3<f32>(0.5) - vec3<f32>(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), vec3<f32>(0.0));',
    '  m = m * m; m = m * m;',
    '  let x = 2.0 * fract(p * C.www) - 1.0;',
    '  let h = abs(x) - 0.5;',
    '  let ox = floor(x + vec3<f32>(0.5));',
    '  let a0 = x - ox;',
    '  m = m * (1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h));',
    '  let g = vec3<f32>(a0.x * x0.x + h.x * x0.y, a0.y * x12.x + h.y * x12.y, a0.z * x12.z + h.z * x12.w);',
    '  return 130.0 * dot(m, g);',
    '}',
].join('\n');

/**
 * 修复源背景着色器 AudioVisualizerEffect 的直线色彩断层：
 * 源从 .cso 静态反编译内联的两段 simplex 噪声存在 mod/hash 翻译与精度缺陷，输出在三角晶格边界跳变
 * （实测单步跳变达 0.8/1.0，正常 <0.04），经域扭曲与 LUT 映射后在画面形成多边形直线折痕。
 * 用同输入、同输出量纲的连续标准 simplex 替换两段块：
 *  - 块1（_val131.._val186）：输入 r4.zw，原输出 r0.z = dot*65+0.5 = snoise*0.5+0.5（后段仅 r0.z 活跃读取）；
 *  - 块2（_val316.._val370）：输入 v2*20，原输出 r0.y = dot(m,g) = snoise/130（后段仅 r0.y 活跃读取）。
 * 两块其余临时寄存器写通道均经静态活跃性分析确认在后续读取前被完整覆写，替换不串改下游状态。
 */
function patchBackgroundWgsl(bgSrc) {
    const lines = bgSrc.split('\n');
    const out = [];
    let mode = 0;
    let skipped1 = 0;
    let skipped2 = 0;
    for (const line of lines) {
        if (line.includes('let _val131 =')) {
            if (mode !== 0) throw new Error('块1标记出现顺序异常');
            mode = 1;
            out.push('    var _tmpRipN1 = r0; _tmpRipN1.z = snoiseRipple(vec2<f32>(r4.z, r4.w)) * 0.5 + 0.5; r0 = _tmpRipN1;');
            continue;
        }
        if (mode === 1) {
            if (line.includes('let _val187 =')) {
                mode = 0;
                out.push(line);
            } else {
                skipped1 += 1;
            }
            continue;
        }
        if (line.includes('let _val316 =')) {
            if (mode !== 0) throw new Error('块2标记出现顺序异常');
            mode = 2;
            out.push('    var _tmpRipN2 = r0; _tmpRipN2.y = snoiseRipple(v2 * 20.0) / 130.0; r0 = _tmpRipN2;');
            continue;
        }
        if (mode === 2) {
            if (line.includes('let _val371 =')) {
                mode = 0;
                out.push(line);
            } else {
                skipped2 += 1;
            }
            continue;
        }
        out.push(line);
    }
    if (mode !== 0 || skipped1 !== 57 || skipped2 !== 56) {
        throw new Error(`背景 simplex 块替换边界不符：mode=${mode} skipped1=${skipped1}（期望57） skipped2=${skipped2}（期望56）`);
    }
    const patched = `${SNOISE_FIX_HELPER_WGSL}\n${out.join('\n')}`;
    // 片元入口元数据与后续 uniform 结构保持不变
    if (!patched.includes('fn psAudioVis(v2: vec2<f32>) -> vec4<f32>') || !patched.includes('return o0;')) {
        throw new Error('背景 WGSL 修补后缺少 psAudioVis 入口或 return o0');
    }
    return patched;
}

/** 纯文本解析源 HTML（不执行源内脚本），返回要写入产物的数据对象。 */
function parseSource(html) {
    // SKIN_MATERIALS：单行 JSON 数组，共 7 组皮肤材质
    const materialsMatch = html.match(/^const SKIN_MATERIALS = ([^\r\n]+);/m);
    if (!materialsMatch) throw new Error('源文件中未找到 SKIN_MATERIALS');
    let materials;
    try {
        materials = JSON.parse(materialsMatch[1]);
    } catch (error) {
        throw new Error(`SKIN_MATERIALS 解析失败：${error.message}`);
    }
    if (!Array.isArray(materials) || materials.length !== EXPECTED_SKIN_PLACEHOLDERS.length) {
        throw new Error(`SKIN_MATERIALS 应为 ${EXPECTED_SKIN_PLACEHOLDERS.length} 项，实际为 ${Array.isArray(materials) ? materials.length : typeof materials}`);
    }
    const actualPlaceholders = materials.map((item) => item?.placeholder);
    const placeholderSet = new Set(actualPlaceholders);
    if (
        placeholderSet.size !== EXPECTED_SKIN_PLACEHOLDERS.length
        || !EXPECTED_SKIN_PLACEHOLDERS.every((placeholder) => placeholderSet.has(placeholder))
    ) {
        throw new Error(`SKIN_MATERIALS 的 placeholder 集合不符：${JSON.stringify(actualPlaceholders)}`);
    }
    // 打印首项完整 JSON，方便核对字段名结构
    console.log(`[ripple-shaders] SKIN_MATERIALS 首项：${JSON.stringify(materials[0])}`);

    // WGSL_SOURCES：单行 JSON 对象，含 7 个着色器源码
    const sourcesMatch = html.match(/^const WGSL_SOURCES = ([^\r\n]+);/m);
    if (!sourcesMatch) throw new Error('源文件中未找到 WGSL_SOURCES');
    let parsedSources;
    try {
        parsedSources = JSON.parse(sourcesMatch[1]);
    } catch (error) {
        throw new Error(`WGSL_SOURCES 解析失败：${error.message}`);
    }
    if (!parsedSources || typeof parsedSources !== 'object' || Array.isArray(parsedSources)) {
        throw new Error('WGSL_SOURCES 不是对象');
    }
    const actualSourceKeys = Object.keys(parsedSources);
    if (
        actualSourceKeys.length !== EXPECTED_SOURCE_KEYS.length
        || !EXPECTED_SOURCE_KEYS.every((key) => Object.hasOwn(parsedSources, key))
    ) {
        throw new Error(`WGSL_SOURCES 的 key 集合不符：${JSON.stringify(actualSourceKeys)}`);
    }
    for (const key of EXPECTED_SOURCE_KEYS) {
        if (typeof parsedSources[key] !== 'string') throw new Error(`WGSL_SOURCES[${key}] 不是字符串`);
    }
    const totalWgslLength = EXPECTED_SOURCE_KEYS.reduce((sum, key) => sum + parsedSources[key].length, 0);
    if (totalWgslLength !== EXPECTED_WGSL_TOTAL_LENGTH) {
        throw new Error(`WGSL_SOURCES 源码总长度应为 ${EXPECTED_WGSL_TOTAL_LENGTH}，实际为 ${totalWgslLength}`);
    }
    const rawSources = Object.fromEntries(EXPECTED_SOURCE_KEYS.map((key) => [key, parsedSources[key]]));
    // 仅背景着色器替换两段损坏的 simplex 噪声块以消除直线色彩断层，其余 6 个文字着色器保持源原文逐字符不变
    const sources = {
        ...rawSources,
        AudioVisualizerEffect: patchBackgroundWgsl(rawSources.AudioVisualizerEffect),
    };
    for (const key of EXPECTED_SOURCE_KEYS) {
        if (key !== 'AudioVisualizerEffect' && sources[key] !== rawSources[key]) {
            throw new Error(`非背景着色器 ${key} 不应被修改`);
        }
    }

    // WGSL_COMMON：模板字符串原文（保留原始换行）
    const commonMatch = html.match(/const WGSL_COMMON = `([\s\S]*?)`;/);
    if (!commonMatch) throw new Error('源文件中未找到 WGSL_COMMON');
    const common = commonMatch[1];
    if (!common.includes('struct Uniforms') || !common.includes('fn vsMain')) {
        throw new Error('WGSL_COMMON 缺少 struct Uniforms 或 fn vsMain');
    }

    // BG_LUT_URL：背景 LUT 的 data URL
    const lutMatch = html.match(/const BG_LUT_URL = '([^']+)'/);
    if (!lutMatch) throw new Error('源文件中未找到 BG_LUT_URL');
    const lutUrl = lutMatch[1];
    const lutPrefix = 'data:image/jpeg;base64,';
    if (!lutUrl.startsWith(lutPrefix)) throw new Error('BG_LUT_URL 不是 data:image/jpeg;base64, 开头的 data URL');
    const lutBytes = Buffer.from(lutUrl.slice(lutPrefix.length), 'base64');
    if (lutBytes.length <= 0) throw new Error('BG_LUT_URL 的 base64 解码结果为空');

    // PALETTE_PRESETS：全局正则匹配 5 组预设，映射固定 id 顺序并断言配色
    const paletteMatches = [
        ...html.matchAll(/\{\s*name:\s*'([^']+)'\s*,\s*colors:\s*\[\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*\]\s*\}/g),
    ];
    if (paletteMatches.length !== EXPECTED_PALETTE_IDS.length) {
        throw new Error(`PALETTE_PRESETS 应匹配 ${EXPECTED_PALETTE_IDS.length} 组，实际匹配 ${paletteMatches.length} 组`);
    }
    const palettes = paletteMatches.map((match, index) => ({
        id: EXPECTED_PALETTE_IDS[index],
        name: match[1],
        colors: [match[2], match[3], match[4]],
    }));
    EXPECTED_PALETTE_COLORS.forEach((expectedColors, index) => {
        if (!isDeepStrictEqual(palettes[index].colors, expectedColors)) {
            throw new Error(
                `PALETTE_PRESETS[${EXPECTED_PALETTE_IDS[index]}] 配色不符：期望 ${JSON.stringify(expectedColors)}，实际 ${JSON.stringify(palettes[index].colors)}`,
            );
        }
    });

    // 片元入口元数据：与源同款签名正则，记录函数名与调用参数
    const fragmentSignature = /fn (ps\w+)\(v2: vec2<f32>(?:, v1: vec4<f32>)?\)/;
    const fragments = {};
    for (const [key, body] of Object.entries(sources)) {
        const match = body.match(fragmentSignature);
        if (!match) throw new Error(`WGSL_SOURCES[${key}] 未匹配到片元入口函数签名`);
        fragments[key] = {
            fn: match[1],
            args: body.includes('v1: vec4<f32>') ? 'in.uv, vec4<f32>(1.0)' : 'in.uv',
        };
    }

    return { common, sources, fragments, lutUrl, materials, palettes };
}

/** 拼接产物文本：顶部中文注释 + IIFE 内挂到 window.FoliaRippleShaders，整体 LF 换行。 */
function buildOutput({ sourcePath, sourceHash, payload }) {
    const header = [
        '/*!',
        ' * Folia 波纹歌词模式着色器数据（由 dev/build-ripple-shaders.mjs 自动生成，请勿手改）',
        ` * 源文件：${sourcePath}`,
        ` * 源文件 SHA-256：${sourceHash}`,
        ' * 重生成命令示例：node plugins/folia-style/dev/build-ripple-shaders.mjs',
        ` * 指定源文件：node plugins/folia-style/dev/build-ripple-shaders.mjs "${sourcePath}"`,
        ' */',
    ].join('\n');
    const output = `${header}\n(function () {\n  'use strict'\n  window.FoliaRippleShaders = ${JSON.stringify(payload)}\n})()\n`;
    if (output.includes('\r')) throw new Error('产物中出现了 CR 字符，应为纯 LF 换行');
    return output;
}

/** 读取产物并用 vm 在沙箱中执行，断言其中数据与源提取结果完全一致。 */
function selfCheck(code, expected, outFile) {
    const sandbox = { window: {} };
    runInNewContext(code, sandbox, { filename: outFile });
    const value = sandbox.window?.FoliaRippleShaders;
    if (!value || typeof value !== 'object') {
        throw new Error('产物自校验失败：沙箱内未得到 window.FoliaRippleShaders 对象');
    }
    // vm 跨 realm 的对象原型与主上下文不同，先做 JSON 往返归一化再深度全等比较
    const actual = JSON.parse(JSON.stringify(value));
    if (!isDeepStrictEqual(Object.keys(actual), Object.keys(expected))) {
        throw new Error(`产物自校验失败：顶层字段不符，实际为 ${JSON.stringify(Object.keys(actual))}`);
    }
    for (const key of Object.keys(expected.sources)) {
        if (typeof actual.sources?.[key] !== 'string' || actual.sources[key] !== expected.sources[key]) {
            throw new Error(`产物自校验失败：sources[${key}] 与期望 WGSL（背景含 simplex 断层修正）不是逐字符全等`);
        }
    }
    for (const field of ['common', 'sources', 'fragments', 'lutUrl', 'materials', 'palettes']) {
        if (!isDeepStrictEqual(actual[field], expected[field])) {
            throw new Error(`产物自校验失败：${field} 与源不一致`);
        }
    }
}

/** 输出产物路径、大小、SHA-256 与成功提示。 */
function report(buffer, verifyOnly) {
    console.log(`[ripple-shaders] 产物：${OUT_FILE}`);
    console.log(`[ripple-shaders] 大小：${buffer.length} 字节（${(buffer.length / 1024).toFixed(1)} KB）`);
    console.log(`[ripple-shaders] SHA-256：${sha256(buffer)}`);
    console.log(
        verifyOnly
            ? '[ripple-shaders] --verify 自校验通过：产物与源数据完全一致'
            : '[ripple-shaders] 生成并自校验通过',
    );
}

async function main() {
    const { verifyOnly: isVerify, allowSourceMismatch, sourcePath } = parseCliArgs(process.argv.slice(2));
    if (!fs.existsSync(sourcePath)) throw new Error(`找不到源文件：${sourcePath}`);
    const sourceBuffer = fs.readFileSync(sourcePath);
    const sourceHash = sha256(sourceBuffer);
    if (sourceHash !== SOURCE_SHA256) {
        if (allowSourceMismatch) {
            console.warn(
                `[ripple-shaders] 警告：源文件 SHA-256 不符（期望 ${SOURCE_SHA256}，实际 ${sourceHash}），已按 --allow-source-mismatch 继续`,
            );
        } else {
            throw new Error(
                `源文件 SHA-256 不符：期望 ${SOURCE_SHA256}，实际 ${sourceHash}（确认新源文件后请更新脚本内哈希，或临时加 --allow-source-mismatch）`,
            );
        }
    }
    const payload = parseSource(sourceBuffer.toString('utf8'));

    if (isVerify) {
        if (!fs.existsSync(OUT_FILE)) throw new Error(`--verify 失败：产物不存在：${OUT_FILE}`);
        const outBuffer = fs.readFileSync(OUT_FILE);
        selfCheck(outBuffer.toString('utf8'), payload, OUT_FILE);
        report(outBuffer, true);
        return;
    }

    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    const output = buildOutput({ sourcePath, sourceHash, payload });
    // 先写临时文件再改名，写到一半被打断不会留下半个文件
    const temporary = `${OUT_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, output, 'utf8');
    fs.renameSync(temporary, OUT_FILE);

    const outBuffer = fs.readFileSync(OUT_FILE);
    selfCheck(outBuffer.toString('utf8'), payload, OUT_FILE);
    report(outBuffer, false);
}

main().catch((error) => {
    console.error(`[ripple-shaders] 失败：${error?.message ?? error}`);
    process.exit(1);
});
