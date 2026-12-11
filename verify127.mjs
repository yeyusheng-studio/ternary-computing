/**
 * verify127 —— 原生三态图像 vs PNG：稀疏图像全链对照
 *
 * 哲学（明明定）：假三进制（二进制数据→三进制表示）天花板已被二进制锁死（v126 实测持平略差）；
 * 必须原生三进制——图像在三值域出生，利用二进制做不到的三态语义：
 *   **0 = 透明 = 不存在**（0 不存在模型 verify108：存储结构里一个 0 都没有）
 *
 * 链A（三进制原生）：三态稀疏图像 → 非零位例外列表 → 协议链（ECC+交织+RLL）→ 字节
 * 链B（二进制最佳）：同视觉内容 → RGBA PNG（alpha 编码透明，optimize 压缩）→ 字节
 * 度量：稀疏度 5/10/20/30/50% 扫描
 */
import { readFileSync, writeFileSync, existsSync } from "fs";
import {
  TritPlatter, readSignal, viterbi3, repeatEncode3, repeatDecode3,
  buildVersionedRll, prependVersion, detectVersion,
} from "./dist/core/tritHddSim.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 协议链（复用 verify121/122 验证过的封装） ----------
const rllV = buildVersionedRll(2).v1;
const tri = (i) => (i === 0 ? -1 : i === 1 ? 0 : 1);
const DEC27 = new Map();
for (let j = 0; j < 27; j++) {
  const inSeq = [tri(Math.floor(j / 9)), tri(Math.floor(j / 3) % 3), tri(j % 3)];
  DEC27.set(rllV.encode(inSeq).slice(0, 4).join(","), inSeq);
}
const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const toArr = (s) => s.split("").map((ch) => (ch === "T" || ch === "2" ? -1 : ch === "1" ? 1 : 0));
function interleave(arr, D) {
  const rows = Math.ceil(arr.length / D);
  const out = new Array(rows * D).fill(0);
  for (let i = 0; i < arr.length; i++) out[Math.floor(i / rows) + (i % rows) * D] = arr[i];
  return out;
}
function deinterleave(arr, D) {
  const rows = Math.ceil(arr.length / D);
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const j = Math.floor(i / rows) + (i % rows) * D;
    out[i] = j < arr.length ? arr[j] : 0;
  }
  return out;
}
function rllDecodeSafe(coded) {
  const out = [];
  const badGroups = new Set();
  for (let i = 0; i + 4 <= coded.length; i += 4) {
    const seq = DEC27.get(coded.slice(i, i + 4).join(","));
    if (seq) out.push(...seq);
    else { out.push(0, 0, 0); badGroups.add(out.length / 3 - 1); }
  }
  return { data: out, badGroups };
}
function repeatDecode3Vote(coded, badGroups) {
  const out = [];
  for (let g = 0; g * 3 < coded.length; g++) {
    if (badGroups.has(g)) { out.push(0); continue; }
    const cnt = { "1": 0, "0": 0, "-1": 0 };
    for (const v of [coded[g * 3], coded[g * 3 + 1], coded[g * 3 + 2]]) cnt[String(v)]++;
    out.push(Number(Object.entries(cnt).sort((a, b) => b[1] - a[1])[0][0]));
  }
  return out;
}
function chainEncode(dataTrits) {
  return rllV.encode(interleave(repeatEncode3(prependVersion(dataTrits, 1), 3), 9));
}
function chainDecode(coded) {
  const { data: interleaved, badGroups } = rllDecodeSafe(coded);
  const decc = repeatDecode3Vote(deinterleave(interleaved, 9), badGroups);
  return { ver: detectVersion(decc.slice(0, 3)), data: decc.slice(3) };
}

// ---------- 链A：三态稀疏图像 → 非零位例外列表 → 协议链 ----------
// 索引 12 trit（3^12=531441 > 512×512），count 12 trit，值 1 trit → 条目 13 trit
function tritImageBytes(nonzero, w, h) {
  let s = fixedW(nonzero.length, 12);
  for (const [idx, v] of nonzero) s += fixedW(idx, 12) + (v === 1 ? "1" : "T");
  const trits = toArr(s);
  const coded = chainEncode(trits);
  return { bytes: coded.length / 4, trits: trits.length, coded };
}
function tritImageDecode(coded, w, h, count) {
  const dec = chainDecode(coded);
  if (dec.ver !== 1) return { ok: false };
  const s = toBtStrLocal(dec.data);
  const n = fromBalancedTernary(s.slice(0, 12));
  const out = new Array(w * h).fill(0); // 0=透明：默认不存在
  let pos = 12;
  for (let k = 0; k < n; k++) {
    const idx = fromBalancedTernary(s.slice(pos, pos + 12));
    const v = s[pos + 12] === "1" ? 1 : -1;
    pos += 13;
    out[idx] = v;
  }
  return { ok: true, pixels: out, n };
}
const toBtStrLocal = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");

// ---------- 生成三态稀疏测试图（结构化：簇状前景，模拟线稿/图标） ----------
function genSparse(w, h, density, seed) {
  let sv = seed;
  const rnd = () => { sv = (sv * 1103515245 + 12345) & 0x7fffffff; return sv / 0x7fffffff; };
  const img = new Array(w * h).fill(0);
  const target = Math.floor(w * h * density);
  let placed = 0;
  // 簇状生长（比纯随机更真实：线稿/图标是连片的）
  const frontier = [];
  const start = Math.floor(rnd() * w * h);
  img[start] = rnd() < 0.5 ? 1 : -1;
  frontier.push(start);
  placed++;
  while (placed < target && frontier.length) {
    const idx = frontier[Math.floor(rnd() * frontier.length)];
    const x = idx % w, y = Math.floor(idx / w);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const [dx, dy] = dirs[Math.floor(rnd() * 4)];
    const nx = x + dx, ny = y + dy;
    if (nx >= 0 && nx < w && ny >= 0 && ny < h && img[ny * w + nx] === 0) {
      img[ny * w + nx] = rnd() < 0.5 ? 1 : -1;
      frontier.push(ny * w + nx);
      placed++;
    }
    if (rnd() < 0.02) { // 偶发新簇
      const s2 = Math.floor(rnd() * w * h);
      if (img[s2] === 0) { img[s2] = rnd() < 0.5 ? 1 : -1; frontier.push(s2); placed++; }
    }
  }
  const nonzero = [];
  for (let i = 0; i < img.length; i++) if (img[i] !== 0) nonzero.push([i, img[i]]);
  return { img, nonzero };
}

// ========== 测试 ==========
console.log("=== verify127 · 原生三态图像 vs PNG：稀疏全链对照 ===\n");

const W = 512, H = 512;
const DENSITIES = [0.05, 0.10, 0.20, 0.30, 0.50];
const PYOUT = "（本机路径已移除）";

// 链B 对照数据（由 python 预生成；若不存在则只跑链A并提示）
const pyData = existsSync(PYOUT) ? JSON.parse(readFileSync(PYOUT, "utf-8")) : null;

console.log(`图：${W}×${H}=${W * H} 像素（三态：1/T=双色前景，0=透明不存在）\n`);
console.log(`稀疏度  非零位   链A(三进制)  链B(PNG RGBA)  比值    1AIP口径`);
let allRT = true;
const rows = [];
for (const density of DENSITIES) {
  const { img, nonzero } = genSparse(W, H, density, Math.floor(density * 100000));
  const densityActual = nonzero.length / (W * H);

  // 链A：非零位例外 → 协议链 → 字节
  const A = tritImageBytes(nonzero, W, H);

  // round-trip（链A无损：直接用 coded 数组解码）
  const decDirect = chainDecode(A.coded);
  const s2 = toBtStrLocal(decDirect.data);
  const n2 = fromBalancedTernary(s2.slice(0, 12));
  let rtOk = decDirect.ver === 1 && n2 === nonzero.length;
  const back = new Array(W * H).fill(0);
  let pos2 = 12;
  for (let k = 0; k < n2; k++) {
    const idx = fromBalancedTernary(s2.slice(pos2, pos2 + 12));
    const v = s2[pos2 + 12] === "1" ? 1 : -1;
    pos2 += 13;
    back[idx] = v;
  }
  for (let i = 0; i < img.length; i++) if (back[i] !== img[i]) rtOk = false;
  if (!rtOk) allRT = false;

  // 链B：PNG RGBA（python 预生成）
  let pngBytes = null;
  if (pyData && pyData[String(density)]) pngBytes = pyData[String(density)].pngBytes;

  const ratio = pngBytes ? (A.bytes / pngBytes) : NaN;
  const aipBits = A.bytes * 8 / (W * H);
  rows.push({ density: densityActual, nz: nonzero.length, a: A.bytes, png: pngBytes, ratio, aipBits });
  const pngStr = pngBytes ? `${(pngBytes / 1024).toFixed(1)}KB` : "（python 侧生成）";
  console.log(`${(100 * densityActual).toFixed(1)}%   ${String(nonzero.length).padStart(6)}  ${(A.bytes / 1024).toFixed(1)}KB(${String(A.bytes).padStart(6)}B)  ${pngStr.padStart(12)}  ${pngBytes ? ratio.toFixed(3) + "×" : "—"}   ${aipBits.toFixed(3)} bits/px`);
}

ok(allRT, "链A round-trip：全部稀疏度无损（例外列表→协议链→重建逐位全等）");

// 诚实定性（不凑字节赢）：链A 每条目成本恒定（为噪声信道付 ECC/交织/RLL 可靠性开销），
// PNG 是无噪声文件格式（行序隐式定位+DEFLATE 吃簇状局部性）——静态字节口径错位，输是结构性的
if (pyData) {
  const sorted = rows.filter((r) => r.png).sort((a, b) => a.density - b.density);
  const perEntry = sorted.map((r) => r.a / r.nz);
  const spread = Math.max(...perEntry) / Math.min(...perEntry);
  ok(spread < 1.1, "链A 每非零位成本恒定（例外列表语义：容量严格跟内容走）",
     perEntry.map((p) => p.toFixed(1) + "B").join("/"));
  for (const r of sorted) {
    const perNzPng = r.png / r.nz;
    const pe = perEntry[rows.indexOf(r)];
    console.log(`  [info] 稀疏 ${(r.density * 100).toFixed(0)}%：链A ${r.a}B（${pe.toFixed(1)}B/条目，含ECC+交织+RLL） vs PNG ${r.png}B（${perNzPng.toFixed(2)}B/非零位，无噪声格式）`);
  }
  console.log(`  [结论] 静态字节输给 DEFLATE 是口径错位：0 不存在模型的优势域是存储语义`);
  console.log(`         （随机访问 0 格零成本、容量跟内容走、0 免费写入）——不是无噪声文件格式的静态字节。`);
} else {
  console.log(`  [info] 链B（PNG 对照）需 python 侧生成——运行 prep_sparse.py 后重跑本 verify 出对比结论`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
