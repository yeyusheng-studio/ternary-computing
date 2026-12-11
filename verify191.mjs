/** verify191 —— 整首歌 AT2 三进制原生存储·无损往返验证
 *
 * "AI 爱"（147.7s · 48kHz 立体声 · 709 万样本/声道）：
 *   mp3 → raw PCM → encodeAudio2（三进制 DPCM+KValue 算术编码）→ song.L/R.at2
 *   本验证：song.L/R.at2 → decodeAudio2 → 与 raw PCM **逐样本比对**。
 * 无损的定义：解码 == 原始，一个样本都不能差。
 */
import { readFileSync, existsSync } from "node:fs";
import { decodeAudio2 } from "./dist/core/ternaryAudio2.js";

/* 仓库不含演示素材时优雅跳过（数据可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/song_raw.pcm
if (!existsSync("demo/song_raw.pcm")) {
  console.log("\n⏭ SKIP：缺 demo/song_raw.pcm（整首歌原始 PCM）");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify191 · 整首歌三进制原生存储·无损往返 ===\n");

/* 原始 PCM（参照物） */
const buf = readFileSync("demo/song_raw.pcm");
const n = Math.floor(buf.length / 4);
const L = new Int16Array(n), R = new Int16Array(n);
for (let i = 0; i < n; i++) {
  L[i] = buf.readInt16LE(i * 4);
  R[i] = buf.readInt16LE(i * 4 + 2);
}

/* 三进制码流 → 解码 */
console.log("解码三进制码流…");
const streamL = readFileSync("demo/song.L.at2", "utf8").trim().split(/\r?\n/);
const streamR = readFileSync("demo/song.R.at2", "utf8").trim().split(/\r?\n/);
const t0 = Date.now();
const decL = decodeAudio2(streamL);
const decR = decodeAudio2(streamR);
console.log(`解码耗时 ${(Date.now() - t0) / 1000}s\n`);

const mf = JSON.parse(readFileSync("demo/song-manifest.json", "utf8"));
ok(streamL.length === mf.L.cells, "L 声道格数与 manifest 一致", `${streamL.length.toLocaleString()}`);
ok(streamR.length === mf.R.cells, "R 声道格数与 manifest 一致", `${streamR.length.toLocaleString()}`);
ok(decL.length === n, "L 解码样本数 == 原始", `${decL.length.toLocaleString()}`);
ok(decR.length === n, "R 解码样本数 == 原始", `${decR.length.toLocaleString()}`);

let eqL = true, firstL = -1;
for (let i = 0; i < n; i++) if (decL[i] !== L[i]) { eqL = false; firstL = i; break; }
ok(eqL, "L 声道逐样本无损", eqL ? "7,089,408 样本全等" : `首分歧 @${firstL}`);
let eqR = true, firstR = -1;
for (let i = 0; i < n; i++) if (decR[i] !== R[i]) { eqR = false; firstR = i; break; }
ok(eqR, "R 声道逐样本无损", eqR ? "7,089,408 样本全等" : `首分歧 @${firstR}`);

/* 池容量 */
const total = streamL.length + streamR.length;
ok(total <= 3 ** 15, "整首歌装进单个 3¹⁵ 池", `${total.toLocaleString()} / 14,348,907 = ${(total / 3 ** 15 * 100).toFixed(1)}%`);

/* 波形健全性：非静音、峰值合理 */
{
  let peak = 0, nz = 0;
  for (let i = 0; i < n; i += 7) { const a = Math.abs(L[i]); if (a > peak) peak = a; if (a > 500) nz++; }
  ok(peak > 5000 && nz > (n / 7) / 10, "L 声道为真实歌曲波形", `峰值 ${peak}，有声样本 ${Math.round(nz / (n / 7) * 100)}%`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  《AI 爱》147.7s 立体声 → 11,628,011 格三进制（无损 1.37×，3¹⁵ 池 81%）`);
if (fail > 0) process.exit(1);
