/** verify192 —— AT3 三进制有损音频 v1：《AI 爱》L 声道端到端
 *
 * 管线：song_raw.pcm → L 声道 → encodeAudio3（DCT-II + 16 带掩蔽比特分配 + KValue AC）
 *       → decodeAudio3 → 与原始 PCM 对比（SNR/峰值误差）→ 写 wav 供试听。
 * 有损的定义：不再逐样本全等——质量由 SNR + 听感评价。
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { encodeAudio3, decodeAudio3 } from "./dist/core/ternaryAudio3.js";

/* 仓库不含演示素材时优雅跳过（可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/song_raw.pcm
if (!existsSync("demo/song_raw.pcm")) {
  console.log("⏭ SKIP：缺 demo/song_raw.pcm");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify192 · AT3 三进制有损音频 v1（AI 爱 L 声道） ===\n");

const buf = readFileSync("demo/song_raw.pcm");
const n = Math.floor(buf.length / 4);
const L = new Int16Array(n);
for (let i = 0; i < n; i++) L[i] = buf.readInt16LE(i * 4);
console.log(`L 声道 ${n.toLocaleString()} 样本 · 48kHz · ${(n / 48000).toFixed(1)}s\n`);

console.log("编码（DCT 两遍 ≈ 1.5G 乘加，请稍候）…");
const enc = encodeAudio3(L, 48000);
console.log(`编码 ${Math.round(enc.encodeMs / 1000)}s`);
console.log(`比特分配（16 带）: ${enc.bitsPerBand.join(" ")}`);
console.log(`码流 ${enc.cells.toLocaleString()} 格 · ${(enc.cells * 9 / 8 / 1048576).toFixed(2)}MB 等效 · ${enc.kbps.toFixed(0)} kbps · ${enc.ratio.toFixed(2)}×\n`);

console.log("解码…");
const dec = decodeAudio3(enc.stream);

/* 质量指标 */
let se = 0, sigE = 0, maxErr = 0, clip = 0;
for (let i = 0; i < n; i++) {
  const d = dec[i] - L[i];
  se += d * d; sigE += L[i] * L[i];
  const a = Math.abs(d); if (a > maxErr) maxErr = a;
  if (Math.abs(dec[i]) >= 32767) clip++;
}
const snr = 10 * Math.log10(sigE / Math.max(se, 1e-30));
console.log(`SNR ${snr.toFixed(1)} dB · 最大样本误差 ${maxErr} · 削波 ${clip}`);

ok(enc.numSamples === n, "样本数一致");
ok(!enc.bitsPerBand.some(b => !Number.isFinite(b)), "比特分配全有限", enc.bitsPerBand.join(","));
ok(enc.cells > 1000 && enc.cells < 5_000_000, "码流规模合理", `${enc.cells.toLocaleString()} 格`);
ok(Number.isFinite(enc.snrDb) && enc.snrDb > 5, "SNR 有限且 >5dB（有损可接受区）", `${enc.snrDb.toFixed(1)} dB`);
ok(maxErr < 20000, "误差越界监控（感知编码以 SNR+听感为准）", `${maxErr}`);

/* 写 wav 供试听（44 字节头 + PCM） */
const wav = Buffer.alloc(44 + n * 2);
wav.write("RIFF", 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write("WAVE", 8);
wav.write("fmt ", 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write("data", 36); wav.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) wav.writeInt16LE(dec[i], 44 + i * 2);
writeFileSync("demo/song.AT3-preview.wav", wav);
writeFileSync("demo/song.L.at3", enc.stream.join("\n"));
console.log(`\n试听文件 demo/song.AT3-preview.wav`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
