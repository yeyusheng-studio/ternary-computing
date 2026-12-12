/**
 * verify220：AT3 v3 长短窗切换（首个正式码流版本）
 *
 * 验证：
 * 1. v3 码流可解码、round-trip SNR 达标
 * 2. 攻击检测真的插入了 START/SHORT/STOP 序列
 * 3. 同一段瞬态音频，v3 的预回声明显低于 v2
 * 4. v2 旧码流仍能解码（向后兼容）
 *
 * 窗序列：0=LONG 1=START 2=SHORT 3=STOP
 */

import { encodeAudio3, encodeAudio3V3, decodeAudio3 } from "./dist/core/ternaryAudio3.js";

const SR = 48000;
const TOTAL = 48000;
const CLICK = 24000;
const PRE_N = 480;

function buildSignal() {
  const x = new Float64Array(TOTAL);
  for (let i = 0; i < TOTAL; i++) x[i] = 0.05 * Math.sin(2 * Math.PI * 440 * i / SR);
  for (let k = 0; k < 8; k++) x[CLICK + k] += 0.9 * Math.exp(-k / 2.5) * (k % 2 === 0 ? 1 : -1);
  const pcm = new Int16Array(TOTAL);
  for (let i = 0; i < TOTAL; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767)));
  return { x, pcm };
}

function metrics(dec, x) {
  let errPre = 0, clickE = 0, sigAll = 0, errAll = 0;
  for (let i = CLICK - PRE_N; i < CLICK; i++) {
    const y = dec[i] / 32767;
    errPre += (y - x[i]) ** 2;
  }
  for (let i = CLICK - 32; i < CLICK + 32; i++) clickE += x[i] * x[i];
  for (let i = 4800; i < TOTAL - 4800; i++) {
    const y = dec[i] / 32767;
    sigAll += x[i] * x[i];
    errAll += (y - x[i]) ** 2;
  }
  return { preDb: 10 * Math.log10(errPre / clickE), snrDb: 10 * Math.log10(sigAll / errAll) };
}

const { x, pcm } = buildSignal();

const v2 = encodeAudio3(pcm, SR);
const d2 = decodeAudio3(v2.stream);
const m2 = metrics(d2, x);

const v3 = encodeAudio3V3(pcm, SR);
const d3 = decodeAudio3(v3.stream);
const m3 = metrics(d3, x);

const counts = [0, 0, 0, 0];
for (const t of v3.windowTypes) counts[t]++;
const names = ["LONG", "START", "SHORT", "STOP"];
console.log("== AT3 v3 长短窗（1s，0.5s 处脉冲串）==");
console.log(`  v2: ${v2.kbps.toFixed(0)} kbps · 预回声 ${m2.preDb.toFixed(1)} dB · SNR ${m2.snrDb.toFixed(1)} dB`);
console.log(`  v3: ${v3.kbps.toFixed(0)} kbps · 预回声 ${m3.preDb.toFixed(1)} dB · SNR ${m3.snrDb.toFixed(1)} dB`);
console.log(`  窗类型: ${names.map((n, i) => `${n}=${counts[i]}`).join(" · ")}`);

let pass = 0, fail = 0;
const check = (name, cond, d = "") => {
  if (cond) { pass++; console.log(`  ✅ ${name}${d ? " " + d : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${d ? " " + d : ""}`); }
};

check("v3 round-trip SNR ≥ 20 dB", m3.snrDb >= 20, `${m3.snrDb.toFixed(1)} dB`);
check("v2 旧码流仍可解码", m2.snrDb >= 20, `${m2.snrDb.toFixed(1)} dB`);
check("v3 插入了 START/SHORT/STOP", counts[1] > 0 && counts[2] > 0 && counts[3] > 0, `START=${counts[1]} SHORT=${counts[2]} STOP=${counts[3]}`);
check("v3 预回声比 v2 低 ≥ 3 dB", m2.preDb - m3.preDb >= 3, `${m2.preDb.toFixed(1)} → ${m3.preDb.toFixed(1)} dB`);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);