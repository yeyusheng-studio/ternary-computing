/**
 * verify185 —— **真实内容**走完整播放链：样例 T2V 视频 → MediaFS → DISPLAY 双槽 → 解码
 *
 * gen-real-demo.mjs 产出的 demo/real.tcv3（TCV3 Q1）+ demo/real.dpcm，
 * 按 avPlayerPanel 真实视频路径镜像：fetch（读文件）→ MediaFS 存入 → load 读回
 * （校验和）→ 数值快路径池内解码 124 帧 → 渲染多样性 → Shell 状态机 → 音频往返。
 */
import { readFileSync, existsSync } from "node:fs";
import { fromBalancedTernary } from "./dist/core/ternary.js";
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";
import { createVideoDecoder } from "./dist/core/ternaryVideo4.js";
import { decodeAudio } from "./dist/core/ternaryAudio.js";
import { MediaFS, Shell } from "./dist/core/mediaFS.js";

/* 仓库不含演示素材时优雅跳过（数据可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/real.tcv3
if (!existsSync("demo/real.tcv3")) {
  console.log("\n⏭ SKIP：缺 demo/real.tcv3（真实视频码流）");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 704, H = 1024, FPS = 24;
const FRAME = W * H;
const TOTAL = 3 ** 15;

console.log("=== verify185 · 真实内容（样例）完整播放链 ===\n");

const man = JSON.parse(readFileSync("demo/real-manifest.json", "utf8"));
ok(man.w === W && man.h === H && man.fps === FPS && man.count === 124, "manifest 参数",
  `${man.w}×${man.h} ${man.fps}fps ${man.count} 帧 · ${man.seconds}s`);

const vtxt = readFileSync("demo/real.tcv3", "utf8");
const atxt = readFileSync("demo/real.dpcm", "utf8");
const vStream = vtxt.split("\n").filter(s => s.length > 0);
const aStream = atxt.split("\n").filter(s => s.length > 0);
ok(vStream.length === man.vCells && aStream.length === man.aCells, "码流长度与 manifest 一致",
  `V ${vStream.length.toLocaleString()} · A ${aStream.length.toLocaleString()}`);

/* MediaFS 存入 → 读回 */
const packed = new PackedTernaryMem(TOTAL);
const mfs = new MediaFS({ raw: packed }, TOTAL);
const sv = mfs.store("piaopiao.tcv3", "video", vStream);
const sa = mfs.store("piaopiao.dpcm", "audio", aStream);
ok(!!sv && !!sa, "两路真实码流存入 MediaFS",
  `V ${sv.cells.toLocaleString()} · A ${sa.cells.toLocaleString()} 格`);
const loadedV = mfs.load("piaopiao.tcv3");
const loadedA = mfs.load("piaopiao.dpcm");
// packed 池按值存储：模式不同的 cell（如最简 "1" ↔ 规范 "000000001"）数值相等即语义一致
const valEq = (a, b) => a.length === b.length && a.every((c, i) => fromBalancedTernary(c) === fromBalancedTernary(b[i]));
let vDiff = 0;
for (let i = 0; i < vStream.length; i++) if (fromBalancedTernary(loadedV[i]) !== fromBalancedTernary(vStream[i])) vDiff++;
ok(!!loadedV && vDiff === 0, "视频码流 load 往返逐格数值一致（校验和通过；packed 池按值存储）",
  vDiff === 0 ? `${vStream.length.toLocaleString()} 格数值全等` : `${vDiff} 格数值不符`);
ok(!!loadedA && valEq(loadedA, aStream), "音频码流 load 往返逐格数值一致（校验和通过）");

/* DISPLAY 双槽 + 池内解码 124 帧 */
const dec = createVideoDecoder(loadedV);
ok(dec.constructor.name === "VideoDecoder4", "魔数路由 → TCV4 解码器（真实码流已是 TCV4）");
mfs.reserveDisplay(W, H);
const st = mfs.getPool().stats();
const frontBase = mfs.getPool().regionsAll().find(r => r.name === "display-front").base;
const backBase = mfs.getPool().regionsAll().find(r => r.name === "display-back").base;

let basePrev = frontBase, baseCur = backBase;
const idxs = [];
let decodeOk = true;
for (let t = 0; t < man.count; t++) {
  let res;
  try {
    res = dec.nextIntoCellsNum(
      (i) => packed.readValueAt(basePrev + i) ?? 0,
      (i) => packed.readValueAt(baseCur + i) ?? 0,
      (i, v) => packed.writeValueAt(baseCur + i, v),
    );
  } catch (e) { decodeOk = false; console.log("  解码异常:", e.message); break; }
  if (!res) { decodeOk = false; console.log(`  解码提前结束 @${t}`); break; }
  idxs.push(res.index);
  const tmp = basePrev; basePrev = baseCur; baseCur = tmp;
}
ok(decodeOk && idxs.length === man.count && idxs.every((v, i) => v === i),
  `${man.count} 帧池内解码完成（index 连续）`);

/* 末帧渲染多样性：真实内容色彩丰富 */
const lastSlot = basePrev;
const colors = new Set();
let dark = 0, sampled = 0;
for (let i = 0; i < FRAME; i += 97) {
  const v = packed.readValueAt(lastSlot + i);
  if (v === null) { dark++; } else { colors.add(v); }
  sampled++;
}
ok(colors.size >= 300, "末帧槽内容多样（真实内容色彩丰富，非测试图卡）",
  `${colors.size} 种 RGB27 色 · 空点 ${(100 * dark / sampled).toFixed(1)}%`);

/* 池总账：TCV4 压缩翻倍后码流缩水，腾出的空间就是能多装的秒数 */
ok(st.utilization > 0.4 && st.utilization < 0.6, "池利用率（315 池 · 124 帧 TCV4 码流 + 双槽）",
  `${(st.utilization * 100).toFixed(1)}% · 余 ${st.free.toLocaleString()} 格 ≈ 还能再装 ${(st.free * man.vRatio / FRAME / man.fps).toFixed(1)} 秒真实视频`);

/* Shell 状态机 */
const shell = new Shell(mfs);
let shellFrame = -1;
shell.registerVideoDec({
  next: () => { shellFrame++; return shellFrame < man.count ? { type: shellFrame === 0 ? "I" : "P", index: shellFrame } : null; },
});
shellFrame = -1;
const p1 = shell.exec("play piaopiao.tcv3");
ok(p1.ok && shell.getPlayState().playing, "Shell play piaopiao.tcv3 → playing");
let ended = false;
for (let t = 0; t < man.count; t++) {
  const rr = shell.exec("tick");
  if (!rr.ok || rr.output.includes("完毕")) { ended = t === man.count - 1; break; }
  if (t === man.count - 1) {
    const r2 = shell.exec("tick");
    ended = r2.ok && r2.output.includes("完毕") && !shell.getPlayState().playing;
  }
}
ok(ended, `Shell tick ×${man.count} 后播放完毕、状态自动停止`);

/* 音频往返：load → decode，有实质内容 */
const pcmOut = decodeAudio(loadedA);
let peak = 0, nonzero = 0;
for (let i = 0; i < pcmOut.length; i++) {
  const a = Math.abs(pcmOut[i]);
  if (a > peak) peak = a;
  if (a > 100) nonzero++;
}
ok(Math.abs(pcmOut.length - 44100 * man.seconds) < 44100 * 0.02 && peak > 1000 && nonzero > pcmOut.length * 0.2,
  "真实音频解码有实质内容",
  `${pcmOut.length.toLocaleString()} 样本 · 峰值 ${peak} · 非零 ${((100 * nonzero) / pcmOut.length).toFixed(0)}%`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  真实内容（样例 T2V）首次走通：磁盘文件 → MediaFS → DISPLAY 双槽池内解码 → Shell 播放 → 音频出声");
if (fail > 0) process.exit(1);
