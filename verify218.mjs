/**
 * verify218：AT3 长短窗权衡探针（不改格式）
 *
 * 目的：在实现"长短窗切换"之前，先量化两个事实：
 *   1. MDCT 的系数率与窗长无关（每帧 N 系数 / 跳 N 样本 = 1 系数/样本），
 *      所以短窗不是"多花码率"，代价在频域分辨率（编码效率），收益在时域分辨率（预回声）。
 *   2. 同一段带瞬态的音频、同样的比特/系数：
 *      长窗（N=256）预回声拖尾 ≈ 5.3ms 量级；短窗（N=64）≈ 1.3ms 量级。
 *
 * 这不是最终方案，是给"跨形状过渡窗"提供数据依据：
 *   - 短窗能把预回声能量压多少？
 *   - 稳态段长窗的 SNR 优势有多大？
 *   - 若只在瞬态帧切短窗，码率/复杂度代价是否可接受？
 *
 * 本探针不碰 ternaryAudio3.ts，不产生新码流格式。
 */

import { encodeAudio3, decodeAudio3 } from "./dist/core/ternaryAudio3.js";

const SR = 48000;
const DUR = 1.0;                       // 秒
const TOTAL = Math.round(SR * DUR);
const CLICK = Math.round(SR * 0.5);    // 0.5s 处一次瞬态
const PRE_MS = 10;                      // 预回声观察窗
const PRE_N = Math.round(SR * PRE_MS / 1000);

function buildSignal() {
  const x = new Float64Array(TOTAL);
  // 背景：440Hz 弱正弦（稳态段，用于看频域分辨率）
  for (let i = 0; i < TOTAL; i++) x[i] = 0.05 * Math.sin(2 * Math.PI * 440 * i / SR);
  // 瞬态：0.5s 处一个短脉冲串（8 个样本，指数衰减）
  for (let k = 0; k < 8; k++) {
    const i = CLICK + k;
    if (i < TOTAL) x[i] += 0.9 * Math.exp(-k / 2.5) * (k % 2 === 0 ? 1 : -1);
  }
  return x;
}

function makeTables(N) {
  const WIN = 2 * N;
  const cos = new Float64Array(WIN * N);
  for (let k = 0; k < N; k++)
    for (let n = 0; n < WIN; n++)
      cos[k * WIN + n] = Math.cos((Math.PI / N) * (n + N / 2 + 0.5) * (k + 0.5));
  const win = new Float64Array(WIN);
  for (let n = 0; n < WIN; n++) win[n] = Math.sin((Math.PI / WIN) * (n + 0.5));
  return { N, WIN, cos, win };
}

function mdct(x, t) {
  const { N, WIN, cos, win } = t;
  const out = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    let s = 0;
    for (let n = 0; n < WIN; n++) s += x[n] * win[n] * cos[k * WIN + n];
    out[k] = s;
  }
  return out;
}

function imdct(X, t) {
  const { N, WIN, cos, win } = t;
  const out = new Float64Array(WIN);
  for (let n = 0; n < WIN; n++) {
    let s = 0;
    for (let k = 0; k < N; k++) s += X[k] * cos[k * WIN + n];
    out[n] = (s * 2 / N) * win[n];
  }
  return out;
}

function entropyBits(vals) {
  const hist = new Map();
  for (const v of vals) hist.set(v, (hist.get(v) || 0) + 1);
  let H = 0;
  const n = vals.length;
  for (const c of hist.values()) { const p = c / n; H -= p * Math.log2(p); }
  return H;
}

function run(N, bits) {
  const t = makeTables(N);
  const x = buildSignal();
  const frames = Math.ceil(TOTAL / N) + 1;

  // 第一遍：MDCT + 全局量化步长（按最大系数定标，bits 比特/系数）
  const coefs = new Float64Array(frames * N);
  let maxAbs = 0;
  const bufIn = new Float64Array(2 * N);
  for (let f = 0; f < frames; f++) {
    const base = f * N - N;
    for (let j = 0; j < 2 * N; j++) {
      const idx = base + j;
      bufIn[j] = idx >= 0 && idx < TOTAL ? x[idx] : 0;
    }
    const X = mdct(bufIn, t);
    for (let k = 0; k < N; k++) {
      coefs[f * N + k] = X[k];
      maxAbs = Math.max(maxAbs, Math.abs(X[k]));
    }
  }
  const levels = Math.pow(2, bits - 1) - 1;
  const q = maxAbs / levels;

  // 第二遍：量化 + IMDCT + 交叠相加
  const out = new Float64Array(TOTAL);
  const tail = new Float64Array(N);
  const Xq = new Float64Array(N);
  const steadyVals = [];
  let nonzero = 0, totalCoef = 0;
  for (let f = 0; f < frames; f++) {
    for (let k = 0; k < N; k++) {
      const u = Math.round(coefs[f * N + k] / q);
      const xq = u * q;
      Xq[k] = xq;
      totalCoef++;
      if (u !== 0) nonzero++;
      const tSec = (f * N) / SR;
      if (tSec >= 0.2 && tSec < 0.4) steadyVals.push(u);
    }
    const buf = imdct(Xq, t);
    if (f > 0) {
      const base = (f - 1) * N;
      for (let i = 0; i < N; i++) {
        const m = base + i;
        if (m < TOTAL) out[m] = tail[i] + buf[i];
      }
    }
    for (let i = 0; i < N; i++) tail[i] = buf[N + i];
  }

  // 误差与指标
  let errAll = 0, sigAll = 0;
  for (let i = 2 * N; i < TOTAL - 2 * N; i++) {
    const e = out[i] - x[i];
    errAll += e * e;
    sigAll += x[i] * x[i];
  }
  let errPre = 0;
  for (let i = Math.max(0, CLICK - PRE_N); i < CLICK; i++) errPre += (out[i] - x[i]) ** 2;
  let clickE = 0;
  for (let i = CLICK - 32; i < CLICK + 32; i++) clickE += x[i] * x[i];

  // 稳态段（0.2~0.4s）SNR：看频域分辨率
  let sigSteady = 0, errSteady = 0;
  for (let i = Math.round(0.2 * SR); i < Math.round(0.4 * SR); i++) {
    sigSteady += x[i] * x[i];
    errSteady += (out[i] - x[i]) ** 2;
  }

  const preDb = 10 * Math.log10(errPre / clickE);
  const snrDb = 10 * Math.log10(sigAll / errAll);
  const steadyDb = 10 * Math.log10(sigSteady / errSteady);
  return { N, bits, q, preDb, snrDb, steadyDb, coefRate: frames * N / DUR,
    entropy: entropyBits(steadyVals), nonzeroRatio: nonzero / totalCoef };
}

/* TDAC 无损 sanity：量化步长取 0（不量化）时应几乎无误差 */
function tdacError(N) {
  const t = makeTables(N);
  const x = buildSignal();
  const frames = Math.ceil(TOTAL / N) + 1;
  const out = new Float64Array(TOTAL);
  const tail = new Float64Array(N);
  const bufIn = new Float64Array(2 * N);
  for (let f = 0; f < frames; f++) {
    const base = f * N - N;
    for (let j = 0; j < 2 * N; j++) {
      const idx = base + j;
      bufIn[j] = idx >= 0 && idx < TOTAL ? x[idx] : 0;
    }
    const X = mdct(bufIn, t);
    const buf = imdct(X, t);
    if (f > 0) {
      const b = (f - 1) * N;
      for (let i = 0; i < N; i++) {
        const m = b + i;
        if (m < TOTAL) out[m] = tail[i] + buf[i];
      }
    }
    for (let i = 0; i < N; i++) tail[i] = buf[N + i];
  }
  let maxErr = 0;
  for (let i = 2 * N; i < TOTAL - 2 * N; i++) maxErr = Math.max(maxErr, Math.abs(out[i] - x[i]));
  return maxErr;
}

console.log("== AT3 长短窗权衡探针（N=256 vs N=64，8 bit/系数）==");
console.log("  信号：440Hz 弱正弦 + 0.5s 处 8 样本脉冲串；48kHz / 1s\n");

const errLong = tdacError(256);
const errShort = tdacError(64);
console.log(`  TDAC sanity: N=256 max|err|=${errLong.toExponential(2)} · N=64 max|err|=${errShort.toExponential(2)}`);
if (errLong > 1e-6 || errShort > 1e-6) {
  console.error("  ❌ TDAC 无损重建失败，探针无效");
  process.exit(1);
}
console.log("  ✅ TDAC 无损重建（两种窗长）\n");

const long = run(256, 8);
const short = run(64, 8);

/* 当前 AT3 v2 基线：攻击帧 +2bit + 注水分配，看它的预回声离短窗还有多远 */
function at3Baseline() {
  const x = buildSignal();
  const pcm = new Int16Array(TOTAL);
  for (let i = 0; i < TOTAL; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767)));
  const enc = encodeAudio3(pcm, SR);
  const dec = decodeAudio3(enc.stream);
  let errPre = 0, clickE = 0;
  for (let i = CLICK - PRE_N; i < CLICK; i++) {
    const y = dec[i] / 32767;
    errPre += (y - x[i]) ** 2;
  }
  for (let i = CLICK - 32; i < CLICK + 32; i++) clickE += x[i] * x[i];
  let sigAll = 0, errAll = 0;
  for (let i = 4800; i < TOTAL - 4800; i++) {
    const y = dec[i] / 32767;
    sigAll += x[i] * x[i];
    errAll += (y - x[i]) ** 2;
  }
  return { kbps: enc.kbps, preDb: 10 * Math.log10(errPre / clickE), snrDb: 10 * Math.log10(sigAll / errAll) };
}
const at3 = at3Baseline();

const fmt = (o) => `N=${String(o.N).padStart(3)} · 系数率 ${o.coefRate.toFixed(0)}/s · 预回声 ${o.preDb.toFixed(1)}dB · 全曲SNR ${o.snrDb.toFixed(1)}dB · 稳态SNR ${o.steadyDb.toFixed(1)}dB · 稳态熵 ${o.entropy.toFixed(2)}bit/系数 · 非零率 ${(o.nonzeroRatio * 100).toFixed(1)}%`;
console.log("  " + fmt(long));
console.log("  " + fmt(short));
console.log(`  AT3 v2  · ${at3.kbps.toFixed(0)} kbps · 预回声 ${at3.preDb.toFixed(1)}dB · 全曲SNR ${at3.snrDb.toFixed(1)}dB`);
console.log(`\n  短窗相对长窗：预回声 ${(short.preDb - long.preDb).toFixed(1)}dB（负=更小）· 稳态SNR ${(short.steadyDb - long.steadyDb).toFixed(1)}dB（正=更好）`);

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
};
check("短窗预回声低于长窗", short.preDb < long.preDb, `${short.preDb.toFixed(1)} < ${long.preDb.toFixed(1)} dB`);
check("长窗稳态系数量化熵更低（频域聚集，熵编码更省）", long.entropy < short.entropy, `${long.entropy.toFixed(2)} < ${short.entropy.toFixed(2)} bit/系数`);
check("两种窗长系数率相同（MDCT 系数率与窗长无关）", Math.abs(long.coefRate - short.coefRate) / long.coefRate < 0.01, `${long.coefRate.toFixed(0)} vs ${short.coefRate.toFixed(0)}`);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  结论：短窗以稳态编码效率换瞬态时域分辨率；只在攻击帧切短窗才划算。");
process.exit(fail === 0 ? 0 : 1);