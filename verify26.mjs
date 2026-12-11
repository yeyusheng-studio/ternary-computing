/**
 * verify26：TFF 算术引擎（纯三进制）
 *
 * 验证：
 * 1. 加法：整数、小数、跨指数、负数
 * 2. 减法：含负数
 * 3. 乘法：正负、分数
 * 4. 除法：整除、分数
 * 5. 干净分数运算：1/3 + 1/3 = 2/3 精确
 * 6. 与 JS 数值交叉验证（误差容限内）
 */

import { fromNumber, toNumber, equals, add, subtract, multiply, divide, toString, ZERO } from "./dist/core/tff.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

function approx(a, b, eps = 1e-6) { return Math.abs(a - b) < eps; }

console.log("== TFF 算术引擎 ==");

// 1. 加法：整数
{
  const a = fromNumber(1);
  const b = fromNumber(2);
  const r = add(a, b);
  console.log(`  · 1+2 = ${toString(r)} → ${toNumber(r)}`);
  check("1+2=3", approx(toNumber(r), 3));
}

// 2. 加法：小数（干净分数 1/3 + 1/3 = 2/3 应精确）
{
  const a = fromNumber(1 / 3);
  const b = fromNumber(1 / 3);
  const r = add(a, b);
  console.log(`  · 1/3+1/3 = ${toString(r)} → ${toNumber(r)}`);
  check("1/3+1/3=2/3 精确", Math.abs(toNumber(r) - 2 / 3) < 1e-12, `err=${Math.abs(toNumber(r) - 2 / 3)}`);
}

// 3. 加法：跨指数（大数 + 小数；用高尾数精度，因 8 位尾数下大数精度受 3^(exp-frac) 限制）
{
  const a = fromNumber(1000, 16);
  const b = fromNumber(0.5, 16);
  const r = add(a, b);
  console.log(`  · 1000+0.5 = ${toString(r)} → ${toNumber(r)}`);
  check("1000+0.5≈1000.5", approx(toNumber(r), 1000.5, 1e-5));
}

// 4. 加法：负数
{
  const a = fromNumber(-3);
  const b = fromNumber(5);
  const r = add(a, b);
  console.log(`  · -3+5 = ${toString(r)} → ${toNumber(r)}`);
  check("-3+5=2", approx(toNumber(r), 2));
}

// 5. 减法
{
  const a = fromNumber(3);
  const b = fromNumber(1);
  const r = subtract(a, b);
  console.log(`  · 3-1 = ${toString(r)} → ${toNumber(r)}`);
  check("3-1=2", approx(toNumber(r), 2));
}

// 6. 减法：负数
{
  const a = fromNumber(1);
  const b = fromNumber(2);
  const r = subtract(a, b);
  console.log(`  · 1-2 = ${toString(r)} → ${toNumber(r)}`);
  check("1-2=-1", approx(toNumber(r), -1));
}

// 7. 乘法：正数
{
  const a = fromNumber(2);
  const b = fromNumber(3);
  const r = multiply(a, b);
  console.log(`  · 2×3 = ${toString(r)} → ${toNumber(r)}`);
  check("2×3=6", approx(toNumber(r), 6));
}

// 8. 乘法：负数
{
  const a = fromNumber(-2);
  const b = fromNumber(3);
  const r = multiply(a, b);
  console.log(`  · -2×3 = ${toString(r)} → ${toNumber(r)}`);
  check("-2×3=-6", approx(toNumber(r), -6));
}

// 9. 乘法：分数（1/3 × 1/3 = 1/9 精确）
{
  const a = fromNumber(1 / 3);
  const b = fromNumber(1 / 3);
  const r = multiply(a, b);
  console.log(`  · (1/3)×(1/3) = ${toString(r)} → ${toNumber(r)}`);
  check("(1/3)×(1/3)=1/9 精确", Math.abs(toNumber(r) - 1 / 9) < 1e-12, `err=${Math.abs(toNumber(r) - 1 / 9)}`);
}

// 10. 除法：整除
{
  const a = fromNumber(6);
  const b = fromNumber(2);
  const r = divide(a, b);
  console.log(`  · 6/2 = ${toString(r)} → ${toNumber(r)}`);
  check("6/2=3", approx(toNumber(r), 3));
}

// 11. 除法：分数（1/3 ÷ 1/3 = 1 精确）
{
  const a = fromNumber(1 / 3);
  const b = fromNumber(1 / 3);
  const r = divide(a, b);
  console.log(`  · (1/3)/(1/3) = ${toString(r)} → ${toNumber(r)}`);
  check("(1/3)/(1/3)=1 精确", Math.abs(toNumber(r) - 1) < 1e-12, `err=${Math.abs(toNumber(r) - 1)}`);
}

// 12. 除法：1/3 ÷ 1/2 = 2/3（近似）
{
  const a = fromNumber(1 / 3);
  const b = fromNumber(0.5);
  const r = divide(a, b);
  console.log(`  · (1/3)/(1/2) = ${toString(r)} → ${toNumber(r)}`);
  check("(1/3)/(1/2)≈0.6666", approx(toNumber(r), 2 / 3, 1e-4));
}

// 13. 运算链：(1/3 + 1/9) × 3 = 4/3
{
  const a = add(fromNumber(1 / 3), fromNumber(1 / 9));
  const r = multiply(a, fromNumber(3));
  console.log(`  · (1/3+1/9)×3 = ${toString(r)} → ${toNumber(r)}`);
  check("(1/3+1/9)×3=4/3", Math.abs(toNumber(r) - 4 / 3) < 1e-6, `err=${Math.abs(toNumber(r) - 4 / 3)}`);
}

// 14. 除零
{
  let threw = false;
  try { divide(fromNumber(1), ZERO); } catch (e) { threw = true; }
  check("除零抛异常", threw);
}

// 15. 减法 = 加法取反
{
  const a = fromNumber(7);
  const b = fromNumber(4);
  const r = subtract(a, b);
  check("7-4=3", approx(toNumber(r), 3));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
