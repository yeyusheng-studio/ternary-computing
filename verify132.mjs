/**
 * verify132 —— TC-2 滚动字幕：显存动态刷新窗口
 *
 * LED 走字屏形态：文字行流（45 行 HELLO 竖排）长于屏幕（30 行），
 * 显存作为**滑动窗口**在文字流上滚动——每帧刷新显存 30 格 → 驱动渲染 → 下一帧窗口下移。
 * 动画 = 显存时间序列（帧 0..N），每帧可独立持久化到 TFS（帧序列=动画文件）。
 *
 * 断言：帧序列窗口内容正确（首帧=文字头 30 行、末帧=文字尾 30 行）、
 *       帧间滚动连续（相邻帧共享 29 行）、每帧 TFS round-trip、ASCII 渲染首末帧。
 */
import { readFileSync } from "fs";
import { SparseTernaryField } from "./dist/core/tritSparseField.js";
import { textToPattern, patternToText } from "./dist/core/textToPattern.js";
import { textToTrits } from "./dist/core/tritCharsetCjk.js";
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

// ---------- 基础编码（复用） ----------
const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const toArr = (s) => s.split("").map((ch) => (ch === "T" || ch === "2" ? -1 : ch === "1" ? 1 : 0));
const toBtStr = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");
const rllV = buildVersionedRll(2).v1;
const tri = (i) => (i === 0 ? -1 : i === 1 ? 0 : 1);
const DEC27 = new Map();
for (let j = 0; j < 27; j++) {
  const inSeq = [tri(Math.floor(j / 9)), tri(Math.floor(j / 3) % 3), tri(j % 3)];
  DEC27.set(rllV.encode(inSeq).slice(0, 4).join(","), inSeq);
}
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
const chainLen = (L) => { const il = Math.ceil((L + 3) / 3) * 9; return (il / 3) * 4 + (il % 3); };
function chainEncode(dataTrits) {
  return rllV.encode(interleave(repeatEncode3(prependVersion(dataTrits, 1), 3), 9));
}
function chainDecode(coded) {
  const { data: interleaved, badGroups } = rllDecodeSafe(coded);
  const decc = repeatDecode3Vote(deinterleave(interleaved, 9), badGroups);
  return { ver: detectVersion(decc.slice(0, 3)), data: decc.slice(3) };
}

// ---------- 9×9 点阵字形（复用 verify131） ----------
const GLYPHS = {
  H: ["110000011","110000011","110000011","110000011","111111111","110000011","110000011","110000011","110000011"],
  E: ["111111111","110000000","110000000","110000000","111111100","110000000","110000000","110000000","111111111"],
  L: ["110000000","110000000","110000000","110000000","110000000","110000000","110000000","110000011","111111111"],
  O: ["011111110","110000011","110000011","110000011","110000011","110000011","110000011","110000011","011111110"],
  " ": ["000000000","000000000","000000000","000000000","000000000","000000000","000000000","000000000","000000000"],
};
function textToScreenLines(text) {
  const lines = [];
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (!g) throw new Error(`无字形: "${ch}"`);
    for (const row of g) lines.push(toArr(row));
  }
  return lines;
}

// ---------- TFS（复用） ----------
const BASE = 40, DIR_START = 40, GAP = 2;
function dirSerialize(entries) {
  let s = fixedW(entries.length, 9);
  for (const e of entries) {
    s += fixedW(e.nameTrits.length, 7) + toBtStr(e.nameTrits) + fixedW(e.dataLen, 9) + fixedW(e.start, 9);
  }
  return toArr(s);
}
function dirParse(trits) {
  const s = toBtStr(trits);
  const count = fromBalancedTernary(s.slice(0, 9));
  let pos = 9;
  const entries = [];
  for (let k = 0; k < count; k++) {
    const nameLen = fromBalancedTernary(s.slice(pos, pos + 7));
    pos += 7;
    const nameTrits = toArr(s.slice(pos, pos + nameLen));
    pos += nameLen;
    const dataLen = fromBalancedTernary(s.slice(pos, pos + 9));
    pos += 9;
    const start = fromBalancedTernary(s.slice(pos, pos + 9));
    pos += 9;
    entries.push({ nameTrits, dataLen, start });
  }
  return entries;
}
class TFS {
  constructor() { this.files = []; }
  writeFile(name, dataTrits) {
    const nameTrits = toArr(textToTrits(name));
    this.files.push({ nameTrits, data: dataTrits });
    return this;
  }
  flush() {
    const blocks = this.files.map((f) => ({ nameTrits: f.nameTrits, coded: chainEncode(f.data) }));
    let cursor = DIR_START;
    const dirC0 = chainEncode(dirSerialize(this.files.map((f) => ({ nameTrits: f.nameTrits, dataLen: f.data.length, start: 0 }))));
    cursor += dirC0.length + GAP;
    const finals = blocks.map((b) => { const s = cursor; cursor += b.coded.length + GAP; return { ...b, start: s }; });
    const dirC = chainEncode(dirSerialize(finals.map((f, i) => ({ nameTrits: f.nameTrits, dataLen: this.files[i].data.length, start: f.start }))));
    const platter = new TritPlatter(cursor);
    dirC.forEach((t, i) => platter.cells[DIR_START + i] = t);
    let pos = DIR_START + dirC.length + GAP;
    for (const b of finals) {
      b.coded.forEach((t, i) => platter.cells[pos + i] = t);
      pos += b.coded.length + GAP;
    }
    this.platter = platter;
    this.dirCodedLen = dirC.length;
    return this;
  }
  static mount(platter, dirCodedLen) {
    const sig = readSignal(platter.cells, platter.cells.length, { isi: 0.3, sigma: 0.1, drift: 0.2, baseLen: 40, seed: 42 });
    const demod = viterbi3(sig.cal, 0.3);
    const dirData = chainDecode(demod.slice(DIR_START, DIR_START + dirCodedLen));
    if (dirData.ver !== 1) throw new Error("目录版本错");
    return { entries: dirParse(dirData.data), demod };
  }
  static readFile(mounted, name) {
    const nameTrits = toArr(textToTrits(name));
    const hit = mounted.entries.find((e) => toBtStr(e.nameTrits) === toBtStr(nameTrits));
    if (!hit) return { ok: false, why: "查无此名" };
    const body = chainDecode(mounted.demod.slice(hit.start, hit.start + chainLen(hit.dataLen)));
    if (body.ver !== 1) return { ok: false, why: "版本错" };
    return { ok: true, data: body.data.slice(0, hit.dataLen) };
  }
}

// ========== 测试 ==========
console.log("=== verify132 · TC-2 滚动字幕（显存滑动窗口）===\n");

const SCREEN_ROWS = 30; // 屏幕高 30 行
const TEXT = "HELLO";

// --- 1. 文字 → 完整行流 ---
const allLines = textToScreenLines(TEXT);
const totalRows = allLines.length; // 45
ok(totalRows === TEXT.length * 9, "文字→行流", `${totalRows} 行`);

// --- 2. 滑动窗口：帧 0..N（窗口 30 行，步长 5） ---
const STEP = 5;
const frames = [];
for (let offset = 0; offset + SCREEN_ROWS <= totalRows; offset += STEP) {
  frames.push(allLines.slice(offset, offset + SCREEN_ROWS));
}
// 尾帧（不足补空行）
const lastOffset = totalRows - SCREEN_ROWS;
if ((totalRows - SCREEN_ROWS) % STEP !== 0) {
  const tail = allLines.slice(lastOffset);
  while (tail.length < SCREEN_ROWS) tail.push(new Array(9).fill(0));
  frames.push(tail);
}
ok(frames.length >= 2, "滑动窗口帧序列", `${frames.length} 帧（步长 ${STEP}）`);

// --- 3. 帧间连续性：帧 f 的行 r = 帧 f-1 的行 r+STEP（窗口下滑 STEP） ---
let continuity = true;
for (let f = 1; f < frames.length; f++) {
  for (let r = 0; r < SCREEN_ROWS - STEP; r++) {
    if (JSON.stringify(frames[f][r]) !== JSON.stringify(frames[f - 1][r + STEP])) { continuity = false; break; }
  }
}
ok(continuity, "帧间滚动连续（帧 f 行 r = 帧 f-1 行 r+STEP）");

// --- 4. 首帧 = 文字头 30 行、末帧含文字尾 ---
ok(JSON.stringify(frames[0]) === JSON.stringify(allLines.slice(0, SCREEN_ROWS)), "首帧=文字头 30 行");
const lastFrame = frames[frames.length - 1];
const tailText = allLines.slice(lastOffset);
ok(lastFrame.slice(0, tailText.length).every((r, i) => JSON.stringify(r) === JSON.stringify(tailText[i])),
   "末帧含文字尾", `文字尾 ${tailText.length} 行`);

// --- 5. 每帧 TFS round-trip（帧序列=动画文件） ---
const tfs = new TFS();
frames.forEach((f, i) => tfs.writeFile(`FRAME.${String(i).padStart(3, "0")}`, f.flat()));
tfs.flush();
const mounted = TFS.mount(tfs.platter, tfs.dirCodedLen);
ok(mounted.entries.length === frames.length, "帧序列落盘 TFS", `${mounted.entries.length} 个帧文件`);

let rtOK = true;
for (let f = 0; f < frames.length; f++) {
  const name = `FRAME.${String(f).padStart(3, "0")}`;
  const r = TFS.readFile(mounted, name);
  if (!r.ok || JSON.stringify(r.data) !== JSON.stringify(frames[f].flat())) { rtOK = false; break; }
}
ok(rtOK, "全部帧 TFS round-trip 逐位一致（动画文件完整）");

// --- 6. ASCII 渲染首帧和末帧 ---
function asciiRender(rows) {
  return rows.map((row) => row.map((t) => (t === 1 ? "█" : "·")).join("")).join("\n");
}
console.log("\n首帧（文字头）：");
console.log(asciiRender(frames[0].slice(0, 9)).split("\n").map((l) => "  " + l).join("\n"));
console.log("  ……");
console.log("末帧（文字尾）：");
console.log(asciiRender(frames[frames.length - 1].slice(0, 9)).split("\n").map((l) => "  " + l).join("\n"));

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
