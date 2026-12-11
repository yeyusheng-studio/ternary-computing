/**
 * 三态场规模化实验（verify6）
 *
 * 维度：
 *  1. 大容量：N=128，更多模式（P=6/8/10），检验联想稳定性
 *  2. 带噪鲁棒性：残缺 + 翻转若干位（1→T、T→1、0→±1），检验抗干扰
 *  3. 非正交边界：模式活跃位重叠，检验退化程度
 *
 * 所有记忆永存（不删权重），联想按相关性全量平等（无活跃度）。
 */

import { TernaryField } from "./dist/field/ternaryField.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

// 生成区段模式：seg 个非重叠区段，每段活跃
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

// 生成非正交模式：活跃位随机分布（可能重叠）
function makeRandomPatterns(n, count, density = 0.3, seed = 2) {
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

function addNoise(p, flipCount) {
  // 翻转 flipCount 个位：±1 取反、0 随机置 ±1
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

console.log("== 实验1：大容量（N=128，正交区段）==");
{
  const N = 128;
  for (const [segSize, P] of [[16, 6], [12, 8], [10, 10]]) {
    const pats = makeSegPattern(N, P, segSize, 100 + P);
    const field = new TernaryField(N);
    for (const p of pats) field.learn(p);
    let okCount = 0;
    for (let i = 0; i < P; i++) {
      // 隐藏一半
      const partial = pats[i].map((v, j) => (j % 2 === 0 ? v : 0));
      const r = field.recall(partial);
      if (r.result.every((v, j) => v === pats[i][j])) okCount++;
    }
    const rate = (okCount / P) * 100;
    check(`N=128 P=${P} 段长${segSize}: 联想 ${okCount}/${P} (${rate.toFixed(0)}%)`, rate >= 80);
  }
}

console.log("\n== 实验2：带噪鲁棒性（N=128, P=6, 翻转位）==");
{
  const N = 128, P = 6, SEG = 16;
  const pats = makeSegPattern(N, P, SEG, 200);
  const field = new TernaryField(N);
  for (const p of pats) field.learn(p);
  for (const flips of [2, 4, 8, 12]) {
    let okCount = 0;
    for (let i = 0; i < P; i++) {
      const noisy = addNoise(pats[i], flips);
      const r = field.recall(noisy);
      if (r.result.every((v, j) => v === pats[i][j])) okCount++;
    }
    const rate = (okCount / P) * 100;
    check(`翻转${flips}位（N=128）: 恢复 ${okCount}/${P} (${rate.toFixed(0)}%)`, rate >= 50);
  }
}

console.log("\n== 实验3：非正交边界（N=128，随机活跃位，密度0.3）==");
{
  const N = 128;
  for (const P of [3, 4, 5]) {
    const pats = makeRandomPatterns(N, P, 0.3, 300 + P);
    const field = new TernaryField(N);
    for (const p of pats) field.learn(p);
    let okCount = 0;
    for (let i = 0; i < P; i++) {
      const partial = pats[i].map((v, j) => (j % 2 === 0 ? v : 0));
      const r = field.recall(partial);
      if (r.result.every((v, j) => v === pats[i][j])) okCount++;
    }
    const rate = (okCount / P) * 100;
    check(`非正交 P=${P}: 联想 ${okCount}/${P} (${rate.toFixed(0)}%)`, rate >= 50);
  }
}

console.log("\n== 实验4：记忆永存（全程权重不删）==");
{
  const N = 64, P = 3, SEG = 20;
  const pats = makeSegPattern(N, P, SEG, 400);
  const field = new TernaryField(N);
  for (const p of pats) field.learn(p);
  const snap = JSON.stringify(field.memory);
  // 大量联想 + 反哺
  for (let i = 0; i < 20; i++) {
    const r = field.recall(pats[0].map((v, j) => (j % 2 === 0 ? v : 0)));
    field.reinforce(r.result);
  }
  check("大量联想/反哺后权重完整", JSON.stringify(field.memory) === snap);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
