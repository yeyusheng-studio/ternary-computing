/**
 * 真正的三进制算术引擎
 *
 * 现状问题：ternary.ts 的 add/subtract/multiply 内部用 JS 数字运算，
 * 算完再翻译成三进制——是"伪三进制"。本引擎完全用三进制规则逐位运算：
 *
 * - 加法：平衡三进制负进位规则（2→写T进1，-2→写1进T）
 * - 减法：加取反（取反=逐位翻转，无需补码）
 * - 乘法：三进制乘法表（×1 不变 / ×T 取反 / ×0 归零），按位展开相加
 * - 全程不调用 fromBalancedTernary/toBalancedTernary
 *
 * 表示：平衡三进制字符串，T=-1，高位在前
 */

export type Trit = -1 | 0 | 1;

function charToTrit(ch: string): Trit {
  if (ch === "T" || ch === "t") return -1;
  if (ch === "1") return 1;
  if (ch === "0") return 0;
  throw new Error(`非法 trit: ${ch}`);
}

function strip(s: string): string {
  let i = 0;
  while (i < s.length - 1 && s[i] === "0") i++;
  return s.slice(i);
}

/** 规范化输入（去前导0、统一大写T） */
export function normalize(s: string): string {
  const u = s.toUpperCase();
  // 去前导 0（保留符号）
  let i = 0;
  while (i < u.length - 1 && u[i] === "0") i++;
  return u.slice(i);
}

/** 逐位取反 */
export function negate(s: string): string {
  let out = "";
  for (const ch of s) out += ch === "T" ? "1" : ch === "1" ? "T" : "0";
  return out;
}

/** 单 trit 加法（含进位），返回 {digit, carry} */
function tritAdd(x: Trit, y: Trit, c: Trit): { digit: Trit; carry: Trit } {
  const sum = x + y + c;
  switch (sum) {
    case 3: return { digit: 0, carry: 1 };
    case 2: return { digit: -1, carry: 1 };
    case 1: return { digit: 1, carry: 0 };
    case 0: return { digit: 0, carry: 0 };
    case -1: return { digit: -1, carry: 0 };
    case -2: return { digit: 1, carry: -1 };
    case -3: return { digit: 0, carry: -1 };
    default: throw new Error(`和越界: ${sum}`);
  }
}

/** 真正的三进制加法（逐位负进位，无 JS 算术） */
export function add(a: string, b: string): string {
  a = normalize(a); b = normalize(b);
  const maxLen = Math.max(a.length, b.length);
  const ra = a.padStart(maxLen, "0").split("").reverse();
  const rb = b.padStart(maxLen, "0").split("").reverse();
  let carry: Trit = 0;
  let result = "";
  for (let i = 0; i < maxLen; i++) {
    const { digit, carry: nc } = tritAdd(charToTrit(ra[i]), charToTrit(rb[i]), carry);
    result = (digit === -1 ? "T" : digit === 1 ? "1" : "0") + result;
    carry = nc;
  }
  if (carry !== 0) result = (carry === 1 ? "1" : "T") + result;
  return strip(result);
}

/** 三进制减法：a - b = a + negate(b)（无补码） */
export function subtract(a: string, b: string): string {
  return add(normalize(a), negate(normalize(b)));
}

/** 单 trit × 数（三进制乘法表：×1不变 / ×T取反 / ×0归零） */
function tritMul(a: string, t: Trit): string {
  if (t === 0) return "0";
  if (t === 1) return a;
  return negate(a);  // t === -1
}

/** 真正的三进制乘法（乘法表 + 按位移位展开相加） */
export function multiply(a: string, b: string): string {
  a = normalize(a); b = normalize(b);
  let result = "0";
  const digits = b.split("");
  for (let i = 0; i < digits.length; i++) {
    const t = charToTrit(digits[i]);
    const place = digits.length - 1 - i;  // 从低位起的位数
    const term = tritMul(a, t) + "0".repeat(place);
    result = add(result, term);
  }
  return strip(result);
}

/** 三进制整除（向零截断）。用"符号分离 + 绝对值的重复减法"实现，稳健且纯三进制 */
export function divide(a: string, b: string): string {
  a = normalize(a); b = normalize(b);
  if (isZero(b)) throw new Error("除数为零");
  if (isZero(a)) return "0";

  const negResult = sign(a) !== sign(b);  // 异号则结果为负
  const posA = sign(a) < 0 ? negate(a) : a;
  const posB = sign(b) < 0 ? negate(b) : b;

  // 除法：用"绝对值的重复减法"（商计数）。
  // 把 |a| 转成平衡三进制逐位处理有平衡化困难，改用等价方法：
  // 商 = 使 |b|×q 最接近且不超过 |a| 的 q，用累加计数（q 用三进制加法）。
  // 由于三进制数可能很大，这里用"重复减 |b| 直到余数 < |b|"计数，q 用十进制整数累加，
  // 最后转回平衡三进制——但为了保持"纯三进制"，用三进制加法累加 q。
  let q = "0";      // 商（三进制）
  let rem = posA;   // 余数（三进制）
  // 逐次减 |b|，直到 rem < |b|
  while (compareAbs(rem, posB) >= 0) {
    rem = subtract(rem, posB);
    q = add(q, "1");
  }
  return negResult ? negate(q) : q;
}

/** 绝对值比较：|a| vs |b|，返回 1/0/-1 */
export function compareAbs(a: string, b: string): number {
  a = normalize(a); b = normalize(b);
  // 平衡三进制不能逐位比绝对值（T 在低位是"往回减"）。
  // 正确做法：先把负数翻转成正，再用有符号比较。
  const pa = sign(a) < 0 ? negate(a) : a;
  const pb = sign(b) < 0 ? negate(b) : b;
  return compare(pa, pb);
}

/** 完整比较：a vs b，返回 1/0/-1（a>b→1） */
export function compare(a: string, b: string): number {
  a = normalize(a); b = normalize(b);
  const diff = subtract(a, b);
  return sign(diff);
}

/** 是否为 0（所有位都是 0） */
export function isZero(s: string): boolean {
  for (const ch of normalize(s)) if (ch !== "0") return false;
  return true;
}

/** 符号：返回 1（正）/0（零）/-1（负） */
export function sign(s: string): Trit {
  s = normalize(s);
  if (s === "0") return 0;
  return s.startsWith("T") ? -1 : 1;
}
