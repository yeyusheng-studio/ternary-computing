/**
 * TernaryAudio2 —— 三态音频编解码 v2：无损 DPCM + CACM87 自适应算术编码
 *
 * 与 v1（ternaryAudio.ts，三元 Golomb 1.25×）同一管线，只换熵编码：
 *   16-bit PCM → 一阶 DPCM 残差 → zigzag → **KValue 自适应算术编码**
 *   （k = 位长走判定树 + 余位逐位，上下文 = 位深——捕获 Laplace 逐位偏置）
 *
 * 容器 AT2：5 格定长头（magic/ver/srCode/样本数×2）+ 99bit→63trit 分块打包的码流。
 * 解码端与编码端同序更新模型——不需要任何先验表，头部零表项。
 */

import { fromBalancedTernary, toBalancedTernary } from "./ternary.js";
import { BitACWriter, BitACReader, makeKModels, encKValue, decKValue, bitsToCells, cellsToBits, bitsToBytes } from "./ternaryAC.js";
import { srCode, srFromCode } from "./ternaryAudio.js";

export const AT2_MAGIC = "1T0T1T1T0";
export const AT2_VERSION = 1;

export interface EncodedAudio2 {
  sampleRate: number;
  numSamples: number;
  stream: string[];   // 9-trit 格
  cells: number;
  rawBits: number;    // 16 × numSamples
  codedTrits: number;
  ratio: number;      // rawBits / (codedTrits * log2(3))
  encodeMs: number;
}

function cell(v: number): string { return toBalancedTernary(v).padStart(9, "0"); }

/* ---------- 编码 ---------- */

export function encodeAudio2(pcm: Int16Array, sampleRate: number): EncodedAudio2 {
  const t0 = performance.now();
  const n = pcm.length;
  const { km, dm } = makeKModels();
  const w = new BitACWriter();

  let prev = 0;
  for (let i = 0; i < n; i++) {
    const d = pcm[i] - prev;
    prev = pcm[i];
    const u = d >= 0 ? 2 * d : -2 * d - 1;
    encKValue(w, km, dm, u);
  }

  const header = [
    AT2_MAGIC,
    cell(AT2_VERSION),
    cell(srCode(sampleRate)),
    cell(n % 9842),
    cell(Math.floor(n / 9842)),
  ];
  const stream = header.concat(bitsToCells(w.finish()));
  const rawBits = 16 * n;
  const codedTrits = (stream.length - header.length) * 9;
  return {
    sampleRate, numSamples: n, stream,
    cells: stream.length,
    rawBits, codedTrits,
    ratio: rawBits / (codedTrits * Math.log2(3)),
    encodeMs: performance.now() - t0,
  };
}

/* ---------- 解码 ---------- */

export function decodeAudio2(stream: string[]): Int16Array {
  if (stream[0] !== AT2_MAGIC) throw new Error(`AT2 magic 不符: ${stream[0]}`);
  const sampleRate = srFromCode(fromBalancedTernary(stream[2]));
  const n = fromBalancedTernary(stream[3]) + 9842 * fromBalancedTernary(stream[4]);

  const payload = stream.slice(5);
  const bits = cellsToBits(payload, payload.length * 99);   // 每 7 格一个 99 位 chunk，上限从宽
  const r = new BitACReader(bitsToBytes(bits));
  const { km, dm } = makeKModels();
  const out = new Int16Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const u = decKValue(r, km, dm);
    const d = u % 2 === 0 ? u / 2 : -(u + 1) / 2;
    prev += d;
    out[i] = Math.max(-32768, Math.min(32767, prev));
  }
  return out;
}

/**
 * 仅熵解码 + 反 zigzag——返回 DPCM delta 序列（不做积分）。
 *
 * 分工边界（verify189）：熵解码 = I/O 设备搬运；DPCM 积分 = TC-2 CPU 原生计算
 * （循环程序：指针寄存器 + 内存计数器，~30 条指令处理任意长度音频）。
 * delta ∈ ±65535 超出 Int16，用 Int32 承载。
 */
export function decodeDeltas2(stream: string[]): Int32Array {
  if (stream[0] !== AT2_MAGIC) throw new Error(`AT2 magic 不符: ${stream[0]}`);
  const n = fromBalancedTernary(stream[3]) + 9842 * fromBalancedTernary(stream[4]);

  const payload = stream.slice(5);
  const bits = cellsToBits(payload, payload.length * 99);
  const r = new BitACReader(bitsToBytes(bits));
  const { km, dm } = makeKModels();
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const u = decKValue(r, km, dm);
    out[i] = u % 2 === 0 ? u / 2 : -(u + 1) / 2;
  }
  return out;
}
