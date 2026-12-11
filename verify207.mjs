/** verify207 —— 记忆编码对比：位置对齐 vs 词袋 SDR（容量与相关性鲁棒性）
 *
 * 背景（第 119 场）：真实文本行的"位置对齐"模式高度相关（实测同位置 65–68% 同值），
 * 联想补全会串行。词袋 SDR（每词哈希到 k 个随机位）使共享词才重叠、异词近正交。
 *
 * 口径：扰动 20% 非零位 → 无固定位收敛 → 与目标重叠 ≥0.9 记成功。
 */
import {
  DeskMemory, DEFAULT_MEMORY_CFG, SDR_MEMORY_CFG, textToPattern, tokenize,
} from "./dist/core/deskMemory.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }
function rate(cfg, N, flipPct, sampleN) {
  const mem = new DeskMemory(cfg);
  const pats = [];
  for (let i = 0; i < N; i++) { const p = textToPattern(lineOf(i), cfg); pats.push(p); mem.field.learn(p); }
  const samples = Math.min(sampleN, N);
  let hit = 0, seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let s = 0; s < samples; s++) {
    const idx = Math.floor(s * N / samples);
    const t = pats[idx], q = t.slice();
    const act = [];
    for (let i = 0; i < cfg.dim; i++) if (q[i] !== 0) act.push(i);
    const flips = Math.max(1, Math.round(act.length * flipPct));
    for (let f = 0; f < flips; f++) { const at = act[Math.floor(rnd() * act.length)]; q[at] = -q[at]; }
    const { result } = mem.field.recall(q, 100, {});
    let eq = 0, sup = 0;
    for (let i = 0; i < cfg.dim; i++) if (t[i] !== 0) { sup++; if (result[i] === t[i]) eq++; }
    if (sup && eq / sup >= 0.9) hit++;
  }
  return { rate: hit / samples, weights: mem.field.exceptionCount, active: pats[0].filter(v => v !== 0).length };
}

/* 语料 */
const vocab = [];
for (let w = 0; w < 40; w++) {
  let s = "", x = (w * 7919 + 13) & 0x7fffffff;
  for (let k = 0; k < 5; k++) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += String.fromCharCode(65 + (x % 26)); }
  vocab.push(s);
}
const codeOf = (i) => { let s = ""; for (let k = 0; k < 4; k++) { s = String.fromCharCode(65 + (i % 26)) + s; i = Math.floor(i / 26); } return s; };
const lineOf = (i) => [codeOf(i), vocab[i % 40], vocab[(i * 7 + 3) % 40], vocab[(i * 13 + 5) % 40]].join(" ");

console.log("=== verify207 · 编码对比（扰动 20% 补全） ===\n");

console.log("--- 分词 ---");
const KW = "测试";
ok(tokenize(`STARS BURN ${KW} dark`).join("|") === `STARS|BURN|${[...KW].join("|")}|dark`, "分词：拉丁按词、CJK 逐字", tokenize(`STARS BURN ${KW} dark`).join("|"));

const SIZES = [30, 60, 120, 300, 600];
const A = {}, S = {};
for (const N of SIZES) {
  A[N] = rate(DEFAULT_MEMORY_CFG, N, 0.2, 25);
  S[N] = rate(SDR_MEMORY_CFG, N, 0.2, 25);
  console.log(`  N=${String(N).padStart(3)}  对齐 ${(A[N].rate * 100).toFixed(0).padStart(3)}%（活跃 ${A[N].active}）  SDR ${(S[N].rate * 100).toFixed(0).padStart(3)}%（活跃 ${S[N].active}，权重 ${S[N].weights.toLocaleString()}）`);
}

console.log("\n--- 断言 ---");
ok(S[600].rate >= 0.8, "SDR 在 600 行仍可靠", `${(S[600].rate * 100).toFixed(0)}%`);
ok(S[600].rate > A[600].rate, "SDR 大库优于位置对齐", `${(S[600].rate * 100).toFixed(0)}% vs ${(A[600].rate * 100).toFixed(0)}%`);
ok(S[120].rate >= 0.85, "SDR 中库稳定（120 行）", `${(S[120].rate * 100).toFixed(0)}%`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  词袋 SDR 解耦了位置与内容，把容量瓶颈从相关性上移开；默认仍为对齐编码，待定案");
if (fail > 0) process.exit(1);
