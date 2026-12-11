/**
 * TritFile —— 通用文件压缩（三进制引擎复用）
 *
 * 背景：本项目压缩管线原先是图片专用（.tphoto 系列）。本模块把三进制引擎
 * （LZ77 字典层 + 分块自适应算术编码熵层，对应 PNG/DEFLATE 的 LZ+Huffman）
 * 复用到**通用文件**——任意字节流 → 三进制文本格式，证明引擎不限于图片。
 *
 * 管线（DEFLATE 式，全三进制原生）：
 *   LZ77（字节符号级匹配，捕捉重复子串）
 *     └─ 产出三类数组：flags（0=字面量/1=匹配）、literals（字面量字节值）、
 *        matchInfo（dist, len 交错）
 *   └─ 各自经 tritArithAdaptive.blockAdaptiveEncode（分块自适应算术编码）熵编码
 *        —— 字面量字节值 0..255 连续符号集；matchInfo 的 dist/len 偏斜分布。
 *
 * 各数据类型的表现（verify89 实测）：
 *   - 中文文本（重复多）：LZ 捕捉重复句子 → 字面量极少 → 明显压缩（<50%）
 *   - 随机字节（不可压缩）：全字面量，flags 近乎恒 1、字面量近满熵 →
 *     分块自适应算术编码贴合信息论下限（≈100%，不膨胀）
 *   - 全 0（极致偏斜）：LZ 一条超长匹配 + 算术编码给 0 远低于 1 trit → 极致压缩
 *
 * 文件格式（FILE3 自描述文本）：
 *   FILE3 1
 *   L <字节长度>
 *   FL <字面量数>  FR <匹配数>
 *   F <flags 的 blockAdaptive 文本>
 *   A <literals 的 blockAdaptive 文本>
 *   M <matchInfo 的 blockAdaptive 文本>
 *   （每段内部含 BLOCKS/B/C/频率表/编码流，编码流每 81 trit 一行）
 */

import { blockAdaptiveEncode, blockAdaptiveDecode } from "./tritArithAdaptive.js";

/** 文件格式魔数 */
const MAGIC = "FILE3";
/** 文件格式版本 */
const VERSION = 1;

// ---- LZ77 参数（字节符号级，源自 tritLZ 验证的甜蜜点）----
/** 滑动窗口大小（字节） */
const WINDOW = 512;
/** 最小匹配长度（≥4） */
const MIN_MATCH = 4;
/** 探测符号数 */
const PROBE = 4;
/** 最大匹配长度 */
const MAX_LEN = 1024;

/** 压缩后的统计信息 */
export interface FileInspect {
  /** 原始字节数 */
  bytes: number;
  /** 编码流 trit 数（含 flags/lits/match 的编码流，不含头与频率表） */
  trits: number;
  /** 换算 bit 数（每 trit 承载 log2(3)≈1.585 bit） */
  bits: number;
  /** 字面量数 / 匹配数 / 块数 */
  literals: number;
  matches: number;
  blocks: number;
}

/** LZ 压缩结果：三数组（flags 0/1、literals 字节值、matchInfo dist/len 交错） */
interface LzResult {
  flags: number[];
  literals: number[];
  matchInfo: number[];
}

/** 4 符号探测串哈希 */
function hashProbe(bytes: Uint8Array, start: number, n: number): number {
  let h = 0;
  const end = Math.min(start + PROBE, n);
  for (let i = start; i < end; i++) h = h * 31 + (bytes[i] + 1);
  return h >>> 0;
}

/** 位置 base 处是否与 i 处探测串匹配（字节符号级） */
function probeMatch(bytes: Uint8Array, base: number, i: number, n: number): boolean {
  const end = Math.min(i + PROBE, n);
  for (let k = 0; k < end - i; k++) if (bytes[base + k] !== bytes[i + k]) return false;
  return true;
}

/** LZ77：字节流 → 三数组（哈希索引 O(n) 匹配，语义对齐 tritLZ） */
function lzCompress(bytes: Uint8Array): LzResult {
  const n = bytes.length;
  const flags: number[] = [];
  const literals: number[] = [];
  const matchInfo: number[] = [];
  const index = new Map<number, number[]>();
  let i = 0;
  while (i < n) {
    const h = hashProbe(bytes, i, n);
    let len = 0, dist = 0;
    const positions = index.get(h);
    if (positions && positions.length > 0) {
      for (let p = positions.length - 1; p >= 0; p--) {
        const pos = positions[p];
        const d = i - pos;
        if (d > WINDOW) break;
        if (d >= 1 && probeMatch(bytes, pos, i, n)) {
          let l = Math.min(PROBE, n - i);
          dist = d;
          while (i + l < n && l < MAX_LEN && bytes[pos + l] === bytes[i + l]) l++;
          if (l >= MIN_MATCH) len = l;
          break;
        }
      }
    }
    if (len > 0) {
      flags.push(1);
      matchInfo.push(dist, len);
      const end = i + len;
      for (let k = i; k < end && k < n; k++) {
        const hk = hashProbe(bytes, k, n);
        const arr = index.get(hk) ?? [];
        arr.push(k);
        while (arr.length > 0 && arr[0] <= end - WINDOW - PROBE) arr.shift();
        index.set(hk, arr);
      }
      i = end;
    } else {
      flags.push(0);
      literals.push(bytes[i]);
      const arr = index.get(h) ?? [];
      arr.push(i);
      index.set(h, arr);
      i += 1;
    }
  }
  return { flags, literals, matchInfo };
}

/** LZ 解压：三数组 → 字节流 */
function lzDecompress(lz: LzResult, total: number): Uint8Array {
  const out = new Uint8Array(total);
  let li = 0, mi = 0, oi = 0;
  for (const f of lz.flags) {
    if (f === 0) {
      out[oi++] = lz.literals[li++];
    } else {
      const dist = lz.matchInfo[mi++];
      const len = lz.matchInfo[mi++];
      if (dist > oi) throw new Error(`匹配距离 ${dist} 超出已输出 ${oi}`);
      const start = oi - dist;
      for (let k = 0; k < len; k++) out[oi++] = out[start + k];
    }
  }
  if (oi !== total) throw new Error(`输出长度不符: ${oi} vs ${total}`);
  return out;
}

/**
 * 压缩任意字节流 → 三进制文本格式（FILE3 自描述）
 */
export function fileCompress(bytes: Uint8Array): string {
  const lz = lzCompress(bytes);

  const flagTxt = blockAdaptiveEncode(lz.flags);
  const litTxt = blockAdaptiveEncode(lz.literals);
  const mchTxt = blockAdaptiveEncode(lz.matchInfo);

  const lines: string[] = [];
  lines.push(`${MAGIC} ${VERSION}`);
  lines.push(`L ${bytes.length}`);
  lines.push(`FL ${lz.literals.length} FR ${lz.matchInfo.length / 2}`);
  lines.push("F");
  for (const l of flagTxt.split("\n")) lines.push(l);
  lines.push("A");
  for (const l of litTxt.split("\n")) lines.push(l);
  lines.push("M");
  for (const l of mchTxt.split("\n")) lines.push(l);
  return lines.join("\n");
}

/**
 * 解压：FILE3 文本 → 原始字节流
 */
export function fileDecompress(text: string): Uint8Array {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== MAGIC) throw new Error(`不是 ${MAGIC} 文件`);
  if (Number(header[1]) !== VERSION) throw new Error("版本不支持");

  const lLine = lines.find((l) => l.trim().startsWith("L "))!;
  const length = Number(lLine.trim().slice(2));
  const flLine = lines.find((l) => l.trim().startsWith("FL "))!;
  // FL <litCount> FR <matchCount>
  const flParts = flLine.trim().slice(2).trim().split(/\s+/);
  const litCount = Number(flParts[0]);
  const frIdx = flParts.indexOf("FR");
  const matchCount = frIdx >= 0 ? Number(flParts[frIdx + 1]) : 0;

  // 按 F / A / M 分节取正文
  const section = (marker: string): string => {
    const start = lines.findIndex((l) => l.trim() === marker);
    if (start < 0) throw new Error(`缺少 ${marker} 段`);
    let end = lines.length;
    for (let j = start + 1; j < lines.length; j++) {
      const t = lines[j].trim();
      if (t === "A" || t === "M" || t.startsWith("FILE3")) { end = j; break; }
    }
    return lines.slice(start + 1, end).join("\n");
  };

  const flags = blockAdaptiveDecode(section("F"));
  const literals = blockAdaptiveDecode(section("A"));
  const matchInfo = blockAdaptiveDecode(section("M"));

  if (literals.length !== litCount) throw new Error(`字面量数不符: ${literals.length} vs ${litCount}`);
  if (matchInfo.length !== matchCount * 2) throw new Error(`匹配信息数不符: ${matchInfo.length} vs ${matchCount * 2}`);

  const lz: LzResult = { flags, literals, matchInfo };
  const out = lzDecompress(lz, length);
  if (out.length !== length) throw new Error(`解压长度不符: ${out.length} vs ${length}`);
  return out;
}

/**
 * 统计 FILE3 文本
 */
export function fileInspect(text: string): FileInspect {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== MAGIC) throw new Error(`不是 ${MAGIC} 文件`);

  const lLine = lines.find((l) => l.trim().startsWith("L "))!;
  const bytes = Number(lLine.trim().slice(2));
  const flLine = lines.find((l) => l.trim().startsWith("FL "))!;
  const flParts = flLine.trim().slice(2).trim().split(/\s+/);
  const literals = Number(flParts[0]);
  const frIdx = flParts.indexOf("FR");
  const matches = frIdx >= 0 ? Number(flParts[frIdx + 1]) : 0;

  // 编码流 trit = 纯 T/0/1 数据行
  const trits = lines
    .filter((l) => /^[Tt01]+$/.test(l.trim()))
    .join("")
    .replace(/[^Tt01]/g, "").length;
  const bits = Math.ceil(trits * Math.log2(3));

  // 块数（所有 BLOCKS 行之和）
  const bLines = lines.filter((l) => l.trim().startsWith("BLOCKS "));
  const blocks = bLines.reduce((s, l) => s + Number(l.trim().split(/\s+/)[1]), 0);

  return { bytes, trits, bits, literals, matches, blocks };
}
