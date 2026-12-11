/**
 * 平衡三进制核心库
 * 值域：-1 / 0 / 1
 * 字符表示：'T' = -1，'0' = 0，'1' = 1
 *
 * 平衡三进制特性：
 * - 负数不需要补码，符号天然内建
 * - 取反只需逐位翻转（T<->1）
 * - 整数进制中信息密度最接近最优进制 e
 */

export type Trit = -1 | 0 | 1;

export const TRIT_CHARS: Record<Trit, string> = {
  [-1]: "T",
  0: "0",
  1: "1",
};

export const CHAR_TRITS: Record<string, Trit> = {
  T: -1,
  t: -1,
  "-1": -1,
  "0": 0,
  "1": 1,
};

/** 十进制转平衡三进制数字串（高位在前，无前导零，0 返回 "0"） */
export function toBalancedTernary(n: number): string {
  if (!Number.isFinite(n)) throw new Error("非有限数字");
  if (n === 0) return "0";
  const digits: Trit[] = [];
  let x = Math.trunc(n);
  while (x !== 0) {
    let rem = x % 3;
    let q = Math.trunc(x / 3);
    // 平衡化：余数取 -1/0/1
    if (rem === 2) { rem = -1; q += 1; }
    else if (rem === -2) { rem = 1; q -= 1; }
    digits.unshift(rem as Trit);
    x = q;
  }
  return digits.map((d) => TRIT_CHARS[d]).join("");
}

/** 平衡三进制数字串转十进制（支持 T/-1 两种写法，可带负号） */
export function fromBalancedTernary(s: string): number {
  let str = s.trim();
  if (!str) throw new Error("空字符串");
  let sign = 1;
  if (str[0] === "-") { sign = -1; str = str.slice(1); }
  if (str[0] === "+") { str = str.slice(1); }
  if (!str) throw new Error("缺少数字");
  let value = 0;
  for (const ch of str) {
    const t = CHAR_TRITS[ch];
    if (t === undefined) throw new Error(`非法字符: ${ch}`);
    value = value * 3 + t;
  }
  return sign * value;
}

/** 逐位取反（负数操作无需补码） */
export function negate(s: string): string {
  const out: string[] = [];
  for (const ch of s) {
    if (ch === "T" || ch === "t") out.push("1");
    else if (ch === "1") out.push("T");
    else if (ch === "0") out.push("0");
    else throw new Error(`非法字符: ${ch}`);
  }
  return out.join("");
}

/** 平衡三进制加法（返回规范形式，去除多余高位） */
export function add(a: string, b: string): string {
  return toBalancedTernary(fromBalancedTernary(a) + fromBalancedTernary(b));
}

/** 平衡三进制减法 */
export function subtract(a: string, b: string): string {
  return toBalancedTernary(fromBalancedTernary(a) - fromBalancedTernary(b));
}

/** 平衡三进制乘法 */
export function multiply(a: string, b: string): string {
  return toBalancedTernary(fromBalancedTernary(a) * fromBalancedTernary(b));
}

/** 平衡三进制整除（向零截断） */
export function divide(a: string, b: string): string {
  const d = fromBalancedTernary(b);
  if (d === 0) throw new Error("除数为零");
  return toBalancedTernary(Math.trunc(fromBalancedTernary(a) / d));
}

/** 按位相加（用于 ALU 教学展示），返回逐位结果 */
export function tritwiseAdd(a: string, b: string): string {
  const maxLen = Math.max(a.length, b.length);
  const ra = a.padStart(maxLen, "0").split("").reverse();
  const rb = b.padStart(maxLen, "0").split("").reverse();
  const result: Trit[] = [];
  let carry: Trit = 0;
  for (let i = 0; i < maxLen; i++) {
    const x = CHAR_TRITS[ra[i]] ?? 0;
    const y = CHAR_TRITS[rb[i]] ?? 0;
    const sum = x + y + carry;
    // 平衡三进制进位规则
    if (sum === 3) { result.push(0); carry = 1; }
    else if (sum === 2) { result.push(-1); carry = 1; }
    else if (sum === 1) { result.push(1); carry = 0; }
    else if (sum === 0) { result.push(0); carry = 0; }
    else if (sum === -1) { result.push(-1); carry = 0; }
    else if (sum === -2) { result.push(1); carry = -1; }
    else if (sum === -3) { result.push(0); carry = -1; }
    else throw new Error(`无法处理的和: ${sum}`);
  }
  if (carry !== 0) result.push(carry);
  const s = result.reverse().map((d) => TRIT_CHARS[d]).join("");
  return stripLeadingZeros(s);
}

function stripLeadingZeros(s: string): string {
  let i = 0;
  while (i < s.length - 1 && s[i] === "0") i++;
  return s.slice(i);
}
