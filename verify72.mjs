/**
 * verify72：三态算术编码 + 量级分层应用（原生三进制熵编码，非 Huffman 翻译）
 *
 * 验证：
 * 1. 基本 round-trip（均匀分布）
 * 2. 偏斜分布 round-trip + 效率：算术编码 vs Huffman（0 占 99% 场景）
 * 3. 量级分层应用：差分值量级位（几乎全 0）用算术编码 vs Huffman
 * 4. 解码边界：非法输入报错
 */

import {
  buildModel, arithEncode, arithDecode,
} from "./dist/core/tritArith.js";
import {
  buildHuffmanTree, huffCodes, huffEncode, huffDecode,
} from "./dist/core/tritHuffman.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三态算术编码（原生三进制熵编码）==");

// 1. 基本 round-trip
console.log("\n[1] 基本 round-trip（均匀分布）");
{
  const syms = [0, 1, -1, 0, 0, 1, -1, -1, 0, 1];
  const freqs = new Map();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  const model = buildModel(freqs);
  const code = arithEncode(syms, model);
  const back = arithDecode(code, model, syms.length);
  check("round-trip 无损", JSON.stringify(back) === JSON.stringify(syms), `code=${code}`);
}

// 2. 偏斜分布：算术 vs Huffman
console.log("\n[2] 偏斜分布效率：算术 vs Huffman（0 占 99%）");
{
  // 构造 0 占 99% 的三态流
  const N = 1000;
  const syms = [];
  for (let i = 0; i < N; i++) syms.push(i % 100 === 0 ? (i % 200 === 0 ? 1 : -1) : 0);
  // 统计
  const freqs = new Map();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);

  // 算术
  const model = buildModel(freqs);
  const arithCode = arithEncode(syms, model);
  const arithTrits = arithCode.length;
  const arithBits = tritsToBits([...arithCode].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0))).length;
  const backA = arithDecode(arithCode, model, N);
  check("算术 round-trip 无损", JSON.stringify(backA) === JSON.stringify(syms));

  // Huffman
  const tree = buildHuffmanTree(freqs);
  const hCodes = huffCodes(tree);
  const hStream = huffEncode(syms, hCodes);
  const hTrits = hStream.length;
  const hBits = tritsToBits([...hStream].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0))).length;
  const backH = huffDecode(hStream, hCodes, N);
  check("Huffman round-trip 无损", JSON.stringify(backH) === JSON.stringify(syms));

  // 熵下界（三进制熵）
  let h3 = 0;
  for (const f of freqs.values()) { const p = f / N; h3 -= p * Math.log(p) / Math.log(3); }
  const infoBits = h3 * N * Math.log2(3);

  console.log(`    📊 0 占 ${(freqs.get(0) / N * 100).toFixed(1)}%：`);
  console.log(`      Huffman: ${hStream.length} trit = ${hBits} bit (${(hBits / N).toFixed(3)} bit/符号)`);
  console.log(`      算术:   ${arithCode.length} trit = ${arithBits} bit (${(arithBits / N).toFixed(3)} bit/符号)`);
  console.log(`      信息下界: ${infoBits.toFixed(1)} bit = ${(infoBits / N).toFixed(3)} bit/符号`);
  check("算术 ≤ Huffman（偏斜分布算术更优）", arithBits <= hBits, `${arithBits} vs ${hBits}`);
  check("算术 < Huffman×0.3（偏斜分布本质优势）", arithBits <= hBits * 0.3, `${(arithBits / hBits * 100).toFixed(0)}%`);
}

// 3. 量级分层应用：真实照片差分值量级位
console.log("\n[3] 量级分层应用：真实照片差分值量级位");
{
  const W = 128, H = 128;
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    px.push({
      r: Math.max(0, Math.min(255, Math.floor(128 + 127 * Math.sin(x / 12) * Math.cos(y / 9)))),
      g: Math.max(0, Math.min(255, Math.floor((x / W) * 255))),
      b: Math.max(0, Math.min(255, Math.floor(128 + 100 * Math.sin((x + y) / 7)))),
    });
  }
  // 差分值 → 6 trit 平衡 → 量级位（高3）
  const toBal6 = (v) => {
    const digits = [];
    let n = v;
    for (let i = 0; i < 6; i++) {
      let r = n % 3; if (r < 0) r += 3;
      n = Math.floor((n - (r === 2 ? -1 : r)) / 3);
      digits.unshift(r === 2 ? -1 : r);
    }
    return digits.map((d) => (d === -1 ? "T" : String(d))).join("");
  };
  // 所有差分值的量级位（高3 trit）拼成三态流
  const magTrits = [];
  let prev = null;
  for (const p of px) {
    const diff = prev ? { r: p.r - prev.r, g: p.g - prev.g, b: p.b - prev.b } : { ...p };
    prev = p;
    for (const k of ["r", "g", "b"]) {
      const sym = toBal6(diff[k]);
      for (const c of sym.slice(0, 3)) magTrits.push(c === "T" ? -1 : c === "1" ? 1 : 0);
    }
  }
  const N = magTrits.length;
  const freqs = new Map();
  for (const s of magTrits) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  console.log(`    📊 量级位三态分布: 0=${(freqs.get(0) / N * 100).toFixed(2)}% 1=${(freqs.get(1) / N * 100).toFixed(2)}% T=${(freqs.get(-1) / N * 100).toFixed(2)}%`);

  // 算术
  const model = buildModel(freqs);
  const arithCode = arithEncode(magTrits, model);
  const arithBits = tritsToBits([...arithCode].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0))).length;
  const backA = arithDecode(arithCode, model, N);
  check("量级位算术 round-trip 无损", JSON.stringify(backA) === JSON.stringify(magTrits));

  // Huffman
  const tree = buildHuffmanTree(freqs);
  const hCodes = huffCodes(tree);
  const hStream = huffEncode(magTrits, hCodes);
  const hBits = tritsToBits([...hStream].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0))).length;

  // 理论熵
  let h3 = 0;
  for (const f of freqs.values()) { const p = f / N; h3 -= p * Math.log(p) / Math.log(3); }
  const infoBits = h3 * N * Math.log2(3);

  console.log(`      Huffman: ${hBits} bit (${(hBits / N).toFixed(4)} bit/三态符号)`);
  console.log(`      算术:   ${arithBits} bit (${(arithBits / N).toFixed(4)} bit/三态符号)`);
  console.log(`      信息下界: ${infoBits.toFixed(1)} bit (${(infoBits / N).toFixed(4)} bit/三态符号)`);
  check("量级位：算术 ≤ Huffman", arithBits <= hBits, `${arithBits} vs ${hBits}`);
  check("量级位：算术接近信息下界（≤ 1.3×）", arithBits <= infoBits * 1.3, `${(arithBits / infoBits).toFixed(2)}×`);
  console.log(`    💡 每三态符号 <1 bit → 量级层用算术编码比 Huffman（≥1 trit/符号）省 ${(100 - arithBits / hBits * 100).toFixed(1)}%`);
}

// 4. 错误处理
console.log("\n[4] 错误处理");
{
  try { buildModel(new Map()); check("空频率报错", false); } catch { check("空频率报错", true); }
  // 截断 code 不应静默补 0 解出（应在区间坍缩或解不出时报错）
  try {
    const syms = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const f = new Map([[0, 100], [1, 1], [-1, 1]]);
    const model = buildModel(f);
    const c = arithEncode(syms, model);
    // 故意截断一半
    const truncated = c.slice(0, Math.floor(c.length / 2));
    const back = arithDecode(truncated, model, syms.length);
    // 若没报错，检查结果是否合理（短 code 长 count 应该失败）
    check("截断 code 长 count 应报错", back.length < syms.length, `got ${back.length}/${syms.length}`);
  } catch {
    check("截断 code 长 count 应报错", true);
  }
}

// 5. 大数据量效率（消除固定开销影响）
console.log("\n[5] 大数据量效率：偏斜分布（N=100000，0 占 99%）");
{
  const N = 100000;
  const syms = [];
  for (let i = 0; i < N; i++) syms.push(i % 100 === 0 ? (i % 200 === 0 ? 1 : -1) : 0);
  const freqs = new Map();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  const model = buildModel(freqs);
  const code = arithEncode(syms, model);
  const bits = tritsToBits([...code].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0))).length;
  const back = arithDecode(code, model, N);
  check("N=100000 round-trip 无损", JSON.stringify(back) === JSON.stringify(syms));
  let h3 = 0;
  for (const f of freqs.values()) { const p = f / N; h3 -= p * Math.log(p) / Math.log(3); }
  const infoBits = h3 * N * Math.log2(3);
  console.log(`    📊 算术 ${bits} bit = ${(bits / N).toFixed(4)} bit/符号 | 信息下界 ${infoBits.toFixed(0)} bit = ${(infoBits / N).toFixed(4)} bit/符号 | ${(bits / infoBits).toFixed(3)}×`);
  check("大数据量算术 ≤ 1.3× 下界（消除固定开销）", bits <= infoBits * 1.3, `${(bits / infoBits).toFixed(2)}×`);
  // 对比 Huffman（≥1 trit/符号 = 1.585 bit）
  const hBits = N * 1.585;
  console.log(`    Huffman 理论最小 ${hBits} bit = ${(hBits / N).toFixed(3)} bit/符号`);
  check("算术远优于 Huffman（偏斜分布）", bits <= hBits * 0.3, `${(bits / hBits * 100).toFixed(0)}%`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
