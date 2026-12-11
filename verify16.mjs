/**
 * verify16：稀疏编码容量曲线
 *
 * 目的：把"三进制容量2倍"的证据扩展到更大规模，画容量边界曲线。
 *
 * 方法：
 *  - 固定总位数 N，改变"每模式非零位量"和"模式数 P"
 *  - 三进制（稀疏）vs 二进制（0.5密度）对比：谁能装更多模式而不串扰
 *  - 输出容量曲线数据
 */

import { TernaryField } from "./dist/field/ternaryField.js";

function makeBinarySeg(n, segCount, segSize, seed) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const patterns = [];
  for (let p = 0; p < segCount; p++) {
    const arr = new Array(n).fill(0);
    for (let i = 0; i < segSize; i++) {
      const idx = p * segSize + i;
      if (idx < n) arr[idx] = rand() < 0.5 ? 1 : 0;
    }
    patterns.push(arr);
  }
  return patterns;
}

function makeTernarySeg(n, segCount, segSize, innerDensity, seed) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const patterns = [];
  for (let p = 0; p < segCount; p++) {
    const arr = new Array(n).fill(0);
    for (let i = 0; i < segSize; i++) {
      const idx = p * segSize + i;
      if (idx < n) {
        const r = rand();
        arr[idx] = r < innerDensity / 2 ? 1 : r < innerDensity ? -1 : 0;
      }
    }
    patterns.push(arr);
  }
  return patterns;
}

function halfHidden(p) {
  return p.map((v, i) => (i % 2 === 0 ? v : 0));
}

function capacityTest(n, makePats, maxP) {
  // 逐步增加模式数，找到"联想全对"的最大 P
  let maxOk = 0;
  for (let P = 2; P <= maxP; P++) {
    const pats = makePats(P);
    const field = new TernaryField(n);
    for (const p of pats) field.learn(p);
    let ok = 0;
    for (let i = 0; i < P; i++) {
      const r = field.recall(halfHidden(pats[i]));
      if (TernaryField.matchMetrics(r.result, pats[i]).nonzeroMatch === 1) ok++;
    }
    if (ok === P) maxOk = P;
    else break; // 一旦开始失败就停
  }
  return maxOk;
}

console.log("== 稀疏编码容量曲线 ==");
console.log("（联想全对的最大模式数，N 固定）\n");

for (const N of [64, 128, 256, 512]) {
  // 二进制：段长16密度0.5 → 每模式非零位≈8
  // 三进制：段长8密度1.0 → 每模式非零位≈8（信息等价，空间减半）
  const binMaxP = Math.floor(N / 16);
  const terMaxP = Math.floor(N / 8);

  const binCap = capacityTest(N, (P) => makeBinarySeg(N, P, 16, 1000 + N), binMaxP);
  const terCap = capacityTest(N, (P) => makeTernarySeg(N, P, 8, 1.0, 1100 + N), terMaxP);

  const ratio = (terCap / binCap).toFixed(1);
  console.log(`N=${N}: 二进制可装 ${binCap}/${binMaxP}  |  三进制可装 ${terCap}/${terMaxP}  |  倍数 ${ratio}x`);
}

console.log("\n== 不同稀疏度（三进制内部）==");
for (const N of [256]) {
  for (const [seg, dens] of [[16, 0.5], [12, 0.6], [8, 1.0], [6, 1.0]]) {
    const maxP = Math.floor(N / seg);
    const cap = capacityTest(N, (P) => makeTernarySeg(N, P, seg, dens, 2000 + seg), maxP);
    console.log(`N=${N} 段长${seg}密度${dens}: 可装 ${cap}/${maxP} 个模式`);
  }
}
