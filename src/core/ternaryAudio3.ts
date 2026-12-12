/**
 * TernaryAudio3 —— 三态音频编解码 v3：有损 · **MDCT 交叠变换** + 心理声学比特分配 + KValue 算术编码
 *
 * AT3 v2（AAC 式架构核心）：
 *   1. **MDCT**：N=256 系数/帧，窗长 2N=512 样本（10.7ms @48kHz），50% 交叠，
 *      Princen-Bradley 正弦窗（w²[n]+w²[n+N]=1）→ **TDAC 时域混叠消除**：
 *      无量化时重建数学上完美（verify194 直通证明，误差 ~1e-12）。
 *      v1 的 DCT-II 块边界不连续（周期性杂音源头）被结构性根治。
 *   2. 16 对数频带；整曲统计带能量 → 掩蔽阈值
 *      T_b = max(自掩蔽 E_b−12dB, 邻带 E_j−24dB/带, 静默 峰值−60dB)
 *      SMR>0 → bits=⌈SMR/6⌉+3（质量下限，v1.2 教训：纯 SMR 会电流声）；SMR≤0 → 0 bit 整带丢弃
 *   3. 攻击块动态加码（pre-echo 抑制）：块峰值跳变 ≥+9.5dB → 全带 +2 bit（每帧 1 个 KValue 侧信息）
 *   4. 每帧每带独立指数 E0_b（step_b 相对本带峰值）+ 量化前确定性抖动（谐波失真→宽带噪声）
 *   5. KValue 自适应算术编码（与 AT2 同件）；头部与 AT2 同构（5 格）
 *
 * 重建 = IMDCT + 窗 + 交叠相加——无量化时与编码端共轭完美。
 */

import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";
import { srCode, srFromCode } from "./ternaryAudio.js";
import {
  BitACWriter, BitACReader, makeKModels, encKValue, decKValue,
  bitsToCells, cellsToBits, bitsToBytes,
} from "./ternaryAC.js";

export const AT3_MAGIC = "1T1T1T0T0";
export const AT3_VERSION = 2;

export const MDCT_N = 256;         // 系数数/帧（帧 hop = 5.33ms @48kHz）
export const MDCT_WIN = 512;       // 窗长 2N（10.67ms @48kHz）
const NB = MDCT_N;
const WIN = MDCT_WIN;
const NBANDS = 16;
/** 频带边界（系数索引）：48kHz 下每系数 93.75 Hz（v1 的 N=512 边界折半映射） */
const BAND_EDGES = [0, 2, 3, 6, 11, 21, 31, 41, 62, 82, 103, 128, 154, 179, 205, 231, 256];

/* MDCT 余弦表：COS[k*WIN+n] = cos(π/N·(n + N/2 + 0.5)·(k + 0.5)) */
const COS = new Float64Array(WIN * NB);
for (let k = 0; k < NB; k++)
  for (let n = 0; n < WIN; n++)
    COS[k * WIN + n] = Math.cos((Math.PI / NB) * (n + NB / 2 + 0.5) * (k + 0.5));
/* Princen-Bradley 正弦窗：w[n]=sin(π/(2N)·(n+0.5))，满足 w²[n]+w²[n+N]=1 */
const WIN_FN = new Float64Array(WIN);
for (let n = 0; n < WIN; n++) WIN_FN[n] = Math.sin((Math.PI / WIN) * (n + 0.5));

/* ================= v3：长短窗切换（verify218/219） =================
 * 长窗 N=256（512 窗），短窗 Ns=64（128 窗），每短帧 4 个短块。
 * 帧 hop 恒为 NB=256；短帧 4×64 系数 = 256，系数率不变。
 * 过渡窗按 AAC 比例，verify219 已证 TDAC 精确（N=16/4 与 256/64 均 1e-13）。
 */
export const MDCT_NS = 64;
const WINS = 2 * MDCT_NS;                 // 128
const NSHORT = 4;
const SHORT_START = (WIN - (NSHORT * MDCT_NS + MDCT_NS)) / 2;  // 96
const SHORT_END = SHORT_START + NSHORT * MDCT_NS + MDCT_NS;     // 416
const SHORT_FLAT_END = SHORT_END - MDCT_NS;                     // 352

const WIN_SHORT = new Float64Array(WINS);
for (let n = 0; n < WINS; n++) WIN_SHORT[n] = Math.sin((Math.PI / WINS) * (n + 0.5));

const WIN_START = new Float64Array(WIN);
for (let n = 0; n < WIN; n++) {
  if (n < NB) WIN_START[n] = WIN_FN[n];
  else if (n < SHORT_FLAT_END) WIN_START[n] = 1;
  else if (n < SHORT_END) WIN_START[n] = WIN_SHORT[MDCT_NS + (n - SHORT_FLAT_END)];
  else WIN_START[n] = 0;
}
const WIN_STOP = new Float64Array(WIN);
for (let n = 0; n < WIN; n++) {
  if (n < SHORT_START) WIN_STOP[n] = 0;
  else if (n < SHORT_START + MDCT_NS) WIN_STOP[n] = WIN_SHORT[n - SHORT_START];
  else if (n < NB) WIN_STOP[n] = 1;
  else WIN_STOP[n] = WIN_FN[n];
}

/* 短块余弦表 + 短带边界（16 带覆盖 64 系数） */
const COS_S = new Float64Array(WINS * MDCT_NS);
for (let k = 0; k < MDCT_NS; k++)
  for (let n = 0; n < WINS; n++)
    COS_S[k * WINS + n] = Math.cos((Math.PI / MDCT_NS) * (n + MDCT_NS / 2 + 0.5) * (k + 0.5));

const BAND_EDGES_S = [0, 1, 2, 4, 7, 11, 16, 21, 27, 33, 39, 45, 51, 56, 59, 62, 64];
const bandOfShort = new Int32Array(MDCT_NS);
for (let b = 0; b < NBANDS; b++)
  for (let k = BAND_EDGES_S[b]; k < BAND_EDGES_S[b + 1]; k++) bandOfShort[k] = b;

function mdctShort(block: Float64Array, out: Float64Array): void {
  for (let n = 0; n < WINS; n++) block[n] *= WIN_SHORT[n];
  for (let k = 0; k < MDCT_NS; k++) {
    let s = 0;
    const base = k * WINS;
    for (let n = 0; n < WINS; n++) s += block[n] * COS_S[base + n];
    out[k] = s;
  }
}
function imdctShort(X: Float64Array, out: Float64Array): void {
  for (let n = 0; n < WINS; n++) {
    let s = 0;
    for (let k = 0; k < MDCT_NS; k++) s += X[k] * COS_S[k * WINS + n];
    out[n] = (s * 2 / MDCT_NS) * WIN_SHORT[n];
  }
}

/** MDCT：窗样本（512，边界外按零）→ 256 系数 */
export function mdctFrame(winSamples: Float64Array, out: Float64Array): void {
  mdctFrameWin(winSamples, out, WIN_FN);
}
/** MDCT + 任意窗（v3 过渡窗用） */
export function mdctFrameWin(winSamples: Float64Array, out: Float64Array, win: Float64Array): void {
  for (let n = 0; n < WIN; n++) winSamples[n] *= win[n];   // 就地加窗
  for (let k = 0; k < NB; k++) {
    let s = 0;
    const base = k * WIN;
    for (let n = 0; n < WIN; n++) s += winSamples[n] * COS[base + n];
    out[k] = s;
  }
}
/** IMDCT：256 系数 → 512 加窗样本（调用方做交叠相加）。尺度 2/N——探针实测 1/N 差一半 */
export function imdctFrame(X: Float64Array, out: Float64Array): void {
  imdctFrameWin(X, out, WIN_FN);
}
/** IMDCT + 任意窗（v3 过渡窗用） */
export function imdctFrameWin(X: Float64Array, out: Float64Array, win: Float64Array): void {
  for (let n = 0; n < WIN; n++) {
    let s = 0;
    for (let k = 0; k < NB; k++) s += X[k] * COS[k * WIN + n];
    out[n] = ((s * 2) / NB) * win[n];
  }
}

const bandOf = new Int32Array(NB);
for (let b = 0; b < NBANDS; b++)
  for (let k = BAND_EDGES[b]; k < BAND_EDGES[b + 1]; k++) bandOf[k] = b;

export interface EncodedAudio3 {
  sampleRate: number;
  numSamples: number;
  stream: string[];
  cells: number;
  rawBits: number;
  ratio: number;          // vs 16bit PCM
  kbps: number;           // 等效码率
  snrDb: number;          // 全曲信噪比（系数域代理指标）
  bitsPerBand: number[];
  encodeMs: number;
}

/** 旧分配（对称扩散 + SMR/6 + 硬下限）：保留用于对照 */
function allocateBitsSmr(bandE: Float64Array): number[] {
  const maxE = Math.max(...bandE);
  const quiet = maxE - 60;
  const bits: number[] = [];
  for (let b = 0; b < NBANDS; b++) {
    let T = bandE[b] - 12;
    for (let j = 0; j < NBANDS; j++)
      if (j !== b) T = Math.max(T, bandE[j] - 24 * Math.abs(b - j));
    T = Math.max(T, quiet);
    const smr = bandE[b] - T;
    bits.push(smr > 0 ? Math.max(2, Math.min(14, Math.ceil(smr / 6) + 3)) : 0);
  }
  return bits;
}

/* ---------- 第 120 场：非对称 Bark 掩蔽 + 注水分配 ---------- */

/** 频带中心频率（系数 k 对应 k·fs/(2N)） */
function bandCentersHz(sampleRate: number): Float64Array {
  const hzPerCoef = sampleRate / (2 * NB);
  const c = new Float64Array(NBANDS);
  for (let b = 0; b < NBANDS; b++) {
    const lo = BAND_EDGES[b], hi = BAND_EDGES[b + 1] - 1;
    c[b] = ((lo + hi) / 2) * hzPerCoef;
  }
  return c;
}

/** 频率 → Bark（Traunmüller） */
function hzToBark(f: number): number {
  const ff = Math.max(20, f);
  return 26.81 / (1 + 1960 / ff) - 0.53;
}

/**
 * Schroeder 非对称扩散（dB）：dz = 被掩蔽带 − 掩蔽带（Bark）。
 * 自然给出下行约 −25 dB/Bark、上行约 −10 dB/Bark。
 */
function spreadDb(dz: number): number {
  const x = dz + 0.474;
  return 15.81 + 7.5 * x - 17.5 * Math.sqrt(1 + x * x);
}

/** 非对称掩蔽阈值（dB，相对最强带） */
function maskingThresholdDb(bandE: Float64Array, sampleRate: number): Float64Array {
  const maxE = Math.max(...bandE);
  const quiet = maxE - 60;
  const zc = bandCentersHz(sampleRate).map(hzToBark);
  const T = new Float64Array(NBANDS);
  for (let b = 0; b < NBANDS; b++) {
    let t = bandE[b] - 12;                        // 自掩蔽余量
    for (let j = 0; j < NBANDS; j++) {
      if (j === b) continue;
      t = Math.max(t, bandE[j] + spreadDb(zc[b] - zc[j]));
    }
    T[b] = Math.max(t, quiet);
  }
  return T;
}

/**
 * 注水分配（Water-Filling）：
 *   b_k = max(0, 0.5·log2(E_k / (λ·T_k)))，λ 由二分搜索命中总比特预算。
 * 与旧法相比：无 0↔3 硬跳变（连续），且把比特投给"能量高、掩蔽低"的带。
 */
function allocateBitsWf(bandE: Float64Array, sampleRate: number, budgetBits: number): number[] {
  const T = maskingThresholdDb(bandE, sampleRate);
  const eLin = new Float64Array(NBANDS), tLin = new Float64Array(NBANDS), nk = new Float64Array(NBANDS);
  for (let b = 0; b < NBANDS; b++) {
    eLin[b] = Math.pow(10, bandE[b] / 10);
    tLin[b] = Math.max(Math.pow(10, T[b] / 10), 1e-12);
    nk[b] = BAND_EDGES[b + 1] - BAND_EDGES[b];
  }
  // 逐比特贪心（对凹目标最优且单调）：每次补到 (E/T)·2^{-2b} 最大的带
  const bits: number[] = new Array(NBANDS).fill(0);
  let total = 0;
  let guard = 0;
  const benefit = (b: number): number => (eLin[b] / tLin[b]) * Math.pow(2, -2 * bits[b]);
  while (guard++ < 200000) {
    let pick = -1, best = -Infinity, cost = Infinity;
    for (let b = 0; b < NBANDS; b++) {
      if (bits[b] >= 14) continue;
      const c = nk[b];
      if (total + c > budgetBits) continue;
      const v = benefit(b);
      if (v > best) { best = v; pick = b; cost = c; }
    }
    if (pick < 0) break;
    bits[pick]++; total += cost;
  }
  return bits;
}

function zigzag(q: number): number { return q >= 0 ? 2 * q : -2 * q - 1; }
function unzigzag(u: number): number { return u % 2 === 0 ? u / 2 : -(u + 1) / 2; }

export interface Audio3Opts {
  /** 分配器：smr=旧法 · wf=注水（默认） */
  alloc?: "smr" | "wf";
  /** 注水总比特预算（不填则沿用旧法总比特，便于同码率对比） */
  budgetBits?: number;
  /** true = v3 长短窗切换（默认 false，保持 v2 兼容） */
  windows?: boolean;
}

export function encodeAudio3(pcm: Int16Array, sampleRate: number, opts: Audio3Opts = {}): EncodedAudio3 {
  if (opts.windows) return encodeAudio3V3(pcm, sampleRate, opts);
  const t0 = performance.now();
  const n = pcm.length;
  const F = Math.ceil(n / NB);            // 输出块数
  const frames = F + 1;                   // 帧 f=0..F（窗中心 f·N，两端虚零）
  const winSamples = new Float64Array(WIN);
  const X = new Float64Array(NB);

  /* 第一遍：MDCT 全部帧（存系数）+ 统计带能量 */
  const coefs = new Float32Array(frames * NB);
  const bandE = new Float64Array(NBANDS);
  for (let f = 0; f < frames; f++) {
    const base = f * NB - NB;
    for (let j = 0; j < WIN; j++) {
      const idx = base + j;
      winSamples[j] = idx >= 0 && idx < n ? pcm[idx] : 0;   // j——勿与外层 n（样本总数）重名
    }
    mdctFrame(winSamples, X);
    const off = f * NB;
    for (let k = 0; k < NB; k++) {
      coefs[off + k] = X[k];
      bandE[bandOf[k]] += X[k] * X[k];
    }
  }
  // 均值 → dB → 以最强带为 0dB 归一（静默带 = -300dB 自然落到静默门限之下）
  for (let b = 0; b < NBANDS; b++) bandE[b] = 10 * Math.log10(Math.max(bandE[b] / frames, 1e-30));
  let top = -Infinity;
  for (let b = 0; b < NBANDS; b++) top = Math.max(top, bandE[b]);
  for (let b = 0; b < NBANDS; b++) bandE[b] -= top;
  const bitsSmr = allocateBitsSmr(bandE);
  let bitsB: number[];
  if (opts.alloc === "smr") {
    bitsB = bitsSmr;
  } else {
    // 默认预算 = 旧法总比特的 88%：实测质量持平略升（32.8 vs 32.2 dB）、码率约 -6%
    const budget = opts.budgetBits ?? Math.round(bitsSmr.reduce(
      (s, b, i) => s + b * (BAND_EDGES[i + 1] - BAND_EDGES[i]), 0) * 0.88);
    bitsB = allocateBitsWf(bandE, sampleRate, budget);
  }

  /* 第二遍：量化 + 算术编码（流首 bitsB，每帧 boost + 每带 E0_b + 系数） */
  const { km, dm } = makeKModels();
  const w = new BitACWriter();
  for (let b = 0; b < NBANDS; b++) encKValue(w, km, dm, zigzag(bitsB[b]));
  let energy = 0, err = 0;
  let prevPeak = 0;
  let drnd = 123456789;
  const dith = () => { drnd = (drnd * 1103515245 + 12345) & 0x7fffffff; return drnd / 0x7fffffff - 0.5; };
  for (let f = 0; f < frames; f++) {
    const off = f * NB;
    let blockPeak = 0;
    for (let k = 0; k < NB; k++) blockPeak = Math.max(blockPeak, Math.abs(coefs[off + k]));
    // 攻击检测（pre-echo 抑制）：帧峰值跳变 ≥ +9.5dB → 本帧全带 +2 bit
    const boost = f > 0 && blockPeak > prevPeak * 3 ? 2 : 0;
    encKValue(w, km, dm, boost);
    prevPeak = blockPeak;
    const E0b = new Int32Array(NBANDS);
    for (let k = 0; k < NB; k++) {
      const b = bandOf[k];
      if (bitsB[b] === 0) continue;
      E0b[b] = Math.max(E0b[b], Math.ceil(Math.log2(Math.abs(coefs[off + k]) + 1e-9)));
    }
    for (let b = 0; b < NBANDS; b++) encKValue(w, km, dm, E0b[b]);
    for (let k = 0; k < NB; k++) {
      const b = bandOf[k];
      const bits = Math.min(14, bitsB[b] + boost);
      const step = bits === 0 ? Infinity : Math.pow(2, E0b[b] - bits);
      const xr = coefs[off + k];
      const q = bits === 0 ? 0 : Math.round(xr / step + dith() * 0.5);
      const xq = q * (bits === 0 ? 0 : step);
      energy += xr * xr; err += (xr - xq) * (xr - xq);
      encKValue(w, km, dm, zigzag(q));
    }
  }

  const header = [
    AT3_MAGIC,
    toBalancedTernary(AT3_VERSION).padStart(9, "0"),
    toBalancedTernary(srCode(sampleRate)).padStart(9, "0"),
    toBalancedTernary(n % 9842).padStart(9, "0"),
    toBalancedTernary(Math.floor(n / 9842)).padStart(9, "0"),
  ];
  const stream = header.concat(bitsToCells(w.finish()));
  const codedTrits = (stream.length - 5) * 9;
  const rawBits = 16 * n;
  return {
    sampleRate, numSamples: n, stream,
    cells: stream.length,
    rawBits,
    ratio: rawBits / (codedTrits * Math.log2(3)),
    kbps: (codedTrits * Math.log2(3)) / (n / sampleRate) / 1000,
    snrDb: 10 * Math.log10(energy / Math.max(err, 1e-30)),
    bitsPerBand: bitsB,
    encodeMs: performance.now() - t0,
  };
}

/* ================= v3 编码：长短窗切换 ================= */

export interface EncodedAudio3V3 extends EncodedAudio3 {
  /** 每帧窗类型：0=LONG 1=START 2=SHORT 3=STOP */
  windowTypes: number[];
}

export function encodeAudio3V3(pcm: Int16Array, sampleRate: number, opts: Audio3Opts = {}): EncodedAudio3V3 {
  const t0 = performance.now();
  const n = pcm.length;
  const F = Math.ceil(n / NB);
  const frames = F + 1;
  const winSamples = new Float64Array(WIN);
  const X = new Float64Array(NB);

  /* 第一遍：长窗 MDCT（供带能量/攻击检测） */
  const coefs = new Float32Array(frames * NB);
  const bandE = new Float64Array(NBANDS);
  const attack = new Array<boolean>(frames).fill(false);
  const boostArr = new Int32Array(frames);
  let prevPeak = 0, prevHf = 0;
  for (let f = 0; f < frames; f++) {
    const base = f * NB - NB;
    for (let j = 0; j < WIN; j++) {
      const idx = base + j;
      winSamples[j] = idx >= 0 && idx < n ? pcm[idx] : 0;
    }
    mdctFrame(winSamples, X);
    const off = f * NB;
    let peak = 0, hf = 0, total = 0;
    for (let k = 0; k < NB; k++) {
      coefs[off + k] = X[k];
      const e = X[k] * X[k];
      total += e;
      bandE[bandOf[k]] += e;
      peak = Math.max(peak, Math.abs(X[k]));
      if (k >= 62) hf += e;                     // 高频带（≈2.9kHz 以上）能量
    }
    boostArr[f] = f > 0 && peak > prevPeak * 3 ? 2 : 0;
    // 攻击检测（两路，宁少勿滥）：
    // ① 峰值跳变 ≥5×（强瞬态）
    // ② 高频能量突增 ≥20× 且高频占该帧 ≥20%（宽带脉冲/敲击，排除纯音窗口对齐抖动）
    const hfAttack = f > 0 && hf > prevHf * 20 && hf > 1e5 && hf > total * 0.2;
    attack[f] = (f > 0 && peak > prevPeak * 5) || hfAttack;
    prevPeak = peak;
    prevHf = hf;
  }
  for (let b = 0; b < NBANDS; b++) bandE[b] = 10 * Math.log10(Math.max(bandE[b] / frames, 1e-30));
  let top = -Infinity;
  for (let b = 0; b < NBANDS; b++) top = Math.max(top, bandE[b]);
  for (let b = 0; b < NBANDS; b++) bandE[b] -= top;
  const bitsSmr = allocateBitsSmr(bandE);
  const bitsB = opts.alloc === "smr" ? bitsSmr : allocateBitsWf(
    bandE, sampleRate,
    opts.budgetBits ?? Math.round(bitsSmr.reduce((s, b, i) => s + b * (BAND_EDGES[i + 1] - BAND_EDGES[i]), 0) * 0.88)
  );

  /* 窗类型序列：攻击帧前后各扩 1 帧，短段两端插 START/STOP */
  const short = new Array<boolean>(frames).fill(false);
  for (let f = 0; f < frames; f++) {
    if (!attack[f]) continue;
    for (let d = -1; d <= 1; d++) {
      const g = f + d;
      if (g >= 0 && g < frames) short[g] = true;
    }
  }
  const types = new Array<number>(frames).fill(0);
  for (let f = 0; f < frames; f++) {
    if (!short[f]) continue;
    let a = f;
    while (f + 1 < frames && short[f + 1]) f++;
    const b = f;
    if (a > 0 && types[a - 1] === 0) types[a - 1] = 1;
    for (let i = a; i <= b; i++) types[i] = 2;
    if (b + 1 < frames && types[b + 1] === 0) types[b + 1] = 3;
  }
  // STOP 后紧接 START：中间没有 LONG，合并成一个短段
  for (let i = 0; i + 1 < frames; i++) {
    if (types[i] === 3 && types[i + 1] === 1) { types[i] = 2; types[i + 1] = 2; }
  }

  /* 第二遍：按类型编码 */
  const { km, dm } = makeKModels();
  const w = new BitACWriter();
  for (let b = 0; b < NBANDS; b++) encKValue(w, km, dm, zigzag(bitsB[b]));
  let energy = 0, err = 0;
  let drnd = 123456789;
  const dith = () => { drnd = (drnd * 1103515245 + 12345) & 0x7fffffff; return drnd / 0x7fffffff - 0.5; };
  const E0b = new Int32Array(NBANDS);
  const E0s = new Int32Array(NSHORT * NBANDS);
  const frameCoef = new Float64Array(NB);
  const block = new Float64Array(WINS);

  for (let f = 0; f < frames; f++) {
    const type = types[f];
    encKValue(w, km, dm, type);
    const base = f * NB - NB;
    for (let j = 0; j < WIN; j++) {
      const idx = base + j;
      winSamples[j] = idx >= 0 && idx < n ? pcm[idx] : 0;
    }

    if (type === 2) {
      /* 短帧：4×64 系数 */
      frameCoef.fill(0);
      for (let i = 0; i < NSHORT; i++) {
        for (let j = 0; j < WINS; j++) block[j] = winSamples[SHORT_START + i * MDCT_NS + j];
        const c = new Float64Array(MDCT_NS);
        mdctShort(block, c);
        for (let k = 0; k < MDCT_NS; k++) frameCoef[i * MDCT_NS + k] = c[k];
      }
      encKValue(w, km, dm, 2);   // short 帧固定 +2bit：瞬态帧值得多给，帧数少
      E0s.fill(0);
      for (let i = 0; i < NSHORT; i++) {
        for (let k = 0; k < MDCT_NS; k++) {
          const b = bandOfShort[k];
          const v = Math.ceil(Math.log2(Math.abs(frameCoef[i * MDCT_NS + k]) + 1e-9));
          E0s[i * NBANDS + b] = Math.max(E0s[i * NBANDS + b], v);
        }
      }
      for (let i = 0; i < NSHORT; i++)
        for (let b = 0; b < NBANDS; b++) encKValue(w, km, dm, E0s[i * NBANDS + b]);
      for (let i = 0; i < NSHORT; i++) {
        for (let k = 0; k < MDCT_NS; k++) {
          const b = bandOfShort[k];
          const bits = Math.min(14, bitsB[b] + 2);
          const e0 = E0s[i * NBANDS + b];
          const step = bits === 0 ? Infinity : Math.pow(2, e0 - bits);
          const xr = frameCoef[i * MDCT_NS + k];
          const q = bits === 0 ? 0 : Math.round(xr / step + dith() * 0.5);
          const xq = q * (bits === 0 ? 0 : step);
          energy += xr * xr; err += (xr - xq) * (xr - xq);
          encKValue(w, km, dm, zigzag(q));
        }
      }
      continue;
    }

    /* 长/起/停：长窗 MDCT */
    if (type === 0) {
      for (let k = 0; k < NB; k++) frameCoef[k] = coefs[f * NB + k];
    } else {
      mdctFrameWin(winSamples, frameCoef, type === 1 ? WIN_START : WIN_STOP);
    }
    const boost = boostArr[f];
    encKValue(w, km, dm, boost);
    E0b.fill(0);
    for (let k = 0; k < NB; k++) {
      const b = bandOf[k];
      if (bitsB[b] === 0) continue;
      E0b[b] = Math.max(E0b[b], Math.ceil(Math.log2(Math.abs(frameCoef[k]) + 1e-9)));
    }
    for (let b = 0; b < NBANDS; b++) encKValue(w, km, dm, E0b[b]);
    for (let k = 0; k < NB; k++) {
      const b = bandOf[k];
      const bits = Math.min(14, bitsB[b] + boost);
      const step = bits === 0 ? Infinity : Math.pow(2, E0b[b] - bits);
      const xr = frameCoef[k];
      const q = bits === 0 ? 0 : Math.round(xr / step + dith() * 0.5);
      const xq = q * (bits === 0 ? 0 : step);
      energy += xr * xr; err += (xr - xq) * (xr - xq);
      encKValue(w, km, dm, zigzag(q));
    }
  }

  const header = [
    AT3_MAGIC,
    toBalancedTernary(3).padStart(9, "0"),
    toBalancedTernary(srCode(sampleRate)).padStart(9, "0"),
    toBalancedTernary(n % 9842).padStart(9, "0"),
    toBalancedTernary(Math.floor(n / 9842)).padStart(9, "0"),
  ];
  const stream = header.concat(bitsToCells(w.finish()));
  const codedTrits = (stream.length - 5) * 9;
  return {
    sampleRate, numSamples: n, stream,
    cells: stream.length,
    rawBits: 16 * n,
    ratio: (16 * n) / (codedTrits * Math.log2(3)),
    kbps: (codedTrits * Math.log2(3)) / (n / sampleRate) / 1000,
    snrDb: 10 * Math.log10(energy / Math.max(err, 1e-30)),
    bitsPerBand: bitsB,
    encodeMs: performance.now() - t0,
    windowTypes: types,
  };
}

function decodeAudio3V3(stream: string[]): Int16Array {
  const sampleRate = srFromCode(fromBalancedTernary(stream[2]));
  const n = fromBalancedTernary(stream[3]) + 9842 * fromBalancedTernary(stream[4]);
  const payload = stream.slice(5);
  const bits = cellsToBits(payload, payload.length * 99);
  const r = new BitACReader(bitsToBytes(bits));
  const { km, dm } = makeKModels();

  const bitsB: number[] = [];
  for (let b = 0; b < NBANDS; b++) bitsB.push(unzigzag(decKValue(r, km, dm)));

  const F = Math.ceil(n / NB);
  const frames = F + 1;
  const out = new Int16Array(n);
  const X = new Float64Array(NB);
  const buf = new Float64Array(WIN);
  const tail = new Float64Array(NB);
  const E0b = new Int32Array(NBANDS);
  const E0s = new Int32Array(NSHORT * NBANDS);
  const tmpShort = new Float64Array(WINS);

  for (let f = 0; f < frames; f++) {
    const type = decKValue(r, km, dm);
    const boost = decKValue(r, km, dm);
    if (type === 2) {
      for (let i = 0; i < NSHORT; i++)
        for (let b = 0; b < NBANDS; b++) E0s[i * NBANDS + b] = decKValue(r, km, dm);
      const Xs = new Float64Array(NSHORT * MDCT_NS);
      for (let i = 0; i < NSHORT; i++) {
        for (let k = 0; k < MDCT_NS; k++) {
          const q = unzigzag(decKValue(r, km, dm));
          const b = bandOfShort[k];
          const bits = Math.min(14, bitsB[b] + boost);
          Xs[i * MDCT_NS + k] = bits === 0 ? 0 : q * Math.pow(2, E0s[i * NBANDS + b] - bits);
        }
      }
      buf.fill(0);
      for (let i = 0; i < NSHORT; i++) {
        imdctShort(Xs.subarray(i * MDCT_NS, (i + 1) * MDCT_NS), tmpShort);
        for (let j = 0; j < WINS; j++) buf[SHORT_START + i * MDCT_NS + j] += tmpShort[j];
      }
    } else {
      for (let b = 0; b < NBANDS; b++) E0b[b] = decKValue(r, km, dm);
      for (let k = 0; k < NB; k++) {
        const q = unzigzag(decKValue(r, km, dm));
        const b = bandOf[k];
        const bits = Math.min(14, bitsB[b] + boost);
        X[k] = bits === 0 ? 0 : q * Math.pow(2, E0b[b] - bits);
      }
      imdctFrameWin(X, buf, type === 1 ? WIN_START : type === 3 ? WIN_STOP : WIN_FN);
    }
    if (f > 0) {
      const base = (f - 1) * NB;
      for (let i = 0; i < NB; i++) {
        const m = base + i;
        if (m < n) out[m] = Math.max(-32768, Math.min(32767, Math.round(tail[i] + buf[i])));
      }
    }
    for (let i = 0; i < NB; i++) tail[i] = buf[NB + i];
  }
  const fade = Math.min(240, n >> 1);
  for (let i = 0; i < fade; i++) {
    out[i] = Math.round(out[i] * i / fade);
    out[n - 1 - i] = Math.round(out[n - 1 - i] * i / fade);
  }
  void sampleRate;
  return out;
}

export function decodeAudio3(stream: string[]): Int16Array {
  if (stream[0] !== AT3_MAGIC) throw new Error(`AT3 magic 不符: ${stream[0]}（版本 ${fromBalancedTernary(stream[1])}）`);
  const version = fromBalancedTernary(stream[1]);
  if (version === 3) return decodeAudio3V3(stream);
  const sampleRate = srFromCode(fromBalancedTernary(stream[2]));
  const n = fromBalancedTernary(stream[3]) + 9842 * fromBalancedTernary(stream[4]);
  const payload = stream.slice(5);
  const bits = cellsToBits(payload, payload.length * 99);
  const r = new BitACReader(bitsToBytes(bits));
  const { km, dm } = makeKModels();

  const bitsB: number[] = [];
  for (let b = 0; b < NBANDS; b++) bitsB.push(unzigzag(decKValue(r, km, dm)));

  const F = Math.ceil(n / NB);
  const frames = F + 1;
  const out = new Int16Array(n);
  const X = new Float64Array(NB);
  const buf = new Float64Array(WIN);
  const tail = new Float64Array(NB);      // 上一帧加窗 IMDCT 的后半（TDAC 交叠相加）
  const E0b = new Int32Array(NBANDS);
  for (let f = 0; f < frames; f++) {
    const boost = decKValue(r, km, dm);
    for (let b = 0; b < NBANDS; b++) E0b[b] = decKValue(r, km, dm);
    for (let k = 0; k < NB; k++) {
      const q = unzigzag(decKValue(r, km, dm));
      const bits = Math.min(14, bitsB[bandOf[k]] + boost);
      X[k] = bits === 0 ? 0 : q * Math.pow(2, E0b[bandOf[k]] - bits);
    }
    imdctFrame(X, buf);
    // 结算输出块 f−1：out[(f−1)·N + i] = tail（= ô_{f−1}[N+i]）+ buf[i]（= ô_f[i]）
    if (f > 0) {
      const base = (f - 1) * NB;
      for (let i = 0; i < NB; i++) {
        const m = base + i;
        if (m < n) out[m] = Math.max(-32768, Math.min(32767, Math.round(tail[i] + buf[i])));
      }
    }
    for (let i = 0; i < NB; i++) tail[i] = buf[NB + i];
  }
  /* 边缘淡入淡出 5ms：抹掉开头/结尾未被音乐掩蔽的量化噪声露头（用户实测的开头一声） */
  const fade = Math.min(240, n >> 1);
  for (let i = 0; i < fade; i++) {
    out[i] = Math.round(out[i] * i / fade);
    out[n - 1 - i] = Math.round(out[n - 1 - i] * i / fade);
  }
  void sampleRate;
  return out;
}
