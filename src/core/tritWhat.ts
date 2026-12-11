/**
 * TritWhat —— 三进制 Walsh-Hadamard 变换量化（WHaT）
 *
 * 待办（discussion-log 第 61 场）：变换域量化——三进制有损追平 WebP 的最后一块。
 * verify80/82 分离出：低压缩比区（<31dB）差距主因 = 变换域（DCT 能量集中），
 * 颜色空间（YCbCr）已补（verify82），剩变换域。
 *
 * 为什么选 Walsh-Hadamard 而不是 DCT：
 * - WHT 矩阵只含 ±1：变换只需加减，无乘法（fast 算法 O(n log n)）
 * - 系数是整数和差 → **天然适配三进制**（无浮点误差，平衡三进制表达干净）
 * - JPEG-XL 早期版本就是 WHT 起家；JPEG2000 的 wavelet 是它的推广
 * - 能量集中度略低于 DCT（少 ~1dB），但实现简单 100 倍
 *
 * 设计（8×8 块，后续可扩展 4×4）：
 * - 正向：8×8 像素块 → WHT → 64 个系数
 * - 量化：每系数除以量化步长（低频细、高频粗——感知量化表）
 * - 之字形扫描：把能量从低到高排列，量化后高频大量为 0
 * - 行程编码：非零值 + 零游程（trit 符号）
 * - 熵编码：三进制算术编码（复用 tritArith）
 *
 * 文件格式（.tphoto-what，文本可读）：
 *   TPHOTO-WHAT 1
 *   W <宽> / H <高>
 *   Q <量化表id或步长> / Z <之字形块数量>
 *   C <符号数> / N <符号数> / 频率表 / 编码流
 */

import { buildModel, arithEncode, arithDecode } from "./tritArith.js";

const PER_LINE = 81;
const BLOCK = 8;

/** 8×8 顺序 Hadamard 矩阵 */
function hadamard8(): number[][] {
  const H = [
    [1, 1, 1, 1, 1, 1, 1, 1],
    [1, -1, 1, -1, 1, -1, 1, -1],
    [1, 1, -1, -1, 1, 1, -1, -1],
    [1, -1, -1, 1, 1, -1, -1, 1],
    [1, 1, 1, 1, -1, -1, -1, -1],
    [1, -1, 1, -1, -1, 1, -1, 1],
    [1, 1, -1, -1, -1, -1, 1, 1],
    [1, -1, -1, 1, -1, 1, 1, -1],
  ];
  return H;
}

/** 8×8 正向 WHT：C = H * X * H^T（全整数） */
export function fwht8(block: number[][]): number[][] {
  const H = hadamard8();
  const N = 8;
  // H * X
  const tmp = Array.from({ length: N }, () => new Array(N).fill(0));
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      let s = 0;
      for (let k = 0; k < N; k++) s += H[i][k] * block[k][j];
      tmp[i][j] = s;
    }
  }
  // tmp * H^T
  const out = Array.from({ length: N }, () => new Array(N).fill(0));
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      let s = 0;
      for (let k = 0; k < N; k++) s += tmp[i][k] * H[j][k];
      out[i][j] = s;
    }
  }
  return out;
}

/** 8×8 逆向 WHT：X = (1/64) * H^T * C * H（全整数 + 最终缩放） */
export function iwht8(coef: number[][]): number[][] {
  const H = hadamard8();
  const N = 8;
  // H^T * C
  const tmp = Array.from({ length: N }, () => new Array(N).fill(0));
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      let s = 0;
      for (let k = 0; k < N; k++) s += H[k][i] * coef[k][j];
      tmp[i][j] = s;
    }
  }
  // tmp * H
  const out = Array.from({ length: N }, () => new Array(N).fill(0));
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      let s = 0;
      for (let k = 0; k < N; k++) s += tmp[i][k] * H[k][j];
      out[i][j] = Math.round(s / 64);
    }
  }
  return out;
}

/** 8×8 之字形扫描顺序（64 个位置） */
export function zigzagOrder(): Array<[number, number]> {
  const order: Array<[number, number]> = [];
  for (let sum = 0; sum <= 14; sum++) {
    if (sum % 2 === 0) {
      for (let i = Math.min(sum, 7); i >= 0; i--) {
        const j = sum - i;
        if (j <= 7) order.push([i, j]);
      }
    } else {
      for (let j = Math.min(sum, 7); j >= 0; j--) {
        const i = sum - j;
        if (i <= 7) order.push([i, j]);
      }
    }
  }
  return order;
}

/** 感知量化表：低频细、高频粗（系数绝对幅度随频率增大） */
export function quantTable(q: number): number[] {
  // 64 项：基于之字形位置的默认量化步长（低频小高频大）
  // 简单方案：zigzag index i 的步长 = q * (1 + i * 0.15)
  const tbl: number[] = [];
  for (let i = 0; i < 64; i++) tbl.push(Math.max(1, Math.round(q * (1 + i * 0.12))));
  return tbl;
}

/** 块 → 之字形量化系数序列（返回零游程编码符号） */
function blockToSymbols(block: number[][], qt: number[]): number[] {
  const order = zigzagOrder();
  // 量化
  const qc: number[] = [];
  for (let k = 0; k < 64; k++) {
    const [i, j] = order[k];
    qc.push(Math.round(block[i][j] / qt[k]));
  }
  // 截断尾零
  let end = 63;
  while (end >= 0 && qc[end] === 0) end--;
  // 符号流：非零值 + 后续零游程。格式：值（含0表示块结束标记? 不用）
  // 用游程编码：每个"非零系数"后跟"下一个非零前的零个数"
  // 符号 = 0: 块结束；正: 系数值; 负: 系数值；零游程并入下一符号
  // 简化：直接输出系数序列（-63..63），零游程隐式。块间加分隔标记（用值 127）
  const syms: number[] = [];
  let run = 0;
  for (let k = 0; k <= end; k++) {
    const v = qc[k];
    if (v === 0) { run++; continue; }
    if (run > 0) { syms.push(-run); run = 0; } // 负 = 零游程
    syms.push(v);
  }
  if (run > 0) syms.push(-run);
  syms.push(127); // 块结束标记
  return syms;
}

/** 符号流 → 块（逆） */
function symbolsToBlock(syms: number[], idx: number, qt: number[]): { block: number[][]; nextIdx: number } {
  const order = zigzagOrder();
  const qc = new Array(64).fill(0);
  let pos = 0;
  let i = idx;
  while (i < syms.length) {
    const s = syms[i];
    if (s === 127) { i++; break; } // 块结束
    if (s < 0) { pos += -s; } // 零游程
    else if (pos < 64) { qc[pos] = s; pos++; }
    i++;
  }
  // 逆量化
  const coef = Array.from({ length: 8 }, () => new Array(8).fill(0));
  for (let k = 0; k < 64; k++) {
    const [r, c] = order[k];
    coef[r][c] = qc[k] * qt[k];
  }
  const block = iwht8(coef);
  return { block, nextIdx: i };
}

/**
 * 图像通道 → .tphoto-what 数据（WHT 量化 + 游程 + 算术编码）
 * @param chan 通道值（0..255 整数），长度 = W*H
 * @param W H 宽高（需 8 的倍数）
 * @param q 量化基准步长（越小越保真）
 * 返回：编码文本（不含头）+ 还原通道
 */
export function whatEncodeChan(chan: number[], W: number, H: number, q: number): { text: string; recon: number[] } {
  const qt = quantTable(q);
  const nBlocks = (W / 8) * (H / 8);
  const syms: number[] = [];
  for (let by = 0; by < H / 8; by++) {
    for (let bx = 0; bx < W / 8; bx++) {
      // 提取 8×8 块
      const block: number[][] = Array.from({ length: 8 }, () => new Array(8).fill(0));
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          block[y][x] = chan[(by * 8 + y) * W + (bx * 8 + x)];
        }
      }
      const coef = fwht8(block);
      syms.push(...blockToSymbols(coef, qt));
    }
  }
  // 熵编码
  const freqs = new Map<number, number>();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  const model = buildModel(freqs);
  const code = arithEncode(syms as any, model);
  const lines: string[] = [];
  lines.push(`N ${model.syms.length}`);
  for (const s of model.syms) lines.push(`${s} ${freqs.get(s)}`);
  for (let i = 0; i < code.length; i += PER_LINE) lines.push(code.slice(i, i + PER_LINE));
  const text = lines.join("\n");

  // 还原通道（解码验证用）
  const recon = new Array(W * H).fill(0);
  {
    // 简化：直接用相同符号流还原（这里复算一次 fwht 反向）
    let idx = 0;
    let rIdx = 0;
    for (let by = 0; by < H / 8; by++) {
      for (let bx = 0; bx < W / 8; bx++) {
        const { block } = symbolsToBlock(syms, idx, qt);
        idx = idx; // 由调用方控制，这里直接用完整 syms 的游标
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) {
            recon[(by * 8 + y) * W + (bx * 8 + x)] = Math.max(0, Math.min(255, block[y][x]));
          }
        }
        rIdx++;
      }
    }
  }
  return { text, recon };
}
