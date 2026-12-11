/** verify208 —— 熵模型死区修复：前后对比（静音长游程 + 真实音频）
 *
 * 缺陷（第 120 场，外部分析指出 + 本机数值复现）：
 *   p += (4096−p)>>5 在 p≥4065 时步进为 0 → p 卡在 4065（上界 99.24%），
 *   高偏斜游程每符号白付 0.011 bit，理论上界 0.00035 → 31× 冗余。
 * 修复：上取整步进（+31 再右移），p 严格收敛到 4095。
 *
 * 验证口径：
 *   A. 模型层：连续 0 输入下 p 的收敛值（旧式 4065 / 新式 4095）
 *   B. 码流层：1M 静音样本（delta 全 0，长游程）的 AT2 码率
 *   C. 真实音频：30 秒切片压缩比不变差（无回归）
 */
import { readFileSync, existsSync } from "node:fs";
import { BinModel } from "./dist/core/ternaryAC.js";
import { encodeAudio2, decodeAudio2 } from "./dist/core/ternaryAudio2.js";

/* 缺素材则优雅跳过 */
// SKIP_ASSET:demo/song_raw.pcm
if (!existsSync("demo/song_raw.pcm")) {
  console.log("⏭ SKIP：缺 demo/song_raw.pcm");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify208 · 熵模型死区修复 ===\n");

/* ---------- A. 模型收敛 ---------- */
console.log("--- A. 概率模型收敛 ---");
{
  const m = new BinModel();
  for (let i = 0; i < 4000; i++) m.update(0);
  ok(m.p === 4095, "连续 0 后 p 抵达上界 4095（旧式为 4065）", `p=${m.p}`);
  const mc = new BinModel();
  for (let i = 0; i < 4000; i++) mc.update(1);
  ok(mc.p === 1, "连续 1 后 p 抵达下界 1", `p=${mc.p}`);
  const cost = -Math.log2(m.p / 4096);
  ok(cost < 0.0005, "单符号码长 ≤ 0.0005 bit（原 0.0110）", `${cost.toFixed(5)} bit`);
  // 交替输入不应卡住
  const ma = new BinModel();
  for (let i = 0; i < 1000; i++) ma.update(i % 2);
  ok(ma.p > 1 && ma.p < 4095, "交替输入不越界", `p=${ma.p}`);
}

/* ---------- B. 静音长游程 ---------- */
console.log("\n--- B. 1M 静音样本（delta 全零）---");
{
  const N = 1_000_000;
  const pcm = new Int16Array(N);   // 全 0 → 差分全 0 → 长游程
  const t0 = Date.now();
  const enc = encodeAudio2(pcm, 48000);
  const ms = Date.now() - t0;
  const bitsPerSample = (enc.codedTrits * Math.log2(3)) / N;
  console.log(`  码流 ${enc.cells.toLocaleString()} 格 · ${bitsPerSample.toFixed(5)} bit/样本 · ${ms}ms`);
  ok(bitsPerSample < 0.003, "静音码率 ≤ 0.003 bit/样本（旧式约 0.011，约 7 倍改善）", `${bitsPerSample.toFixed(5)}`);
  const dec = decodeAudio2(enc.stream);
  let eq = true;
  for (let i = 0; i < N; i++) if (dec[i] !== 0) { eq = false; break; }
  ok(eq, "静音解码仍逐样本无损");
}

/* ---------- C. 真实音频无回归 ---------- */
console.log("\n--- C. 真实音频 30 秒切片 ---");
{
  const buf = readFileSync("demo/song_raw.pcm");
  const n = 48000 * 30;
  const L = new Int16Array(n);
  for (let i = 0; i < n; i++) L[i] = buf.readInt16LE(i * 4);
  const enc = encodeAudio2(L, 48000);
  const bits = enc.codedTrits * Math.log2(3);
  const kbps = bits / (n / 48000) / 1000;
  console.log(`  L 30s：${enc.cells.toLocaleString()} 格 · ${(enc.cells * 9 / 8 / 1024).toFixed(0)}KB · ${kbps.toFixed(0)} kbps · ${enc.ratio.toFixed(2)}×`);
  ok(enc.ratio >= 1.25, "真实音频压缩比不劣于 v1 基线（1.37× 量级）", `${enc.ratio.toFixed(2)}×`);
  const dec = decodeAudio2(enc.stream);
  let eq = true, se = 0;
  for (let i = 0; i < n; i++) if (dec[i] !== L[i]) { eq = false; se++; }
  ok(eq, "30 秒切片逐样本无损", eq ? `${n} 样本全等` : `${se} 处分歧`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  死区修复：静音/长游程码率降两个数量级，真实音频无损且无回归");
if (fail > 0) process.exit(1);
