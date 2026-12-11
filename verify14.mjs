/**
 * verify14：稀疏抗串扰对比（区段正交模式，干净比较稀疏度）
 *
 * verify12/13 用随机模式，模式间重叠不可控，结论被污染。
 * 改用"区段正交"模式（每模式活跃区段互不重叠）——这是三态场验证过的稳定场景，
 * 在此前提下干净地比较：同样信息量，三进制稀疏 vs 二进制 0.5 密度，谁容量大/抗扰强。
 *
 * 公平方式：总位数 N 固定，区段大小固定，每模式活跃区段。
 *  - 二进制模式：区段内 0/1 各半（密度0.5，非零位=区段一半）
 *  - 三进制模式：区段内可全 ±1（密度1.0 在区段内，但用 0 稀疏化区段外）
 * 关键：三进制可在"区段内"也用 0 稀疏 → 每模式非零位更少 → 同样 N 可容纳更多模式。
 */

import { TernaryField } from "./dist/field/ternaryField.js";

function makeBinarySeg(n, segCount, segSize, seed) {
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
      if (idx < n) arr[idx] = rand() < 0.5 ? 1 : 0;  // 区段内密度0.5
    }
    patterns.push(arr);
  }
  return patterns;
}

function makeTernarySeg(n, segCount, segSize, innerDensity, seed) {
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
      if (idx < n) {
        const r = rand();
        arr[idx] = r < innerDensity / 2 ? 1 : r < innerDensity ? -1 : 0;
      }
    }
    patterns.push(arr);
  }
  return patterns;
}

function halfHidden(p) {
  return p.map((v, i) => (i % 2 === 0 ? v : 0));
}

const N = 128;

console.log("== 稀疏抗串扰对比（区段正交，控制变量）==");
console.log("（容量测试：同 N 下，稀疏能让场装下更多模式而不串扰）\n");

// 二进制：段长16，密度0.5（区段内），每模式非零位≈8
const BIN_SEG = 16;
const binPats = makeBinarySeg(N, Math.floor(N / BIN_SEG), BIN_SEG, 900);
console.log(`二进制：段长16密度0.5 → 可放 ${Math.floor(N/BIN_SEG)} 个模式，每模式非零位≈8`);

// 三进制：段长更短（更稀疏），同样非零位量
// 三进制段长8密度1.0 → 每模式非零位≈8（与二进制8位对齐）
const TER_SEG = 8;
const ternPats = makeTernarySeg(N, Math.floor(N / TER_SEG), TER_SEG, 1.0, 910);
console.log(`三进制：段长8密度1.0 → 可放 ${Math.floor(N/TER_SEG)} 个模式（2倍！），每模式非零位≈8\n`);

// 二进制测试：放满8个模式，看联想
{
  const field = new TernaryField(N);
  for (const p of binPats) field.learn(p);
  let ok = 0;
  for (let i = 0; i < binPats.length; i++) {
    const r = field.recall(halfHidden(binPats[i]));
    if (TernaryField.matchMetrics(r.result, binPats[i]).nonzeroMatch === 1) ok++;
  }
  console.log(`二进制 8模式: 全对 ${ok}/${binPats.length}`);
}

// 三进制测试：放满16个模式
{
  const field = new TernaryField(N);
  for (const p of ternPats) field.learn(p);
  let ok = 0;
  for (let i = 0; i < ternPats.length; i++) {
    const r = field.recall(halfHidden(ternPats[i]));
    if (TernaryField.matchMetrics(r.result, ternPats[i]).nonzeroMatch === 1) ok++;
  }
  console.log(`三进制 16模式: 全对 ${ok}/${ternPats.length}`);
}

console.log("\n== 同样8个模式，对比联想质量 ==");
{
  const binF = new TernaryField(N);
  for (const p of binPats) binF.learn(p);
  const ternF = new TernaryField(N);
  for (const p of ternPats.slice(0, 8)) ternF.learn(p);
  let bOk = 0, tOk = 0, tNz = 0;
  for (let i = 0; i < 8; i++) {
    const rb = binF.recall(halfHidden(binPats[i]));
    const rt = ternF.recall(halfHidden(ternPats[i]));
    if (TernaryField.matchMetrics(rb.result, binPats[i]).nonzeroMatch === 1) bOk++;
    if (TernaryField.matchMetrics(rt.result, ternPats[i]).nonzeroMatch === 1) tOk++;
    tNz += TernaryField.matchMetrics(rt.result, ternPats[i]).nonzeroMatch;
  }
  console.log(`二进制8模式 全对 ${bOk}/8  |  三进制8模式 全对 ${tOk}/8 (内容${(tNz/8*100).toFixed(0)}%)`);
}
