/**
 * verify183 —— AV 播放器端到端（Node 侧）：面板逻辑的镜像测试
 *
 * avPlayerPanel 的完整流程，无 DOM：
 *   编码(Q1 视频 + DPCM 音频) → MediaFS 单一 PoolManager 存文件
 *   → reserveDisplay 双槽 → nextIntoCells 池内解码 12 帧
 *   → tritsToPixel 渲染检查 → Shell play/tick/stop 状态机
 *   → 音频 load→decode 往返
 * 池：3¹⁴ PackedTernaryMem（与面板同参）。
 */
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";
import { encodeVideo3, VideoDecoder3, demoSource3 } from "./dist/core/ternaryVideo3.js";
import { encodeAudio, decodeAudio, sineAudio } from "./dist/core/ternaryAudio.js";
import { MediaFS, Shell } from "./dist/core/mediaFS.js";
import { tritsToPixel } from "./dist/core/tritRGB.js";
import { fromBalancedTernary, toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 704, H = 1024, NV = 12, FPS = 24;
const FRAME = W * H;
const SR = 44100, NA = 22050;
const TOTAL = 3 ** 14;

console.log("=== verify183 · AV 播放器端到端（面板逻辑镜像） ===\n");

/* 1. 编码 */
const ve = encodeVideo3(demoSource3(W, H, NV, FPS), { q: 1, gop: NV });
const pcm = sineAudio(NA, SR);
const ae = encodeAudio(pcm, SR, 7);
ok(ve.stream.length === ve.cells && ve.ratio > 8, "Q1 视频码流：压缩 ≥ 8×",
  `${ve.cells.toLocaleString()} 格 · ${ve.ratio.toFixed(1)}× · ${ve.frames.length} 帧`);
ok(ve.frames[0].type === "I" && ve.frames.slice(1).every(f => f.type === "P"),
  "GOP=NV：首帧 I + 其余全 P");
ok(ae.cells > 0 && ae.stream.length === ae.cells, "DPCM 音频码流已生成", `${ae.cells.toLocaleString()} 格 · ${ae.ratio.toFixed(2)}×`);

/* 2. MediaFS（单一 PoolManager——面板修复的关键） */
const packed = new PackedTernaryMem(TOTAL);
const mfs = new MediaFS({ raw: packed }, TOTAL);
const pm = mfs.getPool();
const storedV = mfs.store("intro.tcv3", "video", ve.stream);
const storedA = mfs.store("bgm.dpcm", "audio", ae.stream);
ok(!!storedV && !!storedA, "两路码流存入 MediaFS（PERSISTENT 区）",
  `V ${storedV.cells.toLocaleString()} + A ${storedA.cells.toLocaleString()} 格`);
const loadedA = mfs.load("bgm.dpcm");
ok(!!loadedA && loadedA.length === ae.stream.length && loadedA.every((c, i) => c === ae.stream[i]),
  "音频码流 load 往返逐格一致（校验和通过）");

/* 3. DISPLAY 双槽 */
const disp = mfs.reserveDisplay(W, H);
const regions = pm.regionsAll();
const frontR = regions.find(r => r.name === "display-front");
const backR = regions.find(r => r.name === "display-back");
ok(!!frontR && !!backR && frontR.base !== backR.base &&
   frontR.base + frontR.cells <= backR.base || backR.base + backR.cells <= frontR.base,
  "DISPLAY 双槽分配且不重叠", `front@${frontR.base.toLocaleString()} back@${backR.base.toLocaleString()}`);
ok(frontR.pinned && backR.pinned, "显示槽 pinned：回收链不会动它");

/* 4. 池内解码 12 帧（与面板同循环：prev/cur 交换） */
const dec = new VideoDecoder3(ve.stream);
let basePrev = frontR.base, baseCur = backR.base;
const idxs = [];
for (let t = 0; t < NV; t++) {
  const r = dec.nextIntoCells(
    (i) => packed.readAt(basePrev + i) ?? "000000000",
    (i) => packed.readAt(baseCur + i) ?? "000000000",
    (i, cell) => packed.writeRawAt(baseCur + i, cell),
  );
  idxs.push(r ? r.index : -1);
  const tmp = basePrev; basePrev = baseCur; baseCur = tmp;
}
ok(idxs.every((v, i) => v === i), "12 帧依次池内解码（index 连续）", idxs.join(","));

/* 末帧槽内容：与源逐格相等（27 色带 + 方块 + 球 = 29 色全须全尾） */
const lastSlot = basePrev;   // 交换后 prev 指向最后写入的槽
const uniq = new Set();
let badCell = 0, sampled = 0;
const sf = demoSource3(W, H, NV, FPS).frame(NV - 1);
const p3 = (l) => toBalancedTernary(l).padStart(3, "0");
for (let i = 0; i < FRAME; i += 7) {
  const got = packed.readAt(lastSlot + i);
  uniq.add(got);
  const want = p3(sf.r[i]) + p3(sf.g[i]) + p3(sf.b[i]);
  if (got !== want) badCell++;
  sampled++;
}
ok(uniq.size >= 27 && badCell === 0, "末帧槽与源逐格相等（Q1 无损池内解码）",
  `${uniq.size} 色 · ${badCell}/${sampled} 格偏差`);

/* 5. 渲染检查：tritsToPixel 后颜色丰富、非全黑 */
const colors = new Set();
let dark = 0;
sampled = 0;
for (let i = 0; i < FRAME; i += 97) {
  const p = tritsToPixel(packed.readAt(lastSlot + i) ?? "000000000");
  colors.add(`${p.r},${p.g},${p.b}`);
  if (p.r + p.g + p.b === 0) dark++;
  sampled++;
}
ok(colors.size >= 20 && dark < sampled * 0.5, "渲染颜色 ≥20 种且非全黑",
  `${colors.size} 色 · 暗点 ${(100 * dark / sampled).toFixed(1)}%`);

/* 6. Shell 播放状态机（面板注册的计数解码器） */
const shell = new Shell(mfs);
let shellFrame = -1;
shell.registerVideoDec({
  next: () => {
    shellFrame++;
    return shellFrame < NV ? { type: shellFrame === 0 ? "I" : "P", index: shellFrame } : null;
  },
});
shellFrame = -1;
const p1 = shell.exec("play intro.tcv3");
ok(p1.ok && shell.getPlayState().playing, "play intro.tcv3 → 状态 playing");
let ended = false;
for (let t = 0; t < NV; t++) {
  const r = shell.exec("tick");
  if (!r.ok || r.output.includes("完毕")) { ended = t < NV - 1; break; }
  if (t === NV - 1) {
    const r2 = shell.exec("tick");
    ended = r2.ok && r2.output.includes("完毕") && !shell.getPlayState().playing;
  }
}
ok(ended, `tick ×${NV} 后播放完毕、状态自动停止`);
const free1 = shell.exec("free");
ok(free1.ok && /已用/.test(free1.output), "free 命令报告池占用", free1.output.replace(/\n/g, " "));

/* 7. 音频：load → decode，与原解码一致、有声音内容 */
const pcmOut = decodeAudio(loadedA ?? []);
let peak = 0, nonzero = 0;
for (let i = 0; i < pcmOut.length; i++) {
  const a = Math.abs(pcmOut[i]);
  if (a > peak) peak = a;
  if (a > 100) nonzero++;
}
ok(peak > 1000 && nonzero > pcmOut.length * 0.3, "音频解码有实质内容", `峰值 ${peak} · 非零 ${((100 * nonzero) / pcmOut.length).toFixed(0)}%`);

/* 8. 池总账：文件 + 显示 + 系统区都计入同一调度器 */
const st = pm.stats();
const expectUsed = 50_000 + 200 + storedV.cells + storedA.cells + 2 * FRAME;
ok(Math.abs(st.used - expectUsed) < 1000, "单调度器总账 = 内核+元数据+文件+双槽",
  `used ${st.used.toLocaleString()} ≈ 期望 ${expectUsed.toLocaleString()}`);
ok(st.utilization > 0.1 && st.utilization < 1, "利用率合理（媒体机器非满载）", `${(st.utilization * 100).toFixed(1)}%`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  面板逻辑镜像：编码 → MediaFS 单调度器 → 双槽池内解码 → Shell 状态机 → 音频往返，全链路在 3¹⁴ 紧凑池上闭环");
if (fail > 0) process.exit(1);
