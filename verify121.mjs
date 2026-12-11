/**
 * verify121 —— 协议链分块封装：三进制扇区（块化+独立ECC+失步隔离）
 *
 * 背景（verify119 发现）：RLL 解码遇误码跳过非码字 → 丢4格 → ECC 失步 → 整条流崩。
 * RLL 无重同步机制。解法 = 真实磁盘的同款思路：**扇区化**——
 *   数据分块，每块独立封装 [块头(块号+长度) → ECC → RLL]，块间 0 隔离带。
 *   失步只毁当前块；块头校验（块号/长度合理性）检测坏块；ECC(k=3) 纠单格错。
 *
 * 一石三鸟：
 *   1. 高噪声下坏块可检测、好块零损伤（失步隔离）
 *   2. 多个场程序块化共处单盘（verify119 遗留的接缝对齐问题消失）
 *   3. 块号寻址 = 目录层/文件系统的地基
 */
import { SparseTernaryField } from "./dist/core/tritSparseField.js";
import {
  TritPlatter, readSignal, viterbi3, repeatEncode3, repeatDecode3,
  buildRllTable, prependVersion, detectVersion, berCount,
} from "./dist/core/tritHddSim.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 定宽编码 ----------
const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const toArr = (s) => s.split("").map((ch) => (ch === "T" ? -1 : ch === "1" ? 1 : 0));
const toBtStr = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");
const rll = buildRllTable(2);

// ---------- 场程序序列化（复用 verify118 格式） ----------
function serializeField(field) {
  const entries = [];
  for (const [i, row] of field.rows) for (const { j, v } of row) entries.push([i, j, v]);
  let s = fixedW(field.n, 9) + fixedW(entries.length, 9);
  for (const [i, j, v] of entries) s += fixedW(i, 7) + fixedW(j, 7) + (v === 1 ? "1" : "T");
  return toArr(s);
}

// ---------- 协议链（分块版）：交织 + 错误哨兵 + 投票解码 ----------
// 真实磁盘同款两件套：
//   交织(D=9)：RLL 码字混淆产生 3 连突发错 → 分散到 3 个不同 ECC 组，每组 1 错 → 表决可修
//   错误哨兵：RLL 解码遇非法码字不跳过（跳过=失步根源），占位+标记位置，长度保持
import { buildVersionedRll } from "./dist/core/tritHddSim.js";
const rllV = buildVersionedRll(2).v1; // 版本化 RLL 的 v1 码表（encode/decode/codewordSet/findInvalid）
const tri = (i) => (i === 0 ? -1 : i === 1 ? 0 : 1);
// 27 输入 → 4 格码字的解码映射（由 codewordSet 反查预计算）
const DEC27 = new Map();
for (let j = 0; j < 27; j++) {
  const inSeq = [tri(Math.floor(j / 9)), tri(Math.floor(j / 3) % 3), tri(j % 3)];
  DEC27.set(rllV.encode(inSeq).slice(0, 4).join(","), inSeq);
}

function interleave(arr, D) {
  const rows = Math.ceil(arr.length / D);
  const total = rows * D;
  const out = new Array(total).fill(0);
  for (let i = 0; i < arr.length; i++) out[Math.floor(i / rows) + (i % rows) * D] = arr[i];
  return out;
}
function deinterleave(arr, D) {
  // interleave 的逆 = 用同一 j 公式做 gather：ecc[i] = il[floor(i/rows) + (i%rows)*D]
  // （scatter 逆推在非方阵 rows×D 时不是自身逆——verify121 踩坑实证）
  const rows = Math.ceil(arr.length / D);
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const j = Math.floor(i / rows) + (i % rows) * D;
    out[i] = j < arr.length ? arr[j] : 0;
  }
  return out;
}
/** RLL 安全解码：非法码字占位(0,0,0)+标记组号，长度保持不失步 */
function rllDecodeSafe(coded) {
  const out = [];
  const badGroups = new Set();
  for (let i = 0; i + 4 <= coded.length; i += 4) {
    const seq = DEC27.get(coded.slice(i, i + 4).join(","));
    if (seq) out.push(...seq);
    else { out.push(0, 0, 0); badGroups.add(out.length / 3 - 1); }
  }
  const tail = coded.length % 4;
  if (tail) out.push(...coded.slice(coded.length - tail).map((t) => t));
  return { data: out, badGroups };
}
/** 投票解码：3 复制多数表决；坏组占位 0（可能错，最终逐位断言裁决） */
function repeatDecode3Vote(coded, badGroups) {
  const out = [];
  for (let g = 0; g * 3 < coded.length; g++) {
    const t = [coded[g * 3], coded[g * 3 + 1], coded[g * 3 + 2]];
    if (badGroups.has(g)) { out.push(0); continue; }
    const cnt = { "1": 0, "0": 0, "-1": 0 };
    for (const v of t) cnt[String(v)]++;
    const best = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0][0];
    out.push(Number(best));
  }
  return out;
}

// ---------- 三进制扇区：块封装 ----------
// 块头：sync(6 trit 固定字) + 块号(7) + 数据长(9)；头和数据各自 [ECC→交织→RLL] 独立封装
const SYNC = [1, 0, 1, 0, 1, -1];

function chainEncode(dataTrits) {
  const versioned = prependVersion(dataTrits, 1);
  const ecc = repeatEncode3(versioned, 3);
  const interleaved = interleave(ecc, 9);
  return rllV.encode(interleaved);
}
function chainDecode(coded) {
  const interleaved = rllDecodeSafe(coded);
  const deint = deinterleave(interleaved.data, 9);
  const decc = repeatDecode3Vote(deint, interleaved.badGroups);
  const ver = detectVersion(decc.slice(0, 3));
  return { ver, data: decc.slice(3) };
}

function buildBlock(blockNo, dataTrits) {
  const head = [...SYNC, ...toArr(fixedW(blockNo, 7)), ...toArr(fixedW(dataTrits.length, 9))];
  return { blockNo, headC: chainEncode(head), bodyC: chainEncode(dataTrits), dataLen: dataTrits.length };
}

/** 多块写入单盘：块间 gap 格 0 隔离带 */
function writeBlocks(blocks, gap = 2, baseLen = 40) {
  let cursor = baseLen;
  const placed = [];
  for (const b of blocks) {
    const start = cursor;
    const cells = [...b.headC, ...b.bodyC];
    placed.push({ ...b, start, cellsLen: cells.length, cells });
    cursor = start + cells.length + gap;
  }
  const platter = new TritPlatter(cursor);
  for (const p of placed) {
    p.cells.forEach((t, i) => platter.cells[p.start + i] = t); // 直接写盘面（模拟已调制信号）
  }
  return { platter, placed, totalLen: cursor };
}

/** 读端第一步：整盘读一次 demod（含永久空基准区校准——切片读会丢校准，drift 不扣除=全偏） */
function readAllDemod(platter, opts = {}) {
  const { isi = 0.3, sigma = 0.1, drift = 0.2, seed = 42, baseLen = 40 } = opts;
  const sig = readSignal(platter.cells, platter.cells.length, { isi, sigma, drift, baseLen, seed });
  return viterbi3(sig.cal, isi);
}

/** 读单块：从整盘 demod 切自己的段 → 解头（chainDecode）→校验→解体 */
const chainLen = (L) => { const il = Math.ceil((L + 3) / 3) * 9; return (il / 3) * 4 + (il % 3); }; // +3=版本头；il=interleave补齐到9倍数；RLL 3→4 膨胀
const HEAD_TRITS = SYNC.length + 16;
const HEAD_CODED = chainLen(HEAD_TRITS); // 头编码后格数（可精确算出，读端已知）

function readBlockFromDemod(demodAll, p) {
  const demod = demodAll.slice(p.start, p.start + p.cellsLen);
  // 解头
  const headDec = chainDecode(demod.slice(0, HEAD_CODED));
  if (headDec.ver !== 1) return { ok: false, why: "头版本错" };
  const h = headDec.data;
  if (h.length < HEAD_TRITS) return { ok: false, why: "头过短(失步)" };
  // sync 容错：汉明距离 ≤1 视为命中（真实磁盘 sync 检测=相关峰，不要求逐位）
  const ham = h.slice(0, 6).filter((t, i) => t !== SYNC[i]).length;
  if (ham > 1) return { ok: false, why: `sync 不匹配(距离${ham})` };
  const blockNo = fromBalancedTernary(toBtStr(h.slice(6, 13)));
  const dataLen = fromBalancedTernary(toBtStr(h.slice(13, 22)));
  if (blockNo !== p.blockNo) return { ok: false, why: `块号不匹配(${blockNo}≠${p.blockNo})` };
  if (dataLen <= 0 || dataLen > 5000) return { ok: false, why: `长度非法(${dataLen})` };
  // 解体
  const bodyDec = chainDecode(demod.slice(HEAD_CODED, p.cellsLen));
  if (bodyDec.ver !== 1) return { ok: false, why: "体版本错" };
  const data = bodyDec.data.slice(0, dataLen); // 截掉 interleave 补齐产生的假尾
  if (data.length !== dataLen) return { ok: false, why: `数据长度不符(${data.length}≠${dataLen})` };
  return { ok: true, data, blockNo };
}

/** 模拟信道误码：随机翻转 platter 上非基准区的格 */
function flipCells(platter, rate, seed) {
  let seedv = seed;
  const rnd = () => { seedv = (seedv * 1103515245 + 12345) & 0x7fffffff; return seedv / 0x7fffffff; };
  let flips = 0;
  for (let i = baseLenGlobal; i < platter.cells.length; i++) {
    if (rnd() < rate) {
      const cur = platter.cells[i];
      const others = [-1, 0, 1].filter((t) => t !== cur);
      platter.cells[i] = others[Math.floor(rnd() * 2)];
      flips++;
    }
  }
  return flips;
}
let baseLenGlobal = 40;

// ========== 测试 ==========
console.log("=== verify121 · 协议链分块封装（三进制扇区） ===\n");

// --- 1. 场程序作块数据 ---
const fieldA = new SparseTernaryField(32);
fieldA.learn([1,0,0,0,1,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,1]);
fieldA.learn([0,0,1,0,1,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,1,0]);
const fieldB = new SparseTernaryField(32);
fieldB.learn([0,1,0,0,0,0,1,0,0,0,0,0,1,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,1,0,0]);
const dataA = serializeField(fieldA);
const dataB = serializeField(fieldB);

// 多块：A 拆 2 块 + B 1 块 + 空块（元数据模拟）
const third = Math.ceil(dataA.length / 3);
const blocks = [
  buildBlock(0, dataA.slice(0, third)),
  buildBlock(1, dataA.slice(third, third * 2)),
  buildBlock(2, dataA.slice(third * 2)),
  buildBlock(3, dataB),
];
const { platter, placed } = writeBlocks(blocks);
console.log(`4 块写入单盘：总长 ${platter.cells.length} trit（块长 ${placed.map((p) => p.cellsLen).join("/")}）`);

// --- 2. 无翻转：全块 round-trip ---
let allOk = true, detA = [];
const demod0 = readAllDemod(platter);
for (const p of placed) {
  const r = readBlockFromDemod(demod0, p);
  detA.push(r.ok);
  if (!r.ok) { allOk = false; console.log(`    [块${p.blockNo}失败] ${r.why}`); }
}
ok(allOk, "无翻转：4 块全部 round-trip 成功（含块头校验）");

const reA = [readBlockFromDemod(demod0, placed[0]), readBlockFromDemod(demod0, placed[1]), readBlockFromDemod(demod0, placed[2])];
ok(reA.every((r) => r.ok) &&
   JSON.stringify([...reA[0].data, ...reA[1].data, ...reA[2].data]) === JSON.stringify(dataA),
   "分块数据拼回 = 原场A序列化（分块透明）");
const reB = readBlockFromDemod(demod0, placed[3]);
ok(reB.ok && JSON.stringify(reB.data) === JSON.stringify(dataB), "场B 独立块 round-trip（多场共处单盘 ✓）");

// --- 3. 低翻转（0.5%）：ECC 应修复 ---
const platter2 = new TritPlatter(platter.cells.length);
platter2.cells = [...platter.cells];
const flipsLow = flipCells(platter2, 0.005, 12345);
const demodLow = readAllDemod(platter2, { seed: 77 });
let okLow = true, whyLow = [];
for (const p of placed) {
  const r = readBlockFromDemod(demodLow, p);
  if (!r.ok) { okLow = false; whyLow.push(`块${p.blockNo}:${r.why}`); }
}
ok(okLow, `低翻转 ${flipsLow} 格（0.5%）：交织+ECC 全部修复，4 块完好`, whyLow.join(" ") || "");

// --- 4. 定点破坏块2（模拟局部介质缺陷 8% 格翻转）：坏块可检测，好块隔离 ---
const platter3 = new TritPlatter(platter.cells.length);
platter3.cells = [...platter.cells];
const target = placed[2];
let seedv = 999;
const rnd = () => { seedv = (seedv * 1103515245 + 12345) & 0x7fffffff; return seedv / 0x7fffffff; };
let flipsHigh = 0;
for (let i = 0; i < target.cellsLen; i++) {
  if (rnd() < 0.08) {
    const cur = platter3.cells[target.start + i];
    const others = [-1, 0, 1].filter((t) => t !== cur);
    platter3.cells[target.start + i] = others[Math.floor(rnd() * 2)];
    flipsHigh++;
  }
}
const demodHigh = readAllDemod(platter3, { seed: 77 });
const detHigh = placed.map((p) => ({ no: p.blockNo, r: readBlockFromDemod(demodHigh, p) }));
const bad = detHigh.filter((d) => !d.r.ok);
const good = detHigh.filter((d) => d.r.ok);
ok(bad.length === 1 && bad[0].no === 2, `定点破坏块2（${flipsHigh} 格翻转）：坏块可检测`,
   `坏块=${bad.map((b) => `${b.no}(${b.r.why})`).join(" ") || "无"}`);
ok(good.length === 3, `好块隔离：其余 ${good.length} 块不受失步传染`);
if (good.length === 3) {
  const okData = good.every((g) => {
    const orig = readBlockFromDemod(demod0, placed[g.no]);
    return orig.ok && JSON.stringify(g.r.data) === JSON.stringify(orig.data);
  });
  ok(okData, "好块数据逐位一致（失步隔离 ✓）");
}

// --- 5. 块号寻址：乱序读 ---
const rand = [readBlockFromDemod(demod0, placed[2]), readBlockFromDemod(demod0, placed[0]), readBlockFromDemod(demod0, placed[3])];
ok(rand.every((r) => r.ok) && rand[0].blockNo === 2 && rand[1].blockNo === 0 && rand[2].blockNo === 3,
   "块号寻址：乱序读 2/0/3 全部正确");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
