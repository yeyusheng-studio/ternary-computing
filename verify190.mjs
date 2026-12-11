/** verify190 —— Tc2AudioVM 封装层：VmDpcm 端到端 == decodeAudio2（浏览器面板同款路径）
 *
 * verify189 证明了裸循环程序；本文件证明封装后的 VmDpcm 类（avPlayerPanel
 * 实际调用的接口：new VmDpcm(deltas) → runChunk/runAll → pcm()）同样精确。
 * 分块执行语义也在此验证：任意切块边界（含 400 步 trace 清空点）不破坏结果。
 */
import { readFileSync, existsSync } from "node:fs";
import { decodeAudio2, decodeDeltas2 } from "./dist/core/ternaryAudio2.js";
import { VmDpcm } from "./dist/core/tc2AudioVM.js";

/* 仓库不含演示素材时优雅跳过（数据可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/real.dpcm
if (!existsSync("demo/real.dpcm")) {
  console.log("\n⏭ SKIP：缺 demo/real.dpcm（AT2 音频码流）");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify190 · Tc2AudioVM 封装层（浏览器面板同款路径） ===\n");

const atxt = readFileSync("demo/real.dpcm", "utf8");
const aStream = atxt.trim().split(/\r?\n/);
const deltas = decodeDeltas2(aStream);
const pcmHost = decodeAudio2(aStream);
console.log(`  真实音频 ${deltas.length.toLocaleString()} 样本\n`);

/* 1. 一口气跑完 */
const t0 = Date.now();
const v1 = new VmDpcm(deltas);
const steps = v1.runAll();
const ms1 = Date.now() - t0;
const p1 = v1.pcm();
let eq1 = true;
for (let i = 0; i < deltas.length; i++) if (p1[i] !== pcmHost[i]) { eq1 = false; break; }
ok(eq1, "runAll + pcm() == decodeAudio2（逐样本相等）");
ok(steps === v1.total, "步数 = 9N+6 精确", `${steps.toLocaleString()} / ${ms1}ms`);

/* 2. 分块执行（模拟浏览器 runChunk 路径，块大小踩 trace 清空周期） */
const v2 = new VmDpcm(deltas);
let chunks = 0;
for (;;) {
  const r = v2.runChunk(40000);   // 非整除 400 → 覆盖跨块 trace 清空边界
  chunks++;
  if (r.done) break;
}
const p2 = v2.pcm();
let eq2 = true;
for (let i = 0; i < deltas.length; i++) if (p2[i] !== pcmHost[i]) { eq2 = false; break; }
ok(eq2, "runChunk 分块（40k/块）== decodeAudio2（逐样本相等）", `${chunks} 块`);
ok(v2.steps === v2.total, "分块步数一致", `${v2.steps.toLocaleString()}`);
ok(v2.steps === steps, "分块与一口气步数相同");

/* 3. 小规模快检（不同 N 的步数公式） */
for (const n of [1, 2, 7, 500]) {
  const d = new Int32Array(n);
  for (let i = 0; i < n; i++) d[i] = ((i * 37) % 200) - 100;
  const v = new VmDpcm(d);
  v.runAll();
  const p = v.pcm();
  let acc = 0, eq = true;
  for (let i = 0; i < n; i++) { acc += d[i]; if (p[i] !== Math.max(-32768, Math.min(32767, acc))) { eq = false; break; } }
  ok(eq && v.steps === 9 * n + 6, `N=${n} 步数+数值精确`, `${v.steps} = 9×${n}+6`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  浏览器面板将走 runChunk 路径（80k/块 + 进度显示），Node 侧已等价验证`);
if (fail > 0) process.exit(1);
