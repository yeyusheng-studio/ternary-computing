/**
 * verify167 —— RGB27 图像压缩存储：三态平面分解 + 自适应 RLE
 *
 * 目标（明明："原画条件下尽量用更少硬件资源"）：
 *   1080p RGB27 原始帧 = 2,073,600 格 = 18,662,400 trit。
 *   压缩管线：
 *     ① 9 个 trit 平面（每像素 9 trit → 第 p 位取出来成一平面）
 *     ② 每平面自适应：RLE（值+游程）或原始，二选一小者（1 trit 标志）
 *     ③ 压缩流本身是三进制数据，写进三态池（与图像同一种存储）
 *   验证：压缩 → 存池 → 读回 → 解压 → 与原帧逐 trit 全等（无损）。
 *
 * 说明：本实验用合成图（渐变 + 圆 + 噪声块）量化到 RGB27、不打抖动——
 * 展示"平滑区可压、噪声区保原始"的自适应效果；带抖动的实拍图压缩率会低一些
 * （抖动是大面积高频纹理，见档案"抖动 vs 压缩"的取舍）。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { buildRaster1080rgb, RASTER1080RGB, R1080RGB_W, R1080RGB_H } from "./dist/core/tc2System.js";
import { rgbLevel, rgbUnlevel } from "./dist/core/tritRGB.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = R1080RGB_W, H = R1080RGB_H;
const PIX = W * H;                    // 2,073,600
const RAW_TRITS = PIX * 9;            // 18,662,400
console.log("=== verify167 · RGB27 图像压缩存储 ===\n");
console.log(`  原始帧：${PIX} 像素 × 9 trit = ${RAW_TRITS.toLocaleString()} trit = ${PIX.toLocaleString()} 格\n`);

// ---- 合成测试图（渐变 + 圆 + 噪声块），量化到 RGB27（不打抖动） ----
const px = new Uint8ClampedArray(PIX * 4);
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const dx = x - W * 0.5, dy = y - H * 0.5;
    const r = 255 * (0.5 + 0.5 * Math.sin(x / 300));
    const g = 255 * (y / H);
    const b = Math.sqrt(dx * dx + dy * dy) < H * 0.35 ? 220 : 40;
    const noisy = x > W * 0.8 && y > H * 0.8;   // 右下噪声块（检验自适应：该区保持原始）
    px[i] = noisy ? Math.floor(rnd() * 256) : r;
    px[i + 1] = noisy ? Math.floor(rnd() * 256) : g;
    px[i + 2] = noisy ? Math.floor(rnd() * 256) : b;
    px[i + 3] = 255;
  }
}
// 量化到 RGB27 并展开成 9 个平面（trit 串）
const planes = Array.from({ length: 9 }, () => "");
for (let p = 0; p < PIX; p++) {
  const lv = [rgbLevel(px[p * 4]), rgbLevel(px[p * 4 + 1]), rgbLevel(px[p * 4 + 2])];
  for (let c = 0; c < 3; c++) {
    const s = toBalancedTernary(lv[c]).padStart(3, "0");
    for (let t = 0; t < 3; t++) planes[c * 3 + t] += s[t];
  }
}
ok(planes.length === 9 && planes.every((pl) => pl.length === PIX), "9 个 trit 平面，每平面 2,073,600 trit");

// ---- 自适应 RLE：每平面 raw vs RLE，取小者 ----
/** 游程编码：1 trit 值 + 3 trit 位数 + 位数个 trit 位（平衡三进制） */
function rleEncode(plane) {
  let out = "";
  let i = 0;
  while (i < plane.length) {
    const v = plane[i];
    let j = i + 1;
    while (j < plane.length && plane[j] === v) j++;
    const len = j - i;
    const digits = toBalancedTernary(len);
    const lenStr = toBalancedTernary(digits.length).padStart(4, "0");   // 位数（4 trit）
    out += v + lenStr + digits;
    i = j;
  }
  return out;
}
function rleDecode(enc, expected) {
  let out = "";
  let i = 0;
  while (out.length < expected) {
    const v = enc[i];
    const n = fromBalancedTernary(enc.slice(i + 1, i + 5));
    const digits = enc.slice(i + 5, i + 5 + n);
    const len = fromBalancedTernary(digits);
    out += v.repeat(len);
    i += 5 + n;
  }
  return out;
}

let compressed = "";
let rawPlanes = 0, rlePlanes = 0;
for (let pi = 0; pi < 9; pi++) {
  const plane = planes[pi];
  const enc = rleEncode(plane);
  if (enc.length < plane.length) {
    compressed += "1";                      // 标志：RLE
    compressed += enc;                      // RLE 流（自带长度由解码时按平面长度停）
    rlePlanes++;
  } else {
    compressed += "T";                      // 标志：原始
    compressed += plane;
    rawPlanes++;
  }
}
ok(rlePlanes + rawPlanes === 9, "自适应选择：RLE 平面 / 原始平面", `RLE=${rlePlanes} 原始=${rawPlanes}`);

// ---- 解压（按平面长度逐位消费） ----
function decodeAll(stream) {
  let i = 0;
  const out = [];
  for (let pi = 0; pi < 9; pi++) {
    const flag = stream[i]; i++;
    if (flag === "T") {
      out.push(stream.slice(i, i + PIX)); i += PIX;
    } else {
      let acc = "";
      while (acc.length < PIX) {
        const v = stream[i];
        const n = fromBalancedTernary(stream.slice(i + 1, i + 5));
        const digits = stream.slice(i + 5, i + 5 + n);
        const len = fromBalancedTernary(digits);
        acc += v.repeat(len);
        i += 5 + n;
      }
      out.push(acc);
    }
  }
  return out;
}
const dec = decodeAll(compressed);
let planeBad = 0;
for (let pi = 0; pi < 9; pi++) if (dec[pi] !== planes[pi]) planeBad++;
ok(planeBad === 0, "解压后 9 平面与原平面逐 trit 全等（无损）", `bad=${planeBad}`);

// ---- 压缩率（以池的格为口径：9 trit = 1 格） ----
const compTrits = compressed.length;
const rawCells = Math.ceil(RAW_TRITS / 9);
const compCells = Math.ceil(compTrits / 9);
ok(compTrits < RAW_TRITS, "压缩流 < 原始 trit 数",
  `原始 ${RAW_TRITS.toLocaleString()} trit (${rawCells.toLocaleString()} 格) → 压缩 ${compTrits.toLocaleString()} trit (${compCells.toLocaleString()} 格) = ${(RAW_TRITS / compTrits).toFixed(2)}×`);

// ---- 压缩流写进三态池 → 读回 → 再解压（证明"存的也是三态数据"） ----
const store = new TernaryFlatStore(14);
const start = 100000;
for (let i = 0; i < compTrits; i += 9) {
  const chunk = compressed.slice(i, i + 9);
  store.raw.writeRawAt(start + i / 9, chunk.padEnd(9, "0"));
}
let back = "";
for (let i = 0; i < compCells; i++) back += (store.raw.readAt(start + i) ?? "0");
back = back.slice(0, compTrits);
const dec2 = decodeAll(back);
let poolBad = 0;
for (let pi = 0; pi < 9; pi++) if (dec2[pi] !== planes[pi]) poolBad++;
ok(poolBad === 0, "压缩流驻留三态池 → 读回 → 解压仍无损", `池格 ${compCells.toLocaleString()}`);
ok(compCells < rawCells, "池占用下降", `${rawCells.toLocaleString()} → ${compCells.toLocaleString()} 格（${(rawCells / compCells).toFixed(2)}×）`);

// ---- 与帧缓冲对照：一个 3¹⁴ 池能装多少帧 ----
ok(compCells < 4782969, "单帧压缩后占池比例", `${((compCells / 4782969) * 100).toFixed(1)}%（原始帧占 ${((rawCells / 4782969) * 100).toFixed(1)}%）`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  RGB27 压缩存储：9 平面 + 自适应 RLE + 池内驻留 → ${(RAW_TRITS / compTrits).toFixed(2)}×，无损往返`);
if (fail > 0) process.exit(1);



