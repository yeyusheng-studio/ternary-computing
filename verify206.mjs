/** verify206 —— 三态场记忆容量实验（扰动补全口径）
 *
 * 口径为什么换（第 119 场教训）：
 *   首版用"唯一编码"作线索，相关性指标直接就能定行——测不出容量。
 *   改用标准 Hopfield 口径：取已学模式，随机翻转 20% 非零位，无固定位入场收敛，
 *   计算与目标的重叠度；重叠 ≥0.9 记为成功。
 *
 * 比较三种参数：
 *   A 现状：dim 600, 40 字符 × 5 位（支撑 200）
 *   B 宽块：dim 600, 20 字符 × 10 位（支撑 200，碰撞空间 1024）
 *   C 扩维：dim 1200, 40 字符 × 10 位（支撑 400）
 */
import {
  DeskMemory, DEFAULT_MEMORY_CFG, textToPattern, supportOf,
} from "./dist/core/deskMemory.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify206 · 三态场记忆容量（扰动补全） ===\n");

/* ---------- 合成语料 ---------- */
const vocab = [];
for (let w = 0; w < 40; w++) {
  let s = "", x = (w * 7919 + 13) & 0x7fffffff;
  for (let k = 0; k < 5; k++) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += String.fromCharCode(65 + (x % 26)); }
  vocab.push(s);
}
const codeOf = (i) => { let s = ""; for (let k = 0; k < 4; k++) { s = String.fromCharCode(65 + (i % 26)) + s; i = Math.floor(i / 26); } return s; };
const lineOf = (i) => [codeOf(i), vocab[i % 40], vocab[(i * 7 + 3) % 40], vocab[(i * 13 + 5) % 40]].join(" ");

/* ---------- 扰动补全成功率 ---------- */
function successRate(cfg, N) {
  const mem = new DeskMemory(cfg);
  const pats = [];
  for (let i = 0; i < N; i++) {
    const p = textToPattern(lineOf(i), cfg);
    pats.push(p);
    mem.field.learn(p);
  }
  const samples = Math.min(30, N);
  let okCount = 0;
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let s = 0; s < samples; s++) {
    const idx = Math.floor(s * N / samples);
    const target = pats[idx];
    const q = target.slice();
    const active = [];
    for (let i = 0; i < q.length; i++) if (q[i] !== 0) active.push(i);
    const flips = Math.max(1, Math.round(active.length * 0.2));
    for (let f = 0; f < flips; f++) {
      const at = active[Math.floor(rnd() * active.length)];
      q[at] = -q[at];
    }
    const { result } = mem.field.recall(q, 200, {});
    let eq = 0, sup = 0;
    for (let i = 0; i < cfg.dim; i++) if (target[i] !== 0) { sup++; if (result[i] === target[i]) eq++; }
    if (eq / sup >= 0.9) okCount++;
  }
  return { rate: okCount / samples, weights: mem.field.exceptionCount };
}

const CFGS = {
  A: { label: "现状 40x5b", cfg: { ...DEFAULT_MEMORY_CFG } },
  B: { label: "宽块 20x10b", cfg: { dim: 600, chars: 20, bitsPerChar: 10, hashes: 1, salt: 40503 } },
  C: { label: "扩维 40x10b", cfg: { dim: 1200, chars: 40, bitsPerChar: 10, hashes: 1, salt: 40503 } },
};
const SIZES = [10, 20, 30, 60, 100, 200, 400];

console.log("--- 容量曲线（扰动 20% 后回到原模式的成功率） ---");
const res = {};
for (const k of ["A", "B", "C"]) {
  res[k] = {};
  const { label, cfg } = CFGS[k];
  for (const N of SIZES) {
    const r = successRate(cfg, N);
    res[k][N] = r.rate;
    console.log(`  ${k} ${label}  N=${String(N).padStart(3)}  支撑 ${supportOf(cfg)}  成功 ${(r.rate * 100).toFixed(0).padStart(3)}%  权重 ${r.weights.toLocaleString()}`);
  }
  console.log();
}

/* ---------- 断言（按实测结论校正） ---------- */
console.log("--- 结论断言 ---");
/* 相关性度量：任两行在共位处的同值比例（高相关是容量崩塌的根因） */
{
  const cfg = CFGS.A.cfg;
  const p0 = textToPattern(lineOf(0), cfg);
  const p1 = textToPattern(lineOf(1), cfg);
  let both = 0, same = 0;
  for (let i = 0; i < cfg.dim; i++) if (p0[i] !== 0 && p1[i] !== 0) { both++; if (p0[i] === p1[i]) same++; }
  const ov = both ? same / both : 0;
  ok(ov >= 0.6, "文本行模式高度相关（共模分量强）", `同值 ${(ov * 100).toFixed(0)}%`);
}
ok(res.A[10] < 0.5, "对齐编码在扰动补全下即使用 10 行也已失效", `${(res.A[10] * 100).toFixed(0)}%`);
ok(res.C[60] <= res.A[60] + 0.05, "扩支撑无法挽救相关性导致的串行", `C ${(res.C[60] * 100).toFixed(0)}% vs A ${(res.A[60] * 100).toFixed(0)}%`);
console.log("\n=== 结果: " + pass + " 过 / " + fail + " 挂 ===");
console.log("  结论：位置对齐 + 相关文本 → 联想补全不可用；需换表示（见 verify207 SDR）");
if (fail > 0) process.exit(1);
