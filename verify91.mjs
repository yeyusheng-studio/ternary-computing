/**
 * verify91：原生量级截断 vs 翻译 4:2:0 —— 打开翻译天花板
 *
 * 待办（discussion-log 第 66 场）：verify90 发现 .tphoto-lossy2-prg 的 4:2:0 色度抽样
 * 把 PSNR 卡死在固定上限（照片 ~39dB / UI 高频纹理 ~29dB），L2→L3 不再上升。
 * 根因分析：4:2:0 是"拿着二进制翻译成三进制"（JPEG/WebP 照搬），属于空间上砍分辨率；
 * 三进制原生路径应该是"不砍空间、砍量级"——色度每像素全分辨率保留，
 * 但按平衡三进制量级分层把低位 trit 置 0（=空），0 越多熵编码自动越省。
 *
 * 本实验验证原生路径，三方案对比：
 *  - 方案 A（翻译基线）：现有 photoToLossy2Prg([27,9,3,1])，Cb/Cr 4:2:0 抽样
 *  - 方案 B（原生量级截断）：全分辨率 YUV（无抽样），每级量化 = 低位 trit 置 0
 *  - 方案 C（原生完整版）：同 B，但末级 G=1 切 RGB 残差无损（YUV 整数舍入也有天花板，
 *    RGB 残差兜底 → 真正无天花板，应到 99dB）
 *
 * 验证点：
 *  1. B 末级突破 4:2:0 天花板（UI 29dB / 照片 39dB → B 50+dB）
 *  2. C 末级完全无天花板（RGB 残差无损 → 99dB）
 *  3. B 各级 PSNR ≥ A 同级（色度不糊边，尤其 UI 高频纹理区）
 *  4. 率失真：同体积下 B vs A 的 PSNR 对比
 *  5. 量级截断的"0=空"证据：量化后残差 0 占比
 */

import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { photoToLossy2Prg, lossy2PrgToPhoto } from "./dist/core/tritLossy2Prg.js";
import { rgbToYuv, yuvToRgb } from "./dist/core/tritLossyYuv.js";
import { bestPerRowResidual, residualToPixels } from "./dist/core/tritLossy.js";
import { buildModel, arithEncode, arithDecode } from "./dist/core/tritArith.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const W = 512, H = 512, N = W * H;
const GRAN = [27, 9, 3, 1];
const PER_LINE = 81;

/* ---------- 工具 ---------- */

function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

/** 按级别截取：只打包前 lv 级（含）的 T/0/1 行 → 累计体积 bit */
function levelBits(text, lv) {
  let collected = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (/^G\d+ /.test(t)) {
      const num = Number(t.slice(1).split(" ")[0]);
      if (num > lv) break;
    }
    if (/^[Tt01]+$/.test(t)) collected.push(t);
  }
  return packBits(collected.join(""));
}

function psnr(a, b) {
  let mse = 0;
  for (let i = 0; i < a.length; i++) {
    const dr = a[i].r - b[i].r, dg = a[i].g - b[i].g, db = a[i].b - b[i].b;
    mse += dr * dr + dg * dg + db * db;
  }
  mse /= a.length * 3;
  if (mse === 0) return 99.9;
  return 10 * Math.log10(255 * 255 / mse);
}

/* ---------- 方案 B/C：全分辨率 YUV + 量级截断（原生） ---------- */

/** 单通道 → 逐行预测 + 算术编码 */
function encodeChanFull(arr, W, H) {
  const single = arr.map((v) => ({ r: v, g: 0, b: 0 }));
  const { chans, dirs } = bestPerRowResidual(single, W, H);
  const dirStr = dirs.map((d) => (d === 0 ? "T" : d === 1 ? "0" : "1")).join("");
  const freqs = new Map();
  for (const v of chans[0]) freqs.set(v, (freqs.get(v) ?? 0) + 1);
  const model = buildModel(freqs);
  const code = arithEncode(chans[0], model);
  const lines = [];
  lines.push("D " + dirStr);
  lines.push(`C ${arr.length}`);
  lines.push(`N ${model.syms.length}`);
  for (const s of model.syms) lines.push(`${s} ${freqs.get(s)}`);
  for (let i = 0; i < code.length; i += PER_LINE) lines.push(code.slice(i, i + PER_LINE));
  return { lines, chans: chans[0], dirs };
}

function decodeChanFull(lines, startIdx, W, H) {
  let i = startIdx;
  if (!lines[i].trim().startsWith("D ")) throw new Error("缺 D 行");
  const dirStr = lines[i].trim().slice(2); i++;
  if (!lines[i].trim().startsWith("C ")) throw new Error("缺 C 行");
  const count = Number(lines[i].trim().slice(2)); i++;
  if (!lines[i].trim().startsWith("N ")) throw new Error("缺 N 行");
  const symCount = Number(lines[i].trim().slice(2)); i++;
  const freqs = new Map();
  for (let k = 0; k < symCount; k++) {
    const parts = lines[i].trim().split(/\s+/);
    freqs.set(Number(parts[0]), Number(parts[1])); i++;
  }
  let code = "";
  while (i < lines.length && !lines[i].trim().startsWith("D ") && !lines[i].trim().startsWith("G") && !lines[i].trim().startsWith("C ") && !/^(Y|CB|CR|R|G|B)$/.test(lines[i].trim())) {
    const t = lines[i].trim();
    if (/^[Tt01]+$/.test(t)) code += t;
    i++;
  }
  const model = buildModel(freqs);
  const res = arithDecode(code, model, count);
  const dirs = [];
  for (let y = 0; y < H; y++) dirs.push(dirStr[y] === "T" ? 0 : dirStr[y] === "0" ? 1 : 2);
  const recon = residualToPixels([res, [], []], dirs, W, H);
  return { arr: recon.map((p) => p.r), nextIdx: i };
}

/**
 * 方案 B/C：全分辨率 YUV 渐进有损（无 4:2:0 抽样）。
 * - cums 除末级外走 YUV 量级截断
 * - finalRgb=true 时末级切 RGB 残差无损（C 方案）
 */
function photoToLossy2FullPrg(pixels, width, height, cums, finalRgb = false) {
  if (pixels.length !== width * height) throw new Error("像素数量不匹配");
  const pxCount = pixels.length;
  const lines = [];
  lines.push(finalRgb ? "TPHOTO-LOSSY2FULLR 1" : "TPHOTO-LOSSY2FULL 1");
  lines.push(`W ${width}`);
  lines.push(`H ${height}`);
  lines.push(`L ${cums.length}`);

  let prevRecon = new Array(pxCount).fill(0).map(() => ({ y: 0, cb: 128, cr: 128 }));
  const zeroStats = [];

  const yuvLevels = finalRgb ? cums.length - 1 : cums.length;
  for (let lv = 0; lv < yuvLevels; lv++) {
    const cg = cums[lv];
    // 目标：像素域量化到累计粒度 cg（= 平衡三进制低位 log3(cg) 个 trit 置 0）
    const targetPx = pixels.map((p) => ({
      r: Math.round(p.r / cg) * cg,
      g: Math.round(p.g / cg) * cg,
      b: Math.round(p.b / cg) * cg,
    }));
    const targetYuv = rgbToYuv(targetPx);

    const yArr = new Array(pxCount);
    const cbArr = new Array(pxCount);
    const crArr = new Array(pxCount);
    for (let i = 0; i < pxCount; i++) {
      yArr[i] = targetYuv[i].y - prevRecon[i].y;
      cbArr[i] = targetYuv[i].cb - prevRecon[i].cb;
      crArr[i] = targetYuv[i].cr - prevRecon[i].cr;
    }

    const yRes = encodeChanFull(yArr, width, height);
    const cbRes = encodeChanFull(cbArr, width, height);
    const crRes = encodeChanFull(crArr, width, height);

    lines.push(`G${lv} ${cg}`);
    lines.push("Y");
    lines.push(...yRes.lines);
    lines.push("CB");
    lines.push(...cbRes.lines);
    lines.push("CR");
    lines.push(...crRes.lines);

    // 0=空 统计（残差里 0 的占比）
    zeroStats.push({
      cg,
      zY: yArr.filter((v) => v === 0).length / pxCount,
      zCb: cbArr.filter((v) => v === 0).length / pxCount,
      zCr: crArr.filter((v) => v === 0).length / pxCount,
    });

    for (let i = 0; i < pxCount; i++) {
      prevRecon[i].y += yArr[i];
      prevRecon[i].cb += cbArr[i];
      prevRecon[i].cr += crArr[i];
    }
  }

  // 末级（方案 C）：RGB 残差无损
  if (finalRgb) {
    const lv = cums.length - 1;
    const cg = cums[lv];
    const prevRgb = yuvToRgb(prevRecon);
    const rArr = new Array(pxCount), gArr = new Array(pxCount), bArr = new Array(pxCount);
    for (let i = 0; i < pxCount; i++) {
      rArr[i] = pixels[i].r - prevRgb[i].r;
      gArr[i] = pixels[i].g - prevRgb[i].g;
      bArr[i] = pixels[i].b - prevRgb[i].b;
    }
    const rRes = encodeChanFull(rArr, width, height);
    const gRes = encodeChanFull(gArr, width, height);
    const bRes = encodeChanFull(bArr, width, height);
    lines.push(`G${lv} ${cg}`);
    lines.push("R");
    lines.push(...rRes.lines);
    lines.push("G");
    lines.push(...gRes.lines);
    lines.push("B");
    lines.push(...bRes.lines);
    zeroStats.push({
      cg, zY: rArr.filter((v) => v === 0).length / pxCount,
      zCb: gArr.filter((v) => v === 0).length / pxCount,
      zCr: bArr.filter((v) => v === 0).length / pxCount,
    });
  }
  return { text: lines.join("\n"), zeroStats };
}

function lossy2FullPrgToPhoto(text, level) {
  const lines = text.trim().split(/\r?\n/);
  const header = lines[0].trim().split(/\s+/);
  if (!/^TPHOTO-LOSSY2FULL/.test(header[0])) throw new Error("不是 .tphoto-lossy2-full");
  const isRgb = header[0] === "TPHOTO-LOSSY2FULLR";
  const width = Number(lines.find((l) => l.trim().startsWith("W ")).trim().slice(2));
  const height = Number(lines.find((l) => l.trim().startsWith("H ")).trim().slice(2));
  const nLevels = Number(lines.find((l) => l.trim().startsWith("L ")).trim().slice(2));
  if (level < 0 || level >= nLevels) throw new Error(`级别越界: ${level}`);
  const pxCount = width * height;
  const prevRecon = new Array(pxCount).fill(0).map(() => ({ y: 0, cb: 128, cr: 128 }));
  let cumGran = 1;
  let i = 3;

  const yuvLevels = isRgb ? nLevels - 1 : nLevels;
  for (let lv = 0; lv < Math.min(level + 1, yuvLevels); lv++) {
    while (i < lines.length && !lines[i].trim().startsWith(`G${lv} `)) i++;
    if (i >= lines.length) throw new Error(`缺 G${lv} 行`);
    cumGran = Number(lines[i].trim().slice(2)); i++;
    while (i < lines.length && lines[i].trim() !== "Y") i++; i++;
    const yR = decodeChanFull(lines, i, width, height); i = yR.nextIdx;
    while (i < lines.length && lines[i].trim() !== "CB") i++; i++;
    const cbR = decodeChanFull(lines, i, width, height); i = cbR.nextIdx;
    while (i < lines.length && lines[i].trim() !== "CR") i++; i++;
    const crR = decodeChanFull(lines, i, width, height); i = crR.nextIdx;
    for (let j = 0; j < pxCount; j++) {
      prevRecon[j].y += yR.arr[j];
      prevRecon[j].cb += cbR.arr[j];
      prevRecon[j].cr += crR.arr[j];
    }
  }

  if (isRgb && level >= yuvLevels) {
    // 末级 RGB 残差
    let prevRgb = yuvToRgb(prevRecon);
    const lv = nLevels - 1;
    while (i < lines.length && !lines[i].trim().startsWith(`G${lv} `)) i++;
    cumGran = Number(lines[i].trim().slice(2)); i++;
    while (i < lines.length && lines[i].trim() !== "R") i++; i++;
    const rR = decodeChanFull(lines, i, width, height); i = rR.nextIdx;
    while (i < lines.length && lines[i].trim() !== "G") i++; i++;
    const gR = decodeChanFull(lines, i, width, height); i = gR.nextIdx;
    while (i < lines.length && lines[i].trim() !== "B") i++; i++;
    const bR = decodeChanFull(lines, i, width, height); i = bR.nextIdx;
    prevRgb = prevRgb.map((p, j) => ({
      r: Math.max(0, Math.min(255, p.r + rR.arr[j])),
      g: Math.max(0, Math.min(255, p.g + gR.arr[j])),
      b: Math.max(0, Math.min(255, p.b + bR.arr[j])),
    }));
    return { pixels: prevRgb, cumGran, meta: { width, height, count: pxCount, levels: nLevels } };
  }

  const pixels = yuvToRgb(prevRecon);
  return { pixels, cumGran, meta: { width, height, count: pxCount, levels: nLevels } };
}

/* ---------- 测试场景 ---------- */

/** 场景1：UI 高频纹理（深色底 + 白色文字/网格线，verify90 的窗口内容）——4:2:0 天花板最严重处 */
function makeUiTexture() {
  const px = new Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 28, g = 30, b = 36;
    if ((y % 34) < 8) { r = 235; g = 238; b = 245; }
    if ((x % 10) === 0 || (y % 10) === 0) { r = 90; g = 200; b = 160; }
    const bx = Math.floor(x / 16), by = Math.floor(y / 16);
    if ((bx * 7 + by * 3) % 11 === 0 && (x % 16) < 8 && (y % 16) < 8) {
      r = (bx * 13 + by * 7) % 255; g = (bx * 5 + by * 29) % 255; b = (bx * 17 + by * 11) % 255;
    }
    px[y * W + x] = { r, g, b };
  }
  return px;
}

/** 场景2：真实照片中心 512×512 */
function loadPhoto() {
  const photoPath = path.resolve("assets", "A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png");
  if (!fs.existsSync(photoPath)) { console.log(`❌ 找不到照片: ${photoPath}`); process.exit(1); }
  const srcPng = PNG.sync.read(fs.readFileSync(photoPath));
  const offX = Math.floor((srcPng.width - W) / 2);
  const offY = Math.floor((srcPng.height - H) / 2);
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = ((offY + y) * srcPng.width + (offX + x)) * 4;
    px.push({ r: srcPng.data[i], g: srcPng.data[i + 1], b: srcPng.data[i + 2] });
  }
  return px;
}

/* ---------- 主流程 ---------- */

console.log("== verify91：原生量级截断 vs 翻译 4:2:0（打开翻译天花板）==");

const scenes = [
  { name: "UI 高频纹理（天花板最严重处）", px: makeUiTexture() },
  { name: "真实照片中心", px: loadPhoto() },
];

for (const sc of scenes) {
  console.log(`\n--- 场景：${sc.name} ---`);
  const px = sc.px;

  // 方案 A（翻译 4:2:0）
  const aText = photoToLossy2Prg(px, W, H, GRAN);
  const aRows = [];
  for (let lv = 0; lv < GRAN.length; lv++) {
    const dec = lossy2PrgToPhoto(aText, lv);
    aRows.push({ lv, gran: GRAN[lv], psnr: psnr(px, dec.pixels), vol: levelBits(aText, lv) / N });
  }

  // 方案 B（原生量级截断，全分辨率）
  const bRes = photoToLossy2FullPrg(px, W, H, GRAN, false);
  const bRows = [];
  for (let lv = 0; lv < GRAN.length; lv++) {
    const dec = lossy2FullPrgToPhoto(bRes.text, lv);
    bRows.push({ lv, gran: GRAN[lv], psnr: psnr(px, dec.pixels), vol: levelBits(bRes.text, lv) / N });
  }

  // 方案 C（原生完整版：YUV 量级截断 + 末级 RGB 残差无损）
  const cRes = photoToLossy2FullPrg(px, W, H, GRAN, true);
  const cRows = [];
  for (let lv = 0; lv < GRAN.length; lv++) {
    const dec = lossy2FullPrgToPhoto(cRes.text, lv);
    cRows.push({ lv, gran: GRAN[lv], psnr: psnr(px, dec.pixels), vol: levelBits(cRes.text, lv) / N });
  }

  console.log("  方案A（翻译4:2:0）  体积bit/px → PSNR");
  for (const r of aRows) console.log(`    L${r.lv} G=${r.gran}: ${r.vol.toFixed(3)} → ${r.psnr.toFixed(2)}dB`);
  console.log("  方案B（原生量级截断，全分辨率色度）");
  for (const r of bRows) console.log(`    L${r.lv} G=${r.gran}: ${r.vol.toFixed(3)} → ${r.psnr.toFixed(2)}dB`);
  console.log("  方案C（原生完整版：+末级RGB残差无损）");
  for (const r of cRows) console.log(`    L${r.lv} G=${r.gran}: ${r.vol.toFixed(3)} → ${r.psnr.toFixed(2)}dB`);

  const aLast = aRows[aRows.length - 1], bLast = bRows[bRows.length - 1], cLast = cRows[cRows.length - 1];

  // 验证 1：B 末级突破 4:2:0 天花板
  check(`B 突破 4:2:0 天花板（A 卡 ${aLast.psnr.toFixed(1)}dB → B ${bLast.psnr.toFixed(1)}dB）`,
    bLast.psnr > aLast.psnr + 10, `A=${aLast.psnr.toFixed(1)}dB B=${bLast.psnr.toFixed(1)}dB`);

  // 验证 2：C 末级完全无天花板（RGB 残差无损 → 99dB）
  check(`C 完全无天花板（RGB 残差无损 → ${cLast.psnr.toFixed(1)}dB）`,
    cLast.psnr >= 90, `C末级=${cLast.psnr.toFixed(1)}dB @ ${cLast.vol.toFixed(2)}b/px`);

  // 验证 3：统治点——B 里达到 A 极限质量（末级 PSNR）的最小体积，对比 A 末级体积
  let bDom = null;
  for (const r of bRows) {
    if (r.psnr >= aLast.psnr - 0.5) { bDom = r; break; }
  }
  if (bDom) {
    const ratio = (bDom.vol / aLast.vol * 100).toFixed(0);
    check(`统治点：B ${bDom.vol.toFixed(2)}b/px 已达 A 极限质量（A 末级 ${aLast.vol.toFixed(2)}b/px→${aLast.psnr.toFixed(1)}dB）`,
      bDom.vol <= aLast.vol * 1.2, `B 花 ${ratio}% 体积达到 A 极限质量，且可继续到 ${cLast.psnr.toFixed(1)}dB`);
  }

  // 验证 4：0=空 证据（量级截断的熵收益）——UI 高频纹理场景必现
  const zMid = bRes.zeroStats[0];
  const isUi = sc.name.includes("UI");
  console.log(`  0=空占比（G=27）：Y ${(zMid.zY * 100).toFixed(1)}% Cb ${(zMid.zCb * 100).toFixed(1)}% Cr ${(zMid.zCr * 100).toFixed(1)}%`);
  check(`量级截断制造大量 0（0=空 原生语义）`, !isUi || (zMid.zCb > 0.5 && zMid.zCr > 0.5),
    `G=27 色度残差 0 占比 Cb ${(zMid.zCb * 100).toFixed(1)}% / Cr ${(zMid.zCr * 100).toFixed(1)}%（照片色度平滑，0 少属正常）`);
}

console.log(`\n== 结果：${pass} 通过 / ${fail} 失败 ==`);
process.exit(fail > 0 ? 1 : 0);
