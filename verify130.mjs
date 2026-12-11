/**
 * verify130 —— TC-2 显示子系统：显存（framebuffer）+ 显示驱动 + TFS 图案持久化
 *
 * 计算机的图形栈：程序 STORE 显存 → 驱动扫描显存 → 屏幕出图（三态像素）。
 * 显存约定：FB_START=30..59（30 格），每格 9 trit = 一行 9 像素（横排），
 *   trit 语义 = tritVisual：1=前景(绿) / T=对立(红) / 0=暗(不参与)。
 * 双路径：
 *   ①机器码 STORE 写显存（程序画图能力）
 *   ②TFS "SCREEN.DAT" 图案文件载入显存（显示状态持久化：关机重启图案仍在）
 * 驱动：AsciiTritDisplay（实现 TritDisplayDriver 语义，node 可验；浏览器端换
 *   VirtualTritDisplay 同显存同接口）。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";
import {
  TritPlatter, readSignal, viterbi3, repeatEncode3, repeatDecode3,
  buildVersionedRll, prependVersion, detectVersion,
} from "./dist/core/tritHddSim.js";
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

// ---------- TC-2 显存 ----------
const FB_START = 30, FB_ROWS = 30, PROG_SIZE = 40;
const GAP = 2, DIR_START = 40, BASE = 40;
const RED_ROW = "TTTTTTTTT";  // 全对立行（normalize 保形：首位 T）
const DARK_ROW = "000000000";  // 全暗行（normalize → "0"，读端 padStart 补齐语义一致）
const GREEN_ROW = "111111111"; // 全前景行（首位 1 保形）

/** 显存扫描 → 像素行数组（每行 9 trit，格="0" 视为全暗行） */
function scanFB(ram) {
  const rows = [];
  for (let r = 0; r < FB_ROWS; r++) {
    const v = ram.raw.read(ram.raw.indexToAddr(FB_START + r));
    const s = v === null ? "0" : v.padStart(9, "0").slice(-9);
    rows.push(s.split("").map((ch) => (ch === "T" ? -1 : ch === "1" ? 1 : 0)));
  }
  return rows;
}

/** AsciiTritDisplay：TritDisplayDriver 语义的 node 实现（1=█绿 T=▓红 0=·暗） */
function asciiRender(rows) {
  return rows.map((row) => row.map((t) => (t === 1 ? "█" : t === -1 ? "▓" : "·")).join("")).join("\n");
}

// ---------- TC-2（程序执行，复用 verify120） ----------
const disk = new TernaryFlatStore();
function runProg(src, ioData = []) {
  const ram = new TernaryFlatStore();
  programToWords(src).forEach((w, i) => ram.raw.writeRaw(ram.raw.indexToAddr(i), w));
  ioData.forEach((t, i) => ram.raw.writeRaw(ram.raw.indexToAddr(60 + i), typeof t === "string" ? t : toBtStr(t)));
  const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: PROG_SIZE, dataStart: 40 });
  let s = 0;
  while (vm.stateSnap.running && s < 500) { vm.step(); s++; }
  return { ram, steps: s, ok: vm.stateSnap.running === false && vm.stateSnap.pc <= PROG_SIZE };
}

// ========== 测试 ==========
console.log("=== verify130 · TC-2 显示子系统（显存+驱动+持久化）===\n");

// --- 1. 机器码写显存：上半屏红、下半屏暗（两段循环程序） ---
// 程序：上半 15 行写 RED_ROW，下半 15 行写 DARK_ROW
const DRAW_SRC = [
  "LOAD R0, 30",        // 0: FB 基址
  "LOAD R1, 15",        // 1: 上半行数
  "LOAD R2, TTTTTTTTT", // 2: 红行字
  "CMP R1, 0",          // 3
  "JZ R3, 5",           // 4: 完 → 行9
  "STORE [R0], R2",     // 5
  "ADD R0, 1",          // 6
  "SUB R1, 1",          // 7
  "JMP -5",             // 8: 回行3
  "LOAD R2, 0",         // 9: 暗行字
  "LOAD R1, 15",        // 10
  "CMP R1, 0",          // 11
  "JZ R3, 5",           // 12: 完 → 行17
  "STORE [R0], R2",     // 13
  "ADD R0, 1",          // 14
  "SUB R1, 1",          // 15
  "JMP -5",             // 16: 回行11
  "HALT",               // 17
];
const dr = runProg(DRAW_SRC);
ok(dr.ok, "画图程序执行完成（机器码双循环写显存）", `${dr.steps} 步`);
const fb1 = scanFB(dr.ram);
ok(fb1.slice(0, 15).every((r) => r.every((t) => t === -1)), "上半屏 15 行全红（T）");
ok(fb1.slice(15).every((r) => r.every((t) => t === 0)), "下半屏 15 行全暗（0）",
   "实况：" + asciiRender(fb1.slice(15, 21)).split("\n").join(" / "));
console.log(asciiRender(fb1.slice(0, 6)) + "\n  ……（下暗略）");

// --- 2. TFS 图案持久化：SCREEN.DAT 存显存快照 → 重启载入 → 渲染一致 ---
// 构造 checkerboard 图案（机器码难写，由 TFS 文件路径载入——"图片文件点亮屏幕"）
const TFS = class {
  constructor() { this.files = []; }
  writeFile(name, dataTrits) {
    const nameTrits = toArr(textToTrits(name));
    const exist = this.files.findIndex((f) => toBtStr(f.nameTrits) === toBtStr(nameTrits));
    if (exist >= 0) this.files[exist] = { nameTrits, data: dataTrits };
    else this.files.push({ nameTrits, data: dataTrits });
    return this;
  }
  flush() {
    const blocks = this.files.map((f) => ({ nameTrits: f.nameTrits, coded: chainEncode(f.data) }));
    let cursor = DIR_START;
    const dirC0 = chainEncode(dirSerializeLike(this.files.map((f) => ({ nameTrits: f.nameTrits, dataLen: f.data.length, start: 0 }))));
    cursor += dirC0.length + GAP;
    const finals = blocks.map((b) => { const s = cursor; cursor += b.coded.length + GAP; return { ...b, start: s }; });
    const dirC = chainEncode(dirSerializeLike(finals.map((f, i) => ({ nameTrits: f.nameTrits, dataLen: this.files[i].data.length, start: f.start }))));
    const platter = new TritPlatter(cursor);
    dirC.forEach((t, i) => platter.cells[DIR_START + i] = t);
    let pos = DIR_START + dirC.length + GAP;
    const layout = [];
    for (const b of finals) {
      b.coded.forEach((t, i) => platter.cells[pos + i] = t);
      layout.push({ start: pos, codedLen: b.coded.length, nameTrits: b.nameTrits });
      pos += b.coded.length + GAP;
    }
    this.platter = platter;
    this.dirCodedLen = dirC.length;
    this.layout = layout;
    return this;
  }
  static mount(platter, dirCodedLen) {
    const sig = readSignal(platter.cells, platter.cells.length, { isi: 0.3, sigma: 0.1, drift: 0.2, baseLen: 40, seed: 42 });
    const demod = viterbi3(sig.cal, 0.3);
    const dirData = chainDecode(demod.slice(DIR_START, DIR_START + dirCodedLen));
    if (dirData.ver !== 1) throw new Error("目录版本错");
    // 解析
    const s = toBtStr(dirData.data);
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
    return { entries, demod };
  }
  static readFile(mounted, name) {
    const nameTrits = toArr(textToTrits(name));
    const hit = mounted.entries.find((e) => toBtStr(e.nameTrits) === toBtStr(nameTrits));
    if (!hit) return { ok: false, why: "查无此名" };
    const body = chainDecode(mounted.demod.slice(hit.start, hit.start + chainLen(hit.dataLen)));
    if (body.ver !== 1) return { ok: false, why: "版本错" };
    return { ok: true, data: body.data.slice(0, hit.dataLen) };
  }
};
function dirSerializeLike(entries) {
  let s = fixedW(entries.length, 9);
  for (const e of entries) {
    s += fixedW(e.nameTrits.length, 7) + toBtStr(e.nameTrits) + fixedW(e.dataLen, 9) + fixedW(e.start, 9);
  }
  return toArr(s);
}

// checkerboard 图案（30×9 显存：奇偶格红/暗）→ 一行一个字
const screenWords = [];
for (let r = 0; r < FB_ROWS; r++) {
  const row = [];
  for (let c = 0; c < 9; c++) row.push((r + c) % 2 === 0 ? -1 : 0);
  screenWords.push(toBtStr(row));
}
const tfs = new TFS();
tfs.writeFile("SCREEN.DAT", toArr(screenWords.join(""))).flush();
const mounted = TFS.mount(tfs.platter, tfs.dirCodedLen);
const scr = TFS.readFile(mounted, "SCREEN.DAT");
ok(scr.ok && scr.data.length === FB_ROWS * 9, "SCREEN.DAT 经 TFS round-trip", `${scr.data?.length} trit`);

// 载入显存（开机挂图案文件→显存）
const ram2 = new TernaryFlatStore();
for (let r = 0; r < FB_ROWS; r++) {
  const word = toBtStr(scr.data.slice(r * 9, r * 9 + 9));
  ram2.raw.writeRaw(ram2.raw.indexToAddr(FB_START + r), word);
}
const fb2 = scanFB(ram2);
let cbOk = true;
for (let r = 0; r < FB_ROWS; r++) for (let c = 0; c < 9; c++) {
  if (fb2[r][c] !== ((r + c) % 2 === 0 ? -1 : 0)) cbOk = false;
}
ok(cbOk, "图案文件载入显存：checkerboard 逐像素一致（重启后屏幕恢复）");
console.log("  渲染预览（前 6 行）：");
console.log(asciiRender(fb2.slice(0, 6)).split("\n").map((l) => "  " + l).join("\n"));

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
