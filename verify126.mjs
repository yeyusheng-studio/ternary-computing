/**
 * verify126 —— 三进制图片管线·真实大图验证（明明提问：当时试的图太小了）
 *
 * 管线：photoToPhotoAuto（双跑取 min：LZ77 路径 / 纯预测算术路径）——verify70 最优组合
 * 测试图：Kodak 真实照片 768×512（393,216 像素），PNG 11.34~16.74 bits/px
 * 验证：round-trip 无损（逐像素全等）+ 体积比（多口径诚实列出）
 */
import { readFileSync } from "fs";
import { photoToPhotoAuto, photoAutoToPhoto } from "./dist/core/tritPhotoAuto.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

const SRC = "（本机路径已移除）";
const PHOTOS = process.argv[2] ? process.argv[2].split(",") : ["kodak_23"];
const LOG2_3 = Math.log2(3);

for (const name of PHOTOS) {
  const raw = JSON.parse(readFileSync(`${SRC}\\${name}.json`, "utf-8"));
  const { w, h, flat } = raw;
  const pixels = [];
  for (let i = 0; i < flat.length; i += 3) pixels.push({ r: flat[i], g: flat[i + 1], b: flat[i + 2] });
  const pngBits = raw.pngBits; // 预处理时若没算，用占位（下面重新从文件清单给）

  console.log(`\n--- ${name} (${w}×${h} = ${w * h} 像素) ---`);
  const t0 = Date.now();
  const auto = photoToPhotoAuto(pixels, w, h);
  const tEnc = Date.now() - t0;

  // 统计：数据 trit 数（纯 T/0/1 行）与总文本字节
  let dataTrits = 0;
  for (const l of auto.split("\n")) { const t = l.trim(); if (/^[T01]+$/.test(t)) dataTrits += t.length; }
  const textBytes = Buffer.byteLength(auto, "utf-8");

  const t1 = Date.now();
  const back = photoAutoToPhoto(auto);
  const tDec = Date.now() - t1;

  // round-trip 逐像素
  let diff = 0;
  for (let i = 0; i < pixels.length; i++) {
    if (back.pixels[i].r !== pixels[i].r || back.pixels[i].g !== pixels[i].g || back.pixels[i].b !== pixels[i].b) diff++;
  }
  ok(diff === 0, `${name} round-trip 无损（${pixels.length} 像素逐位全等）`,
     diff ? `${diff} 像素不符` : `编码 ${tEnc}ms / 解码 ${tDec}ms`);

  const pathLine = auto.split("\n").find((l) => l.startsWith("P "));
  console.log(`      路径=${pathLine?.slice(2)}  数据 trit=${dataTrits}（${(dataTrits / (w * h)).toFixed(2)} trit/px）`);
  console.log(`      口径换算：1AIP 理想 ${(dataTrits * LOG2_3 / (w * h)).toFixed(2)} bits/px · 2bit/trit 落盘 ${(dataTrits * 2 / (w * h)).toFixed(2)} bits/px · 文本存储 ${(textBytes * 8 / (w * h)).toFixed(2)} bits/px`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
