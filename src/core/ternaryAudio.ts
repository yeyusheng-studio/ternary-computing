/**
 * TernaryAudio —— 三态音频编解码：无损 DPCM + 三元 Golomb
 *
 * 16-bit PCM → 恒等映射到 11-trit 值（|s| ≤ 32767 < 3^11/2 = 88573，无损）
 * → 一阶 DPCM 残差 d[i] = s[i] - s[i-1]
 * → zigzag 映射到非负 → 三元 Golomb 编码（参数 k 在头里）
 *
 * 为什么 Golomb 而不是 Huffman：
 *   音频 DPCM 残差呈 Laplace 分布（峰在 0），零值只占 0.5%（零游程无效），
 *   Golomb 用 1 条 unary 项 + k trit 余项就逼近 Laplace 的熵上界。
 *
 * 容器：magic + version + sampleRate + numSamples(2格) + k + firstSample + 数据
 * 所有头格是 9-trit 平衡串；数据是 trit 流按 9 格打包。
 *
 * TC-2 解码实时性：44.1kHz × ~5 inst/sample ≈ 220K inst/s ≈ VM 的 0.22M inst/s。
 */

import { fromBalancedTernary, toBalancedTernary } from "./ternary.js";
import { AT2_MAGIC, decodeAudio2 } from "./ternaryAudio2.js";

export const AT_MAGIC = "1T0T1T0T0";
export const AT_VERSION = 1;

/** 采样率代码（44100 > 9841 不装 9-trit，存代码而非原值） */
const SR_CODES = [8000, 11025, 22050, 44100, 48000];
export function srCode(sr: number): number {
  let best = 0;
  for (let i = 0; i < SR_CODES.length; i++) if (Math.abs(SR_CODES[i] - sr) < Math.abs(SR_CODES[best] - sr)) best = i;
  return best;
}
export function srFromCode(c: number): number { return SR_CODES[c] ?? 44100; }

export interface EncodedAudio {
  sampleRate: number;
  numSamples: number;
  k: number;
  stream: string[];   // 9-trit 格
  cells: number;
  rawBits: number;    // 16 × numSamples
  codedTrits: number; // 总 trit 数
  ratio: number;      // rawBits / (codedTrits * log2(3))
  encodeMs: number;
}

/* ---------- trit 流读写 ---------- */

class TritW {
  private chars: string[] = [];
  pushDigit(d: number): void { this.chars.push(d === 0 ? "T" : d === 1 ? "0" : "1"); }
  pushCell(s: string): void { for (const c of s) this.chars.push(c); }
  cells(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.chars.length; i += 9) out.push(this.chars.slice(i, i + 9).join("").padEnd(9, "0"));
    return out;
  }
  get tritCount(): number { return this.chars.length; }
}

class TritR {
  private chars: string;
  private pos = 0;
  constructor(cells: string[]) { this.chars = cells.join(""); }
  readDigit(): number {
    if (this.pos >= this.chars.length) return 1; // 按需要补 "0" trit（值 1）
    const c = this.chars[this.pos++];
    return c === "T" ? 0 : c === "0" ? 1 : 2;
  }
}

/* ---------- 三元 Golomb ---------- */

function encodeGolomb(u: number, k: number, w: TritW): void {
  const m = 3 ** k;
  const q = Math.floor(u / m);
  const r = u % m;
  for (let i = 0; i < q; i++) w.pushDigit(0);
  w.pushDigit(1);
  for (let i = k - 1; i >= 0; i--) w.pushDigit(Math.floor(r / 3 ** i) % 3);
}

function decodeGolomb(r: TritR, k: number): number {
  let q = 0;
  while (r.readDigit() === 0) q++;
  const m = 3 ** k;
  let u = q * m;
  for (let i = k - 1; i >= 0; i--) u += r.readDigit() * 3 ** i;
  return u % 2 === 0 ? u / 2 : -(u + 1) / 2;
}

function cell(v: number): string { return toBalancedTernary(v).padStart(9, "0"); }

/* ---------- 编码 ---------- */

export function encodeAudio(pcm: Int16Array, sampleRate: number, k = 3): EncodedAudio {
  const t0 = performance.now();
  const n = pcm.length;
  const w = new TritW();

  // 头（6 格）
  w.pushCell(AT_MAGIC);
  w.pushCell(cell(AT_VERSION));
  w.pushCell(cell(srCode(sampleRate)));
  w.pushCell(cell(n % 9842));
  w.pushCell(cell(Math.floor(n / 9842)));
  w.pushCell(cell(k));
  // 数据（DPCM 从 prev=0 开始，首样本也是一条 Golomb 码）

  // DPCM + Golomb
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const d = pcm[i] - prev;
    prev = pcm[i];
    const u = d >= 0 ? 2 * d : -2 * d - 1;
    encodeGolomb(u, k, w);
  }

  const stream = w.cells();
  const encodeMs = performance.now() - t0;
  const rawBits = 16 * n;
  const codedTrits = w.tritCount;
  return {
    sampleRate, numSamples: n, k, stream,
    cells: stream.length,
    rawBits, codedTrits,
    ratio: rawBits / (codedTrits * Math.log2(3)),
    encodeMs,
  };
}

/* ---------- 解码 ---------- */

export function decodeAudio(stream: string[]): Int16Array {
  if (stream[0] === AT2_MAGIC) return decodeAudio2(stream);   // v2 码流自动识别（容器共用入口）
  if (stream[0] !== AT_MAGIC) throw new Error("AT magic 不符");
  const sampleRate = srFromCode(fromBalancedTernary(stream[2]));
  const nLo = fromBalancedTernary(stream[3]);
  const nHi = fromBalancedTernary(stream[4]);
  const n = nLo + 9842 * nHi;
  const k = fromBalancedTernary(stream[5]);

  // 数据从第 6 格开始（prev 从 0 开始，首样本也是 Golomb 码）
  const dr = new TritR(stream.slice(6));
  const out = new Int16Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const d = decodeGolomb(dr, k);
    prev += d;
    out[i] = Math.max(-32768, Math.min(32767, prev));
  }
  return out;
}

/* ---------- 测试音频生成 ---------- */

export function sineAudio(n: number, sampleRate: number): Int16Array {
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    // 440Hz 基频 + 二次/三次谐波 + 缓慢 AM
    const env = 0.8 + 0.2 * Math.sin(2 * Math.PI * 0.5 * t);
    let v = 0.6 * Math.sin(2 * Math.PI * 440 * t)
          + 0.3 * Math.sin(2 * Math.PI * 880 * t + 0.5)
          + 0.1 * Math.sin(2 * Math.PI * 1320 * t + 1.0);
    out[i] = Math.round(32767 * env * v);
  }
  return out;
}