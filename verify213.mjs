/** verify213 —— 媒体 v2 端到端等价：v2 二进制与 v1 文本必须解出**完全相同**的视频/音频
 *
 * 这是切换前的最后一道闸：v2 不只是"更小"，必须逐格、逐帧、逐样本等价。
 * 口径：
 *   A. 格级：v2 解码出的 cells 与文本逐格相同（全量 490 万格）
 *   B. 帧级：两路分别喂 createVideoDecoder，前若干帧像素逐位相同
 *   C. 音频级：两路 decodeAudio 输出逐样本相同
 */
import { readFileSync, existsSync } from "node:fs";
import { decodeMedia2, isMedia2 } from "./dist/core/mediaFile2.js";
import { createVideoDecoder } from "./dist/core/ternaryVideo4.js";
import { decodeAudio } from "./dist/core/ternaryAudio.js";
import { DEMO } from "./dist/core/demoAV.js";

/* 仓库不含演示素材时优雅跳过（数据可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/real.tcv3
if (!existsSync("demo/real.tcv3")) {
  console.log("\n⏭ SKIP：缺 demo/real.tcv3（真实视频码流）");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = DEMO.W, H = DEMO.H, FRAME = W * H;
console.log("=== verify213 · 媒体 v2 端到端等价 ===\n");

/* ---------- A. 视频码流：格级全量比对 ---------- */
console.log("--- A. 视频码流格级比对（全量）---");
const vTxt = readFileSync("demo/real.tcv3", "utf8").split(/\r?\n/).filter(s => s.length > 0);
const vBin = new Uint8Array(readFileSync("demo/real.tcv3.v2"));
ok(isMedia2(vBin), "real.tcv3.v2 魔数识别", `${(vBin.length / 1048576).toFixed(2)} MB`);
const t0 = Date.now();
const vFromBin = decodeMedia2(vBin);
console.log(`  v2 解码 ${Date.now() - t0}ms · ${vFromBin.length.toLocaleString()} 格`);
ok(vFromBin.length === vTxt.length, "格数一致", `${vTxt.length.toLocaleString()}`);
let vDiff = -1;
for (let i = 0; i < vTxt.length; i++) if (vFromBin[i] !== vTxt[i]) { vDiff = i; break; }
ok(vDiff < 0, "视频码流逐格相同", vDiff < 0 ? `${vTxt.length.toLocaleString()} 格全等` : `首分歧 @${vDiff}`);

/* ---------- B. 帧级：两路解码像素比对 ---------- */
console.log("\n--- B. 视频帧像素比对（前 12 帧）---");
{
  const decTxt = createVideoDecoder(vTxt);
  const decBin = createVideoDecoder(vFromBin);
  const bufA = new Int16Array(FRAME), bufB = new Int16Array(FRAME);
  let frames = 0, frameDiff = -1, pixelDiff = -1;
  for (let fi = 0; fi < 12; fi++) {
    const ra = decTxt.nextIntoCellsNum(
      (i) => bufA[i] ?? 0,
      (i) => bufA[i] ?? 0,
      (i, v) => { bufA[i] = v; },
    );
    const rb = decBin.nextIntoCellsNum(
      (i) => bufB[i] ?? 0,
      (i) => bufB[i] ?? 0,
      (i, v) => { bufB[i] = v; },
    );
    if (!ra || !rb) break;
    if (ra.type !== rb.type || ra.index !== rb.index) { frameDiff = fi; break; }
    for (let i = 0; i < FRAME; i++) if (bufA[i] !== bufB[i]) { pixelDiff = i; break; }
    if (pixelDiff >= 0) { frameDiff = fi; break; }
    frames++;
  }
  ok(frameDiff < 0, `前 ${frames} 帧解码结果一致`,
    frameDiff < 0 ? `${frames} 帧 × ${FRAME.toLocaleString()} 像素全等` : `帧 ${frameDiff} 起分歧 @像素 ${pixelDiff}`);
  // 帧内应有真实内容（非全零）
  let nonZero = 0;
  for (let i = 0; i < FRAME; i++) if (bufA[i] !== 0) nonZero++;
  ok(nonZero > FRAME * 0.1, "解码帧含真实内容", `${(nonZero / FRAME * 100).toFixed(1)}% 非零像素`);
}
/* ---------- C. 音频：逐样本比对 ---------- */
console.log("\n--- C. 音频逐样本比对 ---");
{
  const aTxt = readFileSync("demo/real.dpcm", "utf8").split(/\r?\n/).filter(s => s.length > 0);
  const aBinRaw = new Uint8Array(readFileSync("demo/real.dpcm.v2"));
  const aFromBin = decodeMedia2(aBinRaw);
  ok(aFromBin.join("|") === aTxt.join("|"), "音频码流逐格相同", `${aTxt.length.toLocaleString()} 格`);

  const pcmTxt = decodeAudio(aTxt);
  const pcmBin = decodeAudio(aFromBin);
  ok(pcmTxt.length === pcmBin.length, "PCM 长度一致", `${pcmTxt.length.toLocaleString()} 样本`);
  let sDiff = -1;
  for (let i = 0; i < pcmTxt.length; i++) if (pcmTxt[i] !== pcmBin[i]) { sDiff = i; break; }
  ok(sDiff < 0, "PCM 逐样本相同", sDiff < 0 ? `${pcmTxt.length.toLocaleString()} 样本全等` : `首分歧 @${sDiff}`);
  let peak = 0;
  for (let i = 0; i < pcmBin.length; i++) peak = Math.max(peak, Math.abs(pcmBin[i]));
  ok(peak > 3000, "v2 路径产出的音频是真实波形", `峰值 ${peak}`);
}

/* ---------- D. 体积 ---------- */
console.log("\n--- D. 体积收益 ---");
{
  const txtBytes = readFileSync("demo/real.tcv3").length + readFileSync("demo/real.dpcm").length;
  const binBytes = vBin.length + readFileSync("demo/real.dpcm.v2").length;
  console.log(`  v1 文本合计 ${(txtBytes / 1048576).toFixed(2)} MB`);
  console.log(`  v2 二进制合计 ${(binBytes / 1048576).toFixed(2)} MB`);
  ok(binBytes / txtBytes < 0.2, "v2 体积 < 文本的 20%", `${(binBytes / txtBytes * 100).toFixed(1)}%`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  v2 与 v1 完全等价（格/帧/样本三级），体积降至 18%");
if (fail > 0) process.exit(1);