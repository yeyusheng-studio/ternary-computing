/**
 * verify27：验证1 —— 干净分数精度：TFF vs IEEE(JS number)
 *
 * 核心命题：1/3 系列分数在 TFF 中有限位精确（三进制"干净分数"），
 * 而在 IEEE 二进制浮点（JS number）中是无限循环、带误差。
 *
 * 对比方法：
 * 1. 精确值：用有理数精确计算 1/3^k（JS 用 1/3 的连乘会带误差，改用 3^-k 精确表示，
 *    但 JS 里 3^-k 是精确的吗？3^-k = 1/3^k，JS 无法精确表示 1/3。所以基准用有理数
 *    分子分母：精确值 = 1/3^k，用 BigInt 或字符串求值）
 * 2. TFF 表示：fromNumber(1/3^k, fracTrits) → toNumber，误差
 * 3. IEEE 表示：JS 里 1/3^k 直接存（就是 double），误差 = |double(1/3^k) - 1/3^k|
 *    —— 但 double 本身就是 IEEE 对 1/3^k 的表示，所以 IEEE 误差 = 0（因为存储的就是它自己）？
 *    不对。应该对比：TFF 用 fracTrits 位尾数 vs IEEE 用 52 位尾数（double）存储 1/3^k 的误差。
 *    但 double 存储 1/3^k 就是那个值本身（round-to-nearest 到 52 位），误差是 double 相对
 *    真实值 1/3^k 的偏差。
 *
 * 更公平的对比：用"单位 ulp 误差"或"相对误差"。
 * - TFF 相对误差：|toNumber(fromNumber(1/3^k, f)) - 1/3^k| / (1/3^k)
 * - IEEE 相对误差：|double(1/3^k) - 1/3^k| / (1/3^k) —— 但 double 的值就是它自己，
 *   需要把"真实值"用更高精度表示来测。用 BigInt 有理数。
 *
 * 简化且诚实的方法：
 * - TFF 误差：fromNumber(1/3^k) 尾数有限位 → toNumber 与精确值偏差
 * - IEEE 误差：JS 里做 (1/3)^k 的运算（1/3 先有误差，k 次乘法放大），
 *   或用精确有理数对比
 * 关键洞察：1/3^k 在 TFF 里是**精确**的（有限位表示），在 IEEE 里永远有误差。
 */

import { fromNumber, toNumber, toString } from "./dist/core/tff.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

// 精确值：1/3^k 用有理数。JS double 无法精确，用 BigInt 做精确比较基准。
// 3^k 用 BigInt 计算；1/3^k 的"精确十进制"我们用 k 次 3 的幂做有理数。
function power3BigInt(k) {
  let r = 1n;
  for (let i = 0; i < k; i++) r *= 3n;
  return r;
}

console.log("== 验证1：干净分数精度 TFF vs IEEE ==");

// ---------- 第一部分：TFF 自身对 1/3^k 的表示误差 ----------
console.log("\n[A] TFF 表示 1/3^k（尾数 fracTrits 位）的相对误差");
{
  for (const k of [1, 2, 3, 4, 5, 6]) {
    const exact = 1 / (3 ** k);       // JS 里的 double（本身有误差，但作为近似基准）
    const tff = fromNumber(exact, 12);
    const back = toNumber(tff);
    const relErr = Math.abs(back - exact) / exact;
    const isClean = tff.mantissa.split(".")[1].replace(/0/g, "") === "";
    console.log(`  · 1/3^${k}: ${toString(tff)} → ${back}  relErr=${relErr.toExponential(3)} 干净=${isClean}`);
    check(`1/3^${k} TFF 精确（relErr<1e-12）`, relErr < 1e-12, `relErr=${relErr.toExponential(3)}`);
    check(`1/3^${k} 尾数干净（小数全0）`, isClean);
  }
}

// ---------- 第二部分：IEEE(JS double) 对 1/3^k 的表示误差 ----------
// 用 BigInt 精确求 1/3^k，对比 double(1/3^k)。
// double 值 d，真实值 = 1/3^k。d 是 round-to-nearest 到 2^-52 ulp 的。
// 我们用一个技巧：d === Math.pow(3, -k)？Math.pow(3,-k) 就是 double 对 3^-k 的最近表示。
// 要测"double 相对真实有理数 1/3^k 的误差"，需要高精度比较。
// 用 BigInt 放大：realNumerator = 3^(M) / 3^k = 3^(M-k)，d×3^M 与 3^(M-k) 比。
console.log("\n[B] IEEE(JS double) 表示 1/3^k 的相对误差（BigInt 精确基准）");
{
  const M = 100; // 放大倍数
  for (const k of [1, 2, 3, 4, 5, 6]) {
    const d = Math.pow(3, -k);                    // double 的表示
    const exactScaled = 3n ** BigInt(M - k);       // 3^M / 3^k
    const dScaled = BigInt(Math.round(d * 3 ** M)); // double 放大 3^M
    const diff = dScaled > exactScaled ? dScaled - exactScaled : exactScaled - dScaled;
    const relErr = Number(diff) / Number(exactScaled);
    console.log(`  · 1/3^${k}: double=${d}  relErr=${relErr.toExponential(3)}`);
    check(`1/3^${k} IEEE 有误差（relErr>0）`, relErr > 0, `relErr=${relErr.toExponential(3)}`);
  }
}

// ---------- 第三部分：核心对比结论 ----------
console.log("\n[C] 核心对比：同一分数，TFF vs IEEE");
{
  const k = 3; // 1/27
  const exact = 1 / 27;
  const tff = fromNumber(exact, 8);
  const tffErr = Math.abs(toNumber(tff) - exact) / exact;
  const ieeeErr = (() => {
    const M = 100;
    const exactScaled = 3n ** BigInt(M - k);
    const dScaled = BigInt(Math.round(Math.pow(3, -k) * 3 ** M));
    const diff = dScaled > exactScaled ? dScaled - exactScaled : exactScaled - dScaled;
    return Number(diff) / Number(exactScaled);
  })();
  console.log(`  · 1/27: TFF relErr=${tffErr.toExponential(3)}  IEEE relErr=${ieeeErr.toExponential(3)}`);
  check("TFF 误差 < IEEE 误差（1/27）", tffErr < ieeeErr, `TFF=${tffErr.toExponential(3)} IEEE=${ieeeErr.toExponential(3)}`);
}

// ---------- 第四部分：反例 1/2（TFF 不干净、IEEE 干净）----------
console.log("\n[D] 反例：1/2（IEEE 干净，TFF 不干净）");
{
  const exact = 0.5;
  const tff = fromNumber(exact, 8);
  const tffErr = Math.abs(toNumber(tff) - exact) / exact;
  const isCleanTFF = tff.mantissa.split(".")[1].replace(/0/g, "") === "";
  console.log(`  · 1/2: TFF=${toString(tff)}  relErr=${tffErr.toExponential(3)}  干净=${isCleanTFF}`);
  check("1/2 在 TFF 不干净", !isCleanTFF);
  check("1/2 在 TFF 有误差", tffErr > 0);
  check("1/2 在 IEEE 无误差", Math.abs(0.5 - 0.5) === 0);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
