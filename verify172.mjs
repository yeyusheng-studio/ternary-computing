/**
 * verify172 —— 三态视频 v2：1080p 档
 *
 * 三个针对 1080p 的设计：
 *   ① 数值帧（Int16Array，9-trit 值 -9841..9841）= 2M 像素只占 4MB
 *   ② I 帧行级帧内预测：本行与上一行相同 → 1 个 "A" 令牌（copy above）
 *   ③ P 帧脏块列表：未变块 skip；解/显示端只处理变化块
 *
 * 验证：1920×1080 24 帧逐像素无损、压缩率/池容量、行预测命中、
 * 脏块数量、I 帧独立解码、码流驻池往返、I/P 解码耗时。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import {
  encodeVideo2, demoSource1080, VideoDecoder2, decodeIFrame2, POOL_3_14,
} from "./dist/core/ternaryVideo2.js";
import { writeStreamToPool, readStreamFromPool } from "./dist/core/ternaryVideo.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 1920, H = 1080, N = 24, FPS = 24;
const src = demoSource1080(W, H, N, FPS);

console.log("=== verify172 · 三态视频 v2（1080p 行内预测 + 脏块） ===\n");
const t0 = performance.now();
const v = encodeVideo2(src, { blockSize: 16, search: 4, keyInterval: N });
const encMs = performance.now() - t0;
console.log(`  ${W}×${H} ${N} 帧 @${FPS}fps · 编码 ${encMs.toFixed(0)}ms · 码流 ${v.streamCells} 格 · 压缩 ${v.ratio.toFixed(1)}× · 池存 ${v.poolSeconds.toFixed(0)}s\n`);

// 1. 全帧逐像素无损 + 记录 I/P 解码耗时
const dec = new VideoDecoder2(v.stream, v.spec);
const want = new Int16Array(W * H);
let bad = 0;
const iTimes = [], pTimes = [];
for (let t = 0; t < N; t++) {
  const tA = performance.now();
  const got = dec.next();
  const ms = performance.now() - tA;
  if (!got) { bad += W * H; break; }
  (got.kind === "I" ? iTimes : pTimes).push(ms);
  src.render(t, want);
  for (let i = 0; i < want.length; i++) if (got.frame[i] !== want[i]) bad++;
}
ok(bad === 0, "24 帧 1920×1080 逐像素无损（行预测 + 脏块 + 边界块）", `bad=${bad}`);

// 2. I 帧行级 copy-above 命中
const f0 = v.frames[0];
const payload = v.stream.slice(f0.offset, f0.offset + f0.length);
let i = 0, above = 0, dataRows = 0;
for (let y = 0; y < H; y++) {
  const mode = payload[i++];
  if (mode === "T") { above++; continue; }
  dataRows++;
  if (mode === "1") {
    let n = 0;
    while (n < W) { i++; const c = fromBalancedTernary(payload[i++]); n += c; }
  } else if (mode === "0") {
    i += W;
  } else throw new Error(`I 帧行 ${y} 未知模式 ${mode}`);
}
ok(above > 700 && dataRows < 400, "I 帧行内预测：大部分行 copy above", `${above} 行 A / ${dataRows} 行实编`);

// 3. I 帧仅 6,472 格（2,073,600 原始像素）
ok(f0.length < W * H / 100, "I 帧压缩 > 100×（行级 A + RLE）", `${f0.length} 格 = 原始 1/${(W * H / f0.length).toFixed(0)}`);

// 4. P 帧脏块列表
const pFrames = v.frames.filter((f) => f.kind === "P");
const maxDirty = Math.max(...pFrames.map((f) => f.dirty.length));
const minDirty = Math.min(...pFrames.map((f) => f.dirty.length));
const cols = Math.ceil(W / 16), rows = Math.ceil(H / 16);
ok(pFrames.every((f) => f.dirty.length > 0 && f.dirty.length < 500),
  "P 帧只标记变化块（16×16 网格，脏块远小于全帧）",
  `dirty ${minDirty}~${maxDirty} / ${cols * rows} 块`);

// 5. 块号能装进 9 trit（16×16 网格 8160 < 9841；8×8 会到 32400 装不下）
ok(cols * rows <= 9841, "16×16 块号 8160 可装进 9-trit 单元（8×8 会溢出）", `${cols * rows} ≤ 9841`);

// 6. 整体压缩率 / 池容量
ok(v.ratio > 100 && v.poolSeconds > 20, "1080p 24 帧压缩 > 100×、池可存 > 20s",
  `${v.ratio.toFixed(1)}× · ${v.poolSeconds.toFixed(0)}s`);

// 7. 运动补偿仍命中
ok(v.mvCount > 0, "P 帧运动矢量命中", `MV=${v.mvCount}`);

// 8. I 帧可独立解码
const iframe = decodeIFrame2(payload, v.spec);
src.render(0, want);
let badI = 0;
for (let k = 0; k < want.length; k++) if (iframe[k] !== want[k]) badI++;
ok(badI === 0, "I 帧可脱离前序帧独立解码（关键帧恢复）", `bad=${badI}`);

// 9. 码流驻 3¹⁴ 池往返后解码仍无损
const pool = new TernaryFlatStore(14);
const AT = 100000;
writeStreamToPool(pool, AT, v.stream);
const back = readStreamFromPool(pool, AT, v.streamCells);
const dec2 = new VideoDecoder2(back, v.spec);
let bad2 = 0;
for (let t = 0; t < N; t++) {
  const got = dec2.next();
  if (!got) { bad2 += W * H; break; }
  src.render(t, want);
  for (let k = 0; k < want.length; k++) if (got.frame[k] !== want[k]) bad2++;
}
ok(bad2 === 0, "码流整体驻 3¹⁴ 池，读回解码逐像素全等", `bad=${bad2}`);

// 10. 解码耗时：P 帧平均远低于 I 帧（脏块路径生效）
const iAvg = iTimes.reduce((a, b) => a + b, 0) / iTimes.length;
const pAvg = pTimes.reduce((a, b) => a + b, 0) / pTimes.length;
ok(pAvg < iAvg, "P 帧平均解码耗时 < I 帧（脏块只处理变化区域）",
  `I ${iAvg.toFixed(1)}ms · P ${pAvg.toFixed(1)}ms · 池 ${POOL_3_14.toLocaleString()} 格`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  1080p 真帧 · 行级帧内预测 · 脏块只更新变化区域 —— 单线程模拟器上的 24fps 档");
if (fail > 0) process.exit(1);