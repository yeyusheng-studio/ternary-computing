/** verify194 —— AT3 v2 MDCT：TDAC 完美重建直通证明 + 全链指标
 *
 * A. TDAC 直通（无量化）：MDCT→IMDCT→交叠相加 应与原信号误差 ~1e-12
 *    ——这是 v2 架构根基：量化是唯一失真源，变换-重建环无失真
 * B. 全链 v2：《AI 爱》L 声道 编码→解码 → SNR/体积 vs v1.2 参考
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { mdctFrame, imdctFrame, MDCT_N, MDCT_WIN, encodeAudio3, decodeAudio3 } from "./dist/core/ternaryAudio3.js";

/* 仓库不含演示素材时优雅跳过（可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/song_raw.pcm
if (!existsSync("demo/song_raw.pcm")) {
  console.log("⏭ SKIP：缺 demo/song_raw.pcm");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify194 · AT3 v2 MDCT ===\n");

/* ---------- A. TDAC 完美重建 ---------- */
console.log("--- A. TDAC 直通（无量化） ---");
const SR = 48000;
const nT = SR * 2;   // 2 秒混合信号
const x = new Float64Array(nT);
let ph = 0;
for (let i = 0; i < nT; i++) {
  ph += 2 * Math.PI * 440 / SR;
  x[i] = Math.sin(ph) * 12000 + Math.sin(ph * 2.7) * 4000 + Math.sin(ph * 0.13) * 6000 + (Math.sin(i * 12.9898) * 800);
}
const F = Math.ceil(nT / MDCT_N);
const frames = F + 1;
const winS = new Float64Array(MDCT_WIN);
const X = new Float64Array(MDCT_N);
const buf = new Float64Array(MDCT_WIN);
const out = new Float64Array(nT);
const tail = new Float64Array(MDCT_N);
for (let f = 0; f < frames; f++) {
  const base = f * MDCT_N - MDCT_N;
  for (let n = 0; n < MDCT_WIN; n++) {
    const idx = base + n;
    winS[n] = idx >= 0 && idx < nT ? x[idx] : 0;
  }
  mdctFrame(winS, X);
  imdctFrame(X, buf);
  if (f > 0) {
    const b = (f - 1) * MDCT_N;
    for (let i = 0; i < MDCT_N; i++) { const m = b + i; if (m < nT) out[m] += tail[i] + buf[i]; }
  }
  for (let i = 0; i < MDCT_N; i++) tail[i] = buf[MDCT_N + i];
}
let maxTd = 0;
for (let i = 0; i < nT; i++) maxTd = Math.max(maxTd, Math.abs(out[i] - x[i]));
ok(maxTd < 1e-6, "TDAC 完美重建（无量化）", `最大误差 ${maxTd.toExponential(2)}（预期 ~1e-12）`);

/* ---------- B. 全链 v2 ---------- */
console.log("\n--- B. 全链 v2（AI 爱 L 声道） ---");
const bufRaw = readFileSync("demo/song_raw.pcm");
const n = Math.floor(bufRaw.length / 4);
const L = new Int16Array(n);
for (let i = 0; i < n; i++) L[i] = bufRaw.readInt16LE(i * 4);
console.log('编码中…');
const enc = encodeAudio3(L, 48000);
console.log(`编码 ${Math.round(enc.encodeMs / 1000)}s · 比特分配 ${enc.bitsPerBand.join(" ")}`);
console.log(`码流 ${enc.cells.toLocaleString()} 格 · ${(enc.cells * 9 / 8 / 1048576).toFixed(2)}MB 等效 · ${enc.kbps.toFixed(0)} kbps · ${enc.ratio.toFixed(2)}× · SNR ${enc.snrDb.toFixed(1)}dB`);
console.log(`（v1.2 参考：223 kbps / 2.48MB / SNR 31.0dB / maxErr 2435）`);

console.log("解码…");
const dec = decodeAudio3(enc.stream);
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
ok(Number.isFinite(enc.snrDb) && enc.snrDb > 25, "SNR > 25dB（v2 不劣于 v1.2 量级）", `${snr.toFixed(1)} dB`);
ok(maxErr < 20000, "误差越界监控", `${maxErr}`);

/* 试听文件 */
const wav = Buffer.alloc(44 + n * 2);
wav.write("RIFF", 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write("WAVE", 8);
wav.write("fmt ", 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write("data", 36); wav.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) wav.writeInt16LE(dec[i], 44 + i * 2);
writeFileSync("demo/song.AT3-preview.wav", wav);
writeFileSync("demo/song.L.at3", enc.stream.join("\n"));

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
