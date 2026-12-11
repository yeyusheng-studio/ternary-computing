/**
 * verify131 —— TC-2 屏上文字：点阵字形 → 显存 → 三进制屏出字
 *
 * 字形路线：9×9 点阵/字符（与显存 9 列宽严丝合缝，每字符占 9 行竖排）
 *   ——simhei 矢量字形（glyph-data.js）光栅化是独立工程，v1 用经典点阵（ASCII 点阵字库同源思路）
 * 链路：文字 → 逐字符点阵 → 拼接行流 → TFS "TEXT.SCR" → 开机载入显存 → 三态屏渲染
 * 布局重排：PROG 0..9（10 字）+ FB 10..54（45 行 = 5 字符竖排）+ IO 60..69
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import {
  TritPlatter, readSignal, viterbi3, repeatEncode3, repeatDecode3,
  buildVersionedRll, prependVersion, detectVersion,
} from "./dist/core/tritHddSim.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";
import { textToTrits } from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 基础编码 ----------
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

// ---------- 9×9 点阵字形（1=前景 0=暗） ----------
const GLYPHS = {
  H: [
    "110000011",
    "110000011",
    "110000011",
    "110000011",
    "111111111",
    "110000011",
    "110000011",
    "110000011",
    "110000011",
  ],
  E: [
    "111111111",
    "110000000",
    "110000000",
    "110000000",
    "111111100",
    "110000000",
    "110000000",
    "110000000",
    "111111111",
  ],
  L: [
    "110000000",
    "110000000",
    "110000000",
    "110000000",
    "110000000",
    "110000000",
    "110000000",
    "110000011",
    "111111111",
  ],
  O: [
    "011111110",
    "110000011",
    "110000011",
    "110000011",
    "110000011",
    "110000011",
    "110000011",
    "110000011",
    "011111110",
  ],
  " ": [
    "000000000",
    "000000000",
    "000000000",
    "000000000",
    "000000000",
    "000000000",
    "000000000",
    "000000000",
    "000000000",
  ],
};

/** 文字 → 显存行流（每字符 9 行竖排） */
function textToScreenLines(text) {
  const lines = [];
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (!g) throw new Error(`无字形: "${ch}"`);
    for (const row of g) lines.push(toArr(row));
  }
  return lines;
}

// ---------- TFS（复用 verify122 精简） ----------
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
console.log("=== verify131 · TC-2 屏上文字 ===\n");

// --- 1. 文字 → 显存行流 ---
const TEXT = "HELLO";
const screenLines = textToScreenLines(TEXT);
ok(screenLines.length === TEXT.length * 9, "文字→点阵行流", `${TEXT.length} 字符 × 9 行 = ${screenLines.length} 行`);

// --- 2. TFS 落盘 + 开机载入显存 ---
const tfs = new TFS();
tfs.writeFile("TEXT.SCR", screenLines.flat()).flush();
const mounted = TFS.mount(tfs.platter, tfs.dirCodedLen);
const scr = TFS.readFile(mounted, "TEXT.SCR");
ok(scr.ok && scr.data.length === screenLines.flat().length, "TEXT.SCR 经协议链 round-trip", `${scr.data.length} trit`);

// --- 3. 载入显存（FB_START=10，PROG 0..9） ---
const FB_START = 10, FB_ROWS = screenLines.length;
const ram = new TernaryFlatStore();
for (let r = 0; r < FB_ROWS; r++) {
  const word = toBtStr(scr.data.slice(r * 9, r * 9 + 9));
  ram.raw.writeRaw(ram.raw.indexToAddr(FB_START + r), word);
}

// --- 4. 扫描显存 → 渲染 ---
const rows = [];
for (let r = 0; r < FB_ROWS; r++) {
  const v = ram.raw.read(ram.raw.indexToAddr(FB_START + r));
  rows.push(toArr(v.padStart(9, "0").slice(-9)));
}
const ascii = rows.map((row) => row.map((t) => (t === 1 ? "█" : "·")).join("")).join("\n");

// --- 5. 断言：竖排渲染逐字符块与字形一致 ---
let glyphOK = true;
for (let ci = 0; ci < TEXT.length; ci++) {
  const want = GLYPHS[TEXT[ci]];
  for (let r = 0; r < 9; r++) {
    const got = rows[ci * 9 + r].map((t) => (t === 1 ? "1" : "0")).join("");
    if (got !== want[r]) { glyphOK = false; }
  }
}
ok(glyphOK, "竖排渲染：每字符 9 行点阵与字形逐位一致");
console.log("  屏幕渲染（HELLO 竖排，每字符 9 行）：");
console.log(ascii.split("\n").map((l) => "  " + l).join("\n"));

// --- 6. 断言：视觉可读（每字符块非零 trit 数 > 阈值=确实出了字） ---
const blockOn = (ci) => rows.slice(ci * 9, ci * 9 + 9).flat().filter((t) => t === 1).length;
ok(blockOn(0) > 10 && blockOn(4) > 10, "前景点亮确认（每字符块前景 trit 充足）",
   `H=${blockOn(0)} E=${blockOn(1)} L=${blockOn(2)} L=${blockOn(3)} O=${blockOn(4)}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
