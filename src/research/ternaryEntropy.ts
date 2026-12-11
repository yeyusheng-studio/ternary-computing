/**
 * 三进制熵编码研究
 *
 * 理论基础：
 * - 一个 trit（-1/0/1）等概率时承载 log2(3) ≈ 1.585 比特
 * - 三态物理单元的信息密度 = 二进制的 1.585 倍（同（机构信息已移除）专利"1.585比特/符号"）
 * - 熵编码：符号分布不均衡时用前缀码缩短平均码长
 *
 * 实现：
 * 1. 熵计算（香农熵，三进制 vs 二进制）
 * 2. 三进制霍夫曼编码（码元 0/1/2）
 * 3. 二进制霍夫曼编码（码元 0/1）——对照
 * 4. 平均码长对比
 */

export interface HuffmanNode {
  symbol?: number;      // 叶节点：符号
  weight: number;       // 概率（权重）
  children?: HuffmanNode[]; // 内节点：子节点（长度=进制数）
}

/** 香农熵（任意进制，log 用该进制） */
export function entropy(probs: number[], base: number): number {
  let h = 0;
  for (const p of probs) {
    if (p > 0) h -= p * Math.log(p) / Math.log(base);
  }
  return h;
}

/** 构建 n 进制霍夫曼树 */
export function buildHuffmanTree(probs: number[], base: number): HuffmanNode {
  let nodes: HuffmanNode[] = probs.map((w, i) => ({ symbol: i, weight: w }));
  // 霍夫曼需要额外填充虚拟节点（当 (n-1) 不能整除 (leaf-1) 时）
  const n = base;
  // 填充使 (leaf - 1) % (n - 1) == 0
  while (nodes.length > 1 && (nodes.length - 1) % (n - 1) !== 0) {
    nodes.push({ weight: 0 });  // 虚拟零权叶
  }
  while (nodes.length > 1) {
    nodes.sort((a, b) => a.weight - b.weight);
    const group = nodes.splice(0, n);
    const parent: HuffmanNode = {
      weight: group.reduce((s, g) => s + g.weight, 0),
      children: group,
    };
    nodes.push(parent);
  }
  return nodes[0];
}

/** 遍历树得到每个符号的码字 */
export function getCodes(
  node: HuffmanNode,
  prefix: string = "",
  base: number = 2,
  codes: Map<number, string> = new Map()
): Map<number, string> {
  if (node.children) {
    for (let i = 0; i < base; i++) {
      const child = node.children[i];
      if (child.weight === 0) continue; // 跳过虚拟节点
      getCodes(child, prefix + i.toString(base >= 10 ? 36 : base), base, codes);
    }
  } else if (node.symbol !== undefined) {
    codes.set(node.symbol, prefix);
  }
  return codes;
}

/** 平均码长 */
export function avgCodeLen(codes: Map<number, string>, probs: number[]): number {
  let len = 0;
  for (const [sym, code] of codes) {
    len += code.length * probs[sym];
  }
  return len;
}

/** 完整对比：给定概率分布，输出二进制 vs 三进制熵编码结果 */
export function compareEntropy(
  probs: number[]
): {
  H_bits: number;            // 香农熵（比特/符号）
  binAvg: number;            // 二进制霍夫曼平均码长
  terAvg: number;            // 三进制霍夫曼平均码长（trit/符号）
  terAvgInBits: number;      // 三进制平均码长换算成比特（×log2(3)）
  ratio: number;             // 三进制 vs 二进制 码长比（比特口径）
} {
  const H_bits = entropy(probs, 2);
  // 二进制霍夫曼
  const binTree = buildHuffmanTree(probs, 2);
  const binCodes = getCodes(binTree, "", 2);
  const binAvg = avgCodeLen(binCodes, probs);
  // 三进制霍夫曼
  const terTree = buildHuffmanTree(probs, 3);
  const terCodes = getCodes(terTree, "", 3);
  const terAvg = avgCodeLen(terCodes, probs);
  const terAvgInBits = terAvg * Math.log2(3);
  return {
    H_bits,
    binAvg,
    terAvg,
    terAvgInBits,
    ratio: terAvgInBits / binAvg,
  };
}
