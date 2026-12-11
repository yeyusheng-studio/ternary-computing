/**
 * TritHuffman —— 三叉 Huffman 变长编码（纯三进制）
 *
 * 待办（discussion-log 第 42 场）：三进制 Huffman 变长编码，高频差分值用短码。
 *
 * 与二进制 Huffman 的区别：
 * - 二进制 Huffman：二叉前缀树，码字 = 0/1 bit
 * - 三进制 Huffman：**三叉前缀树，码字 = T/0/1 trit**（平衡三进制符号）
 *   —— 每层最多三分支，正好对应三态符号；码字本身就是三进制数
 *
 * 算法（经典 Huffman 的三进制版）：
 * 1. 统计差分残差值的出现频率（差分后大片 0 → 最高频）
 * 2. 构建三叉树：每次取权重最小的 3 个节点合并
 * 3. 符号数为偶数时补一个 0 权虚拟节点（保证满三叉，(n-1)%2==0）
 * 4. 编码：符号 → 三态码串，高频符号码短
 * 5. 解码：码表 → 前缀树逐位切分（前缀码无歧义）
 *
 * 文件格式（.tphoto-huff，文本可读）：
 *   TPHOTO-HUFF 1
 *   W <宽>
 *   H <高>
 *   C <码表符号数>
 *   <每符号一行: 十进制差分值 三态码>   ← 码表随文件携带，自描述
 *   <三态码流，每 81 trit 换行>
 *
 * 说明：差分 + Huffman 的组合 = 把"预测器"（PNG Sub filter）与"熵编码器"
 * （PNG DEFLATE 里的 Huffman）分开、且都用三进制自己的方式实现。
 * verify63 已证明三进制高位平面量级分层（99.7% 0）——Huffman 直接在
 * 符号域上吃这个结构：高频的 0 得到最短码。
 */

import { toDiff, fromDiff } from "./tritPhotoRLE.js";

/** Huffman 符号 = 差分残差值（-255..255，首像素为原值 0..255，兼容） */
export type HuffSymbol = number;

/** 三态码位（平衡三进制符号） */
const CODE_CHARS = ["T", "0", "1"] as const;

interface HuffNode {
  /** 叶子符号；内部节点为 null */
  sym: HuffSymbol | null;
  weight: number;
  children: HuffNode[];
}

/** 构建三叉 Huffman 树（每次合并权重最小的 3 个节点） */
export function buildHuffmanTree(freqs: Map<HuffSymbol, number>): HuffNode {
  if (freqs.size === 0) throw new Error("空频率表");
  const queue: HuffNode[] = [];
  for (const [sym, w] of freqs) queue.push({ sym, weight: w, children: [] });
  // 满三叉树要求叶子数满足 (n-1)%2==0 → n 为奇数；偶数时补 0 权虚拟节点
  if (queue.length % 2 === 0) queue.push({ sym: null, weight: 0, children: [] });
  while (queue.length > 1) {
    queue.sort((a, b) => a.weight - b.weight);
    const kids = queue.splice(0, 3);
    const node: HuffNode = {
      sym: null,
      weight: kids.reduce((s, c) => s + c.weight, 0),
      children: kids,
    };
    queue.push(node);
  }
  return queue[0];
}

/** 树 → 编码表 { 符号 → 三态码 }（虚拟节点不会被收录） */
export function huffCodes(tree: HuffNode): Map<HuffSymbol, string> {
  const codes = new Map<HuffSymbol, string>();
  const walk = (node: HuffNode, prefix: string) => {
    if (node.sym !== null) {
      if (node.sym !== undefined) codes.set(node.sym, prefix);
      return;
    }
    node.children.forEach((c, i) => walk(c, prefix + CODE_CHARS[i]));
  };
  walk(tree, "");
  if (codes.size === 0) throw new Error("树中没有符号叶子");
  // 单符号特例：码为空串会破坏解码，给固定码 "0"
  if (codes.size === 1) {
    const sole = [...codes.keys()][0];
    return new Map([[sole, "0"]]);
  }
  return codes;
}

/** 编码：差分值序列 → 三态码流 */
export function huffEncode(values: HuffSymbol[], codes: Map<HuffSymbol, string>): string {
  let out = "";
  for (const v of values) {
    const code = codes.get(v);
    if (code === undefined) throw new Error(`符号 ${v} 不在码表`);
    out += code;
  }
  return out;
}

/** 解码：三态码流 + 码表 → 差分值序列（前缀树逐位切分，count 个符号） */
export function huffDecode(stream: string, codes: Map<HuffSymbol, string>, count: number): HuffSymbol[] {
  // 建前缀树（嵌套对象，__sym 存叶子符号）
  const trie: Record<string, any> = {};
  for (const [sym, code] of codes) {
    let node = trie;
    for (const ch of code) {
      node[ch] ??= {};
      node = node[ch];
    }
    node.__sym = sym;
  }
  const out: HuffSymbol[] = [];
  let node = trie;
  for (const ch of stream) {
    node = node[ch];
    if (node === undefined) throw new Error(`非法码流: 位 ${out.length} 处无法匹配`);
    if (node.__sym !== undefined) {
      out.push(node.__sym);
      node = trie;
      if (out.length === count) break;
    }
  }
  if (out.length !== count) throw new Error(`码流不足: 需要 ${count} 个符号，实际 ${out.length}`);
  return out;
}

/** 每像素 3 通道 */
const CH_PER_PX = 3;

/**
 * 像素数组 → .tphoto-huff 文本
 * @param useDiff 是否启用差分预测（Sub filter，默认开）
 */
export function photoToHuff(
  pixels: Array<{ r: number; g: number; b: number }>,
  width: number,
  height: number,
  useDiff: boolean = true,
): string {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  const src = useDiff ? toDiff(pixels) : pixels;
  const values: HuffSymbol[] = src.flatMap((p) => [p.r, p.g, p.b]);
  const freqs = new Map<HuffSymbol, number>();
  for (const v of values) freqs.set(v, (freqs.get(v) ?? 0) + 1);
  const tree = buildHuffmanTree(freqs);
  const codes = huffCodes(tree);
  const stream = huffEncode(values, codes);

  const lines: string[] = [];
  lines.push("TPHOTO-HUFF 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  const syms = [...codes.keys()].sort((a, b) => a - b);
  lines.push(`C ${syms.length}`);
  for (const s of syms) lines.push(`${s} ${codes.get(s)}`);
  const PER_LINE = 81;
  for (let i = 0; i < stream.length; i += PER_LINE) lines.push(stream.slice(i, i + PER_LINE));
  return lines.join("\n");
}

/** .tphoto-huff 文本 → 像素数组 */
export function huffToPhoto(text: string): {
  pixels: Array<{ r: number; g: number; b: number }>;
  meta: { width: number; height: number; count: number; symCount: number };
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-HUFF") throw new Error("不是 .tphoto-huff 文件");
  if (Number(header[1]) !== 1) throw new Error("版本不支持");

  const wLine = lines.find((l) => l.trim().startsWith("W "))!;
  const hLine = lines.find((l) => l.trim().startsWith("H "))!;
  const cLine = lines.find((l) => l.trim().startsWith("C "))!;
  const width = Number(wLine.trim().slice(2));
  const height = Number(hLine.trim().slice(2));
  const symCount = Number(cLine.trim().slice(2));
  const pxCount = width * height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法尺寸: ${width}×${height}`);
  }

  // 码表区：C 行之后的 symCount 行
  const cIndex = lines.findIndex((l) => l.trim().startsWith("C "));
  const codeLines = lines.slice(cIndex + 1, cIndex + 1 + symCount);
  if (codeLines.length < symCount) throw new Error("码表不完整");
  const codes = new Map<HuffSymbol, string>();
  for (const l of codeLines) {
    const parts = l.trim().split(/\s+/);
    if (parts.length < 2) throw new Error(`非法码表行: ${l}`);
    codes.set(Number(parts[0]), parts[1]);
  }

  // 数据区：码表之后所有行拼成码流
  const stream = lines.slice(cIndex + 1 + symCount).join("").replace(/[^Tt01]/g, "");
  const values = huffDecode(stream, codes, pxCount * CH_PER_PX);

  // 每 3 个差分值一组 → 差分像素 → 还原
  const diffs: Array<{ r: number; g: number; b: number }> = [];
  for (let i = 0; i < values.length; i += CH_PER_PX) {
    diffs.push({ r: values[i], g: values[i + 1], b: values[i + 2] });
  }
  const useDiff = true; // 当前格式固定差分
  const pixels = useDiff ? fromDiff(diffs) : diffs;
  return { pixels, meta: { width, height, count: pxCount, symCount } };
}

/** 解析 .tphoto-huff 统计信息 */
export function inspectHuff(text: string): {
  width: number;
  height: number;
  symCount: number;
  streamTrits: number;
  /** 平均码长（trit/符号） */
  avgCodeLen: number;
  codeStats: Array<{ sym: number; code: string; freq: number }>;
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (header[0] !== "TPHOTO-HUFF") throw new Error("不是 .tphoto-huff");
  const width = Number(lines.find((l) => l.startsWith("W "))!.slice(2));
  const height = Number(lines.find((l) => l.startsWith("H "))!.slice(2));
  const cLine = lines.find((l) => l.trim().startsWith("C "))!;
  const symCount = Number(cLine.trim().slice(2));
  const cIndex = lines.findIndex((l) => l.trim().startsWith("C "));
  const codeLines = lines.slice(cIndex + 1, cIndex + 1 + symCount);
  const codeStats = codeLines.map((l) => {
    const [sym, code] = l.trim().split(/\s+/);
    return { sym: Number(sym), code, freq: 0 };
  });
  const stream = lines.slice(cIndex + 1 + symCount).join("").replace(/[^Tt01]/g, "");
  return {
    width,
    height,
    symCount,
    streamTrits: stream.length,
    avgCodeLen: symCount > 0 ? stream.length / (width * height * CH_PER_PX) : 0,
    codeStats,
  };
}
