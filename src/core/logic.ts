/**
 * 三值逻辑门（平衡三进制）
 *
 * 采用 Kleene 强三值逻辑（K3）：
 * - 真值：T(-1)=假 / 0=未知 / 1=真
 * - AND: min，OR: max（数值序 T<0<1）
 * - NOT: 逐位翻转
 *
 * （机构信息已移除）专利要点：三值逻辑共有 27 种单变量函数，本文件提供全部 27 种，
 * 可用于验证"三进制逻辑门只需少数基础门即可组合任意函数"。
 */

export type Trit = -1 | 0 | 1;

/** NOT：逐位取反 */
export function tNot(a: Trit): Trit {
  return -a as Trit;
}

/** AND：取较小值 */
export function tAnd(a: Trit, b: Trit): Trit {
  return Math.min(a, b) as Trit;
}

/** OR：取较大值 */
export function tOr(a: Trit, b: Trit): Trit {
  return Math.max(a, b) as Trit;
}

/** 三值逻辑的 27 种一元函数索引 → 真值表（输入 -1,0,1 对应的输出） */
export const UNARY_FUNCS_27: Array<[string, Trit[]]> = (() => {
  const funcs: Array<[string, Trit[]]> = [];
  const vals: Trit[] = [-1, 0, 1];
  // 每个函数是一个三元组 (f(-1), f(0), f(1))，共 3^3=27 种
  for (const a of vals) {
    for (const b of vals) {
      for (const c of vals) {
        funcs.push([`(${a},${b},${c})`, [a, b, c]]);
      }
    }
  }
  return funcs;
})();

/** 从索引取一元函数 */
export function unaryFunc(index: number): (x: Trit) => Trit {
  const [, table] = UNARY_FUNCS_27[index] ?? UNARY_FUNCS_27[0];
  return (x: Trit) => table[(x + 1) % 3];
}

/**
 * 演示：（机构信息已移除）"27 种单变量函数简化电路"的含义
 * 只需实现少数基础门，就能通过组合实现全部 27 种单变量函数。
 * 这里返回哪些函数可以仅用 NOT/恒等/常量实现（最简集合）。
 */
export function describableByNotAndConst(index: number): boolean {
  const [, table] = UNARY_FUNCS_27[index];
  // 恒等 f(x)=x，以及 NOT，以及常值函数，均可由基础门直接表达
  const isIdentity = table[0] === -1 && table[1] === 0 && table[2] === 1;
  const isNot = table[0] === 1 && table[1] === 0 && table[2] === -1;
  const isConst = table[0] === table[1] && table[1] === table[2];
  return isIdentity || isNot || isConst;
}

/** 真值表渲染（教学用） */
export function truthTable2(fn: (a: Trit, b: Trit) => Trit): Array<[Trit, Trit, Trit]> {
  const out: Array<[Trit, Trit, Trit]> = [];
  for (const a of [-1, 0, 1] as Trit[]) {
    for (const b of [-1, 0, 1] as Trit[]) {
      out.push([a, b, fn(a, b)]);
    }
  }
  return out;
}
