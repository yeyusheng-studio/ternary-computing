/**
 * verify171 —— 三态视频 v1：I/P 帧 + 跳过块 + 运动补偿 + RLE
 *
 * 对照二进制视频的最小骨架：
 *   I 帧（关键帧，空间 RLE）→ P 帧（只传变化块）→ 跳过块（P_Skip）→ 运动矢量（块匹配）。
 * 验证重点：逐像素无损往返、P 帧远小于 I 帧、运动矢量真的命中、码流驻池、
 * 关键帧可独立解码、非 8 整除尺寸（边界块）也正确。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import {
  encodeVideo, demoSource, makeDemoFrame, VideoDecoder,
  rleDecode, writeStreamToPool, readStreamFromPool, LEN_BASE,
} from "./dist/core/ternaryVideo.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 162, H = 90, N = 24, FPS = 24, KEY = 8;
const src = demoSource(W, H, N, FPS);

console.log("=== verify171 · 三态视频 v1（I/P 帧 + 运动补偿） ===\n");
const t0 = performance.now();
const v = encodeVideo(src, { keyInterval: KEY, blockSize: 8, search: 6 });
const encMs = performance.now() - t0;
console.log(`  ${W}×${H} ${N} 帧 @${FPS}fps · 编码 ${encMs.toFixed(0)}ms · 码流 ${v.streamCells} 格 · 压缩 ${v.ratio.toFixed(2)}×`);
console.log(`  I=${v.iFrames} P=${v.pFrames} · MV=${v.mvCount} · 池容量 ${v.poolSeconds.toFixed(1)}s\n`);

// 1. 全帧逐像素无损
const dec = new VideoDecoder(v.stream, v.spec);
let bad = 0, frames = 0;
for (let t = 0; t < N; t++) {
  const got = dec.next();
  if (!got) { bad += W * H; break; }
  const want = makeDemoFrame(W, H, t, N);
  for (let i = 0; i < want.length; i++) if (got.frame[i] !== want[i]) bad++;
  frames++;
}
ok(frames === N && bad === 0, "24 帧逐像素无损往返（I 帧 + P 帧 + 边界块）", `decode=${frames}/${N} bad=${bad}`);

// 2. 帧类型 / GOP
ok(v.iFrames === 3 && v.pFrames === 21 &&
  v.frames.every((f, i) => f.kind === (i % KEY === 0 ? "I" : "P")),
  "GOP=8：帧 0/8/16 为 I 帧，其余 P 帧");

// 3. 运动矢量真的命中（不是只有 skip + intra）
ok(v.mvCount > 0, "运动补偿命中：块在参考帧里找到真实位移", `MV=${v.mvCount}`);

// 4. P 帧显著小于 I 帧
const iSizes = v.frames.filter((f) => f.kind === "I").map((f) => f.length);
const pSizes = v.frames.filter((f) => f.kind === "P").map((f) => f.length);
const iAvg = iSizes.reduce((a, b) => a + b, 0) / iSizes.length;
const pAvg = pSizes.reduce((a, b) => a + b, 0) / pSizes.length;
ok(pAvg < iAvg / 4, "P 帧平均 < I 帧 1/4（时间预测有效）",
  `I≈${iAvg.toFixed(0)} 格 · P≈${pAvg.toFixed(0)} 格`);

// 5. 总体压缩率
ok(v.ratio > 10, "整体压缩 > 10×（相对原始 RGB27 帧）", `${v.ratio.toFixed(2)}×`);

// 6. 码流头自洽：长度/偏移/类型逐帧对齐
let pos = 0, headerOk = true;
for (const f of v.frames) {
  const kindOk = v.stream[pos] === (f.kind === "I" ? "1" : "T");
  const len = fromBalancedTernary(v.stream[pos + 2]) * LEN_BASE + fromBalancedTernary(v.stream[pos + 1]);
  if (!kindOk || len !== f.length || pos + 3 !== f.offset) headerOk = false;
  pos += 3 + len;
}
ok(headerOk && pos === v.streamCells, "帧头 [kind][lenLo][lenHi] 自洽，码流无空洞",
  `end=${pos}/${v.streamCells}`);

// 7. 码流驻统一池：写池 → 读回 → 解码仍逐像素全等
const pool = new TernaryFlatStore(14);
const AT = 100000;
writeStreamToPool(pool, AT, v.stream);
const back = readStreamFromPool(pool, AT, v.streamCells);
const dec2 = new VideoDecoder(back, v.spec);
let bad2 = 0;
for (let t = 0; t < N; t++) {
  const got = dec2.next();
  if (!got) { bad2 += W * H; break; }
  const want = makeDemoFrame(W, H, t, N);
  for (let i = 0; i < want.length; i++) if (got.frame[i] !== want[i]) bad2++;
}
ok(bad2 === 0, "码流整体驻 3¹⁴ 池（@100000），读回解码逐像素全等", `bad=${bad2}`);

// 8. 关键帧独立解码（GOP 恢复/seek）
const f8 = v.frames[8];
const iframe = rleDecode(v.stream.slice(f8.offset, f8.offset + f8.length), W * H).cells;
const want8 = makeDemoFrame(W, H, 8, N);
ok(f8.kind === "I" && iframe.every((c, i) => c === want8[i]),
  "帧 8（I 帧）可脱离前序帧独立解码（关键帧恢复）");

// 9. 486×270：更大尺寸 + 非 8 整除（486/8、270/8 均有余数）
const big = encodeVideo(demoSource(486, 270, 12, FPS), { keyInterval: 6, blockSize: 8, search: 6 });
const decB = new VideoDecoder(big.stream, big.spec);
let badB = 0;
for (let t = 0; t < 12; t++) {
  const got = decB.next();
  if (!got) { badB += 486 * 270; break; }
  const want = makeDemoFrame(486, 270, t, 12);
  for (let i = 0; i < want.length; i++) if (got.frame[i] !== want[i]) badB++;
}
ok(badB === 0 && big.ratio > 20 && big.poolSeconds > 30,
  "486×270（非 8 整除）无损往返 + 高压缩 + 池容量 > 30s",
  `${big.ratio.toFixed(2)}× · ${big.poolSeconds.toFixed(0)}s · bad=${badB}`);

// 10. 存储账：码流格数 × 帧率 = 每秒消耗，池可装时长自洽
const expectPool = 3 ** 14 / (v.streamCells / (N / FPS));
ok(Math.abs(v.poolSeconds - expectPool) < 0.01 && v.cellsPerSecond > 0,
  "池容量账目自洽（3¹⁴ ÷ 每秒码流格）", `${v.cellsPerSecond.toFixed(0)} 格/s → ${v.poolSeconds.toFixed(0)}s`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  I 帧空间压缩 + P 帧时间预测（skip/MV/intra）+ RLE —— 二进制视频骨架的三态实现");
if (fail > 0) process.exit(1);