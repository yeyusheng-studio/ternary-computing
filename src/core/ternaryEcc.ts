/**
 * ternaryEcc —— GF(3) 擦除纠错码（第一版：[4,2] 三进制 Hamming）
 *
 * 码字 4 trits = 2 数据 + 2 校验；校验矩阵取 PG(1,3) 的 4 个射影点：
 *
 *   H = [1 0 1 1]
 *       [0 1 1 2]
 *
 * 任意两列线性无关 → 任意 ≤2 个擦除可唯一恢复。
 * 三进制优势：2 个校验 trit 有 3²=9 个 syndrome，
 * 足以覆盖 4 个位置里任意 2 个擦除（6 种）+ 无擦除（1 种）。
 * 二进制 [4,2] 只有 4 个 syndrome，做不到。
 *
 * 值域：0/1/2（GF(3)）；T 映射为 2。
 */

export type Gf3 = 0 | 1 | 2;

export function tddToGf3(ch: string): Gf3 {
  if (ch === "T") return 2;
  if (ch === "0") return 0;
  if (ch === "1") return 1;
  throw new Error(`不是三态字符: ${ch}`);
}
export function gf3ToTdd(v: Gf3): string {
  return v === 2 ? "T" : v === 0 ? "0" : "1";
}

/** 2 数据 trit → 4 码字 trit（系统码：d0 d1 p0 p1） */
export function encodeTernary42(d0: Gf3, d1: Gf3): Gf3[] {
  const p0 = ((d0 + d1) % 3) as Gf3;
  const p1 = ((d0 - d1 + 3) % 3) as Gf3;
  return [d0, d1, p0, p1];
}

const H = [
  [1, 0, 1, 1],
  [0, 1, 1, 2],
];

/**
 * 擦除解码：code 中 null 表示该位置擦除。
 * 返回完整 4 码字；不可恢复返回 null。
 * 不做错误纠正（非擦除的错值会表现为 syndrome 非零 → null）。
 */
export function decodeTernary42(code: (Gf3 | null)[]): Gf3[] | null {
  if (code.length !== 4) throw new Error("码字长度必须为 4");
  const erasures: number[] = [];
  for (let i = 0; i < 4; i++) if (code[i] === null) erasures.push(i);
  if (erasures.length > 2) return null;

  const out = code.slice() as (Gf3 | null)[];

  if (erasures.length === 0) {
    for (let r = 0; r < 2; r++) {
      let s = 0;
      for (let i = 0; i < 4; i++) s += H[r][i] * (out[i] as number);
      if (s % 3 !== 0) return null;
    }
    return out as Gf3[];
  }

  if (erasures.length === 1) {
    const pos = erasures[0];
    for (let r = 0; r < 2; r++) {
      const coef = H[r][pos];
      if (coef === 0) continue;
      let rhs = 0;
      for (let i = 0; i < 4; i++) if (i !== pos) rhs += H[r][i] * (out[i] as number);
      // coef * x + rhs ≡ 0
      const inv = coef === 1 ? 1 : 2; // 2 的逆元是 2
      out[pos] = (((-rhs % 3) + 3) % 3 * inv % 3) as Gf3;
      return out as Gf3[];
    }
    return null;
  }

  // 2 个擦除：任取两行解 2×2；奇异就换行对
  const [a, b] = erasures;
  // H 只有 2 行，直接用 2×2；行列式非零才可解
  const m00 = H[0][a], m01 = H[0][b];
  const m10 = H[1][a], m11 = H[1][b];
  const det = ((m00 * m11 - m01 * m10) % 3 + 3) % 3;
  if (det === 0) return null;

  const r0 = (() => { let s = 0; for (let i = 0; i < 4; i++) if (i !== a && i !== b) s += H[0][i] * (out[i] as number); return ((-s % 3) + 3) % 3; })();
  const r1 = (() => { let s = 0; for (let i = 0; i < 4; i++) if (i !== a && i !== b) s += H[1][i] * (out[i] as number); return ((-s % 3) + 3) % 3; })();

  // 解 [m00 m01; m10 m11] [x; y] = [r0; r1]
  const detInv = det === 1 ? 1 : 2;
  const x = ((m11 * r0 - m01 * r1) * detInv % 3 + 3) % 3;
  const y = ((-m10 * r0 + m00 * r1) * detInv % 3 + 3) % 3;
  out[a] = x as Gf3;
  out[b] = y as Gf3;
  return out as Gf3[];
}

/** 便捷：字符串码字（T/0/1，?=擦除） */
export function encodeTernary42Str(s: string): string {
  if (!/^[T01]{2}$/.test(s)) throw new Error("需要 2 个三态字符");
  return encodeTernary42(tddToGf3(s[0]), tddToGf3(s[1])).map(gf3ToTdd).join("");
}
export function decodeTernary42Str(s: string): string | null {
  if (!/^[T01?]{4}$/.test(s)) throw new Error("需要 4 个三态字符（?=擦除）");
  const code = [...s].map(ch => (ch === "?" ? null : tddToGf3(ch)));
  const r = decodeTernary42(code);
  return r ? r.map(gf3ToTdd).join("") : null;
}