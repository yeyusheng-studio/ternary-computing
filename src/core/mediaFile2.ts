/**
 * MediaFile2 —— 三值码流的紧凑落盘格式 v2（5 trit/字节）
 *
 * v1（现状）：文本格式，一行一个 9-trit 格 —— 约 10 字节/格，体积是信息的 5 倍。
 * v2（本模块）：把格展开成 trit 流，按 5 trit/字节打包（3^5=243<256），
 *   信息效率 99.06%（v1 的 2bit 等价表示是 79.25%）。
 *
 * 实测（真实 AT2 码流 2 万格）：v1 文本 200KB → 2bit 45KB → **v2 36KB（18%）**。
 *
 * 文件布局（小端）：
 *   [0..3]   魔数 "T2MD"
 *   [4]      版本 2
 *   [5..8]   原始 trit 数（uint32）
 *   [9..10]  载荷 CRC-16/CCITT（对打包后的字节）
 *   [11..]   载荷（5 trit/字节）
 *
 * 边界：v2 只用于**纯载荷**（无"空"语义）。需要区分"未写入/写零"的状态区
 * 仍用 TDD 的 2bit/trit 四码字。
 */

import { packTrits5, unpackTrits5 } from "./tritPacking.js";
import { crc16OfBytes } from "./crc16.js";

export const MEDIA2_MAGIC = 0x54324d44;   // "T2MD"（LE 读作 D M 2 T → 字节 44 4d 32 54）
export const MEDIA2_VERSION = 2;
export const MEDIA2_HEADER = 11;

/** 三值字符 → -1/0/1 */
function charToTrit(ch: string): number {
  return ch === "1" ? 1 : ch === "T" || ch === "t" ? -1 : 0;
}

/** 格流（9-trit 字符串）→ trit 数组 */
export function cellsToTrits(cells: string[]): number[] {
  const out: number[] = [];
  for (const cell of cells) for (const ch of cell) out.push(charToTrit(ch));
  return out;
}

/** trit 数组 → 格流（每 9 个一组，按 9-trit 平衡三进制值编码） */
export function tritsToCells(trits: number[], count?: number): string[] {
  const n = count ?? Math.ceil(trits.length / 9);
  const cells: string[] = [];
  for (let c = 0; c < n; c++) {
    let v = 0;
    for (let k = 0; k < 9; k++) {
      const i = c * 9 + k;
      const t = i < trits.length ? trits[i] : 0;
      v = v * 3 + (t < 0 ? 0 : t === 0 ? 1 : 2);
    }
    cells.push((v - 9841).toString());   // 占位，下面统一换成平衡三进制串
  }
  // 用平衡三进制重写（避免依赖外部格式化）
  return cells.map((_, c) => {
    let v = 0;
    for (let k = 0; k < 9; k++) {
      const i = c * 9 + k;
      const t = i < trits.length ? trits[i] : 0;
      v = v * 3 + (t < 0 ? 0 : t === 0 ? 1 : 2);
    }
    return balance9(v);
  });
}

/** 0..19682 → 9 位平衡三进制串（0→T, 1→0, 2→1） */
function balance9(v: number): string {
  let s = "";
  for (let k = 8; k >= 0; k--) {
    const p = 3 ** k;
    const d = Math.floor(v / p);
    v -= d * p;
    s += d === 0 ? "T" : d === 1 ? "0" : "1";
  }
  return s;
}

/** 格流 → v2 字节（含头与 CRC） */
export function encodeMedia2(cells: string[]): Uint8Array {
  const trits = cellsToTrits(cells);
  const payload = packTrits5(trits);
  const out = new Uint8Array(MEDIA2_HEADER + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MEDIA2_MAGIC, true);
  out[4] = MEDIA2_VERSION;
  dv.setUint32(5, trits.length, true);
  dv.setUint16(9, crc16OfBytes(payload), true);
  out.set(payload, MEDIA2_HEADER);
  return out;
}

/** v2 字节 → 格流（校验魔数/版本/CRC） */
export function decodeMedia2(bytes: Uint8Array): string[] {
  if (bytes.length < MEDIA2_HEADER) throw new Error("MediaFile2: 文件过短");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MEDIA2_MAGIC) throw new Error("MediaFile2: 魔数不符");
  if (bytes[4] !== MEDIA2_VERSION) throw new Error(`MediaFile2: 版本不支持 ${bytes[4]}`);
  const tritCount = dv.getUint32(5, true);
  const crcStored = dv.getUint16(9, true);
  const payload = bytes.subarray(MEDIA2_HEADER);
  if (crc16OfBytes(payload) !== crcStored) throw new Error("MediaFile2: 载荷 CRC 校验失败");
  const trits = unpackTrits5(payload, tritCount);
  return tritsToCells(trits, Math.ceil(tritCount / 9));
}

/** 是否为 v2 字节流（探测魔数） */
export function isMedia2(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return dv.getUint32(0, true) === MEDIA2_MAGIC && bytes[4] === MEDIA2_VERSION;
}

/** 体积对比（给文档/面板用） */
export function sizeReport(cells: string[], bytes: Uint8Array): {
  trits: number; textBytes: number; twoBitBytes: number; v2Bytes: number; savingVsText: number;
} {
  const trits = cells.length * 9;
  const textBytes = cells.reduce((s, c) => s + c.length + 1, 0);
  const twoBitBytes = Math.ceil(trits * 2 / 8);
  return {
    trits,
    textBytes,
    twoBitBytes,
    v2Bytes: bytes.length,
    savingVsText: 1 - bytes.length / textBytes,
  };
}