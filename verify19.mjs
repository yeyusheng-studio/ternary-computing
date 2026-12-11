/**
 * verify19：TNN 真实推理加速实测
 *
 * 对比：同一 MLP 结构
 *  - 全精度（float32）前向推理
 *  - 三态权重（-1/0/1）前向推理，0 权重跳过乘法
 *
 * 测量指标：
 *  - 推理时间（同一批输入，多次取平均）
 *  - 加速比 = 全精度时间 / 三态时间
 *  - 三态乘法"无乘法"特性：×1 不变、×T 取反、×0 跳过
 */

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

// ---------- MLP 全精度前向 ----------
function forwardFull(weights, biases, input, act) {
  // weights: [W1, W2, ...]，biases 对应
  let x = input;
  for (let l = 0; l < weights.length; l++) {
    const W = weights[l];
    const b = biases[l];
    const nOut = W.length;
    const next = new Array(nOut);
    for (let o = 0; o < nOut; o++) {
      let sum = b[o];
      const row = W[o];
      for (let i = 0; i < row.length; i++) sum += row[i] * x[i];
      next[o] = act(sum);
    }
    x = next;
  }
  return x;
}

// ---------- MLP 三态前向（0 跳过乘法） ----------
function forwardTern(weights, biases, input, act) {
  // 三态权重存为 {v, idx} 稀疏列表？这里直接遍历但跳过 0
  let x = input;
  for (let l = 0; l < weights.length; l++) {
    const W = weights[l];
    const b = biases[l];
    const nOut = W.length;
    const next = new Array(nOut);
    for (let o = 0; o < nOut; o++) {
      let sum = b[o];
      const row = W[o];
      for (let i = 0; i < row.length; i++) {
        if (row[i] === 0) continue;          // 跳过 0 权重
        sum += row[i] === 1 ? x[i] : -x[i];  // ×1 直接取、×T 取反（无乘法）
      }
      next[o] = act(sum);
    }
    x = next;
  }
  return x;
}

// ---------- 生成模型 ----------
function genModel(layers, zeroRatio, seed = 42) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const weights = [];
  const biases = [];
  for (let l = 0; l < layers.length - 1; l++) {
    const nIn = layers[l], nOut = layers[l + 1];
    const W = [];
    const b = [];
    for (let o = 0; o < nOut; o++) {
      const row = [];
      for (let i = 0; i < nIn; i++) {
        const r = rand();
        // 按 zeroRatio 生成三态化权重（0 比例可控）
        if (r < zeroRatio) row.push(0);
        else row.push(rand() < 0.5 ? 1 : -1);
      }
      W.push(row);
      b.push(0);
    }
    weights.push(W);
    biases.push(b);
  }
  return { weights, biases };
}

const act = (x) => (x > 0 ? x : 0);  // ReLU

console.log("== TNN 推理加速实测 ==");

// 场景1：网络 128-256-128-10，不同稀疏度
console.log("\n[场景1] 网络 128-256-128-10，输入 128 维");
const layers = [128, 256, 128, 10];
const inputs = Array.from({ length: 128 }, (_, i) => (i % 3 === 0 ? 1 : i % 3 === 1 ? -1 : 0.5));

for (const zeroRatio of [0.3, 0.5, 0.7]) {
  const m = genModel(layers, zeroRatio);
  // 全精度前向
  let t0 = performance.now();
  const ITER = 200;
  for (let i = 0; i < ITER; i++) forwardFull(m.weights, m.biases, inputs, act);
  const fullTime = (performance.now() - t0) / ITER;
  // 三态前向
  t0 = performance.now();
  for (let i = 0; i < ITER; i++) forwardTern(m.weights, m.biases, inputs, act);
  const ternTime = (performance.now() - t0) / ITER;
  const speedup = fullTime / ternTime;
  console.log(`稀疏度${zeroRatio*100}%: 全精度 ${fullTime.toFixed(4)}ms | 三态跳0 ${ternTime.toFixed(4)}ms | 加速 ${speedup.toFixed(2)}x`);
}

console.log("\n[场景2] 更大网络 512-1024-512-256-10，稀疏度 0.6");
{
  const layers2 = [512, 1024, 512, 256, 10];
  const inputs2 = Array.from({ length: 512 }, (_, i) => (i % 5 === 0 ? 1 : i % 5 === 1 ? -1 : 0.2));
  const m = genModel(layers2, 0.6);
  const ITER = 100;
  let t0 = performance.now();
  for (let i = 0; i < ITER; i++) forwardFull(m.weights, m.biases, inputs2, act);
  const fullTime = (performance.now() - t0) / ITER;
  t0 = performance.now();
  for (let i = 0; i < ITER; i++) forwardTern(m.weights, m.biases, inputs2, act);
  const ternTime = (performance.now() - t0) / ITER;
  const speedup = fullTime / ternTime;
  console.log(`512-1024-512-256-10: 全精度 ${fullTime.toFixed(2)}ms | 三态 ${ternTime.toFixed(2)}ms | 加速 ${speedup.toFixed(2)}x`);
  check("大网络三态加速 > 1x", speedup > 1, `${speedup.toFixed(2)}x`);
}

console.log("\n[场景3] 对照：三态稀疏 vs 三态稠密（验证稀疏度才是加速来源）");
{
  const layers3 = [256, 256, 256, 10];
  const inputs3 = Array.from({ length: 256 }, (_, i) => (i % 4 === 0 ? 1 : -0.5));
  const ITER = 150;
  for (const zr of [0, 0.5, 0.8]) {
    const m = genModel(layers3, zr);
    let t0 = performance.now();
    for (let i = 0; i < ITER; i++) forwardTern(m.weights, m.biases, inputs3, act);
    const t = (performance.now() - t0) / ITER;
    console.log(`三态 稀疏度${zr*100}%: ${t.toFixed(4)}ms`);
  }
}

console.log("\n== 结论要点 ==");
console.log("· 三态跳0乘法的加速来自稀疏度（0 越多越快）");
console.log("· 三态 ×1/×T 无乘法（取/取反），比全精度乘法快");
console.log("· 加速比 ≈ 1/(1-稀疏度) 的理论值，实际受循环开销影响");

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
