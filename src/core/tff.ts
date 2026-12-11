/**
 * TFF —— Ternary Float Format（平衡三进制浮点）
 *
 * 定位：为未来三态硬件准备的原生浮点数制（"给不存在的机器先造好数学语言"）。
 * 不模仿 IEEE 754：平衡三进制天生有符号，不需要符号位，不需要 bias。
 *
 * 格式：值 = mantissa × 3^exponent
 * - mantissa：规格化平衡三进制定点串（|m| ∈ [1,3)），首位 trit 携带符号：
 *   首位 "1" = 正，首位 "T" = 负（符号内嵌，无独立符号位）
 * - exponent：平衡三进制整数串（无 bias，负数直写，如 "T" = -1）
 *
 * 核心优势：
 * - 1/3、1/9、1/27 系列分数有限位精确（三进制"干净分数"）
 * - 取反 = 尾数逐位翻转（T↔1），误差绕 0 对称、不漂移
 * - 无 ±0（0 唯一）
 *
 * 设计原则：
 * - 转换层（十进制 ⟷ TFF）允许用 JS 数值（这是"编译器前端"：翻译，不是运算）
 * - 真正的 TFF 算术（step1+）复用 ternaryArith 纯三进制引擎
 */

export interface TFF {
  mantissa: string;  // 规格化平衡三进制定点串，如 "1.00000000" / "T.1T0"
  exponent: string;  // 平衡三进制整数串（无 bias）
}

import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";
import { toTernaryFixed, fromTernaryFixed } from "./ternaryFloat.js";
import {
  add as tAdd,
  subtract as tSub,
  multiply as tMul,
  divide as tDiv,
  normalize as tNormalize,
  compare,
  compareAbs,
  isZero as tIsZero,
  sign as tSign,
  negate as tNeg,
} from "./ternaryArith.js";

/** 零 */
export const ZERO: TFF = { mantissa: "0.0", exponent: "0" };

/** 对定点串逐位取反（T↔1，0 和 . 不变）——负数无需补码 */
function negateFixed(s: string): string {
  let out = "";
  for (const ch of s) {
    if (ch === "T" || ch === "t") out += "1";
    else if (ch === "1") out += "T";
    else if (ch === "0" || ch === ".") out += ch;
    else throw new Error(`非法字符: ${ch}`);
  }
  return out;
}

/** 定点串的小数位数 */
function fracDigitsOf(mantissa: string): number {
  const idx = mantissa.indexOf(".");
  return idx === -1 ? 0 : mantissa.length - idx - 1;
}

/** 规格化：确保尾数 |m| ∈ [1,3)、首位非零、符号内嵌、指数无前导零 */
export function normalize(tff: TFF): TFF {
  let mantissa = tff.mantissa.toUpperCase();
  let exponent = tff.exponent.toUpperCase();

  // "-" 前缀 → 逐位取反，符号内嵌进尾数首位（T 开头）
  if (mantissa.startsWith("-")) {
    mantissa = negateFixed(mantissa.slice(1));
  }
  const fracDigits = fracDigitsOf(mantissa);

  // 指数调整：保证 |m| ∈ [1, 3)
  let val = fromTernaryFixed(mantissa);
  while (val !== 0 && Math.abs(val) >= 3) {
    val /= 3;
    exponent = tAdd(exponent, "1");
  }
  while (val !== 0 && Math.abs(val) < 1) {
    val *= 3;
    exponent = tAdd(exponent, "T");
  }

  // 重格式化（val 带符号，负值 → 逐位取反得到 T 开头）
  let mant = toTernaryFixed(Math.abs(val), fracDigits);
  if (val < 0) mant = negateFixed(mant);

  return { mantissa: mant, exponent: tNormalize(exponent) };
}

/** 十进制数 → TFF（fracTrits 位尾数小数精度，默认 8） */
export function fromNumber(value: number, fracTrits = 8): TFF {
  if (value === 0) return ZERO;
  if (!Number.isFinite(value)) throw new Error("非有限数字");

  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);

  // 指数 e：3^e <= abs < 3^(e+1)
  let e = Math.floor(Math.log(abs) / Math.log(3));
  while (Math.pow(3, e) > abs) e--;
  while (Math.pow(3, e + 1) <= abs) e++;

  // 尾数 m = abs / 3^e ∈ [1, 3)
  const m = abs / Math.pow(3, e);
  let mant = toTernaryFixed(m, fracTrits);

  // 符号内嵌：负值 → 尾数逐位取反（首位变 T）
  if (sign < 0) mant = negateFixed(mant);

  return normalize({ mantissa: mant, exponent: toBalancedTernary(e) });
}

/** TFF → 十进制数 */
export function toNumber(tff: TFF): number {
  return fromTernaryFixed(tff.mantissa) * Math.pow(3, fromBalancedTernary(tff.exponent));
}

/** 取反（尾数逐位翻转，指数不变） */
export function negate(tff: TFF): TFF {
  return { mantissa: negateFixed(tff.mantissa), exponent: tNormalize(tff.exponent) };
}

/** 值相等（容差内） */
export function equals(a: TFF, b: TFF, eps = 1e-12): boolean {
  return Math.abs(toNumber(a) - toNumber(b)) <= eps;
}

/** 显示 */
export function toString(tff: TFF): string {
  return `${tff.mantissa} × 3^${tff.exponent}`;
}

/* ================================================================
 * TFF 算术引擎（复用 ternaryArith 纯三进制运算）
 *
 * 核心策略：把尾数（定点串）转成"整数 trits + 小数点位置"，
 * 对齐指数后用纯三进制整数运算，最后重新规格化。
 * 整个过程不经过 JS 数值运算。
 * ================================================================ */

/** 解析定点串 → { digits, fracDigits }（去掉小数点，记录小数位数） */
function parseMant(mantissa: string): { digits: string; fracDigits: number } {
  const idx = mantissa.indexOf(".");
  if (idx === -1) return { digits: mantissa, fracDigits: 0 };
  return {
    digits: mantissa.slice(0, idx) + mantissa.slice(idx + 1),
    fracDigits: mantissa.length - idx - 1,
  };
}

/** 由 digits + fracDigits 重新组装定点串（补足小数位） */
function makeMant(digits: string, fracDigits: number): string {
  digits = tNormalize(digits);
  if (digits === "0") return "0.0";
  let intPart: string, fracPart: string;
  if (digits.length > fracDigits) {
    intPart = digits.slice(0, digits.length - fracDigits);
    fracPart = digits.slice(digits.length - fracDigits);
  } else {
    intPart = "0";
    fracPart = digits.padStart(fracDigits, "0");
  }
  if (fracPart === "") fracPart = "0";
  return `${intPart}.${fracPart}`;
}

/** 指数对齐：把两个数对齐到公共指数 eMin，返回公共小数位 */
function alignExp(a: TFF, b: TFF): { ad: string; bd: string; fracDigits: number; exp: string } {
  const ea = fromBalancedTernary(a.exponent);
  const eb = fromBalancedTernary(b.exponent);
  const eMin = Math.min(ea, eb);
  const pa = parseMant(a.mantissa);
  const pb = parseMant(b.mantissa);
  // 补 0 放大尾数（×3^k = 尾部补 k 个 0，小数位不变）
  const ad0 = pa.digits + "0".repeat(Math.max(0, ea - eMin));
  const bd0 = pb.digits + "0".repeat(Math.max(0, eb - eMin));
  // 公共小数位 = max（补 0 不改变小数位）
  const fracDigits = Math.max(pa.fracDigits, pb.fracDigits);
  return {
    ad: ad0 + "0".repeat(fracDigits - pa.fracDigits),
    bd: bd0 + "0".repeat(fracDigits - pb.fracDigits),
    fracDigits,
    exp: toBalancedTernary(eMin),
  };
}

/** 加法：对齐指数 → 整数三进制相加 → 重新规格化 */
export function add(a: TFF, b: TFF): TFF {
  if (a.mantissa === "0.0") return b;
  if (b.mantissa === "0.0") return a;
  const { ad, bd, fracDigits, exp } = alignExp(a, b);
  const sum = tAdd(ad, bd);
  return normalize({
    mantissa: makeMant(sum, fracDigits),
    exponent: exp,
  });
}

/** 减法：a - b = a + (-b) */
export function subtract(a: TFF, b: TFF): TFF {
  return add(a, negate(b));
}

/** 乘法：尾数相乘 + 指数相加 */
export function multiply(a: TFF, b: TFF): TFF {
  if (a.mantissa === "0.0" || b.mantissa === "0.0") return ZERO;
  const pa = parseMant(a.mantissa);
  const pb = parseMant(b.mantissa);
  const prod = tMul(pa.digits, pb.digits);
  const fracDigits = pa.fracDigits + pb.fracDigits;
  const expSum = tAdd(a.exponent, b.exponent);
  return normalize({
    mantissa: makeMant(prod, fracDigits),
    exponent: expSum,
  });
}

/**
 * 平衡三进制长除法（试商法，纯三进制，O(n²)）
 * 每步吞入一位，试商 q∈{-1,0,1} 使余数绝对值最小。
 */
function longDivide(num: string, den: string): string {
  num = tNormalize(num);
  den = tNormalize(den);
  if (tIsZero(num)) return "0";
  const neg = tSign(num) !== tSign(den);
  let aNum = tSign(num) < 0 ? tNeg(num) : num;
  const aDen = tSign(den) < 0 ? tNeg(den) : den;

  let r = "0";
  let q = "";
  for (const ch of aNum) {
    const d = ch === "T" ? -1 : ch === "1" ? 1 : 0;
    // r = r×3 + d
    r = tAdd(tMul(r, "10"), d === 1 ? "1" : d === -1 ? "T" : "0");
    // 试商：q ∈ {-1,0,1}，选 |r - q*den| 最小
    let best = 0;
    let bestAbs: string | null = null;
    for (const c of [-1, 0, 1]) {
      const cand = c === 1 ? aDen : c === -1 ? tNeg(aDen) : "0";
      const rem = tSub(r, cand);
      const a = compareAbs(rem, "0") === 0 ? "0" : tSign(rem) < 0 ? tNeg(rem) : rem;
      if (bestAbs === null || compare(a, bestAbs) < 0) { best = c; bestAbs = a; }
    }
    q += best === 1 ? "1" : best === -1 ? "T" : "0";
    r = tSub(r, best === 1 ? aDen : best === -1 ? tNeg(aDen) : "0");
  }
  q = tNormalize(q);
  return neg ? tNeg(q) : q;
}

/** 除法：尾数相除（长除法 + 额外小数精度）+ 指数相减 */
export function divide(a: TFF, b: TFF, extraFrac = 16): TFF {
  if (b.mantissa === "0.0") throw new Error("除数为零");
  if (a.mantissa === "0.0") return ZERO;
  const pa = parseMant(a.mantissa);
  const pb = parseMant(b.mantissa);
  // 被除数放大：补 extraFrac 位，保证商有精度
  const numerator = pa.digits + "0".repeat(extraFrac);
  const denominator = pb.digits;
  const quotient = longDivide(numerator, denominator);
  const fracDigits = pa.fracDigits - pb.fracDigits + extraFrac;
  const expDiff = tSub(a.exponent, b.exponent);
  return normalize({
    mantissa: makeMant(quotient, fracDigits),
    exponent: expDiff,
  });
}
