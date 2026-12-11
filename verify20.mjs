/**
 * verify20：TNN 推理加速——稀疏存储工程实现
 *
 * verify19 教训：JS 里"遍历+if跳0"比乘法还慢（分支开销 > 乘法优化）。
 * 工程正解：**稀疏存储**——只存非零权重（{idx, val} 对），
 * 遍历时天然跳过 0，不需要 if 判断。
 *
 * 对比：
 *  - 全精度稠密矩阵（float32）
 *  - 三态稀疏存储（只存 ±1 的 {idx, val}）
 * 这模拟真实硬件/库的做法（如稀疏矩阵乘法库）。
 */

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

// 稠密全精度前向（行优先）
function forwardDense(weights, biases, input, act) {
  let x = input;
  for (let l = 0; l < weights.length; l++) {
    const W = weights[l], b = biases[l];
    const next = new Array(W.length);
    for (let o = 0; o < W.length; o++) {
      let sum = b[o];
      const row = W[o];
      for (let i = 0; i < row.length; i++) sum += row[i] * x[i];
      next[o] = act(sum);
    }
    x = next;
  }
  return x;
}

// 稀疏三态前向：权重存为 [{idx, v}] 列表（v ∈ {-1,1}，0 不存）
function forwardSparse(sparseWeights, biases, input, act) {
  let x = input;
  for (let l = 0; l < sparseWeights.length; l++) {
    const rows = sparseWeights[l], b = biases[l];
    const next = new Array(rows.length);
    for (let o = 0; o < rows.length; o++) {
      let sum = b[o];
      const nnz = rows[o]; // [{idx, v}]
      for (let k = 0; k < nnz.length; k++) {
        const { idx, v } = nnz[k];
        sum += v === 1 ? x[idx] : -x[idx];
      }
      next[o] = act(sum);
    }
    x = next;
  }
  return x;
}

// 生成模型：返回稠密 float 版 + 稀疏三态版
function genModel(layers, zeroRatio, seed = 42) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const denseWeights = [], denseBiases = [];
  const sparseWeights = [];
  for (let l = 0; l < layers.length - 1; l++) {
    const nIn = layers[l], nOut = layers[l + 1];
    const W = [], b = new Array(nOut).fill(0);
    const SW = [];
    for (let o = 0; o < nOut; o++) {
      const row = [], nnz = [];
      for (let i = 0; i < nIn; i++) {
        const r = rand();
        if (r < zeroRatio) { row.push(0); }
        else {
          const v = rand() < 0.5 ? 1 : -1;
          row.push(v);
          nnz.push({ idx: i, v });
        }
      }
      W.push(row);
      SW.push(nnz);
    }
    denseWeights.push(W); denseBiases.push(b);
    sparseWeights.push(SW);
  }
  return { denseWeights, denseBiases, sparseWeights };
}

const act = (x) => (x > 0 ? x : 0);

console.log("== TNN 稀疏存储加速（工程实现）==");

// MNIST 规模：784-256-256-10
console.log("\n[MNIST 规模] 784-256-256-10");
{
  const layers = [784, 256, 256, 10];
  const inputs = Array.from({ length: 784 }, (_, i) => (i % 7 === 0 ? 1 : i % 7 === 1 ? -1 : 0.3));
  const ITER = 50;
  for (const zr of [0.5, 0.7, 0.9]) {
    const m = genModel(layers, zr);
    // warmup
    forwardDense(m.denseWeights, m.denseBiases, inputs, act);
    forwardSparse(m.sparseWeights, m.denseBiases, inputs, act);
    let t0 = performance.now();
    for (let i = 0; i < ITER; i++) forwardDense(m.denseWeights, m.denseBiases, inputs, act);
    const dt = (performance.now() - t0) / ITER;
    t0 = performance.now();
    for (let i = 0; i < ITER; i++) forwardSparse(m.sparseWeights, m.denseBiases, inputs, act);
    const st = (performance.now() - t0) / ITER;
    const sp = dt / st;
    console.log(`稀疏度${zr*100}%: 稠密 ${dt.toFixed(3)}ms | 稀疏 ${st.toFixed(3)}ms | 加速 ${sp.toFixed(2)}x`);
  }
}

console.log("\n[更大规模] 784-1024-512-256-10，稀疏度 0.8/0.9");
{
  const layers = [784, 1024, 512, 256, 10];
  const inputs = Array.from({ length: 784 }, (_, i) => (i % 11 === 0 ? 1 : i % 11 === 2 ? -1 : 0.1));
  const ITER = 20;
  for (const zr of [0.8, 0.9]) {
    const m = genModel(layers, zr);
    forwardDense(m.denseWeights, m.denseBiases, inputs, act);
    forwardSparse(m.sparseWeights, m.denseBiases, inputs, act);
    let t0 = performance.now();
    for (let i = 0; i < ITER; i++) forwardDense(m.denseWeights, m.denseBiases, inputs, act);
    const dt = (performance.now() - t0) / ITER;
    t0 = performance.now();
    for (let i = 0; i < ITER; i++) forwardSparse(m.sparseWeights, m.denseBiases, inputs, act);
    const st = (performance.now() - t0) / ITER;
    const sp = dt / st;
    console.log(`稀疏度${zr*100}%: 稠密 ${dt.toFixed(2)}ms | 稀疏 ${st.toFixed(2)}ms | 加速 ${sp.toFixed(2)}x`);
    check(`稀疏度${zr*100}% 加速 > 1x`, sp > 1, `${sp.toFixed(2)}x`);
  }
}

console.log("\n== 关键：稀疏存储的优势本质 ==");
console.log("· 只遍历非零权重 → 天然跳过 0，无分支判断开销");
console.log("· 三态 ±1 乘法 = 取/取反（无真正乘法）");
console.log("· 存储：只存 {idx,v} 对，0 不占空间");
console.log("· 加速来自：①跳过0的计算 ②±1无乘法 ③存储减半+");
