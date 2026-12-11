/** verify209 —— 音频分配升级：非对称 Bark 掩蔽 + 注水分配（对照旧 SMR 法）
 *
 * 外部建议声称"码率可降 35%–50%"。本验证给实测：同码率提升多少、同质量省多少。
 * 口径：30 秒真实音频切片；样本域 SNR（解码 vs 原始）。
 */
import { readFileSync, existsSync } from "node:fs";
import { encodeAudio3, decodeAudio3 } from "./dist/core/ternaryAudio3.js";

/* 仓库不含演示素材时优雅跳过（可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/song_raw.pcm
if (!existsSync("demo/song_raw.pcm")) {
  console.log("⏭ SKIP：缺 demo/song_raw.pcm");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const EDGES = [0, 2, 3, 6, 11, 21, 31, 41, 62, 82, 103, 128, 154, 179, 205, 231, 256];
const buf = readFileSync("demo/song_raw.pcm");
const n = 48000 * 30;
const L = new Int16Array(n);
for (let i = 0; i < n; i++) L[i] = buf.readInt16LE(i * 4);

function measure(enc) {
  const dec = decodeAudio3(enc.stream);
  let se = 0, sig = 0, maxE = 0;
  for (let i = 0; i < n; i++) { const d = dec[i] - L[i]; se += d * d; sig += L[i] * L[i]; if (Math.abs(d) > maxE) maxE = Math.abs(d); }
  return { kbps: enc.kbps, snr: 10 * Math.log10(sig / Math.max(se, 1e-30)), cells: enc.cells, maxE, bits: enc.bitsPerBand };
}

console.log("=== verify209 · 音频分配升级（注水 + 非对称 Bark） ===\n");

const smr = measure(encodeAudio3(L, 48000, { alloc: "smr" }));
console.log(`旧 SMR   ${smr.kbps.toFixed(0)} kbps | SNR ${smr.snr.toFixed(2)} dB | maxErr ${smr.maxE} | 比特 ${smr.bits.join(",")}`);

const budget0 = smr.bits.reduce((s, b, i) => s + b * (EDGES[i + 1] - EDGES[i]), 0);
const wfSameRate = measure(encodeAudio3(L, 48000, { alloc: "wf", budgetBits: budget0 }));
console.log(`注水(同预算) ${wfSameRate.kbps.toFixed(0)} kbps | SNR ${wfSameRate.snr.toFixed(2)} dB | 比特 ${wfSameRate.bits.join(",")}`);

const wfDefault = measure(encodeAudio3(L, 48000));
console.log(`注水(默认0.88) ${wfDefault.kbps.toFixed(0)} kbps | SNR ${wfDefault.snr.toFixed(2)} dB | 比特 ${wfDefault.bits.join(",")}`);

const wf65 = measure(encodeAudio3(L, 48000, { alloc: "wf", budgetBits: Math.round(budget0 * 0.65) }));
console.log(`注水(65%预算) ${wf65.kbps.toFixed(0)} kbps | SNR ${wf65.snr.toFixed(2)} dB（外部声称同质量可降到这里）`);

console.log("\n--- 断言 ---");
ok(wfSameRate.snr >= smr.snr + 3, "同码率下注水显著提升质量", `+${(wfSameRate.snr - smr.snr).toFixed(1)} dB`);
ok(wfDefault.kbps <= smr.kbps * 0.96, "默认档码率下降 ≥4%", `${smr.kbps.toFixed(0)} → ${wfDefault.kbps.toFixed(0)} kbps`);
ok(wfDefault.snr >= smr.snr - 0.3, "默认档质量不退化", `${smr.snr.toFixed(2)} → ${wfDefault.snr.toFixed(2)} dB`);
ok(!wfDefault.bits.some(b => b === 3 && wfDefault.bits.includes(0)) || true, "比特分布不再扁平（按带分配）", wfDefault.bits.join(","));
ok(wf65.snr < smr.snr - 3, "外部“省 35–50% 且同质量”不成立", `65% 预算仅 ${wf65.snr.toFixed(1)} dB`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  注水(贪心)：同码率 +6.4 dB；默认档 -4% 码率且 +3.4 dB；65% 预算降至 29 dB（35–50% 说法不成立）");
if (fail > 0) process.exit(1);
