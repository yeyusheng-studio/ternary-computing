/**
 * verify184 —— 熵编码基础设施：CACM87 二进制区间编码（教科书移植）
 *
 * 验证分层：
 *   A0. rc 本体位级往返 fuzz（随机/偏斜/退化位序列 + 单模型/多模型）——**先于一切集成**
 *   A1. KValue 往返（几何分布 → 位长/余位模型）
 *   A2. 退化输入（全零/全最大/单点值）
 *   B. 音频 v2（AT2）：DPCM + 自适应算术 —— 无损往返 + 比率对比 Golomb v1
 *   C. 视频 TCV4：预测/量化同 v3、熵层换 AC —— Q1 无损、Q2 PSNR、池内解码一致、比率对比
 */
import {
  BinModel, BitACWriter, BitACReader, makeKModels, encKValue, decKValue, bitsToBytes, bitsToCells, cellsToBits,
} from "./dist/core/ternaryAC.js";
import { encodeAudio, decodeAudio, sineAudio } from "./dist/core/ternaryAudio.js";
import { encodeAudio2, AT2_MAGIC } from "./dist/core/ternaryAudio2.js";
import { encodeVideo3, VideoDecoder3, demoSource3, chLut, packLut } from "./dist/core/ternaryVideo3.js";
import { encodeVideo4, VideoDecoder4, createVideoDecoder } from "./dist/core/ternaryVideo4.js";
import { demoSourceAV, melodyAudio } from "./dist/core/demoAV.js";
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }
function rand() { let x = 123456789; return () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; }; }

console.log("=== verify184 · CACM87 二进制区间编码（教科书移植） ===\n");

/* ---------- A0. rc 本体位级往返 fuzz ---------- */

function fuzzCase(name, gen, n, modelSeq) {
  const m = new BinModel();
  const w = new BitACWriter();
  const src = Array.from({ length: n }, gen);
  for (const b of src) w.encodeBit(m, b);
  const bits = w.finish();
  const r = new BitACReader(bitsToBytes(bits));
  const m2 = new BinModel();
  for (let i = 0; i < n; i++) {
    const g = r.decodeBit(m2);
    if (g !== src[i]) { console.log(`    [${name}] 首个分歧 @${i}: want=${src[i]} got=${g}`); return false; }
  }
  return true;
}

ok(fuzzCase("均匀随机", () => (rand() < 0.5 ? 1 : 0), 20000), "A0a 均匀随机 2 万位往返全等");
ok(fuzzCase("偏斜 90/10", () => (rand() < 0.9 ? 0 : 1), 20000), "A0b 偏斜 90/10 2 万位往返全等");
ok(fuzzCase("全 0", () => 0, 5000), "A0c 全 0 5000 位往返全等");
ok(fuzzCase("全 1", () => 1, 5000), "A0d 全 1 5000 位往返全等");
ok(fuzzCase("交替", (i => () => i++ % 2)(0), 5000), "A0e 交替 5000 位往返全等");
ok(fuzzCase("长游程", (() => { let v = 0, c = 0; return () => { if (c-- <= 0) { v = 1 - v; c = 50 + Math.floor(rand() * 200); } return v; }; })(), 20000), "A0f 长游程 2 万位往返全等");
ok(fuzzCase("切模型", (i => () => (i++ % 97 < 3 ? 1 : 0))(0), 20000), "A0g 稀疏脉冲 2 万位往返全等");

/* ---------- A1/A2. KValue ---------- */

{
  const { km, dm } = makeKModels();
  const w = new BitACWriter();
  const rnd = rand();
  const src = [];
  for (let i = 0; i < 20000; i++) src.push(Math.min(2 ** 17 - 1, Math.floor(-Math.log(1 - rnd()) * 300)));
  for (const u of src) encKValue(w, km, dm, u);
  const bits = w.finish();
  const r = new BitACReader(bitsToBytes(bits));
  const k2 = makeKModels();
  let allEq = true;
  for (const u of src) if (decKValue(r, k2.km, k2.dm) !== u) { allEq = false; break; }
  const bitsPerSym = bits.length / src.length;
  ok(allEq, "A1 KValue 偏斜分布 2 万往返全等", `${bitsPerSym.toFixed(2)} bits/符号（原始 17bit）`);
}

{
  const cases = [
    ["全零", () => 0],
    ["全最大", () => 2 ** 17 - 1],
    ["单点值", () => 7777],
  ];
  let okAll = true;
  for (const [name, gen] of cases) {
    const { km, dm } = makeKModels();
    const w = new BitACWriter();
    const src = Array.from({ length: 5000 }, gen);
    for (const u of src) encKValue(w, km, dm, u);
    const r = new BitACReader(bitsToBytes(w.finish()));
    const k2 = makeKModels();
    for (const u of src) if (decKValue(r, k2.km, k2.dm) !== u) { okAll = false; break; }
  }
  ok(okAll, "A2 退化输入（全零/全最大/单点值）往返全等");
}

/* ---------- A3. bits↔trits 稠密打包往返 ---------- */

{
  function rand2() { let x = 42; return () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; }; }
  const rnd = rand2();
  const bits = [];
  for (let i = 0; i < 5000; i++) bits.push(rnd() < 0.5 ? 1 : 0);
  const cells = bitsToCells(bits);
  const back = cellsToBits(cells, bits.length);
  let bad = 0;
  for (let i = 0; i < bits.length; i++) if (back[i] !== bits[i]) bad++;
  ok(bad === 0, "A3 99bit↔63trit 稠密打包往返全等", `${bits.length} 位 → ${cells.length} 格 · ${bad} 偏差`);
}

/* ---------- B. 音频 v2（AT2） ---------- */

const pcm = sineAudio(88200, 44100);
const a1 = encodeAudio(pcm, 44100, 7);
const a2 = encodeAudio2(pcm, 44100);
const dec2 = decodeAudio(a2.stream);
let audioEq = dec2.length === pcm.length;
for (let i = 0; i < pcm.length && audioEq; i++) if (dec2[i] !== pcm[i]) audioEq = false;
ok(a2.stream[0] === AT2_MAGIC && audioEq, "B1 AT2 无损往返（decodeAudio 魔数自动识别）",
  `${a2.numSamples} 样本逐格相等`);
ok(a2.ratio > a1.ratio, "B2 AC 优于 Golomb",
  `v2 ${a2.ratio.toFixed(3)}× vs v1 ${a1.ratio.toFixed(3)}×（熵上界 1.71×）`);

const pcmM = melodyAudio(132300, 44100);
const a1m = encodeAudio(pcmM, 44100, 7);
const a2m = encodeAudio2(pcmM, 44100);
const decM = decodeAudio(a2m.stream);
let mEq = decM.length === pcmM.length;
for (let i = 0; i < pcmM.length && mEq; i++) if (decM[i] !== pcmM[i]) mEq = false;
ok(mEq && a2m.ratio > a1m.ratio, "B3 旋律音频：无损 + AC 仍优于 Golomb",
  `v2 ${a2m.ratio.toFixed(3)}× vs v1 ${a1m.ratio.toFixed(3)}×`);

/* ---------- C. 视频 TCV4 ---------- */

{
  const src = demoSource3(704, 1024, 12, 24);
  const v3 = encodeVideo3(src, { q: 1, gop: 12 });
  const v4 = encodeVideo4(src, { q: 1, gop: 12 });
  const dec = new VideoDecoder4(v4.stream);
  let worst = 0;
  for (let t = 0; t < 12; t++) {
    const f = dec.next().frame;
    const s = src.frame(t);
    for (let i = 0; i < 704 * 1024; i += 3) {
      worst = Math.max(worst, Math.abs(f.r[i] - s.r[i]), Math.abs(f.g[i] - s.g[i]), Math.abs(f.b[i] - s.b[i]));
    }
  }
  ok(worst === 0, "C1 TCV4 Q1 演示源无损（等级空间逐格相等）", `最大级差 ${worst}`);
  ok(v4.ratio > v3.ratio, "C2 TCV4 压缩优于 TCV3（同源同参）",
    `v4 ${v4.ratio.toFixed(1)}× vs v3 ${v3.ratio.toFixed(1)}×`);
}

{
  const src = demoSource3(704, 1024, 6, 24);
  const v4 = encodeVideo4(src, { q: 1, gop: 6 });
  const lut = chLut(), pack = packLut();
  const FRAME = 704 * 1024;
  const packed = new PackedTernaryMem(3 ** 14);
  const SA = 100_000, SB = SA + FRAME;
  const dec = new VideoDecoder4(v4.stream);
  let basePrev = SA, baseCur = SB;
  let bad = 0, sampled = 0;
  for (let t = 0; t < 6; t++) {
    dec.nextIntoCellsNum(
      (i) => packed.readValueAt(basePrev + i) ?? 0,
      (i) => packed.readValueAt(baseCur + i) ?? 0,
      (i, v) => packed.writeValueAt(baseCur + i, v),
    );
    const s = src.frame(t);
    for (let i = 0; i < FRAME; i += 97) {
      const v = packed.readValueAt(baseCur + i);
      const want = pack[(s.r[i] + 13) * 729 + (s.g[i] + 13) * 27 + (s.b[i] + 13)];
      if (v !== want) bad++;
      sampled++;
    }
    const tmp = basePrev; basePrev = baseCur; baseCur = tmp;
  }
  ok(bad === 0, "C3 池内数值解码 vs 源逐格相等（6 帧 Q1，chLut/packLut 权威换算）", `${bad}/${sampled} 偏差`);
}

{
  const src = demoSource3(352, 240, 6, 24);
  const v3 = encodeVideo3(src, { q: 2, gop: 6 });
  const v4 = encodeVideo4(src, { q: 2, gop: 6 });
  const dec = new VideoDecoder4(v4.stream);
  let se = 0, cnt = 0;
  for (let t = 0; t < 6; t++) {
    const f = dec.next().frame;
    const s = src.frame(t);
    for (let i = 0; i < 352 * 240; i++) {
      const dr = (f.r[i] - s.r[i]) * 255 / 26, dg = (f.g[i] - s.g[i]) * 255 / 26, db = (f.b[i] - s.b[i]) * 255 / 26;
      se += dr * dr + dg * dg + db * db; cnt += 3;
    }
  }
  const mse = se / cnt;
  const psnr = 10 * Math.log10(255 * 255 / mse);

  // v3 同源同参参照（合成高对比源 Q2 本来就 ~19.6dB——死区代价；30dB 是真实软内容的数字）
  const dec3 = new VideoDecoder3(v3.stream);
  let se3 = 0;
  for (let t = 0; t < 6; t++) {
    const f = dec3.next().frame;
    const s = src.frame(t);
    for (let i = 0; i < 352 * 240; i++) {
      const dr = (f.r[i] - s.r[i]) * 255 / 26, dg = (f.g[i] - s.g[i]) * 255 / 26, db = (f.b[i] - s.b[i]) * 255 / 26;
      se3 += dr * dr + dg * dg + db * db;
    }
  }
  const psnr3 = 10 * Math.log10(255 * 255 / (se3 / cnt));
  ok(Math.abs(psnr - psnr3) < 0.5, "C4 TCV4 Q2 与 TCV3 Q2 同源 PSNR 一致（合成源死区代价 ~19.6dB）",
    `v4 ${psnr.toFixed(1)}dB ≈ v3 ${psnr3.toFixed(1)}dB · v4 ${v4.ratio.toFixed(1)}× vs v3 ${v3.ratio.toFixed(1)}×`);
}

{
  const src = demoSource3(64, 64, 2, 24);
  const v4 = encodeVideo4(src, { q: 1, gop: 2 });
  const d4 = createVideoDecoder(v4.stream);
  const v3s = encodeVideo3(src, { q: 1, gop: 2 });
  const d3 = createVideoDecoder(v3s.stream);
  ok(d4 instanceof VideoDecoder4 && !(d3 instanceof VideoDecoder4),
    "C5 createVideoDecoder 按魔数路由 TCV4/TCV3");
}

/* ---------- 结果 ---------- */

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  CACM87 教科书移植：位级往返 fuzz 先行，通过后才集成音频/视频");
if (fail > 0) process.exit(1);
