/**
 * verify12：三进制 vs 二进制 稀疏抗串扰对比
 *
 * 假设（来自 verify11 发现）：三进制"0=不参与"可压低密度 → 稀疏 → 准正交 → 抗串扰。
 * 二进制 0/1 各半，非零密度固定 0.5；三进制可用 0 把密度压到任意低。
 *
 * 公平对比：保持"非零位数量"一致（信息量对齐），
 * 对比联想记忆在同一任务下的串扰程度。
 *
 * 方法：N=128，P=6 个模式
 *  - 二进制：每个模式 0.5 密度（64 个非零位，值=1）
 *  - 三进制稀疏：每个模式 d 密度（64*d/0.5 个非零位，值=±1），d 取 0.5/0.3/0.2/0.1
 * 用"非零位匹配率"和"全等率"对比联想质量。
 */

import { TernaryField } from "./dist/field/ternaryField.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

// 二进制模式：密度固定 0.5（0/1 各半）
function makeBinaryPatterns(n, count, seed) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const patterns = [];
  for (let p = 0; p < count; p++) {
    const arr = new Array(n).fill(0);
    for (let i = 0; i < n; i++) arr[i] = rand() < 0.5 ? 1 : 0;
    patterns.push(arr);
  }
  return patterns;
}

// 三进制稀疏模式：目标密度 d（非零占 d，值为 ±1）
function makeSparsePatterns(n, count, density, seed) {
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

// 每个模式取相同数量的非零位作为"提示"（残缺一半）
function partialKeep(p, keepNonZero) {
  // 保持 keepNonZero 个非零位，其余归 0
  const arr = new Array(p.length).fill(0);
  const idxs = p.map((v, i) => ({ v, i })).filter((x) => x.v !== 0);
  const keep = Math.min(keepNonZero, idxs.length);
  for (let k = 0; k < keep; k++) arr[idxs[k].i] = idxs[k].v;
  return arr;
}

const N = 128, P = 6;

console.log("== 三进制 vs 二进制：稀疏抗串扰对比 ==");
console.log("（提示=每个模式保留 K 个非零位，其余隐藏；联想后看非零位匹配率）\n");

const binPats = makeBinaryPatterns(N, P, 500);
const ternPats = {
  0.5: makeSparsePatterns(N, P, 0.5, 510),
  0.3: makeSparsePatterns(N, P, 0.3, 520),
  0.2: makeSparsePatterns(N, P, 0.2, 530),
  0.1: makeSparsePatterns(N, P, 0.1, 540),
};

// 二进制平均非零位（≈64）
const binNonZero = Math.round(
  binPats.reduce((s, p) => s + p.filter((v) => v !== 0).length, 0) / P
);
console.log(`二进制：密度≈0.5，每模式非零位≈${binNonZero}`);
for (const d of [0.5, 0.3, 0.2, 0.1]) {
  const nz = Math.round(
    ternPats[d].reduce((s, p) => s + p.filter((v) => v !== 0).length, 0) / P
  );
  console.log(`三进制 密度${d}：每模式非零位≈${nz}`);
}

// 提示强度：用二进制一半的非零位（≈32）作为提示，公平比较
const K = Math.round(binNonZero / 2);
console.log(`\n提示：每个模式保留 ${K} 个非零位\n`);

// 二进制场
const binField = new TernaryField(N);
for (const p of binPats) binField.learn(p);
let binOk = 0;
for (let i = 0; i < P; i++) {
  const r = binField.recall(partialKeep(binPats[i], K));
  if (TernaryField.matchMetrics(r.result, binPats[i]).nonzeroMatch === 1) binOk++;
}
console.log(`二进制(密度0.5): 全对 ${binOk}/${P}`);

// 三进制各密度
for (const d of [0.5, 0.3, 0.2, 0.1]) {
  const field = new TernaryField(N);
  for (const p of ternPats[d]) field.learn(p);
  let ok = 0, nzSum = 0;
  for (let i = 0; i < P; i++) {
    const r = field.recall(partialKeep(ternPats[d][i], Math.min(K, Math.round(N * d))));
    const m = TernaryField.matchMetrics(r.result, ternPats[d][i]);
    nzSum += m.nonzeroMatch;
    if (m.nonzeroMatch === 1) ok++;
  }
  console.log(`三进制(密度${d}): 全对 ${ok}/${P}  平均内容保持 ${(nzSum / P * 100).toFixed(0)}%`);
}

console.log("\n== 等密度对照（都是0.5，验证三态符号本身不占优）==");
{
  const binF = new TernaryField(N);
  for (const p of binPats) binF.learn(p);
  const ternF = new TernaryField(N);
  for (const p of ternPats[0.5]) ternF.learn(p);
  let binAll = 0, ternAll = 0;
  for (let i = 0; i < P; i++) {
    const rb = binF.recall(partialKeep(binPats[i], K));
    const rt = ternF.recall(partialKeep(ternPats[0.5][i], K));
    if (rb.result.every((v, j) => v === binPats[i][j])) binAll++;
    if (rt.result.every((v, j) => v === ternPats[0.5][i][j])) ternAll++;
  }
  console.log(`等密度0.5全等率: 二进制 ${binAll}/${P}  |  三进制 ${ternAll}/${P}`);
  check("等密度下两者表现相当（稀疏才是关键）", Math.abs(binAll - ternAll) <= 1);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
