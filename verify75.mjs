/**
 * verify75：LZ77 哈希索引性能优化（打通 1024×1024 真实照片）
 *
 * 待办（discussion-log 第 54 场）：LZ77 窗口性能优化（哈希链，支持大图）。
 *
 * 验证：
 * 1. 哈希索引 round-trip 无损（verify66 全绿已覆盖，此处补大图）
 * 2. 压缩率一致性：新哈希实现 vs 旧 lastIndexOf 实现（合成数据应完全一致）
 * 3. 性能：1024×1024 真实照片 LZ77 单通道 < 5s（旧实现 9.8s，优化目标 10×）
 * 4. 1024×1024 全图 photoToLza 可跑通（round-trip 无损）
 */

import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { toBalTrits, lzCompressSymbols, lzDecompressSymbols } from "./dist/core/tritLZ.js";
import { photoToLza, lzaToPhoto } from "./dist/core/tritLZA.js";
import { toDiff } from "./dist/core/tritPhotoRLE.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== LZ77 哈希索引性能优化 ==");

// 1. 合成数据压缩率一致性
console.log("\n[1] 压缩率一致性（合成数据）");
{
  const diffs = [];
  for (let i = 0; i < 20000; i++) {
    if (i % 3 === 0) diffs.push(2);
    else if (i % 7 === 0) diffs.push(-1);
    else diffs.push((i * 13) % 5 - 2);
  }
  // 旧实现（复刻 lastIndexOf）
  const lzOld = (d) => {
    const n = d.length;
    const W = 512, MM = 4, PR = 4, ML = 367;
    const enc = d.map((v) => ";" + toBalTrits(v, 6));
    let out = "";
    let i = 0;
    while (i < n) {
      const ws = Math.max(0, i - W);
      const wstr = enc.slice(ws, i).join("");
      const pl = Math.min(PR, n - i);
      const pstr = enc.slice(i, i + pl).join("");
      const idx = wstr.lastIndexOf(pstr);
      let len = 0, dist = 0;
      if (idx >= 0) {
        const base = ws + Math.floor(idx / 7);
        dist = i - base;
        len = pl;
        while (i + len < n && len < ML && d[base + len] === d[i + len]) len++;
        if (len < MM) { len = 0; dist = 0; }
      }
      if (len > 0) { out += "1" + toBalTrits(dist - 1, 8) + toBalTrits(len - 3, 6); i += len; }
      else { out += "0" + toBalTrits(d[i], 6); i += 1; }
    }
    return out;
  };
  const oldTok = lzOld(diffs);
  const newTok = lzCompressSymbols(diffs);
  check("合成数据压缩率完全一致", oldTok === newTok, `${oldTok.length} vs ${newTok.length}`);
  // round-trip
  const back = lzDecompressSymbols(newTok, diffs.length);
  check("哈希实现 round-trip 无损", JSON.stringify(back) === JSON.stringify(diffs));
}

// 2. 真实照片 1024×1024
console.log("\n[2] 真实照片 1024×1024 性能 + round-trip");
const photoPath = path.resolve("assets", "A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png");
if (!fs.existsSync(photoPath)) {
  console.log("  ⚠️ 照片不存在，跳过");
} else {
  const png = PNG.sync.read(fs.readFileSync(photoPath));
  const W = png.width, H = png.height;
  const N = W * H;
  const px = [];
  for (let i = 0; i < N; i++) px.push({ r: png.data[i * 4], g: png.data[i * 4 + 1], b: png.data[i * 4 + 2] });
  console.log(`  照片: ${W}×${H} = ${N} 像素`);

  // LZ77 r 通道计时
  const diffs = toDiff(px);
  const rChan = diffs.map((d) => d.r);
  const t0 = Date.now();
  const tokens = lzCompressSymbols(rChan);
  const lzMs = Date.now() - t0;
  console.log(`  LZ77 r通道(${rChan.length} 符号): ${lzMs}ms, token=${tokens.length}`);
  check("LZ77 100万符号 < 5s（哈希优化）", lzMs < 5000, `${lzMs}ms`);

  // 全图 LZA round-trip（可能较慢，只验证可跑通）
  const t1 = Date.now();
  const file = photoToLza(px, W, H);
  const lzaMs = Date.now() - t1;
  console.log(`  photoToLza 全图: ${lzaMs}ms, 文件 ${(file.length / 1024).toFixed(1)} KB`);
  check("1024×1024 全图 LZA 可跑通", lzaMs < 60000, `${lzaMs}ms`);

  const { pixels } = lzaToPhoto(file);
  let ok = true;
  for (let i = 0; i < N; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
  }
  check("1024×1024 round-trip 无损", ok);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
