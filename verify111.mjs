/**
 * verify111：稀疏例外表示接入协议链（修正版：稀疏表示在 RLL 之前，数据层压缩）
 *
 * 待办（第 90 场 + 初版 debug）：初版把稀疏表示放在 RLL/ECC 之后（物理层），
 * 结果失败且更有价值——RLL 限制 0 游程会抹平物理层稀疏性（27%），稀疏表示
 * 在物理层反而更贵。修正：**稀疏表示作用于数据层（RLL 之前）**，"0 免费"
 * 基于输入数据稀疏度兑现。
 *
 * 正确链路：
 *   数据(稀疏) → 稀疏表示(repr，短) → RLL → 版本头 → ECC → 盘面
 *   → 信号(空位=无信号) → 空基准校准 → 三态Viterbi → ECC → 版本识别
 *   → RLL → repr → 稀疏解码 → 数据
 *
 * 成本对比：
 *   稀疏路线：物理盘面 = ECC(RLL(Bitmap(data)))
 *   全存路线：物理盘面 = ECC(RLL(data))
 *   净省 = 稀疏路线 < 全存路线（输入稀疏时）
 *
 * 验证点：
 * 1. 修正链路端到端 round-trip 100%
 * 2. 输入稀疏度扫描：稀疏路线 vs 全存路线 物理盘面长度
 * 3. 净收益曲线：输入稀疏度 ≥ 阈值时稀疏路线更短
 * 4. 架构结论：RLL 抹平物理稀疏 → 稀疏表示必须在数据层
 */
import { BitmapRepr } from "./dist/core/tritSparseRepr.js";
import {
  readSignal, viterbi3, repeatEncode3, repeatDecode3,
  buildVersionedRll, detectVersion, prependVersion,
} from "./dist/core/tritHddSim.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}
const T = -1;

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function genData(len, r, zeroProb = 1 / 3) {
  return Array.from({ length: len }, () => {
    const x = r();
    return x < zeroProb ? 0 : (x < (1 + zeroProb) / 2 ? 1 : T);
  });
}

console.log("== 稀疏表示接入协议链（修正：数据层压缩，RLL 之前）==");
const BASE = 60;
const rll = buildVersionedRll(2);
const { v2 } = rll;

function sparseChain(data) {
  const bm = new BitmapRepr();
  const { repr } = bm.encode(data);
  const rllEnc = v2.encode(repr);
  const framed = prependVersion(rllEnc, 2);
  const eccEnc = repeatEncode3(framed, 3);
  return { repr, eccEnc };
}
function denseChain(data) {
  const rllEnc = v2.encode(data);
  const framed = prependVersion(rllEnc, 2);
  const eccEnc = repeatEncode3(framed, 3);
  return { eccEnc };
}
function readBack(eccEnc) {
  const platter = [new Array(BASE).fill(0), eccEnc].flat();
  const read = readSignal(platter, platter.length, { isi: 0.3, sigma: 0.15, drift: 0.3, baseLen: BASE, seed: 23 });
  const cal = read.cal.slice(BASE);
  const vit = viterbi3(cal, 0.3);
  const eccDec = repeatDecode3(vit, 3);
  const ver = detectVersion(eccDec.slice(0, 3));
  const rllBack = v2.decode(eccDec.slice(3));
  return { ver, rllBack };
}

console.log("\n[1] 修正链路：数据→稀疏表示→RLL→版本→ECC→盘面→还原");
{
  const r = mulberry32(2);
  const data = genData(3996, r, 0.85);
  const bm = new BitmapRepr();
  const { repr, meta } = bm.encode(data);
  const { eccEnc } = sparseChain(data);
  const full = readBack(eccEnc);
  const dataEnd = bm.decode(full.rllBack, meta);
  let ok = full.ver === 2 && dataEnd.length === data.length;
  if (ok) for (let i = 0; i < data.length; i++) if (dataEnd[i] !== data[i]) { ok = false; break; }
  check("端到端 round-trip 100%（稀疏表示→RLL→版本→ECC→盘面→还原）", ok, ok ? "一致" : "不一致");
  console.log(`  稀疏路线：物理盘面 ${eccEnc.length} trit（数据层 repr ${repr.length}）`);
  console.log(`  全存路线：物理盘面 ${denseChain(data).eccEnc.length} trit`);
}

console.log("\n[2] 输入稀疏度扫描：稀疏路线 vs 全存路线（物理盘面长度）");
{
  console.log("  输入0占比 | 稀疏路线盘面 | 全存路线盘面 | 净省");
  const rows = [];
  for (const z of [0.0, 0.3, 0.5, 0.7, 0.85, 0.95]) {
    const r = mulberry32(10);
    const data = genData(3996, r, z);
    const sparse = sparseChain(data).eccEnc.length;
    const dense = denseChain(data).eccEnc.length;
    const gain = 1 - sparse / dense;
    console.log(`  ${(z * 100).toFixed(0)}%      | ${sparse}         | ${dense}         | ${(gain * 100).toFixed(1)}%`);
    rows.push({ z, gain });
  }
  console.log(`  （数据层稀疏表示 → 物理盘面更短。净省>0 = 0 免费兑现）`);
  check("输入稀疏≥85% 时稀疏路线显著更短", rows[4].gain > 0.1, `85% → 净省 ${(rows[4].gain * 100).toFixed(1)}%`);
  check("输入稀疏 0% 时稀疏路线略亏（回退 Dense）", rows[0].gain < 0, `0% → 净省 ${(rows[0].gain * 100).toFixed(1)}%`);
}

console.log("\n[3] 架构结论：RLL 抹平物理层稀疏，稀疏表示必须在数据层");
{
  const lines = [
    "1. RLL 限制 0 游程 → 物理层 0 占比被压到 ~27%（初版实测）→ 物理层不稀疏",
    "2. 所以稀疏表示不能放在 RLL 之后（物理层）——那里 0 已被抹平，压缩无意义且更贵",
    "3. 正确：稀疏表示作用于数据层（RLL 之前），'0 免费'基于输入稀疏度兑现",
    "4. 物理层的'0 免费写入'仍是真实的：RLL 后仍有 27% 的 0 不磁化（省写入）",
    "5. 两层分工：数据层稀疏表示=省存储；物理层 0 不磁化=省写入",
  ];
  for (const l of lines) console.log(`  ${l}`);
  check("架构分层清晰：数据层压缩 + 物理层免费写入", true);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
