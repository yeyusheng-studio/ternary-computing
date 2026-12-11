/**
 * 实验：翻转噪声的深层诊断
 *
 * verify7 发现：浮点 Hopfield 翻转 4 位也全崩 → 不是三态化的锅。
 * 假设：崩溃根源是"0→±1 的翻转"改变了活性结构（0 位被激活），
 *       而联想只对非零位有约束（Hebbian 只学非零关联），0→±1 的位失去约束。
 *
 * 对照：
 *  A. 翻转只发生在非零位（±1 取反，0 不动）——保持稀疏结构
 *  B. 翻转可发生在任何位（含 0→±1）——破坏稀疏结构
 *
 * 若 A 远好于 B，则诊断成立：三态场的容错边界在"活性结构"，而非三态化。
 */

import { TernaryField } from "./dist/field/ternaryField.js";

function makeSegPattern(n, segCount, segSize, seed = 1) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const patterns = [];
  for (let p = 0; p < segCount; p++) {
    const arr = new Array(n).fill(0);
    for (let i = 0; i < segSize; i++) {
      const idx = p * segSize + i;
      if (idx < n) arr[idx] = rand() < 0.5 ? 1 : -1;
    }
    patterns.push(arr);
  }
  return patterns;
}

/** 只翻转非零位（0 不动） */
function flipNonZero(p, count) {
  const arr = [...p];
  const idxs = arr.map((v, i) => ({ v, i })).filter((x) => x.v !== 0).map((x) => x.i);
  let s = count * 3 + 7;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  for (let k = 0; k < count && idxs.length > 0; k++) {
    const i = idxs[Math.floor(rand() * idxs.length)];
    arr[i] = -arr[i];
  }
  return arr;
}

/** 翻转任意位（含 0→±1） */
function flipAny(p, count) {
  const arr = [...p];
  let s = count * 7 + 13;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  for (let k = 0; k < count; k++) {
    const i = Math.floor(rand() * arr.length);
    if (arr[i] === 0) arr[i] = rand() < 0.5 ? 1 : -1;
    else arr[i] = -arr[i];
  }
  return arr;
}

const N = 128, P = 6, SEG = 16;
const pats = makeSegPattern(N, P, SEG, 200);

console.log("== 诊断：翻转非零位 vs 翻转任意位 ==");
for (const flips of [4, 8]) {
  const field = new TernaryField(N);
  for (const p of pats) field.learn(p);
  let aOk = 0, bOk = 0;
  for (let i = 0; i < P; i++) {
    const na = flipNonZero(pats[i], flips);
    const nb = flipAny(pats[i], flips);
    if (field.recall(na).result.every((v, j) => v === pats[i][j])) aOk++;
    if (field.recall(nb).result.every((v, j) => v === pats[i][j])) bOk++;
  }
  console.log(`翻转${flips}位: 非零位翻转 ${aOk}/${P}  |  任意位翻转 ${bOk}/${P}`);
}

console.log("\n== 深度诊断：翻转非零位后，用[残缺+翻转]混合 ==");
{
  const field = new TernaryField(N);
  for (const p of pats) field.learn(p);
  for (const flips of [4, 8]) {
    let ok = 0;
    for (let i = 0; i < P; i++) {
      // 先残缺一半（隐藏），再翻非零位
      const partial = pats[i].map((v, j) => (j % 2 === 0 ? v : 0));
      const noisy = flipNonZero(partial, flips);
      if (field.recall(noisy).result.every((v, j) => v === pats[i][j])) ok++;
    }
    console.log(`残缺+翻非零位${flips}: ${ok}/${P}`);
  }
}

console.log("\n== 多次随机序联想 + 多数表决（提高稳定性）==");
{
  const field = new TernaryField(N);
  for (const p of pats) field.learn(p);
  const trial = (p) => field.recall(p, 200).result;
  for (const flips of [4, 8]) {
    let ok = 0;
    for (let i = 0; i < P; i++) {
      const noisy = flipNonZero(pats[i], flips);
      // 3 次联想，按位多数表决
      const votes = [trial(noisy), trial(noisy), trial(noisy)];
      const final = votes[0].map((_, idx) => {
        const ones = votes.filter((v) => v[idx] === 1).length;
        const negs = votes.filter((v) => v[idx] === -1).length;
        return ones > negs ? 1 : negs > ones ? -1 : votes[0][idx];
      });
      if (final.every((v, j) => v === pats[i][j])) ok++;
    }
    console.log(`翻转非零位${flips} + 3次表决: ${ok}/${P}`);
  }
}
