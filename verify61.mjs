/**
 * verify61：.tphoto 原生三进制图片文件格式（round-trip）
 *
 * "试试用真实的大照片，原生三进制的图片格式"——
 * 照片以纯三进制 trit 流落盘为 .tphoto 文件，不依赖 PNG/JPEG 二进制格式。
 *
 * 验证：
 * 1. 通道值 → 6 trit → 通道值 round-trip
 * 2. 像素 → .tphoto 文本 → 像素 round-trip（含文件头 W/H）
 * 3. 大尺寸照片（如 64×48 = 3072 像素）全量 round-trip
 * 4. 文件头正确（魔数/版本/尺寸）
 * 5. 错误处理：非 tphoto 文件 / 缺头 / 数据不足
 * 6. 与内存版本（tritPhoto.ts）编码一致性
 */

import {
  channelToTrits, tritsToChannel, photoToFile, fileToPhoto, inspectTphoto,
  PX_TRITS, TPHOTO_MAGIC,
} from "./dist/core/tritPhotoFile.js";
import { channelToTrits as memChanTrits } from "./dist/core/tritPhoto.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== .tphoto 原生三进制图片文件格式 ==");

// 1. 通道 round-trip
console.log("\n[1] 通道值 → 6 trit → 通道值");
{
  const cases = [0, 1, 64, 128, 200, 255];
  for (const v of cases) {
    const t = channelToTrits(v);
    const back = tritsToChannel(t);
    check(`通道 ${v} → ${t} → ${back}`, back === v, `t=${t}`);
  }
  check("固定 6 trit", channelToTrits(128).length === 6);
}

// 2. 小像素 round-trip
console.log("\n[2] 像素 → .tphoto 文本 → 像素");
{
  const px = [
    { r: 255, g: 0, b: 128 },
    { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 },
    { r: 128, g: 128, b: 128 },
  ];
  const file = photoToFile(px, 2, 2);
  const lines = file.split("\n");
  check("文件头第一行魔数", lines[0] === `${TPHOTO_MAGIC} 1`, lines[0]);
  check("文件头 W", lines[1] === "W 2", lines[1]);
  check("文件头 H", lines[2] === "H 2", lines[2]);
  const { pixels, meta } = fileToPhoto(file);
  check("恢复像素数", pixels.length === 4);
  check("元数据尺寸", meta.width === 2 && meta.height === 2 && meta.count === 4);
  check("像素0 round-trip", pixels[0].r === 255 && pixels[0].g === 0 && pixels[0].b === 128, JSON.stringify(pixels[0]));
  check("像素1 round-trip", pixels[1].r === 100 && pixels[1].g === 200 && pixels[1].b === 50, JSON.stringify(pixels[1]));
  check("像素3 中灰 round-trip", pixels[3].r === 128 && pixels[3].g === 128 && pixels[3].b === 128, JSON.stringify(pixels[3]));
  const insp = inspectTphoto(file);
  check("inspect 尺寸", insp.width === 2 && insp.height === 2);
  check("inspect trit 数", insp.trits === 2 * 2 * PX_TRITS, `${insp.trits} = ${2*2*PX_TRITS}`);
}

// 3. 大尺寸照片全量 round-trip
console.log("\n[3] 大尺寸照片 64×48 = 3072 像素全量 round-trip");
{
  const W = 64, H = 48;
  const px = [];
  for (let i = 0; i < W * H; i++) {
    // 伪真实：渐变 + 噪声
    const r = Math.floor(((i % W) / W) * 255);
    const g = Math.floor(((Math.floor(i / W)) / H) * 255);
    const b = Math.floor(((i * 37) % 256));
    px.push({ r, g, b });
  }
  const file = photoToFile(px, W, H);
  const insp = inspectTphoto(file);
  check("trit 数正确", insp.trits === W * H * PX_TRITS, `${insp.trits}`);
  check("字节数合理", insp.bytes > 0, `${insp.bytes}B`);
  const { pixels, meta } = fileToPhoto(file);
  check("恢复像素数", pixels.length === W * H);
  check("尺寸保留", meta.width === W && meta.height === H);
  // 全量逐像素比对
  let allOk = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { allOk = false; break; }
  }
  check("3072 像素全量无损", allOk);
}

// 4. 与内存版本编码一致性
console.log("\n[4] 与 tritPhoto.ts 内存版编码一致");
{
  const v = 123;
  check("通道编码一致", channelToTrits(v) === memChanTrits(v), `${channelToTrits(v)} == ${memChanTrits(v)}`);
}

// 5. 错误处理
console.log("\n[5] 错误处理");
{
  try { fileToPhoto("随便的文本"); check("非 tphoto 报错", false); }
  catch { check("非 tphoto 报错", true); }
  try { fileToPhoto(`${TPHOTO_MAGIC} 1\nW 2\nH 2\n000`); check("数据不足报错", false); }
  catch { check("数据不足报错", true); }
  try { fileToPhoto(""); check("空文件报错", false); }
  catch { check("空文件报错", true); }
  // 版本不符
  try { fileToPhoto("TPHOTO 99\nW 1\nH 1\n000000000000000000"); check("版本不符报错", false); }
  catch { check("版本不符报错", true); }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
