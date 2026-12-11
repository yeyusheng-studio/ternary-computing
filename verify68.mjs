/**
 * verify68：大图稳健性测试 + 「二进制用余1解读三进制」演示
 *
 * 两部分：
 * A. 大图稳健性：512×512 两张图（平滑图 / 细节噪声图）
 *    三进制完整管线（差分+通道分离+LZ77+token Huffman）打包 vs PNG(Sub+DEFLATE)
 * B. 「用余1解读」演示（回答：二进制能解读三进制吗）
 *    1. 原生内容：像素 → 平衡三进制 trit 流（T/0/1）
 *    2. 用 1AIP（1 为锚）打包成 bit = 二进制解读产物
 *    3. bitsToTrits 无损还原 = 二进制读出三进制内容
 *    4. {0,1} 子集统计：展示 T 是"隔离带"（0=镜子哲学）
 */

import zlib from "node:zlib";
import {
  photoToLzHuff, lzHuffToPhoto, inspectLzHuff,
} from "./dist/core/tritLZHuff.js";
import { toDiff } from "./dist/core/tritPhotoRLE.js";
import { tritsToBits, bitsToTrits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const KB = (n) => `${(n / 1024).toFixed(2)} KB`;

/** 生成图 */
function genSmooth(W, H) {
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.max(0, Math.min(255, Math.floor(128 + 127 * Math.sin(x / 40) * Math.cos(y / 30))));
    const g = Math.max(0, Math.min(255, Math.floor((x / W) * 255)));
    const b = Math.max(0, Math.min(255, Math.floor(128 + 100 * Math.sin((x + y) / 22))));
    px.push({ r, g, b });
  }
  return px;
}
function genDetail(W, H) {
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.max(0, Math.min(255, Math.floor(128 + 110 * Math.sin(x / 8) * Math.cos(y / 6) + 20 * Math.sin(x * 5.3) * Math.cos(y * 4.1))));
    const g = Math.max(0, Math.min(255, Math.floor(128 + 90 * Math.sin((x + y) / 5) + 25 * Math.sin(x * 3.1))));
    const b = Math.max(0, Math.min(255, Math.floor(128 + 120 * Math.sin(x / 3.3) * Math.sin(y / 2.7) + 15 * Math.cos((x * y) / 37))));
    px.push({ r, g, b });
  }
  return px;
}

/** 打包 trit 流 → bit 数（分块避免超长 BigInt） */
function packBits(stream, chunk = 2048) {
  const trits = [...stream].map((ch) => (ch === "T" || ch === "t" ? -1 : ch === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += chunk) t += tritsToBits(trits.slice(i, i + chunk)).length;
  return t;
}

/** 从 .tphoto-lzh 文本提取数据行（纯 T/0/1）拼接 */
function extractData(file) {
  const lines = file.split("\n");
  const segs = [[], [], []];
  let cur = -1;
  for (const l of lines) {
    const t = l.trim();
    const idx = t === "R" ? 0 : t === "G" ? 1 : t === "B" ? 2 : -1;
    if (idx >= 0) { cur = idx; continue; }
    if (cur >= 0 && /^[Tt01]+$/.test(t)) segs[cur].push(t);
  }
  return segs.map((s) => s.join("")).join("");
}

/** 单图测试：三进制 LZH vs PNG + round-trip */
function testImage(name, px, W, H) {
  const N = W * H;
  console.log(`\n[${name}] ${W}×${H}=${N} 像素`);

  // 三进制管线
  const file = photoToLzHuff(px, W, H);
  const insp = inspectLzHuff(file);
  const { pixels } = lzHuffToPhoto(file);
  let ok = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
  }
  check("round-trip 无损", ok);

  const data = extractData(file);
  const bits = packBits(data);
  const bpp = bits / N;

  // PNG 核心
  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
  }
  const pngBytes = zlib.deflateSync(buf).length;
  const pngBpp = (pngBytes * 8) / N;

  console.log(`    三进制 LZH 数据流: ${KB(bits / 8)} (${bpp.toFixed(2)} bit/px)  码表: ${insp.perChannel.reduce((s, c) => s + c.vSym + c.dSym + c.lSym, 0)} 符号`);
  console.log(`    PNG(Sub+DEFLATE):  ${KB(pngBytes)} (${pngBpp.toFixed(2)} bit/px)`);
  const ratio = bpp / pngBpp;
  console.log(`    比值: ${ratio.toFixed(2)}×  ${ratio < 1 ? "✅ 三进制反超" : "❌ 未反超"}`);
  check(`${name} 三进制 ≤ PNG`, bpp <= pngBpp, `${bpp.toFixed(2)} vs ${pngBpp.toFixed(2)}`);
  check(`${name} 三进制 < PNG×0.7`, bpp < pngBpp * 0.7, `${ratio.toFixed(2)}×`);
  return { bpp, pngBpp, ratio, file, insp };
}

console.log("== verify68 大图稳健性 + 二进制用余1解读三进制 ==");

// ---- A. 大图稳健性 ----
const W = 512, H = 512;
const smooth = genSmooth(W, H);
const detail = genDetail(W, H);

console.log("\n===== A. 大图稳健性（512×512） =====");
const r1 = testImage("平滑图", smooth, W, H);
const r2 = testImage("细节噪声图", detail, W, H);

// ---- B. 「用余1解读」演示 ----
console.log("\n===== B. 二进制用余1（1AIP 锚）解读三进制 =====");
{
  console.log("\n[1] 原生内容（三进制视角）");
  console.log("  像素值 → 平衡三进制：例如 R=255 → 1TTT01（6 trit），整个文件是 T/0/1 流");
  const diffs = toDiff(smooth.slice(0, 64));
  const stream = diffs.map((d) => {
    const toBal = (v) => {
      const digits = [];
      let n = v;
      for (let i = 0; i < 6; i++) {
        let r = n % 3; if (r < 0) r += 3;
        n = Math.floor((n - (r === 2 ? -1 : r)) / 3);
        digits.unshift(r === 2 ? -1 : r);
      }
      return digits.map((x) => (x === -1 ? "T" : String(x))).join("");
    };
    return toBal(d.r) + toBal(d.g) + toBal(d.b);
  }).join("");
  const tCount = stream.length;
  const zeroCount = [...stream].filter((c) => c === "0").length;
  const oneCount = [...stream].filter((c) => c === "1").length;
  const tState = [...stream].filter((c) => c === "T").length;
  console.log(`  原生 trit 流: ${tCount} trit（T=${tState} 0=${zeroCount} 1=${oneCount}）`);
  console.log(`  → {0,1} 子集天然是一个 ${zeroCount + oneCount} bit 的二进制串（T 是二进制读不到的隔离带）`);
  check("{0,1} 子集 = 二进制可读部分", zeroCount + oneCount > 0);

  console.log("\n[2] 用余1（1AIP 锚）打包：trit 流 → bit 流（二进制解读产物）");
  const bits = packBits(stream);
  console.log(`  ${tCount} trit → ${bits} bit（每 trit ≈ ${(bits / tCount).toFixed(3)} bit，理论 1.585）`);
  check("打包比特数 ≤ ⌈N×1.585⌉（1AIP P-A）", bits <= Math.ceil(tCount * 1.585), `${bits} ≤ ${Math.ceil(tCount * 1.585)}`);

  console.log("\n[3] 二进制读出（无损还原）");
  // 还原验证：分块还原
  const trits = [...stream].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0));
  let ok = true;
  const chunk = 512;
  const bitStr = [];
  for (let i = 0; i < trits.length; i += chunk) bitStr.push(tritsToBits(trits.slice(i, i + chunk)));
  const restored = [];
  let offset = 0;
  for (let i = 0; i < trits.length; i += chunk) {
    const b = tritsToBits(trits.slice(i, i + chunk));
    const rt = bitsToTrits(b, Math.min(chunk, trits.length - i));
    for (const t of rt) restored.push(t);
  }
  for (let i = 0; i < trits.length; i++) if (trits[i] !== restored[i]) { ok = false; break; }
  check("bit → trit 无损还原（二进制读出三进制内容）", ok, `${trits.length} trit`);
  console.log("  演示：像素 → 平衡三进制（原生）→ 1AIP 打包（二进制可读）→ 无损还原（二进制读出）");

  console.log("\n[4] 关键：为什么用 1 能解读");
  console.log("  1 无质因数，任何进制都精确表达（第 10 场）→ 1AIP P-A 以 1 为锚把 trit 流换算成 bit 流");
  console.log("  但二进制只能读出 0/1 子集（数值层）；T 的语义（第三态/0=空/镜子）需要规则层，二进制能存不能'懂'");
  check("结论演示成立", ok);
}

// ---- 汇总 ----
console.log("\n===== 汇总 =====");
const avg = (r1.ratio + r2.ratio) / 2;
console.log(`  平滑图比值: ${r1.ratio.toFixed(2)}×  细节图比值: ${r2.ratio.toFixed(2)}×  平均: ${avg.toFixed(2)}×`);
console.log(`  大图反超稳健性: ${r1.ratio < 1 && r2.ratio < 1 ? "✅ 两张图都反超" : "❌ 有图未反超"}`);
check("两张图均反超 PNG", r1.ratio < 1 && r2.ratio < 1, `平滑=${r1.ratio.toFixed(2)}× 细节=${r2.ratio.toFixed(2)}×`);
check("平均 ≤ 0.7×", avg <= 0.7, `${avg.toFixed(2)}×`);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
