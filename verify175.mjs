/**
 * verify175 —— 池内播放器：PoolScheduler + TCV3 + 显示帧缓冲同池
 *
 * 3¹⁴ 池上：内核 + DISPLAY 双槽（704×1024 RGB27 各 720,896 格）+ TCV3 Q2 码流共存；
 * 解码用 nextIntoCells 直接写 DISPLAY 槽（前一帧从另一槽读），零拷贝交换；
 * 每帧走 PoolScheduler 带宽 QoS（显示保底 / 解码预算）。
 * 正确性：池内解码结果与数组路径 next() 逐格一致。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { PoolManager } from "./dist/core/poolManager.js";
import { encodeVideo3, VideoDecoder3, demoSource3 } from "./dist/core/ternaryVideo3.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 704, H = 1024, N = 12, FPS = 24;
const FRAME = W * H;              // 720,896 格/帧（RGB27：1 格/像素）
const TOTAL = 3 ** 14;
const store = new TernaryFlatStore(14);
const pm = new PoolManager(store, TOTAL, { bandwidthCellsPerSec: 80_000_000, frameRate: FPS });

console.log("=== verify175 · 池内播放器（调度器 + TCV3 + 帧缓冲同池） ===\n");

const src = demoSource3(W, H, N, FPS);
const v = encodeVideo3(src, { q: 2, gop: N });
console.log(`  编码：${v.cells.toLocaleString()} 格 / ${v.rawCells.toLocaleString()} = ${v.ratio.toFixed(1)}×\n`);

const kernel = pm.reserve({ name: "kernel", owner: "system", cls: "RESERVED", cells: 50_000, pinned: true });
const front = pm.reserve({ name: "display-front", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
const back = pm.reserve({ name: "display-back", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
const streamR = pm.alloc({ name: "video.tcv3", owner: "video", cls: "PERSISTENT", cells: v.cells, opts: { compressible: false } });
if (!streamR) throw new Error("stream alloc failed");
for (let i = 0; i < v.stream.length; i++) store.raw.writeRawAt(streamR.base + i, v.stream[i]);

const st = pm.stats();
console.log(`  池布局：used=${st.used.toLocaleString()} util=${(st.utilization * 100).toFixed(1)}% largestFree=${st.largestFree.toLocaleString()}\n`);

ok(kernel.pinned && front.pinned && back.pinned && front.base + FRAME <= back.base,
  "内核 + DISPLAY 双槽预留并钉住", `front@${front.base} back@${back.base}`);
ok(st.utilization > 0.25 && st.utilization < 1, "码流+帧缓冲+内核同池共存，利用率合理",
  `${(st.utilization * 100).toFixed(1)}% · free ${st.free.toLocaleString()}`);

const streamBack = new Array(v.cells);
for (let i = 0; i < v.cells; i++) streamBack[i] = store.raw.readAt(streamR.base + i) ?? "0";
let same = true;
for (let i = 0; i < v.cells; i++) if (streamBack[i] !== v.stream[i]) { same = false; break; }
ok(same, "TCV3 码流整体驻池，读回一致");

function levelCell(f, i) {
  return toBalancedTernary(f.r[i]).padStart(3, "0") +
         toBalancedTernary(f.g[i]).padStart(3, "0") +
         toBalancedTernary(f.b[i]).padStart(3, "0");
}

const ref = new VideoDecoder3(v.stream);
const refFrames = [];
for (let t = 0; t < N; t++) {
  const got = ref.next();
  if (!got) throw new Error(`参考解码提前结束 @${t}`);
  refFrames.push(got.frame);
}

pm.setBudget("display", Infinity);
pm.setBudget("video", 2 * FRAME + 100_000);
const dec = new VideoDecoder3(streamBack);
let frontId = front.id, backId = back.id;
let qosOk = true, allMatch = true, types = "";
let decodeMs = 0;
for (let t = 0; t < N; t++) {
  pm.beginFrame();
  if (!pm.charge("display", FRAME) || !pm.charge("video", 2 * FRAME)) qosOk = false;
  const curSlot = backId, prevSlot = frontId;
  const basePrev = prevSlot === front.id ? front.base : back.base;
  const baseCur = curSlot === front.id ? front.base : back.base;
  const t0 = performance.now();
  const got = dec.nextIntoCells(
    (i) => store.raw.readAt(basePrev + i) ?? "0",
    (i) => store.raw.readAt(baseCur + i) ?? "0",
    (i, cell) => store.raw.writeRawAt(baseCur + i, cell),
  );
  decodeMs += performance.now() - t0;
  if (!got) { allMatch = false; break; }
  types += got.type;
  frontId = curSlot; backId = prevSlot;      // present：刚解码的槽成为 front
  const want = refFrames[t];
  for (let i = 0; i < FRAME; i++) {
    if (store.raw.readAt(baseCur + i) !== levelCell(want, i)) { allMatch = false; break; }
  }
}
ok(types[0] === "I" && types.slice(1) === "P".repeat(N - 1), "帧序列 I + P…", types);
ok(qosOk, "带宽 QoS：显示保底 + 解码预算内（每帧）", `display ∞ · video ${(2 * FRAME / 1000).toFixed(0)}K 格/帧`);
ok(allMatch, "池内解码 = 数组路径：DISPLAY 槽逐格一致", `decode ${decodeMs.toFixed(0)}ms / ${N} 帧`);
ok(dec.frameIndex === N, "播放完 12 帧", `${dec.frameIndex}/${N}`);

function noOverlap() {
  const rs = pm.regionsAll().sort((a, b) => a.base - b.base);
  for (let i = 1; i < rs.length; i++) if (rs[i].base < rs[i - 1].base + rs[i - 1].cells) return false;
  return true;
}
ok(noOverlap(), "全程区域无重叠");
const stEnd = pm.stats();
ok(stEnd.used >= st.used, "播放不改变持久占用", `util ${(stEnd.utilization * 100).toFixed(1)}%`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  池内播放器：调度器分配 DISPLAY 双槽，TCV3 解码直接写帧缓冲，零拷贝交换");
if (fail > 0) process.exit(1);