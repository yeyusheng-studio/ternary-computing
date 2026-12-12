/**
 * verify221：0=擦除的价值边界（同等物理位：2 bit/单元）
 *
 * 三种存法：
 *   A 三态 TDD：1 trit/单元 = log2(3) 信息 bit；失效读 EMPTY（可识别擦除）
 *   B 二进制保护：1 数据 bit + 1 存在 bit；失效可识别
 *   C 二进制裸存：2 数据 bit；失效静默变 0（不可识别）
 *
 * 模型：块 C=64 单元；A/B 用理想擦除码（r 个校验单元，任意 r 个擦除可恢复），
 * 目标块失败率 1e-3；C 不纠错，任意丢失即块损坏。
 * 指标：有效信息吞吐 = 成功块交付的 info bits / 物理 bits。
 *
 * 这是上界探针（理想 MDS 擦除码），用于回答"三态在哪个擦除率区间划算"，
 * 不替代真实 GF(3)/GF(9) 码的码率损失。
 */

const C = 64;
const TARGET = 1e-3;
const LOG2_3 = Math.log2(3);

function pmfBinomial(n, p) {
  const pmf = new Float64Array(n + 1);
  if (p <= 0) { pmf[0] = 1; return pmf; }
  if (p >= 1) { pmf[n] = 1; return pmf; }
  let v = Math.pow(1 - p, n);
  pmf[0] = v;
  const ratio = p / (1 - p);
  for (let i = 0; i < n; i++) {
    v = v * ((n - i) / (i + 1)) * ratio;
    pmf[i + 1] = v;
  }
  return pmf;
}
function pickR(n, p) {
  const pmf = pmfBinomial(n, p);
  let cum = 0;
  for (let r = 0; r <= n; r++) {
    cum += pmf[r];
    if (1 - cum <= TARGET) return r;
  }
  return n;
}
function row(p) {
  const r = pickR(C, p);
  const tri = (C - r) * LOG2_3 / (2 * C);
  const binP = (C - r) / (2 * C);
  const binU = Math.pow(1 - p, C);
  const triU = Math.pow(1 - p, C) * LOG2_3 / 2;
  return { p, r, tri, binP, binU, triU };
}

console.log("== 0=擦除价值边界（C=64 单元，目标块失败率 1e-3）==");
console.log("  p        r  | 三态+擦除码  二进制保护  二进制裸存  三态裸存 | 胜者");
const ps = [1e-6, 1e-5, 1e-4, 1e-3, 3e-3, 1e-2, 3e-2, 1e-1];
const rows = ps.map(row);
for (const x of rows) {
  const best = Math.max(x.tri, x.binP, x.binU);
  const win = best === x.tri ? "三态+擦除码" : best === x.binP ? "二进制保护" : "二进制裸存";
  console.log(`  ${x.p.toExponential(0).padStart(7)} ${String(x.r).padStart(3)}  | ${x.tri.toFixed(3).padStart(9)} ${x.binP.toFixed(3).padStart(10)} ${x.binU.toFixed(3).padStart(10)} ${x.triU.toFixed(3).padStart(9)} | ${win}`);
}

let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

// 同 r 下三态/二进制保护 = log2(3)
const sameR = rows.filter(x => x.r === rows[rows.length - 1].r);
check("同校验数下三态吞吐 ≈ log2(3) × 二进制保护", Math.abs(rows[0].tri / rows[0].binP - LOG2_3) < 0.01, `${(rows[0].tri / rows[0].binP).toFixed(3)}`);

const low = rows.find(x => x.p === 1e-4);
const high = rows.find(x => x.p === 1e-2);
check("低擦除率：二进制裸存吞吐最高（三态保护不划算）", low.binU > low.tri, `${low.binU.toFixed(3)} > ${low.tri.toFixed(3)}`);
check("中擦除率：三态+擦除码反超二进制裸存", high.tri > high.binU, `${high.tri.toFixed(3)} > ${high.binU.toFixed(3)}`);
check("三态+擦除码始终高于二进制保护", rows.every(x => x.tri > x.binP), "全部 p 成立");

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  结论：低擦除率下二进制裸存密度最高；擦除率升高后，三态 TDD + 擦除码才划算。");
console.log("  下一步：用真实 GF(3)/GF(9) 码替换理想 MDS 假设，重跑这条曲线。");
process.exit(fail === 0 ? 0 : 1);
