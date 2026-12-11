/**
 * 实验：三态化权重的代价 —— 容错性对比
 *
 * 发现：verify6 中带噪翻转 4 位就全崩（0%）。
 * 假设：学习时立即 project3 三态化权重，丢失了幅度信息，导致联想容错极差。
 *
 * 对照：
 *  A. 权重立即三态化（当前实现）——三进制物理现实
 *  B. 权重保留浮点（标准 Hopfield）——参考基线
 *
 * 目的：量化"三态化"的容错代价，判断是否值得、能否改进。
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

function addNoise(p, flipCount) {
  const arr = [...p];
  let s = flipCount * 7 + 13;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  for (let k = 0; k < flipCount; k++) {
    const i = Math.floor(rand() * arr.length);
    if (arr[i] === 0) arr[i] = rand() < 0.5 ? 1 : -1;
    else arr[i] = -arr[i];
  }
  return arr;
}

/** 标准 Hopfield（浮点权重，无三态化）实现对比 */
class FloatHopfield {
  constructor(n) { this.n = n; this.w = Array.from({ length: n }, () => new Array(n).fill(0)); }
  learn(p) {
    const x = p.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    const act = x.map((v, i) => ({ v, i })).filter((a) => a.v !== 0);
    for (let a = 0; a < act.length; a++) {
      for (let b = 0; b < act.length; b++) {
        if (a === b) continue;
        this.w[act[a].i][act[b].i] += act[a].v * act[b].v;
      }
    }
  }
  recall(p, maxIters = 200) {
    let x = p.map((v) => (v > 0 ? 1 : v < 0 ? -1 : 0));
    let iters = 0, changed = true;
    while (changed && iters < maxIters) {
      changed = false; iters++;
      for (let i = 0; i < this.n; i++) {
        let h = 0;
        for (let j = 0; j < this.n; j++) if (i !== j) h += this.w[i][j] * x[j];
        const next = h > 0 ? 1 : h < 0 ? -1 : 0;
        if (next !== x[i]) { x[i] = next; changed = true; }
      }
    }
    return x;
  }
}

const N = 128, P = 6, SEG = 16;
const pats = makeSegPattern(N, P, SEG, 200);

console.log("== 三态化权重 vs 浮点权重 · 带噪容错对比 ==");
for (const flips of [2, 4, 8, 12]) {
  const tf = new TernaryField(N);
  for (const p of pats) tf.learn(p);
  const fh = new FloatHopfield(N);
  for (const p of pats) fh.learn(p);

  let tfOk = 0, fhOk = 0;
  for (let i = 0; i < P; i++) {
    const noisy = addNoise(pats[i], flips);
    const rt = tf.recall(noisy);
    const rf = fh.recall(noisy);
    if (rt.result.every((v, j) => v === pats[i][j])) tfOk++;
    if (rf.every((v, j) => v === pats[i][j])) fhOk++;
  }
  console.log(`翻转${flips}位: 三态化 ${tfOk}/${P}  |  浮点 ${fhOk}/${P}`);
}

// 残缺（隐藏一半）对比
console.log("\n残缺（隐藏一半）对比:");
{
  const tf = new TernaryField(N);
  for (const p of pats) tf.learn(p);
  const fh = new FloatHopfield(N);
  for (const p of pats) fh.learn(p);
  let tfOk = 0, fhOk = 0;
  for (let i = 0; i < P; i++) {
    const partial = pats[i].map((v, j) => (j % 2 === 0 ? v : 0));
    if (tf.recall(partial).result.every((v, j) => v === pats[i][j])) tfOk++;
    if (fh.recall(partial).every((v, j) => v === pats[i][j])) fhOk++;
  }
  console.log(`残缺: 三态化 ${tfOk}/${P}  |  浮点 ${fhOk}/${P}`);
}
