/**
 * TritPacking —— 三值数字的密集字节打包（5 trit / 字节）
 *
 * 依据（第 121 场）：3^5 = 243 < 256 = 2^8，故 **5 个三值数字恰好装入 1 字节**，
 * 信息效率 = 5·log₂3 / 8 ≈ 99.06%（对比 2 bit/trit 的 79.2%，省 20%）。
 *
 * 适用边界：
 *   · **载荷区**（媒体码流、纯数据）—— 不含"空"语义，可用满 243 值
 *   · **状态区**（需要区分"未写入"与"写入零"）—— 必须用 2 bit/trit 四码字，
 *     不能用本模块（会丢掉第四态）
 *
 * 编解码对称、无查找表依赖（用除法/取模，O(1) 每字节）。
 */

/** 三值 → 0/1/2 */
export function tritToDigit(t: number): number {
  return t < 0 ? 0 : t === 0 ? 1 : 2;
}
/** 0/1/2 → 三值 */
export function digitToTrit(d: number): number {
  return d === 0 ? -1 : d === 1 ? 0 : 1;
}

/**
 * 三值数组 → 字节流（每 5 个 trit 一字节，低位在前）。
 * 末组不足 5 个时，按"高位补 1（即零）"处理——解码需知道原始长度。
 */
export function packTrits5(trits: ArrayLike<number>): Uint8Array {
  const n = trits.length;
  const out = new Uint8Array(Math.ceil(n / 5));
  let o = 0;
  for (let i = 0; i < n; i += 5) {
    let v = 0, mul = 1;
    for (let k = 0; k < 5; k++) {
      const d = i + k < n ? tritToDigit(trits[i + k]) : 1;   // 补"零"（digit=1）
      v += d * mul;
      mul *= 3;
    }
    out[o++] = v;                                             // 0..242
  }
  return out;
}

/** 字节流 → 三值数组（取前 count 个） */
export function unpackTrits5(bytes: Uint8Array, count: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < bytes.length && out.length < count; i++) {
    let v = bytes[i];
    for (let k = 0; k < 5 && out.length < count; k++) {
      out.push(digitToTrit(v % 3));
      v = Math.floor(v / 3);
    }
  }
  return out;
}

/** 相对 2 bit/trit 的体积比：1.6 / 2 = 0.8（省 20% 位空间；信息效率 99.06% vs 79.25%） */
export const PACK5_DENSITY_RATIO = (8 / 5) / 2;   // 0.8
/** 每 trit 占用位数 */
export const BITS_PER_TRIT_PACK5 = 8 / 5;               // 1.6
export const BITS_PER_TRIT_2BIT = 2;

/** 信息效率：log2(3)·5 / 8 */
export const PACK5_EFFICIENCY = (Math.log2(3) * 5) / 8; // ≈0.9906
export const PACK2_EFFICIENCY = (Math.log2(3) * 2) / 4; // ≈0.7925
