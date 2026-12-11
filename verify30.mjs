/**
 * verify30：P-B 猜想验证 —— 以 1 为锚的换算误差绕 0 对称
 *
 * 换算链（1AIP 模拟）：
 *   x → TFF(8 trit, 三进制舍入) → IEEE(8 bit, 二进制舍入) → 反向 → x'
 *
 * 以 1 为锚：TFF 规格化 m∈[1,3) 首位恒 1/T，IEEE 规格化 1.f，两者都从"1"出发。
 * 验证：
 *  1. 对称性：err(x) ≈ -err(-x)（换算误差绕 0 镜像）
 *  2. 不漂移：大量随机数换算误差均值≈0、正负≈50/50
 *  3. 两种"方言"各自的误差特征（TFF 爱 1/3、IEEE 爱 1/2）
 */

import { fromNumber, toNumber } from "./dist/core/tff.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

// 模拟 IEEE 8-bit 尾数（二进制规格化 + 最近邻舍入）
function toIeee8(x) {
  if (x === 0) return 0;
  const sign = x < 0 ? -1 : 1;
  const abs = Math.abs(x);
  let e = Math.floor(Math.log2(abs));
  const m = abs / 2 ** e; // [1,2)
  const mant = Math.round(m * 256) / 256; // 8 bit 尾数
  return sign * mant * 2 ** e;
}

/** 完整换算链：十进制 → TFF(8trit) → IEEE(8bit) → 十进制 */
function convertChain(x) {
  const tff = fromNumber(x, 8);
  const ieee = toIeee8(toNumber(tff));
  return ieee;
}

import { randomInt } from "node:crypto";
function randMag() {
  // 覆盖多个数量级
  const e = randomInt(-12, 13);
  const m = 1 + randomInt(1000) / 1000;
  return m * 3 ** e;
}

console.log("== P-B：以 1 为锚的换算误差对称性 ==");

// 1. 对称性：err(x) ≈ -err(-x)
console.log("\n[1] 对称性：换算误差绕 0 镜像");
{
  let maxViolation = 0;
  let pairs = 0;
  for (let i = 0; i < 300; i++) {
    const x = randMag();
    const y = -x;
    const errX = convertChain(x) - x;
    const errY = convertChain(y) - y;
    // 对称要求：err(y) ≈ -err(x)
    const pairSum = Math.abs(errY + errX);
    const scale = Math.max(Math.abs(errX), Math.abs(errY), 1e-12);
    maxViolation = Math.max(maxViolation, pairSum / scale);
    pairs++;
  }
  console.log(`  · 300 对 ±x，最大 |err(-x)+err(x)|/scale = ${maxViolation.toExponential(3)}`);
  check("换算误差绕 0 对称（残差<1e-6）", maxViolation < 1e-6, `max=${maxViolation.toExponential(3)}`);
}

// 2. 不漂移：误差均值≈0、正负≈50/50
console.log("\n[2] 不漂移：换算误差分布");
{
  const errs = [];
  for (let i = 0; i < 500; i++) {
    const x = randMag();
    errs.push(convertChain(x) - x);
  }
  const mean = errs.reduce((s, e) => s + e, 0) / errs.length;
  const pos = errs.filter(e => e > 0).length;
  const neg = errs.filter(e => e < 0).length;
  const absMax = Math.max(...errs.map(e => Math.abs(e)));
  const zero = errs.length - pos - neg;
  console.log(`  · 500 次换算：均值=${mean.toExponential(3)}  正=${pos} 负=${neg} 零=${zero}  |max|=${absMax.toExponential(3)}`);
  check("误差均值≈0（不漂移）", Math.abs(mean) / (absMax + 1e-12) < 0.05, `mean/|max|=${(Math.abs(mean) / (absMax + 1e-12)).toExponential(3)}`);
  check("正负比例≈50/50（各>200）", pos > 200 && neg > 200, `正=${pos} 负=${neg}`);
}

// 3. 方言特征：换算链终点是 IEEE，所以"二的世界"更精确
console.log("\n[3] 方言特征：换算链终点 IEEE，2 的世界更精确");
{
  const cases = [
    { name: "1/3（三的世界）", x: 1 / 3 },
    { name: "1/2（二的世界）", x: 1 / 2 },
    { name: "1/9", x: 1 / 9 },
    { name: "2/3", x: 2 / 3 },
    { name: "π 的近似", x: 3.14159 },
  ];
  for (const c of cases) {
    const err = convertChain(c.x) - c.x;
    console.log(`  · ${c.name}: 换算误差=${err.toExponential(3)}`);
  }
  check("1/2 换算误差 < 1/3 换算误差（终点 IEEE 爱 1/2）",
    Math.abs(convertChain(1 / 2) - 1 / 2) < Math.abs(convertChain(1 / 3) - 1 / 3));
  check("1/2 在 IEEE 侧精确（8bit 够）", Math.abs(convertChain(1 / 2) - 1 / 2) < 1e-6);
}

// 4. 多步换算链（模拟实际传输：多次往返）
console.log("\n[4] 多次往返：误差不随换算次数漂移");
{
  // 交替换算 20 次，看误差是否只取决于首次舍入（不累积漂移）
  const x0 = 1.7;
  let v = x0;
  const errs = [];
  for (let i = 0; i < 20; i++) {
    v = convertChain(v);
    errs.push(v - x0);
  }
  const finalErr = errs[errs.length - 1];
  const firstErr = Math.abs(convertChain(x0) - x0);
  console.log(`  · 20 次往返：最终误差=${finalErr.toExponential(3)}，单次舍入量级=${firstErr.toExponential(3)}`);
  check("20 次往返误差不扩散（≤3×单次量级）", Math.abs(finalErr) <= 3 * firstErr + 1e-12, `final=${Math.abs(finalErr).toExponential(3)} single=${firstErr.toExponential(3)}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
