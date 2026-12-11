/**
 * verify173 —— TCV3 三态视频码流（时域残差 + 零游程 + 三元 Huffman）
 *
 * 验证：Q=1 在 RGB27 内无损、Q=2 率失真单调、零游程跨 9841 分段、
 * 码流驻池往返、帧类型/GOP、长零游程（全平帧）边界。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import {
  encodeVideo3, VideoDecoder3, demoSource3, V3_HEADER_CELLS, V3_MAGIC, V3_LEVELS,
} from "./dist/core/ternaryVideo3.js";
import { rgbUnlevel } from "./dist/core/tritRGB.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 176, H = 256, N = 12, FPS = 24;
const src = demoSource3(W, H, N, FPS);
const n = W * H;

console.log("=== verify173 · TCV3（时域残差 + 零游程 + 三元 Huffman） ===\n");
const v1 = encodeVideo3(src, { q: 1, gop: N });
const v2 = encodeVideo3(src, { q: 2, gop: N });
console.log(`  Q=1: ${v1.cells} 格 / ${v1.rawCells} 原始 = ${v1.ratio.toFixed(2)}× · 池 ${v1.poolSeconds.toFixed(1)}s`);
console.log(`  Q=2: ${v2.cells} 格 / ${v2.rawCells} 原始 = ${v2.ratio.toFixed(2)}× · 池 ${v2.poolSeconds.toFixed(1)}s\n`);

function decodeAll(v) {
  const dec = new VideoDecoder3(v.stream);
  const out = [];
  for (let t = 0; t < v.count; t++) {
    const got = dec.next();
    if (!got) throw new Error(`解码提前结束 @${t}`);
    out.push(got.frame);
  }
  return out;
}
function exact(a, b) {
  for (let t = 0; t < a.length; t++) {
    const s = b.frame(t);
    for (let i = 0; i < n; i++) {
      if (a[t].r[i] !== s.r[i] || a[t].g[i] !== s.g[i] || a[t].b[i] !== s.b[i]) return false;
    }
  }
  return true;
}
function psnr(decoded, source) {
  let se = 0, cnt = 0;
  for (let t = 0; t < decoded.length; t++) {
    const s = source.frame(t), d = decoded[t];
    for (let i = 0; i < n; i++) {
      const dr = rgbUnlevel(d.r[i]) - rgbUnlevel(s.r[i]);
      const dg = rgbUnlevel(d.g[i]) - rgbUnlevel(s.g[i]);
      const db = rgbUnlevel(d.b[i]) - rgbUnlevel(s.b[i]);
      se += dr * dr + dg * dg + db * db;
      cnt += 3;
    }
  }
  return 10 * Math.log10((255 * 255) / (se / cnt));
}

const d1 = decodeAll(v1);
const d2 = decodeAll(v2);

ok(v1.stream[0] === V3_MAGIC && v1.headerCells === V3_HEADER_CELLS && v1.levels === V3_LEVELS,
  "TCV3 头：magic/版本/参数/色深模式可解析", `header=${v1.headerCells} 格`);

ok(exact(d1, src), "Q=1 在 RGB27 内逐级无损（I 帧空间预测 + P 帧时域预测）");

ok(v1.frames[0].type === "I" && v1.frames.slice(1).every((f) => f.type === "P"),
  "GOP=12：1 个 I 帧 + 11 个 P 帧", v1.frames.map((f) => f.type).join(""));

ok(v1.ratio > 5, "Q=1 合成动画压缩 > 5×", `${v1.ratio.toFixed(2)}×`);

ok(v2.cells < v1.cells && psnr(d2, src) < psnr(d1, src),
  "Q=2 码流更小、PSNR 更低（率失真单调）", `Q2 ${v2.ratio.toFixed(2)}× / ${psnr(d2, src).toFixed(1)}dB`);

// 高对比合成源是 Q=2 死区量化的压力测试；真实视频 Q=2 实测 31.6dB
ok(psnr(d2, src) > 18, "Q=2 在高对比压力源上仍 > 18 dB", `${psnr(d2, src).toFixed(1)}dB`);

// 长零游程：200×300 全平帧，每通道 60,000 个零，必须跨 9841 分段
const flat = {
  w: 200, h: 300, fps: 24, count: 1,
  frame() {
    const m = 200 * 300;
    return { r: new Int8Array(m), g: new Int8Array(m), b: new Int8Array(m) };
  },
};
const vf = encodeVideo3(flat, { q: 1, gop: 1 });
const df = new VideoDecoder3(vf.stream).next();
let flatOk = !!df;
if (df) for (let i = 0; i < 200 * 300; i++) if (df.frame.r[i] || df.frame.g[i] || df.frame.b[i]) flatOk = false;
ok(flatOk, "零游程跨 9841 分段（200×300 全平帧 60,000 零/通道）", `${vf.cells} 格`);
ok(vf.ratio > 50, "全平帧零游程压缩 > 50×", `${vf.ratio.toFixed(1)}×`);

// 码流驻池往返
const pool = new TernaryFlatStore(14);
const AT = 100000;
for (let i = 0; i < v1.stream.length; i++) pool.raw.writeRawAt(AT + i, v1.stream[i]);
const back = new Array(v1.stream.length);
for (let i = 0; i < v1.stream.length; i++) back[i] = pool.raw.readAt(AT + i) ?? "0";
const dBack = decodeAll({ ...v1, stream: back });
let poolOk = true;
for (let t = 0; t < N; t++) for (let i = 0; i < n; i++) {
  if (dBack[t].r[i] !== src.frame(t).r[i] || dBack[t].g[i] !== src.frame(t).g[i] || dBack[t].b[i] !== src.frame(t).b[i]) poolOk = false;
}
ok(poolOk, "TCV3 码流整体驻 3¹⁴ 池，读回解码逐级无损", `bad=${poolOk ? 0 : "有"}`);

// 帧头长度/偏移自洽
let pos = V3_HEADER_CELLS, headerOk = true;
for (const f of v1.frames) {
  if (f.offset !== pos + 3) headerOk = false;
  pos += 3 + f.length;
}
ok(headerOk && pos === v1.stream.length, "帧头 [type][lenLo][lenHi] 偏移/长度自洽", `end=${pos}/${v1.stream.length}`);

ok(v1.poolSeconds > 3, "Q=1 池容量 > 3s（3¹⁴）", `${v1.poolSeconds.toFixed(1)}s`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  TCV3：空间/时域 DPCM + 零游程 + 三元 Huffman，Q=1 无损、Q=2 能看");
if (fail > 0) process.exit(1);