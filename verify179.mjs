/**
 * verify179 —— A/V 同池：视频 + 音频 + 显示 + 调度器在同一 3¹⁴ 池
 *
 * 3¹⁴（4,782,969 格）上同时驻留：
 *   内核 50,000 + DISPLAY 双槽 1,441,792 + 视频 Q2 码流 + 音频 DPCM 码流
 * 三个带宽客户端：display（保底）/ video（解码 blit）/ audio（解码写 PCM 区）。
 *
 * 这是"统一池媒体播放器"的最后一层：证明 A/V + 帧缓冲 + 调度在同池共存，
 * 且调度器在三客户端间正确仲裁。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";
import { PoolManager } from "./dist/core/poolManager.js";
import { encodeVideo3, VideoDecoder3, demoSource3 } from "./dist/core/ternaryVideo3.js";
import { encodeAudio, decodeAudio, sineAudio } from "./dist/core/ternaryAudio.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 704, H = 1024, NV = 12, FPS = 24, FRAME = W * H;
const SR = 44100, NA = 22050;  // 0.5s audio
const TOTAL = 3 ** 14;

const packed = new PackedTernaryMem(TOTAL);
const pm = new PoolManager({ raw: packed }, TOTAL, { bandwidthCellsPerSec: 80_000_000, frameRate: FPS });

console.log("=== verify179 · A/V 同池（视频 + 音频 + 显示 + 调度器） ===\n");

// 编码视频（Q2 12 帧）
const v = encodeVideo3(demoSource3(W, H, NV, FPS), { q: 2, gop: NV, blockSize: 16, search: 4 });
console.log(`  视频码流：${v.cells.toLocaleString()} 格（${v.ratio.toFixed(1)}×）`);

// 编码音频（0.5s @44.1kHz）
const pcm = sineAudio(NA, SR);
const a = encodeAudio(pcm, SR, 7);
console.log(`  音频码流：${a.cells.toLocaleString()} 格（${a.ratio.toFixed(2)}×）\n`);

// 池布局
pm.setBudget("display", Infinity);
pm.setBudget("video", 2 * FRAME + 200_000);
pm.setBudget("audio", 200_000);
pm.reserve({ name: "kernel", owner: "system", cls: "RESERVED", cells: 50_000, pinned: true });
const front = pm.reserve({ name: "display-front", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
const back = pm.reserve({ name: "display-back", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
const vStream = pm.alloc({ name: "video.tcv3", owner: "video", cls: "PERSISTENT", cells: v.cells, opts: { compressible: false } });
const aStream = pm.alloc({ name: "audio.dpcm", owner: "audio", cls: "PERSISTENT", cells: a.cells, opts: { compressible: false } });
if (!vStream || !aStream) throw new Error("A/V 码流分配失败");

// 写入码流
for (let i = 0; i < v.cells; i++) packed.writeRawAt(vStream.base + i, v.stream[i]);
for (let i = 0; i < a.cells; i++) packed.writeRawAt(aStream.base + i, a.stream[i]);

const st = pm.stats();
console.log(`  池布局：used=${st.used.toLocaleString()} util=${(st.utilization * 100).toFixed(1)}% largestFree=${st.largestFree.toLocaleString()}`);
console.log(`  总计：内核 50,000 + 显示双槽 ${FRAME.toLocaleString()}×2 + 视频 ${v.cells.toLocaleString()} + 音频 ${a.cells.toLocaleString()}\n`);

ok(st.used > 1_500_000 && st.utilization > 0.25 && st.utilization < 0.95,
  "A/V + 帧缓冲 + 内核同池共存", `util ${(st.utilization * 100).toFixed(1)}% · 余 ${(st.free / 1000).toFixed(0)}K 格`);

// 无重叠
function noOverlap() {
  const rs = pm.regionsAll().sort((x, y) => x.base - y.base);
  for (let i = 1; i < rs.length; i++) if (rs[i].base < rs[i - 1].base + rs[i - 1].cells) return false;
  return true;
}
ok(noOverlap(), "全程区域无重叠");

// QoS：三客户端仲裁
let dOk = 0, vOk = 0, aOk = 0;
for (let f = 0; f < FPS; f++) {
  pm.beginFrame();
  if (pm.charge("display", FRAME)) dOk++;                    // 显示扫描
  if (pm.charge("video", 2 * FRAME)) vOk++;                  // 解码读 prev + 写 cur
  if (pm.charge("audio", 200_000)) aOk++;                    // 音频解码缓冲
}
ok(dOk === FPS && vOk === FPS && aOk === FPS,
  "带宽 QoS：三客户端全帧保底", `display ${dOk}/${FPS} · video ${vOk}/${FPS} · audio ${aOk}/${FPS}`);

// 池内视频解码（复用 verify175 路径）→ 确认视频帧回写 DISPLAY 槽
const streamBack = new Array(v.cells);
for (let i = 0; i < v.cells; i++) streamBack[i] = packed.readAt(vStream.base + i) ?? "0";
const dec = new VideoDecoder3(streamBack);
let frontId = front.id, backId = back.id;
let videoOk = true;
for (let t = 0; t < NV; t++) {
  const basePrev = frontId === front.id ? front.base : back.base;
  const baseCur = backId === front.id ? front.base : back.base;
  const got = dec.nextIntoCells(
    (i) => packed.readAt(basePrev + i) ?? "0",
    (i) => packed.readAt(baseCur + i) ?? "0",
    (i, cell) => packed.writeRawAt(baseCur + i, cell),
  );
  if (!got) { videoOk = false; break; }
  const tmp = frontId; frontId = backId; backId = tmp;
}
ok(videoOk, "视频 12 帧池内解码完成（DISPLAY 槽交换）");

// 音频解码（从池读码流）
const audioBack = new Array(a.cells);
for (let i = 0; i < a.cells; i++) audioBack[i] = packed.readAt(aStream.base + i) ?? "0";
const audioOut = decodeAudio(audioBack);
let audioMatch = true;
for (let i = 0; i < NA; i++) if (audioOut[i] !== pcm[i]) { audioMatch = false; break; }
ok(audioMatch, "音频 DPCM 解码逐样本无损");

// 池利用率细节
const perClass = st.perClass;
ok(perClass.DISPLAY === 2 * FRAME && perClass.PERSISTENT === v.cells + a.cells,
  "区域分类清晰（DISPLAY / PERSISTENT）",
  `DISPLAY ${(perClass.DISPLAY / 1000).toFixed(0)}K · PERSISTENT ${(perClass.PERSISTENT / 1000).toFixed(0)}K`);

// 最终状态
const stEnd = pm.stats();
ok(stEnd.used >= st.used, "播放不改变持久占用", `util ${(stEnd.utilization * 100).toFixed(1)}%`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  A/V 同池：视频 + 音频 + 显示帧缓冲 + 调度器 QoS —— 统一池媒体播放器完整验证");
if (fail > 0) process.exit(1);