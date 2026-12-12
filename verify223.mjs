/**
 * verify223：GF(9) Reed-Solomon [8,6]（2 parity 符号，纠 2 擦除）
 *
 * 对比 GF(3) [4,2] 与二进制 [7,4]：同等 2 bit/单元下的有效吞吐。
 */

import { encodeRs9, decodeRs9, add9, mul9, inv9, RS9_N, RS9_K } from "./dist/core/ternaryEcc9.js";
const LOG2_3 = Math.log2(3);

let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

console.log("== 1. GF(9) 算术 ==");
let arith = true;
for (let a = 0; a < 9; a++) for (let b = 0; b < 9; b++) {
  for (let c = 0; c < 9; c++) {
    if (mul9(a, add9(b, c)) !== add9(mul9(a, b), mul9(a, c))) arith = false;
  }
  if (a !== 0 && mul9(a, inv9(a)) !== 1) arith = false;
}
check("分配律 + 逆元", arith);

console.log("\n== 2. RS [8,6] 擦除纠错 ==");
let seed = 123456789;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % 9; };
let ok0 = 0, ok1 = 0, ok2 = 0, bad3 = 0;
const TRIALS = 2000;
for (let t = 0; t < TRIALS; t++) {
  const data = Array.from({ length: RS9_K }, rnd);
  const code = encodeRs9(data);
  if (!decodeRs9(code) || decodeRs9(code).join() !== code.join()) ok0++;
  for (let i = 0; i < RS9_N; i++) {
    const e = code.slice(); e[i] = null;
    const r = decodeRs9(e);
    if (!r || r.join() !== code.join()) ok1++;
  }
  for (let i = 0; i < RS9_N; i++) for (let j = i + 1; j < RS9_N; j++) {
    const e = code.slice(); e[i] = null; e[j] = null;
    const r = decodeRs9(e);
    if (!r || r.join() !== code.join()) ok2++;
  }
  for (let i = 0; i < RS9_N; i++) {
    const e = code.slice(); e[i] = null; e[(i + 1) % RS9_N] = null; e[(i + 2) % RS9_N] = null;
    if (decodeRs9(e) !== null) bad3++;
  }
}
check("无擦除往返", ok0 === 0, `${ok0} 失败`);
check("1 擦除全部恢复", ok1 === 0, `${ok1} 失败`);
check("2 擦除全部恢复", ok2 === 0, `${ok2} 失败`);
check("3 擦除拒绝", bad3 === 0, `${bad3} 误恢复`);

console.log("\n== 3. 同等 2 bit/单元：有效吞吐 ==");
function binom(n, k) { let r = 1; for (let i = 0; i < k; i++) r = r * (n - i) / (i + 1); return r; }
function pLeq(n, p, r) { let s = 0; for (let i = 0; i <= r; i++) s += binom(n, i) * Math.pow(p, i) * Math.pow(1 - p, n - i); return s; }
const ps = [1e-4, 1e-3, 1e-2, 3e-2, 1e-1];
console.log("  p        | GF(9)[8,6]  GF(3)[4,2]  二进制[7,4]  二进制裸存");
const rows = [];
for (const p of ps) {
  const g9 = (6 * 2 * LOG2_3) / (16 * 2) * Math.pow(pLeq(8, p, 2), 8);
  const g3 = (2 * LOG2_3) / (4 * 2) * Math.pow(pLeq(4, p, 2), 16);
  const b7 = (4) / (7 * 2) * Math.pow(pLeq(7, p, 2), 9);
  const bu = Math.pow(1 - p, 64);
  rows.push({ p, g9, g3, b7, bu });
  console.log(`  ${p.toExponential(0).padStart(7)} | ${g9.toFixed(3).padStart(9)} ${g3.toFixed(3).padStart(10)} ${b7.toFixed(3).padStart(11)} ${bu.toFixed(3).padStart(10)}`);
}
const low = rows[0], mid = rows.find(x => x.p === 1e-2), high = rows.find(x => x.p === 3e-2);
check("GF(9) 吞吐高于 GF(3)（码率 0.75 vs 0.5）", rows.every(x => x.g9 > x.g3));
check("低擦除率：二进制裸存仍最高", low.bu > low.g9, `${low.bu.toFixed(3)} > ${low.g9.toFixed(3)}`);
check("1e-2：GF(9) 已接近二进制裸存", mid.g9 > mid.bu * 0.9, `${mid.g9.toFixed(3)} vs ${mid.bu.toFixed(3)}`);
check("3e-2：GF(9) 明显反超二进制裸存", high.g9 > high.bu, `${high.g9.toFixed(3)} > ${high.bu.toFixed(3)}`);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  GF(9)[8,6] 把三态擦除码的有效吞吐从 0.396 提到 ~0.594，交叉点进一步前移。");
process.exit(fail === 0 ? 0 : 1);
