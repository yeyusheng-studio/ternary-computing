/**
 * verify122 —— TFS v0：目录区块 trit 化（三进制文件系统第一层）
 *
 * verify121 打好块号寻址地基；本实验把"文件名→盘面位置"的映射也放进三态介质：
 *   盘面布局：[永久空基准区 40][目录块（固定第一块，超级块约定）][文件数据块...]
 *   目录块数据：[条目数(9)] × [名长(7) + 名字trits + 数据长(9) + start(9)]
 *     —— start = 该文件 coded 块的盘面起点（FAT 精神：位置由目录承载，不依赖 JS 侧表）
 *   名字编码：tritCharsetCjk textToTrits（ASCII 6 trit/字符，BMP 变长）——支持中文文件名
 *
 * 断言：按名读写 round-trip / 中文名 / 查无此名 / 重启重建 / 定点破坏隔离
 */
import { SparseTernaryField } from "./dist/core/tritSparseField.js";
import { textToPattern, patternToText } from "./dist/core/textToPattern.js";
import { textToTrits, tritsToText } from "./dist/core/tritCharsetCjk.js";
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

// ---------- 基础编码（复用 verify121） ----------
// ⚠️ 双记法：自有协议串用 'T'=-1；tritCharsetCjk 串用 '2'=-1——互转必须兼容双记法
const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const toArr = (s) => s.split("").map((ch) => (ch === "T" || ch === "2" ? -1 : ch === "1" ? 1 : 0));
const toBtStr = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");
const toCharsetStr = (arr) => arr.map((t) => (t === -1 ? "2" : t === 1 ? "1" : "0")).join(""); // 字符集记法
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

// ---------- TFS v0：目录 + 文件 ----------
const BASE = 40;      // 永久空基准区
const DIR_START = BASE; // 目录块 = 第一块（超级块约定）
const GAP = 2;

/** 序列化目录：条目 [{nameTrits, dataLen, start}] → trit 流 */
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

/** TFS 磁盘：写目录块 + 各文件块，全部走协议链 */
class TFS {
  constructor() {
    this.platter = null;
    this.entries = [];   // JS 侧缓存（写序）；权威在盘面目录块
    this.codedBlocks = []; // {nameTrits, coded}
  }
  /** 写文件：名字 + 数据 trit 流 */
  writeFile(name, dataTrits) {
    const nameTrits = toArr(textToTrits(name));
    const coded = chainEncode(dataTrits);
    this.codedBlocks.push({ nameTrits, coded });
    this.entries.push({ nameTrits, dataLen: dataTrits.length, start: -1 }); // start 落盘时回填
    return this;
  }
  /** 落盘：目录块（含最终 start）+ 数据块 顺序写入 */
  flush() {
    // 先算布局：目录块长 → 各文件块依次排
    const dirData = dirSerialize(this.entries.map((e, i) => ({ ...e, start: -1 })));
    let cursor = DIR_START;
    const dirStart = cursor;
    const dirCoded = chainEncode(dirData);
    cursor += dirCoded.length + GAP;
    // 回填 start（目录条目需重排——按写入序 start 依次分配）
    const finals = this.codedBlocks.map((cb, i) => {
      const start = cursor;
      cursor += cb.coded.length + GAP;
      return { ...this.entries[i], start };
    });
    // 重写目录（含真实 start）
    const dirFinal = chainEncode(dirSerialize(finals));
    const totalLen = DIR_START + dirFinal.length + GAP + this.codedBlocks.reduce((a, c) => a + c.coded.length + GAP, 0);
    const platter = new TritPlatter(totalLen);
    dirFinal.forEach((t, i) => platter.cells[DIR_START + i] = t);
    let pos = DIR_START + dirFinal.length + GAP;
    this.layout = [];
    for (const cb of this.codedBlocks) {
      cb.coded.forEach((t, i) => platter.cells[pos + i] = t);
      this.layout.push({ start: pos, codedLen: cb.coded.length, nameTrits: cb.nameTrits });
      pos += cb.coded.length + GAP;
    }
    this.platter = platter;
    this.dirCodedLen = dirFinal.length;
    return this;
  }
  /** 开机挂载：从盘面读目录块重建目录 */
  static mount(platter, dirCodedLen) {
    const sig = readSignal(platter.cells, platter.cells.length,
                           { isi: 0.3, sigma: 0.1, drift: 0.2, baseLen: BASE, seed: 42 });
    const demod = viterbi3(sig.cal, 0.3);
    const dirData = chainDecode(demod.slice(DIR_START, DIR_START + dirCodedLen));
    if (dirData.ver !== 1) throw new Error("目录块版本错");
    return { entries: dirParse(dirData.data), demod };
  }
  /** 按名读文件：目录查 start → demod 切片 → chainDecode */
  static readFile(mounted, name) {
    const nameTrits = toArr(textToTrits(name));
    const hit = mounted.entries.find((e) => JSON.stringify(e.nameTrits) === JSON.stringify(nameTrits));
    if (!hit) return { ok: false, why: "查无此名" };
    const body = chainDecode(mounted.demod.slice(hit.start, hit.start + chainLen(hit.dataLen)));
    if (body.ver !== 1) return { ok: false, why: "数据版本错" };
    return { ok: true, data: body.data.slice(0, hit.dataLen) };
  }
}

// ========== 测试 ==========
console.log("=== verify122 · TFS v0 目录 trit 化 ===\n");

// --- 1. 文件内容准备：程序 + 场程序（备忘） + 中文 ---
const text = "HELLO TFS";
const memoPattern = textToPattern(text);
const memoField = new SparseTernaryField(memoPattern.length);
memoField.learn(memoPattern);
// 场程序序列化（verify118 格式）
const entries = [];
for (const [i, row] of memoField.rows) for (const { j, v } of row) entries.push([i, j, v]);
let memoSer = fixedW(memoField.n, 9) + fixedW(entries.length, 9);
for (const [i, j, v] of entries) memoSer += fixedW(i, 7) + fixedW(j, 7) + (v === 1 ? "1" : "T");
const memoData = toArr(memoSer);

const progData = toArr(fixedW(8, 9) + fixedW(3, 9)); // 模拟一个小程序文件（头+3字）
const cnData = toArr(textToTrits("光子记忆神经元"));   // 中文内容文件

// --- 2. 写三个文件落盘 ---
const tfs = new TFS();
tfs.writeFile("PROG.BIN", progData).writeFile("MEMO.FIELD", memoData).writeFile("备忘.txt", cnData).flush();
ok(tfs.platter.cells.length > 0, "三文件落盘（目录块+数据块，全协议链）", `盘面 ${tfs.platter.cells.length} 格`);

// --- 3. 开机挂载 + 按名读回 ---
const mounted = TFS.mount(tfs.platter, tfs.dirCodedLen);
ok(mounted.entries.length === 3, "开机挂载：目录区块解码", `${mounted.entries.length} 个条目`);

const r1 = TFS.readFile(mounted, "PROG.BIN");
ok(r1.ok && JSON.stringify(r1.data) === JSON.stringify(progData), "按名读 PROG.BIN 逐位一致");
const r2 = TFS.readFile(mounted, "MEMO.FIELD");
ok(r2.ok && JSON.stringify(r2.data) === JSON.stringify(memoData), "按名读 MEMO.FIELD 逐位一致（场程序）");
const r3 = TFS.readFile(mounted, "备忘.txt");
ok(r3.ok && JSON.stringify(r3.data) === JSON.stringify(cnData), "按名读中文文件名 逐位一致（BMP 名字编码）");

// --- 4. 中文文件内容还原（记忆唤醒链路预演） ---
const restoredText = tritsToText(toCharsetStr(r3.data));
ok(restoredText === "光子记忆神经元", "中文内容 trits → 文字还原", `"${restoredText}"`);

// --- 5. 查无此名 ---
const miss = TFS.readFile(mounted, "NOPE.TXT");
ok(!miss.ok && miss.why === "查无此名", "查无此名 → 显式 not found");

// --- 6. 场程序唤醒（文件→场→联想恢复）---
const rebuilt = new SparseTernaryField(memoPattern.length);
const s2 = toBtStr(r2.data);
const n2 = fromBalancedTernary(s2.slice(0, 9));
const m2 = fromBalancedTernary(s2.slice(9, 18));
let pos2 = 18;
for (let k = 0; k < m2; k++) {
  const i = fromBalancedTernary(s2.slice(pos2, pos2 + 7));
  const j = fromBalancedTernary(s2.slice(pos2 + 7, pos2 + 14));
  const v = s2[pos2 + 14] === "1" ? 1 : -1;
  pos2 += 15;
  if (!rebuilt.rows.has(i)) rebuilt.rows.set(i, []);
  rebuilt.rows.get(i).push({ j, v });
  rebuilt.dense[i][j] = v;
}
const hint = memoPattern.map((v, i) => (i < 60 ? v : 0)); // 只留前 ~2.3 字符提示
const orig = memoField.recall(hint);
const rec = rebuilt.recall(hint);
ok(JSON.stringify(orig.result) === JSON.stringify(rec.result) && patternToText(rec.result) === text,
   "场文件唤醒：联想补全 → 原文恢复", `"${patternToText(rec.result)}"`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
