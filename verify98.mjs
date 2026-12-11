/**
 * verify98：arithEncode 稀疏符号集精度修复（K=64→256）
 *
 * 待办（discussion-log 第 73 场记录 + SUMMARY）：arithEncode 稀疏符号集精度 bug。
 *
 * 背景：K=64 时 FULL=3^64，重归一化后 range 可能缩到 < total（符号总数），
 * 导致低频符号（count=1）区间 range*cum/total 与 range*cum_next/total 截断相等
 * → rHigh-rLow=0 → "区间坍缩"（小图/极端分布触发）。第 75 场定位并修复：
 * K=256 使 range=3^255 永不 < total，每个符号至少 1 单位区间，编解码对称性不变。
 *
 * 验证：
 * 1. 合成小图全景（16~128，之前 24+ 坍缩）round-trip 全无损
 * 2. 极端稀疏分布：大量 0 + 多个 count=1 低频符号，round-trip 无损
 * 3. 极窄分布 + 极端值混合，round-trip 无损
 * 4. 真实照片 512/1024（回归）round-trip 无损 + 性能不退化
 */
import fs from "node:fs";
import { PNG } from "pngjs";
import { photoToPhotoArith, photoArithToPhoto } from "./dist/core/tritPhotoArith.js";
import { buildModel, arithEncode, arithDecode } from "./dist/core/tritArith.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

function genSmooth(W, H) {
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    px.push({ r: (x * 7 + y * 3) % 256, g: (x * 5 + y * 11) % 256, b: (x * 13 + y * 2) % 256 });
  }
  return px;
}

console.log("== arithEncode 稀疏符号集精度修复（K=256）验证 ==");

// [1] 合成小图全景（之前 24+ 有损/坍缩）
console.log("\n[1] 合成小图全景 round-trip 无损（之前 24+ 有损/坍缩）");
{
  for (const S of [16, 24, 32, 48, 64, 96, 128, 192, 256]) {
    const px = genSmooth(S, S);
    const file = photoToPhotoArith(px, S, S);
    const { pixels } = photoArithToPhoto(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check(`合成 ${S}×${S} round-trip 无损`, ok);
  }
}

// [2] 极端稀疏：大量 0 + 多个 count=1 低频符号
console.log("\n[2] 极端稀疏分布（大量 0 + count=1 低频）round-trip");
{
  const cases = [
    [2000, 50],   // 2000 个 0 + 50 个唯一（每 count=1）
    [5000, 120],  // 5000 个 0 + 120 唯一
    [100, 5],     // 少量 0 + 极少量唯一
  ];
  for (const [zeros, uniq] of cases) {
    const syms = [];
    for (let i = 0; i < zeros; i++) syms.push(0);
    for (let i = 1; i <= uniq; i++) syms.push(i);
    const freqs = new Map();
    for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
    const model = buildModel(freqs);
    let ok = true, err = "";
    try {
      const code = arithEncode(syms, model);
      const back = arithDecode(code, model, syms.length);
      for (let i = 0; i < syms.length; i++) {
        if (back[i] !== syms[i]) { ok = false; err = `首个错误@${i}`; break; }
      }
    } catch (e) { ok = false; err = e.message; }
    check(`稀疏 ${zeros}×0 + ${uniq}unique: ${ok ? "无损" : err}`, ok, `码流=${ok ? "" : err}`);
  }
}

// [3] 极端值 + 负值混合分布
console.log("\n[3] 极端值 + 负值混合分布 round-trip");
{
  // 模拟照片残差：大范围 + 负值 + 极低频
  const base = [];
  for (let i = 0; i < 4000; i++) base.push(0);
  for (let i = 0; i < 500; i++) base.push(7);
  for (let i = 0; i < 300; i++) base.push(-253);
  base.push(-255, 255, 128, -128, 1, -1, 0); // 各 count=1 极端值
  const syms = [];
  // 交错打乱顺序，模拟真实编码路径
  for (let i = 0; i < base.length; i++) {
    if (i % 7 === 0) syms.push(7);
    else if (i % 11 === 0) syms.push(-253);
    else syms.push(base[i]);
  }
  const freqs = new Map();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  const model = buildModel(freqs);
  let ok = true, err = "";
  try {
    const code = arithEncode(syms, model);
    const back = arithDecode(code, model, syms.length);
    for (let i = 0; i < syms.length; i++) {
      if (back[i] !== syms[i]) { ok = false; err = `首个错误@${i}`; break; }
    }
  } catch (e) { ok = false; err = e.message; }
  check(`极端混合 ${syms.length} 符号（含 count=1 的 ±255/±128 等）: ${ok ? "无损" : err}`, ok);
}

// [4] 真实照片 512/1024 回归（确认修复不破坏主场景 + 性能）
console.log("\n[4] 真实照片回归（修复后仍无损 + 性能不退化）");
{
  const p = PNG.sync.read(fs.readFileSync("assets/A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png"));
  for (const S of [512, 1024]) {
    const W = S, H = S;
    const offX = Math.floor((p.width - S) / 2), offY = Math.floor((p.height - S) / 2);
    const px = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((offY + y) * p.width + (offX + x)) * 4;
      px.push({ r: p.data[i], g: p.data[i + 1], b: p.data[i + 2] });
    }
    const t0 = Date.now();
    const file = photoToPhotoArith(px, W, H);
    const ms = Date.now() - t0;
    const { pixels } = photoArithToPhoto(file);
    let ok = true;
    for (let i = 0; i < px.length; i++) {
      if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
    }
    check(`真实照片 ${W}×${H} round-trip 无损（${ms}ms）`, ok, `耗时 ${ms}ms`);
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
