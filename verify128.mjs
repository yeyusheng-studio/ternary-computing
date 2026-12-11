/**
 * verify128 —— 三进制有损赛道·真实大图×最强形态×工业对照
 *
 * 补洞（明明：当时试的图太小）：Kodak 真实照片 768×512 × tritLossyFull（原生量级截断
 * +YUV+渐进+末级 RGB 兜底，verify91 最强形态）多档率失真，对照 ffmpeg/PIL WebP+JPEG。
 * 诚实口径：文本字节（每 trit 一字符，对三进制最不利）+ trit 数多口径并列。
 */
import { readFileSync } from "fs";
import { photoToLossy2FullPrg, lossy2FullPrgToPhoto } from "./dist/core/tritLossyFull.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

const SRC = "（本机路径已移除）";
const LOG2_3 = Math.log2(3);
const CUMS = [121, 41, 27, 9, 3, 1]; // 粗→细，末级 1=无损

function psnr(a, b) {
  let mse = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d1 = a[i].r - b[i].r, d2 = a[i].g - b[i].g, d3 = a[i].b - b[i].b;
    mse += d1 * d1 + d2 * d2 + d3 * d3;
  }
  mse /= n * 3;
  return mse < 1e-10 ? 100 : 10 * Math.log10(255 * 255 / mse);
}

for (const name of process.argv[2] ? process.argv[2].split(",") : ["kodak_23"]) {
  const raw = JSON.parse(readFileSync(`${SRC}\\${name}.json`, "utf-8"));
  const rd = JSON.parse(readFileSync(`${SRC}\\webp_jpeg_rdh.json`, "utf-8"))[name];
  const { w, h } = raw;
  const pixels = [];
  for (let i = 0; i < raw.flat.length; i += 3) pixels.push({ r: raw.flat[i], g: raw.flat[i + 1], b: raw.flat[i + 2] });

  console.log(`\n--- ${name} (${w}×${h}) PNG=${rd.pngBytes}B ---`);
  console.log(`WebP 率失真: ${rd.webp.map((d) => `${d.psnr}dB/${(d.bytes / 1024).toFixed(0)}KB`).join("  ")}`);
  console.log(`JPEG 率失真: ${rd.jpeg.map((d) => `${d.psnr}dB/${(d.bytes / 1024).toFixed(0)}KB`).join("  ")}`);
  console.log(`三进制（tritLossyFull 渐进，文本字节口径=每trit一字符，对三进制最不利）:`);

  // 一次编码全档（verify91 语义：cums 全渐进，L 级），逐级解码取 PSNR
  let lastDecoded = null;
  const { text, zeroStats } = photoToLossy2FullPrg(pixels, w, h, CUMS, true);
  const bytes = Buffer.byteLength(text, "utf-8");
  const trits = (text.match(/[T01]/g) ?? []).length;
  let prevP = -1, mono = true;
  const curve = [];
  for (let level = 0; level < CUMS.length; level++) {
    const last = lossy2FullPrgToPhoto(text, level);
    const p = psnr(pixels, last.pixels);
    if (p < prevP - 0.01) mono = false;
    prevP = p;
    const z = zeroStats[level];
    const zeroPct = z ? Math.round(100 * (z.zY + z.zCb + z.zCr) / 3) : 0; // zeroStats 是比例(0~1)
    // 渐进传输近似：传到该级的字节 ≈ 总字节 × (level+1)/L（均匀近似，标注）
    const approxBytes = Math.round(bytes * (level + 1) / CUMS.length);
    curve.push({ level, psnr: p, approxBytes });
    console.log(`  L${level} G=${CUMS[level]}: ${p.toFixed(2)}dB  传至本级≈${(approxBytes / 1024).toFixed(0)}KB  0占比${zeroPct}%`);
  }
  lastDecoded = { p: prevP, bytes, trits, text };
  ok(mono, `${name} PSNR 单调递增（渐进语义）`);

  // 末级无损 round-trip
  const fin = lossy2FullPrgToPhoto(lastDecoded.text, CUMS.length - 1);
  let diff = 0;
  for (let i = 0; i < pixels.length; i++) {
    if (fin.pixels[i].r !== pixels[i].r || fin.pixels[i].g !== pixels[i].g || fin.pixels[i].b !== pixels[i].b) diff++;
  }
  ok(diff === 0, `${name} 末级（finalRgb）完全无损 round-trip`, diff ? `${diff} 像素差` : `${(lastDecoded.bytes / 1024).toFixed(0)}KB vs PNG ${rd.pngBytes / 1024}KB`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
