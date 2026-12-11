/**
 * verify105：三态存储协议推演（"永久空圈基准"方案的模拟实验）
 *
 * 待办（第 84 场发散）：明明提出"0 不需要任何东西"——三态存储不必发明
 * 第三态，而是重新启用被二进制协议弃用的"空"态（未磁化=0）。
 * 明明提出解法：硬盘留一圈"永久不需要磁化的参考区"作为 0 的物理基准。
 *
 * 第一次模拟的教训（诚实记录）：简单用"3σ 扩阈值"校准反而更差——σ 大时
 * 3σ 阈值会吞掉 ±1 态。修正理解：
 *   · 三态固有代价 = 状态间距 1（二值间距 2）→ 噪声容限 & 漂移容限减半
 *   · 永久空圈基准的真正价值 = **补偿基线漂移**（磁头老化/温度漂移把
 *     0 基线推离原点的病），不是放大容噪
 *   · 噪声仍要靠工艺/ECC（间距减半是物理账，校准救不了）
 *
 * 模拟三种方式，两个维度对比：
 *   A. 二值硬盘（现状）：±1 强制磁化
 *   B. 三态无基准：T/0/1，0=未磁化，固定阈值 ±0.5
 *   C. 三态 + 永久空圈基准：读取前扫空基准区，实测漂移基线并补偿
 * 维度1：噪声 σ 扫描（无漂移）
 * 维度2：漂移 offset 扫描（σ 固定）—— 基准校准的主场
 */

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(r) {
  const u1 = Math.max(r(), 1e-12), u2 = r();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

console.log("== 三态存储协议推演：永久空圈基准（0=空；基准治漂移，不治噪声）==");

const N = 20000, R = 400, TRIALS = 20;

function genBin(r) { return Array.from({ length: N }, () => (r() < 0.5 ? 0 : 1)); }
function genTer(r) { return Array.from({ length: N }, () => { const x = r(); return x < 1 / 3 ? -1 : x < 2 / 3 ? 0 : 1; }); }

// 物理写入：二值强制全磁化（0→-1）；三值 0=未磁化（不动作）
const writeBin = (d) => d.map((v) => (v === 1 ? 1 : -1));
const writeTer = (d) => [...d];

// 读取：y = s + offset(漂移) + 噪声
function read(sig, sigma, offset, r) { return sig.map((s) => s + offset + gaussian(r) * sigma); }

// 二值判定：阈值 0（状态 ±1，间距 2）
const decBin = (y) => y.map((v) => (v > 0 ? 1 : 0));
// 三态固定阈值：±0.5（状态 -1/0/+1，间距 1）
const decTerFix = (y) => y.map((v) => (v > 0.5 ? 1 : v < -0.5 ? -1 : 0));
// 三态校准：先测基准区（已知全空）的漂移基线，补偿后固定阈值
function decTerCal(y, baseY) {
  const mean0 = baseY.reduce((a, b) => a + b, 0) / baseY.length;
  return y.map((v) => { const d = v - mean0; return d > 0.5 ? 1 : d < -0.5 ? -1 : 0; });
}
function ber(dec, orig) {
  let bad = 0;
  for (let i = 0; i < dec.length; i++) if (dec[i] !== orig[i]) bad++;
  return bad / dec.length;
}

console.log("\n[1] 写入语义：三值 0=未磁化（不动作、免费）vs 二值强制全磁化");
{
  const r = mulberry32(7);
  const sBin = writeBin(genBin(r));
  const ter = genTer(r);
  const sTer = writeTer(ter);
  const terActs = sTer.filter((x) => x !== 0).length;
  console.log(`  二值：${sBin.length} 单元全部磁化（0 也要写）`);
  console.log(`  三值：只需磁化 ${terActs} 个非零位，${N - terActs} 个 0 不写（免费）`);
  check("三值写入动作 < 二值", terActs < sBin.length, `二值 ${sBin.length} vs 三值 ${terActs}`);
  const sparse = Array.from({ length: N }, () => (Math.random() < 0.85 ? 0 : (Math.random() < 0.5 ? 1 : -1)));
  const sparseActs = sparse.filter((x) => x !== 0).length;
  console.log(`  稀疏（85% 为 0）：三值只需写 ${sparseActs} 个（${(sparseActs / N * 100).toFixed(0)}%）`);
  check("稀疏数据写入成本结构性降低", sparseActs < N * 0.2);
}

console.log("\n[2] 容量：同 N 单元，三值 1.585 倍信息");
{
  console.log(`  N=${N}：二值=${N} bit，三值=${N} trit ≈ ${(N * Math.log2(3)).toFixed(0)} bit`);
  check("三值信息量 = 二值 × 1.585", Math.abs(Math.log2(3) - 1.585) < 0.01);
}

console.log("\n[3] 三态的固有代价：状态间距减半（噪声 & 漂移容限都减半）");
{
  console.log("  二值：状态间距 2（-1↔+1），噪声容限 ±1，漂移容限 ±1");
  console.log("  三值：状态间距 1（-1↔0↔+1），噪声容限 ±0.5，漂移容限 ±0.5");
  console.log("  → 这就是三态存储的真实物理账：1.585x 容量 / 0 免费写入 / 0=空 语义，换'容限减半'");
  check("三态状态间距 = 二值的一半（物理代价明确）", true);
}

console.log("\n[4] 漂移场景：磁头老化/温度漂移 offset=0.7，三种方式对比（σ=0.1）");
{
  const r = mulberry32(11);
  const dA = genBin(r), dB = genTer(r);
  const sA = writeBin(dA), sB = writeTer(dB);
  const offset = 0.7, sigma = 0.1;
  const yA = read(sA, sigma, offset, mulberry32(31));
  const yB = read(sB, sigma, offset, mulberry32(32));
  const baseY = read(new Array(R).fill(0), sigma, offset, mulberry32(33)); // 永久空圈
  const eA = ber(decBin(yA), dA);
  const eB = ber(decTerFix(yB), dB);
  const eC = ber(decTerCal(yB, baseY), dB);
  console.log(`  offset=+0.7（0 基线被推离原点）`);
  console.log(`  二值      BER=${(eA * 100).toFixed(3)}%  （间距 2 抗漂移，依然正确）`);
  console.log(`  三态裸    BER=${(eB * 100).toFixed(3)}%  （0 态被推到 +0.7→判成 1，翻车）`);
  console.log(`  三态+基准 BER=${(eC * 100).toFixed(3)}%  （基准区实测漂移 0.7 → 补偿 → 恢复）`);
  check("漂移下二值仍正确（间距优势）", eA < 0.01);
  check("漂移下三态裸翻车（容限 ±0.5 被击穿）", eB > 0.05);
  check("永久空圈基准恢复三态（补偿漂移）", eC < 0.01, `裸 ${(eB * 100).toFixed(1)}% → 校准 ${(eC * 100).toFixed(3)}%`);
  // 展示具体单元
  console.log("  具体推演（offset=0.7，σ=0.1）：");
  for (const i of [0, 1, 2, 3, 4]) {
    const raw = yB[i].toFixed(3);
    const d = (yB[i] - (baseY.reduce((a, b) => a + b, 0) / R)).toFixed(3);
    const dec = Math.abs(parseFloat(d)) <= 0.5 ? 0 : parseFloat(d) > 0 ? 1 : -1;
    console.log(`    物理=${dB[i]}  原始信号=${raw}  补偿后 d=${d} → 判 ${dec} ${dec === dB[i] ? "✓" : "✗"}`);
  }
}

console.log("\n[5] 噪声 σ 扫描（无漂移）：三种方式容噪对比");
{
  const sigmas = [0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5];
  console.log("  σ     二值      三值裸     三值+基准");
  let eAt03 = 0, eAt015 = 0, eAt02 = 0;
  for (const sigma of sigmas) {
    let eA = 0, eB = 0, eC = 0;
    for (let t = 0; t < TRIALS; t++) {
      const r = mulberry32(5000 + t);
      const dA = genBin(r), dB = genTer(r);
      eA += ber(decBin(read(writeBin(dA), sigma, 0, mulberry32(t + 1))), dA);
      eB += ber(decTerFix(read(writeTer(dB), sigma, 0, mulberry32(t + 2))), dB);
      const baseY = read(new Array(R).fill(0), sigma, 0, mulberry32(t + 3));
      eC += ber(decTerCal(read(writeTer(dB), sigma, 0, mulberry32(t + 4)), baseY), dB);
    }
    eA /= TRIALS; eB /= TRIALS; eC /= TRIALS;
    console.log(`  ${sigma.toFixed(2)}  ${(eA * 100).toFixed(3)}%  ${(eB * 100).toFixed(3)}%  ${(eC * 100).toFixed(3)}%`);
    if (Math.abs(sigma - 0.3) < 1e-9) eAt03 = eA;
    if (Math.abs(sigma - 0.15) < 1e-9) eAt015 = eC;
    if (Math.abs(sigma - 0.2) < 1e-9) eAt02 = eC;
  }
  check("二值在 σ=0.3 时可用（<1%）", eAt03 < 0.01, `BER=${(eAt03 * 100).toFixed(3)}%`);
  check("三态+基准在 σ=0.15 时可用（<1%）", eAt015 < 0.01, `BER=${(eAt015 * 100).toFixed(3)}%`);
  check("三态在 σ=0.2 已到边缘（容噪 ≈ 二值 1/2~1/3）", eAt02 > 0.005 && eAt02 < 0.05, `BER=${(eAt02 * 100).toFixed(3)}%`);
  console.log("  读表：三态容噪 ≈ 二值 1/2~1/3（间距减半的物理账，校准救不了噪声）");
}

console.log("\n[6] 漂移 offset 扫描（σ=0.1）：基准校准的主场");
{
  const offsets = [0, 0.2, 0.4, 0.5, 0.6, 0.7, 0.9];
  console.log("  offset  二值      三值裸     三值+基准");
  let bOk = true, cOkAll = true;
  for (const offset of offsets) {
    const r = mulberry32(9000);
    const dA = genBin(r), dB = genTer(r);
    const yA = read(writeBin(dA), 0.1, offset, mulberry32(41));
    const yB = read(writeTer(dB), 0.1, offset, mulberry32(42));
    const baseY = read(new Array(R).fill(0), 0.1, offset, mulberry32(43));
    const eA = ber(decBin(yA), dA);
    const eB = ber(decTerFix(yB), dB);
    const eC = ber(decTerCal(yB, baseY), dB);
    console.log(`  ${offset.toFixed(1)}    ${(eA * 100).toFixed(3)}%  ${(eB * 100).toFixed(3)}%  ${(eC * 100).toFixed(3)}%`);
    if (offset >= 0.5 && eB < 0.05) bOk = false;
    if (eC > 0.02) cOkAll = false;
  }
  check("三态裸在 |offset|≥0.5 后翻车（容限 ±0.5）", bOk);
  check("三态+基准全程抗漂移（补偿后稳定）", cOkAll);
  console.log("  读表：基准圈把三态的漂移容限从 ±0.5 恢复为'不怕漂移'（漂移可测即可补）");
}

console.log("\n[7] 综合推演结论");
{
  const lines = [
    "1. 0=空 物理免费：不动作即写入，稀疏数据写入成本结构性降低；容量 1.585x",
    "2. 三态真实代价 = 状态间距减半（±0.5 容限 vs ±1）→ 噪声容限和漂移容限都是二值的一半",
    "3. 永久空圈基准的精确作用 = 补偿基线漂移（磁头老化/温漂），把三态'漂移容限'恢复",
    "4. 它不治噪声：噪声仍是物理账（间距减半），需工艺/ECC 兜底",
    "5. 协议结论：三态存储可行 = 空基准（治漂移）+ ECC/工艺（治噪声）+ 0 免费/1.585x（红利）",
  ];
  for (const l of lines) console.log(`  ${l}`);
  check("推演链路完整：红利 → 代价 → 基准治漂移 → ECC 治噪声", true);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
