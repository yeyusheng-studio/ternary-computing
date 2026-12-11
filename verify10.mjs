/**
 * verify10：三态场标准评估（非零位匹配率指标）
 *
 * 用确立的标准指标（matchMetrics）重新评估三态场能力：
 *  1. 干净记忆联想
 *  2. 残缺联想
 *  3. 非零位噪声
 *  4. 任意噪声（含0→±1）
 *  5. 指标自检
 */

import { TernaryField } from "./dist/field/ternaryField.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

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
function flipAny(p, count, seed = 13) {
  const arr = [...p];
  let s = seed;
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

console.log("== [0] 指标自检 ==");
{
  const m1 = TernaryField.matchMetrics([1, -1, 0], [1, -1, 0]);
  check("完全匹配: 非零位100%", m1.nonzeroMatch === 1);
  check("完全匹配: 0位保持100%", m1.zeroKeep === 1);
  check("完全匹配: exactMatch=true", m1.exactMatch === true);
  const m2 = TernaryField.matchMetrics([1, 1, 0], [1, -1, 0]);
  check("一位错: 非零位50%", m2.nonzeroMatch === 0.5);
  const m3 = TernaryField.matchMetrics([1, -1, 1], [1, -1, 0]);
  check("0被污染: 非零位仍100%", m3.nonzeroMatch === 1, "← 关键：记忆内容不受0位污染影响");
  check("0被污染: 0位保持0%", m3.zeroKeep === 0);
}

const N = 128, P = 6, SEG = 16;
const pats = makeSegPattern(N, P, SEG, 200);
const field = new TernaryField(N);
for (const p of pats) field.learn(p);

console.log("\n== [1] 干净记忆联想 ==");
{
  let nzSum = 0, zSum = 0;
  for (let i = 0; i < P; i++) {
    const r = field.recall(pats[i]);
    const m = TernaryField.matchMetrics(r.result, pats[i]);
    nzSum += m.nonzeroMatch; zSum += m.zeroKeep;
  }
  check(`非零位匹配率 ${(nzSum / P * 100).toFixed(0)}%`, nzSum / P === 1);
  check(`0位保持率 ${(zSum / P * 100).toFixed(0)}%`, zSum / P === 1);
}

console.log("\n== [2] 残缺联想（隐藏一半）==");
{
  let nzSum = 0;
  for (let i = 0; i < P; i++) {
    const partial = pats[i].map((v, j) => (j % 2 === 0 ? v : 0));
    const r = field.recall(partial);
    nzSum += TernaryField.matchMetrics(r.result, pats[i]).nonzeroMatch;
  }
  check(`残缺联想 非零位匹配率 ${(nzSum / P * 100).toFixed(0)}%`, nzSum / P === 1);
}

console.log("\n== [3] 非零位噪声（翻转非零位）==");
{
  function flipNonZero(p, count) {
    const arr = [...p];
    const idxs = arr.map((v, i) => ({ v, i })).filter((x) => x.v !== 0).map((x) => x.i);
    let s = count * 3 + 7;
    const rand = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    for (let k = 0; k < count; k++) {
      const i = idxs[Math.floor(rand() * idxs.length)];
      arr[i] = -arr[i];
    }
    return arr;
  }
  let nzSum = 0;
  for (let i = 0; i < P; i++) {
    const noisy = flipNonZero(pats[i], 8);
    const r = field.recall(noisy);
    nzSum += TernaryField.matchMetrics(r.result, pats[i]).nonzeroMatch;
  }
  check(`翻转8个非零位 非零位匹配率 ${(nzSum / P * 100).toFixed(0)}%`, nzSum / P === 1);
}

console.log("\n== [4] 任意噪声（含0→±1）==");
{
  for (const flips of [4, 8]) {
    let nzSum = 0, zSum = 0;
    for (let i = 0; i < P; i++) {
      const noisy = flipAny(pats[i], flips, 100 + i);
      const r = field.recall(noisy);
      const m = TernaryField.matchMetrics(r.result, pats[i]);
      nzSum += m.nonzeroMatch; zSum += m.zeroKeep;
    }
    check(`翻转${flips}位(含0→±1) 非零位匹配率 ${(nzSum / P * 100).toFixed(0)}%`, nzSum / P === 1);
    console.log(`        （0位保持率 ${(zSum / P * 100).toFixed(0)}% —— 噪声残留，但不伤记忆内容）`);
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
