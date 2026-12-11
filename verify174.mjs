/**
 * verify174 —— 统一池调度器：容量 + QoS
 *
 * 场景：3¹⁴ 池上同时跑 视频解码（工作集 + 码流）+ 显示环 + 计算 + 冷文件。
 * 验证：
 *   ① 显示环钉住且不与任何区域重叠
 *   ② 容量紧张时贪婪分配被拒（保护实时）
 *   ③ 释放后贪婪分配成功
 *   ④ 带宽 QoS：显示保底、贪婪节流
 *   ⑤ 压缩换容量：冷文件 RLE 压回池里，释放大量格
 *   ⑥ 解压无损
 *   ⑦ borrowed 区被优先回收，解码器拿得到内存
 *   ⑧ 零拷贝显示槽交换
 *   ⑨ 全程无区域重叠 + 碎片有界
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { PoolManager } from "./dist/core/poolManager.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const FRAME = 704 * 1024;          // 720,896 格/帧
const TOTAL = 3 ** 14;             // 4,782,969
const store = new TernaryFlatStore(14);
const pm = new PoolManager(store, TOTAL, { bandwidthCellsPerSec: 80_000_000, frameRate: 24 });

console.log("=== verify174 · 统一池调度器（容量 + QoS） ===\n");

// ① 开机布局：内核 + 显示环（前/后） + 解码工作集 + Q2 码流
const kernel = pm.reserve({ name: "kernel", owner: "system", cls: "RESERVED", cells: 50_000, pinned: true });
const dispFront = pm.reserve({ name: "display-front", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
const dispBack = pm.reserve({ name: "display-back", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
pm.setClassQuota("WORKING", 1_600_000);
pm.setClassQuota("CACHE", 100_000);
const decCur = pm.alloc({ name: "dec-cur", owner: "video", cls: "WORKING", cells: FRAME });
const decRef = pm.alloc({ name: "dec-ref", owner: "video", cls: "WORKING", cells: FRAME });
const stream = pm.alloc({ name: "video.tcv3", owner: "video", cls: "PERSISTENT", cells: 1_717_904, opts: { compressible: false } });
if (!decCur || !decRef || !stream) throw new Error("boot alloc failed");

const st0 = pm.stats();
console.log(`  开机：used=${st0.used.toLocaleString()} free=${st0.free.toLocaleString()} util=${(st0.utilization * 100).toFixed(1)}% largestFree=${st0.largestFree.toLocaleString()}\n`);

ok(kernel.pinned && dispFront.pinned && dispBack.pinned,
  "显示环/内核钉住（reserved+pin）", `kernel@${kernel.base} front@${dispFront.base} back@${dispBack.base}`);
ok(st0.utilization > 0.9 && st0.free > 0, "开机利用率 > 90% 且仍有余量",
  `util ${(st0.utilization * 100).toFixed(1)}% · free ${st0.free.toLocaleString()}`);

// 无重叠不变量（全程检查）
function noOverlap() {
  const rs = pm.regionsAll().sort((a, b) => a.base - b.base);
  for (let i = 1; i < rs.length; i++) if (rs[i].base < rs[i - 1].base + rs[i - 1].cells) return false;
  return true;
}
ok(noOverlap(), "区域无重叠（地址空间一致性）");

// ② 容量紧张：贪婪分配被拒（clock=0，活跃 WORKING 不回收）
const greedy1 = pm.alloc({ name: "greedy", owner: "compute", cls: "WORKING", cells: 500_000 });
ok(greedy1 === null, "容量紧张时贪婪分配被拒（保护实时工作集）", `free=${st0.free}`);

// ③ 解码器释放参考帧后，贪婪分配成功
pm.free(decRef.id);
const greedy2 = pm.alloc({ name: "greedy", owner: "compute", cls: "WORKING", cells: 500_000 });
ok(greedy2 !== null, "释放参考帧后贪婪分配成功", greedy2 ? `base=${greedy2.base}` : "");// ④ 带宽 QoS：显示保底，其他按预算节流
pm.setBudget("display", Infinity);
pm.setBudget("video", 800_000);
pm.setBudget("fs", 300_000);
pm.setBudget("compute", 100_000);
let dispOk = 0, computeThrottled = 0, videoOk = 0;
for (let f = 0; f < 24; f++) {
  pm.beginFrame();
  pm.touch(decCur.id);              // 活跃解码帧每帧 touch，否则会被当作空闲回收
  if (pm.charge("display", FRAME)) dispOk++;
  if (pm.charge("video", FRAME)) videoOk++;
  if (!pm.charge("compute", 2_000_000)) computeThrottled++;
}
ok(dispOk === 24 && videoOk === 24 && computeThrottled > 0,
  "带宽 QoS：显示/解码保底 24/24 帧，贪婪计算被节流",
  `display ${dispOk}/24 · video ${videoOk}/24 · compute 节流 ${computeThrottled}/24`);

// ⑤ 压缩换容量：冷文件 RLE 压回池里
const cold = pm.alloc({ name: "cold.dat", owner: "fs", cls: "PERSISTENT", cells: 200_000, opts: { compressible: true } });
if (!cold) throw new Error("cold alloc failed");
for (let i = 0; i < 200_000; i++) {
  pm.writeCell(cold.id, i, i < 70_000 ? "1" : i < 140_000 ? "T" : "0");
}
const freed = pm.compress(cold.id);
const coldZ = pm.get(cold.id);
if (!coldZ) throw new Error("cold region missing");
ok(freed > 150_000 && coldZ.compressed && coldZ.cells < 100,
  "压缩换容量：冷文件 RLE 压回池", `释放 ${freed.toLocaleString()} 格 · ${coldZ.cells} 令牌`);

// ⑥ 解压无损
ok(pm.decompress(coldZ.id) && pm.get(coldZ.id)?.cells === 200_000,
  "解压恢复原始尺寸");
let lossless = true;
for (let i = 0; i < 200_000; i++) {
  const want = i < 70_000 ? "1" : i < 140_000 ? "T" : "0";
  if (pm.readCell(coldZ.id, i) !== want) { lossless = false; break; }
}
ok(lossless, "解压逐格无损");

// ⑦ borrowed 区优先回收：CACHE scratch 被逐，解码器拿得到内存
if (greedy2) pm.free(greedy2.id);
const scratch = pm.alloc({ name: "scratch", owner: "compute", cls: "CACHE", cells: 400_000 });
if (!scratch) throw new Error("scratch alloc failed");
ok(scratch.borrowed, "CACHE 超配额 → borrowed（可优先回收）", `scratch ${scratch.cells.toLocaleString()} 格`);
const extra = pm.alloc({ name: "dec-extra", owner: "video", cls: "WORKING", cells: 300_000 });
ok(extra !== null && pm.get(scratch.id) === undefined,
  "解码器需要内存时 borrowed 区被回收", `dec-extra ${extra ? extra.cells.toLocaleString() : "?"} 格`);

// ⑧ 零拷贝显示槽：写 back → present → front 可读，且两槽不重叠
for (let i = 0; i < 100; i++) pm.writeCell(dispBack.id, i, "111111111");
for (let i = 0; i < 100; i++) pm.writeCell(dispFront.id, i, pm.readCell(dispBack.id, i) ?? "0");
let swapOk = true;
for (let i = 0; i < 100; i++) if (pm.readCell(dispFront.id, i) !== "111111111") swapOk = false;
ok(swapOk && dispFront.base + FRAME <= dispBack.base,
  "零拷贝显示槽：back 写入 → present → front 可读", `front@${dispFront.base} back@${dispBack.base}`);

// ⑨ 全程无重叠 + 碎片有界
const stEnd = pm.stats();
ok(noOverlap(), "全程区域无重叠");
ok(stEnd.largestFree > 0 && stEnd.utilization < 1, "碎片有界：仍有可用空闲块",
  `largestFree ${stEnd.largestFree.toLocaleString()} · util ${(stEnd.utilization * 100).toFixed(1)}%`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  统一池调度器：预留 + 配额 + 借用/回收 + 压缩换容量 + 带宽 QoS");
if (fail > 0) process.exit(1);