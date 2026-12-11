/**
 * verify76：分块自适应算术编码（局部频率模型）
 *
 * 待办（discussion-log 第 56 场）：自适应算术编码。
 * v2 说明（第 57 场诚实修正）：v1 纯拉普拉斯全集自适应被证伪（学习期长，
 * 强偏斜比静态差 100×）。v2 = 分块自适应：每 4096 符号独立静态模型，
 * 块间模型变化被捕捉（DEFLATE 也分块建 Huffman 表）。
 *
 * 验证：
 * 1. 基本 round-trip
 * 2. 偏斜分布 round-trip + 效率 vs 全静态（分块应 ≤ 全静态，因块间适应）
 * 3. 渐变（分布漂移）round-trip + 分块优势展示
 * 4. 错误处理
 */

import { blockAdaptiveEncode, blockAdaptiveDecode, arithEncodeAdaptive, arithDecodeAdaptive } from "./dist/core/tritArithAdaptive.js";
import { buildModel, arithEncode } from "./dist/core/tritArith.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 分块自适应算术编码（局部频率模型）==");

// 1. 基本 round-trip
console.log("\n[1] 基本 round-trip");
{
  const syms = [0, 1, -1, 0, 0, 1, -1, -1, 0, 1];
  const file = blockAdaptiveEncode(syms);
  const back = blockAdaptiveDecode(file);
  check("round-trip 无损", JSON.stringify(back) === JSON.stringify(syms));
}

// 2. 偏斜分布
console.log("\n[2] 偏斜分布（N=20000，0 占 99%）：分块 vs 全静态");
{
  const N = 20000;
  const syms = [];
  for (let i = 0; i < N; i++) syms.push(i % 100 === 0 ? (i % 200 === 0 ? 1 : -1) : 0);

  // 分块（数据流部分 ≈ 每块编码 trit）
  const file = blockAdaptiveEncode(syms);
  const back = blockAdaptiveDecode(file);
  check("分块 round-trip 无损", JSON.stringify(back) === JSON.stringify(syms));
  // 统计分块数据 trit（B/C/频率行之外）
  const lines = file.split("\n");
  let dataTrits = 0, freqBytes = 0;
  let inBlock = false;
  for (const l of lines) {
    const t = l.trim();
    if (t.startsWith("B ")) { inBlock = true; continue; }
    if (t.startsWith("C ") || t.startsWith("BLOCKS")) continue;
    if (inBlock) {
      if (/^[Tt01]+$/.test(t)) dataTrits += t.length;
      else if (/^-\d+ \d+$/.test(t)) freqBytes += t.length; // 频率行
    }
  }
  const dataBits = Math.ceil(dataTrits * Math.log2(3));
  const freqBits = freqBytes * 4; // 频率行字符的粗略 bit 开销

  // 全静态
  const freqs = new Map();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  const model = buildModel(freqs);
  const sCode = arithEncode(syms, model);
  const sBits = tritsToBits([...sCode].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0))).length;
  const sTableBits = freqs.size * 6 * 8;

  // 信息下界
  let h3 = 0;
  for (const f of freqs.values()) { const p = f / N; h3 -= p * Math.log(p) / Math.log(3); }
  const infoBits = h3 * N * Math.log2(3);

  console.log(`    分块: 数据 ${dataBits} bit + 频率 ≈${freqBits} bit = ${(dataBits + freqBits) / N} bit/符号`);
  console.log(`    全静态: ${sBits} + 码表 ${sTableBits} = ${(sBits + sTableBits) / N} bit/符号`);
  console.log(`    下界: ${(infoBits / N).toFixed(4)} bit/符号`);
  check("分块 round-trip 无损", JSON.stringify(back) === JSON.stringify(syms));
  check("分块 ≤ 全静态（块间适应）", dataBits + freqBits <= sBits + sTableBits, `${dataBits + freqBits} vs ${sBits + sTableBits}`);
  check("分块接近下界（≤2×）", dataBits + freqBits <= infoBits * 2, `${((dataBits + freqBits) / infoBits).toFixed(2)}×`);
}

// 3. 渐变分布（分布漂移：前半全是 0，后半全是 1）
console.log("\n[3] 分布漂移（前 20000 全 0，后 20000 全 1）");
{
  const syms = [];
  for (let i = 0; i < 20000; i++) syms.push(0);
  for (let i = 0; i < 20000; i++) syms.push(1);

  // 分块（块内同质 → 每块频率极偏斜）
  const file = blockAdaptiveEncode(syms);
  const back = blockAdaptiveDecode(file);
  check("漂移 round-trip 无损", JSON.stringify(back) === JSON.stringify(syms));
  const lines = file.split("\n");
  let dataTrits = 0;
  for (const l of lines) {
    const t = l.trim();
    if (/^[Tt01]+$/.test(t)) dataTrits += t.length;
  }
  const dataBits = Math.ceil(dataTrits * Math.log2(3));
  const perSym = dataBits / syms.length;
  console.log(`    分块: ${perSym.toFixed(4)} bit/符号（块内同质 → 每块 ~1 符号）`);
  // 全静态：两个值各 50% → 熵 1 bit/符号
  const freqs = new Map([[0, 20000], [1, 20000]]);
  const model = buildModel(freqs);
  const sCode = arithEncode(syms, model);
  const sBits = tritsToBits([...sCode].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0))).length;
  console.log(`    全静态: ${(sBits / syms.length).toFixed(4)} bit/符号`);
  check("漂移分布分块 << 全静态（分布漂移场景分块大幅胜出）", dataBits < sBits * 0.3, `${dataBits} vs ${sBits}`);
}

// 4. 错误处理
console.log("\n[4] 错误处理");
{
  try { blockAdaptiveDecode("随便"); check("非格式报错", false); } catch { check("非格式报错", true); }
  try { blockAdaptiveDecode("BLOCKS 2\nB 3\nC 1\n0 3\nTTT"); check("缺块报错", false); } catch { check("缺块报错", true); }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
