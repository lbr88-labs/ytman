import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const header = readFileSync(resolve(root, 'scripts/userscript-header.txt'), 'utf8').trimStart();

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const common = {
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
};

await esbuild.build({
  ...common,
  entryPoints: [resolve(root, 'src/entries/userscript.ts')],
  outfile: resolve(dist, 'ytman.user.js'),
  banner: { js: header },
});

const extensionOut = resolve(dist, 'extension');
mkdirSync(extensionOut, { recursive: true });

await esbuild.build({
  ...common,
  entryPoints: {
    background: resolve(root, 'src/entries/extension/background.ts'),
    content: resolve(root, 'src/entries/extension/content.ts'),
    bridge: resolve(root, 'src/entries/extension/bridge.ts'),
    dashboard: resolve(root, 'src/entries/extension/dashboard.ts'),
  },
  outdir: extensionOut,
});

writeIcons(resolve(root, 'extension/icons'));
cpSync(resolve(root, 'extension/manifest.json'), resolve(extensionOut, 'manifest.json'));
cpSync(resolve(root, 'extension/dashboard.html'), resolve(extensionOut, 'dashboard.html'));
cpSync(resolve(root, 'extension/icons'), resolve(extensionOut, 'icons'), { recursive: true });

const userscriptPath = resolve(dist, 'ytman.user.js');
const userscript = readFileSync(userscriptPath, 'utf8');
const manifest = JSON.parse(readFileSync(resolve(extensionOut, 'manifest.json'), 'utf8'));
const problems = [];
if (!userscript.startsWith('// ==UserScript==')) problems.push('userscript is missing its header');
if (!userscript.includes(`// @version      ${pkg.version}`)) problems.push(`userscript @version does not match package.json (${pkg.version})`);
if (!userscript.includes('// @homepageURL  https://github.com/lbr88-labs/ytman')) problems.push('missing @homepageURL');
if (!userscript.includes('// @updateURL    https://raw.githubusercontent.com/lbr88-labs/ytman/main/ytman.user.js')) problems.push('missing @updateURL');
if (!userscript.includes('// @downloadURL  https://raw.githubusercontent.com/lbr88-labs/ytman/main/ytman.user.js')) problems.push('missing @downloadURL');
if (manifest.version !== pkg.version) problems.push(`extension version does not match package.json (${pkg.version})`);
if (!userscript.includes('// @match        https://www.youtube.com/*')) problems.push('missing www match');
if (!userscript.includes('// @match        https://m.youtube.com/*')) problems.push('missing mobile match');
if (!userscript.includes('function classifyVideo') && !userscript.includes('classifyVideo(')) problems.push('bundle dropped classifyVideo');
if (userscript.includes('@grant        GM_xmlhttpRequest') || userscript.includes('@grant        GM_setValue')) {
  problems.push('userscript grants are broader than intended');
}
if (manifest.manifest_version !== 3) problems.push('manifest is not MV3');
for (const file of ['background.js', 'content.js', 'bridge.js', 'dashboard.js', 'dashboard.html']) {
  try {
    readFileSync(resolve(extensionOut, file));
  } catch {
    problems.push(`missing ${file}`);
  }
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
copyFileSync(userscriptPath, resolve(root, 'ytman.user.js'));
console.log('ytman build ok');

function writeIcons(dir) {
  mkdirSync(dir, { recursive: true });
  for (const size of [16, 48, 128]) writeFileSync(resolve(dir, `icon${size}.png`), png(size, draw(size)));
}

function draw(size) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;
      const inside = rounded(nx, ny, 0.08, 0.92, 0.22);
      const color = !inside ? [0, 0, 0, 0] : yMark(nx, ny) ? [61, 220, 151, 255] : [16, 34, 28, 255];
      pixels.set(color, (y * size + x) * 4);
    }
  }
  return pixels;
}

function rounded(nx, ny, min, max, radius) {
  const cx = Math.min(Math.max(nx, min + radius), max - radius);
  const cy = Math.min(Math.max(ny, min + radius), max - radius);
  const dx = nx - cx;
  const dy = ny - cy;
  return dx * dx + dy * dy <= radius * radius && nx >= min && nx <= max && ny >= min && ny <= max;
}

function yMark(nx, ny) {
  const x = (nx - 0.5) * 2;
  const y = (ny - 0.48) * 2;
  if (y < -0.02) {
    const t = (y + 0.72) / 0.7;
    const arm = Math.min(Math.abs(x - (-0.52 + 0.52 * t)), Math.abs(x - (0.52 - 0.52 * t)));
    return t >= 0 && t <= 1 && arm < 0.16;
  }
  return Math.abs(x) < 0.16 && y < 0.72;
}

function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function crc32(buffer) {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}
