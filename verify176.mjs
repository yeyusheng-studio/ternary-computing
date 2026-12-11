/**
 * verify176 —— 紧凑 Uint16 池 + 数值池内解码
 *
 * 表示层更换：每 9-trit 字 = 1 个 Uint16（v+9842，0=EMPTY），容量/速度解禁：
 *   3¹⁴≈9.6MB · 3¹⁵≈28.7MB · 3¹⁶≈86MB（Uint16）
 * 验证：
 *   ① 字符串接口 round-trip + "数值 0 ≠ EMPTY"
 *   ② 数值快路径全范围往返
 *   ③ 3¹⁶ 实例化 + 1080p 帧（2,073,600 格）写/读带宽
 *   ④ PoolManager 跑在紧凑池上：内核 + 1080p 双槽 + 码流共存、无重叠
 *   ⑤ TCV3 数值池内解码（nextIntoCellsNum）：与数组路径逐格一致 + 对比字符串路径提速
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";
import { PoolManager } from "./dist/core/poolManager.js";
import { encodeVideo3, VideoDecoder3, demoSource3 } from "./dist/core/ternaryVideo3.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify176 · 紧凑 Uint16 池 + 数值池内解码 ===\n");

// ① 字符串接口 round-trip
const m = new PackedTernaryMem(3 ** 14);
ok(m.readAt(0) === null && m.readValueAt(0) === null, "初始 = EMPTY（读 null）");
m.writeValueAt(0, 0);
ok(m.readValueAt(0) === 0 && m.readAt(0) === "000000000",
  "数值 0 ≠ EMPTY（三态语义保留）", `readAt=${m.readAt(0)}`);
m.writeValueAt(1, 9841); m.writeValueAt(2, -9841);
ok(m.readValueAt(1) === 9841 && m.readValueAt(2) === -9841, "9-trit 全范围往返");
const s1 = toBalancedTernary(-7).padStart(9, "0");
m.writeRawAt(3, s1);
ok(m.readAt(3) === s1 && m.readValueAt(3) === -7, "字符串接口 round-trip（规范 9-trit）");

// ② 3¹⁶ 紧凑池 + 1080p 帧带宽
const big = new PackedTernaryMem(3 ** 16);
const bs = big.stats();
console.log(`\n  3¹⁶ 紧凑池：${bs.memWords.toLocaleString()} 格 · ${bs.mb.toFixed(1)} MB`);
const P1080 = 1920 * 1080;
let t0 = performance.now();
for (let i = 0; i < P1080; i++) big.writeValueAt(i, (i % 19683) - 9841);
let t1 = performance.now();
let bad = 0;
for (let i = 0; i < P1080; i++) if (big.readValueAt(i) !== (i % 19683) - 9841) bad++;
const wps = P1080 / ((t1 - t0) / 1000);
ok(bad === 0, "1080p 帧写入后逐格无损", `${P1080.toLocaleString()} 格 · ${(wps/1e6).toFixed(1)}M 格/s`);

// ③ PoolManager 跑在紧凑池上：内核 + 1080p 双槽 + 码流
const pm = new PoolManager({ raw: big }, 3 ** 16);
const kernel = pm.reserve({ name: "kernel", owner: "system", cls: "RESERVED", cells: 50_000, pinned: true });
const d1 = pm.reserve({ name: "display-front", owner: "display", cls: "DISPLAY", cells: P1080, pinned: true });
const d2 = pm.reserve({ name: "display-back", owner: "display", cls: "DISPLAY", cells: P1080, pinned: true });
const file = pm.alloc({ name: "cold.dat", owner: "fs", cls: "PERSISTENT", cells: 3_000_000, opts: { compressible: true } });
const st = pm.stats();
console.log(`  池布局：used=${st.used.toLocaleString()} util=${(st.utilization * 100).toFixed(1)}% largestFree=${st.largestFree.toLocaleString()}`);
ok(kernel.pinned && d1.pinned && d2.pinned, "1080p DISPLAY 双槽在紧凑池上预留", `d1@${d1.base} d2@${d2.base}`);
ok(st.used > 7_000_000 && st.free > 0, "1080p 双缓冲 + 文件共存（3¹⁴ 的字符串池装不下）",
  `used ${(st.used / 1e6).toFixed(2)}M 格`);
function noOverlap() {
  const rs = pm.regionsAll().sort((a, b) => a.base - b.base);
  for (let i = 1; i < rs.length; i++) if (rs[i].base < rs[i - 1].base + rs[i - 1].cells) return false;
  return true;
}
ok(noOverlap(), "区域无重叠");

// ④ TCV3 数值池内解码（704×1024 × 12 帧，Q2）
const W = 704, H = 1024, N = 12, FPS = 24, FRAME = W * H;
const src = demoSource3(W, H, N, FPS);
const v = encodeVideo3(src, { q: 2, gop: N });
const slotA = pm.alloc({ name: "video-dec-a", owner: "video", cls: "WORKING", cells: FRAME });
const slotB = pm.alloc({ name: "video-dec-b", owner: "video", cls: "WORKING", cells: FRAME });
if (!slotA || !slotB) throw new Error("slot alloc failed");
const base1 = slotA.base, base2 = slotB.base;
const dec = new VideoDecoder3(v.stream);

// 数组路径参考
const ref = new VideoDecoder3(v.stream);
const refFrames = [];
for (let t = 0; t < N; t++) {
  const got = ref.next();
  if (!got) throw new Error("ref early end");
  refFrames.push(got.frame);
}
const packVal = (f, i) => {
  const r = f.r[i], g = f.g[i], b = f.b[i];
  const p3 = (l) => toBalancedTernary(l).padStart(3, "0");
  return Number(fromBalancedTernary(p3(r) + p3(g) + p3(b)));
};

let aId = slotA.id, bId = slotB.id;
let allMatch = true, types = "", decodeMs = 0, qosOk = true;
pm.setBudget("display", Infinity);
pm.setBudget("video", 2 * FRAME + 100_000);
for (let t = 0; t < N; t++) {
  pm.beginFrame();
  if (!pm.charge("display", FRAME) || !pm.charge("video", 2 * FRAME)) qosOk = false;
  const basePrev = aId === slotA.id ? base1 : base2;
  const baseCur = bId === slotA.id ? base1 : base2;
  const tA = performance.now();
  const got = dec.nextIntoCellsNum(
    (i) => big.readValueAt(basePrev + i) ?? 0,
    (i) => big.readValueAt(baseCur + i) ?? 0,
    (i, val) => big.writeValueAt(baseCur + i, val),
  );
  decodeMs += performance.now() - tA;
  if (!got) { allMatch = false; break; }
  types += got.type;
  const want = refFrames[t];
  for (let i = 0; i < FRAME; i++) {
    if (big.readValueAt(baseCur + i) !== packVal(want, i)) { allMatch = false; break; }
  }
  const tmp = aId; aId = bId; bId = tmp;   // present：新帧槽成为 prev
}
const msPer = decodeMs / N;
ok(types[0] === "I" && types.slice(1) === "P".repeat(N - 1), "帧序列 I + P…", types);
ok(allMatch, "数值池内解码 = 数组路径：紧凑槽逐格一致");
ok(qosOk, "带宽 QoS：显示/解码预算内", `display ∞ · video ${(2 * FRAME / 1000).toFixed(0)}K 格/帧`);
console.log(`  数值池内解码：${msPer.toFixed(1)}ms/帧（字符串格路径约 783ms/帧 → ${(783 / msPer).toFixed(0)}×）`);
ok(msPer < 200, "数值路径 < 200ms/帧（1080p 实时的表示层前提）", `${msPer.toFixed(1)}ms/帧`);

// ⑤ 压缩换容量在紧凑池上同样工作
const cold = pm.alloc({ name: "cold.dat", owner: "fs", cls: "PERSISTENT", cells: 500_000, opts: { compressible: true } });
if (!cold) throw new Error("cold alloc failed");
for (let i = 0; i < 500_000; i++) pm.writeCell(cold.id, i, i < 200_000 ? "1" : i < 400_000 ? "T" : "0");
const freed = pm.compress(cold.id);
ok(freed > 400_000, "压缩换容量（紧凑池）：冷文件 RLE 释放大量格", `释放 ${freed.toLocaleString()} 格`);
ok(pm.decompress(cold.id), "解压恢复");

const stEnd = pm.stats();
ok(noOverlap(), "全程区域无重叠");
console.log(`  末态：used=${stEnd.used.toLocaleString()} util=${(stEnd.utilization * 100).toFixed(1)}% largestFree=${stEnd.largestFree.toLocaleString()}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  紧凑 Uint16 池：表示层解禁——容量 3¹⁶=86MB、数值解码、1080p 帧缓冲回池");
if (fail > 0) process.exit(1);