/**
 * TDD —— Ternary Disk Device v0：三态盘块协议
 *
 * 定线（讨论第 97 场）：**协议承载语义，介质只需二态**。
 * 物理层 = 任意二态字节序列（内存 / 文件镜像 / 机械盘扇区 / FPGA SDRAM）；
 * 协议层 = 每 trit 2 bit 四码字：
 *
 *     00 = 空（未写）   01 = 0（写入的零）
 *     10 = T            11 = 1
 *
 * "0值≠空格"由此成为协议的免费赠品——TESTE、0 隔离带、区域自主全部在
 * 编码层成立，介质只知道老老实实存二态位。
 *
 * 块：1024 trit = 2048 bit = 256 字节物理（4 trit/字节）。
 * 盘面平等：v0 无盘头——识别与分区是外部协议的事，盘上一切靠数据+空隔离带
 * 自然划界（存储自主论）。
 *
 * 行为对拍：read/write/clear/teste 与 TernaryMem 逐语义一致（verify193 E 部分）。
 */

const CODE_EMPTY = 0;
const CODE_ZERO = 1;
const CODE_T = 2;
const CODE_ONE = 3;

/** 值字符串 → 码字（null/空串 = 空） */
function toCode(v: string | null): number {
  if (v === null || v === "") return CODE_EMPTY;
  switch (v.trim().toUpperCase()) {
    case "0": return CODE_ZERO;
    case "T": return CODE_T;
    case "1": return CODE_ONE;
    default: throw new Error(`TDD 只接受单 trit 值（"1"/"0"/"T"/null），收到 "${v}"`);
  }
}
/** 码字 → 值字符串 */
function fromCode(c: number): string | null {
  switch (c & 3) {
    case CODE_ZERO: return "0";
    case CODE_T: return "T";
    case CODE_ONE: return "1";
    default: return null;
  }
}

import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

export const TRITS_PER_BLOCK = 1024;   // 2048 bit = 256 字节物理
const BYTES_PER_BLOCK = TRITS_PER_BLOCK * 2 / 8;

export interface TddStats {
  written: number;         // 非空格数（含 0 值格）
  empty: number;           // 空格数
  utilization: number;     // written / total
  zeroCells: number;       // "写入 0"的格数——空格与 0 值格的区分统计
}

/** 块内 CRC 布局（第 121 场）：1008 值载荷 + 16 值 CRC 区（1024 = 16×63 + 16） */
export const CRC_PAYLOAD_TRITS = 1008;
export const CRC_FIELD_TRITS = 16;

export class TernaryDiskDevice {
  private bytes: Uint8Array;
  readonly blocks: number;
  readonly tritsPerBlock = TRITS_PER_BLOCK;
  /** 总 trit 容量 */
  readonly totalTrits: number;
  /** 是否启用块内 CRC（默认关：兼容旧镜像） */
  readonly crcEnabled: boolean;
  /** 每块可用载荷 trit 数（启用 CRC 时为 1008，否则 1024） */
  readonly payloadTrits: number;

  constructor(blocks: number, opts: { crc?: boolean } = {}) {
    this.blocks = blocks;
    this.totalTrits = blocks * TRITS_PER_BLOCK;
    this.bytes = new Uint8Array(blocks * BYTES_PER_BLOCK);
    this.crcEnabled = opts.crc ?? false;
    this.payloadTrits = this.crcEnabled ? CRC_PAYLOAD_TRITS : TRITS_PER_BLOCK;
  }

  /** 该索引是否落在 CRC 区（启用 CRC 时每块末 16 值） */
  isCrcField(i: number): boolean {
    if (!this.crcEnabled) return false;
    const off = i % TRITS_PER_BLOCK;
    return off >= CRC_PAYLOAD_TRITS;
  }

  /* ---------- 物理位操作（LSB 在前，每 trit 占 2 bit） ---------- */

  private codeAt(i: number): number {
    const bit = i * 2;
    return (this.bytes[bit >>> 3] >>> (bit & 7)) & 3;
  }
  private setCodeAt(i: number, code: number): void {
    const bit = i * 2;
    const bi = bit >>> 3;
    const sh = bit & 7;
    this.bytes[bi] = (this.bytes[bi] & ~(3 << sh)) | ((code & 3) << sh);
  }

  /* ---------- trit 级语义（与 TernaryMem 对齐） ---------- */

  /** 读一格：null=空，否则 "1"/"0"/"T" */
  read(i: number): string | null {
    this.bounds(i);
    return fromCode(this.codeAt(i));
  }
  /** 写一格："1"/"0"/"T"；null = 清除回空（"释放=归空"语义） */
  write(i: number, v: string | null): void {
    this.bounds(i);
    if (this.isCrcField(i)) throw new Error(`TDD: 索引 ${i} 落在块 CRC 区，请用 sealBlock 维护`);
    this.setCodeAt(i, toCode(v));
  }
  /** 清除一格：回到未写（EMPTY） */
  clear(i: number): void {
    this.bounds(i);
    if (this.isCrcField(i)) throw new Error(`TDD: 索引 ${i} 落在块 CRC 区，请用 sealBlock 维护`);
    this.setCodeAt(i, CODE_EMPTY);
  }
  /** 存在性检测：true = 空（未写）；写 0 ≠ 空 */
  teste(i: number): boolean {
    this.bounds(i);
    return this.codeAt(i) === CODE_EMPTY;
  }

  private bounds(i: number): void {
    if (!Number.isInteger(i) || i < 0 || i >= this.totalTrits)
      throw new Error(`TDD 索引越界: ${i}（容量 ${this.totalTrits} trit）`);
  }

  /* ---------- 块级 ---------- */

  /** 读整块（1024 个值） */
  readBlock(b: number): (string | null)[] {
    this.boundsBlock(b);
    const out: (string | null)[] = new Array(TRITS_PER_BLOCK);
    const base = b * TRITS_PER_BLOCK;
    for (let k = 0; k < TRITS_PER_BLOCK; k++) out[k] = this.read(base + k);
    return out;
  }
  /** 写整块（启用 CRC 时写 1008 值并自动封印；否则 1024 值） */
  writeBlock(b: number, vals: (string | null)[]): void {
    this.boundsBlock(b);
    const expect = this.payloadTrits;
    if (vals.length !== expect) throw new Error(`块写入需恰 ${expect} 值（当前布局）`);
    const base = b * TRITS_PER_BLOCK;
    for (let k = 0; k < expect; k++) this.write(base + k, vals[k]);
    if (this.crcEnabled) this.sealBlock(b);
  }

  /* ---------- 块内 CRC（自证完整性） ---------- */

  /** 载荷 2-bit 码流上的 CRC-16/CCITT（多项式 0x1021，初值 0xFFFF） */
  private crc16OfBlock(b: number): number {
    const base = b * TRITS_PER_BLOCK;
    let crc = 0xffff;
    for (let k = 0; k < CRC_PAYLOAD_TRITS; k++) {
      const code = this.codeAt(base + k);
      for (const bit of [(code >> 1) & 1, code & 1]) {
        crc ^= bit << 15;
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
        crc &= 0xffff;
      }
    }
    return crc;
  }

  /** 封印：把 CRC 写入块末 16 值（平衡三进制） */
  sealBlock(b: number): number {
    if (!this.crcEnabled) throw new Error("本设备未启用块 CRC");
    this.boundsBlock(b);
    const crc = this.crc16OfBlock(b);
    const s = toBalancedTernary(crc).padStart(CRC_FIELD_TRITS, "0").slice(-CRC_FIELD_TRITS);
    const base = b * TRITS_PER_BLOCK + CRC_PAYLOAD_TRITS;
    for (let k = 0; k < CRC_FIELD_TRITS; k++) this.setCodeAt(base + k, toCode(s[k]));
    return crc;
  }

  /** 是否已封印（CRC 区任一格非空） */
  isSealed(b: number): boolean {
    this.boundsBlock(b);
    const base = b * TRITS_PER_BLOCK + CRC_PAYLOAD_TRITS;
    for (let k = 0; k < CRC_FIELD_TRITS; k++) if (this.codeAt(base + k) !== CODE_EMPTY) return true;
    return false;
  }

  /** 校验单块：未封印 → null；已封印 → true/false */
  verifyBlock(b: number): boolean | null {
    if (!this.crcEnabled) throw new Error("本设备未启用块 CRC");
    this.boundsBlock(b);
    if (!this.isSealed(b)) return null;
    const base = b * TRITS_PER_BLOCK + CRC_PAYLOAD_TRITS;
    let s = "";
    for (let k = 0; k < CRC_FIELD_TRITS; k++) s += this.read(base + k) ?? "0";
    const stored = fromBalancedTernary(s);
    return stored === this.crc16OfBlock(b);
  }

  /** 全盘封印（对每个有内容的块计算并写入 CRC） */
  sealAll(): number {
    if (!this.crcEnabled) throw new Error("本设备未启用块 CRC");
    let n = 0;
    for (let b = 0; b < this.blocks; b++) {
      let any = false;
      const base = b * TRITS_PER_BLOCK;
      for (let k = 0; k < CRC_PAYLOAD_TRITS; k++) if (this.codeAt(base + k) !== CODE_EMPTY) { any = true; break; }
      if (any) { this.sealBlock(b); n++; }
    }
    return n;
  }

  /** 全盘校验：返回 { sealed, ok, bad } */
  verifyAll(): { sealed: number; ok: number; bad: number[] } {
    if (!this.crcEnabled) throw new Error("本设备未启用块 CRC");
    let sealed = 0, ok = 0;
    const bad: number[] = [];
    for (let b = 0; b < this.blocks; b++) {
      const v = this.verifyBlock(b);
      if (v === null) continue;
      sealed++;
      if (v) ok++; else bad.push(b);
    }
    return { sealed, ok, bad };
  }

  private boundsBlock(b: number): void {
    if (!Number.isInteger(b) || b < 0 || b >= this.blocks)
      throw new Error(`TDD 块号越界: ${b}（共 ${this.blocks} 块）`);
  }

  /* ---------- 区域自主（无盘头——扫描即所见） ---------- */

  /** [start, start+len) 是否全空（0 隔离带判定） */
  isGap(start: number, len: number): boolean {
    for (let i = start; i < start + len; i++) if (!this.teste(i)) return false;
    return true;
  }
  /** 扫描非空连续段（区域边界 = 数据边缘，不需要任何目录） */
  findRegions(): { start: number; len: number }[] {
    const out: { start: number; len: number }[] = [];
    let cur: { start: number; len: number } | null = null;
    for (let i = 0; i < this.totalTrits; i++) {
      if (this.codeAt(i) !== CODE_EMPTY) {
        if (!cur) cur = { start: i, len: 0 };
        cur.len++;
      } else if (cur) {
        out.push(cur);
        cur = null;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  /* ---------- 统计 ---------- */

  stats(): TddStats {
    let written = 0, zeroCells = 0;
    for (let i = 0; i < this.totalTrits; i++) {
      const c = this.codeAt(i);
      if (c !== CODE_EMPTY) { written++; if (c === CODE_ZERO) zeroCells++; }
    }
    return { written, empty: this.totalTrits - written, utilization: written / this.totalTrits, zeroCells };
  }

  /* ---------- 物理镜像（保存/加载 = 丢进任何二态介质） ---------- */

  toBytes(): Uint8Array { return this.bytes; }
  static fromBytes(bytes: Uint8Array): TernaryDiskDevice {
    if (bytes.length % BYTES_PER_BLOCK !== 0)
      throw new Error(`TDD 镜像长度须为 ${BYTES_PER_BLOCK} 字节的整数倍，收到 ${bytes.length}`);
    const d = new TernaryDiskDevice(bytes.length / BYTES_PER_BLOCK);
    d.bytes.set(bytes);
    return d;
  }
  /** 物理密度常数：4 trit / 字节 */
  static readonly TRITS_PER_BYTE = 4;

  /* ---------- v1：9-trit 定宽字层（flat store 定宽字语义） ---------- */

  /**
   * 写一个 9-trit 字到连续 9 格。字="000000001" 时每格写显式 0 值码字——
   * 与"空字"（9 格全空）严格区分（0值≠空 在字层同样成立）。
   * 词值必须是恰好 9 个 trit 的串（如 toBalancedTernary(v).padStart(9,"0")）。
   */
  writeWord(wordIndex: number, word: string): void {
    if (!/^[01T]{9}$/.test(word)) throw new Error(`TDD 定宽字须为 9 trit，收到 "${word}"`);
    const base = wordIndex * 9;
    for (let k = 0; k < 9; k++) this.write(base + k, word[k]);
  }
  /** 读一个 9-trit 字：全 9 格空 → null（空字）；否则返回逐格串（0 值格保留 "0"） */
  readWord(wordIndex: number): string | null {
    const base = wordIndex * 9;
    let s = "", any = false;
    for (let k = 0; k < 9; k++) {
      const v = this.read(base + k);
      if (v === null) { s += "0"; } else { s += v; any = true; }
    }
    return any ? s : null;
  }
  /** 字级存在性检测：true = 整字未写（9 格全空） */
  testeWord(wordIndex: number): boolean {
    const base = wordIndex * 9;
    for (let k = 0; k < 9; k++) if (this.codeAt(base + k) !== CODE_EMPTY) return false;
    return true;
  }
  /** 清除整个字（9 格回空） */
  clearWord(wordIndex: number): void {
    const base = wordIndex * 9;
    for (let k = 0; k < 9; k++) this.clear(base + k);
  }
  /** 字容量（= totalTrits / 9） */
  get totalWords(): number { return Math.floor(this.totalTrits / 9); }

  /* ---------- v1：块校验和（按需完整性检查，不占盘面——盘面平等不变） ---------- */

  /** 块校验和：全部码字求和（模 2^32）——内容任何变化都会改变此值 */
  blockChecksum(b: number): number {
    this.boundsBlock(b);
    let sum = 0;
    const base = b * TRITS_PER_BLOCK;
    for (let k = 0; k < TRITS_PER_BLOCK; k++) {
      sum = (sum + this.codeAt(base + k)) >>> 0;
    }
    return sum >>> 0;
  }
  /** 全盘校验和（镜像级完整性） */
  diskChecksum(): number {
    let sum = 0;
    for (let i = 0; i < this.bytes.length; i++) sum = (sum + this.bytes[i] * (i % 251 + 1)) >>> 0;
    return sum >>> 0;
  }

  /* ---------- v1：机械盘扇区映射（4KB 扇区 = 16 块） ---------- */

  /** 每扇区块数：4096 字节 / 256 字节 = 16 */
  static readonly BLOCKS_PER_SECTOR = 16;
  /** 块 → 扇区号 */
  sectorOfBlock(b: number): number {
    this.boundsBlock(b);
    return Math.floor(b / TernaryDiskDevice.BLOCKS_PER_SECTOR);
  }
  /** 扇区对齐镜像：物理字节补零到 4KB 扇区整数倍（dd 到真盘用） */
  toSectorImage(): Uint8Array {
    const sector = TernaryDiskDevice.BLOCKS_PER_SECTOR * BYTES_PER_BLOCK;   // 4096
    const len = Math.ceil(this.bytes.length / sector) * sector;
    const img = new Uint8Array(len);
    img.set(this.bytes);
    return img;
  }

  /* ---------- v1.1：定宽字批量打包（磁盘镜像序列化原语） ---------- */

  /**
   * 9-trit 定宽字数组 → TDD 码流字节（每字 9 trit × 2 bit = 18 bit，字间无填充）。
   * null 字 = 9 个"空"码字；字串必须恰 9 个 trit 字符。
   */
  static packWords(words: (string | null)[]): Uint8Array {
    const bits = words.length * 18;
    const out = new Uint8Array(Math.ceil(bits / 8));
    let bit = 0;
    const put = (code: number) => {
      const bi = bit >>> 3, sh = bit & 7;
      out[bi] |= code << sh;
      if (sh > 6) out[bi + 1] |= code >> (8 - sh);   // 跨字节
      bit += 2;
    };
    for (const w of words) {
      if (w === null) { for (let k = 0; k < 9; k++) put(CODE_EMPTY); continue; }
      if (!/^[01T]{9}$/.test(w)) throw new Error(`packWords: 字须为 9 trit，收到 "${w}"`);
      for (let k = 0; k < 9; k++) put(toCode(w[k]));
    }
    return out;
  }
  /** packWords 逆操作：字节流 → 前 count 个定宽字 */
  static unpackWords(bytes: Uint8Array, count: number): (string | null)[] {
    const out: (string | null)[] = new Array(count);
    let bit = 0;
    const get = (): number => {
      const bi = bit >>> 3, sh = bit & 7;
      const v = ((bytes[bi] >>> sh) | ((bytes[bi + 1] ?? 0) << (8 - sh))) & 3;
      bit += 2;
      return v;
    };
    for (let w = 0; w < count; w++) {
      let s = "", any = false;
      for (let k = 0; k < 9; k++) {
        const v = fromCode(get());
        if (v !== null) { s += v; any = true; } else s += "0";
      }
      out[w] = any ? s : null;
    }
    return out;
  }
}
