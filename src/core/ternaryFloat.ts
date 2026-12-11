/**
 * 平衡三进制小数/定点表示
 *
 * 补全三进制的数学工具：除了整数，还支持小数（3 的负幂次）。
 *
 * 定点格式：符号 trits（整数部分）+ 小数 trits
 *   十进制 0.3333... = 平衡三进制 0.1（因为 1/3 = 1×3⁻¹）
 *   十进制 0.5      = 平衡三进制 0.1111...（无限循环！1/2 在三进制不干净）
 *
 * 意义：
 * - 十进制里干净的 1/2、1/5，在三进制是循环小数
 * - 三进制里干净的 1/3、1/9，在十进制是循环小数
 * - 这印证"每种进制有自己的干净分数集合"（2×5 因数 vs 3 因数）
 */

export type Trit = -1 | 0 | 1;

const TRIT: Record<Trit, string> = { [-1]: "T", 0: "0", 1: "1" };

/** 十进制浮点 → 平衡三进制定点字符串（fracDigits 位小数） */
export function toTernaryFixed(value: number, fracDigits = 8): string {
  if (!Number.isFinite(value)) throw new Error("非有限数字");

  // 定点化：value × 3^fracDigits 取最近整数，转为平衡三进制整数，再插小数点
  const scale = 3 ** fracDigits;
  const fixed = Math.round(value * scale);
  const neg = fixed < 0;
  let x = Math.abs(fixed);

  // 平衡三进制整数转换
  const digits: Trit[] = [];
  if (x === 0) digits.push(0);
  while (x > 0) {
    let rem = x % 3;
    let q = Math.trunc(x / 3);
    if (rem === 2) { rem = -1; q += 1; }
    digits.unshift(rem as Trit);
    x = q;
  }

  // 插入小数点：从右往左第 fracDigits 位
  const total = digits.length;
  const intLen = Math.max(0, total - fracDigits);
  const intDigits = intLen > 0 ? digits.slice(0, intLen) : [0 as Trit];
  const fracDigitsArr = intLen > 0
    ? digits.slice(intLen)
    : digits.concat(new Array(fracDigits - total).fill(0 as Trit));

  const intStr = intDigits.map((d) => TRIT[d]).join("");
  const fracStr = fracDigitsArr.map((d) => TRIT[d]).join("");
  return (neg ? "-" : "") + intStr + "." + fracStr;
}

/** 平衡三进制定点字符串 → 十进制 */
export function fromTernaryFixed(s: string): number {
  let str = s.trim();
  if (!str) throw new Error("空字符串");
  let sign = 1;
  if (str[0] === "-") { sign = -1; str = str.slice(1); }
  if (str[0] === "+") str = str.slice(1);
  const [intPart, fracPart] = str.split(".");
  let value = 0;
  for (const ch of intPart ?? "") {
    const t = ch === "T" || ch === "t" ? -1 : ch === "1" ? 1 : ch === "0" ? 0 : NaN;
    if (isNaN(t)) throw new Error(`非法字符: ${ch}`);
    value = value * 3 + t;
  }
  let fracMul = 1 / 3;
  for (const ch of fracPart ?? "") {
    const t = ch === "T" || ch === "t" ? -1 : ch === "1" ? 1 : ch === "0" ? 0 : NaN;
    if (isNaN(t)) throw new Error(`非法字符: ${ch}`);
    value += t * fracMul;
    fracMul /= 3;
  }
  return sign * value;
}

/** 干净分数检测：1/n 在指定进制下是否为有限小数（前 maxDigits 位后无循环残留） */
export function isCleanFraction(n: number, base: number, maxDigits = 20): boolean {
  // 判断依据：1/n 在 base 进制下有限 ⇔ n 的所有质因数都在 base 的质因数集合里
  const baseFactors = new Set<number>();
  let b = base;
  for (let p = 2; p * p <= b; p++) {
    while (b % p === 0) { baseFactors.add(p); b /= p; }
  }
  if (b > 1) baseFactors.add(b);
  let m = n;
  for (const p of baseFactors) {
    while (m % p === 0) m /= p;
  }
  return m === 1;
}
