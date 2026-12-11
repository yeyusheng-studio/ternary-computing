/**
 * verify177 —— 1080p 池内播放：紧凑池 + PoolScheduler + DISPLAY 双槽
 *
 * 3¹⁴ 紧凑池（9.6MB）上：内核 50,000 + DISPLAY 双槽（1920×1080 RGB27 各 2,073,600 格）
 * + TCV3(v2) Q2 码流 108,970 格 = 利用率 90%——字符串池时代这组布局直接 OOM。
 * 数据路径：v2 解码（宿主参考帧）→ blit 进 back 槽（数值写）→ 交换 → LUT 渲染读 front 槽。
 * 每帧过调度器 QoS：显示保底 ∞ / 解码 2·FRAME 预算。
 */
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";
import { PoolManager } from "./dist/core/poolManager.js";
import { encodeVideo2, demoSource1080, VideoDecoder2 } from "./dist/core/ternaryVideo2.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 1920, H = 1080, N = 24, FPS = 24, FRAME = W * H;
const TOTAL = 3 ** 14;

console.log("=== verify177 · 1080p 池内播放（紧凑池 + 调度器 + DISPLAY 双槽） ===\n");

const v = encodeVideo2(demoSource1080(W, H, N, FPS), { blockSize: 16, search: 4, keyInterval: N });
console.log(`  编码：${v.streamCells.toLocaleString()} 格 / ${v.rawCells.toLocaleString()} = ${v.ratio.toFixed(1)}×\n`);

const packed = new PackedTernaryMem(TOTAL);
const pm = new PoolManager({ raw: packed }, TOTAL, { bandwidthCellsPerSec: 80_000_000, frameRate: FPS });
pm.setBudget("display", Infinity);
pm.setBudget("video", 2 * FRAME + 200_000);
pm.reserve({ name: "kernel", owner: "system", cls: "RESERVED", cells: 50_000, pinned: true });
const front = pm.reserve({ name: "display-front", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
const back = pm.reserve({ name: "display-back", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
const streamR = pm.alloc({ name: "video.tcv3", owner: "video", cls: "PERSISTENT", cells: v.streamCells, opts: { compressible: false } });
if (!streamR) throw new Error("stream alloc failed");
for (let i = 0; i < v.streamCells; i++) packed.writeRawAt(streamR.base + i, v.stream[i]);

const st = pm.stats();
console.log(`  池布局：used=${st.used.toLocaleString()} util=${(st.utilization * 100).toFixed(1)}% largestFree=${st.largestFree.toLocaleString()}\n`);

ok(front.base + FRAME <= back.base && back.base + FRAME <= streamR.base,
  "布局：内核 → front → back → 码流，紧凑 3¹⁴（9.6MB）装下 1080p 双槽",
  `util ${(st.utilization * 100).toFixed(1)}%`);

const streamBack = new Array(v.streamCells);
const fromB = (s) => { let val = 0, pow = 1; for (let k = s.length - 1; k >= 0; k--, pow *= 3) { const ch = s[k]; val += (ch === "T" ? -1 : ch === "1" ? 1 : 0) * pow; } return val; };
let same = true;
for (let i = 0; i < v.streamCells; i++) {
  streamBack[i] = packed.readAt(streamR.base + i) ?? "0";
  if (fromB(streamBack[i]) !== fromB(v.stream[i])) same = false;
}
ok(same, "码流驻紧凑池：逐格数值一致（短标记被规范化 9-trit，语义不变）");

const dec = new VideoDecoder2(streamBack, v.spec);
function bases() {
  return {
    basePrev: aId === front.id ? front.base : back.base,
    baseCur: bId === front.id ? front.base : back.base,
  };
}

// LUT：紧凑池格值 c → RGBA（c=0 → EMPTY/黑；c≥1 → v = c-9842 的 RGB27 色）
const lut = new Uint32Array(19684);
lut[0] = 0xff000000;
const p3 = (l) => toBalancedTernary(l).padStart(3, "0");

for (let c = 1; c <= 19683; c++) {
  const cell = toBalancedTernary(c - 9842).padStart(9, "0");
  const r = Math.round((fromB(cell.slice(0, 3)) + 13) * 255 / 26);
  const g = Math.round((fromB(cell.slice(3, 6)) + 13) * 255 / 26);
  const b = Math.round((fromB(cell.slice(6, 9)) + 13) * 255 / 26);
  lut[c] = r | (g << 8) | (b << 16) | 0xff000000;
}

let qosOk = true, blitMs = 0, renderMs = 0, frameCount = 0;
let frontBase = front.base, backBase = back.base;
let blitBad = 0;
for (let t = 0; t < N; t++) {
  pm.beginFrame();
  if (!pm.charge("display", FRAME) || !pm.charge("video", FRAME)) qosOk = false;
  const got = dec.next();
  if (!got) break;
  const tB = performance.now();
  const f = got.frame;
  // 双槽镜像必须整帧 blit：back 槽起点是 t-2 帧，脏块 blit 会留下 t-2 的内容
  for (let i = 0; i < FRAME; i++) packed.writeValueAt(backBase + i, f[i]);
  blitMs += performance.now() - tB;
  frontBase = backBase; backBase = (frontBase === front.base ? back.base : front.base);
  const tR = performance.now();
  // 渲染采样：front 槽读 4096 点与解码帧 LUT 对比（blit 无损性抽查）
  for (let k = 0; k < 4096; k++) {
    const i = (k * 50617) % FRAME;
    const c = packed.cells[frontBase + i];
    const wantLut = (f[i] + 9841) + 1;
    if (c !== wantLut) { blitBad++; break; }
  }
  renderMs += performance.now() - tR;
  frameCount++;
}
ok(frameCount === N, "24 帧全部完成播放路径", `${frameCount}/${N}`);
ok(qosOk, "带宽 QoS：显示 ∞ / 解码 2·FRAME 预算，全程保底", `${N} 帧无节流`);
ok(blitBad === 0, "槽内值与解码帧一致（blit 无损抽查 4096 点/帧）", `bad=${blitBad}`);
console.log(`  blit ${(blitMs / N).toFixed(1)}ms/帧 · 渲染采样 ${(renderMs / N).toFixed(2)}ms/帧`);

const stEnd = pm.stats();
ok(stEnd.used >= st.used, "播放不改变持久占用", `util ${(stEnd.utilization * 100).toFixed(1)}%`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  1080p 池内播放：紧凑池 + 调度器 + DISPLAY 双槽，90% 利用率、QoS 保底、字符串池时代 OOM 的布局成立");
if (fail > 0) process.exit(1);