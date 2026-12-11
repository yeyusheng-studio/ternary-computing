/**
 * verify13：三进制 vs 二进制 公平对比（按信息量对齐）
 *
 * verify12 发现二进制0.5全对而三进制0.5全崩，原因是对照不公平：
 * - 二进制的提示位全 +1，串扰是"同向增强"
 * - 三进制的提示位 ±1 混合，提示位之间会互相干扰
 *
 * 修正：提示按"位数"对齐不公平时，改用"同样数量的提示位"但在
 * 联想质量上对比。真正要证明的是：**三进制用更少的非零位表达同样信息**。
 *
 * 核心公平对比：
 *  - 二进制：每模式 64 非零位，提示给 16 位
 *  - 三进制：每模式 32 非零位（一半，因为 ±1 信息量×2），提示给 16 位
 * 这样"存储开销"和"提示开销"都对齐，比较联想质量。
 */

import { TernaryField } from "./dist/field/ternaryField.js";

function makeBinaryPatterns(n, count, nzPerPat, seed) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const patterns = [];
  for (let p = 0; p < count; p++) {
    const arr = new Array(n).fill(0);
    // 随机选 nzPerPat 个位置置 1
    const idxs = Array.from({ length: n }, (_, i) => i);
    for (let i = idxs.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [idxs[i], idxs[j]] = [idxs[j], idxs[i]];
    }
    for (let k = 0; k < nzPerPat; k++) arr[idxs[k]] = 1;
    patterns.push(arr);
  }
  return patterns;
}

function makeSparseTernary(n, count, nzPerPat, seed) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const patterns = [];
  for (let p = 0; p < count; p++) {
    const arr = new Array(n).fill(0);
    const idxs = Array.from({ length: n }, (_, i) => i);
    for (let i = idxs.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [idxs[i], idxs[j]] = [idxs[j], idxs[i]];
    }
    for (let k = 0; k < nzPerPat; k++) arr[idxs[k]] = rand() < 0.5 ? 1 : -1;
    patterns.push(arr);
  }
  return patterns;
}

function keepFirst(p, count) {
  const arr = new Array(p.length).fill(0);
  const idxs = p.map((v, i) => ({ v, i })).filter((x) => x.v !== 0);
  for (let k = 0; k < Math.min(count, idxs.length); k++) arr[idxs[k].i] = idxs[k].v;
  return arr;
}

const N = 128, P = 6;

console.log("== 公平对比：按存储开销对齐 ==");
console.log("（二进制 64 非零位 vs 三进制 32 非零位——信息量等价，存储开销 64 位 vs 32 位）\n");

// 场景A：二进制 64 位 vs 三进制 32 位（存储减半）
{
  const binPats = makeBinaryPatterns(N, P, 64, 600);
  const ternPats = makeSparseTernary(N, P, 32, 610);

  console.log("--- 场景A：存储开销对齐（二进制64位 vs 三进制32位） ---");
  for (const K of [8, 16, 24]) {
    const binF = new TernaryField(N);
    for (const p of binPats) binF.learn(p);
    const ternF = new TernaryField(N);
    for (const p of ternPats) ternF.learn(p);
    let bOk = 0, tOk = 0;
    for (let i = 0; i < P; i++) {
      if (binF.recall(keepFirst(binPats[i], K)).result.every((v, j) => v === binPats[i][j])) bOk++;
      if (ternF.recall(keepFirst(ternPats[i], K)).result.every((v, j) => v === ternPats[i][j])) tOk++;
    }
    console.log(`提示${K}位: 二进制(64位) ${bOk}/${P}  |  三进制(32位) ${tOk}/${P}`);
  }
}

console.log("\n--- 场景B：存储开销三进制反而更省（同样联想质量） ---");
{
  // 三进制 32 位能否达到二进制 64 位的联想质量
  const binPats = makeBinaryPatterns(N, P, 64, 700);
  const ternPats = makeSparseTernary(N, P, 32, 710);
  const binF = new TernaryField(N);
  for (const p of binPats) binF.learn(p);
  const ternF = new TernaryField(N);
  for (const p of ternPats) ternF.learn(p);
  let bOk = 0, tOk = 0;
  for (let i = 0; i < P; i++) {
    if (binF.recall(keepFirst(binPats[i], 16)).result.every((v, j) => v === binPats[i][j])) bOk++;
    if (ternF.recall(keepFirst(ternPats[i], 16)).result.every((v, j) => v === ternPats[i][j])) tOk++;
  }
  console.log(`提示16位: 二进制64位 ${bOk}/${P}  |  三进制32位 ${tOk}/${P}`);
  console.log("（若三进制≥二进制：说明三进制用一半存储达到同等联想质量）");
}

console.log("\n--- 场景C：三进制彻底稀疏后（16位）vs 二进制（64位） ---");
{
  const binPats = makeBinaryPatterns(N, P, 64, 800);
  const ternPats = makeSparseTernary(N, P, 16, 810);
  const binF = new TernaryField(N);
  for (const p of binPats) binF.learn(p);
  const ternF = new TernaryField(N);
  for (const p of ternPats) ternF.learn(p);
  for (const K of [8, 12]) {
    let bOk = 0, tOk = 0;
    for (let i = 0; i < P; i++) {
      if (binF.recall(keepFirst(binPats[i], K)).result.every((v, j) => v === binPats[i][j])) bOk++;
      if (ternF.recall(keepFirst(ternPats[i], K)).result.every((v, j) => v === ternPats[i][j])) tOk++;
    }
    console.log(`提示${K}位: 二进制64位 ${bOk}/${P}  |  三进制16位 ${tOk}/${P}`);
  }
}
