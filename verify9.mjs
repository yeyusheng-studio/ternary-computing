/**
 * 实验：0位保护 —— 攻克"0→±1 噪声"边界
 *
 * verify8 诊断：0位被噪声激活是唯一崩溃点。
 * 本实验验证 protectZero 机制是否守住"0=不参与"语义：
 *  原本是 0 的位，若证据弱则回落 0，不强判 ±1。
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

console.log("== 0位保护：翻转任意位（含0→±1）==");
{
  const field = new TernaryField(N);
  for (const p of pats) field.learn(p);
  for (const flips of [2, 4, 8, 12]) {
    let offOk = 0, onOk = 0;
    for (let i = 0; i < P; i++) {
      const noisy = flipAny(pats[i], flips);
      // 关：普通联想
      if (field.recall(noisy).result.every((v, j) => v === pats[i][j])) offOk++;
      // 开：0位保护
      if (field.recall(noisy, 200, { protectZero: true }).result.every((v, j) => v === pats[i][j])) onOk++;
    }
    console.log(`翻转${flips}位: 无保护 ${offOk}/${P}  |  0位保护 ${onOk}/${P}`);
    if (flips >= 4) check(`0位保护显著改善翻转${flips}位`, onOk >= offOk && onOk >= Math.ceil(P / 2));
  }
}

console.log("\n== 0位保护不影响正常联想（残缺）==");
{
  const field = new TernaryField(N);
  for (const p of pats) field.learn(p);
  let offOk = 0, onOk = 0;
  for (let i = 0; i < P; i++) {
    const partial = pats[i].map((v, j) => (j % 2 === 0 ? v : 0));
    if (field.recall(partial).result.every((v, j) => v === pats[i][j])) offOk++;
    if (field.recall(partial, 200, { protectZero: true }).result.every((v, j) => v === pats[i][j])) onOk++;
  }
  console.log(`残缺联想: 无保护 ${offOk}/${P}  |  0位保护 ${onOk}/${P}`);
  check("0位保护不伤残缺联想", onOk === offOk);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
