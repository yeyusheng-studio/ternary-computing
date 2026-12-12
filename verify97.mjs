/**
 * verify97：场景级自适应决策层（.tphoto-auto 双跑取 min）
 *
 * 待办（discussion-log 第 73/74 场）：场景级自适应决策层。
 *
 * 背景：LZ77 路径（.tphoto-lzh2d）赢合成/受控场景，纯预测自适应+算术（.tphoto-arith）
 * 赢真实照片。第 74 场探针证实无单一廉价判据能完美分界，故决策层=双跑取 min。
 * photoToPhotoAuto 自动选 lzh2d / arith 中 bpp 更低者，格式用 P 字段标记路径。
 *
 * 验证：
 * 1. 三图 × 两尺寸 round-trip 无损（.tphoto-auto）
 * 2. 自动选择的 bpp = min(lzh2d, arith)（正确性）
 * 3. 自动选择覆盖全景：平滑→lzh2d、真实照片→arith（各图最优路径）
 * 4. 解码路由正确（P 字段两种路径都能解）
 */
import fs from "node:fs";
import zlib from "node:zlib";
import { PNG } from "pngjs";
import { photoToLzHuff2D, lzHuff2DToPhoto } from "./dist/core/trit2DPredict.js";
import { photoToPhotoArith, photoArithToPhoto } from "./dist/core/tritPhotoArith.js";
import { photoToPhotoAuto, photoAutoToPhoto } from "./dist/core/tritPhotoAuto.js";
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
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}
function extractStream(file) {
  let out = "";
  for (const l of file.split("\n")) {
    const t = l.trim();
    if (/^[Tt01]+$/.test(t)) out += t;
  }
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

const photo = loadPhoto();
const DATASETS = [
  { name: "合成平滑图", px: genSmooth, kind: "gen" },
  { name: "合成细节噪声图", px: genDetail, kind: "gen" },
  { name: "真实照片", px: photo, kind: "photo" },
];

// 缓存：同一图/尺寸的 auto 编码只跑一次（auto 内部双跑 lzh2d+arith，重复调用最贵）
const AUTO_CACHE = new Map();
function autoCached(ds, px, W, H) {
  const k = `${ds.name}:${W}x${H}`;
  if (!AUTO_CACHE.has(k)) AUTO_CACHE.set(k, photoToPhotoAuto(px, W, H));
  return AUTO_CACHE.get(k);
}

console.log("== 场景级自适应决策层（.tphoto-auto 双跑取 min）==");

// [1] round-trip 无损 + 路径标记
console.log("\n[1] 三图 × 两尺寸 round-trip 无损 + 自动路径");
{
  for (const ds of DATASETS) {
    for (const S of [512, 1024]) {
      let px, W, H;
      if (ds.kind === "photo") {
        if (S === 1024) { px = ds.px.px; W = ds.px.W; H = ds.px.H; }
        else { W = S; H = S; px = cropCenter(ds.px.px, ds.px.W, ds.px.H, S); }
      } else { W = S; H = S; px = ds.px(S, S); }
      const file = autoCached(ds, px, W, H);
      const pLine = file.split("\n").find((l) => l.startsWith("P "));
      const path = pLine.trim().slice(2);
      const { pixels } = photoAutoToPhoto(file);
      let ok = true;
      for (let i = 0; i < px.length; i++) {
        if (pixels[i].r !== px[i].r || pixels[i].g !== px[i].g || pixels[i].b !== px[i].b) { ok = false; break; }
      }
      check(`${ds.name} ${W}×${H} 无损（自动=${path}）`, ok, `路径=${path}`);
    }
  }
}

// [2] 自动选择 = min(lzh2d, arith)，且选到各图最优路径
console.log("\n[2] 自动选择 bpp = min(lzh2d, arith)");
{
  for (const ds of DATASETS) {
    for (const S of [512, 1024]) {
      let px, W, H;
      if (ds.kind === "photo") {
        if (S === 1024) { px = ds.px.px; W = ds.px.W; H = ds.px.H; }
        else { W = S; H = S; px = cropCenter(ds.px.px, ds.px.W, ds.px.H, S); }
      } else { W = S; H = S; px = ds.px(S, S); }
      const N = W * H;
      const lzBpp = packBits(extractStream(photoToLzHuff2D(px, W, H))) / N;
      const arFile = photoToPhotoArith(px, W, H);
      const arBpp = packBits(extractStream(arFile)) / N;
      const autoFile = autoCached(ds, px, W, H);
      const autoBpp = packBits(extractStream(autoFile)) / N;
      const expectMin = Math.min(lzBpp, arBpp);
      const pLine = autoFile.split("\n").find((l) => l.startsWith("P "));
      const path = pLine.trim().slice(2);
      check(
        `${ds.name} ${W}×${H}: auto=${autoBpp.toFixed(3)} == min(${expectMin.toFixed(3)})`,
        Math.abs(autoBpp - expectMin) < 0.01,
        `lzh2d ${lzBpp.toFixed(3)} / arith ${arBpp.toFixed(3)} → auto ${autoBpp.toFixed(3)} (${path})`
      );
    }
  }
}

// [3] 全景覆盖：平滑→lzh2d、真实照片→arith、细节→lzh2d
console.log("\n[3] 全景最优路径（自动应选到各图最优）");
{
  const expectations = [
    { name: "合成平滑图", want: "lzh2d" },
    { name: "合成细节噪声图", want: "lzh2d" },
    { name: "真实照片", want: "arith" },
  ];
  for (const exp of expectations) {
    const ds = DATASETS.find((d) => d.name === exp.name);
    const { px, W, H } = ds.kind === "photo" ? { px: ds.px.px, W: ds.px.W, H: ds.px.H } : { px: ds.px(512, 512), W: 512, H: 512 };
    const file = autoCached(ds, px, W, H);
    const pLine = file.split("\n").find((l) => l.startsWith("P "));
    const path = pLine.trim().slice(2);
    check(`${exp.name}: 自动选 ${exp.want}`, path === exp.want, `got ${path}`);
  }
}

// [4] PNG 对比全景
console.log("\n[4] 自动决策 vs PNG（全景）");
{
  for (const ds of DATASETS) {
    for (const S of [512, 1024]) {
      let px, W, H;
      if (ds.kind === "photo") {
        if (S === 1024) { px = ds.px.px; W = ds.px.W; H = ds.px.H; }
        else { W = S; H = S; px = cropCenter(ds.px.px, ds.px.W, ds.px.H, S); }
      } else { W = S; H = S; px = ds.px(S, S); }
      const pngBpp = pngBaseline(px, W, H);
      const autoFile = autoCached(ds, px, W, H);
      const autoBpp = packBits(extractStream(autoFile)) / (W * H);
      const pLine = autoFile.split("\n").find((l) => l.startsWith("P "));
      console.log(`  ${ds.name} ${W}×${H}: auto ${autoBpp.toFixed(3)} bpp = ${(autoBpp / pngBpp).toFixed(3)}× (${pLine.trim().slice(2)})`);
    }
  }
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
