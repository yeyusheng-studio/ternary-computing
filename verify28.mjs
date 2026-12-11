/**
 * verify28：验证2 —— 舍入误差对称性
 *
 * 核心命题：平衡三进制"取反=逐位翻转(T↔1)" ⇒ TFF 的舍入误差绕 0 对称。
 * 即：对任意运算 f，error(f(x)) ≈ -error(f(-x))，误差分布不系统漂移。
 *
 * 检验1（对称性）：随机运算链 chain(x,y,z,w)，对比 chain(-x,-y,-z,-w)，
 *   验证两者误差互为相反数（误差绕 0 镜像）。
 * 检验2（不漂移）：大量随机运算，统计误差均值 ≈ 0、正负比例 ≈ 50/50。
 * 检验3（对照）：IEEE(JS double) 同批数据，看对称性如何（float32 截断版）。
 */

import { fromNumber, toNumber, add, subtract, multiply, divide } from "./dist/core/tff.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

/** 运算链：((a+b)×c)/d */
function chainTFF(a, b, c, d) {
  const s = add(a, b);
  const p = multiply(s, c);
  return divide(p, d);
}
function chainJS(a, b, c, d) {
  return ((a + b) * c) / d;
}

const PREC = 12; // TFF 尾数精度
let rngState = 12345;
function rand() {
  rngState = (rngState * 1103515245 + 12345) & 0x7fffffff;
  return (rngState % 1000) / 100; // [0,10)
}
function randSigned() {
  const v = rand() - 5;
  return v === 0 ? 0.37 : v;
}

console.log("== 验证2：舍入误差对称性 ==");

// ---------- 检验1：误差绕0对称 ----------
console.log("\n[1] 对称性：chain(-x) 的误差应 ≈ -chain(x) 的误差");
{
  let maxPairViolation = 0;
  let pairs = 0;
  for (let i = 0; i < 200; i++) {
    const x = randSigned(), y = randSigned(), z = randSigned(), w = randSigned();
    const tff = chainTFF(fromNumber(x, PREC), fromNumber(y, PREC), fromNumber(z, PREC), fromNumber(w, PREC));
    const js = chainJS(x, y, z, w);
    const err = toNumber(tff) - js;

    const tffN = chainTFF(fromNumber(-x, PREC), fromNumber(-y, PREC), fromNumber(-z, PREC), fromNumber(-w, PREC));
    const jsN = chainJS(-x, -y, -z, -w);
    const errN = toNumber(tffN) - jsN;

    // 若 TFF 误差对称：errN ≈ -err（因为 -f(x) 的表示误差与 f(-x) 的误差镜像）
    const pairSum = Math.abs(errN + err);
    const scale = Math.max(Math.abs(err), Math.abs(errN), 1e-12);
    maxPairViolation = Math.max(maxPairViolation, pairSum / scale);
    pairs++;
  }
  console.log(`  · 200 对随机取反运算，最大 |err(-x)+err(x)|/scale = ${maxPairViolation.toExponential(3)}`);
  check("误差绕0对称（err(-x)≈-err(x)，残差<1e-6）", maxPairViolation < 1e-6, `max=${maxPairViolation.toExponential(3)}`);
}

// ---------- 检验2：不漂移（误差均值≈0） ----------
console.log("\n[2] 不漂移：大量随机运算的误差分布");
{
  const errs = [];
  for (let i = 0; i < 500; i++) {
    const x = randSigned(), y = randSigned(), z = randSigned(), w = randSigned();
    const tff = chainTFF(fromNumber(x, PREC), fromNumber(y, PREC), fromNumber(z, PREC), fromNumber(w, PREC));
    const js = chainJS(x, y, z, w);
    errs.push(toNumber(tff) - js);
  }
  const mean = errs.reduce((s, e) => s + e, 0) / errs.length;
  const pos = errs.filter(e => e > 0).length;
  const neg = errs.filter(e => e < 0).length;
  const absMax = Math.max(...errs.map(e => Math.abs(e)));
  console.log(`  · 500 次运算：误差均值=${mean.toExponential(3)}  正=${pos} 负=${neg}  最大|err|=${absMax.toExponential(3)}`);
  check("误差均值≈0（不漂移）", Math.abs(mean) / (absMax + 1e-12) < 0.05, `mean/|max|=${(Math.abs(mean) / (absMax + 1e-12)).toExponential(3)}`);
  check("正负比例≈50/50", pos > 150 && neg > 150, `正=${pos} 负=${neg}`);
}

// ---------- 检验3：对照 IEEE float32 ----------
console.log("\n[3] 对照：IEEE(float32) 同批运算的误差对称性");
{
  // 用 Math.fround 模拟 float32 的每一步舍入
  function chainF32(a, b, c, d) {
    let s = Math.fround(a + b);
    let p = Math.fround(s * c);
    return Math.fround(p / d);
  }
  let sumErr = 0, n = 0;
  let pos = 0, neg = 0;
  for (let i = 0; i < 500; i++) {
    const x = randSigned(), y = randSigned(), z = randSigned(), w = randSigned();
    const f32 = chainF32(x, y, z, w);
    const js = chainJS(x, y, z, w);
    const err = f32 - js;
    sumErr += err;
    if (err > 0) pos++; else if (err < 0) neg++;
    n++;
  }
  const mean = sumErr / n;
  console.log(`  · 500 次 float32：误差均值=${mean.toExponential(3)}  正=${pos} 负=${neg}`);
  check("float32 误差均值量级（仅对照展示，不设断言）", true, `mean=${mean.toExponential(3)}`);
}

// ---------- 检验4：取反对称的干净分数特例 ----------
console.log("\n[4] 干净分数特例：±(1/3+1/9) 运算误差精确镜像");
{
  const a = fromNumber(1 / 3, PREC), b = fromNumber(1 / 9, PREC);
  const sum = add(a, b);
  const negSum = add(fromNumber(-1 / 3, PREC), fromNumber(-1 / 9, PREC));
  const sumErr = toNumber(sum) - (1 / 3 + 1 / 9);
  const negSumErr = toNumber(negSum) - (-1 / 3 - 1 / 9);
  console.log(`  · err(+4/9)=${sumErr.toExponential(3)}  err(-4/9)=${negSumErr.toExponential(3)}`);
  check("±4/9 误差镜像（互为相反数）", Math.abs(sumErr + negSumErr) < 1e-12, `和=${(sumErr + negSumErr).toExponential(3)}`);
  check("4/9 精确（干净分数）", Math.abs(sumErr) < 1e-12, `err=${sumErr.toExponential(3)}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
