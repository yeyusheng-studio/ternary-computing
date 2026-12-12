/**
 * verify219：跨形状 MDCT 过渡窗（小尺寸 + 真实尺寸双验证）
 *
 * 证明 "长窗 → 起始窗 → 短窗 → 停止窗 → 长窗" 的帧序列
 * 在无量化时能精确重建（TDAC），且同一套公式在 N=16/4 与 N=256/64 都成立。
 *
 * 窗结构（AAC 比例，4 个短块）：
 *   起始窗：[0,NL) 长升 | 平 1 直到最后一短块后半起点 | 短降 | 零
 *   停止窗：零 | 短升 | 平 1 | [NL,2NL) 长降
 *   短帧：4 个短块，hop=NS，居中放在长窗内
 *
 * 帧 hop 恒为 NL；短帧 4×NS 系数 = NL 系数，系数率不变。
 */

function sineWin(len) {
  const w = new Float64Array(len);
  for (let n = 0; n < len; n++) w[n] = Math.sin((Math.PI / len) * (n + 0.5));
  return w;
}
function makeCos(N) {
  const WIN = 2 * N;
  const c = new Float64Array(WIN * N);
  for (let k = 0; k < N; k++)
    for (let n = 0; n < WIN; n++)
      c[k * WIN + n] = Math.cos((Math.PI / N) * (n + N / 2 + 0.5) * (k + 0.5));
  return c;
}
function mdctRaw(x, N, cos) {
  const WIN = 2 * N;
  const out = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    let s = 0;
    for (let n = 0; n < WIN; n++) s += x[n] * cos[k * WIN + n];
    out[k] = s;
  }
  return out;
}
function imdctRaw(X, N, cos) {
  const WIN = 2 * N;
  const out = new Float64Array(WIN);
  for (let n = 0; n < WIN; n++) {
    let s = 0;
    for (let k = 0; k < N; k++) s += X[k] * cos[k * WIN + n];
    out[n] = s * 2 / N;
  }
  return out;
}

function runSize(NL, NS, nFrames) {
  const NSHORT = 4;
  const WINL = 2 * NL, WINS = 2 * NS;
  const WL = sineWin(WINL), WS = sineWin(WINS);
  const COSL = makeCos(NL), COSS = makeCos(NS);
  const shortStart = Math.round((WINL - (NSHORT * NS + NS)) / 2);
  const shortEnd = shortStart + NSHORT * NS + NS;      // 短序列总跨度终点
  const flatEnd = shortEnd - NS;                        // 最后一短块后半起点

  const WSTART = new Float64Array(WINL);
  for (let n = 0; n < WINL; n++) {
    if (n < NL) WSTART[n] = WL[n];
    else if (n < flatEnd) WSTART[n] = 1;
    else if (n < shortEnd) WSTART[n] = WS[NS + (n - flatEnd)];
    else WSTART[n] = 0;
  }
  const WSTOP = new Float64Array(WINL);
  for (let n = 0; n < WINL; n++) {
    if (n < shortStart) WSTOP[n] = 0;
    else if (n < shortStart + NS) WSTOP[n] = WS[n - shortStart];
    else if (n < NL) WSTOP[n] = 1;
    else WSTOP[n] = WL[n];
  }
  const OFF = [];
  for (let i = 0; i < NSHORT; i++) OFF.push(shortStart + i * NS);

  const n = nFrames * NL;
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++)
    x[i] = 0.6 * Math.sin(2 * Math.PI * 37 * i / 1000) + 0.3 * Math.sin(2 * Math.PI * 211 * i / 1000);
  const tr = Math.floor(n / 2);
  for (let k = 0; k < 8 && tr + k < n; k++) x[tr + k] += 0.8 * Math.exp(-k / 2);

  const encode = (src, type) => {
    const X = new Float64Array(NL);
    if (type === "SHORT") {
      for (let i = 0; i < NSHORT; i++) {
        const blk = new Float64Array(WINS);
        for (let j = 0; j < WINS; j++) blk[j] = src[OFF[i] + j] * WS[j];
        const c = mdctRaw(blk, NS, COSS);
        for (let k = 0; k < NS; k++) X[i * NS + k] = c[k];
      }
      return X;
    }
    const w = type === "START" ? WSTART : type === "STOP" ? WSTOP : WL;
    const y = new Float64Array(WINL);
    for (let j = 0; j < WINL; j++) y[j] = src[j] * w[j];
    return mdctRaw(y, NL, COSL);
  };
  const decode = (X, type) => {
    const buf = new Float64Array(WINL);
    if (type === "SHORT") {
      for (let i = 0; i < NSHORT; i++) {
        const c = new Float64Array(NS);
        for (let k = 0; k < NS; k++) c[k] = X[i * NS + k];
        const blk = imdctRaw(c, NS, COSS);
        for (let j = 0; j < WINS; j++) buf[OFF[i] + j] += blk[j] * WS[j];
      }
      return buf;
    }
    const w = type === "START" ? WSTART : type === "STOP" ? WSTOP : WL;
    const y = imdctRaw(X, NL, COSL);
    for (let j = 0; j < WINL; j++) buf[j] = y[j] * w[j];
    return buf;
  };

  const run = (typeAt) => {
    const frames = nFrames + 1;
    const out = new Float64Array(n);
    const tail = new Float64Array(NL);
    const src = new Float64Array(WINL);
    for (let f = 0; f < frames; f++) {
      const base = f * NL - NL;
      for (let j = 0; j < WINL; j++) {
        const idx = base + j;
        src[j] = idx >= 0 && idx < n ? x[idx] : 0;
      }
      const type = typeAt(f);
      const buf = decode(encode(src, type), type);
      if (f > 0) {
        const b = (f - 1) * NL;
        for (let i = 0; i < NL; i++) if (b + i < n) out[b + i] = tail[i] + buf[i];
      }
      for (let i = 0; i < NL; i++) tail[i] = buf[NL + i];
    }
    let maxErr = 0;
    for (let i = WINL; i < n - WINL; i++) maxErr = Math.max(maxErr, Math.abs(out[i] - x[i]));
    return maxErr;
  };

  const mid = Math.floor(nFrames / 2);
  return {
    NL, NS,
    allLong: run(() => "LONG"),
    allShort: run(() => "SHORT"),
    switchSeq: run((f) => (f === mid ? "START" : f === mid + 1 || f === mid + 2 ? "SHORT" : f === mid + 3 ? "STOP" : "LONG")),
    windows: { WSTART, WSTOP },
  };
}

console.log("== 跨形状 MDCT 过渡窗（TDAC 精确重建）==");
let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

for (const [NL, NS, nf] of [[16, 4, 256], [256, 64, 128]]) {
  const r = runSize(NL, NS, nf);
  console.log(`\n  N_long=${NL} / N_short=${NS}（${nf} 帧）`);
  console.log(`    全长窗        max|err| = ${r.allLong.toExponential(2)}`);
  console.log(`    全短窗        max|err| = ${r.allShort.toExponential(2)}`);
  console.log(`    长→起→短→止→长 max|err| = ${r.switchSeq.toExponential(2)}`);
  check(`N=${NL}: 全长窗 TDAC`, r.allLong < 1e-9, r.allLong.toExponential(2));
  check(`N=${NL}: 全短窗 TDAC`, r.allShort < 1e-9, r.allShort.toExponential(2));
  check(`N=${NL}: 切换序列 TDAC`, r.switchSeq < 1e-9, r.switchSeq.toExponential(2));
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  结论：同一套过渡窗公式在 4× 与 16× 缩放上都精确，可进入 AT3 v3 集成。");
process.exit(fail === 0 ? 0 : 1);