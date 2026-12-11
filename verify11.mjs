/**
 * verify11：非正交模式改进
 *
 * 诊断结论：非正交下记忆内容大体保留（75-100%），问题是 0位污染 + 高重叠串扰。
 * 本实验：
 *  1. 0位保护对非正交是否有帮助
 *  2. 高重叠模式（>40%）到底多难
 *  3. 三态场非正交的真实边界
 */

import { TernaryField } from "./dist/field/ternaryField.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

function makeRandomPatterns(n, count, density, seed) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const patterns = [];
  for (let p = 0; p < count; p++) {
    const arr = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const r = rand();
      arr[i] = r < density / 2 ? 1 : r < density ? -1 : 0;
    }
    patterns.push(arr);
  }
  return patterns;
}

// 构造高重叠模式对（人为指定重叠区）
function makeOverlapPair(n, segSize, overlap) {
  // 模式A: 活跃[0, segSize+overlap)，模式B: 活跃[segSize, 2*segSize)
  const A = new Array(n).fill(0);
  const B = new Array(n).fill(0);
  let s = 77;
  const rand = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let i = 0; i < segSize + overlap; i++) A[i] = rand() < 0.5 ? 1 : -1;
  for (let i = segSize; i < 2 * segSize; i++) B[i] = rand() < 0.5 ? 1 : -1;
  return [A, B];
}

console.log("== [1] 非正交（密度0.3）+ 0位保护 ==");
{
  const N = 128, P = 4;
  const pats = makeRandomPatterns(N, P, 0.3, 302);
  const field = new TernaryField(N);
  for (const p of pats) field.learn(p);
  let plain = 0, prot = 0;
  for (let i = 0; i < P; i++) {
    const partial = pats[i].map((v, j) => (j % 2 === 0 ? v : 0));
    const r1 = field.recall(partial);
    const r2 = field.recall(partial, 200, { protectZero: true });
    const m1 = TernaryField.matchMetrics(r1.result, pats[i]);
    const m2 = TernaryField.matchMetrics(r2.result, pats[i]);
    plain += m1.nonzeroMatch; prot += m2.nonzeroMatch;
  }
  console.log(`非零位匹配率: 普通 ${(plain/P*100).toFixed(0)}%  |  0位保护 ${(prot/P*100).toFixed(0)}%`);
  check("0位保护不降低非正交记忆内容", prot >= plain);
}

console.log("\n== [2] 高重叠模式对（重叠区渐增）==");
{
  const N = 128, SEG = 24;
  for (const overlap of [0, 8, 16, 24]) {
    const [A, B] = makeOverlapPair(N, SEG, overlap);
    const field = new TernaryField(N);
    field.learn(A); field.learn(B);
    let aOk = 0, bOk = 0;
    for (let t = 0; t < 5; t++) {
      const aPart = A.map((v, j) => (j % 2 === 0 ? v : 0));
      const bPart = B.map((v, j) => (j % 2 === 0 ? v : 0));
      const ra = field.recall(aPart);
      const rb = field.recall(bPart);
      aOk += TernaryField.matchMetrics(ra.result, A).nonzeroMatch;
      bOk += TernaryField.matchMetrics(rb.result, B).nonzeroMatch;
    }
    console.log(`重叠${overlap}位: A内容 ${(aOk/5*100).toFixed(0)}%  B内容 ${(bOk/5*100).toFixed(0)}%`);
  }
}

console.log("\n== [3] 三态场非正交真实边界（低密度，重叠适中）==");
{
  const N = 128, P = 4;
  // 低密度 0.15：更稀疏，重叠更少
  const pats = makeRandomPatterns(N, P, 0.15, 404);
  const field = new TernaryField(N);
  for (const p of pats) field.learn(p);
  let nzSum = 0;
  for (let i = 0; i < P; i++) {
    const partial = pats[i].map((v, j) => (j % 2 === 0 ? v : 0));
    const r = field.recall(partial);
    nzSum += TernaryField.matchMetrics(r.result, pats[i]).nonzeroMatch;
  }
  check(`低密度0.15非正交 内容保持率 ${(nzSum/P*100).toFixed(0)}%`, nzSum / P >= 0.8);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
