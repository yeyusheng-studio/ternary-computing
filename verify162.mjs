/**
 * verify162 —— TritRGB 三元色格式（RGB27）：每像素 9 trit = 3 通道 × 3 trit（平衡 -13..13 = 27 级）
 *
 * 关键命题：1 像素 = 1 个 9-trit 字 = 统一池 1 格——零浪费的帧缓冲原生格式。
 * 同一 9-trit 字：当 9 个 1-trit 像素 = 高清三态（486×270），当 1 个 RGB27 像素 = 低清高色深（162×90）。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { buildRaster, RASTER_W, RASTER_H } from "./dist/core/tc2System.js";
import {
  RGB27_LEVELS, RGB27_COLORS, MAGIC,
  pixelToTrits, tritsToPixel, rgbLevel, rgbUnlevel,
  imageToTritStream, tritStreamToImage, encodeImage, decodeImage,
} from "./dist/core/tritRGB.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify162 · TritRGB 三元色格式（RGB27） ===\n");

// 1. 像素级 round-trip（量化误差 ≤ 半级 = 255/52 ≈ 4.9）
ok(pixelToTrits(0, 0, 0) === "TTTTTTTTT", "黑 → TTTTTTTTT（平衡 -13×3）");
ok(pixelToTrits(255, 255, 255) === "111111111", "白 → 111111111（平衡 +13×3）");
ok(pixelToTrits(128, 128, 128) === "000000000", "中灰 → 000000000（平衡 0×3——0=中灰）");
const px1 = tritsToPixel(pixelToTrits(200, 100, 50));
ok(Math.abs(px1.r - 200) <= 5 && Math.abs(px1.g - 100) <= 5 && Math.abs(px1.b - 50) <= 5,
  "像素 round-trip 量化误差 ≤ 半级", `(${px1.r},${px1.g},${px1.b})`);
ok(pixelToTrits(100, 200, 30).length === 9, "1 像素 = 9 trit");

// 2. 全通道级覆盖：每级 -13..13 往返
let lvlBad = 0;
for (let l = -13; l <= 13; l++) {
  const back = rgbLevel(rgbUnlevel(l));
  if (back !== l) lvlBad++;
}
ok(lvlBad === 0, `27 级通道（-13..13）往返无损`, `bad=${lvlBad}`);
ok(RGB27_LEVELS === 27 && RGB27_COLORS === 19683, "27 级/通道 · 27³=19,683 色");

// 3. 文件格式 round-trip（合成测试图：渐变 + 色块）
const W = 40, H = 30;
const src = new Uint8ClampedArray(W * H * 4);
for (let p = 0; p < W * H; p++) {
  src[p * 4] = (p * 7) % 256;
  src[p * 4 + 1] = (p * 13) % 256;
  src[p * 4 + 2] = (p * 29) % 256;
  src[p * 4 + 3] = 255;
}
const file = encodeImage(W, H, src);
ok(file.startsWith(MAGIC), "文件以魔数 1T0T 开头");
ok(file.length === 4 + 9 + 9 + W * H * 9, "文件长度 = 魔数4 + 宽9 + 高9 + 像素流", `${file.length}`);
const dec = decodeImage(file);
ok(dec !== null && dec.w === W && dec.h === H, "尺寸还原");
let pxBad = 0;
for (let p = 0; p < W * H; p++) {
  const d = Math.max(
    Math.abs(dec.rgba[p * 4] - src[p * 4]),
    Math.abs(dec.rgba[p * 4 + 1] - src[p * 4 + 1]),
    Math.abs(dec.rgba[p * 4 + 2] - src[p * 4 + 2]));
  if (d > 5) pxBad++;
}
ok(pxBad === 0, "文件 round-trip 逐像素还原（量化误差 ≤ 半级）", `bad=${pxBad}`);

// 4. 与统一池 1:1 对应：RGB27 图像第 i 像素 = 池字 fbBase+i（零浪费）
const ras = buildRaster();
const RGB27_W = 162, RGB27_H = 90;   // 16:9，162×90 = 14,580 格
const rgba27 = new Uint8ClampedArray(RGB27_W * RGB27_H * 4);
for (let p = 0; p < RGB27_W * RGB27_H; p++) {
  rgba27[p * 4] = (p * 7) % 256;
  rgba27[p * 4 + 1] = (p * 13) % 256;
  rgba27[p * 4 + 2] = (p * 29) % 256;
  rgba27[p * 4 + 3] = 255;
}
const img = imageToTritStream(RGB27_W, RGB27_H, rgba27);
for (let p = 0; p < RGB27_W * RGB27_H; p++) {
  ras.pool.raw.writeRaw(ras.pool.raw.indexToAddr(ras.fbBase + p), img.slice(p * 9, p * 9 + 9));
}
let cellBad = 0;
for (let p = 0; p < RGB27_W * RGB27_H; p++) {
  const v = ras.pool.raw.read(ras.pool.raw.indexToAddr(ras.fbBase + p));
  if ((v ?? "").padStart(9, "0") !== img.slice(p * 9, p * 9 + 9)) cellBad++;
}
ok(cellBad === 0, "RGB27 图像逐像素写入池 14,580 格（1 像素 = 1 字）", `bad=${cellBad}`);
// 同一显存两种语义：三态模式读到的是同一批 9-trit 字
const firstCell = ras.pool.raw.read(ras.pool.raw.indexToAddr(ras.fbBase));
ok(firstCell !== null && fromBalancedTernary(firstCell) >= -9841 && fromBalancedTernary(firstCell) <= 9841,
  "同字可再按 9 个 1-trit 三态像素解释（容量不变、语义可变）");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TritRGB（RGB27）：1 像素=9 trit=1 池字，27³=19,683 色，文件格式魔数 1T0T——帧缓冲原生三元色格式`);
if (fail > 0) process.exit(1);
