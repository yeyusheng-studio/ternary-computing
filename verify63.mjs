/**
 * verify63：平衡三进制位平面 vs 二进制补码位平面
 *
 * 假说（明明洞察）：
 *   平衡三进制没有符号位 → 残差小 ⟹ 高位 trit 平面全 0
 *   二进制补码符号位在最高位 → 符号位平面永远 0/1 各半
 *   → 三进制位平面（量级分层）比二进制位平面（符号+幅度混合）更可压缩
 *
 * 实验设计（同一张照片）：
 *   1. 生成模拟真实照片（渐变+正弦+噪声）
 *   2. 差分残差（Sub filter）
 *   3. 残差用 9 bit 补码 → 9 个位平面
 *   4. 残差用 6 trit 平衡三进制 → 6 个位平面
 *   5. 对比：每个平面的 0 占比、RLE 压缩后大小
 */

// ---- 模拟真实照片 ----
const W = 128, H = 128;
const px = [];
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const r = Math.max(0, Math.min(255, Math.floor(128 + 127 * Math.sin(x / 12) * Math.cos(y / 9))));
  const g = Math.max(0, Math.min(255, Math.floor((x / W) * 255)));
  const b = Math.max(0, Math.min(255, Math.floor(128 + 100 * Math.sin((x + y) / 7))));
  px.push({ r, g, b });
}

// 差分残差（Sub filter）
function toDiff(pixels) {
  const out = [{ ...pixels[0] }];
  for (let i = 1; i < pixels.length; i++) {
    out.push({ r: pixels[i].r - pixels[i-1].r, g: pixels[i].g - pixels[i-1].g, b: pixels[i].b - pixels[i-1].b });
  }
  return out;
}
const diffs = toDiff(px);

// 所有残差值（含首像素的原始值）
const allDiffValues = diffs.flatMap((d) => [d.r, d.g, d.b]);

console.log(`== verify63 位平面压缩率对比（${W}×${H}=${W*H} 像素，差分残差 ${allDiffValues.length} 个）==\n`);

// ---- 二进制补码 9 bit ----
function toBin9(v) {
  // -255..255 → 9 bit 补码（范围 -256..255，够用）
  let n = v;
  if (n < 0) n += 512;
  return n.toString(2).padStart(9, "0");
}
const binStream = allDiffValues.map(toBin9).join("");

// ---- 平衡三进制 6 trit ----
function toBal6(v) {
  // v 在 -255..255，用 6 trit 平衡（3^6=729 > 511）
  let n = v;
  const digits = [];
  for (let i = 0; i < 6; i++) {
    let r = n % 3;
    if (r < 0) r += 3;
    n = Math.floor((n - (r === 2 ? -1 : r)) / 3);
    // r: 0→0, 1→1, 2→T(-1)
    digits.unshift(r === 2 ? -1 : r);
  }
  return digits.map((d) => (d === -1 ? "T" : String(d))).join("");
}
const triStream = allDiffValues.map(toBal6).join("");

// ---- 位平面 0 占比 + RLE 压缩 ----
function planeStats(stream, digitsPerVal, digitCount) {
  // 每 digit 一个平面：第 k 平面 = 所有值的第 k 个 digit
  const stats = [];
  const digitChars = digitCount; // 唯一 digit 数（2 或 3）
  for (let k = 0; k < digitsPerVal; k++) {
    let zeros = 0, ones = 0, ts = 0;
    for (let i = k; i < stream.length; i += digitsPerVal) {
      const ch = stream[i];
      if (ch === "0") zeros++;
      else if (ch === "1") ones++;
      else ts++;
    }
    const total = zeros + ones + ts;
    stats.push({ k, zeros: zeros / total, ones: ones / total, ts: ts / total, digitChars });
  }
  return stats;
}

function rleSize(stream, digitsPerVal) {
  // 逐位平面 RLE（同 tritPhotoRLE 思路），返回压缩后字符数
  let total = 0;
  for (let k = 0; k < digitsPerVal; k++) {
    let seq = "";
    for (let i = k; i < stream.length; i += digitsPerVal) seq += stream[i];
    // RLE：每 run = 长度(4位) + 值(1位)，普通进制数字
    let runs = 0, i = 0;
    while (i < seq.length) {
      let len = 1;
      while (i + len < seq.length && seq[i+len] === seq[i] && len < 80) len++;
      runs++;
      i += len;
    }
    total += runs * 5; // 每个 run：4 位长度 + 1 位值
  }
  return total;
}

console.log("【二进制补码 9 bit 位平面】");
const binStats = planeStats(binStream, 9, 2);
const binRle = rleSize(binStream, 9);
binStats.forEach((s) => {
  console.log(`  平面${s.k}（位${8 - s.k}）: 0占比=${(s.zeros*100).toFixed(1)}% 1占比=${(s.ones*100).toFixed(1)}%`);
});
console.log(`  原始: ${binStream.length} bit, RLE后: ${binRle} 字符`);

console.log("\n【平衡三进制 6 trit 位平面】");
const triStats = planeStats(triStream, 6, 3);
const triRle = rleSize(triStream, 6);
triStats.forEach((s) => {
  console.log(`  平面${s.k}: 0占比=${(s.zeros*100).toFixed(1)}% 1占比=${(s.ones*100).toFixed(1)}% T占比=${(s.ts*100).toFixed(1)}%`);
});
console.log(`  原始: ${triStream.length} trit, RLE后: ${triRle} 字符`);

console.log("\n【对比】");
console.log(`  二进制 RLE: ${binRle} 字符`);
console.log(`  三进制 RLE: ${triRle} 字符`);
console.log(`  比值: 三进制/二进制 = ${(triRle/binRle).toFixed(2)}`);

// 最高位平面（量级层）的 0 占比
const binHighZero = binStats[0].zeros;
const triHighZero = triStats[0].zeros;
console.log(`\n【最高位平面 0 占比（量级层）】`);
console.log(`  二进制符号位: ${(binHighZero*100).toFixed(1)}%（补码符号位，接近 50%）`);
console.log(`  三进制高位:   ${(triHighZero*100).toFixed(1)}%（量级层，预测准应接近 100%）`);
console.log(`\n结论：${triHighZero - binHighZero > 0.2 ? "✅ 假说成立：三进制高位平面 0 占比显著更高，位平面纯量级分层" : "❌ 假说未显著成立"}`);
console.log(`      RLE 后 三进制/二进制 = ${(triRle/binRle).toFixed(2)}（<1 表示三进制更可压缩）`);
