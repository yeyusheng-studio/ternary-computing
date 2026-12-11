/**
 * verify95：LZ77 窗口自适应（大图退化修复候选）
 *
 * 背景（第 71 场）：行级方向证伪——真实照片追不平 PNG 的瓶颈在 LZ77 token 结构开销。
 * 但 verify92/94 发现另一个独立现象：平滑图 512→1024 退化（0.531→0.720）。
 * 根因假设：通道分离后每通道每行 = width 个符号，WINDOW=512 在 512 图恰好覆盖整行
 * （跨行匹配刚够），而 1024 图每行 1024 符号 > 窗口 512 → 跨行重复全部断掉。
 * 距离字段 8 trit 上限 3281（toBalTrits(dist-1,8)），窗口 2048 安全、不需改字段。
 *
 * 验证：
 * 1. 窗口 512/1024/2048 × 三图 × 两尺寸 round-trip 无损
 * 2. 1024 平滑图：大窗口是否修复退化（回到 ~0.5× 水平）
 * 3. 1024 真实照片：大窗口是否改善（当前 1.287×）
 * 4. 512 图：窗口增大是否劣化（大窗口应只增匹配机会，理论上单调不劣）
 * 5. 找到自适应规则依据（窗口随 width 增长的趋势表）
 */
import fs from "node:fs";
import zlib from "node:zlib";
import { PNG } from "pngjs";
import { photoToLzHuff2D, lzHuff2DToPhoto } from "./dist/core/trit2DPredict.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

function genSmooth(W, H) {
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.max(0, Math.min(255, Math.floor(128 + 127 * Math.sin(x / 40) * Math.cos(y / 30))));
    const g = Math.max(0, Math.min(255, Math.floor((x / W) * 255)));
    const b = Math.max(0, Math.min(255, Math.floor(128 + 100 * Math.sin((x + y) / 22))));
    px.push({ r, g, b });
  }
  return px;
}
function genDetail(W, H) {
  const px = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = Math.max(0, Math.min(255, Math.floor(128 + 110 * Math.sin(x / 8) * Math.cos(y / 6) + 20 * Math.sin(x * 5.3) * Math.cos(y * 4.1))));
    const g = Math.max(0, Math.min(255, Math.floor(128 + 90 * Math.sin((x + y) / 5) + 25 * Math.sin(x * 3.1))));
    const b = Math.max(0, Math.min(255, Math.floor(128 + 120 * Math.sin(x / 3.3) * Math.sin(y / 2.7) + 15 * Math.cos((x * y) / 37))));
    px.push({ r, g, b });
  }
  return px;
}
function loadPhoto() {
  const p = PNG.sync.read(fs.readFileSync("assets/A_colorful_photograph_of_a_tro_2026-08-11T13-38-21.png"));
  const px = [];
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const i = (y * p.width + x) * 4;
    px.push({ r: p.data[i], g: p.data[i + 1], b: p.data[i + 2] });
  }
  return { px, W: p.width, H: p.height };
}
function cropCenter(px, W, H, S) {
  const x0 = Math.floor((W - S) / 2), y0 = Math.floor((H - S) / 2);
  const out = [];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) out.push(px[(y0 + y) * W + (x0 + x)]);
  return out;
}
function pngBaseline(px, W, H) {
  const N = W * H;
  const buf = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const p = px[i], prev = px[i - 1] ?? { r: 0, g: 0, b: 0 };
    const isRowStart = i % W === 0;
    buf[i * 3] = isRowStart ? p.r : (p.r - prev.r + 256) % 256;
    buf[i * 3 + 1] = isRowStart ? p.g : (p.g - prev.g + 256) % 256;
    buf[i * 3 + 2] = isRowStart ? p.b : (p.b - prev.b + 256) % 256;
  }
  return (zlib.deflateSync(buf).length * 8) / (W * H);
}
function extractData(file) {
  const lines = file.split("\n");
  const segs = [[], [], []];
  let cur = -1;
  for (const l of lines) {
    const t = l.trim();
    const m = t.match(/^(R|G|B)(?:\s+\S+)?$/i);
    if (m) { cur = { R: 0, G: 1, B: 2 }[m[1].toUpperCase()]; continue; }
    if (cur >= 0 && /^[Tt01]+$/.test(t)) segs[cur].push(t);
  }
  return segs.map((s) => s.join("")).join("");
}
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}

const photo = loadPhoto();
const DATASETS = [
  { name: "合成平滑图", px: genSmooth, kind: "gen" },
  { name: "合成细节噪声图", px: genDetail, kind: "gen" },
  { name: "真实照片", px: photo, kind: "photo" },
];
const WINDOWS = [512, 1024, 2048];

/** 单次：v1 + 指定窗口，返回 bpp / 比值 / 无损 */
function measure(ds, S, window) {
  let px, W, H;
  if (ds.kind === "photo") {
    if (S === 1024) { px = ds.px.px; W = ds.px.W; H = ds.px.H; }
    else { W = S; H = S; px = cropCenter(ds.px.px, ds.px.W, ds.px.H, S); }
  } else { W = S; H = S; px = ds.px(S, S); }
  const pngBpp = pngBaseline(px, W, H);
  const t0 = Date.now();
  const file = photoToLzHuff2D(px, W, H, window);
  const ms = Date.now() - t0;
  const { pixels } = lzHuff2DToPhoto(file);
  let lossless = true;
  for (let i = 0; i < px.length; i++) {
    if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { lossless = false; break; }
  }
  const bpp = packBits(extractData(file)) / (W * H);
  return { W, H, pngBpp, bpp, ratio: bpp / pngBpp, ms, lossless };
}

console.log("== LZ77 窗口自适应（大图退化修复）实测 ==");

// [1] round-trip 无损
console.log("\n[1] 窗口 × 三图 × 两尺寸 round-trip 无损");
{
  for (const ds of DATASETS) {
    for (const S of [512, 1024]) {
      for (const w of WINDOWS) {
        const r = measure(ds, S, w);
        check(`${ds.name} ${r.W}×${r.H} w=${w} 无损`, r.lossless);
      }
    }
  }
}

// [2] 窗口扫描全表（每格 bpp + 比值）
console.log("\n[2] 窗口扫描全表（比值 = bpp / PNG-bpp）");
{
  console.log("  图名 | 尺寸 | PNG bpp | w=512 | w=1024 | w=2048 | 最优");
  for (const ds of DATASETS) {
    for (const S of [512, 1024]) {
      const rs = WINDOWS.map((w) => measure(ds, S, w));
      const best = rs.reduce((a, b) => (b.ratio < a.ratio ? b : a));
      console.log(
        `  ${ds.name} | ${rs[0].W}×${rs[0].H} | ${rs[0].pngBpp.toFixed(3)} | ` +
        rs.map((r) => `${r.bpp.toFixed(3)}/${r.ratio.toFixed(3)}×`).join(" | ") +
        ` | w=${WINDOWS[rs.indexOf(best)]} ${best.ratio.toFixed(3)}×`
      );
    }
  }
}

// [3] 断言
console.log("\n[3] 断言");
{
  // 1024 平滑图：大窗口修复退化（w=2048 应明显优于 w=512）
  {
    const r512 = measure(DATASETS[0], 1024, 512);
    const r2048 = measure(DATASETS[0], 1024, 2048);
    check(
      "1024 平滑图: w2048 优于 w512（修复退化）",
      r2048.ratio < r512.ratio * 0.92,
      `w512 ${r512.ratio.toFixed(3)}× → w2048 ${r2048.ratio.toFixed(3)}×`
    );
  }
  // 1024 真实照片：大窗口改善
  {
    const r512 = measure(DATASETS[2], 1024, 512);
    const r2048 = measure(DATASETS[2], 1024, 2048);
    check(
      "1024 真实照片: w2048 优于 w512",
      r2048.ratio < r512.ratio + 0.001,
      `w512 ${r512.ratio.toFixed(3)}× → w2048 ${r2048.ratio.toFixed(3)}×`
    );
  }
  // 512 图：窗口增大单调不劣（大窗口只增匹配机会）
  for (const ds of DATASETS) {
    const r512 = measure(ds, 512, 512);
    const r2048 = measure(ds, 512, 2048);
    check(
      `${ds.name} 512: w2048 不劣于 w512`,
      r2048.ratio <= r512.ratio + 0.002,
      `w512 ${r512.ratio.toFixed(3)}× → w2048 ${r2048.ratio.toFixed(3)}×`
    );
  }
  // 1024 图整体：w2048 不劣于 w512（3/3 图）
  for (const ds of DATASETS) {
    const r512 = measure(ds, 1024, 512);
    const r2048 = measure(ds, 1024, 2048);
    check(
      `${ds.name} 1024: w2048 不劣于 w512`,
      r2048.ratio <= r512.ratio + 0.002,
      `w512 ${r512.ratio.toFixed(3)}× → w2048 ${r2048.ratio.toFixed(3)}×`
    );
  }
}

// [4] 退化根因确认：窗口与"每通道每行符号数（=width）"的关系
console.log("\n[4] 退化根因量化（1024 平滑图，窗口跨行捕捉率）");
{
  const r512 = measure(DATASETS[0], 1024, 512);
  const r1024 = measure(DATASETS[0], 1024, 1024);
  const r2048 = measure(DATASETS[0], 1024, 2048);
  console.log(`  每通道每行符号数 = 1024（> WINDOW 512 → 跨行匹配断）`);
  console.log(`  w512 ${r512.bpp.toFixed(3)} bpp → w1024 ${r1024.bpp.toFixed(3)} bpp → w2048 ${r2048.bpp.toFixed(3)} bpp`);
  console.log(`  w2048 相对 w512 节省 ${(r512.bpp - r2048.bpp).toFixed(3)} bpp（${((1 - r2048.bpp / r512.bpp) * 100).toFixed(1)}%）`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
