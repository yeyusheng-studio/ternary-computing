/**
 * verify18：TNN 衔接——三态权重存储效率
 *
 * 背景：神经网络权重量化是热点（二值神经网络 BNN 已落地）。
 * 三值权重（-1/0/1）= Ternary Weight Network (TWN)。
 *
 * 核心问题：三态权重相对二进制权重（-1/1）和浮点权重，存储效率如何？
 *
 * 理论：
 * - 1 个三态符号 = log2(3) ≈ 1.585 比特（信息密度）
 * - 二进制权重（-1/1）：每权重 1 比特
 * - 三态权重（-1/0/1）：每权重 1.585 比特，但多了"0=无关"态
 *
 * 验证：
 * 1. 三态权重能否用更少的物理单元存同样信息量
 * 2. 三态权重（含0）相比二进制权重（±1）的"0=稀疏"优势
 * 3. 用一个小 MLP 验证三态权重的表达力
 */

function bitsNeeded(weightCount, states) {
  // 存 weightCount 个权重，每个 states 态，需要多少比特
  return weightCount * Math.log2(states);
}

console.log("== TNN 存储效率对比 ==");
console.log("（对比：同样 10000 个权重）\n");

const W = 10000;
const floatBits = W * 32;              // float32
const binBits = bitsNeeded(W, 2);      // 二进制权重 ±1
const terBits = bitsNeeded(W, 3);      // 三态权重 -1/0/1
const q8Bits = W * 8;                  // int8 量化

console.log(`float32:  ${(floatBits / 8).toLocaleString()} 字节 (${floatBits.toLocaleString()} bit)`);
console.log(`int8:     ${(q8Bits / 8).toLocaleString()} 字节 (${q8Bits.toLocaleString()} bit)`);
console.log(`二进制±1: ${(binBits / 8).toLocaleString()} 字节 (${Math.round(binBits).toLocaleString()} bit)`);
console.log(`三态-1/0/1: ${(terBits / 8).toLocaleString()} 字节 (${Math.round(terBits).toLocaleString()} bit)`);

console.log("\n== 三态 vs 二进制：0 态带来稀疏优势 ==");
console.log("二进制权重只能是 ±1（稠密），三态可有 0（稀疏）");
console.log("稀疏 = 乘法可跳过 = 计算省（0 权重不参与运算）");

// 三态权重中 0 的比例对计算量的影响
console.log("\n三态权重 0 比例 → 可跳过乘法比例：");
for (const z of [0.3, 0.5, 0.7]) {
  console.log(`  0占${z*100}% → 跳过 ${(z*100).toFixed(0)}% 乘法`);
}

console.log("\n== 小 MLP 三态权重表达力验证 ==");
// 用随机 XOR 数据，验证三态权重 MLP 能否学习（对比全精度）
{
  // 生成 XOR 数据
  const X = [
    [0, 0], [0, 1], [1, 0], [1, 1],
  ];
  const y = [0, 1, 1, 0];

  // 简单 MLP: 2-4-1，训练后看三态量化权重是否仍能正确预测
  // （这里只做概念验证：权重三态化后预测正确率）
  function trainMLP(epochs = 2000, lr = 0.5) {
    // 随机初始化 2-4-1
    let w1 = Array.from({ length: 8 }, () => (Math.random() - 0.5) * 2);
    let w2 = Array.from({ length: 4 }, () => (Math.random() - 0.5) * 2);
    let b1 = Array.from({ length: 4 }, () => (Math.random() - 0.5));
    let b2 = Math.random() - 0.5;
    const sig = (x) => 1 / (1 + Math.exp(-x));

    for (let e = 0; e < epochs; e++) {
      for (let i = 0; i < 4; i++) {
        // forward
        const h = b1.map((_, j) => sig(w1[j * 2] * X[i][0] + w1[j * 2 + 1] * X[i][1] + b1[j]));
        const out = sig(h.reduce((s, hj, j) => s + w2[j] * hj, 0) + b2);
        const err = y[i] - out;
        // backward（简化）
        const dOut = err * out * (1 - out);
        for (let j = 0; j < 4; j++) {
          w2[j] += lr * dOut * h[j];
          b1[j] += lr * dOut * w2[j] * h[j] * (1 - h[j]);
          w1[j * 2] += lr * dOut * w2[j] * h[j] * (1 - h[j]) * X[i][0];
          w1[j * 2 + 1] += lr * dOut * w2[j] * h[j] * (1 - h[j]) * X[i][1];
        }
        b2 += lr * dOut;
      }
    }
    return { w1, w2, b1, b2, sig };
  }

  const model = trainMLP();
  const predict = (x, m) => {
    const h = m.b1.map((_, j) => m.sig(m.w1[j * 2] * x[0] + m.w1[j * 2 + 1] * x[1] + m.b1[j]));
    return m.sig(h.reduce((s, hj, j) => s + m.w2[j] * hj, 0) + m.b2) > 0.5 ? 1 : 0;
  };

  // 全精度预测
  let fullAcc = 0;
  for (let i = 0; i < 4; i++) if (predict(X[i], model) === y[i]) fullAcc++;

  // 三态量化权重：0.45 阈值让部分小权重归零（产生稀疏）
  const T = 0.45;
  const q3 = (v) => (Math.abs(v) < T ? 0 : v > 0 ? 1 : -1);
  const tern = { w1: model.w1.map(q3), w2: model.w2.map(q3), b1: model.b1, b2: model.b2, sig: model.sig };
  let ternAcc = 0;
  for (let i = 0; i < 4; i++) if (predict(X[i], tern) === y[i]) ternAcc++;

  // 二进制量化（-1/1，无0）：对照
  const q2 = (v) => (v >= 0 ? 1 : -1);
  const bin = { w1: model.w1.map(q2), w2: model.w2.map(q2), b1: model.b1, b2: model.b2, sig: model.sig };
  let binAcc = 0;
  for (let i = 0; i < 4; i++) if (predict(X[i], bin) === y[i]) binAcc++;

  const ternZeros = tern.w1.filter(v => v === 0).length + tern.w2.filter(v => v === 0).length;
  console.log(`全精度权重:   XOR 预测 ${fullAcc}/4`);
  console.log(`二进制权重(±1): XOR 预测 ${binAcc}/4`);
  console.log(`三态权重(-1/0/1): XOR 预测 ${ternAcc}/4`);
  console.log(`三态权重稀疏率: ${ternZeros}/12 个权重为0（可跳过对应乘法）`);
}
