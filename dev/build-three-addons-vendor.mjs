// 构建期生成 folia/vendor/three-addons.iife.js（RoundedBoxGeometry + mergeGeometries）：
// 影厅几何用到的两个 three examples 模块不在 three 核心包的入口依赖图里（vendor/three.iife.js 是 core 的 esbuild 打包），
// 这里从钉死版本的 three examples 拉两个文件，去掉 import/export、按各自的 import 符号解构 window.THREE，
// 每个文件包进独立函数作用域（避免两份源码的顶层名字互相碰撞），拼成一个 IIFE：
// window.FoliaThreeAddons = { RoundedBoxGeometry, mergeGeometries }。
// 产物入库（发布 zip 整个 folia/ 目录，CI 不跑本脚本）；three 升级时改版本号与哈希后重跑，不要手工编辑产物。
// 下载失败直接让生成失败（产物是入库文件，不能留半成品）；本地调试可用 THREE_SKIP_HASH=1 只打印哈希不校验；
// 网络受限时用 THREE_RAW_BASE 换下载基址（如反向代理），默认 jsDelivr。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THREE_VERSION = '0.185.1';
const THREE_RAW = (process.env.THREE_RAW_BASE
    || `https://cdn.jsdelivr.net/npm/three@${THREE_VERSION}`).replace(/\/?$/, '/');

// 每份源码包进独立作用域；exportName 是这个作用域要返回的符号名
const SOURCES = [
    {
        file: 'examples/jsm/geometries/RoundedBoxGeometry.js',
        sha256: 'c1b7c9bd2cddff2e3f3a0723f618a3d364a47450e3d25771d21faed88410bec8',
        exportName: 'RoundedBoxGeometry',
    },
    {
        file: 'examples/jsm/utils/BufferGeometryUtils.js',
        sha256: '5c552223a9309883743b80538d6e9cdb45e3227f30d3ec56fb2c39b46e78d595',
        exportName: 'mergeGeometries',
    },
];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = path.join(ROOT, 'folia', 'vendor', 'three-addons.iife.js');
const SKIP_HASH = ['1', 'on', 'true'].includes(String(process.env.THREE_SKIP_HASH ?? '').toLowerCase());

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** 下载 three examples 的一个文件并核对 sha256；不对就抛错，不用错的源码。 */
async function fetchPinned({ file, sha256: expected }) {
    const response = await fetch(`${THREE_RAW}${file}`, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`下载 ${file} 失败：HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    const actual = sha256(buffer);
    if (actual !== expected) {
        if (!SKIP_HASH) throw new Error(`${file} 的 sha256 不对：${actual}（升级 three 时确认新源码后把这个值写回脚本）`);
        console.warn(`[three-addons] ${file} sha256 不符但已跳过校验：${actual}`);
    }
    return buffer.toString('utf8');
}

/** 抽出 `import { ... } from 'three'` 里的符号名（可能跨行、带尾逗号）。 */
function importSymbols(source, file) {
    const match = source.match(/^import\s*\{([\s\S]*?)\}\s*from\s*'three';?\s*$/m);
    if (!match) throw new Error(`${file} 里没找到 import { ... } from 'three'，three 升级后需人工核对`);
    return match[1]
        .split(',')
        .map(symbol => symbol.trim())
        .filter(symbol => symbol.length > 0);
}

/**
 * 把 ES module 源码改成函数体：去掉 import/export；import 的符号由外层按解析结果解构。
 * 只删三种形态：import {...} from 'three'、export {...};、export <声明>——examples 模块都是这三种。
 */
function stripModuleSyntax(source, file) {
    const stripped = source
        .replace(/^import\s*\{[\s\S]*?\}\s*from\s*'three';?\s*$/gm, '')
        .replace(/^export\s*\{[^}]*\};?\s*$/gm, '')
        .replace(/^export\s+(class|const|function)\s/gm, '$1 ');
    if (/^\s*(import|export)\b/m.test(stripped)) {
        throw new Error(`${file} 里还有没处理掉的 import/export，three 升级后需人工核对`);
    }
    return stripped.trim();
}

const HEADER = `/*!
 * three.js r${THREE_VERSION} — examples/jsm/geometries/RoundedBoxGeometry.js + examples/jsm/utils/BufferGeometryUtils.js（仅 mergeGeometries 所在文件）
 * 由 dev/build-three-addons-vendor.mjs 从 https://cdn.jsdelivr.net/npm/three@${THREE_VERSION} 生成，不要手工编辑。
 * MIT License, Copyright 2010-2026 three.js authors — https://github.com/mrdoob/three.js
 *
 * 依赖先加载的 vendor/three.iife.js（window.THREE）。每份源码包在独立函数作用域里，
 * 各自按源码的 import 清单从 window.THREE 解构，符号缺失时直接抛错（让场景走失败回退，不画半截）。
 */
(function () {
  'use strict'
  var THREE = window.THREE
  if (!THREE) throw new Error('three-addons.iife.js 需要先加载 vendor/three.iife.js')

`;

/** 生成一个源码对应的小 IIFE：解构 → 校验 → 源码 → 返回导出符号。 */
function wrapSource(source, file, exportName) {
    const symbols = importSymbols(source, file);
    const checks = symbols.map(symbol => `    if (THREE.${symbol} === undefined) throw new Error('window.THREE 缺少 ${symbol}')`).join('\n');
    const destructure = symbols.map(symbol => `  var ${symbol} = THREE.${symbol}`).join('\n');
    const body = stripModuleSyntax(source, file);
    return `var ${exportName} = (function () {\n${checks}\n${destructure}\n\n${body}\n\n  return ${exportName}\n})()`;
}

async function main() {
    const texts = [];
    for (const item of SOURCES) {
        process.stdout.write(`[three-addons] 下载 ${item.file} ...\n`);
        texts.push(await fetchPinned(item));
    }
    const blocks = texts.map((source, index) => (
        `// ===== ${SOURCES[index].file}（去掉 import/export，包进独立作用域） =====\n`
        + wrapSource(source, SOURCES[index].file, SOURCES[index].exportName)
    ));
    const output = `${HEADER}${blocks.join('\n\n')}\n\n  window.FoliaThreeAddons = { RoundedBoxGeometry: RoundedBoxGeometry, mergeGeometries: mergeGeometries }\n})()\n`;
    // 先写临时文件再改名，写到一半被打断不会留下半个文件
    const temporary = `${OUT_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, output);
    fs.renameSync(temporary, OUT_FILE);
    console.log(`[three-addons] 生成完成：${(Buffer.byteLength(output) / 1024).toFixed(1)} KB → folia/vendor/three-addons.iife.js`);
}

main().catch((error) => {
    console.error(`[three-addons] 生成失败：${error?.message ?? error}`);
    process.exit(1);
});
