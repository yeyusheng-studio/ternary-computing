/**
 * verify21：真三进制算术引擎验证
 *
 * 关键：引擎全程用三进制规则运算（负进位/乘法表），不碰 JS 算术。
 * 验证方式：三进制结果 → 十进制对照（用 fromBalancedTernary 只做"翻译对照"，运算本身是三进制的）
 */

import { add, subtract, multiply, divide, compare, sign, isZero } from "./dist/core/ternaryArith.js";
import { fromBalancedTernary, toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

// 随机对照测试：三进制运算结果 vs 十进制期望
function decToTer(n) { return toBalancedTernary(n); }
function terToDec(s) { return fromBalancedTernary(s); }

console.log("== 加法（负进位） ==");
{
  const cases = [
    [6, -1],   // 1T0 + T = 1TT (5)
    [5, 4],    // 1TT + 11 = 100 (9)
    [2, 2],    // 1T + 1T = 11 (4) ← 负进位关键用例
    [-2, -2],  // T1 + T1 = T1? -4
    [0, 0],
    [10, -10],
    [100, 50],
    [-100, -50],
  ];
  for (const [x, y] of cases) {
    const r = add(decToTer(x), decToTer(y));
    check(`${x}+${y}=${x+y} → ${r}`, terToDec(r) === x + y, `三进制${r}=${terToDec(r)}`);
  }
}

console.log("\n== 减法（加取反，无补码） ==");
{
  const cases = [[6, 1], [1, 6], [0, 0], [5, -5], [-3, -7], [100, 200]];
  for (const [x, y] of cases) {
    const r = subtract(decToTer(x), decToTer(y));
    check(`${x}-${y}=${x-y} → ${r}`, terToDec(r) === x - y, `三进制${r}=${terToDec(r)}`);
  }
}

console.log("\n== 乘法（乘法表+移位展开） ==");
{
  const cases = [[3, 3], [6, 7], [-4, 5], [-2, -3], [0, 9], [12, 12], [100, 100]];
  for (const [x, y] of cases) {
    const r = multiply(decToTer(x), decToTer(y));
    check(`${x}×${y}=${x*y} → ${r}`, terToDec(r) === x * y, `三进制${r}=${terToDec(r)}`);
  }
}

console.log("\n== 除法（长除法） ==");
{
  const cases = [[9, 3], [10, 3], [-10, 3], [100, 7], [1, 1], [0, 5]];
  for (const [x, y] of cases) {
    const r = divide(decToTer(x), decToTer(y));
    const expected = Math.trunc(x / y);
    check(`${x}/${y}=${expected} → ${r}`, terToDec(r) === expected, `三进制${r}=${terToDec(r)}`);
  }
}

console.log("\n== 比较/符号 ==");
{
  check("compare(10, 5) = 1", compare("101", "1TT") === 1, `101 vs 1TT`);
  check("compare(5, 10) = -1", compare("1TT", "101") === -1);
  check("compare(5, 5) = 0", compare("1TT", "1TT") === 0);
  check("sign(-5) = -1", sign("T1T") === -1);
  check("sign(0) = 0", sign("0") === 0);
  check("isZero(0) = true", isZero("0"));
  check("isZero(T0) = false（T0=-3≠0）", !isZero("T0"));
}

console.log("\n== 引擎纯度检查（不依赖十进制） ==");
{
  // 关键：add 函数内不应包含 fromBalancedTernary/toBalancedTernary 调用
  const src = add.toString();
  check("add 内无十进制转换（纯三进制）", !src.includes("fromBalancedTernary") && !src.includes("toBalancedTernary"));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
