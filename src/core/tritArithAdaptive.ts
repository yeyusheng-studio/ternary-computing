/**
 * TritArithAdaptive —— 分块自适应算术编码（局部频率模型）
 *
 * 待办（discussion-log 第 56 场）：自适应算术编码。
 *
 * 版本 v2（分块自适应，诚实修正）：
 * v1（纯拉普拉斯全集自适应）被证伪——符号全集 729、0 初始占 1/729，
 * 学习期长，强偏斜分布效率比静态差 100×（discussion-log 第 57 场记录）。
 *
 * v2 = **分块自适应**：把符号流切成块（默认 4096），每块独立统计频率 +
 * 静态算术编码（复用 tritArith 的 buildModel/arithEncode）。块间模型变化被
 * 捕捉（适应局部分布），码表按块传（块内是自描述的）。这是工程上真实可用的
 * 自适应方案（DEFLATE 也分块建 Huffman 表）。
 *
 * 文件格式：
 *   BLOCKS <块数>
 *   <每块：符号数 + 频率表 + 编码流>
 *
 * 注意：本文件只提供分块编解码的组合 API；块内编码复用 tritArith.ts。
 */

import { buildModel, arithEncode, arithDecode, FreqMap, ProbModel } from "./tritArith.js";

/** 块大小（符号数） */
export const BLOCK_SIZE = 4096;

/**
 * 分块编码：符号数组 → 文本（块数 + 每块频率表 + 编码流）
 * 返回格式（可再压缩）：
 *   BLOCKS <n>
 *   B <块内符号数>
 *   <频率行 sym count ×m>
 *   <编码流 trit>
 */
export function blockAdaptiveEncode(syms: number[]): string {
  if (syms.length === 0) return "BLOCKS 0";
  const lines: string[] = [];
  const nBlocks = Math.ceil(syms.length / BLOCK_SIZE);
  lines.push(`BLOCKS ${nBlocks}`);
  for (let b = 0; b < nBlocks; b++) {
    const start = b * BLOCK_SIZE;
    const end = Math.min(start + BLOCK_SIZE, syms.length);
    const block = syms.slice(start, end);
    const freqs = new Map<number, number>();
    for (const s of block) freqs.set(s, (freqs.get(s) ?? 0) + 1);
    const model = buildModel(freqs);
    const code = arithEncode(block as any, model);
    lines.push(`B ${block.length}`);
    lines.push(`C ${model.syms.length}`);
    for (const s of model.syms) lines.push(`${s} ${freqs.get(s)}`);
    // 编码流折行
    for (let i = 0; i < code.length; i += 81) lines.push(code.slice(i, i + 81));
  }
  return lines.join("\n");
}

/** 分块解码：文本 → 符号数组 */
export function blockAdaptiveDecode(text: string): number[] {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "BLOCKS") throw new Error("不是分块自适应格式");
  const nBlocks = Number(header[1]);
  const out: number[] = [];
  let i = 1;
  for (let b = 0; b < nBlocks; b++) {
    if (i >= lines.length || !lines[i].trim().startsWith("B ")) throw new Error(`缺块 ${b} 头`);
    const blockLen = Number(lines[i].trim().slice(2));
    i++;
    if (i >= lines.length || !lines[i].trim().startsWith("C ")) throw new Error(`缺块 ${b} 频率`);
    const symCount = Number(lines[i].trim().slice(2));
    i++;
    const freqs = new Map<number, number>();
    for (let k = 0; k < symCount; k++) {
      const parts = lines[i].trim().split(/\s+/);
      freqs.set(Number(parts[0]), Number(parts[1]));
      i++;
    }
    // 编码流
    let code = "";
    while (i < lines.length && !lines[i].trim().startsWith("B ") && !lines[i].trim().startsWith("BLOCKS")) {
      const t = lines[i].trim();
      if (/^[Tt01]+$/.test(t)) code += t;
      i++;
    }
    const model = buildModel(freqs);
    const decoded = arithDecode(code, model, blockLen);
    out.push(...(decoded as unknown as number[]));
  }
  return out;
}

/** 兼容旧 API：自适应编码（分块）返回 trit 串的简化封装 */
export function arithEncodeAdaptive(syms: number[]): string {
  return blockAdaptiveEncode(syms);
}
/** 兼容旧 API：自适应解码 */
export function arithDecodeAdaptive(code: string, count: number): number[] {
  const out = blockAdaptiveDecode(code);
  if (out.length !== count) throw new Error(`解码数量不符: ${out.length} vs ${count}`);
  return out;
}

/** 差分值全集（保留导出兼容） */
export const DIFF_FULLSET: number[] = (() => {
  const arr: number[] = [];
  for (let v = -364; v <= 364; v++) arr.push(v);
  return arr;
})();
