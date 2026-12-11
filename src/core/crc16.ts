/**
 * Crc16 —— 三值数据的 CRC-16/CCITT（多项式 0x1021，初值 0xFFFF）
 *
 * 为什么需要（第 121~122 场）：
 *   原 MediaFS 的文件校验是「前 100 格的值累加」——两个缺陷叠加：
 *     ① 只覆盖开头 100 格，之后的损坏完全检测不到；
 *     ② 线性累加存在抵消盲区（+x 与 −x 同时出现则和不变）。
 *   实测：把 T→1 与 1→T 同时改，旧校验和不变。
 *
 * 本模块对「三值格的 2bit 码字流」做 CRC，与 TDD 块内 CRC 语义一致：
 *   位 1 → 码字 3（11）、0 → 码字 1（01）、T → 码字 2（10）、空 → 0（00）
 */

export const CRC16_POLY = 0x1021;
export const CRC16_INIT = 0xffff;

/** 单步推进一个位 */
function step(crc: number, bit: number): number {
  crc ^= (bit & 1) << 15;
  crc = (crc & 0x8000) ? ((crc << 1) ^ CRC16_POLY) : (crc << 1);
  return crc & 0xffff;
}

/** 三值字符 → 2bit 码字（与 TDD 的 00=空/01=0/10=T/11=1 一致） */
export function tritCharToCode(ch: string): number {
  switch (ch) {
    case "1": return 3;
    case "0": return 1;
    case "T": case "t": return 2;
    default: return 0;
  }
}

/** 单个 9-trit 格的 CRC 推进 */
export function crc16OfCell(crc: number, cell: string | null): number {
  if (cell === null) return crc;
  for (const ch of cell) {
    const code = tritCharToCode(ch);
    crc = step(crc, (code >> 1) & 1);
    crc = step(crc, code & 1);
  }
  return crc;
}

/** 一组三值格 → CRC-16 */
export function crc16OfCells(cells: ArrayLike<string | null>): number {
  let crc = CRC16_INIT;
  for (let i = 0; i < cells.length; i++) crc = crc16OfCell(crc, cells[i]);
  return crc;
}

/** 数值数组（每项视为 9-trit 值）的 CRC */
export function crc16OfValues(values: ArrayLike<number>): number {
  let crc = CRC16_INIT;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] + 9841;                 // 0..19682（9 个三进数字）
    let x = v;
    const digits: number[] = [];
    for (let k = 0; k < 9; k++) { digits.unshift(x % 3); x = Math.floor(x / 3); }
    for (const d of digits) {
      const code = d === 0 ? 2 : d === 1 ? 1 : 3;   // 0→T, 1→0, 2→1
      crc = step(crc, (code >> 1) & 1);
      crc = step(crc, code & 1);
    }
  }
  return crc;
}
/** 字节流 → CRC-16/CCITT（用于打包后的载荷校验） */
export function crc16OfBytes(bytes: Uint8Array): number {
  let crc = CRC16_INIT;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    for (let k = 7; k >= 0; k--) crc = step(crc, (b >> k) & 1);
  }
  return crc;
}
