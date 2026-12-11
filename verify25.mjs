/**
 * verify25：TFF 格式定义 + 核心表示
 *
 * 验证：
 * 1. 干净分数：1/3、1/9、1/27 在 TFF 中有限位精确（小数部分全 0）
 * 2. 不干净分数：1/2 在 TFF 中有误差（三进制无限循环，被截断）
 * 3. 符号内嵌：负数尾数首位是 T，无独立符号位
 * 4. 无 bias：指数直接写平衡整数，负数直写（-2=T1、-3=T0）
 * 5. 取反 = 逐位翻转
 * 6. 归一化：|m| ∈ [1,3)（含小数整体）
 * 7. 零：无 ±0，0 唯一
 */

import { fromNumber, toNumber, equals, negate, toString, ZERO } from "./dist/core/tff.js";
import { fromTernaryFixed } from "./dist/core/ternaryFloat.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== TFF 格式定义 + 核心表示 ==");

// 1. 干净分数：1/3 精确
{
  const t = fromNumber(1 / 3, 8);
  console.log(`  · 1/3 = ${toString(t)}  →  ${toNumber(t)}`);
  check("1/3 精确（误差≈0）", Math.abs(toNumber(t) - 1 / 3) < 1e-12, `err=${Math.abs(toNumber(t) - 1 / 3)}`);
  check("1/3 尾数首位是 1（正）", t.mantissa.startsWith("1"));
  check("1/3 指数是 T（=-1，无bias直写）", t.exponent === "T");
  check("1/3 小数部分全 0（干净）", t.mantissa.split(".")[1].replace(/0/g, "") === "", `m=${t.mantissa}`);
}

// 2. 干净分数：1/9 精确
{
  const t = fromNumber(1 / 9, 8);
  console.log(`  · 1/9 = ${toString(t)}  →  ${toNumber(t)}`);
  check("1/9 精确（误差≈0）", Math.abs(toNumber(t) - 1 / 9) < 1e-12);
  check("1/9 指数是 T1（=-2，无bias）", t.exponent === "T1", `exp=${t.exponent}`);
  check("1/9 小数部分全 0（干净）", t.mantissa.split(".")[1].replace(/0/g, "") === "", `m=${t.mantissa}`);
}

// 3. 干净分数：1/27 精确
{
  const t = fromNumber(1 / 27, 8);
  console.log(`  · 1/27 = ${toString(t)}  →  ${toNumber(t)}`);
  check("1/27 精确（误差≈0）", Math.abs(toNumber(t) - 1 / 27) < 1e-12);
  check("1/27 指数是 T0（=-3）", t.exponent === "T0", `exp=${t.exponent}`);
  check("1/27 小数部分全 0（干净）", t.mantissa.split(".")[1].replace(/0/g, "") === "", `m=${t.mantissa}`);
}

// 4. 不干净分数：1/2 有误差
{
  const t = fromNumber(0.5, 8);
  const err = Math.abs(toNumber(t) - 0.5);
  console.log(`  · 0.5 = ${toString(t)}  →  ${toNumber(t)}  err=${err}`);
  check("0.5 有误差（三进制无限循环，被截断）", err > 1e-9, `err=${err}`);
}

// 5. 符号内嵌：负数
{
  const t = fromNumber(-1 / 3, 8);
  console.log(`  · -1/3 = ${toString(t)}  →  ${toNumber(t)}`);
  check("-1/3 尾数首位是 T（符号内嵌）", t.mantissa.startsWith("T"));
  check("-1/3 值正确", Math.abs(toNumber(t) + 1 / 3) < 1e-12);
  check("-1/3 = negate(1/3)", equals(negate(fromNumber(1 / 3)), t));
}

// 6. 大数/小数：指数动态范围
{
  const big = fromNumber(3 ** 10, 4);
  const small = fromNumber(3 ** -10, 8);
  console.log(`  · 3^10 = ${toString(big)}  →  ${toNumber(big)}`);
  console.log(`  · 3^-10 = ${toString(small)}  →  ${toNumber(small)}`);
  check("3^10 指数=10（平衡三进制 101）", big.exponent === "101", `exp=${big.exponent}`);
  check("3^-10 指数=T0T（=-10）", small.exponent === "T0T", `exp=${small.exponent}`);
  check("3^-10 小数部分全 0（干净）", small.mantissa.split(".")[1].replace(/0/g, "") === "", `m=${small.mantissa}`);
}

// 7. 取反 = 逐位翻转
{
  const t = fromNumber(1 / 3, 8);
  const n = negate(t);
  console.log(`  · negate(${toString(t)}) = ${toString(n)}`);
  check("取反后尾数逐位翻转", n.mantissa.split("").map(c => c === "1" ? "T" : c === "T" ? "1" : c).join("") === t.mantissa);
  check("取反后值 = -原值", Math.abs(toNumber(n) + toNumber(t)) < 1e-12);
}

// 8. 归一化：|m| ∈ [1,3)（解析完整尾数，含负小数）
{
  const vals = [0.1, 1.5, 2.9, -0.7, 8.0, -8.0, 1 / 3, -2.5, 27.0, -81.0];
  let ok = true;
  const details = [];
  for (const v of vals) {
    const t = fromNumber(v, 8);
    const mv = Math.abs(fromTernaryFixed(t.mantissa));
    if (!(mv >= 1 && mv < 3)) { ok = false; details.push(`${v}→|m|=${mv}`); }
  }
  check("多种数值尾数均在 [1,3)", ok, details.join(" "));
}

// 9. 零：唯一
{
  check("ZERO 值=0", toNumber(ZERO) === 0);
  check("ZERO 尾数=0.0", ZERO.mantissa === "0.0" && ZERO.exponent === "0");
  const negZero = fromNumber(-0, 8);
  check("-0 也归一化为 0（无 ±0）", toNumber(negZero) === 0 && negZero.mantissa === "0.0");
}

// 10. equals
{
  check("equals(1/3, 1/3)", equals(fromNumber(1 / 3), fromNumber(1 / 3)));
  check("equals(1/3, 2/3)=false", !equals(fromNumber(1 / 3), fromNumber(2 / 3)));
}

// 11. 往返一致性：随机值 round-trip
{
  const vals = [0.001, 0.333, 1.234, 7.777, -3.333, 100.5, 0.0001];
  let ok = true;
  for (const v of vals) {
    const t = fromNumber(v, 12);
    const back = toNumber(t);
    // 误差应在 3^-12 ≈ 2e-6 量级
    const rel = Math.abs(back - v) / Math.max(Math.abs(v), 1e-9);
    if (rel > 1e-5) ok = false;
  }
  check("随机值往返误差可接受（12位小数）", ok);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
